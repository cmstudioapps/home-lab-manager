// Minimal modal/dialog overlay component. Returns the mounted element;
// caller is responsible for appending it to the DOM and removing it.

// Selector covering the elements a user can Tab to, used both for the
// focus trap and for finding a default focus target on open. Mirrors
// the common "focusable" list — good enough for our own markup, which
// never relies on more exotic focusable constructs (audio/video
// controls, contenteditable, etc).
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(',')

// Gives each modal's title a unique id for aria-labelledby.
let titleSeq = 0

/**
 * @param {{ title: string, onClose: () => void, children: Node[], initialFocus?: HTMLElement }} options
 * @returns {{ element: HTMLElement, close: () => void }}
 */
export function createModal({ title, onClose, children = [], initialFocus }) {
  const overlay = document.createElement('div')
  overlay.className = 'modal-overlay'

  const panel = document.createElement('div')
  panel.className = 'modal-panel'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-modal', 'true')

  const header = document.createElement('div')
  header.className = 'modal-panel__header'

  const titleEl = document.createElement('h2')
  titleEl.className = 'modal-panel__title'
  titleEl.id = `modal-title-${++titleSeq}`
  titleEl.textContent = title
  header.appendChild(titleEl)
  panel.setAttribute('aria-labelledby', titleEl.id)

  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'modal-panel__close'
  closeBtn.setAttribute('aria-label', 'Fechar')
  closeBtn.textContent = '×'
  header.appendChild(closeBtn)

  panel.appendChild(header)

  const body = document.createElement('div')
  body.className = 'modal-panel__body'
  for (const child of children) body.appendChild(child)
  panel.appendChild(body)

  overlay.appendChild(panel)

  // --- Focus trap -----------------------------------------------------
  // Remember whatever had focus before the modal opened so it can be
  // restored on close (e.g. the icon-btn that triggered it), and move
  // focus into the modal itself so a sighted keyboard user or a screen
  // reader lands somewhere sensible instead of staying on the trigger
  // behind the overlay.
  const previouslyFocused = document.activeElement

  function focusableElements() {
    return Array.from(panel.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
      (el) => el.offsetParent !== null || el === document.activeElement
    )
  }

  function focusTrapHandler(e) {
    if (e.key !== 'Tab') return
    const focusable = focusableElements()
    if (focusable.length === 0) {
      e.preventDefault()
      return
    }
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (e.shiftKey) {
      if (document.activeElement === first || !panel.contains(document.activeElement)) {
        e.preventDefault()
        last.focus()
      }
    } else {
      if (document.activeElement === last || !panel.contains(document.activeElement)) {
        e.preventDefault()
        first.focus()
      }
    }
  }
  panel.addEventListener('keydown', focusTrapHandler)

  // Enter animation: start hidden (see .modal-overlay/.modal-panel base
  // styles in components.css), flip to `.is-entered` on the next frame
  // so the transition actually runs. Close plays the reverse (`.is-
  // leaving`) and only detaches the node once that transition would
  // have finished, so the fade/scale-out is visible instead of an
  // abrupt pop. Under prefers-reduced-motion the CSS collapses both
  // states to the same opacity/transform, so this timeout just becomes
  // a (harmless, brief) delay before removal.
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  requestAnimationFrame(() => {
    overlay.classList.add('is-entered')
    // Move focus into the modal once it's actually in the DOM/visible.
    // `initialFocus` lets a caller land on a specific (e.g. the safer
    // default) button instead of whatever is first in DOM order.
    const target = (initialFocus && panel.contains(initialFocus)) ? initialFocus : focusableElements()[0]
    target?.focus()
  })

  let closed = false
  function close() {
    if (closed) return
    closed = true
    onClose?.()
    overlay.classList.remove('is-entered')
    overlay.classList.add('is-leaving')
    panel.removeEventListener('keydown', focusTrapHandler)
    // Restore focus to whatever triggered the modal (e.g. the icon-btn
    // that opened it) rather than leaving focus stuck on a now-detached
    // node or falling back to <body>.
    if (previouslyFocused && typeof previouslyFocused.focus === 'function' && document.contains(previouslyFocused)) {
      previouslyFocused.focus()
    }
    if (reduceMotion) {
      overlay.remove()
      return
    }
    const finish = () => overlay.remove()
    panel.addEventListener('transitionend', finish, { once: true })
    // Fallback in case transitionend never fires (e.g. panel removed
    // from DOM by other means before the transition completes).
    setTimeout(finish, 220)
  }

  closeBtn.addEventListener('click', close)
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close()
  })
  const escHandler = (e) => {
    if (e.key === 'Escape') close()
  }
  document.addEventListener('keydown', escHandler)

  return {
    element: overlay,
    close: () => {
      document.removeEventListener('keydown', escHandler)
      close()
    }
  }
}
