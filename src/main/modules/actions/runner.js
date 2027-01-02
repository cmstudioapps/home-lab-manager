// Action runner — Stage 6.
//
// Executes persisted `actions` rows (see service.js). Mirrors the
// Stage-4 process manager's safety invariant exactly:
//
//   - We ALWAYS spawn with `child_process.spawn(exec, argsArray, { shell: false })`.
//     Never `exec`/`execSync`, never `shell: true`, never a concatenated
//     command string. `exec` and `args` come from the persisted row as
//     separate fields and are passed straight through to `spawn`
//     unmodified.
//   - IPC handlers (see handlers.js) only ever accept an `actionId` (a
//     positive integer referencing an `actions` row). The main process
//     loads that row from SQLite and decides what to run. There is no
//     code path from renderer input to an arbitrary executable/argv.
//
// Most actions are one-shot (backup, clear temp, run tests) and simply
// exit on their own — the renderer is told the exit code and whether it
// was a success (code 0) or failure. Some actions are long-running
// (start a server) and behave like a Stage-4 managed process: they stay
// "running" until stopped explicitly. Either way the same registry and
// event stream handle both cases; the renderer doesn't need to know in
// advance which kind an action is.
//
// Kill-tree approach is identical to processes/manager.js: spawn with
// `detached: true` (process group leader on POSIX) and signal the whole
// group via `process.kill(-pid, signal)` so wrapper scripts/child
// processes are reaped too. We never call `child.unref()`, so children
// stay tracked and are reaped on `before-quit`.

import { spawn } from 'node:child_process'
import * as actionsService from './service.js'
import { resolverCwdAcao } from './origin.js'
import * as deploy from '../deploy/service.js'
import * as processManager from '../processes/manager.js'
import { listCommands } from '../projects/commands-service.js'
import { pushOutputLines, scheduleOutputCleanup } from '../../core/output-buffer.js'

/** Ring-buffer cap (lines) kept per action for late subscribers. */
const OUTPUT_BUFFER_CAP = 500

/** Grace period between SIGTERM and SIGKILL escalation, in ms. */
const STOP_GRACE_MS = 5000

/** @typedef {{ pid: number|null, startedAt: string|null, status: string, exitCode: number|null, signal: string|null, child: import('node:child_process').ChildProcess|null, stopRequested: boolean, killTimer: NodeJS.Timeout|null, outputBuffer: Array<{stream:string,line:string,at:number}> }} RunEntry */

/** @type {Map<number, RunEntry>} actionId -> running/last-known run info */
const registry = new Map()

/** @type {Array<(payload: object) => void>} */
const listeners = []

/**
 * Registers a listener invoked for every action run event (status
 * changes, output chunks, exits). Used by main/index.js to forward
 * events to all renderer windows via webContents.send on a dedicated
 * `actions:event` channel. Returns an unsubscribe fn.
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
      console.error('actions: event listener threw', err)
    }
  }
}

function pushOutput(entry, stream, text) {
  pushOutputLines(entry.outputBuffer, stream, text, OUTPUT_BUFFER_CAP)
}

/**
 * Returns a plain-object snapshot of an action's current run state (not
 * persisted — in-memory only). Safe to serialize over IPC.
 * @param {number} actionId
 */
export function status(actionId) {
  const entry = registry.get(actionId)
  if (!entry) {
    return { actionId, status: 'idle', pid: null, startedAt: null, exitCode: null, signal: null }
  }
  return {
    actionId,
    status: entry.status,
    pid: entry.pid,
    startedAt: entry.startedAt,
    exitCode: entry.exitCode,
    signal: entry.signal,
    pasta: entry.pasta ?? null
  }
}

/**
 * Returns the bounded ring buffer of recent output lines for an action,
 * for late subscribers (e.g. renderer opens the output panel after the
 * action has already produced output).
 * @param {number} actionId
 */
export function getOutputBuffer(actionId) {
  const entry = registry.get(actionId)
  return entry ? [...entry.outputBuffer] : []
}

