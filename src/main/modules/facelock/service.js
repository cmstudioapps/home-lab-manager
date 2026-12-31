// Bloqueio facial do Home Lab: trava o app, destrava reconhecendo
// qualquer pessoa cadastrada (quantas quiser). Mesmo desenho da
// biometria do ClasseID: sensive18 local, template numérico
// criptografado (esquema da chave do Boby), foto analisada na hora
// e nunca salva, oval com posição/distância calibrados, limiar 0,65.
//
// Nunca trava o dono fora: PIN de reserva é obrigatório pra ativar
// e erro de câmera/modelo sempre cai pro PIN.

import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { app, safeStorage } from 'electron'
import { getDb } from '../../core/db.js'
import { decryptApiKey, encryptApiKey } from '../agent/key-storage.js'

const ENABLED_SETTING = 'facelock.enabled'
const IDLE_SETTING = 'facelock.idleMinutes'
const PIN_SETTING = 'facelock.pinHash'
const LIMIAR_SIMILARIDADE = 0.65
const MARGEM_MINIMA = 0.05
const IDLE_OPTIONS = [0, 1, 5, 10, 30]

let locked = null // null = ainda não decidido nesta sessão
let pinFailures = 0
let pinCooldownUntil = 0

function getSetting(key) {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key)
  return row ? row.value : null
}

function setSetting(key, value) {
  if (value === null) {
    getDb().prepare('DELETE FROM settings WHERE key = ?').run(key)
    return
  }
  getDb()
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value)
}

function keyStorageOptions() {
  return { safeStorage, userDataDir: app.getPath('userData') }
}

export function listPeople() {
  return getDb()
    .prepare('SELECT id, name, created_at FROM facelock_people ORDER BY name COLLATE NOCASE, id')
    .all()
    .map((row) => ({ id: row.id, name: row.name, createdAt: row.created_at }))
}

function isEnabled() {
  return getSetting(ENABLED_SETTING) === 'true'
}

export function hasPin() {
  return Boolean(getSetting(PIN_SETTING))
}

function idleMinutes() {
  const value = Number(getSetting(IDLE_SETTING))
  return IDLE_OPTIONS.includes(value) ? value : 5
}

/** Bloqueio só vale com tudo no lugar: ativado + PIN + alguém cadastrado. */
function lockArmed() {
  return isEnabled() && hasPin() && listPeople().length > 0
}

/**
 * Estado do bloqueio pro gate central do router IPC, chamado a cada
 * invoke: depois da primeira decisão é só leitura de variável, sem
 * tocar no banco (terminal escreve por tecla — não pode custar query).
 */
export function isLocked() {
  if (locked === null) locked = lockArmed()
  return locked
}

export function getStatus() {
  return {
    enabled: isEnabled(),
    armed: lockArmed(),
    locked: isLocked(),
    hasPin: hasPin(),
    idleMinutes: idleMinutes(),
    people: listPeople()
  }
}

export function lockNow() {
  if (!lockArmed()) throw new Error('Bloqueio facial não está ativo: cadastre uma pessoa, defina o PIN e ative nos Ajustes.')
  locked = true
  return getStatus()
}

// --- PIN de reserva -------------------------------------------------------

function hashPin(pin) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(pin, salt, 64)
  return `${salt.toString('base64url')}:${hash.toString('base64url')}`
}

export function setPin(pin) {
  const clean = String(pin ?? '').trim()
  if (!/^\d{4,8}$/.test(clean)) throw new Error('PIN precisa ter de 4 a 8 números.')
  setSetting(PIN_SETTING, hashPin(clean))
  pinFailures = 0
  pinCooldownUntil = 0
  return getStatus()
}

/**
 * Confere o PIN sem destravar nada — usado pelo cartão de
 * confirmação da Boby (ação sensível pede o PIN no card seguro).
 * Mesma proteção de tentativas do desbloqueio. O PIN digitado
 * nunca é salvo nem logado; só o hash guardado é comparado.
 */
