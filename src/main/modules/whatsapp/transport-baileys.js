// Adaptador Baileys — ÚNICO arquivo que conhece a biblioteca.
// Interface própria do Home Lab:
//   connect({ sessionDir, onQr, onOpen, onClose, onMessage })
//     -> { sendText(jid, text), close(), logout(), ownJid() }
// Mensagem entregue já normalizada: { id, jid, fromMe, text,
//   image: Buffer|null, pushName }.
//
// Por que isolado: o Baileys atualiza toda hora (protocolo do
// WhatsApp muda). A versão é FIXADA no package.json e só sobe
// quando quebra ou por segurança — ninguém é obrigado a atualizar
// a cada release. Se um dia trocar de biblioteca, troca-se este
// arquivo; serviço, prova, permissão e UI não mudam.
//
// Preguiçoso de verdade: import dinâmico só ao conectar. Desligado
// ou pausado pelo usuário = Baileys fora da RAM (close() derruba o
// socket; a sessão continua salva em disco pra religar sem QR).
// Falha aqui nunca derruba o Home Lab nem os servidores: tudo é
// capturado e vira estado "erro" no serviço.

let baileysPromise = null
function loadBaileys() {
  if (!baileysPromise) baileysPromise = import('@whiskeysockets/baileys')
  return baileysPromise
}

function extractText(message) {
  if (!message) return ''
  return message.conversation
    || message.extendedTextMessage?.text
    || message.imageMessage?.caption
    || ''
}

export async function connectBaileys({ sessionDir, onQr, onOpen, onClose, onMessage }) {
  const baileys = await loadBaileys()
  const { state, saveCreds } = await baileys.useMultiFileAuthState(sessionDir)
  const sock = baileys.makeWASocket({
    auth: state,
    // Não marca o dono como "online" no celular à toa.
    markOnlineOnConnect: false,
    syncFullHistory: false,
    // Log do motor fora da tela do usuário; erro vira estado.
    logger: { level: 'silent', child: () => ({ level: 'silent', trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} }), trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} }
  })

  let closed = false
  sock.ev.on('creds.update', () => { saveCreds().catch(() => {}) })
  sock.ev.on('connection.update', (update) => {
    if (closed) return
    if (update.qr) onQr?.(update.qr)
    if (update.connection === 'open') onOpen?.(sock.user?.id ?? null)
    if (update.connection === 'close') {
      const statusCode = update.lastDisconnect?.error?.output?.statusCode
      const loggedOut = statusCode === baileys.DisconnectReason?.loggedOut
      onClose?.({ loggedOut, statusCode: statusCode ?? null })
    }
  })
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (closed || type !== 'notify') return
    for (const msg of messages ?? []) {
      try {
        const jid = msg.key?.remoteJid
        if (!jid || jid.endsWith('@g.us') || jid === 'status@broadcast') continue // só conversa individual
        let image = null
        if (msg.message?.imageMessage) {
          image = await baileys.downloadMediaMessage(msg, 'buffer', {}).catch(() => null)
        }
        await onMessage?.({
          id: msg.key.id,
          jid,
          fromMe: Boolean(msg.key.fromMe),
          text: extractText(msg.message),
          image: image && image.length <= 8 * 1024 * 1024 ? image : null,
          pushName: msg.pushName ?? null
        })
      } catch (err) {
        console.error('[whatsapp] mensagem ignorada por erro:', err?.message)
      }
    }
  })

  return {
    ownJid: () => sock.user?.id ?? null,
    async sendText(jid, text) {
      const sent = await sock.sendMessage(jid, { text: String(text).slice(0, 4000) })
      return sent?.key?.id ?? null
    },
    // Ritmo humano: "digitando…" antes de responder e reação
    // ocasional na mensagem — responder instantâneo em rajada
    // tem cara de robô e o WhatsApp bane.
    async sendPresence(jid, presence) {
      try { await sock.sendPresenceUpdate(presence, jid) } catch { /* presença é enfeite */ }
    },
    async react(jid, messageId, emoji, fromMe = false) {
      try {
        await sock.sendMessage(jid, { react: { text: emoji, key: { remoteJid: jid, id: messageId, fromMe } } })
      } catch { /* reação é enfeite */ }
    },
    // Pausar/encerrar por ordem do usuário: derruba o socket e
    // libera o motor da RAM, MANTENDO as credenciais em disco —
    // religar reconecta sem QR novo. Nunca chamado sozinho.
    close() {
      closed = true
      try { sock.ev.removeAllListeners() } catch { /* já fechado */ }
      try { sock.end(undefined) } catch { /* já fechado */ }
      try { sock.ws?.close() } catch { /* já fechado */ }
    },
    async logout() {
      closed = true
      try { await sock.logout() } catch { /* sessão já inválida */ }
      try { sock.end(undefined) } catch { /* já fechado */ }
    }
  }
}
