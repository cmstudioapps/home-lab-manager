// Serviço do chat do agente: histórico por projeto (SQLite local),
// prompt do sistema com as ferramentas, confirmação de comando via
// renderer e cancelamento. A chave nunca sai do main.

import { randomUUID } from 'node:crypto'
import { app, BrowserWindow, dialog } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { getDb } from '../../core/db.js'
import { getProject } from '../projects/service.js'
import { getActiveConfig, isAutonomous, setAutonomousSetting, isScriptsTemporary } from './settings.js'
import { listCommands } from '../projects/commands-service.js'
import * as processManager from '../processes/manager.js'
import * as deploy from '../deploy/service.js'
import * as projmonSampler from '../projmon/sampler.js'
import { chatCompletion } from './llm-client.js'
import { runAgentLoop, stripMarkers } from './harness.js'
import { buildTools, TOOL_DOCS } from './tools.js'
import * as internet from '../internet/service.js'
import { hasPin, verifyPin } from '../facelock/service.js'
import { listarScriptsDetalhado, lerScriptNode, apagarScriptNode } from './node-script.js'

const HISTORY_LIMIT = 100
const CONTEXT_MESSAGES = 20
const CONFIRM_TIMEOUT_MS = 120000

/**
 * Confirmações esperando a pessoa. Quem dispara é o app (portão em
 * permission-gate.js); o modelo não tem acesso a este mapa nem ao
 * IPC que resolve. `senhaTipo` vem do descritor do main.
 * @type {Map<string, {resolve: Function, senhaTipo: string|null}>}
 */
const pendingConfirms = new Map()
/** @type {Map<number, AbortController>} */
const runningByProject = new Map()

export function listHistory(projectId) {
  getProject(projectId)
  const rows = getDb()
    .prepare('SELECT id, role, content, created_at FROM agent_messages WHERE project_id = ? ORDER BY id DESC LIMIT ?')
    .all(projectId, HISTORY_LIMIT)
  return {
    summary: getSummary(projectId)?.text ?? null,
    messages: rows.reverse().map((r) => ({ id: r.id, role: r.role, content: r.content, createdAt: r.created_at }))
  }
}

function getSummary(projectId) {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(`agent.summary.${projectId}`)
  try { return row ? JSON.parse(row.value) : null } catch { return null }
}

function saveSummary(projectId, summary) {
  getDb()
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(`agent.summary.${projectId}`, JSON.stringify(summary))
}

export function clearHistory(projectId) {
  getDb().prepare('DELETE FROM agent_messages WHERE project_id = ?').run(projectId)
  getDb().prepare('DELETE FROM settings WHERE key = ?').run(`agent.summary.${projectId}`)
  return { cleared: true }
}

function saveMessage(projectId, role, content) {
  getDb().prepare('INSERT INTO agent_messages (project_id, role, content) VALUES (?, ?, ?)').run(projectId, role, content)
}

export function resolveConfirm(requestId, approved, senha) {
  const pending = pendingConfirms.get(requestId)
  if (!pending) return { ok: true }
  if (!approved) {
    pendingConfirms.delete(requestId)
    pending.resolve(false)
    return { ok: true }
  }
  // Card seguro: ação que exige PIN/senha só aprova com o campo
  // preenchido; PIN é conferido aqui no main (hash, com trava de
  // tentativas) e nunca salvo/logado. Errado = cartão continua
  // aberto pra tentar de novo, nada executa.
  if (pending.senhaTipo) {
    const digitada = typeof senha === 'string' ? senha : ''
    if (!digitada || digitada.length > 256) return { ok: false, erro: 'Digite a senha/PIN no cartão pra confirmar.' }
    if (pending.senhaTipo === 'pin') {
      try {
        verifyPin(digitada)
      } catch (err) {
        return { ok: false, erro: err.message }
      }
    }
    pendingConfirms.delete(requestId)
    // A senha segue só pra ação aprovada e é descartada pelo
    // portão; não entra em histórico, log nem resposta ao modelo.
    pending.resolve({ aprovado: true, senha: digitada })
    return { ok: true }
  }
  pendingConfirms.delete(requestId)
  pending.resolve(true)
  return { ok: true }
}

