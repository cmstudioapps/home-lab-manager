// Reusable card component. Returns a DOM node, not a string, so callers
// can attach listeners/children without re-parsing HTML.

/**
 * @param {{ title?: string, description?: string, interactive?: boolean, children?: (Node|string)[] }} options
 * @returns {HTMLDivElement}
 */
export function createCard({ title, description, interactive = false, children = [] } = {}) {
  const el = document.createElement('div')
  el.className = interactive ? 'card card--interactive' : 'card'

  if (title) {
    const titleEl = document.createElement('div')
    titleEl.className = 'card__title'
    titleEl.textContent = title
    el.appendChild(titleEl)
  }

  if (description) {
    const descEl = document.createElement('div')
    descEl.className = 'card__description'
    descEl.textContent = description
    el.appendChild(descEl)
  }

  for (const child of children) {
    el.appendChild(typeof child === 'string' ? document.createTextNode(child) : child)
  }

  return el
}
