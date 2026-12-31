// Log reader — Stage 5.
//
// Reads bounded pages of lines from a command's on-disk log file
// (written by appender.js) WITHOUT ever loading the whole file into
// memory. Two read modes:
//
//   - Tail mode (no cursor given): reads the last `limit` matching
//     lines by scanning the file backwards in fixed-size chunks
//     (CHUNK_BYTES) until either enough matching lines are found or
//     the start of the file is reached. Memory use is bounded by
//     CHUNK_BYTES, not by file size.
//   - Cursor mode (`before` byte offset given, used for "load older"
//     pagination): same backward chunked scan, but starting from
//     `before` instead of the end of the file, so scrolling up through
//     history never re-reads already-seen bytes from the front.
//
// Both modes use `fs.readSync` against a small fixed-size buffer in a
// loop — at no point is `fs.readFileSync`/full-file read used here.
// Filtering (by stream) and substring search are applied per-line as
// each chunk is parsed, so a search over a large file still only ever
// holds one chunk's worth of raw bytes plus the already-matched page
// in memory.

import fs from 'node:fs'
import { logFilePath } from './appender.js'

const CHUNK_BYTES = 64 * 1024
const DEFAULT_LIMIT = 200
const MAX_LIMIT = 2000

/**
 * Parses a single raw log line (`timestamp\tstream\ttext`, with the
 * text escaped by appender.js#escapeLineText) back into a structured
 * record. Malformed lines (e.g. from manual file edits) are surfaced
 * as best-effort raw text under stream 'stdout' rather than dropped.
 * @param {string} rawLine
 */
function parseLine(rawLine) {
  const firstTab = rawLine.indexOf('\t')
  const secondTab = rawLine.indexOf('\t', firstTab + 1)
  if (firstTab === -1 || secondTab === -1) {
    return { at: null, stream: 'stdout', text: rawLine }
  }
  const at = rawLine.slice(0, firstTab)
  const stream = rawLine.slice(firstTab + 1, secondTab)
  const escaped = rawLine.slice(secondTab + 1)
  // Passada única: replaces em sequência interpretavam o "\n" de "C:\new" como quebra de linha.
  const text = escaped.replace(/\\([\\nt])/g, (_, c) => ({ n: '\n', t: '\t' })[c] ?? c)
  return { at, stream, text }
}

/**
 * Reads a bounded page of log lines for a command, newest-matching
 * lines first in the returned array being the ones closest to
 * `before` (or end-of-file), oldest-first within the page — i.e. ready
 * to append in order to a scrollback view.
 *
 * @param {number} projectId
 * @param {number} commandId
 * @param {object} [options]
 * @param {number} [options.limit] - max lines to return (default 200, hard cap 2000)
 * @param {'stdout'|'stderr'|'all'} [options.stream] - filter by stream
 * @param {string} [options.search] - case-insensitive substring filter
 * @param {number} [options.before] - byte offset to read backwards from (for "load older"); defaults to end of file
 * @returns {{ lines: Array<{ at: string|null, stream: string, text: string }>, nextBefore: number|null, size: number }}
 */
export function readPage(projectId, commandId, options = {}) {
  const limit = Math.min(Math.max(1, options.limit ?? DEFAULT_LIMIT), MAX_LIMIT)
  const streamFilter = options.stream && options.stream !== 'all' ? options.stream : null
  const search = options.search ? options.search.toLowerCase() : null

  const filePath = logFilePath(projectId, commandId)

  let fd
  let size
  try {
    const stat = fs.statSync(filePath)
    size = stat.size
    fd = fs.openSync(filePath, 'r')
  } catch (err) {
    if (err.code === 'ENOENT') return { lines: [], nextBefore: null, size: 0 }
    throw err
  }

  try {
    let readEnd = options.before !== undefined && options.before !== null
      ? Math.min(Math.max(0, options.before), size)
      : size

    /** @type {Array<{ at: string|null, stream: string, text: string }>} */
    const matched = []
    // Linha dividida entre blocos, em bytes para não cortar caractere UTF-8.
    let carry = Buffer.alloc(0)
    // Offset da linha mais antiga já lida; cursor da próxima página.
    let cursor = readEnd

    const buffer = Buffer.alloc(CHUNK_BYTES)

    while (readEnd > 0 && matched.length < limit) {
      const chunkStart = Math.max(0, readEnd - CHUNK_BYTES)
      const bytesRead = fs.readSync(fd, buffer, 0, readEnd - chunkStart, chunkStart)
      const block = Buffer.concat([buffer.subarray(0, bytesRead), carry])

      // Walk this block's lines newest-to-oldest so we stop as soon as
      // `limit` matches are found without over-reading.
      let lineEnd = block.length
      while (matched.length < limit) {
        const newline = lineEnd > 0 ? block.lastIndexOf(0x0a, lineEnd - 1) : -1
        // No newline before it: the line continues in an earlier block,
        // unless this block already starts at the beginning of the file.
        if (newline === -1 && chunkStart > 0) break

        const raw = block.toString('utf-8', newline + 1, lineEnd)
        cursor = chunkStart + newline + 1
        lineEnd = Math.max(newline, 0)

        if (raw.length > 0) {
          const parsed = parseLine(raw)
          const matches =
            (!streamFilter || parsed.stream === streamFilter) &&
            (!search || parsed.text.toLowerCase().includes(search))
          if (matches) matched.push(parsed)
        }
        if (newline === -1) break
      }

      carry = block.subarray(0, lineEnd)
      readEnd = chunkStart
    }

    matched.reverse() // oldest-first within the page

    const nextBefore = cursor > 0 ? cursor : null

    return { lines: matched, nextBefore, size }
  } finally {
    fs.closeSync(fd)
  }
}
