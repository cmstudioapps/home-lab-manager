// Terminal manager — Stage 5.
//
// PTY session registry backing the "Terminal" top-level view: a set of
// independent, manually-driven interactive shells (bash by default),
// each with real line-discipline/job-control behavior (job control,
// Ctrl-C, interactive REPLs, etc.) because they are backed by a real
// pseudo-terminal via `node-pty`, not a plain pipe.
//
// SECURITY NOTE — this is intentionally the one place in the app that
// spawns an interactive shell:
//   - It is isolated to this module. The renderer never gets access to
//     node-pty or ipcRenderer directly (see preload/index.js and
//     modules/terminal/handlers.js) — only named functions
//     (create/write/resize/kill) that take a sessionId + plain data.
//   - There is no "run this command by id" path here — that's the
//     separate, non-interactive `processes` module (Stage 4), which
//     only ever executes persisted `project_commands` rows with
//     `shell: false`. This module is a manual, user-typed shell; it
//     does not accept a command to execute, only keystrokes to forward
//     to a shell the user already has access to.
//   - cols/rows are validated as positive integers before being passed
//     to node-pty; sessionId is validated as a string that must exist
//     in the registry before any operation is applied.

import os from 'node:os'
import { createRequire } from 'node:module'

/** Default shell fallback when $SHELL isn't set (should be rare on Linux). */
const DEFAULT_SHELL = '/bin/bash'

/** Hard caps so a malformed resize call can't be used to exhaust memory. */
const MIN_DIM = 1
const MAX_DIM = 1000

let nextId = 1

// node-pty é nativo e pesado: só carrega quando o primeiro terminal
// abre. Quem só inicia servidor não paga isso na RAM.
let ptyModule = null
function loadPty() {
  if (!ptyModule) ptyModule = createRequire(import.meta.url)('node-pty')
  return ptyModule
}

/** @typedef {{ id: string, proc: import('node-pty').IPty, cols: number, rows: number }} Session */

/** @type {Map<string, Session>} */
const sessions = new Map()

/** @type {Array<(payload: object) => void>} */
const listeners = []

/**
 * Registers a listener invoked for every terminal event (data chunks,
 * exits). Used by main/index.js to forward events to all renderer
 * windows via webContents.send. Returns an unsubscribe fn.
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
      console.error('terminal: event listener threw', err)
    }
  }
}

function clampDim(value, fallback) {
  const num = Number(value)
  if (!Number.isInteger(num) || num < MIN_DIM) return fallback
  return Math.min(num, MAX_DIM)
}

/**
 * Spawns a new PTY session running the user's shell (or `shell` if
 * given — still just a path to an existing executable on disk, never a
 * string built from renderer-controlled command text).
 * @param {{ shell?: string, cwd?: string, cols?: number, rows?: number, env?: Record<string,string> }} [options]
 * @returns {{ id: string, shell: string, cwd: string, cols: number, rows: number }}
 */
export function create(options = {}) {
  const shell = typeof options.shell === 'string' && options.shell.length > 0
    ? options.shell
    : process.env.SHELL || DEFAULT_SHELL
  const cwd = typeof options.cwd === 'string' && options.cwd.length > 0 ? options.cwd : os.homedir()
  const cols = clampDim(options.cols, 80)
  const rows = clampDim(options.rows, 24)

  const id = String(nextId++)

  const proc = loadPty().spawn(shell, [], {
    name: 'xterm-256color',
    cols,
    rows,
    cwd,
    env: { ...process.env, ...(options.env || {}) }
  })

  const session = { id, proc, cols, rows }
  sessions.set(id, session)

  proc.onData((data) => {
    emit({ type: 'data', sessionId: id, data })
  })

  proc.onExit(({ exitCode, signal }) => {
    sessions.delete(id)
    emit({ type: 'exit', sessionId: id, exitCode: exitCode ?? null, signal: signal ?? null })
  })

  return { id, shell, cwd, cols, rows }
}

function getSessionOrThrow(sessionId) {
  const session = sessions.get(sessionId)
  if (!session) throw new Error(`Terminal session "${sessionId}" not found`)
  return session
}

/**
 * Forwards keystrokes/pasted text to a session's PTY stdin. `data` is
 * raw text (may include control characters) — never interpreted, just
 * written straight to the pseudo-terminal, exactly as a real terminal
 * emulator would.
 * @param {string} sessionId
 * @param {string} data
 */
export function write(sessionId, data) {
  const session = getSessionOrThrow(sessionId)
  session.proc.write(data)
}

/**
 * Resizes a session's PTY. Both dimensions are clamped server-side
 * regardless of what the renderer's fit-addon computed.
 * @param {string} sessionId
 * @param {number} cols
 * @param {number} rows
 */
export function resize(sessionId, cols, rows) {
  const session = getSessionOrThrow(sessionId)
  const nextCols = clampDim(cols, session.cols)
  const nextRows = clampDim(rows, session.rows)
  session.proc.resize(nextCols, nextRows)
  session.cols = nextCols
  session.rows = nextRows
}

/**
 * Kills a session's PTY process. No-op if the session is already gone
 * (e.g. the shell already exited on its own).
 * @param {string} sessionId
 */
export function kill(sessionId) {
  const session = sessions.get(sessionId)
  if (!session) return
  try {
    session.proc.kill()
  } catch (err) {
    // Already dead — nothing to do.
    if (err && err.code !== 'ESRCH') console.error('terminal: kill failed', err)
  }
  sessions.delete(sessionId)
}

/**
 * Kills every open session. Called from `before-quit` so no shell is
 * left running (detached from any window) after the app exits.
 */
export function killAll() {
  for (const id of Array.from(sessions.keys())) kill(id)
}
