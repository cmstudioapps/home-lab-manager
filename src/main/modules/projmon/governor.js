// =====================================================================
// RAM governor — Stage 10 (projmon). SAFETY-CRITICAL FILE.
// =====================================================================
//
// THE ONLY FUNCTION IN THIS ENTIRE FILE THAT EVER STOPS ANYTHING IS
// `stopProjectCommands(projectId)` BELOW, and the only thing IT ever
// calls to actually stop a process is `processManager.stop(commandId)`
// — for a commandId belonging to the given project, sourced ONLY from
// this app's own processManager registry via
// `processManager.listStatuses()` intersected with
// `commandsService.listCommands(projectId)`. There is:
//   - NO `process.kill` anywhere in this file (grep it — there is none).
//   - NO `child_process.exec`/`execSync` anywhere in this file.
//   - NO shelling out to `kill`, `pkill`, `kill -9`, etc.
//   - NO pid ever read from anywhere other than processManager's own
//     `listStatuses()` snapshot (which itself only reports pids it
//     spawned via processes/manager.js#start).
// No other function in this file is allowed to call
// `processManager.stop` — `stopProjectCommands` is the single,
// clearly-named call site, and every enforcement path (auto mode,
// approved ask-mode request) funnels through it exclusively.
// =====================================================================

import * as processManager from '../processes/manager.js'
import * as commandsService from '../projects/commands-service.js'
import * as settingsService from './settings-service.js'

/** Ring-buffer cap for the in-memory governor action/decision log. */
const ACTION_LOG_CAP = 200

/** Ticks to wait after one stop action before another may fire (hysteresis). */
const COOLDOWN_TICKS = 5

/** Ticks a denied ask-mode request stays suppressed before being re-asked. */
const DENY_COOLDOWN_TICKS = 10

/** @type {Array<(payload: object) => void>} */
const listeners = []

/** @type {Array<object>} bounded ring buffer of governor decisions */
let actionLog = []

/** @type {NodeJS.Timeout | null} */
let timer = null

/** live settings, hydrated from settings-service and updatable without restart */
let live = {
  enabled: false,
  mode: 'ask',
  memThresholdPercent: 90,
  pollMs: 2000
}

/** @type {Map<number, number>} projectId -> tick count remaining before another stop may fire */
const cooldownByProject = new Map()

/** @type {Map<number, number>} projectId -> tick count remaining before a denied request may re-ask */
const denyCooldownByProject = new Map()

/** @type {Map<string, object>} requestId -> pending ask-mode request */
const pendingRequests = new Map()

let requestCounter = 0
let tickCount = 0

// Amostra mais velha que isto não autoriza encerrar nada: se o
// sampler parou (ou o projeto parou e a amostra ficou), o RSS
// guardado é passado, não pressão atual.
const STALE_SAMPLE_MS = 15000

// evaluateTick é async (mem probe + stop): sem esta guarda, um tick
// lento sobrepunha o próximo e os dois podiam agir no mesmo projeto.
let evaluating = false

export function onEvent(fn) {
  listeners.push(fn)
  return () => {
    const idx = listeners.indexOf(fn)
    if (idx >= 0) listeners.splice(idx, 1)
  }
}

function emit(payload) {
  for (const fn of listeners) {
    try {
      fn(payload)
    } catch (err) {
      console.error('projmon/governor: event listener threw', err)
    }
  }
}

function logAction(entry) {
  actionLog.push({ ...entry, at: new Date().toISOString() })
  if (actionLog.length > ACTION_LOG_CAP) actionLog.splice(0, actionLog.length - ACTION_LOG_CAP)
}

export function getActionLog() {
  return [...actionLog]
}

// ---------------------------------------------------------------------
// THE ONE SANCTIONED STOP CALL SITE
// ---------------------------------------------------------------------

/**
 * Stops every currently-running managed command belonging to
 * `projectId`. Enumerates that project's own commandIds (via
 * commands-service.listCommands) intersected with processManager's
 * currently-running set (via listStatuses()), then calls
 * processManager.stop(commandId) — and ONLY processManager.stop — on
 * each. This is the one and only function in this file that reaches
 * processManager.stop.
 * @param {number} projectId
 * @returns {Promise<Array<object>>} resolved statuses for every command stopped
 */
async function stopProjectCommands(projectId) {
  const projectCommandIds = new Set(commandsService.listCommands(projectId).map((c) => c.id))
  const runningCommandIds = processManager
    .listStatuses()
    .filter((s) => s.status === 'running' && projectCommandIds.has(s.commandId))
    .map((s) => s.commandId)

  const results = []
  for (const commandId of runningCommandIds) {
    results.push(await processManager.stop(commandId))
  }
  return results
}

// ---------------------------------------------------------------------
// System memory pressure (real values — systeminformation.mem() is
// already a project dependency used by metrics/collector.js; reusing
// it here avoids re-implementing /proc/meminfo parsing).
// ---------------------------------------------------------------------