/**
 * Resolves the exec/args/cwd/env for a persisted action row, validating
 * nothing further here (service.js already validated cwd existence at
 * save time). cwd falls back to the project's directory for project
 * actions, or the user's home directory for global actions with no cwd
 * configured. Never builds a shell string — exec and args stay separate
 * all the way into the `spawn` call.
 * @param {object} action - row from service.getAction
 */
function resolveSpawnOptions(action, escolha) {
  const env = { ...process.env, ...(action.env || {}) }
  if (!action.projectId || !action.projectDirectory) {
    // Ação global: cwd é o caminho escolhido, literal.
    return { exec: action.command, args: action.args || [], cwd: action.cwd || homeFallback(), env, pasta: null }
  }
  // Ação do projeto segue a origem vigente, igual terminal/editor/
  // arquivos: rodando na cópia isolada roda nela, rodando na
  // original nela, parado quem clicou escolheu (escolha), automação
  // segue o modo produção. Cwd fora da árvore = fixo escolhido.
  const settings = deploy.getProjectDeploySettings(action.projectId)
  const hasDeployment = deploy.hasDeployment(action.projectId)
  const ids = new Set(listCommands(action.projectId).map((c) => c.id))
  const statuses = processManager.listStatuses().filter((st) => ids.has(st.commandId))
  const running = statuses.some((st) => st.status === 'running' || st.status === 'starting')
  // Origem real do processo no ar (cwd do spawn), não o modo atual.
  const snapshotDir = hasDeployment ? deploy.currentSnapshotDir(action.projectId) : null
  const cwds = statuses.filter((st) => st.status === 'running' || st.status === 'starting').map((st) => st.cwd).filter(Boolean)
  const rodandoIsolado = cwds.length && snapshotDir
    ? cwds.some((c) => c === snapshotDir || c.startsWith(snapshotDir + '/'))
    : null
  const resolvido = resolverCwdAcao({
    cwd: action.cwd,
    projectDirectory: action.projectDirectory,
    snapshotDir,
    productionMode: rodandoIsolado === null ? settings.productionMode : rodandoIsolado,
    hasDeployment,
    running,
    escolha
  })
  if (resolvido.precisaEscolher) {
    throw new Error(
      'O servidor está parado e existe cópia isolada: escolha se a ação roda em Produção (cópia isolada) ou Desenvolvimento (pasta original).'
    )
  }
  return {
    exec: action.command,
    args: action.args || [],
    cwd: resolvido.cwd || homeFallback(),
    env,
    pasta: { tipo: resolvido.tipo, caminho: resolvido.cwd }
  }
}

function homeFallback() {
  return process.env.HOME || process.env.USERPROFILE || undefined
}

/**
 * Starts (runs) the action for a persisted action id. No-op (returns
 * current status) if already running.
 * @param {number} actionId
 */
