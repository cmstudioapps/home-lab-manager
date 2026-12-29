// Activity / notification history panel.
//
// Toasts (toast.js) are great for "something just happened" but they
// auto-dismiss — if the user looks away for a few seconds they lose
// track of what fired. This gives the app a lightweight, in-memory
// log of recent events behind a bell icon-button, mirroring toast's
// { title, text, variant } shape so anything that already knows how
// to show a toast can just as easily log an activity entry.
//
// Scope limits (intentional, see task notes):
//  - In-memory only for this session. No backend/db persistence —
//    the list resets on reload/restart.
//  - Capped to the last MAX_ENTRIES to bound memory.
//
// Self-subscribes to window.api.processes.onEvent / actions.onEvent /
// automations.onEvent / projmon.onGovernor (all confirmed present in
// preload/index.js) so the rest of the app doesn't need to wire call
// sites — but `logActivity()` is also exported for anything that wants
// to push an entry directly (e.g. a future feature with no event
// stream of its own).

const MAX_ENTRIES = 50

/** @type {{ id: number, title: string, text?: string, variant: 'info'|'warn', at: number }[]} */
const entries = []
let nextId = 1
let unreadCount = 0

/** @type {Set<() => void>} */
const listeners = new Set()

function notifyListeners() {
  for (const fn of listeners) fn()
}

/**
 * Pushes a new entry into the in-memory activity log and bumps the
 * unread badge. Mirrors showToast's options shape on purpose so any
 * code that already builds a toast payload can log the same thing with
 * minimal duplication.
 * @param {{ title: string, text?: string, variant?: 'info'|'warn' }} options
 */
export function logActivity({ title, text, variant = 'info' }) {
  entries.unshift({ id: nextId++, title, text, variant, at: Date.now() })
  if (entries.length > MAX_ENTRIES) entries.length = MAX_ENTRIES
  unreadCount += 1
  notifyListeners()
}

function relativeTime(at) {
  const diffMs = Date.now() - at
  const diffSec = Math.round(diffMs / 1000)
  if (diffSec < 5) return 'agora'
  if (diffSec < 60) return `há ${diffSec} s`
  const diffMin = Math.round(diffSec / 60)
  if (diffMin < 60) return `há ${diffMin} min`
  const diffHr = Math.round(diffMin / 60)
  if (diffHr < 24) return `há ${diffHr} h`
  const diffDay = Math.round(diffHr / 24)
  return `há ${diffDay} d`
}

const bellIcon = `<svg viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 10.5a6 6 0 1 1 12 0c0 4 1.5 5.5 1.5 5.5h-15S6 14.5 6 10.5Z"/><path d="M10 19.5a2 2 0 0 0 4 0"/></svg>`

function escapeHtml(value) {
  const div = document.createElement('div')
  div.textContent = value ?? ''
  return div.innerHTML
}

/**
 * Builds the bell trigger + dropdown panel. Caller mounts `trigger`
 * wherever makes sense (see component doc comment / final report for
 * the recommended spot); the dropdown panel is appended as a child of
 * a small wrapper so trigger+panel can be dropped in as a single unit.
 *
 * @returns {{ element: HTMLElement }} a single wrapper element
 *   containing the bell button and its dropdown; drop this anywhere in
 *   the DOM (it's `position: relative` so the dropdown anchors to it).
 */
