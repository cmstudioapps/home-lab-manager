// App entry point: builds the shell (sidebar + content area), wires a
// minimal in-memory hash router, and bootstraps the theme pipeline via
// window.api (exposed by the preload script — no Node/ipcRenderer here).

import { icon } from './icons/icons.js'
import appIconUrl from './assets/icon.png'
import { renderEmptyStateView } from './views/empty-state-view.js'
import { renderSettingsView } from './views/settings-view.js'
import { renderProjectsView } from './views/projects-view.js'
import { renderProjectDetailView } from './views/project-detail-view.js'
import { renderTerminalView } from './views/terminal-view.js'
import { renderMonitorView } from './views/monitor-view.js'
import { initGovernorController } from './governor-controller.js'

const ROUTES = [
  { id: 'projects', label: 'Projetos', icon: 'projects' },
  { id: 'terminal', label: 'Terminal', icon: 'terminal' },
  { id: 'monitor', label: 'Monitor', icon: 'monitor' },
  { id: 'settings', label: 'Ajustes', icon: 'settings' }
]

// All routes now have real views; this map only backs a defensive
// empty-state fallback for any unknown route.
const VIEW_META = {}

const DEFAULT_ROUTE = 'projects'

/** Application state kept in memory (no external state library needed). */
const state = {
  route: getRouteFromHash() ?? DEFAULT_ROUTE,
  theme: { mode: 'system', resolved: 'light' },
  /** @type {object|null} currently open project in the detail view, or null for the gallery */
  selectedProject: null
}

function getRouteFromHash() {
  const hash = window.location.hash.replace('#/', '').trim()
  return ROUTES.some((r) => r.id === hash) ? hash : null
}

function setRoute(routeId) {
  state.route = routeId
  if (routeId !== 'projects') state.selectedProject = null
  window.location.hash = `#/${routeId}`
  render()
}

async function openProjectDetail(project) {
  state.selectedProject = project
  render()
}

function backToProjectsGallery() {
  state.selectedProject = null
  render()
}

window.addEventListener('hashchange', () => {
  const next = getRouteFromHash()
  if (next && next !== state.route) {
    state.route = next
    render()
  }
})

/** Applies the current theme mode to the document so CSS tokens react. */
function applyThemeToDom(mode) {
  document.body.setAttribute('data-theme', mode)
}

async function handleThemeSelect(mode) {
  try {
    const result = await window.api.theme.set(mode)
    state.theme = result
    applyThemeToDom(result.mode)
    render()
  } catch (err) {
    console.error('Failed to set theme:', err)
  }
}

function buildSidebar() {
  const sidebar = document.createElement('aside')
  sidebar.className = 'sidebar'

  const brand = document.createElement('div')
  brand.className = 'sidebar__brand'
  brand.innerHTML = `
    <img class="sidebar__brand-mark" src="${appIconUrl}" alt="Home Lab" />
    <span class="sidebar__brand-name">Home Lab</span>
  `
  sidebar.appendChild(brand)

  const nav = document.createElement('nav')
  nav.className = 'sidebar__nav'

  for (const route of ROUTES) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'nav-item' + (state.route === route.id ? ' is-active' : '')
    btn.innerHTML = `
      <span class="nav-item__icon">${icon(route.icon)}</span>
      <span class="nav-item__label">${route.label}</span>
    `
    btn.addEventListener('click', () => setRoute(route.id))
    nav.appendChild(btn)
  }

  sidebar.appendChild(nav)

  const footer = document.createElement('div')
  footer.className = 'sidebar__footer'
  footer.innerHTML = `<span class="status-pill"><span class="status-pill__dot"></span>v0.1.0</span>`
  sidebar.appendChild(footer)

  return sidebar
}

function buildContent() {
  const content = document.createElement('main')
  content.className = 'content'

  // The terminal view manages its own full-bleed, resizable layout
  // (xterm + fit addon need a real pixel-sized container, not the
  // centered/max-width prose column every other view uses) so it skips
  // the shared `.content__inner` wrapper and scroll region entirely.
  if (state.route === 'terminal') {
    content.classList.add('content--flush')
    content.appendChild(renderTerminalView({ theme: state.theme }))
    return content
  }

  const inner = document.createElement('div')
  inner.className = 'content__inner'

  if (state.route === 'settings') {
    const { element } = renderSettingsView({
      themeState: state.theme,
      onThemeSelect: handleThemeSelect
    })
    inner.appendChild(element)
  } else if (state.route === 'projects') {
    if (state.selectedProject) {
      inner.appendChild(
        renderProjectDetailView({
          project: state.selectedProject,
          onBack: backToProjectsGallery
        })
      )
    } else {
      inner.appendChild(
        renderProjectsView({
          onOpenProject: openProjectDetail,
          onChanged: () => {}
        })
      )
    }
  } else if (state.route === 'monitor') {
    inner.appendChild(renderMonitorView())
  } else {
    const meta = VIEW_META[state.route] ?? { title: state.route, description: '', stage: 10 }
    inner.appendChild(
      renderEmptyStateView({
        title: meta.title,
        description: meta.description,
        stage: meta.stage,
        iconName: ROUTES.find((r) => r.id === state.route)?.icon ?? 'projects'
      })
    )
  }

  content.appendChild(inner)
  return content
}

function render() {
  const app = document.getElementById('app')
  app.replaceChildren(buildSidebar(), buildContent())
}

async function bootstrap() {
  // Make sure the URL hash reflects the initial route.
  if (!getRouteFromHash()) {
    window.location.hash = `#/${state.route}`
  }

  // Prove the IPC pipe end-to-end.
  try {
    const pong = await window.api.app.ping()
    console.log('[app:ping]', pong)
  } catch (err) {
    console.error('app:ping failed', err)
  }

  // Load persisted theme preference and apply it before first render.
  try {
    state.theme = await window.api.theme.get()
  } catch (err) {
    console.error('theme:get failed', err)
  }
  applyThemeToDom(state.theme.mode)

  // Keep in sync with OS-level theme changes / changes from other windows.
  window.api.theme.onChange((payload) => {
    state.theme = { ...state.theme, resolved: payload.resolved, mode: payload.mode }
    if (state.route === 'settings') render()
  })

  render()

  // Global, route-independent: survives route changes because it's
  // wired once here at bootstrap, not inside any view. Shows the
  // ask-mode permission dialog and the auto-mode/approved toast
  // regardless of which screen the user is currently looking at.
  initGovernorController()
}

bootstrap()
