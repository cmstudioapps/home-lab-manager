// "Production mode" — the safety net the user asked for a homelab tool
// to have: when a project is in production mode, its commands run from
// a FROZEN SNAPSHOT of the project directory, taken the last time the
// user clicked "Deployar". Editing files in the live project directory
// never affects the running process until an explicit deploy.
//
// Mirrors the same guarantee for one designated database file per
// project: a "production" copy is taken via better-sqlite3's WAL-safe
// `.backup()` API (never a raw byte copy, which could grab an
// in-flight write), kept separate from the live file the user keeps
// editing/testing against in the SQLite explorer.
//
// SAFETY INVARIANTS (audited):
//   - The live project directory is only ever READ from here, never
//     written to — deploying copies OUT of it, never into it.
//   - Deploying is refused while any of the project's commands are
//     still running (no swapping files out from under a live process).
//   - If production mode is on but nothing has been deployed yet,
//     resolveEffectiveCwd() THROWS rather than silently falling back to
//     the live directory — that fallback would quietly defeat the
//     entire guarantee.
//   - All destination paths live under Electron's own userData folder;
//     nothing here ever executes a shell or an arbitrary command.

import { app } from 'electron'
import Database from 'better-sqlite3'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { getDb } from '../../core/db.js'

// ---------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------

function deploymentsRootDir() {
  return path.join(app.getPath('userData'), 'deployments')
}

function projectDeployDir(projectId) {
  return path.join(deploymentsRootDir(), String(projectId))
}

/** The frozen project-directory snapshot a production-mode project runs from. */
export function currentSnapshotDir(projectId) {
  return path.join(projectDeployDir(projectId), 'current')
}

function dbDeployDir(projectId) {
  return path.join(projectDeployDir(projectId), 'db')
}

// ---------------------------------------------------------------------
// Deploy history / rollback
//
// Every deploy keeps the snapshot it replaced under
// deployments/<id>/history/<snapshotId>/snapshot, with a meta.json
// beside it (outside the snapshot, so it never pollutes the frozen
// code or the pending-changes fingerprint). The designated production
// db snapshot lives INSIDE each code snapshot at its project-relative
// path, so rolling back restores code and db from the same moment.
// Rollback itself moves the current snapshot into history first, so
// even the state you rolled away from (including db writes made since
// that deploy) stays recoverable by rolling forward again.
// ---------------------------------------------------------------------

/** How many previous snapshots to keep per project. */
const HISTORY_LIMIT = 5

function historyRootDir(projectId) {
  return path.join(projectDeployDir(projectId), 'history')
}

function historyEntryDir(projectId, snapshotId) {
  return path.join(historyRootDir(projectId), snapshotId)
}

function currentMetaPath(projectId) {
  return path.join(projectDeployDir(projectId), 'current-meta.json')
}

function newSnapshotId() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

async function writeMeta(filePath, meta) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, JSON.stringify(meta, null, 2))
}

