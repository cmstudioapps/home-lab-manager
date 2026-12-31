// WhatsApp da Boby: conversar e permitir coisas pelo zap.
//
// Desenho (ordens do Caio):
// - Ajustes > WhatsApp conecta por QR Code (aparelho conectado).
// - Qualquer número pode conversar, desde que mande "ping" e
//   prove quem é: código de pareamento, PIN ou foto do rosto —
//   QUEM ESCOLHE o método é o usuário, nos Ajustes.
// - As tools enviam o pedido de permissão pelo zap: mesmo portão
//   único do app, cartão vira mensagem, resposta sim/não (+PIN ou
//   rosto quando a ação exige e conforme a escolha do usuário).
// - RAM é prioridade: Baileys preguiçoso (só carrega ao conectar),
//   versão fixada atrás de adaptador isolado. O usuário pode
//   PAUSAR/encerrar a conexão pra liberar a RAM mantendo as
//   credenciais (religar não pede QR novo) — nunca encerra sozinho,
//   EXCETO no ciclo de economia que o próprio usuário ligar nos
//   Ajustes (desligado por padrão): conecta por X minutos a cada Y
//   pra ver mensagem nova e desliga de novo. Fora da janela, a
//   resposta atrasa — a UI avisa isso com todas as letras.
// - Falha do WhatsApp nunca derruba o Home Lab nem os servidores.

import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow } from 'electron'
import { getDb } from '../../core/db.js'
import { listProjects } from '../projects/service.js'
import { sendMessage, resolveConfirm, resolveConfirmVerified, onAutonomousMessage } from '../agent/service.js'
import { hasPin, verifyPin, listPeople, recognizeFace } from '../facelock/service.js'
import {
  normalizeAuthMethod, isPing, proofInstructions, classifyProof,
  formatPermissionCard, parsePermissionReply, parseProjectCommand,
  matchProject, displayNumber, normalizePhoneNumber, numberFromJid,
  isOfficialSender, parseOfficialNumberCommand, normalizePacingMode,
  humanDelayMs, humanGapMs, maybeReaction, maybeEmojiSuffix
} from './core.js'
import { getOfficialNumber, setOfficialNumber as storeOfficialNumber, clearOfficialNumber as storeClearOfficialNumber } from './official.js'
import { connectBaileys } from './transport-baileys.js'

export const BAILEYS_PINNED_VERSION = '7.4.0'

const SETTINGS = {
  enabled: 'whatsapp.enabled', // usuário conectou alguma vez e quer religar ao abrir
  paused: 'whatsapp.paused', // pausado por ordem do usuário: não religa sozinho
  method: 'whatsapp.authMethod',
  pairCodeHash: 'whatsapp.pairCodeHash',
  economyEnabled: 'whatsapp.economy.enabled',
  economyOnMinutes: 'whatsapp.economy.onMinutes',
  economyEveryMinutes: 'whatsapp.economy.everyMinutes',
  // Ritmo humano SÓ no WhatsApp (chat nativo do app fica como
  // está): atraso variável + digitando + reação ocasional, pra
  // não parecer robô e não tomar ban. Ligado por padrão.
  pacingEnabled: 'whatsapp.pacing.enabled',
  pacingMode: 'whatsapp.pacing.mode'
}

function pacingConfig() {
  return {
    enabled: getSetting(SETTINGS.pacingEnabled) !== '0',
    mode: normalizePacingMode(getSetting(SETTINGS.pacingMode))
  }
}
export function setPacing({ enabled, mode } = {}) {
  if (enabled != null) setSetting(SETTINGS.pacingEnabled, enabled ? '1' : '0')
  if (mode != null) setSetting(SETTINGS.pacingMode, normalizePacingMode(mode))
  broadcast()
  return getStatus()
}

function getSetting(key) {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key)
  return row ? row.value : null
}
function setSetting(key, value) {
  if (value === null) { getDb().prepare('DELETE FROM settings WHERE key = ?').run(key); return }
  getDb().prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value))
}

function sessionDir() {
  return path.join(app.getPath('userData'), 'whatsapp-session')
}

