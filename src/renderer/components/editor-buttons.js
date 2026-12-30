// Botão único "Abrir no editor": segue de onde o servidor roda.
// Modo produção com cópia aplicada → abre a cópia isolada; senão, a
// pasta original. O rótulo diz qual pasta vai abrir, e o clique
// reconfere o estado antes de abrir (rótulo velho não abre pasta errada).
// Com mais de um editor instalado, vira menu (Zed / VS Code / …).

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
 * @param {{ project: object }} options
 * @returns {{ element: HTMLElement, dispose: () => void }}
 */
export function createEditorButton({ project }) {
  const host = document.createElement('span')
  host.className = 'editor-buttons'
  let isolated = false
  let editors = []
  let menu = null
  let disposed = false

  const mainBtn = createButton({ label: 'Abrir no editor', variant: 'secondary', icon: icon('pencil') })
  mainBtn.style.display = 'none'
  host.appendChild(mainBtn)

  function folderLabel() {
    return isolated ? 'cópia isolada' : 'pasta original'
  }

  function renderLabel() {
    const span = mainBtn.querySelector('span:last-child')
    if (!span) return
    span.textContent = editors.length === 1
      ? `Abrir ${folderLabel()} no ${editors[0].label}`
      : `Abrir ${folderLabel()} no editor`
  }

  async function refresh() {
    if (host.isConnected === false && editors.length) { clearInterval(timer); return }
    try {
      const info = await window.api.deploy.getInfo(project.id)
      isolated = Boolean(info.productionMode && info.hasDeployment)
    } catch { /* mantém o último estado conhecido */ }
    if (!disposed) renderLabel()
  }

  async function open(editor) {
    await refresh()
    try {
      if (isolated) await window.api.editors.openSnapshot(project.id, editor.id)
      else await window.api.editors.openProject(project.id, editor.id)
      showToast({ title: `Abrindo ${folderLabel()} no ${editor.label}` })
    } catch (err) {
      showToast({ title: `Não foi possível abrir no ${editor.label}`, text: err?.message || 'Tente novamente.', variant: 'warn' })
    }
  }

  function closeMenu() {
    menu?.remove()
    menu = null
    document.removeEventListener('click', onDocClick)
  }
  function onDocClick(event) {
    if (!host.contains(event.target)) closeMenu()
  }

  mainBtn.addEventListener('click', () => {
    if (editors.length === 1) {
      open(editors[0])
      return
    }
    if (menu) { closeMenu(); return }
    menu = document.createElement('div')
    menu.className = 'editor-menu'
    for (const editor of editors) {
      const item = document.createElement('button')
      item.type = 'button'
      item.className = 'editor-menu__item'
      item.textContent = `Abrir ${folderLabel()} no ${editor.label}`
      item.addEventListener('click', () => { closeMenu(); open(editor) })
      menu.appendChild(item)
    }
    host.appendChild(menu)
    document.addEventListener('click', onDocClick)
  })

  loadEditors().then(async (list) => {
    editors = list
    if (!editors.length || disposed) return
    await refresh()
    mainBtn.style.display = ''
    renderLabel()
  })

  // Modo produção pode ligar/desligar na aba Produção sem sair da tela.
  const timer = setInterval(refresh, 3000)

  return {
    element: host,
    dispose() {
      disposed = true
      clearInterval(timer)
      closeMenu()
    }
  }
}
