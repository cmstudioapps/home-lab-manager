// Per-project resource sampler — Stage 10 (projmon).
//
// Mirrors modules/metrics/collector.js's structure exactly: a
// module-level listener list + `onEvent(cb)` for main/index.js to
// broadcast samples to renderer windows, a bounded in-memory ring
// buffer per key (here: per project id instead of one global buffer),
// and start()/stop()/setInterval-style lifecycle functions.
//
// WHAT WE SAMPLE
// ---------------
// For every commandId currently 'running' in processes/manager.js's
// registry (via listStatuses()), we resolve its owning projectId (via
// commands-service.getCommand(commandId).projectId) and compute REAL
// process-TREE resource usage for that command's root pid, Linux-only,
// by reading /proc directly (no systeminformation here — per-pid-tree
// RSS/CPU isn't something it exposes cheaply, and simple self-rolled
// /proc parsing avoids spawning `ps`/`pstree` subprocesses entirely).
// We then SUM every command-tree belonging to the same project into one
// per-project sample.
//
// RSS CHOICE (documented): we parse /proc/<pid>/status's "VmRSS:" line
// (kB) rather than /proc/<pid>/statm, because /status already gives us
// a human-labeled, already-kB value with no page-size assumption to
// get wrong. Summed across pid + all descendants found that tick.
//
// DESCENDANT DISCOVERY (documented): we scan every /proc/<n>/stat file
// once per tick and build a full pid->ppid map, then flood-fill from
// each command's root pid. This is O(all processes on the box) once
// per tick rather than per-root, which is fine at ~every-2s cadence.
// (Alternative considered: /proc/<pid>/task/<tid>/children, walked
// recursively per root — avoids the full-system scan but requires one
// extra read per *task thread* per pid and misses re-parented
// grandchildren whose parent already exited; the /proc/*/stat scan is
// simpler and more robust, so that's what we use.)
//
// comm-field parsing: a process's /proc/<pid>/stat starts with
// "<pid> (<comm>) <state> <ppid> ...". `comm` can itself contain
// spaces or ')' characters, so field-splitting is done AFTER locating
// the LAST ')' in the line (the kernel guarantees comm itself can
// contain unbalanced parens, but never puts a ')' after the real
// closing paren until the fixed-format fields begin).
//
// CPU% CONVENTION (documented): utime+stime (fields 14+15, 1-indexed,
// counted from the first field *after* the closing ')') in clock
// ticks, summed across pid + descendants, delta between two
// consecutive samples, divided by elapsed wall-clock seconds and by
// CLK_TCK (hardcoded 100 — verified via `getconf CLK_TCK` on this
// Linux/Debian target; see note below), x100 for a percentage. This is
// a "total of all cores" convention: a tree fully saturating 2 cores
// reports ~200%, matching `top`'s per-process convention rather than
// normalizing by core count.
//
// CLK_TCK: Linux reports jiffies in /proc/<pid>/stat using the kernel's
// USER_HZ, which is 100 on every mainstream x86/arm Linux distro
// (verified on this machine via `getconf CLK_TCK` => 100). We hardcode
// 100 rather than shelling out to `getconf` at startup to avoid a
// subprocess; if this ever needs to run on an exotic kernel where
// USER_HZ != 100, this constant is the single place to change.
//
// RACE SAFETY: any /proc read for a pid that has since exited throws
// ENOENT — every per-pid read is wrapped so a vanishing pid is simply
// excluded from that sample, never thrown from the poll loop. A
// non-Linux platform, or any unexpected top-level /proc failure, makes
// that tick's sample `null` for every project rather than crashing the
// sampler (see sampleProjectTree's try/catch and pollOnce's try/catch).

import { promises as fs } from 'node:fs'
import { getDb } from '../../core/db.js'
import * as processManager from '../processes/manager.js'
import * as commandsService from '../projects/commands-service.js'

/** Ring-buffer cap (samples) kept per project for history / late subscribers. */
const DEFAULT_HISTORY_CAP = 300

