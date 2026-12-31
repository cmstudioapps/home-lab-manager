// Núcleo puro do WhatsApp da Boby: regras de prova, permissão e
// textos, sem Baileys, sem Electron, sem banco — testável isolado.
// Quem fala com o WhatsApp de verdade é só o adaptador
// (transport-baileys.js), atrás da interface própria do serviço:
// se a biblioteca mudar/quebrar, troca-se o adaptador, não o resto.

/** Como o usuário escolheu autorizar (Ajustes). Ele decide. */
export const AUTH_METHODS = ['pin', 'rosto', 'pin-ou-rosto', 'codigo']

export function normalizeAuthMethod(value) {
  return AUTH_METHODS.includes(value) ? value : 'pin-ou-rosto'
}

export function isPing(text) {
  return /^\s*ping\s*$/i.test(String(text ?? ''))
}

/** Extrai o texto de uma mensagem (formato já normalizado pelo adaptador). */
export function proofInstructions(method, { hasPin = false, hasFace = false } = {}) {
  const opcoes = []
  if (method === 'codigo') opcoes.push('manda o código de pareamento que aparece em Ajustes > WhatsApp no Home Lab')
  if ((method === 'pin' || method === 'pin-ou-rosto') && hasPin) opcoes.push('manda o PIN do Home Lab')
  if ((method === 'rosto' || method === 'pin-ou-rosto') && hasFace) opcoes.push('manda uma foto do teu rosto (a mesma pessoa cadastrada no bloqueio facial)')
  if (!opcoes.length) {
    return 'Oi! Sou a Boby, do Home Lab. Este número ainda não está autorizado e o dono não configurou como autorizar (PIN ou rosto) nos Ajustes. Pede pra ele configurar e manda "ping" de novo.'
  }
  return `Oi! Sou a Boby, do Home Lab. Pra autorizar este número, ${opcoes.join(' ou ')}.`
}

/**
 * Classifica a resposta de prova de um número não autorizado.
 * Retorna { tipo: 'codigo'|'pin'|'rosto'|'nenhuma', valor }.
 */
export function classifyProof({ text = '', hasImage = false } = {}, method) {
  if (hasImage && (method === 'rosto' || method === 'pin-ou-rosto')) return { tipo: 'rosto', valor: null }
  const clean = String(text).trim()
  if (method === 'codigo' && /^\d{6}$/.test(clean)) return { tipo: 'codigo', valor: clean }
  if ((method === 'pin' || method === 'pin-ou-rosto') && /^\d{4,8}$/.test(clean)) return { tipo: 'pin', valor: clean }
  return { tipo: 'nenhuma', valor: null }
}

/** Cartão de permissão como texto de WhatsApp (mesmo portão do app). */
export function formatPermissionCard(card, method, { hasPin = false, hasFace = false } = {}) {
  const linhas = ['🔐 *Pedido de permissão da Boby*']
  if (card.titulo) linhas.push(card.titulo)
  if (card.comando) linhas.push(`\`${String(card.comando).slice(0, 500)}\``)
  if (card.diff) linhas.push(String(card.diff).slice(0, 1500))
  if (card.origem === 'producao') linhas.push('🔴 Produção (cópia isolada)' + (card.pasta ? ` — ${card.pasta}` : ''))
  else if (card.origem === 'desenvolvimento') linhas.push('🔵 Desenvolvimento (pasta original)' + (card.pasta ? ` — ${card.pasta}` : ''))
  if (card.senha) {
    const querPin = (method === 'pin' || method === 'pin-ou-rosto') && hasPin
    const querRosto = (method === 'rosto' || method === 'pin-ou-rosto') && hasFace
    if (querPin && querRosto) linhas.push('Pra permitir, responde *sim* + o PIN (ex.: "sim 1234") ou manda uma foto do teu rosto. Pra negar, responde *não*.')
    else if (querRosto) linhas.push('Pra permitir, manda uma foto do teu rosto. Pra negar, responde *não*.')
    else linhas.push('Pra permitir, responde *sim* + o PIN (ex.: "sim 1234"). Pra negar, responde *não*.')
  } else {
    linhas.push('Responde *sim* pra permitir ou *não* pra negar. Sem resposta em 2 minutos, não executo.')
  }
  return linhas.join('\n')
}

