// JSON Explorer service — pure(ish) file-system + parsing logic for the
// json:* IPC namespace. No dialog/BrowserWindow concerns here (those
// live in handlers.js); this module only knows how to read, validate,
// format and write JSON files safely.
//
// Design rules (match the rest of the app's "never surprise the user"
// posture):
//   - Nothing is ever written to disk except from `saveJsonFile`, which
//     is only ever called from the explicit `json:save` / `json:saveAs`
//     handlers — never as a side effect of read/validate/format.
//   - Files are capped at MAX_FILE_SIZE_BYTES before we even attempt to
//     read them, so a huge/corrupt file can't OOM the main process.
//   - Parse errors are turned into a structured { message, line, column,
//     offset } shape instead of letting a raw SyntaxError (with a
//     useless/engine-specific message) cross the IPC boundary.

import fs from 'node:fs/promises'
import path from 'node:path'

export const MAX_FILE_SIZE_BYTES = 15 * 1024 * 1024 // ~15 MB

/**
 * Asserts `target` is an absolute path to a real, regular file, and
 * that it is within the size cap. Throws a descriptive Error otherwise.
 * @param {string} target
 * @returns {Promise<import('node:fs').Stats>}
 */
async function statRegularFile(target) {
  if (!path.isAbsolute(target)) {
    throw new Error(`Expected an absolute file path, got "${target}"`)
  }

  let stats
  try {
    stats = await fs.stat(target)
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      throw new Error(`File not found: ${target}`)
    }
    throw new Error(`Unable to access "${target}": ${err.message}`)
  }

  if (!stats.isFile()) {
    throw new Error(`Not a regular file: ${target}`)
  }

  if (stats.size > MAX_FILE_SIZE_BYTES) {
    const mb = (stats.size / (1024 * 1024)).toFixed(1)
    const capMb = (MAX_FILE_SIZE_BYTES / (1024 * 1024)).toFixed(0)
    throw new Error(
      `File is too large to open (${mb} MB, limit is ${capMb} MB). ` +
        `Open it in an external editor instead.`
    )
  }

  return stats
}

/**
 * Reads a JSON file from disk after validating its path/size. Returns
 * the raw text content plus basic metadata — does NOT parse it, so a
 * syntactically invalid file can still be opened for editing.
 * @param {string} filePath
 * @returns {Promise<{ path: string, name: string, size: number, mtime: string, content: string }>}
 */
export async function readJsonFile(filePath) {
  const stats = await statRegularFile(filePath)
  const content = await fs.readFile(filePath, 'utf8')
  return {
    path: filePath,
    name: path.basename(filePath),
    size: stats.size,
    mtime: stats.mtime.toISOString(),
    content
  }
}

/**
 * Converts a character offset within `text` into a 1-based { line,
 * column } pair.
 * @param {string} text
 * @param {number} offset
 */
function offsetToLineColumn(text, offset) {
  const clamped = Math.max(0, Math.min(offset, text.length))
  let line = 1
  let lastNewlineIndex = -1
  for (let i = 0; i < clamped; i++) {
    if (text[i] === '\n') {
      line++
      lastNewlineIndex = i
    }
  }
  const column = clamped - lastNewlineIndex
  return { line, column }
}

/**
 * Attempts to recover a character offset from a native JSON.parse
 * SyntaxError message. There's no stable structured API for this, and
 * the message format has changed across V8/Node versions:
 *   - Older/simple form: "Unexpected token } in JSON at position 42"
 *   - "Unexpected end of JSON input" (no position at all — end of text)
 *   - Newer V8 (Node 20+) form, which instead quotes a snippet of the
 *     source starting at (or, if truncated with a leading "...",
 *     somewhere within) the offending position and omits a position
 *     entirely, e.g.:
 *       `Unexpected token '}', "{"a":1, "b" }" is not valid JSON`
 *       `Unexpected token '\n', ..."  "d": tru\n  }\n}" is not valid JSON`
 * We try, in order: an explicit "position N"; the quoted snippet
 * located back within the original text (its start index in `text` IS
 * the real offset, whether or not it was itself truncated with a
 * leading "..."); then "end of input" mapping to the end of the text;
 * finally fall back to offset 0 rather than throw.
 * @param {string} message
 * @param {string} text - the original source text being parsed, used
 *   to resolve snippet-based messages back to a real offset.
 * @returns {number}
 */
function extractOffsetFromSyntaxError(message, text) {
  const positionMatch = /position\s+(\d+)/i.exec(message)
  if (positionMatch) return Number(positionMatch[1])

  if (/end of JSON input/i.test(message)) {
    return text.length
  }

  // Newer V8 message: quotes a snippet of the source, optionally
  // prefixed with "..." if it was truncated from the left, always
  // immediately followed by `" is not valid JSON`.
  const snippetMatch = /\.\.\."((?:[^"\\]|\\.)*)"\s+is not valid JSON/i.exec(message) ||
    /"((?:[^"\\]|\\.)*)"\s+is not valid JSON/i.exec(message)
  if (snippetMatch) {
    const snippet = snippetMatch[1]
    // The message snippet escapes quotes as \" — undo that so it can
    // be matched against the raw source text.
    const unescaped = snippet.replace(/\\"/g, '"')
    if (unescaped.length > 0) {
      const found = text.indexOf(unescaped)
      if (found >= 0) return found
    }
  }

  return 0
}