/** Default poll interval, ms. */
const DEFAULT_INTERVAL_MS = 2000

/** Linux USER_HZ — see CLK_TCK note above. */
const CLK_TCK = 100

const IS_LINUX = process.platform === 'linux'

/** @type {Array<(payload: object) => void>} */
const listeners = []

/** @type {Map<number, Array<object>>} projectId -> ring buffer of samples */
const historyByProject = new Map()

/** @type {Map<number, object>} projectId -> latest sample */
const latestByProject = new Map()

/** @type {number} */
let historyCap = DEFAULT_HISTORY_CAP

/** @type {number} */
let intervalMs = DEFAULT_INTERVAL_MS

/** @type {NodeJS.Timeout | null} */
let timer = null

/** @type {boolean} guards against overlapping polls */
let polling = false

/**
 * Previous per-pid-tree CPU-tick totals, keyed by commandId, used to
 * compute CPU% deltas. Cleared for a commandId once it stops being
 * 'running' so a restart doesn't compute a bogus delta against a long
 * dead reading.
 * @type {Map<number, { atMs: number, totalTicks: number }>}
 */
const prevCpuByCommand = new Map()

/**
 * Tracks the last time we accumulated uptime for a given commandId
 * while it was running, so project_daily_reports.uptime_seconds only
 * counts real elapsed wall-clock time between consecutive running
 * samples (never a flat +intervalMs guess when polling was delayed).
 * @type {Map<number, number>}
 */
const lastUptimeTickByCommand = new Map()

/**
 * Tracks, per commandId, whether we've already counted a "running"
 * transition for *today* as a restart. See exitListener below for the
 * exact restart/unexpected-exit counting rule.
 * @type {Map<number, string>} commandId -> day (YYYY-MM-DD) of last counted start
 */
const lastCountedStartDay = new Map()

export function onEvent(fn) {
  listeners.push(fn)
  return () => {
    const idx = listeners.indexOf(fn)
    if (idx >= 0) listeners.splice(idx, 1)
  }
}

function emit(sample) {
  for (const fn of listeners) {
    try {
      fn(sample)
    } catch (err) {
      console.error('projmon/sampler: event listener threw', err)
    }
  }
}

function todayStr() {
  return new Date().toISOString().slice(0, 10) // YYYY-MM-DD, UTC-based like other TEXT timestamps in this app
}

// ---------------------------------------------------------------------
// /proc parsing
// ---------------------------------------------------------------------

/**
 * Parses one /proc/<pid>/stat line into { pid, ppid, utime, stime }.
 * Locates fields after the LAST ')' to safely handle comm values
 * containing spaces/parens (see module doc comment).
 * @param {string} text
 */
function parseProcStat(text) {
  const lastParen = text.lastIndexOf(')')
  if (lastParen === -1) return null
  const pidPart = text.slice(0, text.indexOf('(')).trim()
  const rest = text.slice(lastParen + 1).trim().split(/\s+/)
  // `rest` is now [state, ppid, pgrp, session, tty_nr, tpgid, flags,
  // minflt, cminflt, majflt, cmajflt, utime, stime, ...] i.e. rest[0]
  // is field 3 (state); field 14 (utime) is rest[11], field 15 (stime)
  // is rest[12].
  const pid = Number(pidPart)
  const ppid = Number(rest[1])
  const utime = Number(rest[11])
  const stime = Number(rest[12])
  if (!Number.isFinite(pid) || !Number.isFinite(ppid)) return null
  return { pid, ppid, utime: utime || 0, stime: stime || 0 }
}

/**
 * Lê o stat só da árvore dos pids gerenciados (RAM/CPU é prioridade:
 * nada de varrer /proc da máquina inteira a cada 2s). Descendentes
 * via /proc/<pid>/task/<tid>/children, BFS a partir de cada raiz.
 * Neto reparentado (pai morreu, ele seguiu) pode escapar — troca
 * consciente: o número continua real pro que está na árvore, sem
 * churn de alocação varrendo centenas de processos alheios.
 */
