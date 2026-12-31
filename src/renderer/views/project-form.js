// Shared add/edit project form, rendered inside a modal (components/modal.js).
// Used by all three add-project paths (drag&drop, folder picker, manual
// entry) as well as the "Editar" card action.

import { createModal } from '../components/modal.js'
import { createButton } from '../components/button.js'

const ACCENT_COLORS = ['#0a84ff', '#ff9f0a', '#34c759', '#ff3b30', '#af52de', '#5e5ce6', '#ff2d55', '#64d2ff']
const EMOJI_OPTIONS = ['📦', '🛠️', '🚀', '🧪', '🗄️', '🌐', '⚙️', '🔐', '📊', '🧩']

function createField({ label, hint }) {
  const wrap = document.createElement('div')
  wrap.className = 'field'
  const labelEl = document.createElement('label')
  labelEl.className = 'field__label'
  labelEl.textContent = label
  wrap.appendChild(labelEl)
  if (hint) {
    const hintEl = document.createElement('div')
    hintEl.className = 'field__hint'
    hintEl.textContent = hint
    wrap.appendChild(hintEl)
  }
  return wrap
}

/**
 * Opens the add/edit project modal.
 *
 * @param {{
 *   mode: 'create'|'edit',
 *   initial?: { name?:string, directory?:string, icon?:string, color?:string, tech?:string, port?:number|null },
 *   directoryLocked?: boolean,
 *   onSubmit: (values: { name:string, directory:string, icon:string, color:string, tech:string, port:number|null }) => Promise<void>,
 * }} options
 */
export function openProjectForm({ mode, initial = {}, directoryLocked = false, onSubmit }) {
  const fields = document.createElement('div')
  fields.style.display = 'flex'
  fields.style.flexDirection = 'column'
  fields.style.gap = 'var(--space-4)'

  // Name
  const nameField = createField({ label: 'Nome' })
  const nameInput = document.createElement('input')
  nameInput.type = 'text'
  nameInput.className = 'field__input'
  nameInput.value = initial.name ?? ''
  nameInput.placeholder = 'Meu projeto'
  nameField.appendChild(nameInput)
  fields.appendChild(nameField)

  // Directory
  const dirField = createField({
    label: 'Diretório',
    hint: directoryLocked ? 'Detectado automaticamente — somente leitura.' : undefined
  })
  const dirInput = document.createElement('input')
  dirInput.type = 'text'
  dirInput.className = 'field__input'
  dirInput.value = initial.directory ?? ''
  dirInput.placeholder = '/caminho/para/o/projeto'
  dirInput.readOnly = directoryLocked
  if (directoryLocked) dirInput.style.opacity = '0.7'
  dirField.appendChild(dirInput)
  fields.appendChild(dirField)

  // Icon (emoji) + color row
  const row = document.createElement('div')
  row.className = 'field-row'

  const iconField = createField({ label: 'Ícone' })
  const emojiGrid = document.createElement('div')
  emojiGrid.className = 'emoji-grid'
  let selectedIcon = initial.icon || EMOJI_OPTIONS[0]
  const emojiButtons = []
  for (const emoji of EMOJI_OPTIONS) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'emoji-option' + (emoji === selectedIcon ? ' is-selected' : '')
    btn.textContent = emoji
    btn.addEventListener('click', () => {
      selectedIcon = emoji
      for (const b of emojiButtons) b.classList.toggle('is-selected', b.textContent === emoji)
    })
    emojiButtons.push(btn)
    emojiGrid.appendChild(btn)
  }
  iconField.appendChild(emojiGrid)
  row.appendChild(iconField)
  fields.appendChild(row)

  const colorField = createField({ label: 'Cor de destaque' })
  const swatchWrap = document.createElement('div')
  swatchWrap.className = 'color-swatches'
  let selectedColor = initial.color || ACCENT_COLORS[0]
  const swatchButtons = []
  for (const color of ACCENT_COLORS) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'color-swatch' + (color === selectedColor ? ' is-selected' : '')
    btn.style.background = color
    btn.addEventListener('click', () => {
      selectedColor = color
      for (const b of swatchButtons) b.classList.toggle('is-selected', b === btn)
    })
    swatchButtons.push(btn)
    swatchWrap.appendChild(btn)
  }
  colorField.appendChild(swatchWrap)
  fields.appendChild(colorField)

  // Tech + port row
  const techPortRow = document.createElement('div')
  techPortRow.className = 'field-row'

  const techField = createField({ label: 'Tecnologia (opcional)' })
  const techInput = document.createElement('input')
  techInput.type = 'text'
  techInput.className = 'field__input'
  techInput.value = initial.tech ?? ''
  techInput.placeholder = 'Node.js, Python...'
  techField.appendChild(techInput)
  techPortRow.appendChild(techField)

  const portField = createField({ label: 'Porta (opcional)' })
  const portInput = document.createElement('input')
  portInput.type = 'number'
  portInput.min = '1'
  portInput.max = '65535'
  portInput.className = 'field__input'
  portInput.value = initial.port ?? ''
  portInput.placeholder = '3000'
  portField.appendChild(portInput)
  techPortRow.appendChild(portField)

  fields.appendChild(techPortRow)

  // Projeto novo já nasce em modo produção: avisar aqui evita o
  // susto de clicar Iniciar e ser recusado sem entender por quê.
  if (mode === 'create') {
    const productionHint = document.createElement('div')
    productionHint.className = 'field__hint'
    productionHint.textContent =
      'O projeto já entra em modo produção: o servidor roda de uma cópia isolada protegida. Antes de iniciar pela primeira vez, abra a aba Produção dele e clique em "Aplicar primeira versão".'
    fields.appendChild(productionHint)
  }

  const errorEl = document.createElement('div')
  errorEl.className = 'field__error'
  errorEl.style.display = 'none'
  fields.appendChild(errorEl)

  const footer = document.createElement('div')
  footer.className = 'modal-footer'

  const cancelBtn = createButton({ label: 'Cancelar', variant: 'ghost' })
  footer.appendChild(cancelBtn)

  const submitBtn = createButton({
    label: mode === 'create' ? 'Adicionar projeto' : 'Salvar alterações',
    variant: 'primary'
  })
  footer.appendChild(submitBtn)
  fields.appendChild(footer)

  const modal = createModal({
    title: mode === 'create' ? 'Novo projeto' : 'Editar projeto',
    children: [fields],
    onClose: () => {}
  })

  cancelBtn.addEventListener('click', () => modal.close())

  submitBtn.addEventListener('click', async () => {
    errorEl.style.display = 'none'
    const name = nameInput.value.trim()
    const directory = dirInput.value.trim()

    if (!name) {
      errorEl.textContent = 'Informe um nome para o projeto.'
      errorEl.style.display = 'block'
      return
    }
    if (!directory) {
      errorEl.textContent = 'Informe o diretório do projeto.'
      errorEl.style.display = 'block'
      return
    }

    const portRaw = portInput.value.trim()
    const port = portRaw ? Number(portRaw) : null

    submitBtn.disabled = true
    try {
      await onSubmit({
        name,
        directory,
        icon: selectedIcon,
        color: selectedColor,
        tech: techInput.value.trim() || null,
        port
      })
      modal.close()
    } catch (err) {
      errorEl.textContent = err?.message || 'Falha ao salvar o projeto.'
      errorEl.style.display = 'block'
      submitBtn.disabled = false
    }
  })

  document.body.appendChild(modal.element)
  nameInput.focus()

  return modal
}
