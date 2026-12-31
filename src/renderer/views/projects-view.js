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
import { createProjectCard, setProjectCardRunState } from '../components/project-card.js'
import { openProjectForm } from './project-form.js'
import { showToast } from '../components/toast.js'
import { confirmAction } from '../components/confirm-dialog.js'
import { escolherPastaDoProjeto } from '../components/run-origin.js'

const STATUS_FILTERS = [
  { value: 'all', label: 'Todos' },
  { value: 'running', label: 'Executando' },
  { value: 'stopped', label: 'Parado' },
  { value: 'error', label: 'Erro' }
]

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
      <div class="home-eyebrow">Seus projetos</div>
      <h1 class="view-header__title home-summary" id="home-summary">Carregando…</h1>
      <p class="view-header__subtitle" id="home-summary-sub">Um instante.</p>
    </div>
  `

  const actions = document.createElement('div')
  actions.className = 'view-header__actions'

  const pickBtn = createButton({ label: 'Adicionar projeto', variant: 'primary', icon: icon('plus') })
  const manualBtn = createButton({ label: 'Cadastrar manualmente', variant: 'ghost' })

  actions.appendChild(pickBtn)
  actions.appendChild(manualBtn)
  header.appendChild(actions)
  section.appendChild(header)

  const dropzone = document.createElement('div')
  dropzone.className = 'projects-dropzone'
  dropzone.textContent = 'Ou arraste uma pasta pra cá para adicionar'
  section.appendChild(dropzone)

  // ---- Search + status filter bar --------------------------------------
  const toolbar = document.createElement('div')
  toolbar.className = 'projects-toolbar'

  const searchWrap = document.createElement('div')
  searchWrap.className = 'projects-search'
  const searchInput = document.createElement('input')
  searchInput.type = 'search'
  searchInput.className = 'projects-search__input'
  searchInput.placeholder = 'Buscar por nome, pasta ou tecnologia…'
  searchInput.setAttribute('aria-label', 'Buscar projetos')
  searchWrap.appendChild(searchInput)
  toolbar.appendChild(searchWrap)

  const chipsWrap = document.createElement('div')
  chipsWrap.className = 'projects-filter-chips'
  chipsWrap.setAttribute('role', 'group')
  chipsWrap.setAttribute('aria-label', 'Filtrar por status')
  let activeFilter = 'all'
  const chipEls = STATUS_FILTERS.map(({ value, label }) => {
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'projects-filter-chip' + (value === activeFilter ? ' is-active' : '')
    chip.textContent = label
    chip.dataset.value = value
    chip.setAttribute('aria-pressed', String(value === activeFilter))
    chip.addEventListener('click', () => {
      activeFilter = value
      for (const c of chipEls) {
        c.classList.toggle('is-active', c.dataset.value === value)
        c.setAttribute('aria-pressed', String(c.dataset.value === value))
      }
      renderFilteredGrid()
    })
    chipsWrap.appendChild(chip)
    return chip
  })
  toolbar.appendChild(chipsWrap)

  section.appendChild(toolbar)

  searchInput.addEventListener('input', () => renderFilteredGrid())

  const gridHost = document.createElement('div')
  const liveStatusByProject = new Map()
  // Project id -> enabled project_commands rows for that project. Fed by
  // refreshLiveStatuses (which already fetches commands.list per project
  // to compute liveStatusByProject) so the inline run controls on each
  // card never need a second IPC roundtrip, and don't re-fetch on every
  // status refresh tick.
  const commandsByProject = new Map()
  // Command id -> latest live process status ('stopped'/'starting'/
  // 'running'/'exited'/'error'), same vocabulary as commands-section.js.
  const processStatusByCommand = new Map()
  const processInfoByCommand = new Map()
  let lastProjects = []
  let hasLoadedOnce = false
  section.appendChild(gridHost)

  function renderSkeleton() {
    const grid = document.createElement('div')
    grid.className = 'projects-grid'
    for (let i = 0; i < 4; i++) {
      const card = document.createElement('div')
      card.className = 'card project-card-skeleton'
      card.innerHTML = `
        <div class="project-card-skeleton__top">
          <div class="project-card-skeleton__icon shimmer"></div>
          <div class="project-card-skeleton__lines">
            <div class="project-card-skeleton__line shimmer" style="width:70%"></div>
            <div class="project-card-skeleton__line shimmer" style="width:45%"></div>
          </div>
        </div>
        <div class="project-card-skeleton__line shimmer" style="width:30%"></div>
      `
      grid.appendChild(card)
    }
    gridHost.replaceChildren(grid)
  }

  async function refresh() {
    // Only show the skeleton on the very first load — subsequent
    // refreshes (after add/edit/delete) resolve near-instantly against
    // the local sqlite-backed store and a skeleton there would just
    // flash/flicker rather than help.
    if (!hasLoadedOnce) renderSkeleton()
    let projects = []
    try {
      projects = await window.api.projects.list()
    } catch (err) {
      // Erro de leitura NÃO é "nenhum projeto": mostrar vazio aqui
      // faria a pessoa achar que perdeu os projetos cadastrados.
      console.error('projects:list failed', err)
      hasLoadedOnce = true
      toolbar.style.display = 'none'
      const title = section.querySelector('#home-summary')
      const sub = section.querySelector('#home-summary-sub')
      if (title) title.textContent = 'Não consegui carregar seus projetos'
      if (sub) sub.textContent = 'Isso é um erro de leitura, não quer dizer que eles sumiram.'
      gridHost.replaceChildren()
      const card = document.createElement('div')
      card.className = 'card'
      card.innerHTML = `
        <div class="empty-state">
          <div class="empty-state__icon">${icon('projects')}</div>
          <div class="empty-state__title">Erro ao carregar os projetos</div>
          <div class="empty-state__text"></div>
        </div>
      `
      card.querySelector('.empty-state__text').textContent =
        err?.message || 'Algo falhou ao ler a lista de projetos.'
      const retryBtn = createButton({ label: 'Tentar de novo', variant: 'primary' })
      retryBtn.addEventListener('click', () => { hasLoadedOnce = false; refresh() })
      card.querySelector('.empty-state').appendChild(retryBtn)
      gridHost.appendChild(card)
      return
    }
    lastProjects = projects
    hasLoadedOnce = true

    if (projects.length === 0) {
      toolbar.style.display = 'none'
      const title = section.querySelector('#home-summary')
      const sub = section.querySelector('#home-summary-sub')
      if (title) title.textContent = 'Nenhum projeto ainda'
      if (sub) sub.textContent = 'Adicione a pasta de um servidor pra começar.'
      gridHost.replaceChildren()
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

    toolbar.style.display = projects.length > 6 ? '' : 'none'
    renderFilteredGrid()
    void refreshLiveStatuses(projects)
  }

  function matchesSearch(project, query) {
    if (!query) return true
    const haystack = [project.name, project.directory, project.tech].filter(Boolean).join(' ').toLowerCase()
    return haystack.includes(query)
  }

  function matchesFilter(project) {
    if (activeFilter === 'all') return true
    const status = liveStatusByProject.get(project.id) ?? project.status
    return status === activeFilter
  }

  // Rebuilds the visible card grid from `lastProjects` against the
  // current search text + status filter, without any IPC roundtrip —
  // pure client-side filtering over data already in memory.
  function renderFilteredGrid() {
    if (lastProjects.length === 0) return

    const query = searchInput.value.trim().toLowerCase()
    const ordem = { error: 0, running: 1, stopped: 2 }
    const visible = lastProjects
      .filter((p) => matchesSearch(p, query) && matchesFilter(p))
      .sort((a, b) => (ordem[liveStatusByProject.get(a.id) ?? a.status] ?? 2) - (ordem[liveStatusByProject.get(b.id) ?? b.status] ?? 2) || a.name.localeCompare(b.name))
    atualizarResumo()

    gridHost.replaceChildren()

    if (visible.length === 0) {
      const card = document.createElement('div')
      card.className = 'card'
      card.innerHTML = `
        <div class="empty-state">
          <div class="empty-state__icon">${icon('projects')}</div>
          <div class="empty-state__title">Nada encontrado</div>
          <div class="empty-state__text">
            Nenhum projeto corresponde à busca ou ao filtro selecionado.
            Tente outro termo ou escolha "Todos".
          </div>
        </div>
      `
      gridHost.appendChild(card)
      return
    }

    const grid = document.createElement('div')
    grid.className = 'projects-grid enter'
    for (const project of visible) {
      grid.appendChild(
        createProjectCard({
          project,
          liveStatus: liveStatusByProject.get(project.id),
          commands: commandsByProject.get(project.id) ?? [],
          processStatusByCommand,
          processInfoByCommand,
          onOpen: onOpenProject,
          onOpenFolder: handleOpenFolder,
          onEdit: handleEdit,
          onDelete: handleDelete,
          onStartCommand: handleStartCommand,
          onStopCommand: handleStopCommand,
          onRestartCommand: handleRestartCommand
        })
      )
    }
    gridHost.appendChild(grid)
    requestAnimationFrame(() => grid.classList.add('is-entered'))
  }

  // A home responde uma pergunta só: está tudo no ar?
  function atualizarResumo() {
    const title = section.querySelector('#home-summary')
    const sub = section.querySelector('#home-summary-sub')
    if (!title || lastProjects.length === 0) return
    const sts = lastProjects.map((p) => liveStatusByProject.get(p.id) ?? p.status)
    const noAr = sts.filter((x) => x === 'running').length
    const erro = sts.filter((x) => x === 'error').length
    const parados = sts.length - noAr - erro
    if (erro > 0) {
      title.textContent = erro === 1 ? '⚠ 1 projeto com problema' : `⚠ ${erro} projetos com problema`
      sub.textContent = 'Abra o projeto marcado em vermelho para ver o que aconteceu.'
    } else if (noAr === sts.length) {
      title.textContent = sts.length === 1 ? 'Seu projeto está no ar' : `Tudo no ar — ${noAr} projetos`
      sub.textContent = 'Nada precisa da sua atenção agora.'
    } else if (noAr > 0) {
      title.textContent = `${noAr} no ar · ${parados} parado${parados === 1 ? '' : 's'}`
      sub.textContent = 'Clique em Iniciar num card, ou abra o projeto para ver tudo dele.'
    } else {
      title.textContent = 'Nada no ar agora'
      sub.textContent = 'Clique em Iniciar num card para ligar um projeto.'
    }
  }

  // Status de cada card derivado dos processos ao vivo (o campo
  // persistido project.status fica defasado e mostrava Parado com
  // o comando executando).
  // Also the single fetch point for each project's command list — cached
  // in `commandsByProject` so the inline run controls on every card can
  // read from memory instead of triggering their own `commands.list`
  // roundtrip per card, per refresh tick.
  //
  // Always fully re-renders the grid (via renderFilteredGrid) rather than
  // patching just the status pill: the inline run controls need their
  // toggle label/icon and menu item pills reconciled against the real
  // per-command status too (e.g. clearing an optimistic "Iniciando…" once
  // the confirmed status settles back to the same value it started at,
  // as happens on restart), and the active search/filter may now
  // include/exclude a card.
  async function refreshLiveStatuses(projects) {
    try {
      const [statuses, commandLists] = await Promise.all([
        window.api.processes.listStatuses(),
        Promise.all(projects.map((p) => window.api.commands.list(p.id).catch(() => [])))
      ])
      const byCommand = new Map(statuses.map((s) => [s.commandId, s.status]))
      processStatusByCommand.clear()
      for (const [commandId, status] of byCommand) processStatusByCommand.set(commandId, status)
      processInfoByCommand.clear()
      for (const info of statuses) processInfoByCommand.set(info.commandId, info)

      projects.forEach((p, i) => {
        commandsByProject.set(p.id, commandLists[i])
        const sts = commandLists[i].map((cmd) => byCommand.get(cmd.id))
        liveStatusByProject.set(p.id, sts.some((s) => s === "running" || s === "starting") ? "running" : sts.some((s) => s === "error") ? "error" : "stopped")
      })

      renderFilteredGrid()
    } catch {
      // Mantem o exibido; proxima mudanca de processo tenta de novo.
    }
  }

  async function handleStartCommand(project, cmd, cardEl) {
    try {
      await window.api.processes.start(cmd.id)
      showToast({ title: `${project.name} iniciando`, text: 'O card mostra quando estiver no ar.' })
    } catch (err) {
      console.error('processes:start failed', err)
      showToast({ title: `Falha ao iniciar "${cmd.label}"`, text: err.message, variant: 'warn' })
      setProjectCardRunState(cardEl, cmd.id, 'stopped')
      void refreshLiveStatuses(lastProjects)
    }
  }

  async function handleStopCommand(project, cmd, cardEl) {
    try {
      await window.api.processes.stop(cmd.id)
      showToast({ title: `${project.name} parando` })
    } catch (err) {
      console.error('processes:stop failed', err)
      showToast({ title: `Falha ao parar "${cmd.label}"`, text: err.message, variant: 'warn' })
      setProjectCardRunState(cardEl, cmd.id, 'running')
      void refreshLiveStatuses(lastProjects)
    }
  }

  async function handleRestartCommand(project, cmd, cardEl) {
    try {
      await window.api.processes.restart(cmd.id)
      showToast({ title: `${project.name} reiniciando` })
    } catch (err) {
      console.error('processes:restart failed', err)
      showToast({ title: `Falha ao reiniciar "${cmd.label}"`, text: err.message, variant: 'warn' })
      void refreshLiveStatuses(lastProjects)
    }
  }



  // Processo iniciou/parou com a lista aberta: atualiza na hora.
  const unsubscribeProcesses = window.api.processes.onEvent(() => {
    void refreshLiveStatuses(lastProjects)
  })

  // Views are swapped wholesale (no unmount hook in this app); detect our
  // own removal from the DOM to unsubscribe proactively instead of
  // relying on the next process event to notice we're stale (which could
  // otherwise stack up a listener per visit to this route).
  const teardownObserver = new MutationObserver(() => {
    if (document.body.contains(section)) return
    teardownObserver.disconnect()
    unsubscribeProcesses()
  })
  teardownObserver.observe(document.getElementById('app'), { childList: true, subtree: true })

  async function handleOpenFolder(project) {
    try {
      const pasta = await escolherPastaDoProjeto(project)
      if (pasta) {
        await window.api.projects.openInFolder(pasta.caminho)
        showToast({ title: pasta.tipo === 'isolada' ? 'Abrindo Produção (cópia isolada)' : 'Abrindo Desenvolvimento (pasta original)' })
      }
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
    const confirmed = await confirmAction({
      title: 'Remover projeto',
      message: `Remover "${project.name}" da lista de projetos?\n\nIsso não apaga nenhum arquivo em disco.`,
      confirmLabel: 'Remover',
      danger: true
    })
    if (!confirmed) return
    try {
      await window.api.projects.delete(project.id)
      await refresh()
      onChanged()
    } catch (err) {
      console.error('projects:delete failed', err)
      showToast({ title: 'Falha ao remover o projeto', text: err.message, variant: 'warn' })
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
