// Internet nativa (túnel) — lógica pura, sem Electron/banco.
//
// Desenho fechado com o Caio: o usuário só interage com o Home Lab;
// o Home Lab usa o cm-tunnel por dentro, via API programática, e só
// informa a PORTA onde o servidor está rodando. Nada das opções do
// CLI do cm-tunnel entra aqui (sem publicar pasta, sem handler de
// API, sem dashboard): quem serve é o projeto, o túnel só expõe.

import fs from 'node:fs'
import path from 'node:path'

export const INTERNET_MODES = Object.freeze(['quick', 'domain'])

/** Porta válida de servidor local (1–65535, inteiro). */
export function validPort(value) {
  const n = Number(value)
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null
}

/**
 * Domínio próprio digitado pela pessoa: aceita com ou sem https://,
 * devolve só o hostname em minúsculas, ou null se não parece domínio.
 */
export function normalizeDomain(input) {
  let text = String(input ?? '').trim().toLowerCase()
  if (!text) return null
  text = text.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '')
  if (text.length > 253 || text.includes('..')) return null
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(text)) return null
  return text
}

function portFromUrl(url) {
  try {
    const parsed = new URL(String(url))
    if (parsed.port) return validPort(parsed.port)
    return parsed.protocol === 'https:' ? 443 : 80
  } catch {
    return null
  }
}

/**
 * Portas candidatas do servidor, na ordem de confiança: porta manual
 * guardada, porta do projeto, health_url do comando, env PORT do
 * comando, --port/-p nos argumentos, e por último o que o servidor
 * anunciou na saída (localhost:3000, listening on port 3000…).
 * Quem chama confere cada candidata de verdade (conexão local)
 * antes de entregar pro túnel — candidata não é certeza.
 */
export function portCandidates({ manualPort, projectPort, healthUrl, env, args, outputLines } = {}) {
  const out = []
  const push = (value) => {
    const port = validPort(value)
    if (port && !out.includes(port)) out.push(port)
  }
  push(manualPort)
  push(projectPort)
  if (healthUrl) push(portFromUrl(healthUrl))
  if (env && typeof env === 'object') push(env.PORT)
  const argv = Array.isArray(args) ? args.map(String) : []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const inline = arg.match(/^--port=(\d{1,5})$/) || arg.match(/^-p(\d{1,5})$/)
    if (inline) push(inline[1])
    else if ((arg === '--port' || arg === '-p') && argv[i + 1]) push(argv[i + 1])
  }
  const lines = Array.isArray(outputLines) ? outputLines.slice(-80) : []
  // Da linha mais nova pra mais antiga: o anúncio vale é o último.
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = String(lines[i]?.line ?? lines[i] ?? '')
    const match =
      line.match(/(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})\b/i) ||
      line.match(/(?:listening|rodando|ouvindo|servidor|server)[^\d]{0,30}(?:porta|port)?\s*[:=]?\s*(\d{2,5})\b/i)
    if (match) push(match[1])
  }
  return out
}

/**
 * Portas em escuta de um grupo de processos, a partir do /proc
 * (Linux): inodes de socket dos fds dos pids do grupo cruzados com
 * /proc/net/tcp{,6} em estado LISTEN (0A). Funções puras de parse
 * pra testar sem /proc de verdade.
 */
export function parseProcNetTcp(text) {
  const listening = new Map() // inode -> porta
  for (const line of String(text ?? '').split('\n').slice(1)) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 10) continue
    const local = parts[1]
    const state = parts[3]
    const inode = parts[9]
    if (state !== '0A' || !local?.includes(':')) continue
    const port = parseInt(local.split(':').pop(), 16)
    if (validPort(port) && inode) listening.set(inode, port)
  }
  return listening
}

export function socketInodesFromFdLinks(links) {
  const inodes = []
  for (const link of links || []) {
    const match = String(link).match(/^socket:\[(\d+)\]$/)
    if (match) inodes.push(match[1])
  }
  return inodes
}

/** pgrp é o 5º campo do /proc/<pid>/stat depois do comm entre parênteses. */
export function pgrpFromStat(statText) {
  const text = String(statText ?? '')
  const close = text.lastIndexOf(')')
  if (close < 0) return null
  const fields = text.slice(close + 2).trim().split(/\s+/)
  // fields: state, ppid, pgrp, …
  const pgrp = Number(fields[2])
  return Number.isInteger(pgrp) && pgrp > 0 ? pgrp : null
}

const OWN_TUNNEL_SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.cache', 'vendor', 'release'])
const OWN_TUNNEL_CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'])
const OWN_TUNNEL_MAX_FILES = 300
const OWN_TUNNEL_MAX_BYTES = 262144

