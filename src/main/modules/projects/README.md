# Module: projects

**Status:** implemented through Stage 3 — CRUD + read-only tech
detection + read-only data file scanner + read-only package.json script
discovery and persisted "runnable command" selection. Actually spawning
any command is Stage 4; this module only ever reads a project's
directory (including its `package.json`), never writes to it.

## Purpose
Manage homelab "projects" — logical groupings of processes, configs, and
metadata that a user wants to track/launch/stop as a unit.

## Stage 2 scope
- `service.js` — CRUD against the `projects` SQLite table
  (`core/db.js`), `detectTech()` (marker-file based stack detection),
  `scanDataFiles()` (recursive, read-only `.db`/`.sqlite`/`.sqlite3` and
  `.json` file finder, each node tagged with `kind: 'sqlite'|'json'`).

## Stage 3 scope
- `scripts.js` — `readPackageScripts(directory)`: read-only parse of
  `<directory>/package.json`, returns `{ scripts, packageManager,
  hasPackageJson }`. Package manager detected via lockfile presence
  (`pnpm-lock.yaml` → pnpm, `yarn.lock` → yarn, `package-lock.json` /
  default → npm). Never writes `package.json`.
- `commands-service.js` — CRUD for the `project_commands` SQLite table
  (`core/db.js` migration `002_project_commands`): `listCommands`,
  `addCommandsFromScripts` (bulk-register selected npm scripts,
  `command=<packageManager>`, `args=['run', scriptName]`),
  `addManualCommand`, `updateCommand`, `deleteCommand`,
  `setCommandEnabled`. `command` and `args` are always modeled
  separately (args as a JSON array of strings) — never a single shell
  string — so Stage 4 can execute via `execFile`/`spawn` without a
  shell.
- `handlers.js` additions — IPC channels: `commands:readPackageScripts`,
  `commands:list`, `commands:addFromScripts`, `commands:addManual`,
  `commands:update`, `commands:delete`, `commands:setEnabled`.

## Later stages
- Actually executing `project_commands` rows (spawn/stop/stdout capture)
  — Stage 4.
- SQLite query/browsing UI for the `kind: 'sqlite'` files `scanDataFiles`
  finds — Stage 7.
- JSON browsing/editing UI for the `kind: 'json'` files `scanDataFiles`
  finds — Stage 8.