export function createActivityPanel() {
  const wrapper = document.createElement('div')
  wrapper.className = 'activity-panel'

  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.className = 'activity-panel__trigger'
  trigger.setAttribute('aria-label', 'Atividade recente')
  trigger.setAttribute('aria-haspopup', 'true')
  trigger.setAttribute('aria-expanded', 'false')
  trigger.innerHTML = bellIcon

  const badge = document.createElement('span')
  badge.className = 'activity-panel__badge'
  badge.hidden = true
  trigger.appendChild(badge)

  const dropdown = document.createElement('div')
  dropdown.className = 'activity-panel__dropdown'
  dropdown.setAttribute('role', 'region')
  dropdown.setAttribute('aria-label', 'Histórico de atividade')
  dropdown.hidden = true

  const header = document.createElement('div')
  header.className = 'activity-panel__header'
  header.textContent = 'Atividade recente'
  dropdown.appendChild(header)

  const list = document.createElement('ul')
  list.className = 'activity-panel__list'
  dropdown.appendChild(list)

  const empty = document.createElement('div')
  empty.className = 'activity-panel__empty'
  empty.textContent = 'Nada por aqui ainda.'
  dropdown.appendChild(empty)

  wrapper.appendChild(trigger)
  wrapper.appendChild(dropdown)

  function renderBadge() {
    if (unreadCount > 0) {
      badge.hidden = false
      badge.textContent = unreadCount > 9 ? '9+' : String(unreadCount)
    } else {
      badge.hidden = true
      badge.textContent = ''
    }
  }

  function renderList() {
    list.replaceChildren()
    empty.hidden = entries.length > 0
    for (const entry of entries) {
      const item = document.createElement('li')
      item.className = `activity-panel__item activity-panel__item--${entry.variant}`

      const titleEl = document.createElement('div')
      titleEl.className = 'activity-panel__item-title'
      titleEl.textContent = entry.title
      item.appendChild(titleEl)

      if (entry.text) {
        const textEl = document.createElement('div')
        textEl.className = 'activity-panel__item-text'
        textEl.textContent = entry.text
        item.appendChild(textEl)
      }

      const timeEl = document.createElement('div')
      timeEl.className = 'activity-panel__item-time'
      timeEl.textContent = relativeTime(entry.at)
      item.appendChild(timeEl)

      list.appendChild(item)
    }
  }

  function render() {
    renderBadge()
    if (!dropdown.hidden) renderList()
  }

  listeners.add(render)

  let open = false
  // Keeps relative timestamps ("há 2 min") fresh while the panel is
  // open, without a timer running in the background the rest of the
  // time.
  let refreshTimer = null

  function openPanel() {
    if (open) return
    open = true
    dropdown.hidden = false
    trigger.setAttribute('aria-expanded', 'true')
    renderList()
    // Opening clears the unread badge — the user has now "seen" these.
    unreadCount = 0
    renderBadge()
    refreshTimer = setInterval(renderList, 30000)
    document.addEventListener('click', onOutsideClick, true)
    document.addEventListener('keydown', onKeydown, true)
  }

  function closePanel() {
    if (!open) return
    open = false
    dropdown.hidden = true
    trigger.setAttribute('aria-expanded', 'false')
    if (refreshTimer) {
      clearInterval(refreshTimer)
      refreshTimer = null
    }
    document.removeEventListener('click', onOutsideClick, true)
    document.removeEventListener('keydown', onKeydown, true)
  }

  function onOutsideClick(e) {
    if (!wrapper.contains(e.target)) closePanel()
  }

  function onKeydown(e) {
    if (e.key === 'Escape') {
      closePanel()
      trigger.focus()
    }
  }

  trigger.addEventListener('click', () => {
    if (open) closePanel()
    else openPanel()
  })

  renderBadge()

  return { element: wrapper }
}

// --- Self-subscription to existing event streams ----------------------
// Wired once per app lifetime (module-level guard), independent of how
// many times createActivityPanel() happens to be called/mounted, since
// the log itself is a module-level singleton shared by every panel
// instance.

let subscribed = false

// Name resolution: processes/actions/automations broadcast only ids
// (commandId/actionId/automationId/projectId), never a human-readable
// label — but showing "Comando #7 iniciado" defeats the whole point of
// this panel ("what is actually happening"), so we resolve ids to real
// names via the same data the command palette / project views already
// use, with a small lazy cache per id-space (refreshed once if an id
// is missing, matching the pattern in governor-controller.js).

/** @type {Map<number, {label: string, projectName: string|null}> | null} */
let commandCache = null
/** @type {Map<number, {label: string, projectName: string|null}> | null} */
let actionCache = null
/** @type {Map<number, string> | null} */
let automationCache = null
/** @type {Map<number, string> | null} */
let projectCache = null

async function rebuildTargetCaches() {
  try {
    const { commands, actions } = await window.api.automations.listTargets()
    commandCache = new Map(
      commands.map((c) => [c.targetId, { label: c.label, projectName: c.projectName ?? null }])
    )
    actionCache = new Map(
      actions.map((a) => [a.targetId, { label: a.label, projectName: a.projectName ?? null }])
    )
  } catch (err) {
    console.error('automations:listTargets failed (activity-panel)', err)
  }
}

async function resolveCommand(commandId) {
  if (!commandCache) await rebuildTargetCaches()
  if (!commandCache?.has(commandId)) await rebuildTargetCaches()
  return commandCache?.get(commandId) ?? null
}

async function resolveAction(actionId) {
  if (!actionCache) await rebuildTargetCaches()
  if (!actionCache?.has(actionId)) await rebuildTargetCaches()
  return actionCache?.get(actionId) ?? null
}