function readMetaSync(filePath) {
  try {
    return JSON.parse(fsSync.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

/** Previous snapshots, newest first. */
export async function listHistory(projectId) {
  let entries
  try {
    entries = await fs.readdir(historyRootDir(projectId), { withFileTypes: true })
  } catch {
    return []
  }
  const metas = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const meta = readMetaSync(path.join(historyEntryDir(projectId, entry.name), 'meta.json'))
    metas.push(meta || { id: entry.name, deployedAt: null, hasProductionDb: false })
  }
  return metas.sort((a, b) => String(b.id).localeCompare(String(a.id)))
}

async function pruneHistory(projectId) {
  const metas = await listHistory(projectId)
  for (const meta of metas.slice(HISTORY_LIMIT)) {
    await fs.rm(historyEntryDir(projectId, meta.id), { recursive: true, force: true })
  }
}

/**
 * Moves the current snapshot (if any) into history under its own meta,
 * so the state being replaced is never destroyed by deploy/rollback.
 */
async function archiveCurrent(projectId) {
  const currentDir = currentSnapshotDir(projectId)
  if (!fsSync.existsSync(currentDir)) return null
  const meta = readMetaSync(currentMetaPath(projectId)) || {
    id: newSnapshotId(),
    deployedAt: null,
    hasProductionDb: false
  }
  const entryDir = historyEntryDir(projectId, meta.id)
  await fs.rm(entryDir, { recursive: true, force: true })
  await fs.mkdir(entryDir, { recursive: true })
  await fs.rename(currentDir, path.join(entryDir, 'snapshot'))
  await writeMeta(path.join(entryDir, 'meta.json'), meta)
  return meta
}

function assertNotRunning(listProjectCommandStatuses, projectId, action) {
  const runningStatuses = listProjectCommandStatuses(projectId)
  if (runningStatuses.some((s) => s === 'running' || s === 'starting')) {
    throw new Error(
      `Pare o servidor antes de ${action} — assim nada é trocado com ele no ar.`
    )
  }
}

/**
 * Rolls back to a previous snapshot (the newest in history when no
 * snapshotId is given): current goes to history first (reversible),
 * then the chosen snapshot becomes current with the same rename swap
 * deploy uses. Code and its designated-db snapshot travel together.
 * Refused while commands run, exactly like deploy.
 */
export async function rollback(projectId, snapshotId, { listProjectCommandStatuses }) {
  assertNotRunning(listProjectCommandStatuses, projectId, 'voltar no tempo')
  const history = await listHistory(projectId)
  if (history.length === 0) {
    throw new Error('Ainda não tem versão anterior pra voltar. Aplique alterações pelo menos duas vezes.')
  }
  const target = snapshotId ? history.find((m) => m.id === snapshotId) : history[0]
  if (!target) throw new Error('Versão anterior não encontrada.')
  if (!/^[0-9A-Za-z-]+$/.test(target.id)) throw new Error('Versão anterior inválida.')

  const entryDir = historyEntryDir(projectId, target.id)
  const targetSnapshot = path.join(entryDir, 'snapshot')
  if (!fsSync.existsSync(targetSnapshot)) throw new Error('Versão anterior não encontrada.')

  await archiveCurrent(projectId)
  await fs.rename(targetSnapshot, currentSnapshotDir(projectId))
  await fs.rm(entryDir, { recursive: true, force: true })
  await writeMeta(currentMetaPath(projectId), target)
  await pruneHistory(projectId)

  const db = getDb()
  db.prepare(
    `UPDATE projects SET last_deployed_at = @deployedAt,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = @projectId`
  ).run({ projectId, deployedAt: target.deployedAt })

  return { ...getProjectDeploySettings(projectId), rolledBackTo: target }
}

export function hasDeployment(projectId) {
  try {
    return fsSync.statSync(currentSnapshotDir(projectId)).isDirectory()
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------
// Per-project production settings (raw columns on `projects`, same
// convention as modules/projmon/settings-service.js)
// ---------------------------------------------------------------------

/**
 * @param {number} projectId
 * @returns {{ productionMode: boolean, productionDbSourcePath: string|null, lastDeployedAt: string|null, deployIncludeJson: boolean, deployIncludeSqlite: boolean }}
 */
export function getProjectDeploySettings(projectId) {
  const db = getDb()
  const row = db
    .prepare('SELECT production_mode, production_db_source_path, last_deployed_at, deploy_include_json, deploy_include_sqlite FROM projects WHERE id = ?')
    .get(projectId)
  if (!row) throw new Error('Projeto não encontrado.')
  return {
    productionMode: Boolean(row.production_mode),
    productionDbSourcePath: row.production_db_source_path,
    lastDeployedAt: row.last_deployed_at,
    deployIncludeJson: Boolean(row.deploy_include_json),
    deployIncludeSqlite: Boolean(row.deploy_include_sqlite)
  }
}

function getProjectDirectory(projectId) {
  const db = getDb()
  const row = db.prepare('SELECT directory FROM projects WHERE id = ?').get(projectId)
  if (!row) throw new Error('Projeto não encontrado.')
  return row.directory
}

export function setProductionMode(projectId, enabled) {
  const db = getDb()
  const result = db
    .prepare(
      `UPDATE projects SET production_mode = @enabled,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = @projectId`
    )
    .run({ projectId, enabled: enabled ? 1 : 0 })
  if (result.changes === 0) throw new Error('Projeto não encontrado.')
  return getProjectDeploySettings(projectId)
}

/**
 * Opt-ins for the deploy copy filter: by default JSON data files and
 * SQLite databases are NOT brought into the deploy snapshot; the user
 * has to explicitly accept each kind. The designated production db
 * is unaffected — it always travels via the WAL-safe snapshot below.
 */
export function setDeployIncludeJson(projectId, enabled) {
  return setDeployIncludeFlag(projectId, 'deploy_include_json', enabled)
}

export function setDeployIncludeSqlite(projectId, enabled) {
  return setDeployIncludeFlag(projectId, 'deploy_include_sqlite', enabled)
}

function setDeployIncludeFlag(projectId, column, enabled) {
  const db = getDb()
  const result = db
    .prepare(
      `UPDATE projects SET ${column} = @enabled,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = @projectId`
    )
    .run({ projectId, enabled: enabled ? 1 : 0 })
  if (result.changes === 0) throw new Error('Projeto não encontrado.')
  return getProjectDeploySettings(projectId)
}

/**
 * Designates one of the project's own data files as "the production
 * database" — validated to be a real .db/.sqlite/.sqlite3 file that
 * lives inside the project's directory tree. `null` clears it.
 * @param {number} projectId
 * @param {string|null} dbPath
 */
export function setProductionDbSource(projectId, dbPath) {
  const directory = getProjectDirectory(projectId)

  if (dbPath !== null) {
    const resolved = path.resolve(dbPath)
    const relative = path.relative(directory, resolved)
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('O banco de dados precisa estar dentro da pasta do projeto')
    }
    const ext = path.extname(resolved).toLowerCase()
    if (!['.db', '.sqlite', '.sqlite3'].includes(ext)) {
      throw new Error('Selecione um arquivo .db, .sqlite ou .sqlite3')
    }
    if (!fsSync.existsSync(resolved)) {
      throw new Error(`Arquivo não encontrado: ${resolved}`)
    }
  }

  const db = getDb()
  const result = db
    .prepare(
      `UPDATE projects SET production_db_source_path = @dbPath,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = @projectId`
    )
    .run({ projectId, dbPath: dbPath !== null ? path.resolve(dbPath) : null })
  if (result.changes === 0) throw new Error('Projeto não encontrado.')
  return getProjectDeploySettings(projectId)
}

// ---------------------------------------------------------------------
// The cwd substitution hook used by processes/manager.js. Kept
// synchronous and dependency-free (no import of the process manager
// itself) specifically so it can be called from manager.js without
// introducing a circular import.
// ---------------------------------------------------------------------

/**
 * @param {{ projectId: number, projectDirectory: string, originalCwd: string|null, productionMode: boolean }} args
 * @returns {string|null} the cwd to actually spawn with
 */
export function resolveEffectiveCwd({ projectId, projectDirectory, originalCwd, productionMode }) {
  if (!productionMode) return originalCwd

  if (!hasDeployment(projectId)) {
    throw new Error(
      'Tem alteração nova na pasta que ainda não foi aplicada. Clique em "Aplicar alterações" antes de iniciar.'
    )
  }

  const snapshotDir = currentSnapshotDir(projectId)
  const liveCwd = originalCwd || projectDirectory
  const relative = path.relative(projectDirectory, liveCwd)

  // cwd lives outside the project tree entirely (unusual) — nothing to
  // freeze there, so leave it pointed at the live path.
  if (relative.startsWith('..') || path.isAbsolute(relative)) return liveCwd

  return path.join(snapshotDir, relative)
}

/**
 * Cwd efetivo de um comando do projeto: em modo produção, a cópia
 * congelada; fora dele, o cwd original. É o gancho que
 * processes/manager.js chama ao iniciar — sem ele o snapshot
 * existiria mas nunca rodaria.
 */
export function resolveCommandCwd(projectId, originalCwd) {
  const settings = getProjectDeploySettings(projectId)
  return resolveEffectiveCwd({
    projectId,
    projectDirectory: getProjectDirectory(projectId),
    originalCwd,
    productionMode: settings.productionMode
  })
}

// ---------------------------------------------------------------------
// Deploy
// ---------------------------------------------------------------------

/** Bounded directory walk for the "pending changes since last deploy?"
 * check. Digest over relative path + size + content (small files), so
 * touching a file (mtime only) is NOT a pending change, and files the
 * running server writes inside the snapshot never count: deploy stores
 * this digest of the LIVE folder in current-meta.json and pending =
 * live digest differs from that baseline. node_modules is skipped
 * (npm install still shows via package.json/package-lock.json) and so
 * are excluded JSON/SQLite data files and the designated production
 * db (it travels via its own WAL-safe snapshot). */
const FINGERPRINT_MAX_ENTRIES = 20000
const FINGERPRINT_HASH_MAX_BYTES = 1024 * 1024
const SKIP_DIR_NAMES = new Set(['.git', 'node_modules'])

async function fingerprint(rootDir, settings) {
  const hash = createHash('sha256')
  let fileCount = 0
  let totalSize = 0
  let budget = 0
  const dbRel = settings?.productionDbSourcePath && settings?.projectDirectory
    ? path.relative(settings.projectDirectory, settings.productionDbSourcePath)
    : null

  async function walk(dir, relBase) {
    if (budget > FINGERPRINT_MAX_ENTRIES) return
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (budget > FINGERPRINT_MAX_ENTRIES) return
      budget += 1
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (SKIP_DIR_NAMES.has(entry.name)) continue
        await walk(path.join(dir, entry.name), rel)
        continue
      }
      if (!entry.isFile()) continue
      if (settings && isDataFileExcluded(entry.name, settings)) continue
      if (dbRel && (rel === dbRel || rel.startsWith(`${dbRel}-`))) continue
      try {
        const full = path.join(dir, entry.name)
        const stat = await fs.stat(full)
        fileCount += 1
        totalSize += stat.size
        hash.update(`${rel}\0${stat.size}\0`)
        if (stat.size <= FINGERPRINT_HASH_MAX_BYTES) hash.update(await fs.readFile(full))
        else hash.update(String(Math.round(stat.mtimeMs)))
        hash.update('\0')
      } catch { /* raced away */ }
    }
  }

  await walk(rootDir, '')
  return { digest: hash.digest('hex'), fileCount, totalSize, truncated: budget > FINGERPRINT_MAX_ENTRIES }
}

export async function hasPendingChanges(projectId) {
  if (!hasDeployment(projectId)) return { deployed: false, pending: false }
  // Cópia feita com filtro antigo pode estar incompleta (v1 tirava
  // JSON de dentro de node_modules; v2 tirava JSON de configuração
  // tipo .cm-tunnel.json) e o fingerprint não enxerga isso. Conta
  // como pendente pra reaplicar e recopiar completa.
  const meta = readMetaSync(currentMetaPath(projectId))
  if ((meta?.copyFilterVersion ?? 1) < COPY_FILTER_VERSION) {
    return { deployed: true, pending: true, reason: 'copy-filter-outdated' }
  }
  const directory = getProjectDirectory(projectId)
  const settings = { ...getProjectDeploySettings(projectId), projectDirectory: directory }
  const live = await fingerprint(directory, settings)
  const baseline = meta?.sourceFingerprint?.digest
  if (baseline) return { deployed: true, pending: live.digest !== baseline }
  // Deploy antigo, sem baseline gravado: compara com o snapshot.
  const deployed = await fingerprint(currentSnapshotDir(projectId), settings)
  return { deployed: true, pending: live.digest !== deployed.digest }
}

/**
 * Version of the deploy copy filter, stamped into current-meta.json
 * on every deploy. v1 excluded JSON/SQLite data files everywhere,
 * including inside node_modules — dependencies lost files like
 * statuses/codes.json and the frozen copy crashed on require().
 * v2 only excludes data files outside node_modules.
 * v3: configuration JSON always travels too (see isConfigJson) —
 * v2 kept e.g. .cm-tunnel.json out, so the tunnel in production
 * started without its config. Snapshots made by an older filter
 * count as pending (see hasPendingChanges) so re-applying recopies
 * them complete.
 */
export const COPY_FILTER_VERSION = 3

const SQLITE_EXTENSIONS = ['.db', '.sqlite', '.sqlite3']
const SQLITE_SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal']

/**
 * Configuration JSON is code, not project data: without it the frozen
 * copy cannot run as configured (tunnel, build, framework), so it
 * always travels even when JSON data files are not accepted.
 * Criterion (by base name, case-insensitive):
 *   - dotfile JSON (.*.json): hidden config by convention —
 *     .cm-tunnel.json, .eslintrc.json, .prettierrc.json, …
 *   - known config file names: package.json, package-lock.json,
 *     tsconfig.json, jsconfig.json, firebase.json, vercel.json,
 *     nest-cli.json, angular.json, composer.json, deno.json,
 *     app.json, eas.json, manifest.json, config.json
 *   - config patterns: tsconfig.*.json, jsconfig.*.json,
 *     *.config.json (babel.config.json, …), *rc.json (eslintrc.json)
 * Anything else ending in .json is treated as data and only travels
 * when the user accepted JSON for the project.
 */
const CONFIG_JSON_NAMES = new Set([
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'jsconfig.json',
  'firebase.json',
  'vercel.json',
  'nest-cli.json',
  'angular.json',
  'composer.json',
  'deno.json',
  'app.json',
  'eas.json',
  'manifest.json',
  'config.json'
])

function isConfigJson(lowerName) {
  if (!lowerName.endsWith('.json')) return false
  if (lowerName.startsWith('.')) return true
  if (CONFIG_JSON_NAMES.has(lowerName)) return true
  if (/^(tsconfig|jsconfig)\..+\.json$/.test(lowerName)) return true
  if (lowerName.endsWith('.config.json')) return true
  if (lowerName.endsWith('rc.json')) return true
  return false
}

/**
 * Is this file kept out of the deploy snapshot? Data files stay out
 * by default: JSON and SQLite only travel when the user explicitly
 * accepted that kind for this project. Shared by the copy filter and
 * the pending-changes fingerprint, so excluded files never make a
 * fresh deploy look "pending" forever.
 * @param {string} fileName - base name of the file
 * @param {{ deployIncludeJson: boolean, deployIncludeSqlite: boolean }} settings
 */
function isDataFileExcluded(fileName, settings) {
  const lower = fileName.toLowerCase()
  if (!settings.deployIncludeJson && lower.endsWith('.json') && !isConfigJson(lower)) {
    return true
  }
  if (!settings.deployIncludeSqlite) {
    const base = SQLITE_SIDECAR_SUFFIXES.reduce(
      (name, suffix) => (name.endsWith(suffix) ? name.slice(0, -suffix.length) : name),
      lower
    )
    if (SQLITE_EXTENSIONS.some((ext) => base.endsWith(ext))) return true
  }
  return false
}

/**
 * Builds the `fs.cp` exclude filter: always skips `.git`; skips JSON
 * data files and SQLite databases unless the user accepted that kind
 * for this project (configuration JSON always travels, see
 * isConfigJson) —
 * but only OUTSIDE node_modules: dependencies travel intact, their
 * .json/.db files are code, not project data;
 * when a production db is designated, also skips that file (and its
 * WAL/SHM sidecar files) so the generic folder copy doesn't race a
 * raw byte copy against the dedicated, WAL-safe `.backup()` step
 * below — the designated db travels only via that snapshot, never
 * via this generic copy, whatever the SQLite opt-in says.
 * @param {string} projectDirectory
 * @param {string|null} dbSourcePath
 * @param {{ deployIncludeJson: boolean, deployIncludeSqlite: boolean }} settings
 */
export function buildCopyFilter(projectDirectory, dbSourcePath, settings) {
  const excludedAbsolute = dbSourcePath
    ? new Set([dbSourcePath, `${dbSourcePath}-wal`, `${dbSourcePath}-shm`, `${dbSourcePath}-journal`])
    : null

  return (src) => {
    const relative = path.relative(projectDirectory, src)
    const segments = relative.split(path.sep)
    if (segments.includes('.git')) return false
    if (excludedAbsolute && excludedAbsolute.has(src)) return false
    // Dependência vai intacta: JSON/SQLite dentro de node_modules é
    // parte do pacote (ex.: statuses/codes.json), não dado do projeto.
    if (segments.includes('node_modules')) return true
    if (isDataFileExcluded(path.basename(src), settings)) return false
    return true
  }
}

/**
 * Takes a WAL-safe snapshot of the designated production database (if
 * any) into the deploy folder, at the same relative path it has inside
 * the project directory — so the deployed code's own relative path to
 * its database file keeps resolving correctly. Written into the new
 * snapshot BEFORE the swap, so code and db change together or not at
 * all; the previous snapshot (with its db) is kept in history.
 * @param {string} snapshotDir
 * @param {string} projectDirectory
 * @param {string} dbSourcePath
 */
async function snapshotProductionDb(snapshotDir, projectDirectory, dbSourcePath) {
  const relative = path.relative(projectDirectory, dbSourcePath)
  const destPath = path.join(snapshotDir, relative)
  await fs.mkdir(path.dirname(destPath), { recursive: true })

  // better-sqlite3's .backup() is WAL-aware and produces a consistent
  // snapshot even if the live file is mid-write — a plain fs.copyFile
  // could otherwise grab a torn read.
  const source = new Database(dbSourcePath, { readonly: true, fileMustExist: true })
  try {
    await source.backup(destPath)
  } finally {
    source.close()
  }
}

/**
 * Runs a full deploy for a project: refuses if any of the project's
 * commands are currently running, copies the live directory into a
 * fresh snapshot (excluding .git and, if designated, the production db
 * file itself), WAL-safe-snapshots the production db separately if one
 * is designated, then atomically swaps the new snapshot into place.
 *
 * @param {number} projectId
 * @param {{ listProjectCommandStatuses: (projectId: number) => Array<{status: string}> }} deps
 *   Injected rather than imported directly, to avoid a circular import
 *   with processes/manager.js (same pattern as logs/appender.js's
 *   wireToProcessManager). The caller (handlers.js) already imports
 *   both commandsService and processManager normally.
 */
export async function deploy(projectId, { listProjectCommandStatuses }) {
  const directory = getProjectDirectory(projectId)
  const settings = getProjectDeploySettings(projectId)
  const { productionDbSourcePath } = settings

  assertNotRunning(listProjectCommandStatuses, projectId, 'aplicar as alterações')

  const rootDir = projectDeployDir(projectId)
  const tmpDir = path.join(rootDir, `_tmp-${Date.now()}`)
  const currentDir = currentSnapshotDir(projectId)

  await fs.mkdir(rootDir, { recursive: true })
  await fs.rm(tmpDir, { recursive: true, force: true })
  await fs.cp(directory, tmpDir, {
    recursive: true,
    filter: buildCopyFilter(directory, productionDbSourcePath, settings)
  })

  // Db snapshot goes into the NEW snapshot before the swap: if it
  // fails, current stays untouched instead of new code without db.
  if (productionDbSourcePath) {
    await snapshotProductionDb(tmpDir, directory, productionDbSourcePath)
  }

  const sourceFingerprint = await fingerprint(directory, { ...settings, projectDirectory: directory })
  const meta = {
    copyFilterVersion: COPY_FILTER_VERSION,
    sourceFingerprint: { digest: sourceFingerprint.digest, fileCount: sourceFingerprint.fileCount },
    id: newSnapshotId(),
    deployedAt: new Date().toISOString(),
    hasProductionDb: Boolean(productionDbSourcePath),
    productionDbRelativePath: productionDbSourcePath
      ? path.relative(directory, productionDbSourcePath)
      : null
  }

  // Atomic-ish swap: current -> history (kept for rollback, last
  // HISTORY_LIMIT), new tmp -> current.
  await archiveCurrent(projectId)
  await fs.rename(tmpDir, currentDir)
  await writeMeta(currentMetaPath(projectId), meta)
  await pruneHistory(projectId)

  const db = getDb()
  db.prepare(
    `UPDATE projects SET last_deployed_at = @deployedAt,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = @projectId`
  ).run({ projectId, deployedAt: meta.deployedAt })

  return getProjectDeploySettings(projectId)
}

/**
 * Copies the CURRENT deploy snapshot (not the live directory) to a
 * user-chosen destination — the user's own mechanism for keeping an
 * archived copy of a particular deployed state. Read-only against the
 * snapshot; writes only to the chosen destination.
 * @param {number} projectId
 * @param {string} destinationParentDir - an existing directory chosen via a native picker
 * @param {string} projectName - used to build a readable export folder name
 */
export async function exportDeployment(projectId, destinationParentDir, projectName) {
  if (!hasDeployment(projectId)) {
    throw new Error('Nada aplicado ainda neste projeto. Use "Aplicar alterações" primeiro.')
  }
  const safeName = projectName.replace(/[^a-zA-Z0-9-_]+/g, '-')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const destDir = path.join(destinationParentDir, `${safeName}-deploy-${stamp}`)
  await fs.cp(currentSnapshotDir(projectId), destDir, { recursive: true })
  return { destDir }
}
