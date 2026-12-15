# Home Lab Manager

A desktop app (Electron + vanilla HTML/CSS/JS, ESM — no front-end
framework) to run a personal homelab from one elegant, minimalist
window: projects, processes, an integrated terminal, logs, custom
actions, automations, SQLite/JSON explorers, system monitoring, and
intelligent per-project RAM management.

## Features

- **Projects gallery** — add by drag-and-drop, folder picker, or manual
  entry. Best-effort stack detection (Node/Python/Go/Rust/PHP/Ruby/
  Docker). Original project files are never modified.
- **`package.json` scripts** — detected and selectable as runnable
  commands without touching the file. Manual commands (any stack) too.
- **Process management** — start/stop/restart, exit codes, unexpected-exit
  detection, concurrent processes, configurable cwd/env/args. Executable
  and arguments are always kept separate (`spawn`, never a shell string).
  Process state is kept distinct from HTTP health checks.
- **Integrated terminal** — real PTY (node-pty + xterm.js), multiple
  independent sessions, resizable, global or scoped to a project's folder.
- **Logs** — per-command, stdout/stderr separated, search + filter,
  incremental (bounded) reads from disk with size-capped rotation.
- **Custom actions** — configurable buttons (name/icon/description/exec/
  args/cwd/env/confirm/show-output), per project.
- **Automations** — user-configurable triggers (on app launch, on boot,
  scheduled interval/daily) → run a project command or action. "Open at
  login" toggle in Settings.
- **SQLite explorer** — open any `.db/.sqlite/.sqlite3`, browse tables/
  views, paginated rows, search, run SQL, edit/insert/delete (parametrized,
  identifiers whitelisted against the live schema), structure/indexes/FKs,
  export JSON/CSV, hot backup. Reached from each project's data-file tree.
- **JSON explorer** — tree + editor, format/minify, validation with
  line/column, property search, save only on explicit action.
- **Monitoring** — real system metrics (systeminformation): CPU, RAM,
  swap, temperature, disk usage/IO, network, processes. Beautiful uPlot
  charts, bounded in-memory retention. No simulated data — unavailable
  probes are shown as such.
- **Per-project monitoring** — real process-tree RSS/CPU via `/proc`,
  all-time peaks, and daily reports (peak RAM/CPU, uptime, restarts,
  unexpected exits).
- **Intelligent RAM governance** — set a priority, a soft RAM limit, and
  auto-manage per project. Under memory pressure (or when a project
  exceeds its limit) the governor stops the lowest-priority app-managed
  project — either automatically or after asking permission (your choice).
  It **only ever stops projects running inside the app**; it never touches
  any other OS process.

## Requirements

- Node.js 20+
- npm 9+
- Linux (primary target: Debian; packaging: `.deb` via electron-builder).
  Native deps (`better-sqlite3`, `node-pty`) are rebuilt for Electron's
  ABI automatically by the `postinstall` hook. On Debian you need
  `build-essential` + `python3` for the native rebuild.

## Running

```bash
npm install

npm run dev     # development (electron-vite, hot-reload renderer)
npm run build   # production build to ./out (no display required)
npm run start   # preview a production build
npm run dist    # package a .deb to ./release
```

> Electron needs a display server (X11/Wayland) to show a window.
> `npm run build` never needs a display and should always succeed.

## Architecture

Three Electron layers with strict isolation, one folder per domain:

```
src/
  main/                      Main process (Node, privileged)
    index.js                 BrowserWindow, lifecycle, handler + broadcast wiring
    core/
      db.js                  Internal SQLite (better-sqlite3) + sequential migrations
      config.js              Theme preference (stored in the settings table)
      validate.js            IPC input validators
    ipc/
      router.js              registerHandlers() — channel validation + {ok,data} envelope
      handlers.js            app:*, theme:*
    modules/                 One service+handlers module per domain:
      projects/  processes/  terminal/  logs/  actions/
      automations/  sqlite-explorer/  json-explorer/  metrics/  projmon/
  preload/
    index.js                 contextBridge → window.api (the ONLY renderer↔main bridge)
  renderer/                  UI (vanilla JS/HTML/CSS, sandboxed, no Node)
    app.js                   App shell + hash router (Projetos · Terminal · Monitor · Ajustes)
    views/  components/  icons/  styles/
```

Each renderer feature talks to main only through a named `window.api.<domain>.*`
function. Every handler is registered through `registerHandlers`, validates
its input in the main process, and returns the uniform `{ ok, data }` /
`{ ok: false, error }` envelope. Project-specific tools (commands, actions,
logs, databases, JSON, per-project monitor, terminal) live inside the
project detail view; only general tools (Terminal, Monitor) and Settings
are global.

### Security

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
  The preload is bundled as CommonJS (required by the sandboxed preload
  loader).
- The renderer never receives Node globals or raw `ipcRenderer` — only the
  narrow, named `window.api` surface.
- All command/action/process execution uses `spawn(exec, args, {shell:false})`
  with executable and arguments separate. The renderer can only reference a
  **persisted command/action id**; it can never pass a raw command string to
  be executed (the interactive Terminal PTY is the one intentional,
  isolated shell).

### Theming

`nativeTheme.themeSource` in main drives the resolved light/dark mode.
`api.theme.set('light'|'dark'|'system')` persists the choice and updates
`nativeTheme`; main broadcasts `theme:changed`, and the renderer sets
`data-theme` on `<body>` so `tokens.css` reacts live.
