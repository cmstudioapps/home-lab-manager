// Internet nativa (túnel) — serviço no main.
//
// O usuário só interage com o Home Lab. Por dentro, o Home Lab
// localiza a porta onde o servidor do projeto está rodando e
// entrega só essa porta pro cm-tunnel (API programática, import
// preguiçoso). Nenhuma opção do CLI do cm-tunnel entra aqui.
//
// Ciclo de vida: o desejo (ligado/desligado, modo, domínio) fica no
// banco; o estado vivo (URL, desde quando, erro) fica em memória e
// é reconciliado com o servidor a cada poucos segundos e a cada
// evento de processo — iniciar/parar/watchdog/automação refletem
// no túnel sem ninguém precisar lembrar dele. Fechar o app derruba
// tudo (stopAllInternet no before-quit).
//
// Token do domínio próprio: digitado uma vez na tela do Home Lab,
// guardado criptografado no mesmo esquema da chave do Boby
// (agent/key-storage.js), nunca devolvido ao renderer, nunca em
// log, nunca pro modelo da Boby.

import { app, safeStorage, shell } from 'electron'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { getDb } from '../../core/db.js'
import { getProject } from '../projects/service.js'
import { listCommands } from '../projects/commands-service.js'
import * as processManager from '../processes/manager.js'
import * as deploy from '../deploy/service.js'
import { decryptApiKey, encryptApiKey } from '../agent/key-storage.js'
import {
  TUNNEL_RETRY_DELAYS_MS, detectOwnTunnel, friendlyTunnelError, internetPhrase,
  normalizeDomain, parseProcNetTcp, pgrpFromStat, portCandidates,
  socketInodesFromFdLinks, validPort
} from './core.js'

const RECONCILE_MS = 2500
const PORT_PROBE_TIMEOUT_MS = 700

/** Estado vivo por projeto (nunca persistido). */
const runtime = new Map()
const listeners = []
let reconcileTimer = null
let unsubscribeProcesses = null
let quitting = false
// Injeção pra teste: quem carrega o motor. Em produção é o
// cm-tunnel de verdade, importado só na primeira vez que alguém
// liga a internet de algum projeto.
let tunnelLoader = () => import('cm-tunnel').then((m) => m.default)

export function _setTunnelLoaderForTest(loader) {
  tunnelLoader = loader
}

export function onEvent(fn) {
  listeners.push(fn)
  return () => {
    const idx = listeners.indexOf(fn)
    if (idx >= 0) listeners.splice(idx, 1)
  }
}

function emit(projectId) {
  const state = publicState(projectId)
  for (const fn of listeners) {
    try { fn({ projectId, state }) } catch (err) { console.error('internet: listener threw', err) }
  }
}

function row(projectId) {
  const found = getDb().prepare(
    `SELECT internet_enabled, internet_mode, internet_domain, internet_token_enc,
            internet_confirmed, internet_port, internet_ignore_own
     FROM projects WHERE id = ?`
  ).get(projectId)
  if (!found) throw new Error('Projeto não encontrado.')
  return found
}

function updateRow(projectId, fields) {
  const entries = Object.entries(fields)
  if (!entries.length) return
  const sql = `UPDATE projects SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`
  getDb().prepare(sql).run(...entries.map(([, v]) => v), projectId)
}

function rt(projectId) {
  if (!runtime.has(projectId)) {
    runtime.set(projectId, {
      status: 'off', url: null, port: null, since: null, error: null,
      tunnel: null, starting: null, attempts: 0, retryTimer: null,
      lastUrl: null, urlChanged: false, signature: null, ownCache: null
    })
  }
  return runtime.get(projectId)
}

function ownTunnelInfo(projectId, project) {
  const state = rt(projectId)
  const roots = [project.directory]
  if (deploy.hasDeployment(projectId)) roots.push(deploy.currentSnapshotDir(projectId))
  const cacheKey = roots.join('|')
  if (state.ownCache?.key === cacheKey && Date.now() - state.ownCache.at < 30000) {
    return state.ownCache.info
  }
  let info = { hasOwnTunnel: false, reason: null }
  for (const root of roots) {
    info = detectOwnTunnel(root)
    if (info.hasOwnTunnel) break
  }
  state.ownCache = { key: cacheKey, at: Date.now(), info }
  return info
}

