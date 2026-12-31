import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  normalizeAuthMethod, isPing, proofInstructions, classifyProof,
  formatPermissionCard, parsePermissionReply, parseProjectCommand, matchProject,
  normalizePhoneNumber, numberFromJid, isOfficialSender, parseOfficialNumberCommand,
  normalizePacingMode, humanDelayMs, humanGapMs, maybeReaction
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

test('número oficial único: normalização e portão', () => {
  assert.equal(normalizePhoneNumber('+55 (11) 99999-9999'), '5511999999999')
  assert.equal(normalizePhoneNumber('11 99999-9999'), '5511999999999') // sem DDI assume Brasil
  assert.equal(normalizePhoneNumber('5511999999999@s.whatsapp.net'), '5511999999999')
  assert.equal(normalizePhoneNumber('123'), null)
  assert.equal(normalizePhoneNumber('123456789012@lid'), null)
  assert.equal(numberFromJid('5511999999999:3@s.whatsapp.net'), '5511999999999')
  assert.equal(numberFromJid('123456789012@lid'), null)
  // sem oficial: qualquer um passa pro fluxo de prova
  assert.equal(isOfficialSender('5511888888888@s.whatsapp.net', null), true)
  // com oficial: só ele, prova de outro não salva
  assert.equal(isOfficialSender('5511999999999@s.whatsapp.net', '5511999999999'), true)
  assert.equal(isOfficialSender('5511888888888@s.whatsapp.net', '5511999999999'), false)
  assert.equal(isOfficialSender('123456789012@lid', '5511999999999'), false)
})

test('comando "considere apenas esse número permitido"', () => {
  assert.deepEqual(
    parseOfficialNumberCommand('considere apenas esse número permitido: +55 11 99999-9999'),
    { tipo: 'definir', numero: '5511999999999' })
  assert.deepEqual(parseOfficialNumberCommand('considere apenas esse número permitido'),
    { tipo: 'definir', numero: null }) // o do remetente
  assert.deepEqual(parseOfficialNumberCommand('número oficial é +5511999999999'),
    { tipo: 'definir', numero: '5511999999999' })
  assert.deepEqual(parseOfficialNumberCommand('remover número oficial'), { tipo: 'remover' })
  assert.deepEqual(parseOfficialNumberCommand('voltar a qualquer número'), { tipo: 'remover' })
  assert.deepEqual(parseOfficialNumberCommand('listar números autorizados'), { tipo: 'listar' })
  assert.deepEqual(parseOfficialNumberCommand('remover número +55 11 98888-7777'),
    { tipo: 'revogar', numero: '5511988887777' })
  assert.equal(parseOfficialNumberCommand('qual o estado do servidor?'), null)
  assert.equal(parseOfficialNumberCommand('considere apenas esse número permitido: 123'), null)
})

test('ritmo humano: atraso variável, permissão mais curta, nunca instantâneo', () => {
  let seed = 42
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const delays = Array.from({ length: 30 }, () => humanDelayMs({ textLength: 200, random }))
  assert.ok(delays.every((d) => d >= 800 && d <= 12000))
  assert.ok(new Set(delays).size > 3) // variável, não robô cronometrado
  const permissao = Array.from({ length: 30 }, () => humanDelayMs({ kind: 'permissao', textLength: 500, random }))
  assert.ok(permissao.every((d) => d >= 500 && d <= 4500)) // urgente sem ser instantâneo
  assert.ok(humanDelayMs({ mode: 'calmo', random: () => 0.5 }) > humanDelayMs({ mode: 'leve', random: () => 0.5 }))
  assert.equal(normalizePacingMode('x'), 'natural')
  assert.ok(humanGapMs({ random: () => 0 }) >= 1000)
  assert.equal(maybeReaction({ random: () => 0.9 }), null)
  assert.ok(maybeReaction({ random: () => 0.1 }))
})

test('fiação: oficial recusa antes da prova; ritmo só no zap; saída pelo app', () => {
  const service = readFileSync(new URL('../src/main/modules/whatsapp/service.js', import.meta.url), 'utf8')
  // portão do oficial antes de autorizado/prova
  assert.ok(service.indexOf('senderDigits !== official') < service.lastIndexOf('handleUnauthorized(msg)'))
  assert.match(service, /export function setOfficialNumber/)
  assert.match(service, /export function clearOfficialNumber/)
  assert.match(service, /handleOfficialCommand/)
  assert.match(service, /sendQueue/) // fila com espaçamento
  assert.match(service, /typingWhile/)
  assert.match(service, /pacingEnabled.*!== '0'/) // ritmo ligado por padrão
  const transport = readFileSync(new URL('../src/main/modules/whatsapp/transport-baileys.js', import.meta.url), 'utf8')
  assert.match(transport, /sendPresenceUpdate\('composing'|sendPresenceUpdate\(presence/)
  assert.match(transport, /react:/)
  const tools = readFileSync(new URL('../src/main/modules/agent/tools.js', import.meta.url), 'utf8')
  assert.match(tools, /definir_numero_oficial_whatsapp:/) // descritor de confirmação
  const ui = readFileSync(new URL('../src/renderer/components/whatsapp-settings.js', import.meta.url), 'utf8')
  assert.match(ui, /Número oficial único/)
  assert.match(ui, /Voltar a qualquer número/)
  assert.match(ui, /Ritmo humano/)
  assert.match(ui, /o chat do app não muda/)
})
