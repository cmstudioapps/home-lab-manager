// Project gallery card: visual identity, tech/port badges, a real
// status pill (persisted field, defaults to "stopped"), the three
// functional actions for this stage (Abrir pasta / Editar / Remover),
// and — the big usability win — inline run controls so starting or
// stopping a project's server never requires opening the project
// detail view first:
//   - exactly one enabled command  -> a direct Iniciar/Parar primary
//     button (toggles with current state) + a small Reiniciar icon
//     button while running.
//   - more than one enabled command -> primary Iniciar/Parar for the
//     principal (first enabled) command only + an "Um só" menu to
//     start/stop each other command individually. Never start all.
//   - zero enabled commands -> no run control at all (no dead button),
//     just a subtle hint on hover/focus pointing at "Editar".
//
// Commands + per-command live status are supplied by the caller
// (projects-view.js already fetches `commands.list` + `processes.
// listStatuses` for the whole gallery) — this module never performs
// its own IPC call, so opening/closing many cards never multiplies
// roundtrips.

import { icon } from '../icons/icons.js'
import { createRunOriginLine } from './run-origin.js'

const STATUS_LABEL = {
  stopped: 'Parado',
  running: 'Executando',
  error: 'Erro'
}

const PROCESS_STATUS_LABEL = {
  stopped: 'Parado',
  starting: 'Iniciando…',
  running: 'Executando',
  exited: 'Encerrado',
  error: 'Erro'
}

function isRunningStatus(status) {
  return status === 'running' || status === 'starting'
}

function hora(iso) {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}

/**
 * Plain-language state sentence for the card, so nobody has to decode
 * status pills: "No ar desde 07:02", "Parado", "Caiu às 07:15".
 * Derived from the enabled commands' live process info.
 */
export function fraseDeEstado(commands, processInfoByCommand) {
  const infos = commands.filter((c) => c.enabled).map((c) => processInfoByCommand.get(c.id)).filter(Boolean)
  const running = infos.filter((i) => isRunningStatus(i.status))
  if (running.length > 0) {
    const desde = hora(running.map((i) => i.startedAt).filter(Boolean).sort()[0])
    return desde ? `No ar desde ${desde}` : 'No ar'
  }
  const caiu = infos.find((i) => i.unexpectedExit && i.exitedAt)
  if (caiu) return `Caiu às ${hora(caiu.exitedAt)}`
  if (infos.some((i) => i.status === 'error')) return 'Com erro — abra o projeto para ver'
  return 'Parado'
}

/**
 * @param {{
 *   project: { id:number, name:string, directory:string, icon:string|null, color:string|null, tech:string|null, port:number|null, status:string },
 *   liveStatus?: string,
 *   commands?: object[],
 *   processStatusByCommand?: Map<number, string>,
 *   processInfoByCommand?: Map<number, object>,
 *   onOpen: (project) => void,
 *   onOpenFolder: (project) => void,
 *   onEdit: (project) => void,
 *   onDelete: (project) => void,
 *   onStartCommand?: (project, command, cardEl) => void,
 *   onStopCommand?: (project, command, cardEl) => void,
 *   onRestartCommand?: (project, command, cardEl) => void
 * }} options
 */