async function ensureSessionDir() {
  const dir = sessionDir()
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  // Credenciais do aparelho conectado são como chave privada:
  // pasta 700, arquivos 600, nunca log/git/tela.
  await fs.chmod(dir, 0o700).catch(() => {})
  const files = await fs.readdir(dir).catch(() => [])
  await Promise.all(files.map((f) => fs.chmod(path.join(dir, f), 0o600).catch(() => {})))
  return dir
}

// --- Estado ---------------------------------------------------------------
let transport = null
let status = 'desligado' // desligado|conectando|aguardando-qr|conectado|pausado|economia-esperando|erro
let qrDataUrl = null
let ownJid = null
let lastError = null
let reconnectTimer = null
let economyTimer = null
let economyOffTimer = null
const sentIds = new Set()
const pendingProofs = new Map() // jid -> { attempts, until }
const pendingPermissions = new Map() // jid -> { requestId, card, timer }
const pendingOfficial = new Map() // jid -> { tipo, numero, until }
const lastRefusalAt = new Map() // jid -> ts (não responder recusa em rajada)
const lastReactionAt = new Map() // jid -> ts
const busyJids = new Set()

function economyConfig() {
  return {
    enabled: getSetting(SETTINGS.economyEnabled) === '1',
    onMinutes: clampMinutes(getSetting(SETTINGS.economyOnMinutes), 2),
    everyMinutes: clampMinutes(getSetting(SETTINGS.economyEveryMinutes), 30)
  }
}
function clampMinutes(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n >= 1 && n <= 1440 ? Math.round(n) : fallback
}

export function getStatus() {
  return {
    status,
    qrDataUrl,
    ownNumber: ownJid ? displayNumber(ownJid) : null,
    method: normalizeAuthMethod(getSetting(SETTINGS.method)),
    hasPin: hasPin(),
    hasFace: listPeople().length > 0,
    pairCode: pairCodePlain,
    economy: economyConfig(),
    pacing: pacingConfig(),
    officialNumber: getOfficialNumber() ? `+${getOfficialNumber()}` : null,
    baileysVersion: BAILEYS_PINNED_VERSION,
    lastError,
    authorized: listAuthorized()
  }
}

function broadcast() {
  const payload = getStatus()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.webContents.isDestroyed()) win.webContents.send('whatsapp:event', payload)
  }
}
function setStatus(next, error = null) {
  status = next
  lastError = error
  broadcast()
}

// --- Código de pareamento (método 'codigo') --------------------------------
let pairCodePlain = null
function ensurePairCode() {
  if (pairCodePlain) return pairCodePlain
  pairCodePlain = String(crypto.randomInt(100000, 1000000))
  setSetting(SETTINGS.pairCodeHash, crypto.createHash('sha256').update(pairCodePlain).digest('hex'))
  return pairCodePlain
}
export function rotatePairCode() {
  pairCodePlain = null
  ensurePairCode()
  broadcast()
  return getStatus()
}
function checkPairCode(code) {
  const stored = getSetting(SETTINGS.pairCodeHash)
  if (!stored) return false
  const hash = crypto.createHash('sha256').update(String(code)).digest('hex')
  return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(stored))
}

// --- Autorizados ------------------------------------------------------------
function listAuthorized() {
  return getDb().prepare('SELECT jid, name, project_id, authorized_at FROM whatsapp_authorized ORDER BY authorized_at').all()
    .map((r) => ({ jid: r.jid, numero: displayNumber(r.jid), name: r.name, projectId: r.project_id, authorizedAt: r.authorized_at }))
}
function getAuthorized(jid) {
  return getDb().prepare('SELECT * FROM whatsapp_authorized WHERE jid = ?').get(jid) ?? null
}
function authorize(jid, name) {
  getDb().prepare('INSERT INTO whatsapp_authorized (jid, name) VALUES (?, ?) ON CONFLICT(jid) DO UPDATE SET name = excluded.name')
    .run(jid, name ?? null)
  broadcast()
}
export function revokeAuthorized(jid) {
  getDb().prepare('DELETE FROM whatsapp_authorized WHERE jid = ?').run(String(jid))
  broadcast()
  return getStatus()
}

