// Process manager — Stage 4.
//
// Real local process lifecycle management for rows persisted in
// `project_commands` (Stage 3). This is the most security-critical
// module in the app:
//
//   - We ALWAYS spawn with `child_process.spawn(exec, argsArray, { shell: false })`.
//     Never `exec`/`execSync`, never `shell: true`, never a concatenated
//     command string. `exec` and `args` come from the persisted row as
//     separate fields (see modules/projects/commands-service.js) and are
//     passed straight through to `spawn` unmodified.
//   - The renderer never supplies a command string. IPC handlers
//     (see modules/processes/handlers.js) only accept a `commandId`
//     (a positive integer referencing a `project_commands` row); the
//     main process loads that row from SQLite and decides what to run.
//     There is no code path from renderer input to an arbitrary
//     executable/argv.
//
// Kill-tree approach (Linux): each child is spawned with
// `detached: true`, which on POSIX makes the child the leader of a new
// process group whose pgid equals its pid. To stop it we signal the
// whole group with `process.kill(-pid, signal)` (negative pid = group),
// which reaches the child AND any further children/grandchildren it
// spawned (e.g. `npm run dev` -> node, or a shell wrapper spawning a
// dev server) as long as those children didn't themselves escape the
// group. We try SIGTERM first, then escalate to SIGKILL after a grace
// timeout if the group is still alive. `detached: true` does NOT mean
// "unref'd/orphaned" here — we never call `child.unref()`, so the child
// stays attached to our own lifecycle bookkeeping and is still reaped
// on `before-quit`.

import { spawn } from 'node:child_process'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import * as commandsService from '../projects/commands-service.js'
import { resolveCommandCwd } from '../deploy/service.js'
import { getUxSettings } from '../../core/config.js'
import { pushOutputLines, scheduleOutputCleanup } from '../../core/output-buffer.js'

/** Ring-buffer cap (lines) kept per command for late subscribers. */
const OUTPUT_BUFFER_CAP = 500

/** Grace period between SIGTERM and SIGKILL escalation, in ms. */
const STOP_GRACE_MS = 5000

/** @typedef {{ pid: number, startedAt: string, status: string, exitCode: number|null, signal: string|null, unexpectedExit: boolean, child: import('node:child_process').ChildProcess|null, stopRequested: boolean, killTimer: NodeJS.Timeout|null }} ProcessEntry */

/** @type {Map<number, ProcessEntry>} commandId -> running/last-known process info */
const registry = new Map()

// Watchdog (2026-12-29): a command that exits on its own (not via Parar)
// is restarted with backoff — 5s, 15s, 45s — up to 3 attempts, then it
// stays down and the user is told. Attempts reset after the command
// stays up for a minute, and any manual start/stop cancels a pending
// restart. Global on/off lives in Ajustes (ux.watchdogEnabled).
const WATCHDOG_DELAYS_MS = [5000, 15000, 45000]
const WATCHDOG_STABLE_MS = 60000
const watchdog = new Map() // commandId -> { attempts, timer, stableTimer }
// Manual-stop intent, kept OUTSIDE the process entry: entries are
// replaced on every start(), so an exit handler closing over an old
// entry (or a watchdog timer scheduled before the user pressed Parar)
// must never resurrect a command the user stopped on purpose. Set by
// stop() before anything else, cleared only by a manual start().
const stoppedByUser = new Set()
let quitting = false

function watchdogState(commandId) {
  if (!watchdog.has(commandId)) watchdog.set(commandId, { attempts: 0, timer: null, stableTimer: null })
  return watchdog.get(commandId)
}

function cancelWatchdogRestart(commandId) {
  const w = watchdog.get(commandId)
  if (w?.timer) { clearTimeout(w.timer); w.timer = null }
}

function scheduleWatchdogRestart(commandId) {
  if (quitting || stoppedByUser.has(commandId)) return
  let enabled = true
  try { enabled = getUxSettings().watchdogEnabled } catch { /* db not ready: default on */ }
  if (!enabled) return
  const w = watchdogState(commandId)
  if (w.attempts >= WATCHDOG_DELAYS_MS.length) {
    emit({ type: 'watchdog', commandId, state: 'gave-up', attempts: w.attempts })
    w.attempts = 0
    return
  }
  const delayMs = WATCHDOG_DELAYS_MS[w.attempts]
  w.attempts += 1
  emit({ type: 'watchdog', commandId, state: 'restarting', attempt: w.attempts, delayMs })
  w.timer = setTimeout(() => {
    w.timer = null
    // Re-check intent at fire time: Parar pressed during the backoff
    // (even on an already-exited entry) cancels the resurrection.
    if (quitting || stoppedByUser.has(commandId)) return
    try {
      start(commandId, { fromWatchdog: true })
    } catch (err) {
      // start() lança síncrono (comando apagado, produção sem deploy
      // aplicado, cwd sumiu): sem este catch o erro escapava do timer
      // e derrubava o main. Conta como tentativa e segue o backoff
      // até desistir, igual a um crash.
      console.error(`processes: watchdog restart failed for command ${commandId}`, err)
      emit({ type: 'watchdog', commandId, state: 'error', attempt: w.attempts, error: err.message })
      scheduleWatchdogRestart(commandId)
    }
  }, delayMs)
}

