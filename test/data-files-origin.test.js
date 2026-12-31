import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf-8')
const view = read('src/renderer/views/project-detail-view.js')

test('arquivos de dados seguem a origem vigente, igual terminal/editor', () => {
  assert.match(view, /effectiveDataOrigin/)
  assert.match(view, /decidirPastaTerminal\(info, running, statusesDoProjeto\)/)
  // scan pelo caminho da origem, nunca sempre pela pasta original
  assert.match(view, /scanDataFiles\(chave\)/)
  assert.doesNotMatch(view, /scanDataFiles\(project\.id\)/)
})

test('produção não lista original: troca de origem só parado', () => {
  assert.match(view, /onChoose && origem\.info\?\.snapshotDir && !origem\.running/)
  assert.match(view, /banco de produção \(preservado ao aplicar\)/)
})

test('parado com cópia: escolha explícita com selo', () => {
  assert.match(view, /dataOriginAsk/)
  assert.match(view, /precisaEscolher/)
  assert.match(view, /createFolderBadge\(\{ tipo: 'isolada'/)
  assert.match(view, /createFolderBadge\(\{ tipo: 'original'/)
})

test('lista, SQLite e JSON usam a mesma origem', () => {
  assert.match(view, /renderDataFiles/)
  assert.match(view, /loadSqlite/)
  assert.match(view, /loadJson/)
  assert.ok((view.match(/loadDataFileTree\(origem\)/g) || []).length >= 3)
})
