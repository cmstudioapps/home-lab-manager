# Module: logs

**Status:** implemented (Stage 5)

## Purpose
Durable, bounded-memory storage and retrieval of process output
(stdout/stderr) emitted by the Stage-4 process manager, backing the
per-project "Logs" panel in the renderer.

## Storage format
One file per command at:

    <userData>/logs/<projectId>/<commandId>.log

Each line is a tab-separated record:

    <ISO-8601 timestamp>\t<stream>\t<escaped text>\n

A single file (rather than separate stdout.log/stderr.log) was chosen
so chronological interleaving between stdout and stderr is preserved
for free; `stream` tags each line so the reader can still filter by
stream. Backslash/tab/newline inside the original text are escaped by
`appender.js#escapeLineText` (and reversed by `reader.js#parseLine`) so
the three-field framing stays unambiguous.

## Rotation
Capped at `DEFAULT_MAX_LOG_BYTES` (5 MB) per file. Checked after every
append; if exceeded, the oldest ~25% of lines are dropped in one
read-trim-rewrite pass. This is the only place a whole file is read
into memory, and it is bounded by the cap itself (never by unbounded
process history).

## Incremental reads
`reader.js#readPage` never does a whole-file read for normal queries.
It seeks and reads the file backwards in fixed 64 KB chunks (via
`fs.readSync` against a reused buffer), parsing/filtering lines as it
goes and stopping as soon as `limit` matches are found or the start of
the file is reached. A `before` byte-offset cursor lets the renderer
page further back ("load older") without re-scanning bytes it already
received.

## IPC surface
- `logs:read(commandId, { stream, search, limit, before })` — bounded
  page of log lines, newest page by default, oldest-first within the
  page.
- `logs:clear(commandId)` — truncates the file to empty.

Live tail in the renderer is NOT done by polling `logs:read` — it
reuses the existing `processes:event` broadcast (Stage 4) for new
output, and only calls `logs:read` for history/search/pagination. The
log file is the durable backing store, not the live transport.
