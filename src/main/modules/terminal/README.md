# Module: terminal

**Status:** implemented (Stage 5)

## Purpose
Provide an embedded interactive terminal (PTY) in the renderer, backed
by a real shell process in the main process.

## Responsibilities
- PTY spawning and I/O streaming via `node-pty` (native addon, marked
  `external` in `electron.vite.config.js`, rebuilt for Electron's ABI
  by the `postinstall` script — see `package.json`).
- IPC channels under the `terminal:*` namespace: `create`, `write`,
  `resize`, `kill`. Output/exit events are pushed to the renderer on a
  dedicated `terminal:data` / `terminal:exit` broadcast (see
  `main/index.js#wireTerminalEventsBroadcast`), not via the request/
  response channel.

## Security notes
- This is the one module in the app that spawns an interactive shell
  on purpose. It is isolated here — the renderer never gets `node-pty`
  or raw `ipcRenderer`, only named preload functions
  (`api.terminal.create/write/resize/kill/onData/onExit`).
- There is no "run this command by id" path. The `processes` module
  (Stage 4) is the only place that executes a specific, persisted
  program, always with `shell: false`. This module instead forwards
  arbitrary keystrokes to a shell the user already has access to on
  their own machine — functionally equivalent to opening a terminal
  emulator, which is the explicit feature being built.
- `sessionId` and `cols`/`rows` are validated in `handlers.js` before
  reaching `manager.js`.