/**
 * Validates whether `text` parses as JSON. Never throws — always
 * returns a result object so handlers can forward it to the renderer
 * directly without a try/catch indirection.
 * @param {string} text
 * @returns {{ valid: true, value: unknown } | { valid: false, error: { message: string, line: number, column: number, offset: number } }}
 */
export function validateJsonText(text) {
  if (typeof text !== 'string') {
    return {
      valid: false,
      error: { message: 'Content must be a string', line: 1, column: 1, offset: 0 }
    }
  }
  try {
    const value = JSON.parse(text)
    return { valid: true, value }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const offset = extractOffsetFromSyntaxError(message, text)
    const { line, column } = offsetToLineColumn(text, offset)
    return { valid: false, error: { message, line, column, offset } }
  }
}

/**
 * Pretty-prints JSON text with 2-space indentation. Throws if the text
 * is not valid JSON — callers should validate first if they want a
 * structured error instead.
 * @param {string} text
 * @returns {string}
 */
export function formatJsonText(text) {
  const result = validateJsonText(text)
  if (!result.valid) {
    const err = new Error(result.error.message)
    err.jsonError = result.error
    throw err
  }
  return JSON.stringify(result.value, null, 2)
}

/**
 * Minifies JSON text (no whitespace). Throws if invalid.
 * @param {string} text
 * @returns {string}
 */
export function minifyJsonText(text) {
  const result = validateJsonText(text)
  if (!result.valid) {
    const err = new Error(result.error.message)
    err.jsonError = result.error
    throw err
  }
  return JSON.stringify(result.value)
}

/**
 * Searches a parsed JSON value for keys or stringified scalar values
 * containing `query` (case-insensitive substring match). Returns a
 * flat list of matches with a dotted/bracketed path string, capped at
 * `limit` results so a huge file + broad query can't blow up the
 * renderer with an enormous array.
 * @param {unknown} value
 * @param {string} query
 * @param {number} [limit]
 * @returns {Array<{ path: string, matchType: 'key'|'value', key: string|number|null, value: unknown }>}
 */
export function searchJsonValue(value, query, limit = 500) {
  const needle = String(query ?? '').toLowerCase()
  const results = []
  if (!needle) return results

  function isMatchableScalar(v) {
    return v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
  }

  function visit(node, currentPath) {
    if (results.length >= limit) return

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        if (results.length >= limit) return
        visit(node[i], `${currentPath}[${i}]`)
      }
      return
    }

    if (node !== null && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) {
        if (results.length >= limit) return
        const childPath = currentPath ? `${currentPath}.${key}` : key
        if (String(key).toLowerCase().includes(needle)) {
          results.push({ path: childPath, matchType: 'key', key, value: child })
        }
        visit(child, childPath)
      }
      return
    }

    if (isMatchableScalar(node) && String(node).toLowerCase().includes(needle)) {
      results.push({ path: currentPath || '(root)', matchType: 'value', key: null, value: node })
    }
  }

  visit(value, '')
  return results
}

/**
 * Writes `content` to `filePath`. Callers MUST have already validated
 * that `content` parses as JSON — this function re-validates as a last
 * line of defense so a bug upstream can never corrupt a file on disk
 * with invalid JSON.
 * @param {string} filePath
 * @param {string} content
 * @returns {Promise<{ path: string, size: number, mtime: string }>}
 */
export async function saveJsonFile(filePath, content) {
  if (!path.isAbsolute(filePath)) {
    throw new Error(`Expected an absolute file path, got "${filePath}"`)
  }
  if (typeof content !== 'string') {
    throw new Error('Content must be a string')
  }

  const result = validateJsonText(content)
  if (!result.valid) {
    const err = new Error(`Refusing to save invalid JSON: ${result.error.message}`)
    err.jsonError = result.error
    throw err
  }

  const byteSize = Buffer.byteLength(content, 'utf8')
  if (byteSize > MAX_FILE_SIZE_BYTES) {
    const mb = (byteSize / (1024 * 1024)).toFixed(1)
    const capMb = (MAX_FILE_SIZE_BYTES / (1024 * 1024)).toFixed(0)
    throw new Error(`Content is too large to save (${mb} MB, limit is ${capMb} MB).`)
  }

  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, content, 'utf8')
  const stats = await fs.stat(filePath)
  return { path: filePath, size: stats.size, mtime: stats.mtime.toISOString() }
}
