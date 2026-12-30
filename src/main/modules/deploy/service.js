// "Production mode" — the safety net the user asked for a homelab tool
// to have: when a project is in production mode, its commands run from
// a FROZEN SNAPSHOT of the project directory, taken the last time the
// user clicked "Deployar". Editing files in the live project directory
// never affects the running process until an explicit deploy.
//
// PRINCÍPIO (Caio, 2026-12-30): "A cópia isolada é uma réplica
// perfeita da original. A única diferença é que ela é protegida de
// alteração surpresa." Tudo que o servidor enxerga na original tem
// que existir igual na isolada: pastas irmãs referenciadas
// (../siteweb), config JSON, .env, node_modules intacto. Única
// exceção, definida pelo próprio Caio: JSON/SQLite de DADOS ficam
// fora por padrão (só com opt-in) — dado de produção não é réplica
// do dado de dev. Qualquer filtro novo tem que passar por esse
// princípio antes de entrar.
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

/**
 * Pastas extras: pasta irmã que o projeto referencia com ../nome
 * (ex.: serverCenter serve as páginas de ../siteweb). Na cópia
 * isolada ela entra como IRMÃ do snapshot —
 * deployments/<id>/current ao lado de deployments/<id>/siteweb —
 * pra o ../siteweb continuar resolvendo igual na pasta original.
 * Sem isso a página servida de fora do projeto dá Cannot GET.
 */
const RESERVED_DEPLOY_NAMES = new Set(['current', 'history', 'db', 'current-meta.json'])

function extraFolderDir(projectId, name) {
  return path.join(projectDeployDir(projectId), name)
}

function isSafeExtraName(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    !name.includes('/') &&
    !name.includes('\\') &&
    name !== '.' &&
    name !== '..' &&
    !name.startsWith('_tmp-') &&
    !RESERVED_DEPLOY_NAMES.has(name)
  )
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
  // Pastas extras daquela versão vão junto pro histórico, senão o
  // rollback restauraria código apontando pra ../siteweb de outra época.
  for (const extra of meta.extraFolders || []) {
    if (!isSafeExtraName(extra?.name)) continue
    const src = extraFolderDir(projectId, extra.name)
    if (!fsSync.existsSync(src)) continue
    await fs.mkdir(path.join(entryDir, 'extras'), { recursive: true })
    await fs.rename(src, path.join(entryDir, 'extras', extra.name))
  }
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
  // Extras da versão alvo voltam a ser irmãs do snapshot. Extra que
  // só existia na versão arquivada já saiu daqui com ela.
  for (const extra of target.extraFolders || []) {
    if (!isSafeExtraName(extra?.name)) continue
    const src = path.join(entryDir, 'extras', extra.name)
    if (!fsSync.existsSync(src)) continue
    await fs.rm(extraFolderDir(projectId, extra.name), { recursive: true, force: true })
    await fs.rename(src, extraFolderDir(projectId, extra.name))
  }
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
    deployIncludeSqlite: Boolean(row.deploy_include_sqlite),
    extraFolders: listExtraFolders(projectId)
  }
}

/** Pastas extras adicionadas manualmente, na ordem em que entraram. */
export function listExtraFolders(projectId) {
  const db = getDb()
  return db
    .prepare('SELECT id, source_path, name FROM deploy_extra_folders WHERE project_id = ? ORDER BY id')
    .all(projectId)
    .map((row) => ({ id: row.id, sourcePath: row.source_path, name: row.name, origin: 'manual' }))
}

/** Nomes de pasta irmã que o usuário excluiu de propósito (opt-out). */
export function listExcludedExtraFolders(projectId) {
  const db = getDb()
  return db
    .prepare('SELECT name FROM deploy_extra_folder_exclusions WHERE project_id = ? ORDER BY name')
    .all(projectId)
    .map((row) => row.name)
}

/**
 * Pastas extras EFETIVAS do deploy: manuais ∪ irmãs referenciadas no
 * código (detectadas na hora, entram sozinhas — réplica perfeita não
 * pede clique) − excluídas pelo usuário. Manual ganha da automática
 * no mesmo nome (caminho escolhido à mão manda).
 */
export async function resolveExtraFolders(projectId, detected = null) {
  const manual = listExtraFolders(projectId)
  const excluded = new Set(listExcludedExtraFolders(projectId))
  const byName = new Map(manual.map((e) => [e.name, e]))
  for (const folder of detected ?? (await detectReferencedExtraFolders(projectId))) {
    if (excluded.has(folder.name) || byName.has(folder.name)) continue
    byName.set(folder.name, { ...folder, origin: 'automatica' })
  }
  return [...byName.values()]
}