async function scanManagedProcStats(rootPids) {
  const map = new Map()
  const queue = [...new Set(rootPids)]
  const seen = new Set(queue)
  while (queue.length > 0) {
    const pid = queue.shift()
    try {
      const text = await fs.readFile(`/proc/${pid}/stat`, 'utf-8')
      const parsed = parseProcStat(text)
      if (parsed) map.set(parsed.pid, { ppid: parsed.ppid, utime: parsed.utime, stime: parsed.stime })
    } catch { /* morreu no meio: fora da amostra */ }
    let tids = []
    try { tids = await fs.readdir(`/proc/${pid}/task`) } catch { continue }
    for (const tid of tids) {
      try {
        const children = await fs.readFile(`/proc/${pid}/task/${tid}/children`, 'utf-8')
        for (const part of children.trim().split(/\s+/)) {
          const childPid = Number(part)
          if (Number.isFinite(childPid) && childPid > 0 && !seen.has(childPid)) {
            seen.add(childPid)
            queue.push(childPid)
          }
        }
      } catch { /* thread sumiu: ignora */ }
    }
  }
  return map
}

/**
 * Reads VmRSS (kB) for a single pid from /proc/<pid>/status. Returns
 * null (never throws) if the pid is gone or the field is missing.
 * @param {number} pid
 */
async function readRssKb(pid) {
  try {
    const text = await fs.readFile(`/proc/${pid}/status`, 'utf-8')
    const match = text.match(/^VmRSS:\s*(\d+)\s*kB/m)
    return match ? Number(match[1]) : null
  } catch {
    return null
  }
}

/**
 * Flood-fills from `rootPid` using the pid->ppid map built by
 * scanManagedProcStats, returning the set of pids in the tree (including
 * the root itself, even if the root pid itself has already exited by
 * the time we check — callers filter that out when reading RSS).
 * @param {number} rootPid
 * @param {Map<number, { ppid: number }>} statMap
 */
function collectDescendants(rootPid, statMap) {
  // Build children index lazily once per call — cheap relative to the
  // /proc reads themselves, and keeps this function pure/stateless.
  const childrenByParent = new Map()
  for (const [pid, info] of statMap) {
    const list = childrenByParent.get(info.ppid)
    if (list) list.push(pid)
    else childrenByParent.set(info.ppid, [pid])
  }

  const result = new Set([rootPid])
  const queue = [rootPid]
  while (queue.length > 0) {
    const pid = queue.pop()
    const children = childrenByParent.get(pid)
    if (!children) continue
    for (const child of children) {
      if (!result.has(child)) {
        result.add(child)
        queue.push(child)
      }
    }
  }
  return result
}

/**
 * Computes real tree RSS (bytes) + cumulative CPU ticks for one
 * command's root pid. Never throws — any failure resolves to
 * { rssBytes: null, totalTicks: null }.
 * @param {number} rootPid
 * @param {Map<number, { ppid: number, utime: number, stime: number }>} statMap
 */
async function sampleCommandTree(rootPid, statMap) {
  try {
    const pids = collectDescendants(rootPid, statMap)
    let rssBytes = 0
    let totalTicks = 0
    let any = false
    for (const pid of pids) {
      const info = statMap.get(pid)
      if (info) {
        totalTicks += info.utime + info.stime
      }
      const rssKb = await readRssKb(pid)
      if (rssKb != null) {
        rssBytes += rssKb * 1024
        any = true
      }
    }
    if (!any) return { rssBytes: null, totalTicks: null }
    return { rssBytes, totalTicks }
  } catch (err) {
    console.error('projmon/sampler: tree sample failed', err.message)
    return { rssBytes: null, totalTicks: null }
  }
}

// ---------------------------------------------------------------------
// DB upserts (peaks + daily reports)
// ---------------------------------------------------------------------

