// App-shell-level controller for the RAM governor's live broadcasts
// (window.api.projmon.onGovernor). Wired ONCE from app.js#bootstrap so
// it survives route changes/view swaps — unlike every view-local
// subscription in this app, this one is never torn down for the
// lifetime of the renderer process.
//
// Two payload shapes come through 'projmon:governor':
//   - { type: 'request', requestId, projectId, reason, rssBytes,
//       thresholdInfo, timestamp } — ask-mode: show a modal asking for
//       permission to stop `projectId`, resolved via
//       window.api.projmon.governorRespond(requestId, approve).
//   - { type: 'action', projectId, reason, rssBytes, thresholdInfo,
//       timestamp, fromRequestId? } — something was actually stopped
//       (auto-mode, or right after an ask-mode approval). Shown as a
//       toast only, never a blocking dialog.

import { createModal } from './components/modal.js'
import { showToast } from './components/toast.js'

const REASON_LABEL = {
  'per-project-ram-limit': 'ultrapassou o limite de RAM configurado para o projeto',
  'system-memory-pressure': 'memória do sistema sob pressão'
}

function reasonText(reason) {
  return REASON_LABEL[reason] ?? reason
}

function formatBytesHuman(value) {
  if (value == null || Number.isNaN(value)) return 'quantidade desconhecida'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = value
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`
}

/** Cache of project id -> name, refreshed lazily (project list rarely changes mid-session). */
let projectNameCache = null

async function resolveProjectName(projectId) {
  try {
    if (!projectNameCache) {
      const projects = await window.api.projects.list()
      projectNameCache = new Map(projects.map((p) => [p.id, p.name]))
    }
    if (projectNameCache.has(projectId)) return projectNameCache.get(projectId)
    // Not found (possibly created after the cache was built) — refresh once.
    const projects = await window.api.projects.list()
    projectNameCache = new Map(projects.map((p) => [p.id, p.name]))
    return projectNameCache.get(projectId) ?? `Projeto #${projectId}`
  } catch (err) {
    console.error('projects:list failed (governor-controller)', err)
    return `Projeto #${projectId}`
  }
}

/** @type {Map<string, { close: () => void, projectId: number }>} requestId -> open modal handle, to avoid duplicate dialogs for the same request */
const openRequestModals = new Map()

/**
 * Closes every pending ask-mode dialog for a given project. Used after
 * ANY 'action' event for that project — auto-mode, an approval from
 * this request, or an approval that happened to race ahead of a mode
 * switch (e.g. ask -> auto while a request was in flight) — so a user
 * is never left staring at a dialog asking to stop something that has
 * already been stopped.
 * @param {number} projectId
 */
function closeModalsForProject(projectId) {
  for (const [requestId, modal] of openRequestModals) {
    if (modal.projectId === projectId) {
      // Já foi encerrado: fechar aqui NÃO é negar (o pedido nem
      // existe mais no main) — marca resolvido antes de fechar.
      modal.markSettled?.()
      modal.close()
      openRequestModals.delete(requestId)
    }
  }
}

async function showAskDialog(request) {
  if (openRequestModals.has(request.requestId)) return
  const name = await resolveProjectName(request.projectId)

  const body = document.createElement('div')
  body.className = 'governor-request'
  body.innerHTML = `
    <div class="governor-request__text">
      Memória sob pressão — encerrar o projeto <strong>${escapeHtml(name)}</strong>
      (usando ${formatBytesHuman(request.rssBytes)}) para liberar RAM?
    </div>
    <div class="governor-request__meta">Motivo: ${escapeHtml(reasonText(request.reason))}</div>
  `

  const actions = document.createElement('div')
  actions.className = 'governor-request__actions'
  const keepBtn = document.createElement('button')
  keepBtn.type = 'button'
  keepBtn.className = 'btn btn--secondary'
  keepBtn.textContent = 'Manter'
  const stopBtn = document.createElement('button')
  stopBtn.type = 'button'
  stopBtn.className = 'btn btn--primary'
  stopBtn.textContent = 'Encerrar'
  actions.appendChild(keepBtn)
  actions.appendChild(stopBtn)
  body.appendChild(actions)

  // Fechar o modal sem clicar (X, Esc, clique fora) = negar. Sem
  // isto o pedido ficava pendente no main pra sempre: sem cooldown
  // de negação e bloqueando qualquer pedido novo pro projeto.
  let settled = false
  const modal = createModal({
    title: 'Gerenciamento de RAM',
    onClose: () => {
      openRequestModals.delete(request.requestId)
      if (!settled) {
        settled = true
        window.api.projmon.governorRespond(request.requestId, false).catch((err) => {
          console.error('projmon:governorRespond (fechar = negar) failed', err)
        })
      }
    },
    children: [body]
  })
  modal.projectId = request.projectId
  modal.markSettled = () => { settled = true }

  async function respond(approve) {
    if (settled) return
    settled = true
    stopBtn.disabled = true
    keepBtn.disabled = true
    try {
      await window.api.projmon.governorRespond(request.requestId, approve)
    } catch (err) {
      console.error('projmon:governorRespond failed', err)
      // A resposta pode não ter chegado: desmarca pra o fechamento
      // tentar negar — se o main já resolveu, a negação só falha.
      settled = false
    }
    modal.close()
  }

  keepBtn.addEventListener('click', () => respond(false))
  stopBtn.addEventListener('click', () => respond(true))

  openRequestModals.set(request.requestId, modal)
  document.body.appendChild(modal.element)
}

async function showActionToast(action) {
  const name = await resolveProjectName(action.projectId)
  showToast({
    title: `Projeto ${name} encerrado para liberar RAM`,
    text: reasonText(action.reason),
    variant: 'warn'
  })

  // Any stop for this project makes every pending ask-mode dialog for
  // it moot (whether it's the request this action resolved, or an
  // unrelated one that raced ahead of a mode switch) — close them all
  // rather than only the one named by fromRequestId.
  closeModalsForProject(action.projectId)
}

function escapeHtml(value) {
  const div = document.createElement('div')
  div.textContent = value ?? ''
  return div.innerHTML
}

let initialized = false

/**
 * Wires the single, app-lifetime projmon governor subscription. Safe to
 * call multiple times — only the first call actually subscribes.
 */
export function initGovernorController() {
  if (initialized) return
  initialized = true

  window.api.projmon.onGovernor((payload) => {
    if (!payload) return
    if (payload.type === 'request') {
      showAskDialog(payload)
    } else if (payload.type === 'action') {
      showActionToast(payload)
    }
  })
}
