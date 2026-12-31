import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { paginarLinhas, outlineArquivo, buscarComContexto } from '../src/main/modules/agent/file-read.js'

const grande = Array.from({ length: 1000 }, (_, i) => `linha ${i + 1}`).join('\n')

test('página padrão corta em 200, diz total e como continuar', () => {
  const r = paginarLinhas(grande, { caminho: 'server.js' })
  assert.ok(r.includes('linhas 1–200 de 1000'))
  assert.ok(r.includes('200: linha 200'))
  assert.ok(!r.includes('201: linha 201'))
  assert.ok(r.includes('{"inicio":201}'))
})

test('faixa pedida, teto de limite e fim do arquivo', () => {
  const r = paginarLinhas(grande, { caminho: 'a.js', inicio: 990, limite: 9999 })
  assert.ok(r.includes('linhas 990–1000 de 1000'))
  assert.ok(r.includes('[fim do arquivo]'))
  assert.ok(paginarLinhas(grande, { inicio: 5000 }).includes('não existe'))
  const teto = paginarLinhas(grande, { limite: 9999 })
  assert.ok(teto.includes('linhas 1–400 de 1000'))
})

test('linha gigante não estoura o orçamento de caracteres', () => {
  const r = paginarLinhas('x'.repeat(50000) + '\ncurta', { caminho: 'min.js' })
  assert.ok(r.length < 13000)
  assert.ok(r.includes('[linha cortada]'))
})

test('outline: funções/exports/rotas com linha; JSON vira chaves', () => {
  const code = [
    "const express = require('express')",
    'function subir() {}',
    'const handler = async (req, res) => {}',
    "app.get('/portao', handler)",
    'module.exports = { subir }'
  ].join('\n')
  const r = outlineArquivo(code, { caminho: 'server.js' })
  assert.ok(r.includes('5 linha(s)'))
  assert.ok(r.includes('2: function subir'))
  assert.ok(r.includes("4: app.get('/portao'"))
  assert.ok(r.includes('ler_arquivo'))
  const j = outlineArquivo('{"name":"x","scripts":{"start":"node s.js"}}', { caminho: 'package.json' })
  assert.ok(j.includes('name, scripts'))
})

test('busca com contexto curto, total e truncamento avisado', () => {
  const arquivos = [{ caminho: 'a.js', content: 'antes\nconst porta = 3000\ndepois\noutra porta aqui' }]
  const r = buscarComContexto(arquivos, 'porta', { contexto: 1, limite: 1 })
  assert.ok(r.includes('2 ocorrência(s)'))
  assert.ok(r.includes('mostrando 1 (truncado)'))
  assert.ok(r.includes('> a.js:2: const porta = 3000'))
  assert.ok(r.includes('a.js:1: antes'))
  assert.ok(!r.includes('outra porta'))
  assert.ok(buscarComContexto(arquivos, 'nada').includes('Nada encontrado'))
})

test('fiação: tools paginadas, onde boby, manual ensina explorar', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
  const tools = read('src/main/modules/agent/tools.js')
  assert.ok(tools.includes('resumo_arquivo') && tools.includes('paginarLinhas') && tools.includes("params?.onde === 'boby'"))
  assert.ok(tools.includes('comece por aqui em arquivo grande'))
  assert.ok(read('manual/boby.md').includes('Explorar arquivo aos poucos'))
})

test('aba Arquivos da Boby intuitiva: hierarquia, estados, fora do projeto', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
  const tab = read('src/renderer/components/boby-files.js')
  for (const trecho of ['fora da pasta do projeto', 'clique pra ver o código', 'Escolha um arquivo',
    'A Boby ainda não criou nenhum arquivo', 'Tentar de novo', '✓ Copiado', 'só leitura']) {
    assert.ok(tab.includes(trecho), trecho)
  }
  const css = read('src/renderer/styles/agent.css')
  assert.ok(css.includes('.boby-files__layout') && css.includes('.boby-files__empty-icon'))
  assert.ok(!tab.includes('.innerHTML'))
})
