// Custom title bar for the frameless window (`frame: false` in
// main/index.js). Replaces the OS's generic chrome — which duplicated
// the sidebar's "Home Lab" brand and looked inconsistent with the rest
// of the design system — with a slim, branded, theme-matched bar.
// Window control clicks go through `window.api.window.*` (IPC), never
// a raw Node/Electron API — the renderer stays sandboxed.

import { createActivityPanel, initActivityLog } from './activity-panel.js'

function controlIcon(name) {
  const paths = {
    minimize: '<path d="M4 12h16" stroke-linecap="round"/>',
    maximize:
      '<rect x="5" y="5" width="14" height="14" rx="1.5" fill="none" stroke-width="1.6"/>',
    restore:
      '<path d="M8 8h11v11H8z" fill="none" stroke-width="1.6"/><path d="M5 5h11v3M5 5v11h3" fill="none" stroke-width="1.6"/>',
    close: '<path d="M6 6l12 12M18 6L6 18" stroke-linecap="round"/>'
  }
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">${paths[name]}</svg>`
}

/**
 * @param {{ routeLabel: () => string }} options - a getter for the
 *   current route's label, shown as light context text.
 */
export function createTitlebar({ routeLabel }) {
  const bar = document.createElement('div')
  bar.className = 'titlebar'
  bar.innerHTML = `
    <div class="titlebar__drag">
      <span class="titlebar__context"></span>
    </div>
    <div class="titlebar__activity"></div>
    <div class="titlebar__controls">
      <button type="button" class="titlebar__btn" data-action="minimize" aria-label="Minimizar">
        ${controlIcon('minimize')}
      </button>
      <button type="button" class="titlebar__btn" data-action="maximize" aria-label="Maximizar">
        ${controlIcon('maximize')}
      </button>
      <button type="button" class="titlebar__btn titlebar__btn--close" data-action="close" aria-label="Fechar">
        ${controlIcon('close')}
      </button>
    </div>
  `

  // Activity (notification history) bell sits between the draggable
  // context label and the window controls — both of those stay
  // draggable, this slot is explicitly no-drag (see titlebar.css).
  initActivityLog()
  const { element: activityEl } = createActivityPanel()
  bar.querySelector('.titlebar__activity').appendChild(activityEl)

  const contextEl = bar.querySelector('.titlebar__context')
  const maximizeBtn = bar.querySelector('[data-action="maximize"]')

  function refreshContext() {
    contextEl.textContent = routeLabel()
  }

  bar.querySelector('[data-action="minimize"]').addEventListener('click', () => {
    window.api.window.minimize()
  })
  maximizeBtn.addEventListener('click', () => {
    window.api.window.toggleMaximize()
  })
  bar.querySelector('[data-action="close"]').addEventListener('click', () => {
    window.api.window.close()
  })
  bar.querySelector('.titlebar__drag').addEventListener('dblclick', () => {
    window.api.window.toggleMaximize()
  })

  function applyMaximized(maximized) {
    maximizeBtn.innerHTML = controlIcon(maximized ? 'restore' : 'maximize')
    maximizeBtn.setAttribute('aria-label', maximized ? 'Restaurar' : 'Maximizar')
  }

  window.api.window
    .isMaximized()
    .then(applyMaximized)
    .catch(() => {})
  window.api.window.onMaximizedChange(applyMaximized)

  refreshContext()

  return { element: bar, refreshContext }
}
