// Project gallery card: visual identity, tech/port badges, a real
// status pill (persisted field, defaults to "stopped"), and the three
// functional actions for this stage (Abrir pasta / Editar / Remover).
// No start/stop/restart controls — that's Stage 4.

import { icon } from '../icons/icons.js'

const STATUS_LABEL = {
  stopped: 'Parado',
  running: 'Executando',
  error: 'Erro'
}

/**
 * @param {{
 *   project: { id:number, name:string, directory:string, icon:string|null, color:string|null, tech:string|null, port:number|null, status:string },
 *   onOpen: (project) => void,
 *   onOpenFolder: (project) => void,
 *   onEdit: (project) => void,
 *   onDelete: (project) => void
 * }} options
 */
export function createProjectCard({ project, liveStatus, tunnelState, onOpen, onOpenFolder, onEdit, onDelete }) {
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

  const dirEl = document.createElement('div')
  dirEl.className = 'project-card__dir'
  dirEl.textContent = project.directory
  dirEl.title = project.directory
  identity.appendChild(dirEl)

  top.appendChild(identity)
  el.appendChild(top)

  const meta = document.createElement('div')
  meta.className = 'project-card__meta'

  const statusPill = document.createElement('span')
  statusPill.className = `project-status project-status--${status}`
  statusPill.innerHTML = `<span class="project-status__dot"></span>${STATUS_LABEL[status] ?? status}`
  meta.appendChild(statusPill)

  if (project.tech) {
    const techBadge = document.createElement('span')
    techBadge.className = 'project-card__badge'
    techBadge.textContent = project.tech
    meta.appendChild(techBadge)
  }

  if (project.port) {
    const portBadge = document.createElement('span')
    portBadge.className = 'project-card__badge'
    portBadge.textContent = `:${project.port}`
    meta.appendChild(portBadge)
  }

  el.appendChild(meta)

  if (tunnelState?.status === 'online' && tunnelState.url) {
    const online = document.createElement('div')
    online.className = 'section-hint'
    online.textContent = `🌐 No ar em ${tunnelState.url.replace(/^https:\/\//, '')}`
    el.appendChild(online)
  }

  const actions = document.createElement('div')
  actions.className = 'project-card__actions'

  const openFolderBtn = document.createElement('button')
  openFolderBtn.type = 'button'
  openFolderBtn.className = 'btn btn--ghost'
  openFolderBtn.innerHTML = `${icon('folder')}<span>Abrir pasta</span>`
  openFolderBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    onOpenFolder(project)
  })
  actions.appendChild(openFolderBtn)

  const editBtn = document.createElement('button')
  editBtn.type = 'button'
  editBtn.className = 'btn btn--ghost'
  editBtn.innerHTML = `${icon('pencil')}<span>Editar</span>`
  editBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    onEdit(project)
  })
  actions.appendChild(editBtn)

  const deleteBtn = document.createElement('button')
  deleteBtn.type = 'button'
  deleteBtn.className = 'btn btn--ghost'
  deleteBtn.innerHTML = `${icon('trash')}<span>Remover</span>`
  deleteBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    onDelete(project)
  })
  actions.appendChild(deleteBtn)

  el.appendChild(actions)

  el.addEventListener('click', () => onOpen(project))

  return el
}

// Atualiza a pill de status de um card ja renderizado (status ao vivo).
export function setProjectCardStatus(cardEl, status) {
  const pill = cardEl.querySelector(".project-status")
  if (!pill) return
  pill.className = `project-status project-status--${status}`
  pill.innerHTML = `<span class="project-status__dot"></span>${STATUS_LABEL[status] ?? status}`
}