// --- Número oficial único ---------------------------------------------------
// Só ele conversa/autoriza pelo zap; outro número é recusado mesmo
// acertando PIN/rosto/código. Saída sempre pelo app (Ajustes), pra
// ninguém ficar trancado fora: aqui, no painel ou pelo próprio
// número oficial, sempre com confirmação clara antes de travar.
export function setOfficialNumber(input) {
  const digits = storeOfficialNumber(input)
  // Pendência de outro número morre na hora: prova e permissão.
  for (const jid of [...pendingProofs.keys()]) if (!isOfficialSender(jid, digits)) pendingProofs.delete(jid)
  for (const [jid, pending] of [...pendingPermissions]) {
    if (isOfficialSender(jid, digits)) continue
    clearTimeout(pending.timer)
    pendingPermissions.delete(jid)
    resolveConfirm(pending.requestId, false)
  }
  broadcast()
  return getStatus()
}
export function clearOfficialNumber() {
  storeClearOfficialNumber()
  broadcast()
  return getStatus()
}

// --- Conexão ----------------------------------------------------------------
export async function connect({ fromEconomy = false } = {}) {
  if (transport) return getStatus()
  setSetting(SETTINGS.enabled, '1')
  if (!fromEconomy) setSetting(SETTINGS.paused, '0')
  setStatus('conectando')
  try {
    const dir = await ensureSessionDir()
    transport = await connectBaileys({
      sessionDir: dir,
      onQr: async (qr) => {
        try {
          const qrcode = (await import('qrcode')).default
          qrDataUrl = await qrcode.toDataURL(qr, { width: 280, margin: 1 })
        } catch { qrDataUrl = null }
        setStatus('aguardando-qr')
      },
      onOpen: (jid) => {
        ownJid = jid
        qrDataUrl = null
        ensurePairCode()
        setStatus('conectado')
        scheduleEconomyOff()
      },
      onClose: ({ loggedOut }) => {
        transport = null
        ownJid = null
        if (loggedOut) {
          setSetting(SETTINGS.enabled, '0')
          setStatus('desligado', 'O aparelho foi desconectado no celular. Conecta de novo pelo QR Code.')
          return
        }
        if (getSetting(SETTINGS.paused) === '1') { setStatus('pausado'); return }
        if (economyConfig().enabled) { scheduleEconomyOn(); setStatus('economia-esperando'); return }
        setStatus('erro', 'Conexão com o WhatsApp caiu. Tentando religar…')
        reconnectTimer = setTimeout(() => connect().catch(() => {}), 15000)
        reconnectTimer.unref?.()
      },
      onMessage: handleMessage
    })
  } catch (err) {
    transport = null
    console.error('[whatsapp] conectar falhou:', err?.message)
    setStatus('erro', 'Não consegui conectar no WhatsApp. O Home Lab e os servidores seguem normais; tenta de novo nos Ajustes.')
  }
  return getStatus()
}

/**
 * Pausar/encerrar por ordem do usuário: libera socket e Baileys da
 * RAM, MANTÉM as credenciais — religar reconecta sem QR novo.
 * Nunca acontece sozinho (só botão ou ciclo de economia ligado
 * pelo próprio usuário).
 */
export function pause() {
  setSetting(SETTINGS.paused, '1')
  clearEconomyTimers()
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
  transport?.close()
  transport = null
  ownJid = null
  qrDataUrl = null
  setStatus('pausado')
  return getStatus()
}

export async function resume() {
  setSetting(SETTINGS.paused, '0')
  return connect()
}

/** Desconectar de vez: logout + apaga a sessão (próxima vez pede QR). */
export async function disconnect() {
  setSetting(SETTINGS.enabled, '0')
  setSetting(SETTINGS.paused, '0')
  clearEconomyTimers()
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
  const atual = transport
  transport = null
  ownJid = null
  qrDataUrl = null
  try { await atual?.logout() } catch { /* já desconectado */ }
  await fs.rm(sessionDir(), { recursive: true, force: true }).catch(() => {})
  setStatus('desligado')
  return getStatus()
}