function mainCommand(projectId) {
  const commands = listCommands(projectId)
  return commands.find((c) => c.enabled) || commands[0] || null
}

function serverStatus(projectId) {
  const cmd = mainCommand(projectId)
  if (!cmd) return { cmd: null, status: 'stopped', pid: null }
  const s = processManager.status(cmd.id)
  return { cmd, status: s.status, pid: s.pid }
}

/** Estado público: tudo que a tela/Boby podem saber. Sem token. */
export function publicState(projectId) {
  const project = getProject(projectId)
  const settings = row(projectId)
  const state = rt(projectId)
  const own = ownTunnelInfo(projectId, project)
  const server = serverStatus(projectId)
  const enabled = Boolean(settings.internet_enabled)
  const status = !enabled ? 'off' : state.status === 'off' ? 'waiting-server' : state.status
  const view = {
    projectId,
    enabled,
    mode: settings.internet_mode === 'domain' ? 'domain' : 'quick',
    domain: settings.internet_domain || null,
    hasToken: Boolean(settings.internet_token_enc),
    confirmed: Boolean(settings.internet_confirmed),
    manualPort: settings.internet_port || null,
    ignoreOwnTunnel: Boolean(settings.internet_ignore_own),
    hasOwnTunnel: own.hasOwnTunnel,
    ownTunnelReason: own.reason,
    serverRunning: server.status === 'running' || server.status === 'starting',
    status,
    url: enabled && status === 'online' ? state.url : null,
    port: enabled ? state.port : null,
    since: enabled && status === 'online' ? state.since : null,
    error: enabled && status === 'error' ? state.error : null,
    urlChanged: Boolean(state.urlChanged)
  }
  view.phrase = internetPhrase(view)
  return view
}

function probePort(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    const done = (ok) => { socket.destroy(); resolve(ok) }
    socket.setTimeout(PORT_PROBE_TIMEOUT_MS)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

/** Portas em escuta do grupo de processos do servidor (Linux /proc). */
function listeningPortsOfGroup(leaderPid) {
  try {
    const inodes = new Set()
    for (const name of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue
      let stat
      try { stat = fs.readFileSync(`/proc/${name}/stat`, 'utf8') } catch { continue }
      if (pgrpFromStat(stat) !== leaderPid) continue
      let links = []
      try {
        links = fs.readdirSync(`/proc/${name}/fd`).map((fd) => {
          try { return fs.readlinkSync(`/proc/${name}/fd/${fd}`) } catch { return '' }
        })
      } catch { /* processo de outro dono/sumiu */ }
      for (const inode of socketInodesFromFdLinks(links)) inodes.add(inode)
    }
    if (!inodes.size) return []
    const ports = []
    for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
      let text = ''
      try { text = fs.readFileSync(file, 'utf8') } catch { continue }
      for (const [inode, port] of parseProcNetTcp(text)) {
        if (inodes.has(inode) && !ports.includes(port)) ports.push(port)
      }
    }
    return ports
  } catch {
    return []
  }
}

/**
 * Localiza a porta do servidor rodando: primeiro o que o processo
 * realmente escuta (/proc), depois as candidatas conhecidas
 * conferidas com conexão local de verdade. Nunca entrega porta
 * chutada pro túnel.
 */
async function locatePort(projectId, project, cmd, pid) {
  const settings = row(projectId)
  const fromProc = pid ? listeningPortsOfGroup(pid) : []
  const candidates = portCandidates({
    manualPort: settings.internet_port,
    projectPort: project.port,
    healthUrl: cmd?.healthUrl,
    env: cmd?.env,
    args: cmd?.args,
    outputLines: cmd ? processManager.getOutputBuffer(cmd.id) : []
  })
  // Porta manual guardada manda (a pessoa disse qual é); depois a
  // escuta real do processo; depois as candidatas conferidas.
  const ordered = []
  const manual = validPort(settings.internet_port)
  if (manual) ordered.push(manual)
  for (const port of [...fromProc, ...candidates]) {
    if (!ordered.includes(port)) ordered.push(port)
  }
  for (const port of ordered) {
    if (await probePort(port)) return port
  }
  return null
}

