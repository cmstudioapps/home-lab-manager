// Theme toggle: a three-way segmented control (Light / Dark / Sistema)
// that calls window.api.theme.set(mode) and relies on the app-wide
// `theme:changed` subscription (wired in app.js) to actually repaint —
// this component only renders the control and reports user intent.

import { icon } from '../icons/icons.js'

const OPTIONS = [
  { mode: 'light', label: 'Claro', icon: icon('sun') },
  { mode: 'dark', label: 'Escuro', icon: icon('moon') },
  { mode: 'system', label: 'Sistema', icon: icon('system') }
]

/**
 * @param {{ currentMode: 'light'|'dark'|'system', onSelect: (mode: string) => void }} options
 * @returns {HTMLDivElement}
 */
export function createThemeToggle({ currentMode, onSelect }) {
  const el = document.createElement('div')
  el.className = 'theme-toggle'
  el.setAttribute('role', 'radiogroup')
  el.setAttribute('aria-label', 'Tema da aplicação')

  const buttons = []

  for (const option of OPTIONS) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'theme-toggle__option'
    btn.setAttribute('role', 'radio')
    btn.innerHTML = `<span class="nav-item__icon">${option.icon}</span><span>${option.label}</span>`

    btn.addEventListener('click', () => onSelect(option.mode))

    buttons.push({ mode: option.mode, element: btn })
    el.appendChild(btn)
  }

  function syncSelection(mode) {
    for (const b of buttons) {
      const isSelected = b.mode === mode
      b.element.classList.toggle('is-selected', isSelected)
      b.element.setAttribute('aria-checked', String(isSelected))
    }
  }
  syncSelection(currentMode)

  // Expose an update method so the caller can re-sync selection if the
  // theme changes from elsewhere (e.g. restored on load).
  el.updateSelected = syncSelection

  return el
}
