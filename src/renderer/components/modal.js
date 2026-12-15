// Minimal modal/dialog overlay component. Returns the mounted element;
// caller is responsible for appending it to the DOM and removing it.

/**
 * @param {{ title: string, onClose: () => void, children: Node[] }} options
 * @returns {{ element: HTMLElement, close: () => void }}
 */
export function createModal({ title, onClose, children = [] }) {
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
  titleEl.textContent = title
  header.appendChild(titleEl)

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

  function close() {
    overlay.remove()
    onClose?.()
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