/**
 * Adiciona uma pasta extra: copiada como irmã do snapshot a cada
 * aplicar, pra referência ../nome resolver igual na isolada
 * (réplica perfeita). Só pasta fora do projeto — dentro já vai
 * junto; ancestral do projeto copiaría o projeto inteiro de novo.
 */
export function addExtraFolder(projectId, sourcePath) {
  const directory = getProjectDirectory(projectId)
  const resolved = path.resolve(sourcePath)
  const name = path.basename(resolved)
  if (!isSafeExtraName(name)) {
    throw new Error(`"${name}" não pode ser pasta extra: o nome é reservado do deploy.`)
  }
  let stat
  try {
    stat = fsSync.statSync(resolved)
  } catch {
    throw new Error(`Pasta não encontrada: ${resolved}`)
  }
  if (!stat.isDirectory()) throw new Error(`Não é uma pasta: ${resolved}`)
  const relToProject = path.relative(directory, resolved)
  if (relToProject === '') throw new Error('Essa é a própria pasta do projeto, ela já vai na cópia.')
  if (!relToProject.startsWith('..') && !path.isAbsolute(relToProject)) {
    throw new Error('Essa pasta fica dentro do projeto, ela já vai junto na cópia isolada.')
  }
  const relProjectToExtra = path.relative(resolved, directory)
  if (!relProjectToExtra.startsWith('..') && !path.isAbsolute(relProjectToExtra)) {
    throw new Error('Essa pasta contém o projeto inteiro. Adicione a pasta irmã específica (ex.: siteweb).')
  }
  const db = getDb()
  // Adicionar à mão desfaz exclusão anterior do mesmo nome.
  db.prepare('DELETE FROM deploy_extra_folder_exclusions WHERE project_id = ? AND name = ?').run(projectId, name)
  try {
    db.prepare('INSERT INTO deploy_extra_folders (project_id, source_path, name) VALUES (?, ?, ?)').run(
      projectId,
      resolved,
      name
    )
  } catch {
    throw new Error(`Já existe uma pasta extra chamada "${name}" neste projeto.`)
  }
  return getProjectDeploySettings(projectId)
}

/**
 * Tira a pasta extra da cópia: manual sai da tabela e, se o código
 * referencia ../nome, grava o opt-out — senão ela voltaria sozinha
 * no próximo aplicar, que é o comportamento padrão.
 */
export async function removeExtraFolder(projectId, name) {
  if (!isSafeExtraName(name)) throw new Error('Pasta extra não encontrada.')
  const detected = (await detectReferencedExtraFolders(projectId)).some((e) => e.name === name)
  const db = getDb()
  const result = db
    .prepare('DELETE FROM deploy_extra_folders WHERE project_id = ? AND name = ?')
    .run(projectId, name)
  if (result.changes === 0 && !detected) throw new Error('Pasta extra não encontrada.')
  if (detected) {
    db.prepare(
      'INSERT OR IGNORE INTO deploy_extra_folder_exclusions (project_id, name) VALUES (?, ?)'
    ).run(projectId, name)
  }
  return getProjectDeploySettings(projectId)
}