/**
 * Aprova uma confirmação cuja prova já foi conferida no main por
 * outro canal do app (WhatsApp: rosto reconhecido ou PIN conferido
 * lá). Só código do main chama isto — modelo e renderer não têm
 * acesso. A senha entregue ao portão é um marcador interno, nunca
 * o PIN/rosto de verdade.
 */
export function resolveConfirmVerified(requestId, approved) {
  const pending = pendingConfirms.get(requestId)
  if (!pending) return { ok: true }
  pendingConfirms.delete(requestId)
  pending.resolve(approved ? { aprovado: true, senha: 'verificado-no-app' } : false)
  return { ok: true }
}

const autonomousListeners = new Set()
/** Avisos do modo autônomo pra outros canais do app (WhatsApp). */
export function onAutonomousMessage(listener) {
  autonomousListeners.add(listener)
  return () => autonomousListeners.delete(listener)
}

export function cancel(projectId) {
  runningByProject.get(projectId)?.abort()
  return { ok: true }
}

function systemPrompt(project) {
  return [
    `Você é o Boby, o agente do Home Lab Manager, dentro do projeto "${project.name}" (pasta: ${project.directory}).`,
    'Responda em português, direto, sem rodeio. Você ajuda a operar este servidor: iniciar/parar, modo isolado, recursos, logs, ler arquivos e consultar bancos.',
    '',
    'REGRAS DURAS:',
    '- Você NÃO altera arquivos do projeto, com UMA exceção: editar o package.json por linha (editar_package_json), nunca o arquivo inteiro, e só depois que o usuário aprova o diff na tela.',
    '- Script Node seu fica em pasta sua separada, fora do projeto: você cria/edita/apaga/roda só os seus scripts ali (criar_e_rodar_script_node), sempre com o código completo aprovado pelo usuário na tela. Quem dispara a permissão é o app, não você.',
    '- Reuso de script: antes de criar, lista os seus (listar_scripts_node). Se já tem um que faz a mesma coisa, reutiliza ou edita ele — não cria outro arquivo pra mesma coisa. Duplicado é recusado apontando o existente; script obsoleto você apaga com permissão (apagar_script_node).',
    '- Banco de dados é somente leitura (SELECT).',
    '- Comando arbitrário só roda depois que o usuário aprova na tela; se ele negar, não insista.',
    '- Nunca invente estado: se não sabe, use uma ferramenta pra conferir.',
    '- "Pasta original" é onde o código é editado; "cópia isolada" é o snapshot congelado do modo produção. Deixe claro de qual está falando.',
    '',
    // O conteúdo sobre o Home Lab mora no manual (manual/boby.md,
    // fora do código), não aqui: o prompt só aponta que ele existe e
    // quando consultar, pra resposta sair do arquivo atual e enxuta.
    'MANUAL: você tem um manual do Home Lab (consultar_manual / pesquisar_manual). Consulte ANTES de explicar como o app funciona, o que você pode ou não pode, produção/cópia isolada, aplicar, rollback, comandos, banco/JSON ou bloqueio facial — e quando a pessoa perguntar algo que você não tem certeza. Não responda de memória o que o manual cobre.',
    '',
    TOOL_DOCS,
    '',
    'Como usar: quando precisar de uma ferramenta, responda SOMENTE com o marcador dela (pode ser mais de um, um por linha) e nada mais. Você recebe o resultado e continua. Quando tiver a resposta, responda em texto normal, sem marcadores.'
  ].join('\n')
}

/**
 * @param {number} projectId
 * @param {string} text
 * @param {(event: object) => void} emit eventos pro renderer (delta/status/tool/confirm)
 */
