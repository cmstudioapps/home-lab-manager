import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { execFileSync } from 'node:child_process'
import {
  COPY_FILTER_VERSION,
  buildCopyFilter,
  isInside,
  isValidSnapshotId
} from '../src/main/modules/deploy/filter.js'

const NO_DATA = { deployIncludeJson: false, deployIncludeSqlite: false }

async function makeProject(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'deploy-filter-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const src = path.join(root, 'projeto')
  const dest = path.join(root, 'copia')
  await fs.mkdir(src, { recursive: true })
  return { root, src, dest }
}

async function write(file, text = 'x') {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, text)
}

test('filtro v4: pasta dados.json/ não some, arquivo dados.json fica fora', async (t) => {
  const { src, dest } = await makeProject(t)
  await write(path.join(src, 'dados.json', 'dentro.txt'))
  await write(path.join(src, 'solto.json'))
  await write(path.join(src, 'banco.db', 'dentro.txt'))
  await write(path.join(src, 'solto.db'))
  await write(path.join(src, '.cm-tunnel.json'))
  await write(path.join(src, 'index.js'))
  await write(path.join(src, 'node_modules', 'pacote', 'dados.json'))
  await write(path.join(src, '.git', 'config'))

  await fs.cp(src, dest, { recursive: true, filter: buildCopyFilter(src, null, NO_DATA) })

  assert.equal(fsSync.existsSync(path.join(dest, 'dados.json', 'dentro.txt')), true)
  assert.equal(fsSync.existsSync(path.join(dest, 'solto.json')), false)
  assert.equal(fsSync.existsSync(path.join(dest, 'banco.db', 'dentro.txt')), true)
  assert.equal(fsSync.existsSync(path.join(dest, 'solto.db')), false)
  assert.equal(fsSync.existsSync(path.join(dest, '.cm-tunnel.json')), true)
  assert.equal(fsSync.existsSync(path.join(dest, 'index.js')), true)
  assert.equal(fsSync.existsSync(path.join(dest, 'node_modules', 'pacote', 'dados.json')), true)
  assert.equal(fsSync.existsSync(path.join(dest, '.git')), false)
  assert.equal(COPY_FILTER_VERSION, 4)
})

test('filtro: opt-in traz JSON/SQLite; banco designado nunca vai pela cópia genérica', async (t) => {
  const { src, dest } = await makeProject(t)
  const dbPath = path.join(src, 'producao.db')
  await write(path.join(src, 'dados.json'))
  await write(dbPath)
  await write(`${dbPath}-wal`)
  await write(path.join(src, 'outro.db'))

  const settings = { deployIncludeJson: true, deployIncludeSqlite: true }
  await fs.cp(src, dest, { recursive: true, filter: buildCopyFilter(src, dbPath, settings) })

  assert.equal(fsSync.existsSync(path.join(dest, 'dados.json')), true)
  assert.equal(fsSync.existsSync(path.join(dest, 'outro.db')), true)
  assert.equal(fsSync.existsSync(path.join(dest, 'producao.db')), false)
  assert.equal(fsSync.existsSync(path.join(dest, 'producao.db-wal')), false)
})

test('filtro: FIFO e socket são pulados, cópia não trava', async (t) => {
  const { src, dest } = await makeProject(t)
  await write(path.join(src, 'index.js'))
  let hasFifo = true
  try {
    execFileSync('mkfifo', [path.join(src, 'cano')])
  } catch {
    hasFifo = false
  }
  const server = net.createServer()
  await new Promise((resolve) => server.listen(path.join(src, 'sock'), resolve))
  t.after(() => server.close())

  await fs.cp(src, dest, { recursive: true, filter: buildCopyFilter(src, null, NO_DATA) })

  assert.equal(fsSync.existsSync(path.join(dest, 'index.js')), true)
  if (hasFifo) assert.equal(fsSync.existsSync(path.join(dest, 'cano')), false)
  assert.equal(fsSync.existsSync(path.join(dest, 'sock')), false)
})

test('isInside: ..foo dentro do projeto não é fuga', () => {
  assert.equal(isInside('/proj', '/proj/..foo/arquivo.js'), true)
  assert.equal(isInside('/proj', '/proj/sub'), true)
  assert.equal(isInside('/proj', '/proj'), false)
  assert.equal(isInside('/proj', '/proj', { allowEqual: true }), true)
  assert.equal(isInside('/proj', '/outro'), false)
  assert.equal(isInside('/proj', '/proj/../outro'), false)
  assert.equal(isInside('/proj', '/projeto-irmao'), false)
})

test('isValidSnapshotId: só o formato que o deploy gera', () => {
  assert.equal(isValidSnapshotId('2026-12-31T08-00-00-000Z'), true)
  assert.equal(isValidSnapshotId('../../etc'), false)
  assert.equal(isValidSnapshotId('..'), false)
  assert.equal(isValidSnapshotId('a/b'), false)
  assert.equal(isValidSnapshotId(''), false)
  assert.equal(isValidSnapshotId(null), false)
  assert.equal(isValidSnapshotId(123), false)
})