let siPromise = null
function loadSystemInformation() {
  // Preguiçoso: quem nunca liga o governor não paga a lib na RAM.
  if (!siPromise) siPromise = import('systeminformation').then((m) => m.default)
  return siPromise
}

async function getSystemMemoryUsedPercent() {
  try {
    const si = await loadSystemInformation()
    const mem = await si.mem()
    if (!mem || typeof mem.total !== 'number' || mem.total === 0) return null
    const used = typeof mem.active === 'number' ? mem.active : mem.used
    if (typeof used !== 'number') return null
    return (used / mem.total) * 100
  } catch (err) {
    console.error('projmon/governor: mem probe failed', err.message)
    return null
  }
}

// ---------------------------------------------------------------------
// Candidate selection
// ---------------------------------------------------------------------

/**
 * Returns running projects with auto_manage=1, each annotated with its
 * current tree RSS bytes (from the sampler's latest-by-project map) and
 * its resource settings. auto_manage=0 projects are filtered out here,
 * BEFORE any other logic touches them.
 * @param {() => Array<{ projectId: number, sample: object }>} getLatestByProject
 */
function getAutoManageCandidates(getLatestByProject) {
  const allSettings = settingsService.getAllProjectSettings()
  const latest = getLatestByProject()
  const candidates = []
  for (const { projectId, sample } of latest) {
    const settings = allSettings.get(projectId)
    if (!settings || !settings.autoManage) continue // opt-in only — hard filter first
    if (sample.rssBytes == null) continue // can't evaluate a project we have no real reading for
    const sampleAt = Date.parse(sample.at)
    if (!Number.isFinite(sampleAt) || Date.now() - sampleAt > STALE_SAMPLE_MS) continue // stale: não age sobre passado
    candidates.push({ projectId, rssBytes: sample.rssBytes, settings })
  }
  return candidates
}

/**
 * Sorts candidates by priority ASC (lowest priority = least protected,
 * stopped first), tie-broken by highest RSS first.
 */
function sortCandidates(candidates) {
  return [...candidates].sort((a, b) => {
    if (a.settings.priority !== b.settings.priority) return a.settings.priority - b.settings.priority
    return b.rssBytes - a.rssBytes
  })
}

function isInCooldown(projectId) {
  return (cooldownByProject.get(projectId) ?? 0) > 0
}

function startCooldown(projectId) {
  cooldownByProject.set(projectId, COOLDOWN_TICKS)
}

function tickCooldowns() {
  for (const [projectId, remaining] of cooldownByProject) {
    const next = remaining - 1
    if (next <= 0) cooldownByProject.delete(projectId)
    else cooldownByProject.set(projectId, next)
  }
  for (const [projectId, remaining] of denyCooldownByProject) {
    const next = remaining - 1
    if (next <= 0) denyCooldownByProject.delete(projectId)
    else denyCooldownByProject.set(projectId, next)
  }
}

// ---------------------------------------------------------------------
// Enforcement
// ---------------------------------------------------------------------

async function enforce(candidate, reason, thresholdInfo) {
  if (isInCooldown(candidate.projectId)) return

  if (live.mode === 'auto') {
    await stopProjectCommands(candidate.projectId)
    startCooldown(candidate.projectId)
    const payload = {
      type: 'action',
      projectId: candidate.projectId,
      reason,
      rssBytes: candidate.rssBytes,
      thresholdInfo,
      timestamp: new Date().toISOString()
    }
    logAction(payload)
    emit(payload)
    return
  }

  // mode === 'ask'
  if ((denyCooldownByProject.get(candidate.projectId) ?? 0) > 0) return // recently denied, don't re-ask yet
  // Don't create a duplicate pending request for the same project.
  const alreadyPending = Array.from(pendingRequests.values()).some((r) => r.projectId === candidate.projectId)
  if (alreadyPending) return

  requestCounter += 1
  const requestId = `req_${Date.now()}_${requestCounter}`
  const request = {
    requestId,
    projectId: candidate.projectId,
    reason,
    rssBytes: candidate.rssBytes,
    thresholdInfo,
    timestamp: new Date().toISOString()
  }
  pendingRequests.set(requestId, request)
  logAction({ type: 'request', ...request })
  emit({ type: 'request', ...request })
}

/**
 * Approves or denies a pending ask-mode request.
 *   - approve: calls stopProjectCommands(projectId) now, logs an
 *     'action' entry, starts the cooldown, and emits a follow-up
 *     `projmon:governor` 'action' event (same shape as auto-mode
 *     actions) so renderer UIs watching the broadcast see the outcome
 *     without needing to re-poll.
 *   - deny: records a cooldown of DENY_COOLDOWN_TICKS ticks so this
 *     project isn't re-asked immediately; no stop call is made; no
 *     follow-up event is emitted (the request simply never resolves
 *     into an action).
 * @param {string} requestId
 * @param {boolean} approve
 */