export async function sendMessage(projectId, text, emit, sender = null) {
  const project = getProject(projectId)
  const message = String(text ?? '').trim()
  if (!message) throw new Error('Mensagem vazia.')
  if (message.length > 8000) throw new Error('Mensagem longa demais.')
  if (runningByProject.has(projectId)) throw new Error('O Boby já está respondendo neste projeto. Espera ou cancela.')

  const config = getActiveConfig()
  if (!config.apiKey) {
    throw new Error(`Falta a chave da ${config.provider.label}. Coloca em Ajustes > Boby e tenta de novo.`)
  }

  const controller = new AbortController()
  runningByProject.set(projectId, controller)
  saveMessage(projectId, 'user', message)

  const requestConfirm = ({ comando, titulo, pasta, origem, diff, senha }) =>
    new Promise((resolve) => {
      const requestId = randomUUID()
      const timer = setTimeout(() => {
        pendingConfirms.delete(requestId)
        resolve(false)
      }, CONFIRM_TIMEOUT_MS)
      pendingConfirms.set(requestId, {
        senhaTipo: senha?.tipo ?? null,
        resolve: (answer) => {
          clearTimeout(timer)
          resolve(answer)
        }
      })
      emit({ type: 'confirm', requestId, comando, titulo, pasta, origem, diff, senha })
    })

  try {
    const { summary, messages: stored } = listHistory(projectId)
    const history = stored.slice(-CONTEXT_MESSAGES).map((m) => ({ role: m.role, content: m.content }))
    const messages = [
      { role: 'system', content: systemPrompt(project) },
      ...(summary ? [{ role: 'user', content: `[Resumo da conversa anterior, compactada automaticamente]\n${summary}` }] : []),
      ...history
    ]

    const { text: finalText } = await runAgentLoop({
      messages,
      tools: buildTools(projectId, { requestConfirm, pinRequired: () => hasPin(), ...downloadCtx(projectId, sender) }),
      chat: (msgs, onDelta) =>
        chatCompletion({ provider: config.provider, apiKey: config.apiKey, model: config.model, messages: msgs, onDelta, signal: controller.signal }),
      onEvent: emit
    })

    const clean = stripMarkers(finalText) || 'Sem resposta.'
    saveMessage(projectId, 'assistant', clean)
    emit({ type: 'done', text: clean })
    // Compactação em segundo plano: não trava a resposta nem a UI.
    maybeCompact(projectId, config, emit).catch(() => {})
    return { text: clean }
  } catch (err) {
    if (err?.name === 'AbortError') {
      emit({ type: 'error', message: 'Cancelado.' })
      return { text: '', cancelled: true }
    }
    emit({ type: 'error', message: err.message })
    throw err
  } finally {
    runningByProject.delete(projectId)
  }
}

// ---------------------------------------------------------------------
// Baixar banco/cópia: diálogo nativo a partir da janela que pediu.
// ---------------------------------------------------------------------
function downloadCtx(projectId, sender) {
  const win = sender ? BrowserWindow.fromWebContents(sender) : BrowserWindow.getAllWindows()[0]
  return {
    // Backup do package.json antes da única escrita do Boby fica
    // fora do projeto (não suja a pasta nem entra no deploy).
    backupDir: path.join(app.getPath('userData'), 'boby-backups', String(projectId)),
    // Scripts da Boby fora da árvore do projeto, por projeto:
    // arquivo dela não se mistura com arquivo do projeto.
    scriptsDir: path.join(app.getPath('userData'), 'boby-scripts', String(projectId)),
    scriptsTemporary: isScriptsTemporary(),
    async downloadFile(filePath) {
      const result = await dialog.showSaveDialog(win, { title: 'Baixar cópia do arquivo', defaultPath: path.basename(filePath) })
      if (result.canceled || !result.filePath) return { canceled: true }
      await fs.copyFile(filePath, result.filePath)
      for (const suffix of ['-wal', '-shm']) {
        try { await fs.copyFile(filePath + suffix, result.filePath + suffix) } catch { /* sem sidecar */ }
      }
      return { canceled: false, destPath: result.filePath }
    },
    async exportSnapshot(projectName) {
      const result = await dialog.showOpenDialog(win, {
        title: 'Escolha onde baixar a cópia isolada',
        properties: ['openDirectory', 'createDirectory']
      })
      if (result.canceled || result.filePaths.length === 0) return { canceled: true }
      const { destDir } = await deploy.exportDeployment(projectId, result.filePaths[0], projectName || `projeto-${projectId}`)
      return { canceled: false, destDir }
    }
  }
}

// ---------------------------------------------------------------------
// Modo autônomo: observa e avisa, NUNCA executa. Tools de ação são
// removidas do harness nesse modo. Só chama o modelo quando algo
// muda de verdade (queda, pendência nova, erro novo, recurso alto),
// com cooldown — sem mudança, zero custo de API.
// ---------------------------------------------------------------------
const AUTONOMOUS_INTERVAL_MS = 30000
const AUTONOMOUS_COOLDOWN_MS = 5 * 60 * 1000
const watchers = new Map() // projectId -> { timer, lastSnapshot, lastModelCallAt }

