// Generic "coming soon" placeholder view used by every feature view that
// isn't implemented yet in this stage.

import { icon } from '../icons/icons.js'

/**
 * @param {{ title: string, stage: number, description: string, iconName: string }} options
 * @returns {HTMLElement}
 */
export function renderEmptyStateView({ title, stage, description, iconName }) {
  const section = document.createElement('section')

  const header = document.createElement('div')
  header.className = 'view-header'
  header.innerHTML = `
    <h1 class="view-header__title">${title}</h1>
    <p class="view-header__subtitle">${description}</p>
  `
  section.appendChild(header)

  const card = document.createElement('div')
  card.className = 'card'
  card.innerHTML = `
    <div class="empty-state">
      <div class="empty-state__icon">${icon(iconName)}</div>
      <div class="empty-state__badge">Etapa ${stage}</div>
      <div class="empty-state__title">Em breve</div>
      <div class="empty-state__text">
        Este módulo será implementado em uma etapa futura do desenvolvimento.
        Por enquanto, esta é apenas uma página de espaço reservado — a navegação
        já funciona de verdade, o conteúdo chega depois.
      </div>
    </div>
  `
  section.appendChild(card)

  return section
}