export function createProjectCard({
  project,
  liveStatus,
  commands = [],
  processStatusByCommand = new Map(),
  processInfoByCommand = new Map(),
  onOpen,
  onOpenFolder,
  onEdit,
  onDelete,
  onStartCommand,
  onStopCommand,
  onRestartCommand
}) {
  const el = document.createElement('div')
  el.className = 'card card--interactive project-card'
  el.dataset.projectId = String(project.id)
  const status = liveStatus ?? project.status

  const top = document.createElement('div')
  top.className = 'project-card__top'

  const iconEl = document.createElement('div')
  iconEl.className = 'project-card__icon'
  iconEl.style.background = project.color || 'var(--color-accent)'
  iconEl.textContent = project.icon || project.name.charAt(0).toUpperCase()
  top.appendChild(iconEl)

  const identity = document.createElement('div')
  identity.className = 'project-card__identity'
  const nameEl = document.createElement('div')
  nameEl.className = 'project-card__name'
  nameEl.textContent = project.name
  identity.appendChild(nameEl)
  top.appendChild(identity)

  // Ações raras (pasta/editar/remover) atrás do ⋯ — o card responde só
  // "está no ar?" e oferece um botão. Nada de caminho/badge técnico aqui;
  // isso mora dentro do projeto.
  const menuWrap = document.createElement('div')
  menuWrap.className = 'project-card__menu-wrap'
  const menuBtn = document.createElement('button')
  menuBtn.type = 'button'
  menuBtn.className = 'icon-btn project-card__menu-btn'
  menuBtn.textContent = '⋯'
  menuBtn.setAttribute('aria-label', `Mais ações de ${project.name}`)
  menuBtn.setAttribute('aria-haspopup', 'true')
  menuBtn.setAttribute('aria-expanded', 'false')
  const menu = document.createElement('div')
  menu.className = 'project-card__run-menu-list project-card__menu-list'
  menu.hidden = true
  for (const [label, fn] of [['Abrir pasta…', onOpenFolder], ['Editar', onEdit], ['Remover', onDelete]]) {
    const item = document.createElement('button')
    item.type = 'button'
    item.className = 'project-card__run-menu-item'
    item.textContent = label
    item.addEventListener('click', (e) => { e.stopPropagation(); closeMenu(); fn(project) })
    menu.appendChild(item)
  }
  function closeMenu() {
    menu.hidden = true
    menuBtn.setAttribute('aria-expanded', 'false')
    document.removeEventListener('click', onDoc, true)
  }
  function onDoc(e) { if (!menuWrap.contains(e.target)) closeMenu() }
  menuBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    if (menu.hidden) {
      menu.hidden = false
      menuBtn.setAttribute('aria-expanded', 'true')
      document.addEventListener('click', onDoc, true)
    } else closeMenu()
  })
  menuWrap.append(menuBtn, menu)
  top.appendChild(menuWrap)
  el.appendChild(top)

  el.classList.add(`project-card--${status}`)
  const frase = document.createElement('div')
  frase.className = `project-card__frase project-card__frase--${status}`
  frase.innerHTML = `<span class="project-card__dot"></span><span></span>`
  frase.querySelector('span:last-child').textContent = fraseDeEstado(commands, processInfoByCommand)
  el.appendChild(frase)
  // De onde roda: pasta original ou cópia isolada, sem precisar abrir.
  el.appendChild(createRunOriginLine(project, status === 'running'))

  // ---- Inline run controls -------------------------------------------
  const enabledCommands = commands.filter((c) => c.enabled)

  if (enabledCommands.length > 0) {
    const runRow = document.createElement('div')
    runRow.className = 'project-card__run'

    if (enabledCommands.length === 1) {
      const cmd = enabledCommands[0]
      runRow.appendChild(
        createSingleRunControl({
          project,
          cmd,
          processStatusByCommand,
          onStartCommand,
          onStopCommand,
          onRestartCommand,
          cardEl: el
        })
      )
    } else {
      runRow.appendChild(
        createRunMenu({
          project,
          commands: enabledCommands,
          processStatusByCommand,
          onStartCommand,
          onStopCommand,
          cardEl: el
        })
      )
    }

    el.appendChild(runRow)
  } else {
    el.classList.add('project-card--no-runnable')
    const hint = document.createElement('div')
    hint.className = 'project-card__no-command'
    hint.textContent = 'Sem comando configurado — abra o projeto para criar um.'
    el.appendChild(hint)
  }

  const openHint = document.createElement('div')
  openHint.className = 'project-card__open-hint'
  openHint.innerHTML = `<span>Abrir projeto</span>${icon('chevronRight')}`
  el.appendChild(openHint)

  el.addEventListener('click', () => onOpen(project))

  return el
}

