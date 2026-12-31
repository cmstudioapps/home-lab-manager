import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fraseDePasta, fraseStatusProducao } from '../src/renderer/components/run-origin.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(path.join(root, rel), 'utf8')
const fmt = () => '31/12 08:00'

// --- 1) Import nasce em modo produção --------------------------------

test('createProject: INSERT nasce production_mode=1, sem tocar existentes', () => {
  const src = read('src/main/modules/projects/service.js')
  assert.match(src, /INSERT INTO projects \([^)]*production_mode\)\s*\n?\s*VALUES \([^)]*, 1\)/)
  // Nenhum UPDATE em massa ligando produção em projeto antigo.
  assert.doesNotMatch(src, /UPDATE projects SET production_mode/)
  // DEFAULT da coluna/migration intacto: existente não muda sozinho.
  const db = read('src/main/core/db.js')
  assert.match(db, /production_mode INTEGER NOT NULL DEFAULT 0/)
})

test('iniciar sem cópia aplicada orienta aplicar a primeira versão', () => {
  const deploy = read('src/main/modules/deploy/service.js')
  assert.match(deploy, /nada aplicado ainda\. Abra a aba Produção do projeto e clique em "Aplicar primeira versão" antes de iniciar/)
  // Frase de origem do card/Produção diz o mesmo pra quem não tentou iniciar.
  const frase = fraseDePasta({ productionMode: true, hasDeployment: false, lastDeployedAt: null }, false)
  assert.match(frase.text, /nada aplicado ainda\. Aplique antes de iniciar/)
  // E o formulário de criar avisa antes.
  assert.match(read('src/renderer/views/project-form.js'), /já entra em modo produção/)
})

// --- 3) Estados honestos ---------------------------------------------

test('fraseStatusProducao: "no ar" só rodando, da pasta que vale', () => {
  const info = { productionMode: true, hasDeployment: true, lastDeployedAt: '2026-12-31T11:00:00Z' }
  assert.match(fraseStatusProducao(info, { pending: false }, true, fmt), /^No ar da cópia isolada/)
  const parado = fraseStatusProducao(info, { pending: false }, false, fmt)
  assert.match(parado, /^Parado — ao iniciar, roda da cópia isolada/)
  assert.doesNotMatch(parado, /No ar/)

  const desligado = { ...info, productionMode: false }
  assert.match(fraseStatusProducao(desligado, { pending: false }, true, fmt), /^No ar da pasta original \(modo produção desligado\)/)
  assert.match(fraseStatusProducao(desligado, { pending: false }, false, fmt), /^Parado — ao iniciar, roda da pasta original/)

  assert.match(
    fraseStatusProducao(info, { pending: true }, false, fmt),
    /alterações na pasta original ainda não aplicadas/
  )
  assert.match(
    fraseStatusProducao({ productionMode: true, hasDeployment: false }, null, false, fmt),
    /Aplicar primeira versão.*antes de iniciar/
  )
  assert.match(
    fraseStatusProducao({ productionMode: false, hasDeployment: false }, null, false, fmt),
    /rodam direto da pasta original/
  )
})

test('deploy-section usa a frase por estado, sem "No ar" fixo', () => {
  const src = read('src/renderer/components/deploy-section.js')
  assert.match(src, /fraseStatusProducao\(info, pending, running, formatDateTime\)/)
  assert.doesNotMatch(src, /No ar com a versão/)
})

test('sidebar: versão real via app:ping, nenhum v0.1.3 fixo', () => {
  assert.match(read('src/main/ipc/handlers.js'), /version: app\.getVersion\(\)/)
  const app = read('src/renderer/app.js')
  assert.doesNotMatch(app, /v0\.1\.3/)
  assert.match(app, /data-app-version/)
  assert.match(app, /appVersion \? `v\$\{appVersion\}`/)
})

test('subtítulo da Boby honesto: opera servidor, não edita arquivo', () => {
  const panel = read('src/renderer/components/agent-panel.js')
  assert.match(panel, /opera o servidor; não edita arquivos/)
  assert.doesNotMatch(panel, /só lê arquivos e banco/)
})

test('projects-view: erro de leitura ≠ vazio, com tentar de novo', () => {
  const src = read('src/renderer/views/projects-view.js')
  assert.match(src, /Erro ao carregar os projetos/)
  assert.match(src, /Tentar de novo/)
  assert.match(src, /não quer dizer que eles sumiram/)
  // O catch não cai mais no estado vazio com projects = [].
  const catchBlock = src.slice(src.indexOf('projects:list failed'), src.indexOf('lastProjects = projects'))
  assert.match(catchBlock, /return/)
})
