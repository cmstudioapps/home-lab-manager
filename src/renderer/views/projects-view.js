// Projects gallery — Stage 2.
//
// Three fully functional add-project paths:
//   1. Drag a folder onto the dropzone. Electron's renderer (even
//      sandboxed) still receives a real filesystem path via
//      `File.path` on the dropped item for folders coming from the
//      native file manager, so this works directly. If the dropped
//      item ever lacks a usable path (e.g. a browser-sourced drag with
//      no filesystem backing), we fall back to opening the directory
//      picker instead of silently failing.
//   2. "Selecionar pasta" button -> api.projects.pickDirectory (native
//      dialog) -> detectTech -> prefilled add dialog.
//   3. "Cadastrar manualmente" -> blank add dialog, directory typed by
//      hand.

import { icon } from '../icons/icons.js'
import { createButton } from '../components/button.js'
import { createProjectCard, setProjectCardStatus } from '../components/project-card.js'
import { openProjectForm } from './project-form.js'

/**
 * @param {{
 *   onOpenProject: (project) => void,
 *   onChanged: () => void
 * }} options
 */
export function renderProjectsView({ onOpenProject, onChanged }) {
  const section = document.createElement('section')

  const header = document.createElement('div')
  header.className = 'view-header'
  header.innerHTML = `
    <div>
      <h1 class="view-header__title">Projetos</h1>
      <p class="view-header__subtitle">Organize e controle os serviços do seu homelab.</p>
    </div>
  `

  const actions = document.createElement('div')
  actions.className = 'view-header__actions'

  const pickBtn = createButton({ label: 'Selecionar pasta', variant: 'secondary', icon: icon('folder') })
  const manualBtn = createButton({ label: 'Cadastrar manualmente', variant: 'primary', icon: icon('plus') })

  actions.appendChild(pickBtn)
  actions.appendChild(manualBtn)
  header.appendChild(actions)
  section.appendChild(header)

  const dropzone = document.createElement('div')
  dropzone.className = 'projects-dropzone'
  dropzone.textContent = 'Arraste uma pasta de projeto aqui para adicioná-la'
  section.appendChild(dropzone)

  const gridHost = document.createElement('div')
  const liveStatusByProject = new Map()
  let lastProjects = []
  section.appendChild(gridHost)

  async function refresh() {
    gridHost.replaceChildren()
    let projects = []
    try {
      projects = await window.api.projects.list()
    } catch (err) {
      console.error('projects:list failed', err)
    }
      lastProjects = projects

    if (projects.length === 0) {
      const card = document.createElement('div')
      card.className = 'card'
      card.innerHTML = `
        <div class="empty-state">
          <div class="empty-state__icon">${icon('projects')}</div>
          <div class="empty-state__title">Nenhum projeto ainda</div>
          <div class="empty-state__text">
            Arraste uma pasta para a área acima, use "Selecionar pasta" ou
            cadastre manualmente para começar a organizar seus projetos.
          </div>
        </div>
      `
      gridHost.appendChild(card)
      return
    }

    let tunnelByProject = new Map()
    try {
      const states = await window.api.tunnel.listStates()
      tunnelByProject = new Map(states.map((s) => [s.projectId, s]))
    } catch { /* sem estado de internet, o cartão mostra o resto */ }
    const grid = document.createElement('div')
    grid.className = 'projects-grid'
    for (const project of projects) {
      grid.appendChild(
        createProjectCard({
          project,
            liveStatus: liveStatusByProject.get(project.id),
            tunnelState: tunnelByProject.get(project.id),
          onOpen: onOpenProject,
          onOpenFolder: handleOpenFolder,
          onEdit: handleEdit,
          onDelete: handleDelete
        })
      )
    }
    gridHost.appendChild(grid)
    void refreshLiveStatuses(projects)
  }

  // Status de cada card derivado dos processos ao vivo (o campo
  // persistido project.status fica defasado e mostrava Parado com
  // o comando executando). Atualiza as pills sem reconstruir a grade.
  async function refreshLiveStatuses(projects) {
    try {
      const [statuses, commandLists] = await Promise.all([
        window.api.processes.listStatuses(),
        Promise.all(projects.map((p) => window.api.commands.list(p.id).catch(() => [])))
      ])
      const byCommand = new Map(statuses.map((s) => [s.commandId, s.status]))
      projects.forEach((p, i) => {
        const sts = commandLists[i].map((cmd) => byCommand.get(cmd.id))
        liveStatusByProject.set(p.id, sts.some((s) => s === "running" || s === "starting") ? "running" : sts.some((s) => s === "error") ? "error" : "stopped")
      })
      for (const cardEl of gridHost.querySelectorAll(".project-card")) {
        const status = liveStatusByProject.get(Number(cardEl.dataset.projectId))
        if (status) setProjectCardStatus(cardEl, status)
      }
    } catch {
      // Mantem o exibido; proxima mudanca de processo tenta de novo.
    }
  }

  // Processo iniciou/parou com a lista aberta: atualiza na hora.
  const unsubscribeProcesses = window.api.processes.onEvent(() => {
    if (!gridHost.isConnected) { unsubscribeProcesses(); return }
    void refreshLiveStatuses(lastProjects)
  })

  async function handleOpenFolder(project) {
    try {
      await window.api.projects.openInFolder(project.directory)
    } catch (err) {
      console.error('projects:openInFolder failed', err)
    }
  }

  function handleEdit(project) {
    openProjectForm({
      mode: 'edit',
      initial: project,
      directoryLocked: true,
      onSubmit: async (values) => {
        await window.api.projects.update(project.id, {
          name: values.name,
          icon: values.icon,
          color: values.color,
          tech: values.tech,
          port: values.port
        })
        await refresh()
        onChanged()
      }
    })
  }

  async function handleDelete(project) {
    const confirmed = window.confirm(`Remover "${project.name}" da lista de projetos?\n\nIsso não apaga nenhum arquivo em disco.`)
    if (!confirmed) return
    try {
      await window.api.projects.delete(project.id)
      await refresh()
      onChanged()
    } catch (err) {
      console.error('projects:delete failed', err)
      window.alert(`Falha ao remover o projeto: ${err.message}`)
    }
  }

  async function openAddDialogFor(directory) {
    let detected = { tech: null, suggestedName: null, suggestedPort: null }
    try {
      detected = await window.api.projects.detectTech(directory)
    } catch (err) {
      console.error('projects:detectTech failed', err)
    }

    openProjectForm({
      mode: 'create',
      initial: {
        name: detected.suggestedName || '',
        directory,
        tech: detected.tech || '',
        port: detected.suggestedPort || null
      },
      directoryLocked: true,
      onSubmit: async (values) => {
        await window.api.projects.create(values)
        await refresh()
        onChanged()
      }
    })
  }

  function openManualDialog() {
    openProjectForm({
      mode: 'create',
      initial: {},
      directoryLocked: false,
      onSubmit: async (values) => {
        await window.api.projects.create(values)
        await refresh()
        onChanged()
      }
    })
  }

  pickBtn.addEventListener('click', async () => {
    try {
      const result = await window.api.projects.pickDirectory()
      if (result.canceled) return
      await openAddDialogFor(result.directory)
    } catch (err) {
      console.error('projects:pickDirectory failed', err)
    }
  })

  manualBtn.addEventListener('click', openManualDialog)

  // --- Drag & drop ---------------------------------------------------
  let dragDepth = 0

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault()
  })

  dropzone.addEventListener('dragenter', (e) => {
    e.preventDefault()
    dragDepth += 1
    dropzone.classList.add('is-dragover')
  })

  dropzone.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1)
    if (dragDepth === 0) dropzone.classList.remove('is-dragover')
  })

  dropzone.addEventListener('drop', async (e) => {
    e.preventDefault()
    dragDepth = 0
    dropzone.classList.remove('is-dragover')

    const file = e.dataTransfer?.files?.[0]
    // Electron exposes the real filesystem path on dropped File objects
    // (even under sandbox:true) as `file.path`. If that's ever missing —
    // e.g. the OS/file-manager didn't provide a filesystem-backed drag —
    // we fall back to the native picker rather than silently failing.
    const droppedPath = file && typeof file.path === 'string' ? file.path : null

    if (droppedPath) {
      await openAddDialogFor(droppedPath)
      return
    }

    try {
      const result = await window.api.projects.pickDirectory()
      if (!result.canceled) await openAddDialogFor(result.directory)
    } catch (err) {
      console.error('projects:pickDirectory fallback failed', err)
    }
  })

  refresh()

  return section
}
