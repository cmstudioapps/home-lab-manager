// Internet publishing per project (Etapa 1 do plano cm-tunnel).
//
// Each project has its OWN configuration: the tunnel choices live in
// `.cm-tunnel.json` inside the project folder (source of truth, same file
// the cm-tunnel CLI reads/writes, so it travels with the project), and
// the Home Lab database only keeps what is the Home Lab's: start
// together with the server, "volto já" page on/off, last known address.
//
// The bundled cm-tunnel runs as a child process through the Electron
// executable in Node mode (ELECTRON_RUN_AS_NODE=1), shell:false, in its
// own process group — same lifecycle rules as managed commands. If it
// crashes it never takes the app down, and stopping it never stops the
// project's server.
//
// Secrets: the Cloudflare token is NEVER stored in our database, shown
// on screen or written to logs. It stays where cm-tunnel expects it
// (the project's .env / environment); we only check that it exists.

import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { promises as fs, existsSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { app } from 'electron'
import { getDb } from '../../core/db.js'

const CONFIG_FILE = '.cm-tunnel.json'
const OUTPUT_CAP = 200
const STOP_GRACE_MS = 5000

/** @type {Map<number, object>} projectId -> live entry */
const registry = new Map()
const listeners = []

export function onEvent(fn) {
  listeners.push(fn)
  return () => {
    const i = listeners.indexOf(fn)
    if (i >= 0) listeners.splice(i, 1)
  }
}

function emit(payload) {
  for (const fn of listeners) {
    try { fn(payload) } catch (err) { console.error('tunnel: listener threw', err) }
  }
}

// ---------------------------------------------------------------------
// Project + config reading
// ---------------------------------------------------------------------

function projectRow(projectId) {
  const row = getDb().prepare('SELECT * FROM projects WHERE id = ?').get(projectId)
  if (!row) throw new Error('Não encontrei este projeto. Feche e abra o Home Lab e tente de novo.')
  return row
}

async function readTunnelConfig(directory) {
  try {
    const raw = await fs.readFile(path.join(directory, CONFIG_FILE), 'utf-8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function normalizeDomain(value) {
  return String(value || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
}

function isValidDomain(domain) {
  return /^(?=.{4,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/.test(domain)
}

/** True when something is already answering on the local port. */
function isPortListening(port) {
  return new Promise((resolve) => {
    if (!port) return resolve(false)
    const socket = net.connect({ host: '127.0.0.1', port })
    const done = (v) => { socket.destroy(); resolve(v) }
    socket.setTimeout(600, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

/** Only checks existence — the token value is never kept or logged. */
async function hasCloudflareToken(directory) {
  if (process.env.CLOUDFLARE_TOKEN) return true
  try {
    const env = await fs.readFile(path.join(directory, '.env'), 'utf-8')
    return /^CLOUDFLARE_TOKEN=\S+/m.test(env)
  } catch {
    return false
  }
}

/**
 * Locates the cloudflared binary: bundled next to the packaged app
 * (extraResources), a local build/ copy in dev, or the system PATH.
 * Returns the directory to prepend to PATH, or null when not found.
 */
function findCloudflaredDir() {
  const candidates = []
  if (app.isPackaged && process.resourcesPath) candidates.push(process.resourcesPath)
  try { candidates.push(path.join(app.getAppPath(), 'build')) } catch { /* ignore */ }
  for (const dir of candidates) {
    if (dir && existsSync(path.join(dir, 'cloudflared'))) return dir
  }
  const check = spawnSync('cloudflared', ['--version'], { stdio: 'ignore' })
  return check.status === 0 ? '' : null
}

function cmTunnelCliPath() {
  const require = createRequire(import.meta.url)
  const pkgJson = require.resolve('cm-tunnel/package.json')
  return path.join(path.dirname(pkgJson), 'dist', 'cli.js')
}

// ---------------------------------------------------------------------
// State
// ---------------------------------------------------------------------

export async function getState(projectId) {
  const row = projectRow(projectId)
  const config = await readTunnelConfig(row.directory)
  const entry = registry.get(projectId)
  const mode = config?.publish === 'domain' ? 'domain' : config ? 'quick' : null
  const targetPort = config?.target || row.port || null
  return {
    projectId,
    configured: Boolean(config && (config.target || row.port)),
    mode,
    domain: mode === 'domain' ? normalizeDomain(config.domain) : null,
    autoStart: Boolean(row.tunnel_auto_start),
    fallback: Boolean(row.tunnel_fallback),
    status: entry?.status || 'off', // off | starting | online | error
    url: entry?.status === 'online' ? entry.url : null,
    lastUrl: row.tunnel_last_url || null,
    error: entry?.status === 'error' ? entry.error : null,
    serverListening: await isPortListening(targetPort),
    logs: entry ? [...entry.output] : []
  }
}

export async function listStates() {
  const rows = getDb().prepare('SELECT id FROM projects').all()
  return Promise.all(rows.map((r) => getState(r.id)))
}

export function anyOnline() {
  return [...registry.values()].some((e) => e.status === 'online' || e.status === 'starting')
}

// ---------------------------------------------------------------------
// Configure (guided setup writes here; one config per project)
// ---------------------------------------------------------------------

export async function configure(projectId, input) {
  const row = projectRow(projectId)
  const mode = input?.mode === 'domain' ? 'domain' : 'quick'
  const domain = mode === 'domain' ? normalizeDomain(input?.domain) : null
  if (mode === 'domain' && !isValidDomain(domain)) {
    throw new Error('Esse endereço não parece válido. Confira se digitou algo como api.meusite.com.br e tente de novo.')
  }
  const existing = (await readTunnelConfig(row.directory)) || {}
  const target = existing.target || row.port || null
  if (!target) {
    throw new Error('Ainda não sei onde o servidor deste projeto responde neste computador. Abra Editar no projeto, informe a porta do servidor e tente de novo.')
  }
  const next = {
    ...existing,
    mode: existing.mode || 'both',
    apiPrefix: existing.apiPrefix || '/api',
    publish: mode,
    provider: 'cloudflare',
    target
  }
  if (mode === 'domain') next.domain = domain
  else delete next.domain
  await fs.writeFile(path.join(row.directory, CONFIG_FILE), JSON.stringify(next, null, 2) + '\n', 'utf-8')
  getDb().prepare('UPDATE projects SET tunnel_auto_start = ?, tunnel_fallback = ? WHERE id = ?')
    .run(input?.autoStart ? 1 : 0, input?.fallback ? 1 : 0, projectId)
  const state = await getState(projectId)
  emit({ type: 'state', projectId, state })
  return state
}

// ---------------------------------------------------------------------
// Start / stop
// ---------------------------------------------------------------------

function redact(text) {
  return text
    .replace(/(CLOUDFLARE_(?:API_)?TOKEN\s*=\s*)\S+/gi, '$1•••')
    .replace(/(--token\s+)\S+/gi, '$1•••')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1•••')
}

function friendlyError(output) {
  const text = output.join('\n').toLowerCase()
  if (text.includes('cloudflared') && (text.includes('não encontr') || text.includes('not found') || text.includes('enoent'))) {
    return 'Não consegui colocar no ar: falta uma peça chamada cloudflared neste computador. Instale o cloudflared e tente de novo.'
  }
  if (text.includes('token')) {
    return 'Não consegui colocar no ar: falta a chave de acesso do seu endereço próprio. Coloque a linha CLOUDFLARE_TOKEN=... no arquivo .env da pasta do projeto e tente de novo.'
  }
  if (text.includes('esperando') || text.includes('não respondeu') || text.includes('timeout')) {
    return 'Não consegui colocar no ar: o servidor do projeto não respondeu. Ligue o servidor, espere ele ficar pronto e tente de novo.'
  }
  if (text.includes('domain') || text.includes('domínio') || text.includes('dns')) {
    return 'Não consegui colocar no ar: o endereço próprio não foi aceito. Confira se o endereço está certo e ligado à sua conta e tente de novo.'
  }
  return 'Não consegui colocar no ar. Confira sua internet, ligue o servidor do projeto e tente de novo. Os detalhes estão em "Detalhes técnicos".'
}

export async function start(projectId) {
  const existing = registry.get(projectId)
  if (existing && (existing.status === 'online' || existing.status === 'starting')) {
    return getState(projectId)
  }
  const row = projectRow(projectId)
  const config = await readTunnelConfig(row.directory)
  if (!config) {
    throw new Error('Este projeto ainda não foi configurado pra ir pra internet. Clique em "Colocar no ar na internet" e responda às perguntas rápidas.')
  }
  const target = config.target || row.port
  if (!target) {
    throw new Error('Ainda não sei onde o servidor deste projeto responde neste computador. Abra Editar no projeto, informe a porta do servidor e tente de novo.')
  }
  const mode = config.publish === 'domain' ? 'domain' : 'quick'
  if (mode === 'domain') {
    if (!isValidDomain(normalizeDomain(config.domain))) {
      throw new Error('O endereço próprio salvo não parece válido. Abra os ajustes deste projeto, confira o endereço e tente de novo.')
    }
    if (!(await hasCloudflareToken(row.directory))) {
      throw new Error('Falta a chave de acesso do seu endereço próprio. Coloque a linha CLOUDFLARE_TOKEN=... no arquivo .env da pasta do projeto e tente de novo.')
    }
  }
  const cloudflaredDir = findCloudflaredDir()
  if (cloudflaredDir === null) {
    throw new Error('Falta uma peça chamada cloudflared neste computador, e sem ela não dá pra colocar no ar. Instale o cloudflared e tente de novo.')
  }

  const args = [cmTunnelCliPath(), '--yes', '--target', String(target)]
  if (mode === 'domain') args.push('--domain', normalizeDomain(config.domain))
  else args.push('--quick')
  if (row.tunnel_fallback && mode === 'domain') {
    const fallbackPath = ['fallback', 'fallback.html'].map((p) => path.join(row.directory, p)).find((p) => existsSync(p))
    if (!fallbackPath) {
      throw new Error('A página de "volto já" está ligada, mas não encontrei a pasta "fallback" nem o arquivo "fallback.html" no projeto. Crie um deles ou desligue a opção nos ajustes.')
    }
    args.push('--fallback', fallbackPath)
  }

  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  if (cloudflaredDir) env.PATH = `${cloudflaredDir}${path.delimiter}${env.PATH || ''}`

  const entry = { status: 'starting', url: null, error: null, child: null, stopRequested: false, output: [] }
  registry.set(projectId, entry)
  emit({ type: 'state', projectId, state: await getState(projectId) })

  let child
  try {
    child = spawn(process.execPath, args, {
      cwd: row.directory,
      env,
      shell: false,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch {
    entry.status = 'error'
    entry.error = friendlyError(entry.output)
    emit({ type: 'state', projectId, state: await getState(projectId) })
    return getState(projectId)
  }
  entry.child = child

  const onChunk = async (chunk) => {
    const text = redact(chunk.toString('utf-8'))
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue
      entry.output.push(line)
      if (entry.output.length > OUTPUT_CAP) entry.output.shift()
    }
    const match = text.match(/https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:\/\S*)?/i)
    if (match && entry.status === 'starting') {
      entry.status = 'online'
      entry.url = match[0].replace(/\/$/, '')
      getDb().prepare('UPDATE projects SET tunnel_last_url = ? WHERE id = ?').run(entry.url, projectId)
    }
    emit({ type: 'state', projectId, state: await getState(projectId) })
  }
  child.stdout.on('data', onChunk)
  child.stderr.on('data', onChunk)
  child.on('error', async () => {
    entry.status = 'error'
    entry.error = friendlyError(entry.output)
    emit({ type: 'state', projectId, state: await getState(projectId) })
  })
  child.on('exit', async () => {
    entry.child = null
    if (entry.stopRequested) {
      entry.status = 'off'
      entry.url = null
      entry.error = null
    } else if (entry.status !== 'error') {
      entry.status = 'error'
      entry.error = friendlyError(entry.output)
      entry.url = null
    }
    emit({ type: 'state', projectId, state: await getState(projectId) })
  })

  return getState(projectId)
}

export function stop(projectId) {
  const entry = registry.get(projectId)
  if (!entry?.child) {
    if (entry) { entry.status = 'off'; entry.url = null; entry.error = null }
    return getState(projectId)
  }
  entry.stopRequested = true
  const pid = entry.child.pid
  return new Promise((resolve) => {
    entry.child.once('exit', async () => resolve(getState(projectId)))
    try { process.kill(-pid, 'SIGTERM') } catch { /* já morreu */ }
    setTimeout(() => { try { process.kill(-pid, 'SIGKILL') } catch { /* já morreu */ } }, STOP_GRACE_MS)
  })
}

export async function stopAll() {
  await Promise.all([...registry.keys()].map((id) => stop(id)))
}

/** Called when a project command starts: honour "colocar no ar junto". */
export async function maybeAutoStart(projectId) {
  try {
    const row = projectRow(projectId)
    if (!row.tunnel_auto_start) return
    const state = await getState(projectId)
    if (state.configured && state.status === 'off') await start(projectId)
  } catch (err) {
    console.error('tunnel: auto-start failed', err.message)
  }
}