function cloudflaredAvailable() {
  const dirs = [
    ...(process.env.PATH || '').split(path.delimiter),
    '/usr/local/bin', '/usr/bin', '/bin',
    path.join(process.env.HOME || '', '.local', 'bin')
  ]
  return dirs.some((dir) => {
    if (!dir) return false
    try {
      fs.accessSync(path.join(dir, 'cloudflared'), fs.constants.X_OK)
      return true
    } catch {
      return false
    }
  })
}

function readToken(settings) {
  if (!settings.internet_token_enc) return null
  const decrypted = decryptApiKey(settings.internet_token_enc, {
    safeStorage, userDataDir: app.getPath('userData')
  })
  return decrypted?.apiKey ?? null
}

function stopTunnel(projectId, { keepError = false } = {}) {
  const state = rt(projectId)
  if (state.retryTimer) { clearTimeout(state.retryTimer); state.retryTimer = null }
  if (state.tunnel) {
    try { state.tunnel.stop() } catch { /* já caiu */ }
    state.tunnel = null
  }
  state.signature = null
  state.url = null
  state.since = null
  if (!keepError) state.error = null
}

async function startTunnel(projectId, project, settings, port) {
  const state = rt(projectId)
  const mode = settings.internet_mode === 'domain' ? 'domain' : 'quick'
  const signature = `${mode}|${settings.internet_domain || ''}|${port}|${settings.internet_token_enc ? 'token' : 'sem-token'}`
  if (state.tunnel && state.signature === signature && state.status === 'online') return
  if (state.starting) return state.starting

  state.starting = (async () => {
    stopTunnel(projectId)
    state.status = 'starting'
    state.port = port
    emit(projectId)
    try {
      if (!cloudflaredAvailable()) {
        throw new Error('cloudflared ENOENT: não encontrado nesta máquina')
      }
      const tunnelFn = await tunnelLoader()
      const options = { provider: 'cloudflare', port }
      if (mode === 'domain') {
        const token = readToken(settings)
        if (!settings.internet_domain || !token) {
          throw new Error('domínio próprio sem domínio/token guardado')
        }
        options.cloudflare = { mode: 'named', domain: settings.internet_domain, token }
      } else {
        options.cloudflare = { mode: 'quick' }
      }
      const instance = await tunnelFn(options)
      // Desligaram (ou o servidor parou) enquanto subia: não deixa
      // túnel órfão expondo porta.
      const now = row(projectId)
      if (quitting || !now.internet_enabled || !serverStatus(projectId).pid) {
        try { instance.stop() } catch { /* ok */ }
        state.status = now.internet_enabled ? 'waiting-server' : 'off'
        emit(projectId)
        return
      }
      state.tunnel = instance
      state.signature = signature
      state.attempts = 0
      state.error = null
      state.urlChanged = Boolean(state.lastUrl && instance.url && state.lastUrl !== instance.url)
      state.url = instance.url || null
      state.lastUrl = state.url
      state.since = new Date().toISOString()
      state.status = 'online'
      instance.on?.('close', () => {
        if (state.tunnel !== instance) return
        state.tunnel = null
        state.signature = null
        state.url = null
        state.since = null
        if (!quitting && row(projectId).internet_enabled && serverStatus(projectId).pid) {
          scheduleRetry(projectId, new Error('o túnel fechou sozinho'))
        } else {
          state.status = row(projectId).internet_enabled ? 'waiting-server' : 'off'
          emit(projectId)
        }
      })
      instance.on?.('error', (err) => {
        if (state.tunnel !== instance) return
        console.error(`internet: túnel do projeto ${projectId} erro`, err?.message || err)
      })
      emit(projectId)
    } catch (err) {
      // Detalhe só no log do main; tela recebe frase simples.
      console.error(`internet: falha ao colocar projeto ${projectId} no ar`, err?.message || err)
      scheduleRetry(projectId, err)
    } finally {
      state.starting = null
    }
  })()
  return state.starting
}

function scheduleRetry(projectId, err) {
  const state = rt(projectId)
  stopTunnel(projectId, { keepError: true })
  state.error = friendlyTunnelError(err)
  const delay = TUNNEL_RETRY_DELAYS_MS[state.attempts]
  if (delay == null || quitting) {
    state.status = 'error'
    emit(projectId)
    return
  }
  state.attempts += 1
  state.status = 'error'
  emit(projectId)
  state.retryTimer = setTimeout(() => {
    state.retryTimer = null
    reconcileProject(projectId).catch((e) => console.error('internet: reconcile falhou', e))
  }, delay)
}

