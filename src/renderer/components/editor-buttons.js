// Botão único "Abrir no editor", regra do Caio:
// - rodando na cópia isolada → abre a cópia isolada
// - rodando na pasta original → abre a pasta original
// - nada rodando → pergunta qual pasta abrir (cópia só se existir)
// O rótulo diz o que vai acontecer e o clique reconfere o estado
// antes de abrir (rótulo velho não abre pasta errada).
// Com mais de um editor, vira select bonito: botão principal abre no
// editor lembrado, setinha troca (Zed / VS Code), escolha fica salva.

import { createButton } from './button.js'
import { createModal } from './modal.js'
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
  let running = false
  let isolated = false
  let hasDeployment = false
  let editors = []
  let menu = null
  let disposed = false

  const PREF_KEY = 'homelab:preferredEditor'
  let preferredId = null
  try { preferredId = localStorage.getItem(PREF_KEY) } catch { /* sem storage, usa o primeiro */ }
  const chosenEditor = () => editors.find((e) => e.id === preferredId) || editors[0]

  const mainBtn = createButton({ label: 'Abrir no editor', variant: 'secondary', icon: icon('pencil') })
  mainBtn.classList.add('editor-split__main')
  const chevronBtn = document.createElement('button')
  chevronBtn.type = 'button'
  chevronBtn.className = 'btn btn--secondary editor-split__chevron'
  chevronBtn.title = 'Escolher editor'
  chevronBtn.setAttribute('aria-label', 'Escolher editor')
  chevronBtn.innerHTML = icon('chevronDown')
  chevronBtn.style.display = 'none'
  mainBtn.style.display = 'none'
  host.append(mainBtn, chevronBtn)

  function folderLabel(ofIsolated) {
    return ofIsolated ? 'cópia isolada' : 'pasta original'
  }

  function renderLabel() {
    const span = mainBtn.querySelector('span:last-child')
    if (!span) return
    if (!editors.length) {
      span.textContent = 'Abrir no editor (nenhum encontrado)'
      mainBtn.title = 'Instale o Zed ou o VS Code para abrir a pasta daqui.'
      return
    }
    mainBtn.title = ''
    // Nomeia o editor escolhido no select — nunca o genérico "editor".
    const editorLabel = chosenEditor().label
    chevronBtn.style.display = editors.length > 1 ? '' : 'none'
    if (running) {
      span.textContent = `Abrir ${folderLabel(isolated)} no ${editorLabel}`
    } else if (hasDeployment) {
      // Parado com cópia: clique pergunta qual pasta (… indica diálogo).
      span.textContent = `Abrir pasta no ${editorLabel}…`
    } else {
      span.textContent = `Abrir pasta original no ${editorLabel}`
    }
  }

  async function refresh() {
    if (host.isConnected === false && editors.length) { clearInterval(timer); return }
    try {
      const [info, cmds, statuses] = await Promise.all([
        window.api.deploy.getInfo(project.id),
        window.api.commands.list(project.id),
        window.api.processes.listStatuses()
      ])
      hasDeployment = Boolean(info.hasDeployment)
      const ids = new Set(cmds.map((c) => c.id))
      const doProjeto = statuses.filter((s) => ids.has(s.commandId))
      running = doProjeto.some((s) => s.status === 'running' || s.status === 'starting')
      // Cwd real do processo manda; sem ele, modo produção atual.
      const cwds = doProjeto.filter((s) => s.status === 'running' || s.status === 'starting').map((s) => s.cwd).filter(Boolean)
      isolated = cwds.length && info.snapshotDir
        ? cwds.some((c) => c === info.snapshotDir || c.startsWith(info.snapshotDir.replace(/\/$/, '') + '/'))
        : Boolean(info.productionMode && info.hasDeployment)
    } catch { /* mantém o último estado conhecido */ }
    if (!disposed) renderLabel()
  }

  async function open(editor, ofIsolated) {
    try {
      if (ofIsolated) await window.api.editors.openSnapshot(project.id, editor.id)
      else await window.api.editors.openProject(project.id, editor.id)
      showToast({ title: `Abrindo ${folderLabel(ofIsolated)} no ${editor.label}` })
    } catch (err) {
      showToast({ title: `Não foi possível abrir no ${editor.label}`, text: err?.message || 'Tente novamente.', variant: 'warn' })
    }
  }

  function pickEditor(ofIsolated) {
    open(chosenEditor(), ofIsolated)
  }

  function openSelect() {
    closeMenu()
    menu = document.createElement('div')
    menu.className = 'editor-menu editor-select'
    menu.setAttribute('role', 'listbox')
    for (const editor of editors) {
      const item = document.createElement('button')
      item.type = 'button'
      item.className = 'editor-menu__item editor-select__item'
      item.setAttribute('role', 'option')
      const selected = editor.id === chosenEditor().id
      item.setAttribute('aria-selected', String(selected))
      if (selected) item.classList.add('is-selected')
      item.innerHTML = `<span class="editor-select__check">${selected ? '✓' : ''}</span><span>${editor.label}</span>`
      item.addEventListener('click', () => {
        preferredId = editor.id
        try { localStorage.setItem(PREF_KEY, editor.id) } catch { /* segue sem salvar */ }
        closeMenu()
        renderLabel()
        showToast({ title: `Editor padrão: ${editor.label}` })
      })
      menu.appendChild(item)
    }
    host.appendChild(menu)
    document.addEventListener('click', onDocClick)
  }
  chevronBtn.addEventListener('click', (event) => {
    event.stopPropagation()
    if (menu) closeMenu(); else openSelect()
  })

  function askFolder() {
    const body = document.createElement('div')
    body.className = 'confirm-dialog'
    const message = document.createElement('p')
    message.className = 'confirm-dialog__message'
    message.textContent = 'O servidor está parado. Qual pasta você quer abrir no editor?'
    body.appendChild(message)
    const actions = document.createElement('div')
    actions.className = 'confirm-dialog__actions'
    actions.style.marginTop = 'var(--space-4)'
    const originalBtn = document.createElement('button')
    originalBtn.type = 'button'
    originalBtn.className = 'btn btn--secondary'
    originalBtn.textContent = 'Pasta original'
    const isolatedBtn = document.createElement('button')
    isolatedBtn.type = 'button'
    isolatedBtn.className = 'btn btn--primary'
    isolatedBtn.textContent = 'Cópia isolada'
    actions.append(originalBtn, isolatedBtn)
    body.appendChild(actions)
    const modal = createModal({ title: 'Abrir no editor', children: [body], initialFocus: originalBtn })
    originalBtn.addEventListener('click', () => { modal.close(); pickEditor(false) })
    isolatedBtn.addEventListener('click', () => { modal.close(); pickEditor(true) })
    document.body.appendChild(modal.element)
  }

  function closeMenu() {
    menu?.remove()
    menu = null
    document.removeEventListener('click', onDocClick)
  }
  function onDocClick(event) {
    if (!host.contains(event.target)) closeMenu()
  }

  mainBtn.addEventListener('click', async () => {
    if (menu) { closeMenu(); return }
    if (!editors.length) {
      // Tenta detectar de novo (editor pode ter sido instalado agora).
      editorsPromise = null
      editors = await loadEditors()
      renderLabel()
      if (!editors.length) {
        showToast({ title: 'Nenhum editor encontrado', text: 'Instale o Zed ou o VS Code e clique de novo.', variant: 'warn' })
        return
      }
    }
    await refresh()
    if (running) pickEditor(isolated)
    else if (hasDeployment) askFolder()
    else pickEditor(false)
  })

  loadEditors().then(async (list) => {
    editors = list
    if (disposed) return
    await refresh()
    // Sem editor o botão aparece mesmo assim, explicando — sumir
    // deixava a pessoa sem saber que a função existe.
    mainBtn.style.display = ''
    renderLabel()
  })

  // Estado muda sem sair da tela: iniciar/parar, ligar modo produção.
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