async function resolveAutomationName(automationId) {
  try {
    if (!automationCache || !automationCache.has(automationId)) {
      const list = await window.api.automations.list()
      automationCache = new Map(list.map((a) => [a.id, a.name]))
    }
    return automationCache.get(automationId) ?? `Automação #${automationId}`
  } catch (err) {
    console.error('automations:list failed (activity-panel)', err)
    return `Automação #${automationId}`
  }
}

async function resolveProjectName(projectId) {
  try {
    if (!projectCache || !projectCache.has(projectId)) {
      const projects = await window.api.projects.list()
      projectCache = new Map(projects.map((p) => [p.id, p.name]))
    }
    return projectCache.get(projectId) ?? `Projeto #${projectId}`
  } catch (err) {
    console.error('projects:list failed (activity-panel)', err)
    return `Projeto #${projectId}`
  }
}

/** "label" or "label · projectName" when the target belongs to a project. */
function withProject(label, projectName) {
  return projectName ? `${label} · ${projectName}` : label
}

async function describeProcessEvent(payload) {
  // `type: 'status'` is the authoritative lifecycle signal (starting/
  // running/error/exited); there's also a separate one-off `type:
  // 'exit'` emitted alongside the final 'status' — skip it here to
  // avoid double-logging the same exit.
  if (payload.type !== 'status') return null
  const cmd = await resolveCommand(payload.commandId)
  const name = withProject(cmd?.label ?? `Comando #${payload.commandId}`, cmd?.projectName)
  switch (payload.status) {
    case 'running':
      return { title: `${name} iniciado`, variant: 'info' }
    case 'exited':
      return {
        title: `${name} encerrado`,
        text: payload.exitCode ? `código ${payload.exitCode}` : undefined,
        variant: payload.exitCode || payload.unexpectedExit ? 'warn' : 'info'
      }
    case 'error':
      return { title: `Falha em ${name}`, text: payload.error, variant: 'warn' }
    default:
      return null
  }
}

async function describeActionEvent(payload) {
  if (payload.type !== 'status') return null
  const act = await resolveAction(payload.actionId)
  const name = withProject(act?.label ?? `Ação #${payload.actionId}`, act?.projectName)
  switch (payload.status) {
    case 'running':
      return { title: `${name} iniciada`, variant: 'info' }
    case 'exited':
      return {
        title: `${name} concluída`,
        text: payload.exitCode ? `código ${payload.exitCode}` : undefined,
        variant: payload.exitCode ? 'warn' : 'info'
      }
    case 'error':
      return { title: `Falha em ${name}`, text: payload.error, variant: 'warn' }
    default:
      return null
  }
}

async function describeAutomationEvent(payload) {
  const name = await resolveAutomationName(payload.automationId)
  switch (payload.type) {
    case 'fired':
      return { title: `Automação "${name}" disparada`, variant: 'info' }
    case 'skipped':
      return { title: `Automação "${name}" ignorada`, text: payload.reason, variant: 'info' }
    case 'error':
      return { title: `Erro na automação "${name}"`, text: payload.error, variant: 'warn' }
    default:
      return null
  }
}

async function describeGovernorEvent(payload) {
  const name = await resolveProjectName(payload.projectId)
  if (payload.type === 'action') {
    return { title: `"${name}" encerrado para liberar RAM`, variant: 'warn' }
  }
  if (payload.type === 'request') {
    return { title: `Gerenciador de RAM pede confirmação para encerrar "${name}"`, variant: 'warn' }
  }
  return null
}

/**
 * Subscribes the activity log to every event stream the preload bridge
 * already exposes (processes/actions/automations/projmon governor).
 * Safe to call multiple times — only the first call actually
 * subscribes. Call once at startup near the other `init*Controller()`
 * calls.
 */
export function initActivityLog() {
  if (subscribed) return
  subscribed = true

  window.api.processes?.onEvent(async (payload) => {
    const entry = await describeProcessEvent(payload)
    if (entry) logActivity(entry)
  })

  window.api.actions?.onEvent(async (payload) => {
    const entry = await describeActionEvent(payload)
    if (entry) logActivity(entry)
  })

  window.api.automations?.onEvent(async (payload) => {
    const entry = await describeAutomationEvent(payload)
    if (entry) logActivity(entry)
  })

  window.api.projmon?.onGovernor(async (payload) => {
    const entry = await describeGovernorEvent(payload)
    if (entry) logActivity(entry)
  })
}