/** Names of currently running commands, for the close confirmation. */
export function listRunning() {
  const running = []
  for (const [commandId, entry] of registry) {
    if (entry.status !== 'running' && entry.status !== 'starting') continue
    let label = `comando ${commandId}`
    try { label = commandsService.getCommand(commandId).label || label } catch { /* keep fallback */ }
    running.push({ commandId, label })
  }
  return running
}

/** @type {Array<(payload: object) => void>} */
const listeners = []

/**
 * Registers a listener invoked for every process event (status changes,
 * output chunks, exits). Used by main/index.js to forward events to all
 * renderer windows via webContents.send. Returns an unsubscribe fn.
 * @param {(payload: object) => void} fn
 */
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
      console.error('processes: event listener threw', err)
    }
  }
}

function pushOutput(entry, stream, text) {
  pushOutputLines(entry.outputBuffer, stream, text, OUTPUT_BUFFER_CAP)
}

/**
 * Returns a plain-object snapshot of a command's current process state
 * (not persisted — in-memory only). Safe to serialize over IPC.
 * @param {number} commandId
 */
export function status(commandId) {
  const entry = registry.get(commandId)
  if (!entry) return { commandId, status: 'stopped', pid: null, startedAt: null, exitedAt: null, exitCode: null, signal: null, unexpectedExit: false }
  return {
    commandId,
    status: entry.status,
    pid: entry.pid,
    startedAt: entry.startedAt,
    exitedAt: entry.exitedAt ?? null,
    exitCode: entry.exitCode,
    signal: entry.signal,
    unexpectedExit: entry.unexpectedExit,
    cwd: entry.cwd ?? null
  }
}

/**
 * Returns the full registry snapshot (all commands with any in-memory
 * state), keyed by commandId as a plain array. Used to hydrate renderer
 * state on view mount.
 */
export function listStatuses() {
  return Array.from(registry.keys()).map((id) => status(id))
}

/**
 * Returns the bounded ring buffer of recent output lines for a command,
 * for late subscribers (e.g. renderer opens the detail view after the
 * process has already produced output).
 * @param {number} commandId
 */
export function getOutputBuffer(commandId) {
  const entry = registry.get(commandId)
  return entry ? [...entry.outputBuffer] : []
}

/**
 * Resolves the exec/args/cwd/env for a persisted command row, validating
 * that cwd exists. Never builds a shell string — exec and args stay
 * separate all the way into the `spawn` call.
 * @param {object} cmd - row from commands-service.getCommand
 */
function resolveSpawnOptions(cmd) {
  // Modo produção: roda da cópia congelada do deploy, não da pasta
  // viva. Sem deploy aplicado, resolveCommandCwd lança com a
  // instrução de aplicar antes — nunca cai pra pasta original.
  const cwd = resolveCommandCwd(cmd.projectId, cmd.cwd || null)
  const env = { ...process.env, ...(cmd.env || {}) }
  return { exec: cmd.command, args: cmd.args || [], cwd, env }
}

/**
 * Starts the process for a persisted command id. No-op (returns current
 * status) if already running — callers that want a fresh process should
 * call `restart` instead.
 * @param {number} commandId
 */