function upsertPeaks(projectId, rssBytes, cpuPercent, nowIso) {
  const db = getDb()
  const existing = db.prepare('SELECT * FROM project_peaks WHERE project_id = ?').get(projectId)
  if (!existing) {
    db.prepare(
      `INSERT INTO project_peaks (project_id, peak_rss_bytes, peak_rss_at, peak_cpu, peak_cpu_at, updated_at)
       VALUES (@projectId, @rss, @rssAt, @cpu, @cpuAt, @now)`
    ).run({
      projectId,
      rss: rssBytes,
      rssAt: rssBytes != null ? nowIso : null,
      cpu: cpuPercent,
      cpuAt: cpuPercent != null ? nowIso : null,
      now: nowIso
    })
    return
  }

  const next = {
    rss: existing.peak_rss_bytes,
    rssAt: existing.peak_rss_at,
    cpu: existing.peak_cpu,
    cpuAt: existing.peak_cpu_at
  }
  if (rssBytes != null && (existing.peak_rss_bytes == null || rssBytes > existing.peak_rss_bytes)) {
    next.rss = rssBytes
    next.rssAt = nowIso
  }
  if (cpuPercent != null && (existing.peak_cpu == null || cpuPercent > existing.peak_cpu)) {
    next.cpu = cpuPercent
    next.cpuAt = nowIso
  }

  db.prepare(
    `UPDATE project_peaks
     SET peak_rss_bytes = @rss, peak_rss_at = @rssAt, peak_cpu = @cpu, peak_cpu_at = @cpuAt, updated_at = @now
     WHERE project_id = @projectId`
  ).run({ projectId, ...next, now: nowIso })
}

/**
 * Updates (or creates) today's project_daily_reports row with a new
 * sample's peak rss/cpu, +1 sample count, and += uptimeDeltaSeconds.
 */
function upsertDailySample(projectId, day, rssBytes, cpuPercent, uptimeDeltaSeconds) {
  const db = getDb()
  const existing = db
    .prepare('SELECT * FROM project_daily_reports WHERE project_id = ? AND day = ?')
    .get(projectId, day)

  if (!existing) {
    db.prepare(
      `INSERT INTO project_daily_reports
         (project_id, day, peak_rss_bytes, peak_cpu, uptime_seconds, restarts, unexpected_exits, samples)
       VALUES (@projectId, @day, @rss, @cpu, @uptime, 0, 0, 1)`
    ).run({
      projectId,
      day,
      rss: rssBytes,
      cpu: cpuPercent,
      uptime: Math.max(0, Math.round(uptimeDeltaSeconds))
    })
    return
  }

  const nextRss = rssBytes != null && (existing.peak_rss_bytes == null || rssBytes > existing.peak_rss_bytes)
    ? rssBytes
    : existing.peak_rss_bytes
  const nextCpu = cpuPercent != null && (existing.peak_cpu == null || cpuPercent > existing.peak_cpu)
    ? cpuPercent
    : existing.peak_cpu

  db.prepare(
    `UPDATE project_daily_reports
     SET peak_rss_bytes = @rss, peak_cpu = @cpu,
         uptime_seconds = uptime_seconds + @uptimeDelta,
         samples = samples + 1
     WHERE project_id = @projectId AND day = @day`
  ).run({
    projectId,
    day,
    rss: nextRss,
    cpu: nextCpu,
    uptimeDelta: Math.max(0, Math.round(uptimeDeltaSeconds))
  })
}

/**
 * Increments restarts/unexpected_exits on today's row for a project
 * (creating the row with zeroed peaks if it doesn't exist yet).
 */
function bumpDailyCounters(projectId, day, { restarts = 0, unexpectedExits = 0 }) {
  const db = getDb()
  const existing = db
    .prepare('SELECT project_id FROM project_daily_reports WHERE project_id = ? AND day = ?')
    .get(projectId, day)
  if (!existing) {
    db.prepare(
      `INSERT INTO project_daily_reports
         (project_id, day, peak_rss_bytes, peak_cpu, uptime_seconds, restarts, unexpected_exits, samples)
       VALUES (@projectId, @day, NULL, NULL, 0, @restarts, @unexpectedExits, 0)`
    ).run({ projectId, day, restarts, unexpectedExits })
    return
  }
  db.prepare(
    `UPDATE project_daily_reports
     SET restarts = restarts + @restarts, unexpected_exits = unexpected_exits + @unexpectedExits
     WHERE project_id = @projectId AND day = @day`
  ).run({ projectId, day, restarts, unexpectedExits })
}