export function verifyPin(pin) {
  if (Date.now() < pinCooldownUntil) {
    const seconds = Math.ceil((pinCooldownUntil - Date.now()) / 1000)
    throw new Error(`PIN errado várias vezes. Espera ${seconds}s e tenta de novo.`)
  }
  const stored = getSetting(PIN_SETTING)
  if (!stored) throw new Error('Nenhum PIN definido.')
  const [saltB64, hashB64] = stored.split(':')
  const expected = Buffer.from(hashB64 ?? '', 'base64url')
  const actual = crypto.scryptSync(String(pin ?? '').trim(), Buffer.from(saltB64 ?? '', 'base64url'), 64)
  const ok = expected.length === actual.length && crypto.timingSafeEqual(expected, actual)
  if (!ok) {
    pinFailures += 1
    if (pinFailures >= 5) {
      pinCooldownUntil = Date.now() + 30_000
      pinFailures = 0
    }
    throw new Error('PIN incorreto.')
  }
  pinFailures = 0
  return true
}

export function unlockWithPin(pin) {
  verifyPin(pin)
  locked = false
  return getStatus()
}

// --- Configuração ---------------------------------------------------------

export function setEnabled(enabled) {
  if (enabled) {
    if (!hasPin()) throw new Error('Defina um PIN de reserva antes de ativar — é ele que garante que você nunca fica travado fora.')
    if (listPeople().length === 0) throw new Error('Cadastre pelo menos uma pessoa antes de ativar o bloqueio facial.')
  }
  setSetting(ENABLED_SETTING, enabled ? 'true' : 'false')
  if (!enabled) locked = false
  return getStatus()
}

export function setIdleMinutes(minutes) {
  const value = Number(minutes)
  if (!IDLE_OPTIONS.includes(value)) throw new Error('Tempo de inatividade inválido.')
  setSetting(IDLE_SETTING, String(value))
  return getStatus()
}

export function removePerson(id) {
  getDb().prepare('DELETE FROM facelock_people WHERE id = ?').run(Number(id))
  return getStatus()
}

// --- Rosto (sensive18, lazy: quem nunca usa não paga o tfjs) -------------

let moderador = null
let liberarTimer = null
// RAM é prioridade: os modelos do tfjs são o maior bloco do app e
// não podem morar na memória por causa de um destrave de 2 segundos.
// Depois do último uso facial, libera; a próxima chamada recarrega
// (leva segundos, só no destrave/cadastro). Enquanto a tela está
// travada tentando reconhecer a cada 1,5s, cada uso adia a liberação
// — nada de recarregar modelo a cada tentativa.
const LIBERAR_MODELOS_MS = 30_000

function obterModerador() {
  if (!moderador) moderador = createRequire(import.meta.url)('sensive18')
  return moderador
}

// Conta usos em andamento: liberar nunca acontece no meio de uma
// inferência lenta — só 30s depois que o último uso terminou.
let usosFaciais = 0
async function usoFacial(fn) {
  usosFaciais += 1
  if (liberarTimer) { clearTimeout(liberarTimer); liberarTimer = null }
  try {
    return await fn(obterModerador())
  } finally {
    usosFaciais -= 1
    if (usosFaciais === 0) agendarLiberacaoModelos()
  }
}

function agendarLiberacaoModelos() {
  if (liberarTimer) clearTimeout(liberarTimer)
  liberarTimer = setTimeout(() => {
    liberarTimer = null
    const atual = moderador
    if (!atual?.liberarModelos) return
    atual.liberarModelos().catch(() => { /* liberar é best-effort; PIN segue valendo */ })
  }, LIBERAR_MODELOS_MS)
  liberarTimer.unref?.()
}

// Calibrado com prints reais do Caio no ClasseID (2026-12-29): rosto
// tem que encher o oval e o centro ficar perto do meio.
function avaliarPosicaoRosto(boxRaw) {
  if (!Array.isArray(boxRaw) || boxRaw.length < 4 || boxRaw.some((v) => !Number.isFinite(v))) return 'fora-do-oval'
  const [x, y, largura, altura] = boxRaw
  if (largura < 0.32 || altura < 0.55) return 'rosto-longe'
  const centroX = x + largura / 2
  const centroY = y + altura / 2
  const dentroDoOval = ((centroX - 0.5) / 0.14) ** 2 + ((centroY - 0.5) / 0.26) ** 2 <= 1
  return dentroDoOval ? null : 'fora-do-oval'
}

