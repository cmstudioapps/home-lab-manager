// Reusable button component.

/**
 * @param {{ label: string, variant?: 'primary'|'secondary'|'ghost', onClick?: () => void, icon?: string }} options
 * @returns {HTMLButtonElement}
 */
export function createButton({ label, variant = 'secondary', onClick, icon, type = 'button', disabled = false, title }) {
  const el = document.createElement('button')
  el.type = type
  el.disabled = disabled
  if (title) el.title = title
  el.className = `btn btn--${variant}`

  if (icon) {
    const iconWrap = document.createElement('span')
    iconWrap.innerHTML = icon
    iconWrap.style.display = 'flex'
    el.appendChild(iconWrap)
  }

  const labelEl = document.createElement('span')
  labelEl.textContent = label
  el.appendChild(labelEl)

  if (onClick) {
    el.addEventListener('click', onClick)
  }

  return el
}