/**
 * A aplicação já vem com túnel próprio? Sinais, do mais forte pro
 * mais fraco: arquivo .cm-tunnel.json na raiz, código importando
 * 'cm-tunnel', dependência cm-tunnel no package.json. Varredura
 * limitada (sem node_modules, arquivos pequenos) — é aviso pra não
 * duplicar, não auditoria.
 * @returns {{ hasOwnTunnel: boolean, reason: string|null }}
 */
export function detectOwnTunnel(rootDir) {
  if (!rootDir) return { hasOwnTunnel: false, reason: null }
  try {
    if (fs.existsSync(path.join(rootDir, '.cm-tunnel.json'))) {
      return { hasOwnTunnel: true, reason: 'tem um arquivo .cm-tunnel.json na pasta do projeto' }
    }
  } catch { /* pasta ilegível: sem sinal */ }

  let packageHasDep = false
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
    packageHasDep = Boolean(pkg?.dependencies?.['cm-tunnel'] || pkg?.devDependencies?.['cm-tunnel'])
  } catch { /* sem package.json legível */ }

  let scanned = 0
  const stack = [{ dir: rootDir, depth: 0 }]
  while (stack.length && scanned < OWN_TUNNEL_MAX_FILES) {
    const { dir, depth } = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (scanned >= OWN_TUNNEL_MAX_FILES) break
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 4 && !OWN_TUNNEL_SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
          stack.push({ dir: full, depth: depth + 1 })
        }
      } else if (entry.isFile() && OWN_TUNNEL_CODE_EXT.has(path.extname(entry.name).toLowerCase())) {
        scanned++
        try {
          const stat = fs.statSync(full)
          if (stat.size > OWN_TUNNEL_MAX_BYTES) continue
          const content = fs.readFileSync(full, 'utf8')
          if (/from\s+['"]cm-tunnel['"]|require\(\s*['"]cm-tunnel['"]\s*\)|import\(\s*['"]cm-tunnel['"]\s*\)/.test(content)) {
            return {
              hasOwnTunnel: true,
              reason: `o código (${path.relative(rootDir, full)}) já sobe o próprio túnel`
            }
          }
        } catch { /* ilegível: segue */ }
      }
    }
  }
  if (packageHasDep) {
    return { hasOwnTunnel: true, reason: 'o projeto traz o cm-tunnel nas dependências dele' }
  }
  return { hasOwnTunnel: false, reason: null }
}

/**
 * Erro do motor (cm-tunnel/cloudflared) traduzido pra frase simples
 * pro card. O detalhe técnico fica só no log do main — e token
 * nunca atravessa pra tela: qualquer coisa parecida com segredo é
 * cortada da mensagem antes de qualquer uso.
 */
export function friendlyTunnelError(err) {
  const raw = String(err?.message ?? err ?? '')
  if (/cloudflared/i.test(raw) && /(ENOENT|não encontrado|not found|Falha ao executar)/i.test(raw)) {
    return 'Falta um programa nesta máquina pra colocar no ar (cloudflared). Instala ele e clica em Tentar de novo.'
  }
  if (/token/i.test(raw) && /(inválid|invalid|expir|unauthorized|401|403|autentica)/i.test(raw)) {
    return 'O token do domínio foi recusado. Confere o token em “Usar meu domínio” e tenta de novo.'
  }
  if (/(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|network|rede|internet)/i.test(raw)) {
    return 'Não consegui colocar no ar — confere se a máquina está com internet e clica em Tentar de novo.'
  }
  if (/porta/i.test(raw)) {
    return 'Não achei a porta do servidor. Confere se ele está no ar e clica em Tentar de novo.'
  }
  return 'Não consegui colocar no ar agora. Clica em Tentar de novo; se continuar, veja os logs do servidor.'
}

/** Frase de estado do card, sem jargão. */
export function internetPhrase(state) {
  if (!state) return 'Só nesta máquina'
  if (state.hasOwnTunnel && !state.enabled && !state.ignoreOwnTunnel) {
    return 'Esta aplicação já vem com túnel próprio'
  }
  if (!state.enabled) return 'Só nesta máquina'
  switch (state.status) {
    case 'online': return 'No ar na internet'
    case 'starting': return 'Colocando no ar…'
    case 'waiting-server': return 'Ligado — esperando o servidor subir'
    case 'waiting-port': return 'Ligado — procurando a porta do servidor'
    case 'error': return 'Não consegui colocar no ar'
    default: return 'Ligado'
  }
}

/** Backoff de religar o túnel quando ele cai sozinho. */
export const TUNNEL_RETRY_DELAYS_MS = Object.freeze([5000, 15000, 45000])