/**
 * Lê a resposta a um pedido de permissão.
 * { decisao: 'sim'|'nao'|'rosto'|null, pin: string|null }
 */
export function parsePermissionReply({ text = '', hasImage = false } = {}) {
  if (hasImage) return { decisao: 'rosto', pin: null }
  const clean = String(text).trim().toLowerCase()
  if (/^(n[aã]o|negar|nega|cancela|cancelar)\b/.test(clean)) return { decisao: 'nao', pin: null }
  const sim = clean.match(/^(sim|permitir|permito|pode|ok)\b\s*(\d{4,8})?\s*$/)
  if (sim) return { decisao: 'sim', pin: sim[2] ?? null }
  return { decisao: null, pin: null }
}

/** Comando de troca de projeto na conversa: "projetos" / "usar <nome>". */
export function parseProjectCommand(text) {
  const clean = String(text ?? '').trim()
  if (/^projetos$/i.test(clean)) return { tipo: 'listar' }
  const usar = clean.match(/^usar\s+(.+)$/i)
  if (usar) return { tipo: 'usar', nome: usar[1].trim() }
  return null
}

export function matchProject(projects, nome) {
  const alvo = String(nome).toLowerCase()
  return projects.find((p) => String(p.id) === alvo)
    || projects.find((p) => p.name.toLowerCase() === alvo)
    || projects.find((p) => p.name.toLowerCase().includes(alvo))
    || null
}

/** Número legível a partir do jid (quando é telefone, não LID). */
export function displayNumber(jid) {
  const user = String(jid ?? '').split('@')[0].split(':')[0]
  return /^\d+$/.test(user) && !String(jid).endsWith('@lid') ? `+${user}` : user
}

// --- Número oficial único -------------------------------------------------
// O dono pode mandar a Boby considerar APENAS um número permitido:
// ele vira o número oficial único e qualquer outro é recusado,
// mesmo acertando PIN, rosto ou código de pareamento. Sem número
// oficial, vale o modo aberto: qualquer número com prova.

/**
 * Normaliza um número digitado pra só dígitos com DDI.
 * Aceita "+55 (11) 99999-9999", "5511999999999", jid do WhatsApp.
 * Sem DDI (10–11 dígitos), assume Brasil (+55). Inválido → null.
 */
