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
import { initCommandPalette } from './components/command-palette.js'
import { createTitlebar } from './components/titlebar.js'
import { showToast } from './components/toast.js'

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
  selectedProject: null,
  // Modo avançado (Ajustes): terminal/JSON/SQLite só aparecem com ele
  // ligado. Nada é removido — é só esconder o técnico da tela principal.
  advancedMode: false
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

/** Opens a project detail from anywhere (e.g. the command palette),
 * switching to the Projetos route first so the detail actually shows. */
function openProjectFromAnywhere(project) {
  state.route = 'projects'
  state.selectedProject = project
  window.location.hash = '#/projects'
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
    if (route.id === 'terminal' && !state.advancedMode) continue
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.dataset.route = route.id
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
  footer.innerHTML = `
    <button type="button" class="running-pill" data-count="0" title="Projetos em execução">
      <span class="running-pill__dot"></span>
      <span class="running-pill__text">Nada em execução</span>
    </button>
    <span class="status-pill status-pill--muted">v0.1.3</span>
  `
  footer.querySelector('.running-pill').addEventListener('click', () => setRoute('projects'))
  sidebar.appendChild(footer)

  return sidebar
}

/** Refreshes the sidebar "N em execução" indicator from live process
 * state, so the user always knows what's running without hunting. */
async function refreshRunningIndicator() {
  if (!sidebarEl) return
  const pill = sidebarEl.querySelector('.running-pill')
  if (!pill) return
  let count = 0
  try {
    const statuses = await window.api.processes.listStatuses()
    count = (statuses || []).filter((s) => s.status === 'running').length
  } catch {
    /* ignore — leave at previous value */
    return
  }
  pill.dataset.count = String(count)
  pill.classList.toggle('is-active', count > 0)
  const text = pill.querySelector('.running-pill__text')
  if (text) text.textContent = count === 0 ? 'Nada em execução' : `${count} em execução`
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
      onThemeSelect: handleThemeSelect,
      onUxChanged: (ux) => {
        state.advancedMode = ux.advancedMode
        if (!ux.advancedMode && state.route === 'terminal') state.route = 'projects'
        sidebarEl?.remove(); sidebarEl = null
        render()
      }
    })
    inner.appendChild(element)
  } else if (state.route === 'projects') {
    if (state.selectedProject) {
      inner.appendChild(
        renderProjectDetailView({
          project: state.selectedProject,
          onBack: backToProjectsGallery,
          advancedMode: state.advancedMode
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

/** The sidebar and the custom title bar are built once and kept
 * mounted; navigation only toggles the active nav item / refreshes the
 * title bar's context label instead of rebuilding them. This stops the
 * sidebar (and the brand icon) from flashing/reloading on every route
 * change. */
let sidebarEl = null
let shellEl = null
let titlebarCtl = null

function updateSidebarActive() {
  if (!sidebarEl) return
  for (const btn of sidebarEl.querySelectorAll('.nav-item')) {
    btn.classList.toggle('is-active', btn.dataset.route === state.route)
  }
}

/** Current screen's label for the title bar's context text — the
 * project name when inside a project's detail view, else the route's
 * sidebar label. */
function currentRouteLabel() {
  if (state.route === 'projects' && state.selectedProject) return state.selectedProject.name
  return ROUTES.find((r) => r.id === state.route)?.label ?? ''
}

function render() {
  const app = document.getElementById('app')

  if (!titlebarCtl) {
    titlebarCtl = createTitlebar({ routeLabel: currentRouteLabel })
    app.appendChild(titlebarCtl.element)
  }
  if (!shellEl) {
    shellEl = document.createElement('div')
    shellEl.className = 'app-shell'
    app.appendChild(shellEl)
  }
  titlebarCtl.refreshContext()

  if (!sidebarEl) {
    sidebarEl = buildSidebar()
    shellEl.appendChild(sidebarEl)
  }
  updateSidebarActive()

  // Swap only the content area. Removing the old `.content` node from the
  // DOM is what triggers each view's MutationObserver-based teardown
  // (terminal PTYs, sqlite handles, live subscriptions), so order matters:
  // build the new content first (which also runs the previous project
  // detail's cleanup), then remove the old node, then mount + animate in.
  const newContent = buildContent()
  const oldContent = shellEl.querySelector('.content')
  if (oldContent) oldContent.remove()
  shellEl.appendChild(newContent)

  // Subtle enter transition (fade + slight rise). CSS honors
  // prefers-reduced-motion and simply shows it instantly there.
  requestAnimationFrame(() => newContent.classList.add('is-entered'))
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

  try {
    const ux = await window.api.ux.get()
    state.advancedMode = ux.advancedMode
    if (!ux.advancedMode && state.route === 'terminal') state.route = 'projects'
  } catch (err) {
    console.error('ux:get failed', err)
  }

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

  // Global command palette (⌘K) + keyboard shortcuts, available on every
  // screen. Lets the user navigate, open projects, and run commands/
  // actions without hunting through the UI.
  initCommandPalette({
    routes: ROUTES,
    setRoute,
    openProject: openProjectFromAnywhere
  })

  // Keep the sidebar "em execução" indicator live.
  refreshRunningIndicator()
  window.api.processes.onEvent((payload) => {
    refreshRunningIndicator()
    if (payload?.type === 'watchdog' && payload.state === 'restarting') {
      showToast({ title: 'Um servidor caiu', text: `Religando sozinho (tentativa ${payload.attempt} de 3)…`, variant: 'warn' })
    }
    if (payload?.type === 'watchdog' && payload.state === 'gave-up') {
      showToast({ title: 'Servidor não religou', text: 'Tentei 3 vezes e ele continua caindo. Abra o projeto para ver o erro.', variant: 'warn' })
    }
  })
}

bootstrap()
