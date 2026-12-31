import { test } from 'node:test'
import assert from 'node:assert/strict'
import './helpers/stubs.mjs'

const { appendLines } = await import('../src/main/modules/logs/appender.js')
const { readPage } = await import('../src/main/modules/logs/reader.js')

function readAll(commandId, options) {
  const pages = []
  let before = null
  do {
    const page = readPage(1, commandId, { ...options, before })
    pages.unshift(...page.lines)
    before = page.nextBefore
  } while (before)
  return pages
}

test('carregar mais antigas percorre o log inteiro, sem pular nem repetir', () => {
  // 1000 linhas cabem em um bloco de 64 KB; 5000 ocupam vários.
  for (const [commandId, total] of [[1, 1000], [2, 5000]]) {
    const expected = Array.from({ length: total }, (_, i) => `linha ${i} requisição ação ok`)
    appendLines(1, commandId, 'stdout', expected)
    const lines = readAll(commandId, { limit: 200 })
    assert.deepEqual(lines.map((l) => l.text), expected)
    assert.ok(lines.every((l) => l.at && l.stream === 'stdout'))
  }
})

test('busca e filtro de stream também paginam sem perder linha', () => {
  for (let i = 0; i < 300; i++) appendLines(1, 3, i % 2 ? 'stderr' : 'stdout', [`item ${i}`])
  assert.equal(readAll(3, { limit: 20, stream: 'stderr' }).length, 150)
  assert.equal(readAll(3, { limit: 3, search: 'ITEM 29' }).length, 11)
})

test('linha maior que o bloco de leitura volta inteira', () => {
  const big = 'ã'.repeat(100_000)
  appendLines(1, 4, 'stdout', ['antes', big, 'depois'])
  assert.deepEqual(readAll(4, { limit: 1 }).map((l) => l.text), ['antes', big, 'depois'])
})

test('barra invertida, tab e quebra de linha voltam como foram gravados', () => {
  const texts = ['C:\\new\\table', 'a\tb', 'a\nb', '{"msg":"x\\ny"}']
  appendLines(1, 5, 'stdout', texts)
  assert.deepEqual(readAll(5).map((l) => l.text), texts)
})

test('log inexistente devolve página vazia', () => {
  assert.deepEqual(readPage(1, 99), { lines: [], nextBefore: null, size: 0 })
})