/** Um passo de reconciliação desejo × servidor × túnel. */
export async function reconcileProject(projectId) {
  if (quitting) return publicState(projectId)
  const project = getProject(projectId)
  const settings = row(projectId)
  const state = rt(projectId)
  if (!settings.internet_enabled) {
    if (state.tunnel || state.status !== 'off') {
      stopTunnel(projectId)
      state.status = 'off'
      state.attempts = 0
      emit(projectId)
    }
    return publicState(projectId)
  }
  const server = serverStatus(projectId)
  if (!server.cmd || (server.status !== 'running' && server.status !== 'starting')) {
    if (state.tunnel) stopTunnel(projectId)
    if (state.status !== 'waiting-server') {
      state.status = 'waiting-server'
      state.error = null
      emit(projectId)
    }
    return publicState(projectId)
  }
  if (state.retryTimer) return publicState(projectId) // backoff em curso
  const port = await locatePort(projectId, project, server.cmd, server.pid)
  if (!port) {
    if (state.tunnel) stopTunnel(projectId)
    if (state.status !== 'waiting-port') {
      state.status = 'waiting-port'
      emit(projectId)
    }
    return publicState(projectId)
  }
  // Porta mudou (servidor religou noutra): startTunnel percebe pela
  // assinatura e repassa a nova pro cm-tunnel.
  await startTunnel(projectId, project, settings, port)
  return publicState(projectId)
}

function enabledProjectIds() {
  return getDb().prepare('SELECT id FROM projects WHERE internet_enabled = 1').all().map((r) => r.id)
}

let watcherArmed = false

// Timer de reconciliação só existe se algum projeto tem internet
// ligada — sem nenhum, nada de consultar o banco a cada 2,5s.
function refreshReconcileTimer() {
  let enabled = []
  try { enabled = enabledProjectIds() } catch { enabled = [] }
  if (enabled.length === 0) {
    if (reconcileTimer) { clearInterval(reconcileTimer); reconcileTimer = null }
    return enabled
  }
  if (!reconcileTimer && !quitting) {
    reconcileTimer = setInterval(() => {
      for (const projectId of enabledProjectIds()) {
        reconcileProject(projectId).catch((e) => console.error('internet: reconcile falhou', e))
      }
    }, RECONCILE_MS)
    reconcileTimer.unref?.()
  }
  return enabled
}

export function startInternetWatcher() {
  if (watcherArmed) return
  watcherArmed = true
  unsubscribeProcesses = processManager.onEvent((payload) => {
    if (payload?.type !== 'status' && payload?.type !== 'exit') return
    for (const projectId of refreshReconcileTimer()) {
      reconcileProject(projectId).catch((e) => console.error('internet: reconcile falhou', e))
    }
  })
  for (const projectId of refreshReconcileTimer()) {
    reconcileProject(projectId).catch((e) => console.error('internet: reconcile falhou', e))
  }
}

export async function stopAllInternet() {
  quitting = true
  if (reconcileTimer) { clearInterval(reconcileTimer); reconcileTimer = null }
  if (unsubscribeProcesses) { unsubscribeProcesses(); unsubscribeProcesses = null }
  for (const projectId of runtime.keys()) stopTunnel(projectId)
}

/**
 * Liga/desliga a internet do projeto. Ligar: 1ª vez exige a
 * confirmação de exposição (confirmed=true vindo da tela, ou já
 * confirmado antes); aplicação com túnel próprio exige escolha
 * explícita (ignoreOwnTunnel=true) pra não duplicar; servidor
 * parado liga junto. Desligar nunca pede confirmação.
 */