// --- Ciclo de economia (opcional, desligado por padrão) ---------------------
function clearEconomyTimers() {
  if (economyTimer) { clearTimeout(economyTimer); economyTimer = null }
  if (economyOffTimer) { clearTimeout(economyOffTimer); economyOffTimer = null }
}
function scheduleEconomyOff() {
  const eco = economyConfig()
  if (!eco.enabled || getSetting(SETTINGS.paused) === '1') return
  if (economyOffTimer) clearTimeout(economyOffTimer)
  economyOffTimer = setTimeout(() => {
    // Janela acabou: desliga pra liberar RAM (credenciais ficam) e
    // agenda a próxima janela. Permissão pendente segura a janela.
    if (pendingPermissions.size > 0) { scheduleEconomyOff(); return }
    transport?.close()
    transport = null
    ownJid = null
    scheduleEconomyOn()
    setStatus('economia-esperando')
  }, eco.onMinutes * 60000)
  economyOffTimer.unref?.()
}
function scheduleEconomyOn() {
  const eco = economyConfig()
  if (!eco.enabled || getSetting(SETTINGS.paused) === '1') return
  if (economyTimer) clearTimeout(economyTimer)
  const wait = Math.max(1, eco.everyMinutes - eco.onMinutes) * 60000
  economyTimer = setTimeout(() => connect({ fromEconomy: true }).catch(() => {}), wait)
  economyTimer.unref?.()
}

export function setEconomy({ enabled, onMinutes, everyMinutes } = {}) {
  setSetting(SETTINGS.economyEnabled, enabled ? '1' : '0')
  if (onMinutes != null) setSetting(SETTINGS.economyOnMinutes, clampMinutes(onMinutes, 2))
  if (everyMinutes != null) setSetting(SETTINGS.economyEveryMinutes, clampMinutes(everyMinutes, 30))
  clearEconomyTimers()
  if (enabled && transport) scheduleEconomyOff()
  if (enabled && !transport && getSetting(SETTINGS.paused) !== '1' && getSetting(SETTINGS.enabled) === '1') {
    scheduleEconomyOn()
    setStatus('economia-esperando')
  }
  if (!enabled && status === 'economia-esperando') connect().catch(() => {})
  broadcast()
  return getStatus()
}

export function setMethod(method) {
  setSetting(SETTINGS.method, normalizeAuthMethod(method))
  if (normalizeAuthMethod(method) === 'codigo') ensurePairCode()
  broadcast()
  return getStatus()
}

/**
 * Atualização da biblioteca: NUNCA automática nem obrigatória.
 * Versão fixada; este botão só consulta e avisa se saiu outra —
 * atualizar é decisão consciente (quebrou ou segurança), numa
 * atualização do Home Lab, não tarefa do usuário toda semana.
 */
export async function checkLibraryUpdate() {
  try {
    const res = await fetch('https://registry.npmjs.org/@whiskeysockets%2Fbaileys/latest', { signal: AbortSignal.timeout(8000) })
    if (!res.ok) throw new Error(`registry ${res.status}`)
    const data = await res.json()
    return {
      pinned: BAILEYS_PINNED_VERSION,
      latest: data.version ?? null,
      hasUpdate: Boolean(data.version && data.version !== BAILEYS_PINNED_VERSION),
      message: data.version && data.version !== BAILEYS_PINNED_VERSION
        ? `Saiu a ${data.version} da biblioteca do WhatsApp. Não precisa atualizar agora: a ${BAILEYS_PINNED_VERSION} continua valendo até quebrar ou sair correção de segurança, e aí entra numa atualização do Home Lab.`
        : `Biblioteca do WhatsApp na versão fixada ${BAILEYS_PINNED_VERSION}, sem atualização pendente.`
    }
  } catch {
    return { pinned: BAILEYS_PINNED_VERSION, latest: null, hasUpdate: false, message: 'Não consegui consultar agora. Sem problema: a versão fixada continua valendo.' }
  }
}