export function run(actionId, escolha = null) {
  const existing = registry.get(actionId)
  if (existing && (existing.status === 'running' || existing.status === 'starting')) {
    return status(actionId)
  }

  const action = actionsService.getAction(actionId)
  const { exec, args, cwd, env, pasta } = resolveSpawnOptions(action, escolha)

  const entry = {
    pid: null,
    startedAt: null,
    status: 'starting',
    exitCode: null,
    signal: null,
    child: null,
    stopRequested: false,
    killTimer: null,
    outputBuffer: existing ? existing.outputBuffer : [],
    pasta
  }
  registry.set(actionId, entry)
  emit({ type: 'status', actionId, status: 'starting', pasta })

  let child
  try {
    child = spawn(exec, args, {
      cwd,
      env,
      // SECURITY: shell is always false. exec/args are always separate
      // arrays/strings coming straight from the persisted row — never a
      // concatenated string passed through a shell.
      shell: false,
      // Makes `child` the leader of its own process group (pgid === pid)
      // on POSIX, so SIGTERM/SIGKILL can be broadcast to the whole tree
      // via `process.kill(-pid, signal)`. We never call child.unref(),
      // so this does NOT orphan the child from our bookkeeping — it is
      // still reaped on before-quit via stopAll().
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (err) {
    entry.status = 'error'
    emit({ type: 'status', actionId, status: 'error', error: err.message })
    return status(actionId)
  }

  entry.child = child
  entry.pid = child.pid
  entry.startedAt = new Date().toISOString()
  entry.status = 'running'
  emit({ type: 'status', actionId, status: 'running', pid: child.pid, startedAt: entry.startedAt })

  // Mantém caractere UTF-8 multibyte íntegro quando vem dividido entre chunks.
  child.stdout?.setEncoding('utf-8')
  child.stderr?.setEncoding('utf-8')

  child.stdout?.on('data', (text) => {
    pushOutput(entry, 'stdout', text)
    emit({ type: 'output', actionId, stream: 'stdout', chunk: text })
  })

  child.stderr?.on('data', (text) => {
    pushOutput(entry, 'stderr', text)
    emit({ type: 'output', actionId, stream: 'stderr', chunk: text })
  })

  // Mesmo finalize idempotente de processes/manager.js: spawn que
  // falha (ENOENT) emite 'error'+'close', nunca 'exit' — sem tratar,
  // a action ficava 'running' pra sempre e stop() nunca resolvia.
  let settled = false
  const finalize = (code, signal, spawnError = null) => {
    if (settled) return
    settled = true
    if (entry.killTimer) {
      clearTimeout(entry.killTimer)
      entry.killTimer = null
    }
    entry.status = spawnError ? 'error' : 'exited'
    entry.exitCode = code
    entry.signal = signal
    entry.child = null
    emit({
      type: 'exit',
      actionId,
      exitCode: code,
      signal,
      success: !spawnError && code === 0,
      ...(spawnError ? { error: spawnError.message } : {})
    })
    scheduleOutputCleanup(entry, () => registry.get(actionId) === entry)
    emit({
      type: 'status',
      actionId,
      status: entry.status,
      exitCode: code,
      signal,
      ...(spawnError ? { error: spawnError.message } : {})
    })
  }

  child.on('error', (err) => {
    if (!child.pid) finalize(null, null, err)
    else console.error(`actions: child error for action ${actionId}`, err)
  })
  child.on('exit', (code, signal) => finalize(code, signal))
  child.on('close', (code, signal) => finalize(code, signal))
  return status(actionId)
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
 * Stops a running action: SIGTERM to the whole process group, then
 * SIGKILL after a grace period if it hasn't exited. Resolves once the
 * process has actually exited (or immediately if it wasn't running).
 * @param {number} actionId
 */
export function stop(actionId) {
  const entry = registry.get(actionId)
  if (!entry || entry.status !== 'running' || !entry.pid) {
    return Promise.resolve(status(actionId))
  }

  entry.stopRequested = true
  const pid = entry.pid

  return new Promise((resolve) => {
    const child = entry.child
    if (!child) {
      resolve(status(actionId))
      return
    }

    let done = false
    const finish = () => {
      if (done) return
      done = true
      resolve(status(actionId))
    }
    child.once('exit', finish)
    child.once('close', finish)
    child.once('error', finish)

    try {
      killGroup(pid, 'SIGTERM')
    } catch (err) {
      console.error(`actions: SIGTERM failed for action ${actionId}`, err)
    }
    entry.killTimer = setTimeout(() => {
      try {
        killGroup(pid, 'SIGKILL')
      } catch (err) {
        console.error(`actions: SIGKILL failed for action ${actionId}`, err)
      }
    }, STOP_GRACE_MS)
  })
}

/**
 * Stops and clears every tracked action run. Called from `before-quit`
 * so nothing spawned by an action (or orphaned as a child-of-children)
 * is left running after the app exits.
 */
export async function stopAll() {
  const ids = Array.from(registry.keys())
  await Promise.all(ids.map((id) => stop(id)))
}
