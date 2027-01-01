import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  listIgnoredDataFiles,
  resolveAcceptedDataFiles,
  placeAcceptedDataFiles
} from '../src/main/modules/deploy/ignored-data.js'

const NO_DATA = { deployIncludeJson: false, deployIncludeSqlite: false }

async function makeTree(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'deploy-ignored-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const src = path.join(root, 'projeto')
  const prod = path.join(root, 'current')
  const tmp = path.join(root, '_tmp')
  const backupDir = path.join(root, 'data-backups', 'stamp')
  await fs.mkdir(src, { recursive: true })
  await fs.mkdir(prod, { recursive: true })
  await fs.mkdir(tmp, { recursive: true })
  return { root, src, prod, tmp, backupDir }
}

async function write(file, text) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, text)
}

const fakeBackupDb = async (src, dest) => {
  await fs.mkdir(path.dirname(dest), { recursive: true })
  await fs.copyFile(src, dest)
}

test('lista: versao.json aparece, config/.env/node_modules/designado não', async (t) => {
  const { src, prod } = await makeTree(t)
  await write(path.join(src, 'versao.json'), '{"versao":"1.2.3"}')
  await write(path.join(src, 'dados', 'alunos.json'), '[]')
  await write(path.join(src, 'outro.db'), 'db')
  await write(path.join(src, 'outro.db-wal'), 'wal')
  await write(path.join(src, '.cm-tunnel.json'), '{}')
  await write(path.join(src, 'package.json'), '{}')
  await write(path.join(src, 'config.json'), '{}')
  await write(path.join(src, '.env'), 'X=1')
  await write(path.join(src, 'node_modules', 'pacote', 'dados.json'), '{}')
  await write(path.join(src, 'producao.db'), 'db')
  await write(path.join(prod, 'dados', 'alunos.json'), '[{"nome":"prod"}]')

  const ignored = await listIgnoredDataFiles({
    roots: [{ prefix: '', sourceDir: src, productionDir: prod }],
    settings: NO_DATA,
    designatedDbPath: path.join(src, 'producao.db')
  })

  assert.deepEqual(ignored.map((f) => f.id), ['dados/alunos.json', 'outro.db', 'versao.json'])
  const byId = Object.fromEntries(ignored.map((f) => [f.id, f]))
  assert.equal(byId['versao.json'].productionState, 'novo')
  assert.equal(byId['dados/alunos.json'].productionState, 'diferente')
  assert.equal(byId['outro.db'].kind, 'sqlite')
})

test('lista: opt-in ligado tira o tipo da lista; igual é igual', async (t) => {
  const { src, prod } = await makeTree(t)
  await write(path.join(src, 'versao.json'), '{"v":1}')
  await write(path.join(prod, 'versao.json'), '{"v":1}')
  await write(path.join(src, 'banco.db'), 'db')

  const ignored = await listIgnoredDataFiles({
    roots: [{ prefix: '', sourceDir: src, productionDir: prod }],
    settings: { deployIncludeJson: false, deployIncludeSqlite: true }
  })
  assert.deepEqual(ignored.map((f) => f.id), ['versao.json'])
  assert.equal(ignored[0].productionState, 'igual')
})

test('aceite: selecionado entra por cima com backup; não selecionado fica fora', async (t) => {
  const { src, prod, tmp, backupDir } = await makeTree(t)
  await write(path.join(src, 'versao.json'), '{"versao":"nova"}')
  await write(path.join(src, 'dados.json'), '{"dev":true}')
  await write(path.join(prod, 'versao.json'), '{"versao":"producao"}')

  const ignored = await listIgnoredDataFiles({
    roots: [{ prefix: '', sourceDir: src, productionDir: prod }],
    settings: NO_DATA
  })
  const accepted = resolveAcceptedDataFiles(ignored, ['versao.json'])
  const placed = await placeAcceptedDataFiles(accepted, {
    tmpDirByPrefix: new Map([['', tmp]]),
    backupDir,
    backupDb: fakeBackupDb
  })

  assert.deepEqual(placed.accepted, ['versao.json'])
  assert.deepEqual(placed.backups, ['versao.json'])
  assert.equal(await fs.readFile(path.join(tmp, 'versao.json'), 'utf8'), '{"versao":"nova"}')
  assert.equal(await fs.readFile(path.join(backupDir, 'versao.json'), 'utf8'), '{"versao":"producao"}')
  assert.equal(fsSync.existsSync(path.join(tmp, 'dados.json')), false)
})

test('aceite todos: pasta extra entra como ../nome com backup no nome dela', async (t) => {
  const { root, src, prod, tmp, backupDir } = await makeTree(t)
  const extraSrc = path.join(root, 'siteweb')
  const extraProd = path.join(root, 'deployments', 'siteweb')
  const extraTmp = path.join(root, '_tmp-extras', 'siteweb')
  await write(path.join(src, 'versao.json'), '{"v":2}')
  await write(path.join(extraSrc, 'avisos.json'), '["novo"]')
  await write(path.join(extraProd, 'avisos.json'), '["producao"]')
  await fs.mkdir(extraTmp, { recursive: true })

  const ignored = await listIgnoredDataFiles({
    roots: [
      { prefix: '', sourceDir: src, productionDir: prod },
      { prefix: '../siteweb', sourceDir: extraSrc, productionDir: extraProd }
    ],
    settings: NO_DATA
  })
  assert.deepEqual(ignored.map((f) => f.id), ['../siteweb/avisos.json', 'versao.json'])

  const accepted = resolveAcceptedDataFiles(ignored, ignored.map((f) => f.id))
  await placeAcceptedDataFiles(accepted, {
    tmpDirByPrefix: new Map([['', tmp], ['../siteweb', extraTmp]]),
    backupDir,
    backupDb: fakeBackupDb
  })
  assert.equal(await fs.readFile(path.join(extraTmp, 'avisos.json'), 'utf8'), '["novo"]')
  assert.equal(await fs.readFile(path.join(backupDir, 'siteweb', 'avisos.json'), 'utf8'), '["producao"]')
  assert.equal(await fs.readFile(path.join(tmp, 'versao.json'), 'utf8'), '{"v":2}')
})

test('aceite: id fora da lista é recusado; sem seleção nada entra', async (t) => {
  const { src, prod } = await makeTree(t)
  await write(path.join(src, 'versao.json'), '{}')
  const ignored = await listIgnoredDataFiles({
    roots: [{ prefix: '', sourceDir: src, productionDir: prod }],
    settings: NO_DATA
  })
  assert.deepEqual(resolveAcceptedDataFiles(ignored, undefined), [])
  assert.deepEqual(resolveAcceptedDataFiles(ignored, []), [])
  assert.throws(() => resolveAcceptedDataFiles(ignored, ['../../etc/passwd']), /não é um arquivo/)
  assert.throws(() => resolveAcceptedDataFiles(ignored, ['package.json']), /não é um arquivo/)
  assert.throws(() => resolveAcceptedDataFiles(ignored, 'versao.json'), /lista/)
})