export async function setInternetEnabled(projectId, enabled, { confirmed = false, ignoreOwnTunnel = false } = {}) {
  const project = getProject(projectId)
  const settings = row(projectId)
  if (!enabled) {
    updateRow(projectId, { internet_enabled: 0 })
    stopTunnel(projectId)
    const state = rt(projectId)
    state.status = 'off'
    state.attempts = 0
    emit(projectId)
    refreshReconcileTimer()
    return publicState(projectId)
  }
  const own = ownTunnelInfo(projectId, project)
  if (own.hasOwnTunnel && !settings.internet_ignore_own && !ignoreOwnTunnel) {
    throw new Error(`Esta aplicação já vem com túnel próprio (${own.reason}). Ligar o do Home Lab criaria um segundo túnel pro mesmo servidor.`)
  }
  if (!settings.internet_confirmed && !confirmed) {
    throw new Error('Confirma primeiro: qualquer pessoa com o link acessa esse servidor.')
  }
  const cmd = mainCommand(projectId)
  if (!cmd) throw new Error('Este projeto não tem nenhum comando cadastrado pra iniciar o servidor.')
  updateRow(projectId, {
    internet_enabled: 1,
    internet_confirmed: 1,
    ...(ignoreOwnTunnel ? { internet_ignore_own: 1 } : {})
  })
  const state = rt(projectId)
  state.attempts = 0
  state.error = null
  // Servidor parado liga junto: a pessoa não precisa saber a ordem.
  const server = serverStatus(projectId)
  if (server.status !== 'running' && server.status !== 'starting') {
    try {
      processManager.start(cmd.id)
    } catch (err) {
      state.status = 'error'
      state.error = `Não consegui iniciar o servidor: ${err.message}`
      emit(projectId)
      return publicState(projectId)
    }
  }
  emit(projectId)
  refreshReconcileTimer()
  reconcileProject(projectId).catch((e) => console.error('internet: reconcile falhou', e))
  return publicState(projectId)
}

/** Modo link temporário (sem token) ou domínio próprio (domínio+token uma vez). */
export async function setInternetMode(projectId, { mode, domain, token } = {}) {
  const settings = row(projectId)
  if (mode === 'quick') {
    updateRow(projectId, { internet_mode: 'quick' })
  } else if (mode === 'domain') {
    const normalized = normalizeDomain(domain ?? settings.internet_domain)
    if (!normalized) throw new Error('Domínio inválido. Exemplo: app.meudominio.com.br')
    const cleanToken = String(token ?? '').trim()
    if (!cleanToken && !settings.internet_token_enc) {
      throw new Error('Falta o token do túnel do seu domínio. Ele fica guardado criptografado aqui no Home Lab, uma vez só.')
    }
    updateRow(projectId, {
      internet_mode: 'domain',
      internet_domain: normalized,
      ...(cleanToken
        ? { internet_token_enc: encryptApiKey(cleanToken, { safeStorage, userDataDir: app.getPath('userData') }).value }
        : {})
    })
  } else {
    throw new Error('Modo inválido.')
  }
  const state = rt(projectId)
  state.attempts = 0
  stopTunnel(projectId)
  emit(projectId)
  reconcileProject(projectId).catch((e) => console.error('internet: reconcile falhou', e))
  return publicState(projectId)
}

export async function setInternetPort(projectId, port) {
  const value = port == null || port === '' ? null : validPort(port)
  if (port != null && port !== '' && !value) throw new Error('Porta inválida (1 a 65535).')
  updateRow(projectId, { internet_port: value })
  stopTunnel(projectId)
  emit(projectId)
  reconcileProject(projectId).catch((e) => console.error('internet: reconcile falhou', e))
  return publicState(projectId)
}

export async function retryInternet(projectId) {
  const state = rt(projectId)
  state.attempts = 0
  state.error = null
  if (state.retryTimer) { clearTimeout(state.retryTimer); state.retryTimer = null }
  stopTunnel(projectId)
  // Tentar de novo também religa o servidor se ele caiu de vez.
  const settings = row(projectId)
  if (settings.internet_enabled) {
    const server = serverStatus(projectId)
    if (server.cmd && server.status !== 'running' && server.status !== 'starting') {
      try { processManager.start(server.cmd.id) } catch { /* reconcile mostra o erro */ }
    }
  }
  return reconcileProject(projectId)
}

export async function openInternetUrl(projectId) {
  const state = publicState(projectId)
  if (!state.url || !/^https:\/\//.test(state.url)) throw new Error('Ainda não tem link pra abrir.')
  await shell.openExternal(state.url)
  return state
}

export function ackUrlChanged(projectId) {
  rt(projectId).urlChanged = false
  return publicState(projectId)
}