export async function respondToRequest(requestId, approve) {
  const request = pendingRequests.get(requestId)
  if (!request) throw new Error(`No pending governor request with id ${requestId}`)
  pendingRequests.delete(requestId)

  if (!approve) {
    denyCooldownByProject.set(request.projectId, DENY_COOLDOWN_TICKS)
    logAction({ type: 'denied', requestId, projectId: request.projectId })
    return { requestId, approved: false, projectId: request.projectId }
  }

  await stopProjectCommands(request.projectId)
  startCooldown(request.projectId)
  const payload = {
    type: 'action',
    projectId: request.projectId,
    reason: request.reason,
    rssBytes: request.rssBytes,
    thresholdInfo: request.thresholdInfo,
    timestamp: new Date().toISOString(),
    fromRequestId: requestId
  }
  logAction(payload)
  emit(payload)
  return { requestId, approved: true, projectId: request.projectId }
}

export function getPendingRequests() {
  return Array.from(pendingRequests.values())
}

// ---------------------------------------------------------------------
// Tick evaluation
// ---------------------------------------------------------------------

/**
 * One governor tick. Does nothing at all (no action/request events) if
 * governor.enabled is false — the sampler keeps running standalone
 * regardless of this flag.
 * @param {() => Array<{ projectId: number, sample: object }>} getLatestByProject
 */
async function evaluateTick(getLatestByProject) {
  if (evaluating) return
  evaluating = true
  try {
    await evaluateTickInner(getLatestByProject)
  } finally {
    evaluating = false
  }
}

async function evaluateTickInner(getLatestByProject) {
  tickCount += 1
  tickCooldowns()

  if (!live.enabled) return

  const candidates = getAutoManageCandidates(getLatestByProject)
  if (candidates.length === 0) return

  // 1) Per-project soft-limit breaches (checked independently of system
  //    pressure). The offending project itself is the first candidate
  //    IF it has auto_manage=1 (guaranteed true here since `candidates`
  //    already only contains auto_manage=1 projects).
  for (const candidate of sortCandidates(candidates)) {
    const limitMb = candidate.settings.ramLimitMb
    if (limitMb == null) continue
    const limitBytes = limitMb * 1024 * 1024
    if (candidate.rssBytes > limitBytes) {
      await enforce(candidate, 'per-project-ram-limit', {
        ramLimitMb: limitMb,
        limitBytes
      })
      return // one action per tick — avoids compounding mass stops in a single evaluation
    }
  }

  // 2) System-wide memory pressure. Fall back to general candidate
  //    logic (priority ASC, RSS desc tie-break) among auto_manage=1
  //    running projects.
  const usedPercent = await getSystemMemoryUsedPercent()
  if (usedPercent != null && usedPercent >= live.memThresholdPercent) {
    const sorted = sortCandidates(candidates)
    for (const candidate of sorted) {
      if (isInCooldown(candidate.projectId)) continue
      await enforce(candidate, 'system-memory-pressure', {
        usedPercent,
        memThresholdPercent: live.memThresholdPercent
      })
      return
    }
  }
}

// ---------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------

/**
 * @param {() => Array<{ projectId: number, sample: object }>} getLatestByProject - sampler.getLatestByProject
 */
let getLatestRef = null

export function start(getLatestByProject) {
  if (getLatestByProject) getLatestRef = getLatestByProject
  // Desligado = sem timer. Nada de acordar a cada 2s pra retornar cedo.
  if (!live.enabled) return { running: false, pollMs: live.pollMs }
  if (timer) return { running: true, pollMs: live.pollMs }
  if (!getLatestRef) return { running: false, pollMs: live.pollMs }
  const tick = () => {
    evaluateTick(getLatestRef).catch((err) => console.error('projmon/governor: tick failed', err))
  }
  tick()
  timer = setInterval(tick, live.pollMs)
  timer.unref?.()
  return { running: true, pollMs: live.pollMs }
}

export function stop() {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  return { running: false, pollMs: live.pollMs }
}

/**
 * Applies new live settings without restarting the app. If pollMs
 * changes while running, the interval is torn down and rearmed at the
 * new cadence (same pattern as metrics/collector.js#setInterval_).
 * @param {{ enabled: boolean, mode: 'auto'|'ask', memThresholdPercent: number, pollMs: number }} next
 * @param {() => Array<{ projectId: number, sample: object }>} getLatestByProject
 */
export function applySettings(next, getLatestByProject) {
  if (getLatestByProject) getLatestRef = getLatestByProject
  const pollMsChanged = next.pollMs !== live.pollMs
  live = { ...live, ...next }
  if (!live.enabled) {
    stop()
  } else if (pollMsChanged && timer) {
    clearInterval(timer)
    timer = null
    start(getLatestRef)
  } else if (!timer) {
    start(getLatestRef)
  }
  return { ...live }
}

export function getLiveSettings() {
  return { ...live }
}

export function isRunning() {
  return !!timer
}
