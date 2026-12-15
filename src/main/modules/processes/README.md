# Module: processes

**Status:** implemented (Stage 4)

## Purpose
Real local process lifecycle management for commands persisted in
`project_commands` (Stage 3): start/stop/restart, live status, exit
code/signal, unexpected-exit detection, bounded stdout/stderr
streaming, and an optional HTTP health check that is explicitly
separate from process status.

## Files
- `manager.js` — in-memory registry + `child_process.spawn` lifecycle,
  kill-tree stop, event emission, health check.
- `handlers.js` — `processes:*` IPC handlers. Every handler takes a
  `commandId` (a persisted `project_commands` row id) and nothing else;
  the renderer never supplies a raw command/exec/args here.

## Security invariants (see manager.js header comment for detail)
- `spawn(exec, args, { shell: false })` always. Never `exec`, never a
  shell string.
- `exec`/`args` always come from the DB row, never from renderer input.
- Kill-tree: children are spawned with `detached: true` (POSIX process
  group leader) and stopped via `process.kill(-pid, signal)` — SIGTERM
  first, SIGKILL after a grace period — so wrapper scripts (`npm run
  dev`, etc.) don't leave orphaned grandchildren.
- `before-quit` stops every tracked process before the app exits.

## Event protocol
Single channel `processes:event`, payloads shaped as:
- `{ type: 'status', commandId, status, pid?, startedAt?, exitCode?, signal?, unexpectedExit?, error? }`
- `{ type: 'output', commandId, stream: 'stdout'|'stderr', chunk }`
- `{ type: 'exit', commandId, exitCode, signal, unexpectedExit }`

## Process state vs. HTTP health
`status()`/`processes:status` reflects whether we have a live child
process — nothing more. `healthCheck()`/`processes:healthCheck` is a
separate, optional plain HTTP GET against a command's `health_url`
(migration `003_command_health_url`, nullable). The two are never
conflated: a process can be "running" and still fail a health check
(not listening yet, crashed internally without exiting) and a URL can
be reachable without this app having spawned anything.
