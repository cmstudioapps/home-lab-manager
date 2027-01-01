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
// project: the file picked in the select is only the SEED. The first
// deploy copies it (better-sqlite3 WAL-safe `.backup()`, never a raw
// byte copy) into the isolated snapshot; from then on the production
// copy inside the snapshot is the real database and re-applying code
// PRESERVES it. Replacing it with the live folder's file only happens
// with explicit confirmation, after a backup — see production-db.js.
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
import {
  COPY_FILTER_VERSION,
  buildCopyFilter,
  isDataFileExcluded,
  isInside,
  isValidSnapshotId
} from './filter.js'
import { decideProductionDbAction, placeProductionDb, backupProductionDb, planRollbackProductionDb, removeDbFiles } from './production-db.js'
import { listIgnoredDataFiles, resolveAcceptedDataFiles, placeAcceptedDataFiles } from './ignored-data.js'

export { COPY_FILTER_VERSION, buildCopyFilter, isInside } from './filter.js'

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
const RESERVED_DEPLOY_NAMES = new Set(['current', 'history', 'db', 'db-backups', 'current-meta.json'])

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
// path. Rollback is CODE-ONLY by default: the current production db
// is preserved into the restored snapshot, exactly like re-applying.
// Restoring the old db together only happens with the person's
// explicit acceptance (options.restoreProductionDb === true) —
// rolling code back must never silently rewind production data.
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
    // O id que vale é o nome da pasta no disco, validado: um meta.json
    // adulterado com id "../../x" não pode virar caminho de rename/rm
    // no rollback/prune. Pasta com nome fora do formato nem entra.
    if (!isValidSnapshotId(entry.name)) continue
    const meta = readMetaSync(path.join(historyEntryDir(projectId, entry.name), 'meta.json'))
    metas.push({ ...(meta || { deployedAt: null, hasProductionDb: false }), id: entry.name })
  }
  return metas.sort((a, b) => String(b.id).localeCompare(String(a.id)))
}

async function pruneHistory(projectId) {
  const metas = await listHistory(projectId)
  for (const meta of metas.slice(HISTORY_LIMIT)) {
    // Defesa em profundidade: nunca rm -rf num caminho montado com id
    // fora do formato que nós mesmos geramos.
    if (!isValidSnapshotId(meta.id)) continue
    await fs.rm(historyEntryDir(projectId, meta.id), { recursive: true, force: true })
  }
}

/**
 * Moves the current snapshot (if any) into history under its own meta,
 * so the state being replaced is never destroyed by deploy/rollback.
 */