/** Desfaz o opt-out: a pasta referenciada volta a entrar sozinha. */
export function includeExtraFolder(projectId, name) {
  const db = getDb()
  const result = db
    .prepare('DELETE FROM deploy_extra_folder_exclusions WHERE project_id = ? AND name = ?')
    .run(projectId, name)
  if (result.changes === 0) throw new Error('Essa pasta não está excluída.')
  return getProjectDeploySettings(projectId)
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

async function fingerprint(rootDir, settings, relPrefix = '') {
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

  await walk(rootDir, relPrefix)
  return { digest: hash.digest('hex'), fileCount, totalSize, truncated: budget > FINGERPRINT_MAX_ENTRIES }
}

/**
 * Impressão digital do que o servidor enxerga: projeto + pastas
 * extras (prefixo ../nome/, igual à referência no código). Sem
 * extras é o fingerprint do projeto puro, pra baseline antiga
 * continuar comparável e não gerar pendência falsa.
 */
async function combinedFingerprint(directory, settings) {
  const project = await fingerprint(directory, { ...settings, projectDirectory: directory })
  const extras = settings.extraFolders || []
  if (extras.length === 0) return project
  const hash = createHash('sha256')
  hash.update(`projeto\0${project.digest}\0`)
  let fileCount = project.fileCount
  let totalSize = project.totalSize
  for (const extra of [...extras].sort((a, b) => a.name.localeCompare(b.name))) {
    const fp = await fingerprint(extra.sourcePath, { ...settings, productionDbSourcePath: null }, `../${extra.name}`)
    hash.update(`extra\0${extra.name}\0${fp.digest}\0`)
    fileCount += fp.fileCount
    totalSize += fp.totalSize
  }
  return { digest: hash.digest('hex'), fileCount, totalSize }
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
  const settings = { ...getProjectDeploySettings(projectId), projectDirectory: directory, extraFolders: await resolveExtraFolders(projectId) }
  // Pasta extra adicionada/removida depois do último aplicar, ou
  // cópia da extra sumida do disco: pendente, pra reaplicar e a
  // isolada voltar a ser réplica do que o servidor enxerga.
  const configuredNames = (settings.extraFolders || []).map((e) => e.name).sort()
  const deployedNames = (meta?.extraFolders || []).map((e) => e.name).sort()
  const extrasMissing = configuredNames.some((name) => !fsSync.existsSync(extraFolderDir(projectId, name)))
  if (JSON.stringify(configuredNames) !== JSON.stringify(deployedNames) || extrasMissing) {
    return { deployed: true, pending: true, reason: 'extra-folders-changed' }
  }
  const live = await combinedFingerprint(directory, settings)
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
 * Builds the `fs.cp` exclude filter: node_modules travels COMPLETE,
 * nothing is ever taken out of it (JSON, SQLite, .git — anything).
 * Outside node_modules: always skips `.git`; skips JSON data files
 * and SQLite databases unless the user accepted that kind for this
 * project (configuration JSON always travels, see isConfigJson);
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
    // node_modules vai COMPLETO, sempre (Caio, 2026-12-30): nada sai
    // de dentro dele — JSON, SQLite, .git, o que for. É parte do
    // pacote (ex.: statuses/codes.json), não dado do projeto. Vale
    // pro projeto e pras pastas extras, que usam este mesmo filtro.
    if (segments.includes('node_modules')) return true
    if (segments.includes('.git')) return false
    if (excludedAbsolute && excludedAbsolute.has(src)) return false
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
  // Extras efetivas detectadas na hora de aplicar: irmã referenciada
  // entra sozinha, sem clique prévio.
  const settings = { ...getProjectDeploySettings(projectId), extraFolders: await resolveExtraFolders(projectId) }
  const { productionDbSourcePath } = settings

  assertNotRunning(listProjectCommandStatuses, projectId, 'aplicar as alterações')

  const extras = settings.extraFolders || []
  for (const extra of extras) {
    if (!fsSync.existsSync(extra.sourcePath)) {
      throw new Error(
        `Pasta extra "${extra.name}" não encontrada em ${extra.sourcePath}. Corrija ou exclua ela na aba Produção antes de aplicar.`
      )
    }
  }

  const rootDir = projectDeployDir(projectId)
  const tmpDir = path.join(rootDir, `_tmp-${Date.now()}`)
  const tmpExtrasDir = path.join(rootDir, `_tmp-extras-${Date.now()}`)
  const currentDir = currentSnapshotDir(projectId)

  await fs.mkdir(rootDir, { recursive: true })
  await fs.rm(tmpDir, { recursive: true, force: true })
  await fs.rm(tmpExtrasDir, { recursive: true, force: true })
  try {
    await fs.cp(directory, tmpDir, {
      recursive: true,
      filter: buildCopyFilter(directory, productionDbSourcePath, settings)
    })
    // Extras com o MESMO filtro do projeto (réplica perfeita, mesma
    // exceção de dado JSON/SQLite), prontas pra virar irmãs.
    for (const extra of extras) {
      await fs.cp(extra.sourcePath, path.join(tmpExtrasDir, extra.name), {
        recursive: true,
        filter: buildCopyFilter(extra.sourcePath, null, settings)
      })
    }
  } catch (err) {
    await fs.rm(tmpDir, { recursive: true, force: true })
    await fs.rm(tmpExtrasDir, { recursive: true, force: true })
    throw err
  }

  // Db snapshot goes into the NEW snapshot before the swap: if it
  // fails, current stays untouched instead of new code without db.
  if (productionDbSourcePath) {
    await snapshotProductionDb(tmpDir, directory, productionDbSourcePath)
  }

  const sourceFingerprint = await combinedFingerprint(directory, settings)
  const meta = {
    copyFilterVersion: COPY_FILTER_VERSION,
    sourceFingerprint: { digest: sourceFingerprint.digest, fileCount: sourceFingerprint.fileCount },
    id: newSnapshotId(),
    deployedAt: new Date().toISOString(),
    hasProductionDb: Boolean(productionDbSourcePath),
    productionDbRelativePath: productionDbSourcePath
      ? path.relative(directory, productionDbSourcePath)
      : null,
    extraFolders: extras.map((e) => ({ name: e.name, sourcePath: e.sourcePath, origin: e.origin || 'manual' }))
  }

  // Atomic-ish swap: current (+ extras da versão antiga) -> history
  // (kept for rollback, last HISTORY_LIMIT), new tmp -> current e
  // cada extra nova vira irmã do snapshot: ../nome resolve igual.
  await archiveCurrent(projectId)
  await fs.rename(tmpDir, currentDir)
  for (const extra of extras) {
    await fs.rm(extraFolderDir(projectId, extra.name), { recursive: true, force: true })
    await fs.rename(path.join(tmpExtrasDir, extra.name), extraFolderDir(projectId, extra.name))
  }
  await fs.rm(tmpExtrasDir, { recursive: true, force: true })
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
  const meta = readMetaSync(currentMetaPath(projectId))
  const extras = (meta?.extraFolders || []).filter(
    (e) => isSafeExtraName(e?.name) && fsSync.existsSync(extraFolderDir(projectId, e.name))
  )
  if (extras.length === 0) {
    await fs.cp(currentSnapshotDir(projectId), destDir, { recursive: true })
    return { destDir, extraFolders: [] }
  }
  // Com extras, o download mantém a estrutura de irmãs: projeto numa
  // pasta e cada extra ao lado, pra ../nome resolver igual fora daqui.
  await fs.cp(currentSnapshotDir(projectId), path.join(destDir, safeName), { recursive: true })
  for (const extra of extras) {
    await fs.cp(extraFolderDir(projectId, extra.name), path.join(destDir, extra.name), { recursive: true })
  }
  return { destDir, extraFolders: extras.map((e) => e.name) }
}

/**
 * Detecta pasta irmã referenciada no código (../nome ou
 * path.join(__dirname, '..', 'nome')) que existe ao lado do projeto.
 * Ela entra AUTOMATICAMENTE no deploy (ver resolveExtraFolders):
 * réplica perfeita não pede clique pra copiar o que o servidor
 * enxerga. Varredura limitada: sem node_modules/.git, só código,
 * arquivo pequeno.
 */
export async function detectReferencedExtraFolders(projectId) {
  const directory = getProjectDirectory(projectId)
  const parentDir = path.dirname(directory)
  const refs = new Map()
  const codeExts = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.json'])
  let budget = 3000

  async function walk(dir) {
    if (budget <= 0) return
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (budget <= 0) return
      budget -= 1
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIR_NAMES.has(entry.name) || ['dist', 'build', '.next', 'vendor'].includes(entry.name)) continue
        await walk(full)
        continue
      }
      if (!entry.isFile() || !codeExts.has(path.extname(entry.name).toLowerCase())) continue
      let text
      try {
        const stat = await fs.stat(full)
        if (stat.size > 256 * 1024) continue
        text = await fs.readFile(full, 'utf8')
      } catch {
        continue
      }
      for (const pattern of [/\.\.\/([A-Za-z0-9][A-Za-z0-9._-]*)/g, /['"]\.\.['"]\s*,\s*['"]([A-Za-z0-9][A-Za-z0-9._-]*)['"]/g]) {
        for (const match of text.matchAll(pattern)) {
          refs.set(match[1], (refs.get(match[1]) || 0) + 1)
        }
      }
    }
  }

  await walk(directory)
  const detected = []
  for (const [name, references] of refs) {
    if (!isSafeExtraName(name)) continue
    if (name === path.basename(directory)) continue
    const sourcePath = path.join(parentDir, name)
    try {
      if (!fsSync.statSync(sourcePath).isDirectory()) continue
    } catch {
      continue
    }
    detected.push({ name, sourcePath, references })
  }
  return detected.sort((a, b) => b.references - a.references)
}

/**
 * Info completa pra aba Produção: settings + extras EFETIVAS (manual
 * + automática) + excluídas que o código ainda referencia (pra UI
 * mostrar o opt-out e oferecer incluir de novo).
 */
export async function getDeployInfo(projectId) {
  const settings = getProjectDeploySettings(projectId)
  const detected = await detectReferencedExtraFolders(projectId)
  const extraFolders = await resolveExtraFolders(projectId, detected)
  const excludedNames = new Set(listExcludedExtraFolders(projectId))
  return {
    ...settings,
    hasDeployment: hasDeployment(projectId),
    extraFolders,
    excludedExtraFolders: detected.filter((e) => excludedNames.has(e.name))
  }
}