// ---------------------------------------------------------------------
// Restart / unexpected-exit counting (processManager.onEvent hook)
// ---------------------------------------------------------------------
//
// Definition used here (documented explicitly per the task spec):
//   - "restart": every 'running' status transition for a commandId
//     AFTER the first one counted for that commandId on the current
//     calendar day. i.e. the first start of the day is just "the
//     process starting for the day", not a restart; the 2nd, 3rd, ...
//     'running' transition that same day each count as +1 restart on
//     that project's daily report. This naturally captures manual
//     restarts, automation-triggered restarts, and governor-triggered
//     restarts (none exist yet, but auto_manage'd stops are followed by
//     *manual* restarts by the user, which this correctly counts).
//   - "unexpected_exit": every `exit` event where `unexpectedExit` is
//     true (i.e. `!entry.stopRequested` inside processes/manager.js) —
//     this is manager.js's own notion of "didn't exit because someone
//     asked it to", so we count it 1:1 on the owning project's daily
//     report, regardless of whether governor/automation/user later
//     restarts it.

function resolveProjectIdForCommand(commandId) {
  try {
    return commandsService.getCommand(commandId).projectId
  } catch {
    return null // command row was deleted — nothing to attribute this event to
  }
}

function handleProcessEvent(payload) {
  const day = todayStr()

  if (payload.type === 'status' && payload.status === 'running') {
    const projectId = resolveProjectIdForCommand(payload.commandId)
    if (projectId == null) return
    const lastDay = lastCountedStartDay.get(payload.commandId)
    if (lastDay === day) {
      // Already counted today's first start; this is a restart.
      bumpDailyCounters(projectId, day, { restarts: 1, unexpectedExits: 0 })
    } else {
      // First start counted today for this command — not a restart.
      lastCountedStartDay.set(payload.commandId, day)
    }
    // Reset uptime/CPU bookkeeping for a fresh process lifetime.
    lastUptimeTickByCommand.delete(payload.commandId)
    prevCpuByCommand.delete(payload.commandId)
    return
  }

  if (payload.type === 'exit' && payload.unexpectedExit) {
    const projectId = resolveProjectIdForCommand(payload.commandId)
    if (projectId == null) return
    bumpDailyCounters(projectId, day, { restarts: 0, unexpectedExits: 1 })
  }
}

let processEventUnsub = null

// ---------------------------------------------------------------------
// Public read API
// ---------------------------------------------------------------------

export function getProjectHistory(projectId) {
  return [...(historyByProject.get(projectId) ?? [])]
}

/**
 * @returns {Array<{ projectId: number, sample: object }>}
 */
export function getLatestByProject() {
  return Array.from(latestByProject.entries()).map(([projectId, sample]) => ({ projectId, sample }))
}

export function getPeaks(projectId) {
  const db = getDb()
  return db.prepare('SELECT * FROM project_peaks WHERE project_id = ?').get(projectId) ?? null
}

/**
 * @param {number} projectId
 * @param {{ from?: string, to?: string }} [range] - inclusive day (YYYY-MM-DD) bounds
 */
export function getDailyReports(projectId, range = {}) {
  const db = getDb()
  const { from, to } = range
  if (from && to) {
    return db
      .prepare(
        'SELECT * FROM project_daily_reports WHERE project_id = ? AND day >= ? AND day <= ? ORDER BY day ASC'
      )
      .all(projectId, from, to)
  }
  if (from) {
    return db
      .prepare('SELECT * FROM project_daily_reports WHERE project_id = ? AND day >= ? ORDER BY day ASC')
      .all(projectId, from)
  }
  if (to) {
    return db
      .prepare('SELECT * FROM project_daily_reports WHERE project_id = ? AND day <= ? ORDER BY day ASC')
      .all(projectId, to)
  }
  return db
    .prepare('SELECT * FROM project_daily_reports WHERE project_id = ? ORDER BY day ASC')
    .all(projectId)
}

