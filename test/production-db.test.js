import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  decideProductionDbAction,
  placeProductionDb,
  backupProductionDb
} from '../src/main/modules/deploy/production-db.js'

// Regra do banco designado (production-db.js, a mesma que o deploy
// usa com o backup WAL-safe injetado): reaplicar código preserva o
// dado gravado em produção; substituir só com confirmação explícita
// e backup antes. Aqui a cópia injetada é comum porque o que está
// sob teste é a DECISÃO e a origem/destino, não o formato SQLite.

const copyFile = async (src, dest) => {
  const { copyFile: cp } = await import('node:fs/promises')
  await cp(src, dest)
}

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'hlm-proddb-'))
  const devDb = path.join(root, 'original', 'dados.db')
  const prodDb = path.join(root, 'current', 'dados.db')
  await mkdir(path.dirname(devDb), { recursive: true })
  await mkdir(path.dirname(prodDb), { recursive: true })
  await writeFile(devDb, 'dev: aluno de teste')
  await writeFile(prodDb, 'producao: presenca registrada 2026-12-31')
  return { root, devDb, prodDb }
}

test('decisão: sem cópia semeia, com cópia preserva, trocar seletor pede confirmação', () => {
  assert.equal(decideProductionDbAction({
    designatedRelativePath: 'dados.db', deployedRelativePath: null,
    hasProductionCopy: false, replaceConfirmed: false
  }).action, 'seed')
  assert.equal(decideProductionDbAction({
    designatedRelativePath: 'dados.db', deployedRelativePath: 'dados.db',
    hasProductionCopy: true, replaceConfirmed: false
  }).action, 'preserve')
  assert.equal(decideProductionDbAction({
    designatedRelativePath: 'outro.db', deployedRelativePath: 'dados.db',
    hasProductionCopy: true, replaceConfirmed: false
  }).action, 'needs-confirmation')
  assert.equal(decideProductionDbAction({
    designatedRelativePath: 'outro.db', deployedRelativePath: 'dados.db',
    hasProductionCopy: true, replaceConfirmed: true
  }).action, 'replace')
  // Limpar o seletor não apaga a cópia preservada.
  assert.equal(decideProductionDbAction({
    designatedRelativePath: null, deployedRelativePath: 'dados.db',
    hasProductionCopy: true, replaceConfirmed: false
  }).action, 'preserve')
  assert.equal(decideProductionDbAction({
    designatedRelativePath: null, deployedRelativePath: 'dados.db',
    hasProductionCopy: true, replaceConfirmed: true
  }).action, 'remove')
})

test('presença gravada em produção sobrevive ao reaplicar (preserve)', async () => {
  const { root, devDb, prodDb } = await fixture()
  const dest = path.join(root, 'novo-snapshot', 'dados.db')
  await placeProductionDb({
    action: 'preserve', devDbPath: devDb, productionDbPath: prodDb,
    destPath: dest, backupDb: copyFile
  })
  assert.equal(await readFile(dest, 'utf8'), 'producao: presenca registrada 2026-12-31')
})

test('seed copia da pasta original; replace também, mas com backup antes', async () => {
  const { root, devDb, prodDb } = await fixture()
  const backupDir = path.join(root, 'db-backups')
  const { backupPath } = await backupProductionDb({
    productionDbPath: prodDb, backupDir, stamp: '2026-12-31T00-00-00-000Z', backupDb: copyFile
  })
  assert.equal(await readFile(backupPath, 'utf8'), 'producao: presenca registrada 2026-12-31')
  const dest = path.join(root, 'novo-snapshot', 'dados.db')
  await placeProductionDb({
    action: 'replace', devDbPath: devDb, productionDbPath: prodDb,
    destPath: dest, backupDb: copyFile
  })
  assert.equal(await readFile(dest, 'utf8'), 'dev: aluno de teste')
})

test('backup que falha aborta: substituição sem backup não acontece', async () => {
  const { root, prodDb } = await fixture()
  await assert.rejects(
    backupProductionDb({
      productionDbPath: prodDb,
      backupDir: path.join(root, 'db-backups'),
      stamp: 'x',
      backupDb: async () => { throw new Error('disco cheio') }
    }),
    /disco cheio/
  )
  assert.equal((await readdir(path.join(root, 'db-backups'))).length, 0)
})

// Guardas de fiação: o deploy real (Electron) usa esta regra, o
// handler só aceita replaceProductionDb booleano e a UI confirma
// mostrando a perda antes de mandar substituir.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(path.join(root, rel), 'utf8')

test('deploy usa preserve por padrão e backup antes de replace/remove', () => {
  const src = read('src/main/modules/deploy/service.js')
  assert.match(src, /decideProductionDbAction\(\{/)
  assert.match(src, /replaceConfirmed: replaceProductionDb/)
  assert.match(src, /productionDbAction === 'needs-confirmation'/)
  const backupAt = src.indexOf('await backupProductionDb({')
  const placeAt = src.indexOf('await placeProductionDb({')
  assert.ok(backupAt !== -1 && placeAt !== -1 && backupAt < placeAt)
  assert.doesNotMatch(src, /snapshotProductionDb\(tmpDir, directory, productionDbSourcePath\)/)
})

test('handler valida replaceProductionDb e UI confirma com danger', () => {
  assert.match(read('src/main/modules/deploy/handlers.js'), /assertBoolean\(options\.replaceProductionDb/)
  const ui = read('src/renderer/components/deploy-section.js')
  assert.match(ui, /Substituir o banco de produção\?/)
  assert.match(ui, /danger: true/)
  assert.match(ui, /replaceProductionDb: true/)
  assert.match(ui, /PRESERVA os dados de produção/)
})