// --- Conversa ---------------------------------------------------------------
// Ritmo humano (SÓ WhatsApp; chat nativo do app não muda): fila
// serial com espaçamento, "digitando…" e atraso variável antes de
// cada mensagem — nada instantâneo, nada em rajada. Permissão
// urgente fura a fila (depois da atual) e demora menos, mas nunca
// é instantânea. Desligar nos Ajustes volta ao envio direto.
const sendQueue = []
let sendQueueRunning = false
let lastSentAt = 0
const sleep = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.() })

async function sendNow(jid, text) {
  if (!transport) return
  try {
    const id = await transport.sendText(jid, text)
    if (id) { sentIds.add(id); if (sentIds.size > 200) sentIds.delete(sentIds.values().next().value) }
  } catch (err) {
    console.error('[whatsapp] enviar falhou:', err?.message)
  }
}

async function runSendQueue() {
  if (sendQueueRunning) return
  sendQueueRunning = true
  try {
    while (sendQueue.length) {
      const item = sendQueue.shift()
      const pacing = pacingConfig()
      if (pacing.enabled && transport) {
        const gap = humanGapMs({ mode: pacing.mode }) - (Date.now() - lastSentAt)
        if (lastSentAt && gap > 0) await sleep(gap)
        await transport.sendPresence?.(item.jid, 'composing')
        await sleep(humanDelayMs({ textLength: item.text.length, kind: item.kind, mode: pacing.mode }))
      }
      await sendNow(item.jid, item.text)
      lastSentAt = Date.now()
      await transport?.sendPresence?.(item.jid, 'paused')
      item.resolve()
    }
  } finally {
    sendQueueRunning = false
  }
}

function send(jid, text, { kind = 'resposta' } = {}) {
  return new Promise((resolve) => {
    const item = { jid, text: String(text), kind, resolve }
    if (kind === 'permissao') sendQueue.unshift(item)
    else sendQueue.push(item)
    runSendQueue().catch(() => resolve())
  })
}

/** "Digitando…" enquanto a Boby pensa (resposta já nasce humana). */
function typingWhile(jid) {
  if (!pacingConfig().enabled || !transport) return () => {}
  transport.sendPresence?.(jid, 'composing')
  const timer = setInterval(() => transport?.sendPresence?.(jid, 'composing'), 8000)
  timer.unref?.()
  return () => clearInterval(timer)
}

/** Reação ocasional na mensagem recebida, com cooldown por número. */
async function maybeReact(msg) {
  if (!pacingConfig().enabled || !transport || !msg.id || msg.fromMe) return
  if (Date.now() - (lastReactionAt.get(msg.jid) ?? 0) < 5 * 60000) return
  const emoji = maybeReaction({})
  if (!emoji) return
  lastReactionAt.set(msg.jid, Date.now())
  await sleep(900 + Math.random() * 1600)
  await transport.react?.(msg.jid, msg.id, emoji, false)
}

async function verifyProof(proof, image) {
  if (proof.tipo === 'codigo') return checkPairCode(proof.valor) ? { ok: true, como: 'código de pareamento' } : { ok: false }
  if (proof.tipo === 'pin') {
    try { verifyPin(proof.valor); return { ok: true, como: 'PIN' } } catch { return { ok: false } }
  }
  if (proof.tipo === 'rosto' && image) {
    const r = await recognizeFace(image).catch(() => ({ ok: false }))
    return r.ok ? { ok: true, como: `rosto de ${r.name}` } : { ok: false }
  }
  return { ok: false }
}