export function normalizePhoneNumber(input) {
  const raw = String(input ?? '').trim()
  if (!raw || raw.endsWith('@lid')) return null
  let digits = raw.split('@')[0].split(':')[0].replace(/\D/g, '')
  if (digits.startsWith('00')) digits = digits.slice(2)
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`
  return digits.length >= 12 && digits.length <= 15 ? digits : null
}

export function jidForNumber(digits) {
  return `${digits}@s.whatsapp.net`
}

/** Dígitos do telefone de um jid; LID não revela número → null. */
export function numberFromJid(jid) {
  const value = String(jid ?? '')
  if (value.endsWith('@lid')) return null
  const user = value.split('@')[0].split(':')[0]
  return /^\d{12,15}$/.test(user) ? user : null
}

/** Com número oficial definido, só ele passa — prova não salva outro. */
export function isOfficialSender(jid, officialDigits) {
  if (!officialDigits) return true
  return numberFromJid(jid) === officialDigits
}

/**
 * Comando do dono na conversa (painel ou zap autorizado):
 * "considere apenas esse número permitido: +55 11 99999-9999",
 * "considere apenas esse número permitido" (o do remetente),
 * "número oficial é +55…", "remover número oficial".
 * Retorna { tipo:'definir', numero: dígitos|null } |
 *         { tipo:'remover' } | null.
 */
export function parseOfficialNumberCommand(text) {
  const clean = String(text ?? '').trim()
  if (/^(remover|tirar|apagar|desativar)\s+(o\s+)?n[úu]mero oficial\b/i.test(clean)
    || /^voltar\s+(a|para)\s+qualquer n[úu]mero\b/i.test(clean)) {
    return { tipo: 'remover' }
  }
  if (/^(listar|lista|mostrar|ver)\s+(os\s+)?n[úu]meros( autorizados)?\b/i.test(clean)) {
    return { tipo: 'listar' }
  }
  const revokeMatch = clean.match(
    /^(?:remover|tirar|apagar|revogar)\s+(?:o\s+)?n[úu]mero\s*[:\-]?\s*([+\d][\d\s().-]*)/i
  )
  if (revokeMatch) {
    const numero = normalizePhoneNumber(revokeMatch[1])
    return numero ? { tipo: 'revogar', numero } : null
  }
  const match = clean.match(
    /(?:considere|considera|aceite|aceita|permita|permite)\s+(?:apenas|s[óo])\s+(?:esse|este|o)?\s*n[úu]mero(?:\s+permitido)?\s*[:\-]?\s*([+\d][\d\s().-]*)?/i
  ) || clean.match(/n[úu]mero oficial(?:\s+[úu]nico)?\s*(?:é|eh|=|:)\s*([+\d][\d\s().-]*)/i)
    || clean.match(/(?:trava|travar|tranca|trancar)\s+(?:o\s+whatsapp\s+)?(?:no|nesse|neste)\s+n[úu]mero\s*[:\-]?\s*([+\d][\d\s().-]*)?/i)
  if (!match) return null
  const numero = match[1] ? normalizePhoneNumber(match[1]) : null
  if (match[1] && !numero) return null
  return { tipo: 'definir', numero }
}

// --- Ritmo humano ---------------------------------------------------------
// WhatsApp bane número que responde rápido demais / em rajada,
// cara de robô. A Boby no zap responde como pessoa: lê, mostra
// "digitando…", demora um tempo variável proporcional ao texto,
// espaça mensagens e reage de vez em quando. Permissão urgente
// demora menos, mas nunca é instantânea. Configurável nos Ajustes
// (ligado por padrão); desligar é escolha do dono, com aviso.

export const PACING_MODES = ['leve', 'natural', 'calmo']
export function normalizePacingMode(value) {
  return PACING_MODES.includes(value) ? value : 'natural'
}

const PACING_SCALE = { leve: 0.55, natural: 1, calmo: 1.7 }

/**
 * Atraso antes de enviar, em ms. `random` injetável pra teste.
 * kind: 'permissao' (urgente, curto) | 'resposta' | 'aviso' | 'prova'
 */
export function humanDelayMs({ textLength = 0, kind = 'resposta', mode = 'natural', random = Math.random } = {}) {
  const scale = PACING_SCALE[normalizePacingMode(mode)]
  const jitter = 0.75 + random() * 0.7 // nunca o mesmo tempo duas vezes
  let base
  if (kind === 'permissao') base = 1200 + random() * 1400
  else if (kind === 'aviso') base = 1500 + random() * 2000
  else if (kind === 'prova') base = 1600 + random() * 2200
  else base = 1800 + Math.min(textLength, 600) * 9 + random() * 2200
  return Math.round(Math.min(base * scale * jitter, kind === 'permissao' ? 4500 : 12000))
}

/** Espaçamento mínimo entre duas mensagens enviadas (anti-rajada). */
export function humanGapMs({ mode = 'natural', random = Math.random } = {}) {
  const scale = PACING_SCALE[normalizePacingMode(mode)]
  return Math.round((1400 + random() * 2200) * scale)
}

const REACTION_EMOJIS = ['👌', '👍', '👀', '🙏']
/** Reação ocasional (não toda mensagem — pessoa não reage a tudo). */
export function maybeReaction({ random = Math.random, chance = 0.25 } = {}) {
  if (random() >= chance) return null
  return REACTION_EMOJIS[Math.floor(random() * REACTION_EMOJIS.length) % REACTION_EMOJIS.length]
}

/** Emoji ocasional no fim de confirmação curta, sem poluir. */
export function maybeEmojiSuffix({ random = Math.random, chance = 0.3 } = {}) {
  return random() < chance ? ' 👌' : ''
}
