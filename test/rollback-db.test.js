import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { planRollbackProductionDb, removeDbFiles } from '../src/main/modules/deploy/production-db.js'

// Rollback do banco DESATIVADO por padrão (Caio, 2026-12-31): sem
// aceite explícito, voltar versão é só código e o banco de produção
// atual é preservado. Banco junto só com restoreConfirmed === true.

test('plano: padrão preserva banco atual; junto só com aceite explícito', () => {
  const base = { currentRelativePath: 'dados.db', hasCurrentCopy: true, targetRelativePath: 'dados.db' }
  assert.deepEqual(planRollbackProductionDb({ ...base, restoreConfirmed: false }),
    { action: 'preserve', destRelativePath: 'dados.db' })
  assert.deepEqual(planRollbackProductionDb({ ...base, restoreConfirmed: undefined }),
    { action: 'preserve', destRelativePath: 'dados.db' })
  // Truthy que não é true literal não conta como aceite.
  assert.equal(planRollbackProductionDb({ ...base, restoreConfirmed: 'sim' }).action, 'preserve')
  assert.deepEqual(planRollbackProductionDb({ ...base, restoreConfirmed: true }),
    { action: 'restore', destRelativePath: 'dados.db' })
})

test('plano: sem cópia atual, banco antigo não ressuscita sozinho', () => {
  assert.deepEqual(planRollbackProductionDb({
    restoreConfirmed: false, currentRelativePath: null, hasCurrentCopy: false, targetRelativePath: 'dados.db'
  }), { action: 'remove-target', destRelativePath: null })
  assert.equal(planRollbackProductionDb({
    restoreConfirmed: true, currentRelativePath: null, hasCurrentCopy: false, targetRelativePath: 'dados.db'
  }).action, 'restore')
})

test('removeDbFiles apaga banco e sidecars WAL, ausente é ok', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'hlm-rollback-db-'))
  const db = path.join(root, 'dados.db')
  await writeFile(db, 'velho')
  await writeFile(`${db}-wal`, 'wal velho')
  await writeFile(`${db}-shm`, 'shm velho')
  await writeFile(`${db}-journal`, 'journal velho')
  await removeDbFiles(db)
  for (const f of [db, `${db}-wal`, `${db}-shm`, `${db}-journal`]) {
    await assert.rejects(access(f))
  }
  await removeDbFiles(db) // de novo: sem erro
  await removeDbFiles(null)
})

// Guardas de fiação (Electron/DOM não roda em Node puro): padrão sem
// flag em todas as camadas, opção separada com aviso na UI e na Boby.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(path.join(root, rel), 'utf8')

test('backend: restore só com flag true literal, preservação antes da troca', () => {
  const src = read('src/main/modules/deploy/service.js')
  assert.match(src, /const restoreProductionDb = options\?\.restoreProductionDb === true/)
  assert.match(src, /planRollbackProductionDb\(\{/)
  const backupAt = src.indexOf('await backupDbFile(currentDb.productionDbPath, preservedTmp)')
  const archiveAt = src.indexOf('await archiveCurrent(projectId, { avoidId: target.id })')
  assert.ok(backupAt !== -1 && archiveAt !== -1 && backupAt < archiveAt,
    'cópia do banco atual preparada antes de arquivar/trocar')
  assert.match(src, /removeDbFiles\(destPath\)/)
  assert.match(src, /productionDbPreserved: plan\.action !== 'restore'/)
})

test('handler/preload: flag validada booleana, padrão desligado', () => {
  const handlers = read('src/main/modules/deploy/handlers.js')
  assert.match(handlers, /assertBoolean\(options\.restoreProductionDb, 'restoreProductionDb'\)/)
  assert.match(handlers, /restoreProductionDb: options\?\.restoreProductionDb === true/)
  assert.match(read('src/preload/index.js'), /rollback: \(projectId, snapshotId, options\)/)
})

test('UI: padrão só código, banco junto é opção separada com aviso', () => {
  const ui = read('src/renderer/components/deploy-section.js')
  assert.match(ui, /Voltar só o código \(banco preservado\)/)
  assert.match(ui, /extraLabel: temBanco \? 'Voltar código e banco' : null/)
  assert.match(ui, /sai da produção ativa/)
  assert.match(ui, /restoreProductionDb: restoreDb/)
  assert.match(ui, /rollback do banco|banco de produção atual\. Voltar o banco junto só se você aceitar/)
  const dialog = read('src/renderer/components/confirm-dialog.js')
  assert.match(dialog, /extraLabel/)
  assert.match(dialog, /settle\('extra'\)/)
})

test('Boby: padrão preserva, voltarBancoJunto só explícito e cartão avisa', () => {
  const tools = read('src/main/modules/agent/tools.js')
  assert.match(tools, /restoreProductionDb: params\?\.voltarBancoJunto === true/)
  assert.match(tools, /banco de produção atual é PRESERVADO/)
  assert.match(tools, /sai da produção ativa/)
  assert.match(tools, /Na dúvida, NÃO mande voltarBancoJunto/)
})

test('manual/README: rollback do banco desativado por padrão', () => {
  assert.match(read('manual/boby.md'), /rollback do banco é desativado por padrão/)
  assert.match(read('README.md'), /rollback do banco é desativado por padrão/)
})