/**
 * Single-command case: a primary Iniciar/Parar toggle + a secondary
 * Reiniciar icon button shown only while running. Gives immediate
 * optimistic feedback (a transient "Iniciando…"/"Parando…" state) the
 * instant the user clicks, rather than waiting for the real
 * `processes:event`/listStatuses confirmation — setProjectCardRunState
 * (called from projects-view.js once the live status refresh resolves)
 * reconciles it with the real status afterwards.
 */
function createSingleRunControl({ project, cmd, processStatusByCommand, onStartCommand, onStopCommand, onRestartCommand, cardEl }) {
  const wrap = document.createElement('div')
  wrap.className = 'project-card__run-single'
  wrap.dataset.commandId = String(cmd.id)

  const procStatus = processStatusByCommand.get(cmd.id) ?? 'stopped'
  const running = isRunningStatus(procStatus)

  const toggleBtn = document.createElement('button')
  toggleBtn.type = 'button'
  toggleBtn.className = 'btn btn--primary project-card__run-toggle'
  syncToggleButton(toggleBtn, procStatus)
  toggleBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    if (toggleBtn.disabled) return
    if (isRunningStatus(procStatus)) {
      setProjectCardRunState(cardEl, cmd.id, 'stopping')
      onStopCommand?.(project, cmd, cardEl)
    } else {
      setProjectCardRunState(cardEl, cmd.id, 'starting')
      onStartCommand?.(project, cmd, cardEl)
    }
  })
  wrap.appendChild(toggleBtn)

  const restartBtn = document.createElement('button')
  restartBtn.type = 'button'
  restartBtn.className = 'icon-btn project-card__run-restart'
  restartBtn.innerHTML = icon('refreshCw')
  restartBtn.setAttribute('aria-label', 'Reiniciar')
  restartBtn.title = 'Reiniciar'
  restartBtn.hidden = !running
  restartBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    if (restartBtn.disabled) return
    setProjectCardRunState(cardEl, cmd.id, 'starting')
    onRestartCommand?.(project, cmd, cardEl)
  })
  wrap.appendChild(restartBtn)

  return wrap
}

function syncToggleButton(toggleBtn, procStatus) {
  const running = isRunningStatus(procStatus)
  const transient = procStatus === 'starting' || procStatus === 'stopping'
  toggleBtn.disabled = transient
  toggleBtn.classList.toggle('is-transient', transient)
  const label = toggleBtn.querySelector('span') || document.createElement('span')
  label.textContent =
    procStatus === 'starting' ? 'Iniciando…' : procStatus === 'stopping' ? 'Parando…' : running ? 'Parar' : 'Iniciar'
  toggleBtn.innerHTML = ''
  const iconWrap = document.createElement('span')
  iconWrap.className = 'project-card__run-toggle-icon'
  iconWrap.innerHTML = running ? icon('stopCircle') : icon('play')
  toggleBtn.appendChild(iconWrap)
  toggleBtn.appendChild(label)
  toggleBtn.classList.toggle('btn--primary', !running)
  toggleBtn.classList.toggle('btn--secondary', running)
}

/**
 * Multi-command case: compact "Executar ▾" control with a small menu
 * listing every enabled command so the user can start any one directly
 * from the card, without opening the project.
 */