function mensagemFalha(motivo) {
  switch (motivo) {
    case 'no-face': return 'Não consegui ver um rosto. Aproxime mais e olhe pra câmera.'
    case 'multiple-faces': return 'Tem mais de uma pessoa na frente da câmera. Uma de cada vez.'
    case 'rosto-longe': return 'Rosto muito longe. Aproxime-se, dentro do oval.'
    case 'fora-do-oval': return 'Posicione o rosto dentro do oval.'
    case 'below-threshold': return 'Rosto alinhado, mas não reconhecido. Mais luz ou use o PIN.'
    case 'ambiguo': return 'Rosto parecido com mais de uma pessoa cadastrada. Aproxime mais ou use o PIN.'
    case 'invalid-image': return 'Não consegui ler a imagem da câmera. Tente de novo ou use o PIN.'
    case 'modelo-indisponivel': return 'O reconhecimento facial não carregou neste computador. Use o PIN e confira a instalação.'
    case 'ok': return 'Rosto no lugar certo. Pode capturar.'
    default: return 'Não consegui reconhecer agora. Tente de novo ou use o PIN.'
  }
}

/** Posição primeiro (estimarIdade): sucesso do buscarRosto não traz box. */
// Erro de motor (sensive18/tfjs/modelo não carregou) NÃO é imagem
// ilegível: esconder isso atrás de 'invalid-image' fez o cadastro
// parecer problema de posição quando o motor nem subiu (print do
// Caio, 2026-12-31: tfjs_binding.node ausente no pacote). O erro
// real vai pro log do main e a frase diz o que aconteceu.
function classificarErroFacial(err, contexto) {
  const detalhe = String(err?.message || err || 'erro desconhecido')
  console.error(`[facelock] ${contexto} falhou:`, err)
  const motor = /tfjs|tensorflow|human|modelo|model|binding|\.node|isNullOrUndefined|Cannot find module|ERR_DLOPEN/i.test(detalhe)
  return {
    ok: false,
    reason: motor ? 'modelo-indisponivel' : 'invalid-image',
    detalhe: detalhe.slice(0, 200)
  }
}

async function checarPosicao(frame) {
  let idade
  try {
    idade = await usoFacial((m) => m.estimarIdade(frame, { includeDescriptor: false }))
  } catch (err) {
    return classificarErroFacial(err, 'estimarIdade')
  }
  if (!idade.hasFaces) return { ok: false, reason: 'no-face' }
  if (idade.faceCount > 1) return { ok: false, reason: 'multiple-faces' }
  const boxRaw = idade.faces[0]?.boxRaw
  const posicao = avaliarPosicaoRosto(boxRaw)
  if (posicao) return { ok: false, reason: posicao, boxRaw }
  return { ok: true, reason: 'ok', boxRaw }
}

/**
 * Feedback ao vivo do cadastro (igual à página de scan do ClasseID:
 * checa posição sem clique, borda verde/âmbar/vermelha + frase).
 * Só posição — não cadastra, não reconhece, não salva nada.
 */
export async function checkFacePosition(frame) {
  if (!frame) return { ok: false, reason: 'no-face', msg: mensagemFalha('no-face') }
  const posicao = await checarPosicao(frame)
  return {
    ok: posicao.ok,
    reason: posicao.reason,
    msg: posicao.ok ? mensagemFalha('ok') : mensagemFalha(posicao.reason),
    detalhe: posicao.detalhe || null,
    boxRaw: posicao.boxRaw || null
  }
}

