import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decidirPastaTerminal } from '../src/renderer/components/run-origin.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(path.join(root, rel), 'utf8')

// Regra do Caio, igual ao botão do editor: rodando na cópia isolada o
// terminal abre nela, rodando na original abre nela, parado pergunta
// qual pasta (cópia só se existir).

test('rodando na cópia isolada: terminal abre na isolada, sem perguntar', () => {
  assert.deepEqual(
    decidirPastaTerminal({ productionMode: true, hasDeployment: true }, true),
    { acao: 'abrir', tipo: 'isolada' }
  )
})

test('rodando na original: terminal abre na original, mesmo com cópia guardada', () => {
  assert.deepEqual(
    decidirPastaTerminal({ productionMode: false, hasDeployment: true }, true),
    { acao: 'abrir', tipo: 'original' }
  )
  // Produção ligado sem cópia e algo no ar: subiu da original.
  assert.deepEqual(
    decidirPastaTerminal({ productionMode: true, hasDeployment: false }, true),
    { acao: 'abrir', tipo: 'original' }
  )
})

test('parado com cópia: pergunta qual pasta', () => {
  assert.deepEqual(
    decidirPastaTerminal({ productionMode: true, hasDeployment: true }, false),
    { acao: 'perguntar' }
  )
  assert.deepEqual(
    decidirPastaTerminal({ productionMode: false, hasDeployment: true }, false),
    { acao: 'perguntar' }
  )
})

test('parado sem cópia: abre na original direto, sem pergunta impossível', () => {
  assert.deepEqual(
    decidirPastaTerminal({ productionMode: true, hasDeployment: false }, false),
    { acao: 'abrir', tipo: 'original' }
  )
  assert.deepEqual(decidirPastaTerminal(null, false), { acao: 'abrir', tipo: 'original' })
})

test('fiação: aba Terminal resolve origem e mostra selo, não abre sempre na original', () => {
  const src = read('src/renderer/views/project-detail-view.js')
  assert.match(src, /decidirPastaTerminal\(info, running, statusesDoProjeto\)/)
  assert.match(src, /createFolderBadge\(\{ tipo, caminho \}\)/)
  assert.match(src, /renderTerminalView\(\{ cwd: caminho \}\)/)
  assert.doesNotMatch(src, /renderTerminalView\(\{ cwd: project\.directory \}\)/)
  // Pergunta oferece as duas pastas com selo.
  assert.match(src, /O servidor está parado\. Em qual pasta você quer abrir o terminal\?/)
  // getInfo expõe o caminho da cópia pra UI abrir nela.
  const deploy = read('src/main/modules/deploy/service.js')
  assert.match(deploy, /snapshotDir: deployed \? currentSnapshotDir\(projectId\) : null/)
})
