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