export async function enrollPerson(name, frames) {
  const cleanName = String(name ?? '').trim()
  if (!cleanName) throw new Error('Informe o nome da pessoa.')
  const lista = (Array.isArray(frames) ? frames : [frames]).filter(Boolean)
  if (!lista.length) throw new Error('Nenhuma foto da câmera recebida.')

  const posicao = await checarPosicao(lista[0])
  if (!posicao.ok) return { ok: false, reason: posicao.reason, msg: mensagemFalha(posicao.reason), detalhe: posicao.detalhe || null, ...getStatus() }

  let resultado
  try {
    resultado = await usoFacial((m) => m.cadastrarRosto(lista))
  } catch (err) {
    const falha = classificarErroFacial(err, 'cadastrarRosto')
    return { ok: false, reason: falha.reason, msg: mensagemFalha(falha.reason), detalhe: falha.detalhe, ...getStatus() }
  }
  if (!resultado.success) {
    return { ok: false, reason: resultado.reason, msg: mensagemFalha(resultado.reason), ...getStatus() }
  }

  // Só o template numérico, criptografado. A foto morre aqui.
  const encrypted = encryptApiKey(JSON.stringify(resultado.template), keyStorageOptions()).value
  getDb()
    .prepare('INSERT INTO facelock_people (name, template_enc) VALUES (?, ?)')
    .run(cleanName, encrypted)
  return { ok: true, msg: `${cleanName} cadastrado(a).`, ...getStatus() }
}

function loadTemplates() {
  const rows = getDb().prepare('SELECT id, name, template_enc FROM facelock_people').all()
  const templates = []
  for (const row of rows) {
    const decrypted = decryptApiKey(row.template_enc, keyStorageOptions())
    if (!decrypted?.apiKey) continue
    try {
      templates.push({ id: row.id, name: row.name, template: JSON.parse(decrypted.apiKey) })
    } catch { /* template ilegível é ignorado; PIN continua valendo */ }
  }
  return templates
}

export async function verifyFace(frame) {
  const templates = loadTemplates()
  if (!templates.length) return { ok: false, reason: 'nenhum-cadastrado', msg: 'Nenhum rosto cadastrado legível. Use o PIN.' }

  const posicao = await checarPosicao(frame)
  if (!posicao.ok) return { ok: false, reason: posicao.reason, msg: mensagemFalha(posicao.reason), detalhe: posicao.detalhe || null }

  // threshold 0: quem aplica o limiar é aqui, igual ao ClasseID.
  let resultado
  try {
    resultado = await usoFacial((m) => m.buscarRosto(frame, templates, { threshold: 0 }))
  } catch (err) {
    const falha = classificarErroFacial(err, 'buscarRosto')
    return { ok: false, reason: falha.reason, msg: mensagemFalha(falha.reason), detalhe: falha.detalhe }
  }
  const melhor = resultado.bestMatch
  if (!melhor || melhor.similarity < LIMIAR_SIMILARIDADE) {
    return { ok: false, reason: 'below-threshold', msg: mensagemFalha('below-threshold') }
  }
  if (resultado.marginToSecondBest !== null && resultado.marginToSecondBest < MARGEM_MINIMA) {
    return { ok: false, reason: 'ambiguo', msg: mensagemFalha('ambiguo') }
  }
  const pessoa = templates.find((t) => t.id === melhor.id)
  locked = false
  return { ok: true, name: pessoa?.name ?? '', ...getStatus() }
}

/**
 * Reconhece um rosto numa foto qualquer (ex.: foto mandada no
 * WhatsApp pra autorizar número/permissão, se o usuário escolheu
 * rosto nos Ajustes). Sem checagem de oval — foto de celular não
 * vem enquadrada — mas mesmo limiar 0,65 + margem. NÃO destrava
 * o app: autorizar no WhatsApp não abre a tela do Home Lab.
 * A foto é analisada na hora e nunca salva.
 */
export async function recognizeFace(frame) {
  const templates = loadTemplates()
  if (!templates.length) return { ok: false, reason: 'nenhum-cadastrado' }
  let resultado
  try {
    resultado = await usoFacial((m) => m.buscarRosto(frame, templates, { threshold: 0 }))
  } catch (err) {
    return classificarErroFacial(err, 'buscarRosto (whatsapp)')
  }
  const melhor = resultado.bestMatch
  if (!melhor || melhor.similarity < LIMIAR_SIMILARIDADE) return { ok: false, reason: 'below-threshold' }
  if (resultado.marginToSecondBest !== null && resultado.marginToSecondBest < MARGEM_MINIMA) return { ok: false, reason: 'ambiguo' }
  const pessoa = templates.find((t) => t.id === melhor.id)
  return { ok: true, name: pessoa?.name ?? '' }
}