async function handleUnauthorized(msg) {
  const method = normalizeAuthMethod(getSetting(SETTINGS.method))
  const pending = pendingProofs.get(msg.jid)
  if (isPing(msg.text) || !pending) {
    pendingProofs.set(msg.jid, { attempts: 0, until: Date.now() + 10 * 60000 })
    await send(msg.jid, proofInstructions(method, { hasPin: hasPin(), hasFace: listPeople().length > 0 }), { kind: 'prova' })
    return
  }
  if (Date.now() > pending.until) { pendingProofs.delete(msg.jid); return handleUnauthorized(msg) }
  const proof = classifyProof({ text: msg.text, hasImage: Boolean(msg.image) }, method)
  if (proof.tipo === 'nenhuma') {
    await send(msg.jid, proofInstructions(method, { hasPin: hasPin(), hasFace: listPeople().length > 0 }), { kind: 'prova' })
    return
  }
  pending.attempts += 1
  if (pending.attempts > 5) {
    pendingProofs.delete(msg.jid)
    await send(msg.jid, 'Muitas tentativas. Espera um pouco e manda "ping" de novo.')
    return
  }
  const result = await verifyProof(proof, msg.image)
  if (!result.ok) {
    await send(msg.jid, 'Não bateu. Tenta de novo ou pede pro dono conferir a configuração nos Ajustes.')
    return
  }
  pendingProofs.delete(msg.jid)
  authorize(msg.jid, msg.pushName)
  await send(msg.jid, `Autorizado (${result.como})! Sou a Boby. Pergunta do servidor, pede pra iniciar/parar, ou manda "projetos" pra ver onde estou falando.`)
}

async function handlePermissionReply(msg) {
  const pending = pendingPermissions.get(msg.jid)
  if (!pending) return false
  const reply = parsePermissionReply({ text: msg.text, hasImage: Boolean(msg.image) })
  if (!reply.decisao) {
    await send(msg.jid, 'Tem um pedido de permissão esperando: responde *sim* (com PIN se pedido) ou *não*.')
    return true
  }
  if (reply.decisao === 'nao') {
    clearTimeout(pending.timer)
    pendingPermissions.delete(msg.jid)
    resolveConfirm(pending.requestId, false)
    await send(msg.jid, 'Beleza, negado. Não executei nada.', { kind: 'permissao' })
    return true
  }
  if (pending.card.senha) {
    const method = normalizeAuthMethod(getSetting(SETTINGS.method))
    let ok = false
    if (reply.decisao === 'rosto' && msg.image && (method === 'rosto' || method === 'pin-ou-rosto')) {
      ok = (await verifyProof({ tipo: 'rosto' }, msg.image)).ok
    } else if (reply.pin && (method === 'pin' || method === 'pin-ou-rosto' || method === 'codigo')) {
      // PIN conferido pelo próprio cartão do app (hash + trava).
      const r = resolveConfirm(pending.requestId, true, reply.pin)
      if (r.ok) {
        clearTimeout(pending.timer)
        pendingPermissions.delete(msg.jid)
        await send(msg.jid, `Permitido, executando…${maybeEmojiSuffix({})}`, { kind: 'permissao' })
      } else {
        await send(msg.jid, `${r.erro} Responde de novo: *sim* + PIN, ou *não*.`)
      }
      return true
    }
    if (!ok) {
      await send(msg.jid, 'Não consegui confirmar quem é você. Tenta de novo ou responde *não*.')
      return true
    }
    clearTimeout(pending.timer)
    pendingPermissions.delete(msg.jid)
    resolveConfirmVerified(pending.requestId, true)
    await send(msg.jid, `Permitido, executando…${maybeEmojiSuffix({})}`, { kind: 'permissao' })
    return true
  }
  clearTimeout(pending.timer)
  pendingPermissions.delete(msg.jid)
  resolveConfirm(pending.requestId, true)
  await send(msg.jid, `Permitido, executando…${maybeEmojiSuffix({})}`, { kind: 'permissao' })
  return true
}