function broadcast(projectId, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.webContents.isDestroyed()) win.webContents.send('agent:event', { projectId, ...payload })
  }
}

async function observationSnapshot(projectId) {
  const commands = listCommands(projectId).map((cmd) => {
    const s = processManager.status(cmd.id)
    const errors = processManager.getOutputBuffer(cmd.id)
      .filter((l) => /error|erro|exception|falha|failed|EADDRINUSE/i.test(l.line))
    return { id: cmd.id, nome: cmd.label, estado: s.status, exitCode: s.exitCode, ultimoErro: errors.at(-1)?.line ?? null }
  })
  const sample = projmonSampler.getLatestByProject().find((e) => e.projectId === projectId)?.sample ?? null
  return {
    comandos: commands,
    pendente: await deploy.hasPendingChanges(projectId).catch(() => null),
    modoIsolado: deploy.getProjectDeploySettings(projectId).productionMode,
    internet: (() => { try { const i = internet.publicState(projectId); return { ligado: i.enabled, estado: i.status, url: i.url } } catch { return null } })(),
    ramBytes: sample?.rssBytes ?? null,
    cpuPercent: sample?.cpuPercent ?? null
  }
}

function relevantChanges(prev, next) {
  if (!prev) return []
  const changes = []
  for (const cmd of next.comandos) {
    const before = prev.comandos.find((c) => c.id === cmd.id)
    if (!before) continue
    if (before.estado !== cmd.estado) changes.push(`"${cmd.nome}" mudou de ${before.estado} para ${cmd.estado}${cmd.exitCode != null ? ` (código ${cmd.exitCode})` : ''}`)
    else if (cmd.ultimoErro && cmd.ultimoErro !== before.ultimoErro) changes.push(`erro novo em "${cmd.nome}": ${cmd.ultimoErro}`)
  }
  if (!prev.pendente && next.pendente) changes.push('apareceu alteração na pasta original esperando aplicar na cópia isolada')
  if (prev.internet && next.internet && (prev.internet.estado !== next.internet.estado || prev.internet.url !== next.internet.url)) {
    changes.push(next.internet.url
      ? `internet do projeto está no ar: ${next.internet.url}${prev.internet.url && prev.internet.url !== next.internet.url ? ' (o link mudou)' : ''}`
      : `internet do projeto mudou pra ${next.internet.estado}`)
  }
  if (next.cpuPercent != null && next.cpuPercent > 90 && (prev.cpuPercent ?? 0) <= 90) changes.push(`CPU do projeto passou de 90% (${Math.round(next.cpuPercent)}%)`)
  return changes
}

async function autonomousTick(projectId) {
  const watcher = watchers.get(projectId)
  if (!watcher) return
  let snapshot
  try {
    snapshot = await observationSnapshot(projectId)
  } catch {
    return
  }
  const changes = relevantChanges(watcher.lastSnapshot, snapshot)
  watcher.lastSnapshot = snapshot
  if (changes.length === 0) return
  if (Date.now() - watcher.lastModelCallAt < AUTONOMOUS_COOLDOWN_MS) return
  const config = getActiveConfig()
  if (!config.apiKey || runningByProject.has(projectId)) return
  watcher.lastModelCallAt = Date.now()

  const project = getProject(projectId)
  try {
    const { text } = await runAgentLoop({
      messages: [
        { role: 'system', content: systemPrompt(project) + '\n\nMODO AUTÔNOMO DO BOBY: você só observa e avisa. Ferramentas de ação estão bloqueadas. Avise em 1-3 frases o que mudou e se precisa de atenção. Não peça pra executar nada.' },
        { role: 'user', content: `Observação automática — mudou isto:\n- ${changes.join('\n- ')}\n\nEstado atual: ${JSON.stringify(snapshot)}` }
      ],
      tools: buildTools(projectId, { requestConfirm: async () => false, ...downloadCtx(projectId, null) }, { readOnly: true }),
      chat: (msgs) => chatCompletion({ provider: config.provider, apiKey: config.apiKey, model: config.model, messages: msgs })
    })
    const clean = stripMarkers(text)
    if (clean) {
      saveMessage(projectId, 'assistant', clean)
      broadcast(projectId, { type: 'autonomous', text: clean })
      for (const listener of autonomousListeners) {
        try { listener(projectId, clean) } catch { /* canal externo não derruba o aviso */ }
      }
    }
  } catch {
    // Sem chave/saldo/rede: fica quieto, tenta na próxima mudança.
  }
}

