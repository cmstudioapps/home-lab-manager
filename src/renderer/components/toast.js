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
 * Aceita o objeto completo ou a forma curta que vários chamadores já
 * usam: showToast('Botão criado.', 'success'). Sem isso a string era
 * desestruturada como objeto e o toast saía com título vazio.
 * 'success' não tem estilo próprio — cai no visual 'info'.
 *
 * @param {{ title: string, text?: string, variant?: 'info'|'warn'|'success', durationMs?: number } | string} options
 * @param {'info'|'warn'|'success'} [variantArg] variante da forma curta
 */
export function showToast(options, variantArg) {
  const normalized = typeof options === 'string' ? { title: options, variant: variantArg } : (options ?? {})
  const { title, text, durationMs = 6000 } = normalized
  const variant = normalized.variant === 'warn' ? 'warn' : 'info'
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

  // Slide + fade in (mirrors the shell's `.content.is-entered`
  // pattern): starts via the base `.toast` rule in components.css
  // (opacity 0, translated), flips to `.is-entered` next frame so the
  // transition actually plays instead of popping in instantly.
  requestAnimationFrame(() => el.classList.add('is-entered'))

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

  let timer = null
  let dismissed = false
  function dismiss() {
    if (dismissed) return
    dismissed = true
    if (timer) clearTimeout(timer)
    el.classList.remove('is-entered')
    el.classList.add('toast--leaving')
    if (reduceMotion) {
      el.remove()
      return
    }
    const finish = () => el.remove()
    el.addEventListener('transitionend', finish, { once: true })
    setTimeout(finish, 220)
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
