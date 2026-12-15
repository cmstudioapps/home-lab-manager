// Log appender — Stage 5.
//
// Subscribes to the Stage-4 process manager's output events and writes
// them to per-command log files on disk, so history survives past the
// in-memory ring buffer (processes/manager.js#OUTPUT_BUFFER_CAP) and
// past app restarts, without ever holding a command's full history in
// memory at once.
//
// STORAGE FORMAT (documented, single choice): one file per command at
//   <userData>/logs/<projectId>/<commandId>.log
// Each produced line becomes exactly one line in the file, formatted as
//   <ISO-8601 timestamp>\t<stream>\t<text>\n
// i.e. a tab-separated "line record" with an explicit stream tag
// (stdout/stderr) and timestamp prefix, rather than two separate files.
// This was chosen over separate stdout.log/stderr.log files because the
// log viewer's main job is showing interleaved, chronologically ordered
// output with a stream filter — a single file keeps that ordering
// trivial to reconstruct while still letting reader.js filter by
// stream per line. `\r` is stripped and embedded `\n`/`\t` in the text
// itself are escaped so the tab/newline framing stays unambiguous.
//
// ROTATION: capped at MAX_LOG_BYTES (default 5 MB) per file. Checked
// right after each append; if the file is over the cap, we trim the
// oldest ~25% of lines in one pass (read once, slice, rewrite) rather
// than trimming on every single write, which keeps steady-state writes
// a cheap O(1) appendFileSync call.

import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

/** Default per-command log file cap, in bytes. */
export const DEFAULT_MAX_LOG_BYTES = 5 * 1024 * 1024

/** Fraction of the file trimmed (from the start) once the cap is exceeded. */
const TRIM_FRACTION = 0.25

/** @type {(() => void) | null} */
let unsubscribeFromProcessEvents = null

function logsRootDir() {
  return path.join(app.getPath('userData'), 'logs')
}

/**
 * @param {number} projectId
 * @param {number} commandId
 */
export function logFilePath(projectId, commandId) {
  return path.join(logsRootDir(), String(projectId), `${commandId}.log`)
}

function ensureDirFor(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
}

/**
 * Escapes the framing characters (tab, newline, carriage return) inside
 * a single output line so the `timestamp\tstream\ttext` record stays
 * unambiguous to parse back out. Reversed by reader.js.
 * @param {string} text
 */
function escapeLineText(text) {
  return text.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\r/g, '').replace(/\n/g, '\\n')
}

/**
 * Appends one or more already-split lines to a command's log file, then
 * checks (cheaply, via a single fs.statSync) whether rotation is due.
 * @param {number} projectId
 * @param {number} commandId
 * @param {'stdout'|'stderr'} stream
 * @param {string[]} lines
 * @param {number} [maxBytes]
 */
export function appendLines(projectId, commandId, stream, lines, maxBytes = DEFAULT_MAX_LOG_BYTES) {
  if (lines.length === 0) return

  const filePath = logFilePath(projectId, commandId)
  ensureDirFor(filePath)

  const now = new Date().toISOString()
  const block = lines.map((line) => `${now}\t${stream}\t${escapeLineText(line)}\n`).join('')
  fs.appendFileSync(filePath, block, 'utf-8')

  rotateIfNeeded(filePath, maxBytes)
}

/**
 * Rotates (trims) a log file in place if it exceeds `maxBytes`. Reads
 * the file once (bounded by maxBytes, which is itself a small, fixed
 * cap — never "all of history", since history beyond the cap has
 * already been discarded by definition), drops the oldest
 * `TRIM_FRACTION` of lines, and rewrites. This is the only operation
 * here that reads a whole file into memory, and it is bounded by
 * `maxBytes` (default 5 MB) — never by the unbounded history a long-
 * running process could otherwise produce.
 * @param {string} filePath
 * @param {number} maxBytes
 */
function rotateIfNeeded(filePath, maxBytes) {
  let size
  try {
    size = fs.statSync(filePath).size
  } catch {
    return
  }
  if (size <= maxBytes) return

  const content = fs.readFileSync(filePath, 'utf-8')
  const lines = content.split('\n')
  // split() on a trailing-\n file yields a final '' element; drop it so
  // we don't count/keep a phantom empty line.
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()

  const dropCount = Math.ceil(lines.length * TRIM_FRACTION)
  const trimmed = lines.slice(dropCount)
  fs.writeFileSync(filePath, trimmed.length > 0 ? trimmed.join('\n') + '\n' : '', 'utf-8')
}

/**
 * Truncates a command's log file to empty (the renderer's "Limpar log"
 * action). No-op if the file doesn't exist yet.
 * @param {number} projectId
 * @param {number} commandId
 */
export function clearLog(projectId, commandId) {
  const filePath = logFilePath(projectId, commandId)
  try {
    fs.writeFileSync(filePath, '', 'utf-8')
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
}

/**
 * Wires the appender to the process manager's event stream: every
 * `output` event for a command gets written through to its log file.
 * Resolves projectId via the provided lookup (commandId -> projectId)
 * since the process manager's events only carry commandId.
 * @param {{ onEvent: (fn: (payload: object) => void) => () => void }} processManager
 * @param {(commandId: number) => number | null} resolveProjectId
 */
export function wireToProcessManager(processManager, resolveProjectId) {
  if (unsubscribeFromProcessEvents) return

  unsubscribeFromProcessEvents = processManager.onEvent((payload) => {
    if (!payload || payload.type !== 'output') return
    const projectId = resolveProjectId(payload.commandId)
    if (!projectId) return

    const lines = payload.chunk.split(/\r?\n/).filter((l, i, arr) => !(i === arr.length - 1 && l === ''))
    if (lines.length === 0) return

    try {
      appendLines(projectId, payload.commandId, payload.stream, lines)
    } catch (err) {
      console.error('logs: failed to append output', err)
    }
  })
}

/** Test/shutdown helper — unsubscribes from the process manager. */
export function unwire() {
  if (unsubscribeFromProcessEvents) {
    unsubscribeFromProcessEvents()
    unsubscribeFromProcessEvents = null
  }
}