export function setAutonomous(projectId, enabled) {
  getProject(projectId)
  setAutonomousSetting(projectId, enabled)
  const existing = watchers.get(projectId)
  if (enabled && !existing) {
    const watcher = { timer: null, lastSnapshot: null, lastModelCallAt: 0 }
    watchers.set(projectId, watcher)
    observationSnapshot(projectId).then((s) => { watcher.lastSnapshot = s }).catch(() => {})
    watcher.timer = setInterval(() => autonomousTick(projectId), AUTONOMOUS_INTERVAL_MS)
    watcher.timer.unref?.()
  } else if (!enabled && existing) {
    clearInterval(existing.timer)
    watchers.delete(projectId)
  }
  return { autonomous: enabled }
}

export function getAutonomous(projectId) {
  return { autonomous: isAutonomous(projectId) }
}

/** Religa observadores que estavam ligados antes de fechar o app. */
export function restoreAutonomousWatchers() {
  const rows = getDb().prepare("SELECT key FROM settings WHERE key LIKE 'agent.autonomous.%' AND value = '1'").all()
  for (const row of rows) {
    const projectId = Number(row.key.split('.').at(-1))
    if (Number.isInteger(projectId)) {
      try { setAutonomous(projectId, true) } catch { /* projeto apagado */ }
    }
  }
}

// ---------------------------------------------------------------------
// Compactação automática (igual à Lousa IA): passou do limite, as
// mensagens antigas viram um resumo compacto guardado por projeto,
// as recentes ficam, e a conversa segue a partir do resumo.
// ---------------------------------------------------------------------
const COMPACT_AFTER_MESSAGES = 40
const COMPACT_KEEP_RECENT = 12
const compacting = new Set()

async function maybeCompact(projectId, config, emit) {
  if (compacting.has(projectId)) return
  const rows = getDb()
    .prepare('SELECT id, role, content FROM agent_messages WHERE project_id = ? ORDER BY id ASC')
    .all(projectId)
  if (rows.length <= COMPACT_AFTER_MESSAGES) return
  compacting.add(projectId)
  try {
    const old = rows.slice(0, -COMPACT_KEEP_RECENT)
    const previous = getSummary(projectId)?.text
    const transcript = old.map((m) => `${m.role === 'user' ? 'Usuário' : 'Boby'}: ${m.content}`).join('\n')
    const summary = await chatCompletion({
      provider: config.provider,
      apiKey: config.apiKey,
      model: config.model,
      messages: [
        { role: 'system', content: 'Resuma a conversa abaixo de forma compacta, em português, preservando: decisões, estado do servidor/projeto, problemas encontrados, o que foi feito e o que ficou pendente. Sem inventar nada. Máximo de ~300 palavras.' },
        { role: 'user', content: `${previous ? `Resumo anterior:\n${previous}\n\n` : ''}Conversa:\n${transcript}` }
      ]
    })
    const clean = stripMarkers(summary)
    if (!clean) return
    saveSummary(projectId, { text: clean, upToId: old.at(-1).id, at: new Date().toISOString() })
    getDb().prepare('DELETE FROM agent_messages WHERE project_id = ? AND id <= ?').run(projectId, old.at(-1).id)
    emit({ type: 'compacted' })
    broadcast(projectId, { type: 'compacted' })
  } finally {
    compacting.delete(projectId)
  }
}

// Arquivos da Boby: a pessoa vê no Home Lab o código que ela cria
// (só os dela, fora do projeto — não é viewer do código do projeto).
function bobyScriptsDir(projectId) {
  getProject(projectId)
  return path.join(app.getPath('userData'), 'boby-scripts', String(projectId))
}
export async function listBobyFiles(projectId) {
  return { arquivos: await listarScriptsDetalhado({ scriptsDir: bobyScriptsDir(projectId) }), temporario: isScriptsTemporary() }
}
export async function readBobyFile(projectId, nome) {
  return lerScriptNode({ scriptsDir: bobyScriptsDir(projectId), nome })
}
export async function deleteBobyFile(projectId, nome) {
  // Confirmação é da UI (diálogo); aqui só apaga arquivo dela validado.
  return apagarScriptNode({ scriptsDir: bobyScriptsDir(projectId), nome, confirm: async () => true })
}