async function archiveCurrent(projectId, { avoidId = null } = {}) {
  const currentDir = currentSnapshotDir(projectId)
  if (!fsSync.existsSync(currentDir)) return null
  const meta = readMetaSync(currentMetaPath(projectId)) || {
    id: newSnapshotId(),
    deployedAt: null,
    hasProductionDb: false
  }
  // meta.id fora do formato (adulterado/corrompido) nunca vira caminho
  // de rm/rename: arquiva com um id novo gerado aqui.
  if (!isValidSnapshotId(meta.id) || meta.id === avoidId) meta.id = newSnapshotId()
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

// Um deploy/rollback por projeto de cada vez: dois cliques (ou clique
// + automação) concorrentes disputariam o mesmo _tmp/current/history
// e um arquivaria o snapshot que o outro acabou de trocar. A fila é
// por projeto — projetos diferentes continuam em paralelo.
const deployLocks = new Map()

function withProjectDeployLock(projectId, fn) {
  const previous = deployLocks.get(projectId) || Promise.resolve()
  const run = previous.then(fn, fn)
  // A fila guarda uma promessa que nunca rejeita, pra um deploy que
  // falhou não travar os próximos.
  deployLocks.set(projectId, run.then(() => {}, () => {}))
  return run
}

/**
 * Rolls back to a previous snapshot (the newest in history when no
 * snapshotId is given): current goes to history first (reversible),
 * then the chosen snapshot becomes current with the same rename swap
 * deploy uses. Refused while commands run, exactly like deploy.
 *
 * Banco de produção: por padrão o rollback é SÓ CÓDIGO — o banco
 * atual é preservado dentro do snapshot restaurado (cópia WAL-safe
 * preparada ANTES da troca; se ela falhar, nada é trocado). Voltar o
 * banco daquela versão junto só com aceite explícito da pessoa
 * (options.restoreProductionDb === true), porque dado gravado depois
 * daquela versão sai da produção ativa.
 */
export function rollback(projectId, snapshotId, deps, options = {}) {
  return withProjectDeployLock(projectId, () => rollbackLocked(projectId, snapshotId, deps, options))
}

async function rollbackLocked(projectId, snapshotId, { listProjectCommandStatuses }, options = {}) {
  const restoreProductionDb = options?.restoreProductionDb === true
  assertNotRunning(listProjectCommandStatuses, projectId, 'voltar no tempo')
  const history = await listHistory(projectId)
  if (history.length === 0) {
    throw new Error('Ainda não tem versão anterior pra voltar. Aplique alterações pelo menos duas vezes.')
  }
  const target = snapshotId ? history.find((m) => m.id === snapshotId) : history[0]
  if (!target) throw new Error('Versão anterior não encontrada.')
  if (!isValidSnapshotId(target.id)) throw new Error('Versão anterior inválida.')

  const entryDir = historyEntryDir(projectId, target.id)
  const targetSnapshot = path.join(entryDir, 'snapshot')
  if (!fsSync.existsSync(targetSnapshot)) throw new Error('Versão anterior não encontrada.')

  // Banco: onde está o de produção vigente e onde estava o da versão
  // alvo. Meta apontando pra fora do snapshot é recusado antes de
  // qualquer troca — esse caminho vira leitura/remoção.
  const currentDb = currentProductionDb(projectId)
  const targetRelativePath = target.productionDbRelativePath ?? null
  const targetDbPath = targetRelativePath ? path.join(targetSnapshot, targetRelativePath) : null
  if (targetDbPath && !isInside(targetSnapshot, targetDbPath)) {
    throw new Error('O registro da versão anterior aponta o banco de produção pra fora da cópia isolada. Voltar foi recusado pra não tocar em arquivo fora dela.')
  }
  const plan = planRollbackProductionDb({
    restoreConfirmed: restoreProductionDb,
    currentRelativePath: currentDb.deployedRelativePath,
    hasCurrentCopy: currentDb.hasProductionCopy,
    targetRelativePath
  })

  // Preservar: cópia WAL-safe do banco atual preparada ANTES de
  // arquivar/trocar. Se falhar, o rollback aborta com a produção
  // intacta — nunca troca o código e descobre depois que o banco
  // atual se perdeu. O original continua no snapshot arquivado
  // (reversível), aqui vai só uma cópia consistente.
  const rootDir = projectDeployDir(projectId)
  const preservedTmp = plan.action === 'preserve'
    ? path.join(rootDir, `_tmp-rollback-db-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.db`)
    : null
  try {
    if (preservedTmp) await backupDbFile(currentDb.productionDbPath, preservedTmp)

    await archiveCurrent(projectId, { avoidId: target.id })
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

    // Banco dentro do snapshot restaurado, conforme o plano:
    // restore = o da versão alvo já veio junto; preserve = entra a
    // cópia do atual (sidecars velhos da versão alvo saem antes, pra
    // WAL de outra época não ser reaplicado); remove-target = sem
    // cópia atual, o banco antigo não ressuscita sozinho.
    const restoredMeta = { ...target }
    if (plan.action === 'preserve') {
      const destPath = path.join(currentSnapshotDir(projectId), plan.destRelativePath)
      if (!isInside(currentSnapshotDir(projectId), destPath)) {
        throw new Error('O registro da versão aplicada aponta o banco de produção pra fora da cópia isolada.')
      }
      await fs.mkdir(path.dirname(destPath), { recursive: true })
      await removeDbFiles(destPath)
      if (targetRelativePath && targetRelativePath !== plan.destRelativePath) {
        await removeDbFiles(path.join(currentSnapshotDir(projectId), targetRelativePath))
      }
      await fs.rename(preservedTmp, destPath)
      restoredMeta.hasProductionDb = true
      restoredMeta.productionDbRelativePath = plan.destRelativePath
      restoredMeta.productionDbAction = 'preserve-rollback'
    } else if (plan.action === 'remove-target') {
      if (targetRelativePath) {
        await removeDbFiles(path.join(currentSnapshotDir(projectId), targetRelativePath))
      }
      if (currentDb.deployedRelativePath && currentDb.deployedRelativePath !== targetRelativePath) {
        await removeDbFiles(path.join(currentSnapshotDir(projectId), currentDb.deployedRelativePath))
      }
      restoredMeta.hasProductionDb = false
      restoredMeta.productionDbRelativePath = null
      restoredMeta.productionDbAction = 'preserve-rollback'
    } else {
      restoredMeta.productionDbAction = 'restore-rollback'
    }
    restoredMeta.rollbackRestoredDb = plan.action === 'restore'
    await writeMeta(currentMetaPath(projectId), restoredMeta)
    await pruneHistory(projectId)

    const db = getDb()
    db.prepare(
      `UPDATE projects SET last_deployed_at = @deployedAt,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = @projectId`
    ).run({ projectId, deployedAt: target.deployedAt })

    return {
      ...getProjectDeploySettings(projectId),
      rolledBackTo: target,
      rollbackRestoredDb: plan.action === 'restore',
      productionDbPreserved: plan.action !== 'restore'
    }
  } finally {
    if (preservedTmp) await fs.rm(preservedTmp, { force: true }).catch(() => {})
  }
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
  if (path.resolve(directory) === resolved) throw new Error('Essa é a própria pasta do projeto, ela já vai na cópia.')
  if (isInside(directory, resolved)) {
    throw new Error('Essa pasta fica dentro do projeto, ela já vai junto na cópia isolada.')
  }
  if (isInside(resolved, directory, { allowEqual: true })) {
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
    if (!isInside(directory, resolved)) {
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
    // Projeto novo nasce em modo produção sem cópia: a mensagem tem
    // que ensinar o próximo passo, não parecer erro do servidor.
    throw new Error(
      'Modo produção ligado, mas nada aplicado ainda. Abra a aba Produção do projeto e clique em "Aplicar primeira versão" antes de iniciar.'
    )
  }

  const snapshotDir = currentSnapshotDir(projectId)
  const liveCwd = originalCwd || projectDirectory
  const relative = path.relative(projectDirectory, liveCwd)

  // cwd lives outside the project tree entirely (unusual) — nothing to
  // freeze there, so leave it pointed at the live path. isInside (not
  // startsWith('..')) so a cwd in a `..foo/` folder inside the project
  // still maps into the snapshot.
  if (!isInside(projectDirectory, liveCwd, { allowEqual: true })) return liveCwd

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
  // Trocar/limpar o banco designado (ou os opt-ins de JSON/SQLite)
  // depois do último aplicar é pendência: o fingerprint ignora o
  // banco designado de propósito, então sem comparar as settings
  // gravadas no meta a troca passava despercebida e a produção
  // seguia com o banco antigo.
  const currentDbRel = settings.productionDbSourcePath
    ? path.relative(directory, settings.productionDbSourcePath)
    : null
  const deployedSettings = meta?.deploySettings
  const settingsChanged = deployedSettings
    ? deployedSettings.productionDbRelativePath !== currentDbRel ||
      Boolean(deployedSettings.deployIncludeJson) !== settings.deployIncludeJson ||
      Boolean(deployedSettings.deployIncludeSqlite) !== settings.deployIncludeSqlite
    : (meta?.productionDbRelativePath ?? null) !== currentDbRel
  if (settingsChanged) {
    return { deployed: true, pending: true, reason: 'deploy-settings-changed' }
  }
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
 * Cópia WAL-safe de um banco SQLite: better-sqlite3 .backup() produz
 * snapshot consistente mesmo com escrita em andamento — fs.copyFile
 * cru poderia pegar leitura rasgada. É o backupDb injetado na regra
 * de produção (production-db.js).
 */
async function backupDbFile(sourcePath, destPath) {
  await fs.mkdir(path.dirname(destPath), { recursive: true })
  const source = new Database(sourcePath, { readonly: true, fileMustExist: true })
  try {
    await source.backup(destPath)
  } finally {
    source.close()
  }
}

/**
 * Onde está a cópia de produção vigente do banco designado: dentro do
 * snapshot atual, no caminho relativo gravado no meta do último
 * aplicar. Meta adulterado apontando pra fora do snapshot é recusado
 * — esse caminho vira leitura e backup, nunca pode escapar.
 */
function currentProductionDb(projectId) {
  const meta = readMetaSync(currentMetaPath(projectId))
  const deployedRelativePath = meta?.productionDbRelativePath ?? null
  if (!deployedRelativePath) return { deployedRelativePath: null, productionDbPath: null, hasProductionCopy: false }
  const productionDbPath = path.join(currentSnapshotDir(projectId), deployedRelativePath)
  if (!isInside(currentSnapshotDir(projectId), productionDbPath)) {
    throw new Error('O registro da versão aplicada aponta o banco de produção pra fora da cópia isolada. Aplique de novo pra corrigir.')
  }
  let hasProductionCopy = false
  try {
    hasProductionCopy = fsSync.statSync(productionDbPath).isFile()
  } catch { /* sem cópia ainda: próxima aplicação semeia */ }
  return { deployedRelativePath, productionDbPath, hasProductionCopy }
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
export function deploy(projectId, deps, options = {}) {
  return withProjectDeployLock(projectId, () => deployLocked(projectId, deps, options))
}

/**
 * Raízes onde moram os arquivos de dados ignorados: o projeto e cada
 * pasta extra, com onde eles estão em produção hoje (pra comparar e
 * fazer backup antes de aceitar por cima).
 */
function ignoredDataRoots(projectId, directory, extras) {
  return [
    { prefix: '', sourceDir: directory, productionDir: currentSnapshotDir(projectId) },
    ...extras.map((extra) => ({
      prefix: `../${extra.name}`,
      sourceDir: extra.sourcePath,
      productionDir: extraFolderDir(projectId, extra.name)
    }))
  ]
}

/** Lista pública (sem caminho absoluto) pra tela de aplicar. */
async function listIgnoredForUi(projectId, directory, settings, extras) {
  const ignored = await listIgnoredDataFiles({
    roots: ignoredDataRoots(projectId, directory, extras),
    settings,
    designatedDbPath: settings.productionDbSourcePath
  })
  return ignored.map(({ id, kind, size, productionState }) => ({ id, kind, size, productionState }))
}

async function deployLocked(projectId, { listProjectCommandStatuses }, options = {}) {
  // Substituir o banco de produção pelo arquivo da pasta original só
  // com confirmação explícita da pessoa (botão próprio na aba
  // Produção). Aplicar código, sozinho, nunca substitui.
  const replaceProductionDb = options?.replaceProductionDb === true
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

  // Fingerprint ANTES da cópia: ele é a baseline do "tem pendência?".
  // Calculado depois, um arquivo editado DURANTE a cópia (que não
  // entrou no snapshot) entraria na baseline e a pendência sumia —
  // produção rodando código velho com a UI dizendo "aplicado".
  // Antes, o pior caso é pendência falsa (reaplicar resolve).
  const sourceFingerprint = await combinedFingerprint(directory, settings)

  const rootDir = projectDeployDir(projectId)
  const tmpSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const tmpDir = path.join(rootDir, `_tmp-${tmpSuffix}`)
  const tmpExtrasDir = path.join(rootDir, `_tmp-extras-${tmpSuffix}`)
  const currentDir = currentSnapshotDir(projectId)

  await fs.mkdir(rootDir, { recursive: true })
  // try/finally: qualquer falha daqui pra frente (cópia, snapshot do
  // banco, swap) limpa os _tmp — antes, falha no banco deixava a
  // cópia inteira abandonada em deployments/<id>/_tmp-* pra sempre.
  // No sucesso os renames já consumiram os _tmp e o rm é no-op.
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

    // Banco designado: preservar a cópia de produção é o padrão —
    // reaplicar código não apaga dado gravado no ar. Substituir pelo
    // arquivo da pasta original só com confirmação explícita, e com
    // backup antes; trocar o seletor pra outro arquivo com cópia de
    // produção existente para aqui pedindo essa confirmação.
    const designatedRelativePath = productionDbSourcePath
      ? path.relative(directory, productionDbSourcePath)
      : null
    const currentDb = currentProductionDb(projectId)
    const { action: productionDbAction } = decideProductionDbAction({
      designatedRelativePath,
      deployedRelativePath: currentDb.deployedRelativePath,
      hasProductionCopy: currentDb.hasProductionCopy,
      replaceConfirmed: replaceProductionDb
    })
    if (productionDbAction === 'needs-confirmation') {
      throw new Error(
        `O banco de produção mudou no seletor (antes: ${currentDb.deployedRelativePath}; agora: ${designatedRelativePath}) e já existe dado gravado em produção. ` +
        'Aplicar assim trocaria o banco de produção. Confirme a substituição na aba Produção — um backup é feito antes.'
      )
    }
    let productionDbBackup = null
    if (productionDbAction === 'replace' || productionDbAction === 'remove') {
      const backup = await backupProductionDb({
        productionDbPath: currentDb.productionDbPath,
        backupDir: path.join(rootDir, 'db-backups'),
        stamp: newSnapshotId(),
        backupDb: backupDbFile
      })
      productionDbBackup = backup.backupName
    }
    // Banco entra no snapshot NOVO antes do swap: se falhar, o atual
    // fica intacto em vez de código novo sem banco.
    if (productionDbAction !== 'none') {
      await placeProductionDb({
        action: productionDbAction,
        devDbPath: productionDbSourcePath,
        productionDbPath: currentDb.productionDbPath,
        // Sem designado mas com cópia preservada, ela volta pra
        // posição de onde veio — limpar o seletor não apaga dado.
        destPath: path.join(tmpDir, designatedRelativePath ?? currentDb.deployedRelativePath),
        backupDb: backupDbFile
      })
    }

    // Aceite seletivo de arquivos ignorados (Caio, 2027-01-01): só
    // entra o que a pessoa selecionou na tela de aplicar — um a um
    // ou todos. Sem seleção, ignorado continua ignorado como sempre.
    // Os ids são resolvidos contra a lista real recalculada aqui;
    // caminho nenhum vem da tela. Aceito entra na cópia nova por
    // cima do de produção, com backup do de produção antes
    // (data-backups/<quando>/). Caso que motivou: versao.json
    // ignorado como JSON de dados quebrou produção sem o arquivo.
    const ignored = await listIgnoredDataFiles({
      roots: ignoredDataRoots(projectId, directory, extras),
      settings,
      designatedDbPath: productionDbSourcePath
    })
    const accepted = resolveAcceptedDataFiles(ignored, options?.acceptedDataFiles)
    let acceptedDataBackup = null
    if (accepted.length > 0) {
      const stamp = newSnapshotId()
      const tmpDirByPrefix = new Map([
        ['', tmpDir],
        ...extras.map((extra) => [`../${extra.name}`, path.join(tmpExtrasDir, extra.name)])
      ])
      const placed = await placeAcceptedDataFiles(accepted, {
        tmpDirByPrefix,
        backupDir: path.join(rootDir, 'data-backups', stamp),
        backupDb: backupDbFile
      })
      if (placed.backups.length > 0) acceptedDataBackup = stamp
    }

    const meta = {
      copyFilterVersion: COPY_FILTER_VERSION,
      sourceFingerprint: { digest: sourceFingerprint.digest, fileCount: sourceFingerprint.fileCount },
      id: newSnapshotId(),
      deployedAt: new Date().toISOString(),
      hasProductionDb: productionDbAction !== 'none' && productionDbAction !== 'remove',
      productionDbRelativePath: designatedRelativePath ??
        (productionDbAction === 'preserve' ? currentDb.deployedRelativePath : null),
      // Settings que moldaram esta cópia: hasPendingChanges compara
      // com as atuais — trocar o banco designado ou os opt-ins depois
      // de aplicar conta como pendência.
      deploySettings: {
        productionDbRelativePath: productionDbSourcePath
          ? path.relative(directory, productionDbSourcePath)
          : null,
        deployIncludeJson: settings.deployIncludeJson,
        deployIncludeSqlite: settings.deployIncludeSqlite
      },
      extraFolders: extras.map((e) => ({ name: e.name, sourcePath: e.sourcePath, origin: e.origin || 'manual' })),
      // O que aconteceu com o banco nesta aplicação (preserve/seed/
      // replace) e o backup feito antes de substituir, se houve.
      productionDbAction,
      productionDbBackup,
      // Arquivos ignorados aceitos nesta aplicação e onde ficou o
      // backup do que estava em produção (null sem backup).
      acceptedDataFiles: accepted.map((e) => e.id),
      acceptedDataBackup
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
    await writeMeta(currentMetaPath(projectId), meta)
    await pruneHistory(projectId)

    const db = getDb()
    db.prepare(
      `UPDATE projects SET last_deployed_at = @deployedAt,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = @projectId`
    ).run({ projectId, deployedAt: meta.deployedAt })

    return {
      ...getProjectDeploySettings(projectId),
      productionDbAction,
      productionDbBackup,
      acceptedDataFiles: accepted.map((e) => e.id),
      acceptedDataBackup
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    await fs.rm(tmpExtrasDir, { recursive: true, force: true }).catch(() => {})
  }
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
  const directory = getProjectDirectory(projectId)
  let currentDb
  try {
    currentDb = currentProductionDb(projectId)
  } catch {
    currentDb = { deployedRelativePath: null, productionDbPath: null, hasProductionCopy: false }
  }
  const designatedRelativePath = settings.productionDbSourcePath
    ? path.relative(directory, settings.productionDbSourcePath)
    : null
  const deployed = hasDeployment(projectId)
  return {
    ...settings,
    hasDeployment: deployed,
    // Caminho da cópia isolada pra UI abrir terminal nela e mostrar o
    // selo Produção com o caminho (null sem nada aplicado).
    snapshotDir: deployed ? currentSnapshotDir(projectId) : null,
    extraFolders,
    excludedExtraFolders: detected.filter((e) => excludedNames.has(e.name)),
    // Arquivos de dados que o aplicar ignora (JSON/SQLite fora da
    // cópia): a tela lista pra pessoa aceitar os que quiser — um a
    // um ou todos — ao aplicar. Config JSON/.env já viajam e não
    // aparecem aqui.
    ignoredDataFiles: await listIgnoredForUi(projectId, directory, settings, extraFolders),
    // Pra UI deixar explícito, sem jargão: qual arquivo é a semente,
    // se já existe banco de produção gravando e se trocar o seletor
    // vai pedir confirmação de substituição no próximo aplicar.
    productionDb: {
      designatedRelativePath,
      deployedRelativePath: currentDb.deployedRelativePath,
      hasProductionCopy: currentDb.hasProductionCopy,
      designationChanged: Boolean(
        designatedRelativePath &&
        currentDb.hasProductionCopy &&
        currentDb.deployedRelativePath &&
        currentDb.deployedRelativePath !== designatedRelativePath
      )
    }
  }
}