function createRunMenu({ project, commands, processStatusByCommand, onStartCommand, onStopCommand, cardEl }) {
  const wrap = document.createElement('div')
  wrap.className = 'project-card__run-menu'

  // Primary button controls ONLY the principal command (the first
  // enabled one). Starting a project must never silently start every
  // enabled command (tunnel, watcher, second server...) — the others
  // start/stop individually through the "Um só" menu below.
  const principal = commands[0]
  const principalStatus = processStatusByCommand.get(principal.id) ?? 'stopped'
  const principalRunning = isRunningStatus(principalStatus)

  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = `btn ${principalRunning ? 'btn--secondary' : 'btn--primary'} project-card__run-toggle`
  toggle.title = principal.label
  toggle.innerHTML = `<span class="project-card__run-toggle-icon">${icon(principalRunning ? 'stopCircle' : 'play')}</span><span>${principalRunning ? 'Parar' : 'Iniciar'}</span>`
  toggle.addEventListener('click', (e) => {
    e.stopPropagation()
    if (toggle.disabled) return
    // Transient disabled state: the grid re-renders on process events
    // and the flipped button must not catch a second click meant for
    // the old label (Parar -> Iniciar under the same cursor).
    toggle.disabled = true
    toggle.querySelector('span:last-child').textContent = principalRunning ? 'Parando…' : 'Iniciando…'
    if (principalRunning) onStopCommand?.(project, principal, cardEl)
    else onStartCommand?.(project, principal, cardEl)
  })
  wrap.appendChild(toggle)

  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.className = 'btn btn--ghost project-card__run-menu-trigger'
  trigger.innerHTML = `<span>Um só</span>${icon('chevronDown')}`
  trigger.setAttribute('aria-haspopup', 'true')
  trigger.setAttribute('aria-expanded', 'false')
  wrap.appendChild(trigger)

  const menu = document.createElement('div')
  menu.className = 'project-card__run-menu-list'
  menu.hidden = true

  for (const cmd of commands) {
    const procStatus = processStatusByCommand.get(cmd.id) ?? 'stopped'
    const item = document.createElement('button')
    item.type = 'button'
    item.className = 'project-card__run-menu-item'
    item.dataset.commandId = String(cmd.id)

    const label = document.createElement('span')
    label.className = 'project-card__run-menu-item-label'
    label.textContent = cmd.label
    item.appendChild(label)

    const pill = document.createElement('span')
    pill.className = `process-status process-status--${procStatus} project-card__run-menu-item-status`
    pill.innerHTML = `<span class="process-status__dot"></span>${PROCESS_STATUS_LABEL[procStatus] ?? procStatus}`
    item.appendChild(pill)

    item.title = isRunningStatus(procStatus) ? `Parar ${cmd.label}` : `Iniciar ${cmd.label}`
    item.addEventListener('click', (e) => {
      e.stopPropagation()
      closeMenu()
      if (isRunningStatus(procStatus)) onStopCommand?.(project, cmd, cardEl)
      else onStartCommand?.(project, cmd, cardEl)
    })
    menu.appendChild(item)
  }

  wrap.appendChild(menu)

  function openMenu() {
    menu.hidden = false
    trigger.setAttribute('aria-expanded', 'true')
    document.addEventListener('click', onDocClick, true)
    document.addEventListener('keydown', onKeydown, true)
  }

  function closeMenu() {
    menu.hidden = true
    trigger.setAttribute('aria-expanded', 'false')
    document.removeEventListener('click', onDocClick, true)
    document.removeEventListener('keydown', onKeydown, true)
  }

  function onDocClick(e) {
    if (!wrap.contains(e.target)) closeMenu()
  }

  function onKeydown(e) {
    if (e.key === 'Escape') closeMenu()
  }

  trigger.addEventListener('click', (e) => {
    e.stopPropagation()
    if (menu.hidden) openMenu()
    else closeMenu()
  })

  return wrap
}

// Atualiza a pill de status de um card ja renderizado (status ao vivo).
export function setProjectCardStatus(cardEl, status) {
  const pill = cardEl.querySelector('.project-status')
  if (!pill) return
  pill.className = `project-status project-status--${status}`
  pill.innerHTML = `<span class="project-status__dot"></span>${STATUS_LABEL[status] ?? status}`
}

/**
 * Sets a transient optimistic run-state ('starting'/'stopping') on a
 * card's single-command toggle immediately after a click, before the
 * real confirmation arrives via `processes:event`/listStatuses. Safe to
 * call with any commandId — no-ops if the card isn't currently showing
 * that single-command control (e.g. the multi-command menu case, where
 * the per-item status pill is simply re-rendered on the next refresh
 * tick instead).
 */
export function setProjectCardRunState(cardEl, commandId, transientStatus) {
  const single = cardEl.querySelector('.project-card__run-single')
  if (!single || single.dataset.commandId !== String(commandId)) return
  const toggleBtn = single.querySelector('.project-card__run-toggle')
  if (toggleBtn) syncToggleButton(toggleBtn, transientStatus)
}