async function handleOfficialCommand(msg, senderDigits) {
  const pending = pendingOfficial.get(msg.jid)
  if (pending && Date.now() <= pending.until) {
    const reply = parsePermissionReply({ text: msg.text })
    if (reply.decisao === 'nao') {
      pendingOfficial.delete(msg.jid)
      await send(msg.jid, 'Beleza, não mexi em nada.')
      return true
    }
    if (reply.decisao === 'sim') {
      pendingOfficial.delete(msg.jid)
      if (pending.tipo === 'remover') {
        clearOfficialNumber()
        await send(msg.jid, `Pronto${maybeEmojiSuffix({})} Número oficial removido: volto a aceitar qualquer número que mandar "ping" e provar quem é.`)
      } else if (pending.tipo === 'revogar') {
        const target = listAuthorized().find((p) => p.numero.replace(/\D/g, '') === pending.numero)
        if (target) revokeAuthorized(target.jid)
        if (getOfficialNumber() === pending.numero) clearOfficialNumber()
        await send(msg.jid, `Pronto${maybeEmojiSuffix({})} +${pending.numero} removido: não conversa nem autoriza mais por aqui.`)
      } else {
        setOfficialNumber(pending.numero)
        await send(msg.jid, `Pronto${maybeEmojiSuffix({})} +${pending.numero} é o número oficial único. Só ele conversa e autoriza por aqui — qualquer outro é recusado, mesmo acertando PIN, rosto ou código. Pra desfazer: Ajustes > WhatsApp no app, ou manda "remover número oficial" daqui.`)
      }
      return true
    }
  }
  const command = msg.text ? parseOfficialNumberCommand(msg.text) : null
  if (!command) return false
  if (command.tipo === 'listar') {
    const official = getOfficialNumber()
    const list = listAuthorized()
    const lines = list.length
      ? list.map((p) => `• ${p.name ? `${p.name} ` : ''}${p.numero}${official && p.numero.replace(/\D/g, '') === official ? ' — oficial único' : ''}`).join('\n')
      : 'Nenhum número autorizado ainda.'
    await send(msg.jid, `Números autorizados:\n${lines}\nPra remover: "remover número +55…". Pra trocar o oficial: "número oficial é +55…".`)
    return true
  }
  if (command.tipo === 'revogar') {
    pendingOfficial.set(msg.jid, { tipo: 'revogar', numero: command.numero, until: Date.now() + 120000 })
    await send(msg.jid, `Remover o número +${command.numero}? Ele para de conversar e autorizar por aqui na hora${getOfficialNumber() === command.numero ? ' (é o oficial único: a trava também sai)' : ''}. Responde *sim* pra confirmar ou *não*.`, { kind: 'permissao' })
    return true
  }
  if (command.tipo === 'remover') {
    if (!getOfficialNumber()) { await send(msg.jid, 'Não tem número oficial definido: já aceito qualquer número com prova.'); return true }
    pendingOfficial.set(msg.jid, { tipo: 'remover', until: Date.now() + 120000 })
    await send(msg.jid, 'Remover o número oficial único? Volto a aceitar qualquer número que mandar "ping" e provar quem é (PIN/rosto/código). Responde *sim* pra confirmar ou *não*.', { kind: 'permissao' })
    return true
  }
  const numero = command.numero ?? senderDigits
  if (!numero) {
    await send(msg.jid, 'Não consegui identificar teu número aqui. Manda assim: "considere apenas esse número permitido: +55 11 99999-9999".')
    return true
  }
  pendingOfficial.set(msg.jid, { tipo: 'definir', numero, until: Date.now() + 120000 })
  await send(msg.jid, `Travar o WhatsApp no número oficial único +${numero}? Só ele conversa e autoriza por aqui — qualquer outro número é recusado, mesmo acertando PIN, rosto ou código. Dá pra desfazer nos Ajustes > WhatsApp do app. Responde *sim* pra confirmar ou *não*.`, { kind: 'permissao' })
  return true
}

