// Botões "Abrir no Zed" / "Abrir no VS Code" — um por editor
// instalado, detectado no main (api.editors.list). Sem editor nenhum,
// mostra a explicação (ou nada, com showEmptyHint: false).

import { createButton } from './button.js'
import { showToast } from './toast.js'
import { icon } from '../icons/icons.js'

let editorsPromise = null
function loadEditors() {
  if (!editorsPromise) {
    editorsPromise = window.api.editors.list().catch(() => [])
  }
  return editorsPromise
}

/**
 * @param {{ label: (editorLabel: string) => string,
 *           onOpen: (editorId: string) => Promise<object>,
 *           showEmptyHint?: boolean }} options
 * @returns {{ element: HTMLElement, setDisabled: (v: boolean) => void }}
 */
export function createEditorButtons({ label, onOpen, showEmptyHint = true }) {
  const host = document.createElement('span')
  host.className = 'editor-buttons'
  let disabled = false
  const buttons = []

  loadEditors().then((editors) => {
    if (!editors.length) {
      if (showEmptyHint) {
        const hint = document.createElement('span')
        hint.className = 'settings-row__hint editor-buttons__empty'
        hint.textContent = 'Nenhum editor (Zed/VS Code) encontrado instalado.'
        host.appendChild(hint)
      }
      return
    }
    for (const editor of editors) {
      const btn = createButton({ label: label(editor.label), variant: 'secondary', icon: icon('pencil') })
      btn.disabled = disabled
      btn.addEventListener('click', async () => {
        btn.disabled = true
        try {
          await onOpen(editor.id)
          showToast({ title: `Abrindo no ${editor.label}` })
        } catch (err) {
          showToast({ title: `Não foi possível abrir no ${editor.label}`, text: err?.message || 'Tente novamente.', variant: 'warn' })
        } finally {
          btn.disabled = disabled
        }
      })
      buttons.push(btn)
      host.appendChild(btn)
    }
  })

  return {
    element: host,
    setDisabled(value) {
      disabled = value
      for (const btn of buttons) btn.disabled = value
    }
  }
}
