import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  normalizeAuthMethod, isPing, proofInstructions, classifyProof,
  formatPermissionCard, parsePermissionReply, parseProjectCommand, matchProject
} from '../src/main/modules/whatsapp/core.js'

test('ping e método escolhido pelo usuário', () => {
  assert.equal(isPing(' ping '), true)
  assert.equal(isPing('oi'), false)
  assert.equal(normalizeAuthMethod('rosto'), 'rosto')
  assert.equal(normalizeAuthMethod('qualquer'), 'pin-ou-rosto')
  assert.match(proofInstructions('rosto', { hasFace: true }), /foto do teu rosto/)
  assert.match(proofInstructions('pin', { hasPin: true }), /PIN/)
  assert.match(proofInstructions('codigo'), /código de pareamento/)
  assert.match(proofInstructions('rosto', { hasFace: false }), /não configurou/)
})

test('prova classificada conforme o método', () => {
  assert.deepEqual(classifyProof({ hasImage: true }, 'rosto'), { tipo: 'rosto', valor: null })
  assert.deepEqual(classifyProof({ hasImage: true }, 'pin'), { tipo: 'nenhuma', valor: null })
  assert.deepEqual(classifyProof({ text: '123456' }, 'codigo'), { tipo: 'codigo', valor: '123456' })
  assert.deepEqual(classifyProof({ text: '1234' }, 'pin-ou-rosto'), { tipo: 'pin', valor: '1234' })
  assert.deepEqual(classifyProof({ text: 'oi' }, 'pin'), { tipo: 'nenhuma', valor: null })
})

test('cartão de permissão pelo zap com selo e prova', () => {
  const card = formatPermissionCard(
    { titulo: 'O Boby quer aplicar:', comando: 'aplicar', origem: 'producao', pasta: '/x', senha: { tipo: 'pin' } },
    'pin-ou-rosto', { hasPin: true, hasFace: true })
  assert.match(card, /Produção \(cópia isolada\)/)
  assert.match(card, /sim.*PIN.*foto do teu rosto/)
  const simples = formatPermissionCard({ titulo: 'Iniciar?', origem: 'desenvolvimento' }, 'pin', { hasPin: true })
  assert.match(simples, /Desenvolvimento/)
  assert.match(simples, /Responde \*sim\*/)
})

test('resposta de permissão sim/não/PIN/rosto', () => {
  assert.deepEqual(parsePermissionReply({ text: 'sim 1234' }), { decisao: 'sim', pin: '1234' })
  assert.deepEqual(parsePermissionReply({ text: 'não' }), { decisao: 'nao', pin: null })
  assert.deepEqual(parsePermissionReply({ hasImage: true }), { decisao: 'rosto', pin: null })
  assert.deepEqual(parsePermissionReply({ text: 'talvez' }), { decisao: null, pin: null })
})

test('comando de projeto na conversa', () => {
  assert.deepEqual(parseProjectCommand('projetos'), { tipo: 'listar' })
  assert.deepEqual(parseProjectCommand('usar classeid'), { tipo: 'usar', nome: 'classeid' })
  const projects = [{ id: 1, name: 'classeid-servercenter' }, { id: 2, name: 'site' }]
  assert.equal(matchProject(projects, 'classeid').id, 1)
  assert.equal(matchProject(projects, '2').id, 2)
  assert.equal(matchProject(projects, 'nada'), null)
})

test('fiação: Baileys fixado, lazy, isolado; pausa/economia padrão desligada', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.dependencies['@whiskeysockets/baileys'], '7.4.0') // exata, sem ^ — atualizar é decisão
  const transport = readFileSync(new URL('../src/main/modules/whatsapp/transport-baileys.js', import.meta.url), 'utf8')
  assert.match(transport, /import\('@whiskeysockets\/baileys'\)/)
  const service = readFileSync(new URL('../src/main/modules/whatsapp/service.js', import.meta.url), 'utf8')
  assert.doesNotMatch(service, /from '@whiskeysockets\/baileys'/) // só o adaptador conhece a lib
  assert.match(service, /export function pause\(\)/)
  assert.match(service, /economyEnabled.*=== '1'/) // economia desligada por padrão
  assert.match(service, /0o600/)
  const ui = readFileSync(new URL('../src/renderer/components/whatsapp-settings.js', import.meta.url), 'utf8')
  assert.match(ui, /Pausar \(liberar RAM\)/)
  assert.match(ui, /Fora da janela, a Boby demora pra responder/)
  assert.match(ui, /fica ligado o tempo todo/)
})

test('Ajustes por seção navegável, WhatsApp na própria seção', () => {
  const view = readFileSync(new URL('../src/renderer/views/settings-view.js', import.meta.url), 'utf8')
  for (const label of ['Geral', 'Servidores', 'Bloqueio facial', 'Boby', 'WhatsApp']) {
    assert.match(view, new RegExp(`label: '${label}'`))
  }
  assert.match(view, /containers\.whatsapp\.appendChild\(createWhatsappSettings\(\)\)/)
  assert.match(view, /containers\.boby\.appendChild\(agentCard\)/)
  assert.match(view, /containers\.bloqueio\.appendChild\(createFaceLockSettings/)
  assert.match(view, /showSection\(activeSection\)/)
})