export function start(commandId, { fromWatchdog = false } = {}) {
  if (!fromWatchdog) {
    // Manual start: user is in control, cancel pending auto-restart
    // and give the watchdog a fresh budget for the next crash.
    stoppedByUser.delete(commandId)
    cancelWatchdogRestart(commandId)
    watchdogState(commandId).attempts = 0
  }
  const existing = registry.get(commandId)
  if (existing && (existing.status === 'running' || existing.status === 'starting')) {
    return status(commandId)
  }

  const cmd = commandsService.getCommand(commandId)
  const { exec, args, cwd, env } = resolveSpawnOptions(cmd)

  const entry = {
    pid: null,
    startedAt: null,
    status: 'starting',
    exitCode: null,
    signal: null,
    unexpectedExit: false,
    child: null,
    stopRequested: false,
    killTimer: null,
    outputBuffer: existing ? existing.outputBuffer : [],
    // Cwd REAL do spawn: origem vigente é fato, não inferência do
    // modo atual (ligar produção com servidor no ar não muda de
    // onde ele está rodando até reiniciar).
    cwd: cwd || null
  }
  registry.set(commandId, entry)
  emit({ type: 'status', commandId, status: 'starting' })

  let child
  try {
    child = spawn(exec, args, {
      cwd: cwd || undefined,
      env,
      // SECURITY: shell is always false. exec/args are always separate
      // arrays/strings coming straight from the persisted row — never a
      // concatenated string passed through a shell.
      shell: false,
      // Makes `child` the leader of its own process group (pgid === pid)
      // on POSIX, so SIGTERM/SIGKILL can be broadcast to the whole tree
      // via `process.kill(-pid, signal)`. We never call child.unref(),
      // so this does NOT orphan the child from our bookkeeping.
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (err) {
    entry.status = 'error'
    emit({ type: 'status', commandId, status: 'error', error: err.message })
    return status(commandId)
  }

  entry.child = child
  entry.pid = child.pid
  entry.startedAt = new Date().toISOString()
  entry.status = 'running'
  emit({ type: 'status', commandId, status: 'running', pid: child.pid, startedAt: entry.startedAt })
  const w = watchdogState(commandId)
  if (w.stableTimer) clearTimeout(w.stableTimer)
  w.stableTimer = setTimeout(() => { w.attempts = 0 }, WATCHDOG_STABLE_MS)

  // Mantém caractere UTF-8 multibyte íntegro quando vem dividido entre chunks.
  child.stdout?.setEncoding('utf-8')
  child.stderr?.setEncoding('utf-8')

  child.stdout?.on('data', (text) => {
    pushOutput(entry, 'stdout', text)
    emit({ type: 'output', commandId, stream: 'stdout', chunk: text })
  })

  child.stderr?.on('data', (text) => {
    pushOutput(entry, 'stderr', text)
    emit({ type: 'output', commandId, stream: 'stderr', chunk: text })
  })

  // Um único finalize idempotente pros três jeitos de um filho acabar:
  //  - 'exit': caminho normal.
  //  - 'error' sem pid: o spawn falhou (ENOENT, cwd sumiu) — o Node
  //    NÃO emite 'exit' nesse caso, só 'error' e depois 'close'.
  //    Sem tratar, a entry ficava 'running' pra sempre, o watchdog
  //    nunca disparava e um stop() esperando 'exit' nunca resolvia.
  //  - 'close' sem 'exit' prévio: rede de segurança pro mesmo caso.
  // 'error' COM pid (ex.: falha ao matar) não finaliza: o processo
  // pode seguir vivo e o 'exit'/'close' dele ainda vem.
  let settled = false
  const finalize = (code, signal, spawnError = null) => {
    if (settled) return
    settled = true
    if (entry.killTimer) {
      clearTimeout(entry.killTimer)
      entry.killTimer = null
    }
    // Stale entry (replaced by a newer start): its exit says nothing
    // about the current process and must not schedule a restart.
    const isCurrent = registry.get(commandId) === entry
    const unexpected = isCurrent && !entry.stopRequested && !stoppedByUser.has(commandId)
    entry.status = spawnError ? 'error' : 'exited'
    entry.exitCode = code
    entry.signal = signal
    entry.unexpectedExit = unexpected
    entry.exitedAt = new Date().toISOString()
    entry.child = null
    if (!isCurrent) return
    const w = watchdogState(commandId)
    if (w.stableTimer) { clearTimeout(w.stableTimer); w.stableTimer = null }
    emit({
      type: 'exit',
      commandId,
      exitCode: code,
      signal,
      unexpectedExit: unexpected,
      ...(spawnError ? { error: spawnError.message } : {})
    })
    emit({
      type: 'status',
      commandId,
      status: entry.status,
      exitCode: code,
      signal,
      unexpectedExit: unexpected,
      ...(spawnError ? { error: spawnError.message } : {})
    })
    // Clean exit (code 0, no signal) is a finished task, not a crash:
    // never resurrect it. Crashes/signals/spawn failures still get
    // the watchdog.
    scheduleOutputCleanup(entry, () => registry.get(commandId) === entry)
    if (unexpected && (spawnError || code !== 0 || signal)) scheduleWatchdogRestart(commandId)
  }

  child.on('error', (err) => {
    if (!child.pid) finalize(null, null, err)
    else console.error(`processes: child error for command ${commandId}`, err)
  })
  child.on('exit', (code, signal) => finalize(code, signal))
  child.on('close', (code, signal) => finalize(code, signal))
  return status(commandId)
}

/**
 * Sends `signal` to the whole process group led by `pid` (POSIX only).
 * Negative pid targets the group. Swallows ESRCH (already dead).
 * @param {number} pid
 * @param {NodeJS.Signals} signal
 */
function killGroup(pid, signal) {
  try {
    process.kill(-pid, signal)
  } catch (err) {
    if (err.code !== 'ESRCH') throw err
  }
}

/**
 * Stops a running command: SIGTERM to the whole process group, then
 * SIGKILL after a grace period if it hasn't exited. Resolves once the
 * process has actually exited (or immediately if it wasn't running).
 * @param {number} commandId
 */
export function stop(commandId) {
  // Intent first, even if nothing is running right now: a pending
  // watchdog timer or a late exit event must not undo this Parar.
  stoppedByUser.add(commandId)
  cancelWatchdogRestart(commandId)
  watchdogState(commandId).attempts = 0
  const entry = registry.get(commandId)
  if (!entry || entry.status !== 'running' || !entry.pid) {
    return Promise.resolve(status(commandId))
  }

  entry.stopRequested = true
  const pid = entry.pid

  return new Promise((resolve) => {
    const child = entry.child
    if (!child) {
      resolve(status(commandId))
      return
    }

    // 'exit' nem sempre vem (spawn que falhou só emite error/close):
    // qualquer um dos três encerra a espera. Os handlers de finalize
    // foram registrados no start(), antes destes, então o status já
    // está atualizado quando o resolve roda.
    let done = false
    const finish = () => {
      if (done) return
      done = true
      resolve(status(commandId))
    }
    child.once('exit', finish)
    child.once('close', finish)
    child.once('error', finish)

    try {
      killGroup(pid, 'SIGTERM')
    } catch (err) {
      console.error(`processes: SIGTERM failed for command ${commandId}`, err)
    }
    entry.killTimer = setTimeout(() => {
      try {
        killGroup(pid, 'SIGKILL')
      } catch (err) {
        console.error(`processes: SIGKILL failed for command ${commandId}`, err)
      }
    }, STOP_GRACE_MS)
  })
}

/**
 * Stops then starts a command. Documented no-op semantics: if the
 * command isn't running, this just starts it (stop() is a cheap no-op
 * for a non-running entry).
 * @param {number} commandId
 */
export async function restart(commandId) {
  await stop(commandId)
  return start(commandId)
}

/**
 * Stops and clears every tracked process. Called from `before-quit` so
 * nothing is left running (or orphaned as a child-of-children) after
 * the app exits.
 */
export async function stopAll() {
  quitting = true
  for (const w of watchdog.values()) {
    if (w.timer) clearTimeout(w.timer)
    if (w.stableTimer) clearTimeout(w.stableTimer)
  }
  const ids = Array.from(registry.keys())
  await Promise.all(ids.map((id) => stop(id)))
}

// ---------------------------------------------------------------------
// HTTP health check — DELIBERATELY SEPARATE from process status.
//
// A command's process can be "running" (the child PID exists) while the
// thing it starts is not yet listening, crashed internally without
// exiting, or listening on a different port than expected. Conversely a
// URL can be reachable without us having spawned anything (e.g. another
// instance already running). We never infer process status from this,
// and never infer this from process status — it is purely an optional,
// user-configured HTTP GET.
// ---------------------------------------------------------------------

const HEALTH_CHECK_TIMEOUT_MS = 4000

/**
 * Performs a plain HTTP(S) GET against `url` and reports reachability.
 * Pure network probe — does not touch the process registry at all.
 * @param {string} url
 * @returns {Promise<{ reachable: boolean, statusCode: number|null, error: string|null, checkedAt: string }>}
 */
export function healthCheck(url) {
  const checkedAt = new Date().toISOString()
  return new Promise((resolve) => {
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      resolve({ reachable: false, statusCode: null, error: 'Invalid health_url', checkedAt })
      return
    }

    const requester = parsed.protocol === 'https:' ? httpsRequest : httpRequest
    const req = requester(parsed, { method: 'GET', timeout: HEALTH_CHECK_TIMEOUT_MS }, (res) => {
      resolve({ reachable: res.statusCode < 500, statusCode: res.statusCode, error: null, checkedAt })
      res.resume()
    })

    req.on('timeout', () => {
      req.destroy(new Error('timeout'))
    })

    req.on('error', (err) => {
      resolve({ reachable: false, statusCode: null, error: err.message, checkedAt })
    })

    req.end()
  })
}

/**
 * Convenience wrapper: resolves a command's persisted health_url (if
 * any) and runs the HTTP probe against it. Throws if the command has no
 * health_url configured — callers (IPC handler / renderer) are expected
 * to only surface this action when one is set.
 * @param {number} commandId
 */
export function healthCheckForCommand(commandId) {
  const cmd = commandsService.getCommand(commandId)
  if (!cmd.healthUrl) {
    throw new Error(`Command ${commandId} has no health_url configured`)
  }
  return healthCheck(cmd.healthUrl)
}
