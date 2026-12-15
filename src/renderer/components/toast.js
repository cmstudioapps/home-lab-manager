// Minimal toast notification — used by the global RAM governor
// controller (app.js) to announce 'action' events (a project was
// stopped to free RAM) without blocking the UI like a modal would.
// No existing toast component in the app yet; kept tiny and
// self-contained, same visual language as modal.js/status-pill.

let hostEl = null

function ensureHost() {
  if (hostEl && document.body.contains(hostEl)) return hostEl
  hostEl = document.createElement('div')
  hostEl.className = 'toast-host'
  document.body.appendChild(hostEl)
  return hostEl
}

/**
 * @param {{ title: string, text?: string, variant?: 'info'|'warn', durationMs?: number }} options
 */
export function showToast({ title, text, variant = 'info', durationMs = 6000 }) {
  const host = ensureHost()

  const el = document.createElement('div')
  el.className = `toast toast--${variant}`
  el.innerHTML = `
    <div class="toast__title">${escapeHtml(title)}</div>
    ${text ? `<div class="toast__text">${escapeHtml(text)}</div>` : ''}
  `

  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'toast__close'
  closeBtn.setAttribute('aria-label', 'Fechar')
  closeBtn.textContent = '×'
  el.appendChild(closeBtn)

  host.appendChild(el)

  let timer = null
  function dismiss() {
    if (timer) clearTimeout(timer)
    el.classList.add('toast--leaving')
    setTimeout(() => el.remove(), 200)
  }

  closeBtn.addEventListener('click', dismiss)
  timer = setTimeout(dismiss, durationMs)

  return { dismiss }
}

function escapeHtml(value) {
  const div = document.createElement('div')
  div.textContent = value ?? ''
  return div.innerHTML
}