// ---------------------------------------------------------------------
// Poll loop
// ---------------------------------------------------------------------

/**
 * Tira de latestByProject todo projeto que não está rodando neste
 * tick. Sem isto a última amostra de um projeto parado ficava
 * "atual" pra sempre e o governor podia agir sobre RSS do passado.
 * O histórico (historyByProject) fica — ele é passado assumido.
 */
// Mapas de contabilidade não podem crescer pra sempre em sessão
// longa: comando que não roda perde CPU/uptime; dia velho sai;
// histórico guarda no máximo os 20 projetos mais recentes.
const HISTORY_PROJECT_CAP = 20
function pruneBookkeeping(runningCommandIds, runningProjectIds) {
  for (const id of prevCpuByCommand.keys()) if (!runningCommandIds.has(id)) prevCpuByCommand.delete(id)
  for (const id of lastUptimeTickByCommand.keys()) if (!runningCommandIds.has(id)) lastUptimeTickByCommand.delete(id)
  const today = todayStr()
  for (const [id, day] of lastCountedStartDay) if (day !== today) lastCountedStartDay.delete(id)
  if (historyByProject.size > HISTORY_PROJECT_CAP) {
    const byRecency = [...historyByProject.entries()]
      .filter(([id]) => !runningProjectIds.has(id))
      .sort((a, b) => String(a[1].at(-1)?.at ?? '').localeCompare(String(b[1].at(-1)?.at ?? '')))
    for (const [id] of byRecency) {
      if (historyByProject.size <= HISTORY_PROJECT_CAP) break
      historyByProject.delete(id)
    }
  }
}

function pruneStaleLatest(runningProjectIds) {
  for (const projectId of latestByProject.keys()) {
    if (!runningProjectIds.has(projectId)) latestByProject.delete(projectId)
  }
}