async function handleMessage(msg) {
  // Mensagem que a própria Boby mandou não vira conversa (loop).
  if (msg.id && sentIds.has(msg.id)) return
  const isOwnerSelfChat = msg.fromMe && ownJid && msg.jid.split(':')[0] === ownJid.split(':')[0]
  if (msg.fromMe && !isOwnerSelfChat) return
  if (!msg.text && !msg.image) return

  // Número oficial único: outro número nem chega na prova —
  // acertar PIN/rosto/código não salva. Recusa espaçada, sem rajada.
  const official = getOfficialNumber()
  const senderDigits = isOwnerSelfChat ? numberFromJid(ownJid) : numberFromJid(msg.jid)
  if (official && senderDigits !== official) {
    if (Date.now() - (lastRefusalAt.get(msg.jid) ?? 0) > 10 * 60000) {
      lastRefusalAt.set(msg.jid, Date.now())
      await send(msg.jid, 'Oi! Este Home Lab só aceita o número oficial do dono por aqui, então não consigo conversar com este número.', { kind: 'prova' })
    }
    return
  }

  const authorized = isOwnerSelfChat || getAuthorized(msg.jid)
  if (!authorized) return handleUnauthorized(msg)
  if (await handlePermissionReply(msg)) return
  if (!msg.text) return
  if (await handleOfficialCommand(msg, senderDigits)) return
  maybeReact(msg).catch(() => {})

  const projects = listProjects()
  if (!projects.length) { await send(msg.jid, 'Nenhum projeto no Home Lab ainda.'); return }
  const row = getAuthorized(msg.jid)
  let project = projects.find((p) => p.id === row?.project_id) ?? projects[0]

  const command = parseProjectCommand(msg.text)
  if (command?.tipo === 'listar') {
    await send(msg.jid, `Projetos:\n${projects.map((p) => `• ${p.name}${p.id === project.id ? ' (atual)' : ''}`).join('\n')}\nManda "usar <nome>" pra trocar.`)
    return
  }
  if (command?.tipo === 'usar') {
    const found = matchProject(projects, command.nome)
    if (!found) { await send(msg.jid, `Não achei projeto "${command.nome}". Manda "projetos".`); return }
    project = found
    if (row) getDb().prepare('UPDATE whatsapp_authorized SET project_id = ? WHERE jid = ?').run(project.id, msg.jid)
    await send(msg.jid, `Agora estou falando do projeto ${project.name}.`)
    return
  }

  if (busyJids.has(msg.jid)) { await send(msg.jid, 'Um minuto, ainda estou respondendo a anterior…'); return }
  busyJids.add(msg.jid)
  try {
    const emit = (event) => {
      if (event.type === 'confirm') {
        // A tool pediu permissão: o cartão vai pelo zap, mesmo portão.
        const method = normalizeAuthMethod(getSetting(SETTINGS.method))
        const card = { comando: event.comando, titulo: event.titulo, pasta: event.pasta, origem: event.origem, diff: event.diff, senha: event.senha }
        const timer = setTimeout(() => pendingPermissions.delete(msg.jid), 120000)
        timer.unref?.()
        pendingPermissions.set(msg.jid, { requestId: event.requestId, card, timer })
        send(msg.jid, formatPermissionCard(card, method, { hasPin: hasPin(), hasFace: listPeople().length > 0 }), { kind: 'permissao' })
      }
    }
    const stopTyping = typingWhile(msg.jid)
    try {
      const { text } = await sendMessage(project.id, msg.text, emit)
      if (text) await send(msg.jid, text)
    } finally {
      stopTyping()
    }
  } catch (err) {
    await send(msg.jid, `Não consegui responder agora: ${err.message}`)
  } finally {
    busyJids.delete(msg.jid)
  }
}

// Avisos do modo autônomo também pelo zap (só autorizados).
let autonomousWired = false
function wireAutonomous() {
  if (autonomousWired) return
  autonomousWired = true
  onAutonomousMessage((projectId, text) => {
    if (!transport || status !== 'conectado') return
    const project = listProjects().find((p) => p.id === projectId)
    const official = getOfficialNumber()
    for (const row of listAuthorized()) {
      if (official && !isOfficialSender(row.jid, official)) continue
      send(row.jid, `⚠ Boby (${project?.name ?? 'projeto'}): ${text}`, { kind: 'aviso' })
    }
  })
}

/** Ao abrir o app: religa só se o usuário conectou e não pausou. */
export function restoreWhatsapp() {
  wireAutonomous()
  if (getSetting(SETTINGS.method) === 'codigo') ensurePairCode()
  if (getSetting(SETTINGS.enabled) !== '1') return
  if (getSetting(SETTINGS.paused) === '1') { setStatus('pausado'); return }
  if (economyConfig().enabled) {
    // Economia ligada: primeira janela curta pra ver mensagem nova.
    connect({ fromEconomy: true }).catch(() => {})
    return
  }
  connect().catch(() => {})
}

export async function stopWhatsapp() {
  clearEconomyTimers()
  if (reconnectTimer) clearTimeout(reconnectTimer)
  transport?.close()
  transport = null
}
