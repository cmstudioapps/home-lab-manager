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
  const text = escaped.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\\\/g, '\\')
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
    let carry = '' // partial line fragment spilled across chunk boundaries
    let reachedStart = false

    const buffer = Buffer.alloc(CHUNK_BYTES)

    while (readEnd > 0 && matched.length < limit) {
      const chunkStart = Math.max(0, readEnd - CHUNK_BYTES)
      const bytesToRead = readEnd - chunkStart
      const bytesRead = fs.readSync(fd, buffer, 0, bytesToRead, chunkStart)
      const chunkText = buffer.toString('utf-8', 0, bytesRead) + carry

      const parts = chunkText.split('\n')
      // The first element may be a partial line continued from an
      // earlier (further back) chunk — stash it as carry unless we've
      // hit the start of the file, in which case it's a real line.
      carry = chunkStart > 0 ? parts.shift() : ''
      if (chunkStart === 0) reachedStart = true

      const lineTexts = parts
      // Walk this chunk's lines newest-to-oldest so we stop as soon as
      // `limit` matches are found without over-reading.
      for (let i = lineTexts.length - 1; i >= 0; i--) {
        const raw = lineTexts[i]
        if (raw.length === 0) continue
        const parsed = parseLine(raw)
        if (streamFilter && parsed.stream !== streamFilter) continue
        if (search && !parsed.text.toLowerCase().includes(search)) continue
        matched.push(parsed)
        if (matched.length >= limit) break
      }

      readEnd = chunkStart
      if (reachedStart) break
    }

    matched.reverse() // oldest-first within the page

    // `reachedStart` means we scanned all the way to byte 0 of the file
    // in this call, so there is nothing older left to page in,
    // regardless of whether the page ended up full. Otherwise, the
    // remaining unscanned prefix starts at `readEnd` (the start of the
    // last chunk we read), which becomes the cursor for the next
    // "load older" call.
    const nextBefore = reachedStart ? null : readEnd || null

    return { lines: matched, nextBefore, size }
  } finally {
    fs.closeSync(fd)
  }
}
