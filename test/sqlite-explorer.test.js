import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { userData } from './helpers/stubs.mjs'

const { DatabaseSync } = await import('node:sqlite')
const sqlite = await import('../src/main/modules/sqlite-explorer/service.js')
const { changedValues } = await import('../src/renderer/views/sqlite-view.js')

const file = path.join(userData, 'dados.db')
const seed = new DatabaseSync(file)
seed.exec(`
  CREATE TABLE sem_pk (a TEXT, b TEXT);
  INSERT INTO sem_pk VALUES ('user_name', 'x'), ('x', 'user_name'), ('userXname', 'x'), ('x', 'C:\\foo'), ('igual', 'igual'), ('igual', 'igual');
  CREATE TABLE com_pk (id INTEGER PRIMARY KEY, nome TEXT);
  INSERT INTO com_pk VALUES (7, 'ana');
  CREATE VIEW visao AS SELECT * FROM sem_pk;
`.replaceAll('\\\\', '\\'))
seed.close()
const { id } = sqlite.openDatabase(file)
test.after(() => sqlite.closeAll())

test('busca com _ % e barra invertida acha em qualquer coluna, literal', () => {
  assert.equal(sqlite.searchRows(id, 'sem_pk', 'user_name').total, 2)
  assert.equal(sqlite.searchRows(id, 'sem_pk', 'C:\\foo').total, 1)
  assert.equal(sqlite.searchRows(id, 'sem_pk', '%').total, 0)
})

test('tabela sem PK: linha traz rowid sem virar coluna, e só ela muda', () => {
  const page = sqlite.getRows(id, 'sem_pk')
  assert.deepEqual(page.columns, ['a', 'b'])
  const [first] = sqlite.searchRows(id, 'sem_pk', 'igual').rows
  assert.equal(sqlite.updateRow(id, 'sem_pk', { rowid: first.rowid }, { b: 'novo' }).changes, 1)
  assert.equal(sqlite.deleteRow(id, 'sem_pk', { rowid: first.rowid }).changes, 1)
  assert.equal(sqlite.searchRows(id, 'sem_pk', 'igual').total, 1)
})

test('tabela com PK e view seguem sem rowid', () => {
  assert.deepEqual({ ...sqlite.getRows(id, 'com_pk').rows[0] }, { id: 7, nome: 'ana' })
  assert.deepEqual(Object.keys(sqlite.getRows(id, 'visao').rows[0]), ['a', 'b'])
})

test('editar manda só o que mudou: BLOB e texto vazio ficam intactos', () => {
  const row = { rowid: 1, foto: new Uint8Array([1, 2, 3]), vazio: '', nulo: null, idade: 5, nome: 'ana' }
  const form = { foto: '1,2,3', vazio: null, nulo: null, idade: '5', nome: 'bia' }
  assert.deepEqual(changedValues(row, form), { nome: 'bia' })
  assert.deepEqual(changedValues(row, { ...form, nome: null }), { nome: null })
})