async function pollOnce() {
  if (polling) return
  polling = true
  const now = Date.now()
  const nowIso = new Date(now).toISOString()
  const day = todayStr()

  try {
    if (!IS_LINUX) {
      // Non-Linux: never crash, just report null for everything running.
      const running = processManager.listStatuses().filter((s) => s.status === 'running')
      const projectIds = new Set(running.map((s) => resolveProjectIdForCommand(s.commandId)).filter((id) => id != null))
      pruneStaleLatest(projectIds)
      for (const projectId of projectIds) {
        emitProjectSample(projectId, null, null, nowIso)
      }
      return
    }

    const running = processManager.listStatuses().filter((s) => s.status === 'running' && s.pid)
    if (running.length === 0) {
      // Nada rodando: nenhuma amostra "atual" pode sobrar — o
      // governor lia o RSS velho de projeto já parado.
      latestByProject.clear()
      pruneBookkeeping(new Set(), new Set())
      return
    }

    let statMap
    try {
      statMap = await scanManagedProcStats(running.map((e) => e.pid))
    } catch (err) {
      console.error('projmon/sampler: /proc scan failed', err.message)
      statMap = new Map()
    }

    /** @type {Map<number, { rssBytes: number, cpuPercent: number|null }>} projectId -> accumulator */
    const perProject = new Map()

    for (const entry of running) {
      const projectId = resolveProjectIdForCommand(entry.commandId)
      if (projectId == null) continue

      const { rssBytes, totalTicks } = await sampleCommandTree(entry.pid, statMap)

      // CPU% delta vs previous sample for this specific command.
      let cpuPercent = null
      const prev = prevCpuByCommand.get(entry.commandId)
      if (totalTicks != null) {
        if (prev) {
          const dtSec = Math.max((now - prev.atMs) / 1000, 0.001)
          const tickDelta = Math.max(0, totalTicks - prev.totalTicks)
          cpuPercent = (tickDelta / CLK_TCK / dtSec) * 100
        }
        prevCpuByCommand.set(entry.commandId, { atMs: now, totalTicks })
      }

      // Uptime accumulation: real elapsed wall-clock seconds since the
      // last sample we took *while this command was running*, never a
      // flat intervalMs guess.
      const lastTick = lastUptimeTickByCommand.get(entry.commandId)
      const uptimeDeltaSeconds = lastTick != null ? (now - lastTick) / 1000 : 0
      lastUptimeTickByCommand.set(entry.commandId, now)

      const acc = perProject.get(projectId) ?? { rssBytes: 0, cpuPercent: 0, hasRss: false, hasCpu: false, uptimeDeltaSeconds: 0 }
      if (rssBytes != null) {
        acc.rssBytes += rssBytes
        acc.hasRss = true
      }
      if (cpuPercent != null) {
        acc.cpuPercent += cpuPercent
        acc.hasCpu = true
      }
      acc.uptimeDeltaSeconds += uptimeDeltaSeconds
      perProject.set(projectId, acc)
    }

    pruneStaleLatest(new Set(perProject.keys()))
    pruneBookkeeping(new Set(running.map((e) => e.commandId)), new Set(perProject.keys()))

    for (const [projectId, acc] of perProject) {
      const rssBytes = acc.hasRss ? acc.rssBytes : null
      const cpuPercent = acc.hasCpu ? acc.cpuPercent : null

      if (rssBytes != null || cpuPercent != null) {
        upsertPeaks(projectId, rssBytes, cpuPercent, nowIso)
      }
      upsertDailySample(projectId, day, rssBytes, cpuPercent, acc.uptimeDeltaSeconds)

      emitProjectSample(projectId, rssBytes, cpuPercent, nowIso)
    }
  } catch (err) {
    console.error('projmon/sampler: poll cycle failed', err)
  } finally {
    polling = false
  }
}

function emitProjectSample(projectId, rssBytes, cpuPercent, atIso) {
  const sample = { projectId, rssBytes, cpuPercent, at: atIso }
  let buf = historyByProject.get(projectId)
  if (!buf) {
    buf = []
    historyByProject.set(projectId, buf)
  }
  buf.push(sample)
  if (buf.length > historyCap) buf.splice(0, buf.length - historyCap)
  latestByProject.set(projectId, sample)
  emit(sample)
}

// ---------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------
//
// Design choice (documented): the sampler timer runs continuously once
// started via start() — it does NOT auto-stop itself when nothing is
// currently running, because that would require a second always-on
// watcher just to notice when something starts again, defeating the
// purpose. Each tick is cheap (an empty `running` list short-circuits
// immediately, see pollOnce above) so an idle timer firing every
// ~2s with nothing to sample is negligible overhead — the same
// tradeoff metrics/collector.js already makes for its own timer.
// restart() (via setInterval) simply clears + re-arms the same timer.

export function start(ms) {
  if (typeof ms === 'number' && ms > 0) intervalMs = ms
  if (!processEventUnsub) {
    processEventUnsub = processManager.onEvent(handleProcessEvent)
  }
  if (timer) return { running: true, intervalMs, historyCap }
  pollOnce()
  timer = setInterval(pollOnce, intervalMs)
  return { running: true, intervalMs, historyCap }
}

export function stop() {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  if (processEventUnsub) {
    processEventUnsub()
    processEventUnsub = null
  }
  return { running: false, intervalMs, historyCap }
}

export function setIntervalMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 250) {
    throw new Error('Expected interval to be a number >= 250ms')
  }
  intervalMs = ms
  if (timer) {
    clearInterval(timer)
    timer = setInterval(pollOnce, intervalMs)
  }
  return { running: !!timer, intervalMs, historyCap }
}

export function isRunning() {
  return !!timer
}
