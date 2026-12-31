// Internet nativa (túnel): lógica pura + guardas de fiação.
// Desenho do Caio: usuário só interage com o Home Lab; Home Lab
// localiza a porta e entrega só ela pro cm-tunnel por dentro.

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  detectOwnTunnel, friendlyTunnelError, internetPhrase, normalizeDomain,
  parseProcNetTcp, pgrpFromStat, portCandidates, socketInodesFromFdLinks, validPort
} from '../src/main/modules/internet/core.js'

const repo = path.join(import.meta.dirname, '..')
const read = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8')

test('porta: candidatas na ordem de confiança, sem duplicar', () => {
  const ports = portCandidates({
    manualPort: 9000,
    projectPort: 3000,
    healthUrl: 'http://127.0.0.1:4000/health',
    env: { PORT: '5000' },
    args: ['--port', '6000'],
    outputLines: [{ line: 'Server listening on http://localhost:7000' }]
  })
  assert.deepEqual(ports, [9000, 3000, 4000, 5000, 6000, 7000])
  assert.equal(validPort(0), null)
  assert.equal(validPort(70000), null)
  assert.equal(validPort('abc'), null)
})

test('porta: anúncio na saída usa a linha mais nova', () => {
  const ports = portCandidates({
    outputLines: [
      { line: 'listening on port 1111' },
      { line: 'rodando em http://127.0.0.1:2222' }
    ]
  })
  assert.equal(ports[0], 2222)
})

test('domínio: normaliza e recusa lixo', () => {
  assert.equal(normalizeDomain('https://App.MeuDominio.com.br/'), 'app.meudominio.com.br')
  assert.equal(normalizeDomain('app.meudominio.com.br:8443'), 'app.meudominio.com.br')
  assert.equal(normalizeDomain('sem-dominio'), null)
  assert.equal(normalizeDomain('a..b.com'), null)
  assert.equal(normalizeDomain(''), null)
  assert.equal(normalizeDomain('http://x.com; rm -rf'), null)
})

test('/proc: parse de escuta, inodes e pgrp', () => {
  const tcp = [
    '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
    '   0: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12345',
    '   1: 0100007F:1F90 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 99999'
  ].join('\n')
  const listening = parseProcNetTcp(tcp)
  assert.equal(listening.get('12345'), 3000)
  assert.equal(listening.has('99999'), false) // estabelecida, não escuta
  assert.deepEqual(socketInodesFromFdLinks(['socket:[12345]', '/dev/null', 'socket:[7]']), ['12345', '7'])
  assert.equal(pgrpFromStat('123 (node server) S 1 123 123 0 -1'), 123)
  assert.equal(pgrpFromStat('lixo'), null)
})

test('túnel próprio: .cm-tunnel.json, código e dependência detectados', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hlm-internet-'))
  try {
    assert.equal(detectOwnTunnel(dir).hasOwnTunnel, false)
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { 'cm-tunnel': '^1.0.0' } }))
    assert.equal(detectOwnTunnel(dir).hasOwnTunnel, true)
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: {} }))
    fs.writeFileSync(path.join(dir, 'server.js'), "import tunnel from 'cm-tunnel'\n")
    const byCode = detectOwnTunnel(dir)
    assert.equal(byCode.hasOwnTunnel, true)
    assert.match(byCode.reason, /server\.js/)
    fs.rmSync(path.join(dir, 'server.js'))
    fs.writeFileSync(path.join(dir, '.cm-tunnel.json'), '{}')
    assert.equal(detectOwnTunnel(dir).hasOwnTunnel, true)
    // node_modules não conta: dependência de dependência não é a app.
    fs.rmSync(path.join(dir, '.cm-tunnel.json'))
    fs.mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'node_modules', 'x', 'index.js'), "import t from 'cm-tunnel'")
    assert.equal(detectOwnTunnel(dir).hasOwnTunnel, false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('erro amigável: cloudflared ausente e token recusado, sem detalhe técnico', () => {
  assert.match(friendlyTunnelError(new Error('cloudflared ENOENT')), /cloudflared/)
  assert.match(friendlyTunnelError(new Error('token inválido 401')), /token/)
  assert.doesNotMatch(friendlyTunnelError(new Error('stack secreto XYZ')), /XYZ/)
})

test('frase do card sem jargão', () => {
  assert.equal(internetPhrase({ enabled: false }), 'Só nesta máquina')
  assert.equal(internetPhrase({ enabled: true, status: 'online' }), 'No ar na internet')
  assert.equal(
    internetPhrase({ enabled: false, hasOwnTunnel: true, ignoreOwnTunnel: false }),
    'Esta aplicação já vem com túnel próprio'
  )
})

test('fiação: desligado por padrão, lazy, token criptografado, Boby com cartão', () => {
  const db = read('src/main/core/db.js')
  assert.match(db, /015_internet_tunnel/)
  assert.match(db, /internet_enabled INTEGER NOT NULL DEFAULT 0/)

  const service = read('src/main/modules/internet/service.js')
  assert.match(service, /import\('cm-tunnel'\)/) // preguiçoso
  assert.doesNotMatch(service, /from 'cm-tunnel'/) // nunca no topo
  assert.match(service, /provider: 'cloudflare', port/) // só a porta
  assert.doesNotMatch(service, /serve:|rateLimit|fallback|localtunnel|ngrok/) // sem opções do CLI
  assert.match(service, /encryptApiKey\(cleanToken/) // token igual chave da Boby
  assert.doesNotMatch(service, /internet_token_enc[^)]*publicState|token: settings\.internet_token_enc/)
  assert.match(service, /stopAllInternet/)

  const vite = read('electron.vite.config.js')
  assert.match(vite, /'cm-tunnel'/)

  const gate = read('src/main/modules/agent/permission-gate.js')
  assert.match(gate, /'ligar_internet'/)
  assert.match(gate, /'desligar_internet'/)

  const tools = read('src/main/modules/agent/tools.js')
  assert.match(tools, /ligar_internet: \(\) => \{/)
  assert.match(tools, /já vem com túnel próprio/)
  assert.match(tools, /estado_internet/)

  const main = read('src/main/index.js')
  assert.match(main, /buildInternetHandlers/)
  assert.match(main, /startInternetWatcher/)
  assert.match(main, /stopAllInternet/)

  const card = read('src/renderer/components/internet-card.js')
  assert.match(card, /Qualquer pessoa com o link acessa/)
  assert.match(card, /Usar meu domínio/)
  assert.doesNotMatch(card, /cloudflare|cm-tunnel/i) // sem jargão na tela
})
