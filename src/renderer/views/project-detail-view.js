// Project detail view — a tabbed hub for everything scoped to a single
// project. The global sidebar only keeps Projetos/Terminal/Monitor/
// Ajustes; SQLite, JSON and a per-project Terminal all live INSIDE a
// project now, reached through the tabs below:
//
//   Visão geral      — identity/info header + status + health (what
//                       used to be the whole view before tabs existed)
//   (comandos vivem na Visão geral: hero + "Gerenciar comandos")
//   (ações recolhidas na Visão geral, sem aba própria)
//   Logs             — per-command log viewers (already embedded inside
//                       commands-section.js's rows; this tab surfaces
//                       that same section's log panels front-and-center)
//   Bancos de dados  — the project's discovered .db/.sqlite/.sqlite3
//                       files (from scanDataFiles), opened in the
//                       embedded SQLite explorer (views/sqlite-view.js)
//                       scoped to just this project's databases
//   Arquivos JSON    — the project's discovered .json files, opened in
//                       the embedded JSON editor (views/json-view.js)
//   Terminal         — views/terminal-view.js, PTY cwd following the
//                       server's run origin (isolated copy vs original
//                       folder; stopped asks which, like the editor)
//   Monitor          — intentionally an empty, clearly-marked stub; a
//                       second pass wires per-project resource charts +
//                       RAM governor settings here (see TAB_IDS below —
//                       adding a tab is just one more entry + one more
//                       branch in renderTabBody)
//
// Tabs that mount heavy/stateful views (SQLite handles, PTY sessions)
// are only instantiated on first visit and torn down either when the
// user switches to a different tab or when the whole detail view is
// torn down (back to the gallery / app teardown). This mirrors the
// MutationObserver-based teardown pattern terminal-view.js already
// uses internally; here we additionally need to dispose *before* that,
// the moment the tab itself is hidden, which the observer alone can't
// detect (the element stays in the DOM, just not displayed).

import { icon } from '../icons/icons.js'
import { createButton } from '../components/button.js'
import { createDbTree } from '../components/db-tree.js'
import { createCommandsHero, destroyCommandsRegistry } from '../components/commands-section.js'
import { createActionsSection } from '../components/actions-section.js'
import { createDeploySection } from '../components/deploy-section.js'
import { createEditorButton } from '../components/editor-buttons.js'
import { createAgentPanel } from '../components/agent-panel.js'
import { createBobyFilesTab } from '../components/boby-files.js'
import { createInternetCard } from '../components/internet-card.js'
import { createFolderBadge, decidirPastaTerminal, escolherPastaDoProjeto } from '../components/run-origin.js'
import { showToast } from '../components/toast.js'
import { renderSqliteView } from './sqlite-view.js'
import { renderJsonView } from './json-view.js'
import { createMetricChart } from '../components/metric-chart.js'

const MONITOR_MAX_CHART_POINTS = 120

const PRIORITY_LEVELS = [
  { value: -1, label: 'Baixa' },
  { value: 0, label: 'Normal' },
  { value: 1, label: 'Alta' }
]

function formatBytesHuman(value) {
  if (value == null || Number.isNaN(value)) return null
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = value
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`
}

function formatDateTime(iso) {
  if (!iso) return null
  try {
    return new Date(iso).toLocaleString('pt-BR')
  } catch {
    return iso
  }
}

function formatDuration(seconds) {
  if (seconds == null || Number.isNaN(seconds)) return '--'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (h > 0) return `${h}h ${m}min`
  if (m > 0) return `${m}min`
  return `${Math.floor(seconds)}s`
}

const STATUS_LABEL = {
  stopped: 'Parado',
  running: 'Executando',
  error: 'Erro'
}

const TAB_IDS = {
  OVERVIEW: 'overview',
  DEPLOY: 'deploy',
  SQLITE: 'sqlite',
  JSON: 'json',
  TERMINAL: 'terminal',
  MONITOR: 'monitor',
  BOBY_FILES: 'boby-files'
}

const TABS = [
  { id: TAB_IDS.OVERVIEW, label: 'Visão geral', icon: 'projects' },
  { id: TAB_IDS.DEPLOY, label: 'Produção', icon: 'rocket' },
  { separator: true },
  { id: TAB_IDS.SQLITE, label: 'Bancos de dados', icon: 'sqlite' },
  { id: TAB_IDS.JSON, label: 'Arquivos JSON', icon: 'json' },
  { id: TAB_IDS.TERMINAL, label: 'Terminal', icon: 'terminal' },
  { separator: true },
  { id: TAB_IDS.MONITOR, label: 'Monitor', icon: 'monitor' },
  { id: TAB_IDS.BOBY_FILES, label: 'Arquivos da Boby', icon: 'file' }
]

// Same rationale as components/commands-section.js: there's no unmount
// hook in this app (views are swapped via replaceChildren), so each new
// detail view instance tears down the previous one's subscription +
// any heavy tab content (PTY sessions, open db handles) before building
// its own.
let unsubscribePreviousLiveSummary = null
let teardownPreviousHeavyTabs = null

/**
 * @param {{ project: object, onBack: () => void }} options
 */
export function renderProjectDetailView({ project, onBack }) {
  if (unsubscribePreviousLiveSummary) {
    unsubscribePreviousLiveSummary()
    unsubscribePreviousLiveSummary = null
  }
  if (teardownPreviousHeavyTabs) {
    teardownPreviousHeavyTabs()
    teardownPreviousHeavyTabs = null
  }
  // commands-section.js keeps a single per-project `processes:event`
  // registry shared by the Comandos tab and the Visão geral hero; tear
  // it down here too so leaving this project (or re-entering it) never
  // leaves a stale subscription from the previous project around.
  destroyCommandsRegistry()

  const section = document.createElement('section')
  section.className = 'project-detail'

  // Boby à direita, dividindo a tela com o projeto: painel lateral em
  // altura total, conteúdo do projeto encolhe pra caber. Fechar
  // devolve a largura toda; o botão Boby reabre. Largura arrastável
  // pela divisória e lembrada.
  const layout = document.createElement('div')
  layout.className = 'project-layout'
  const mainColumn = document.createElement('div')
  mainColumn.className = 'project-layout__main'
  const resizeHandle = document.createElement('div')
  resizeHandle.className = 'agent-panel-resize'
  resizeHandle.title = 'Arrastar pra mudar a largura do Boby'
  resizeHandle.hidden = true
  let agentPanel = null
  let panelWidth = Number(localStorage.getItem('homelab:bobyPanelWidth')) || 360
  function applyPanelWidth(width, { save = false } = {}) {
    const layoutWidth = layout.clientWidth || window.innerWidth
    const maxWidth = Math.max(280, Math.min(560, layoutWidth - 320))
    panelWidth = Math.round(Math.min(Math.max(280, width), maxWidth))
    layout.style.setProperty('--boby-panel-width', `${panelWidth}px`)
    if (save) localStorage.setItem('homelab:bobyPanelWidth', String(panelWidth))
  }
  applyPanelWidth(panelWidth)
  resizeHandle.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = panelWidth
    resizeHandle.setPointerCapture(event.pointerId)
    document.body.classList.add('is-resizing-boby')
    const onMove = (moveEvent) => applyPanelWidth(startWidth + (startX - moveEvent.clientX))
    const onUp = () => {
      resizeHandle.removeEventListener('pointermove', onMove)
      resizeHandle.removeEventListener('pointerup', onUp)
      resizeHandle.removeEventListener('pointercancel', onUp)
      document.body.classList.remove('is-resizing-boby')
      applyPanelWidth(panelWidth, { save: true })
    }
    resizeHandle.addEventListener('pointermove', onMove)
    resizeHandle.addEventListener('pointerup', onUp)
    resizeHandle.addEventListener('pointercancel', onUp)
  })
  resizeHandle.addEventListener('dblclick', () => applyPanelWidth(360, { save: true }))
  const agentToggleBtn = createButton({ label: 'Boby', variant: 'secondary' })
  // Chat em tela cheia: painel ocupa a área toda do projeto, mesmo
  // elemento (conversa/stream intactos). Estado lembrado, igual ao
  // abrir/fechar e à largura.
  let agentExpanded = localStorage.getItem('homelab:agentPanelExpanded') === '1'
  function applyAgentExpanded() {
    layout.classList.toggle('project-layout--boby-full', agentExpanded && Boolean(agentPanel))
    resizeHandle.hidden = !agentPanel || agentExpanded
  }
  function setAgentExpanded(expanded) {
    agentExpanded = Boolean(expanded)
    localStorage.setItem('homelab:agentPanelExpanded', agentExpanded ? '1' : '0')
    applyAgentExpanded()
  }
  layout.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && agentExpanded && agentPanel) {
      agentPanel.setExpanded(false)
      setAgentExpanded(false)
    }
  })
  function setAgentOpen(open) {
    localStorage.setItem('homelab:agentPanelOpen', open ? '1' : '0')
    agentToggleBtn.style.display = open ? 'none' : ''
    if (open && !agentPanel) {
      agentPanel = createAgentPanel({
        project,
        expanded: agentExpanded,
        onCollapse: () => setAgentOpen(false),
        onExpandChange: setAgentExpanded
      })
      layout.appendChild(agentPanel.element)
      applyPanelWidth(panelWidth)
    } else if (!open && agentPanel) {
      agentPanel.dispose()
      agentPanel.element.remove()
      agentPanel = null
    }
    applyAgentExpanded()
  }
  agentToggleBtn.addEventListener('click', () => setAgentOpen(true))
  layout.append(mainColumn, resizeHandle)
  section.appendChild(layout)

  const backBtn = document.createElement('button')
  backBtn.type = 'button'
  backBtn.className = 'detail-back'
  backBtn.innerHTML = `${icon('arrowLeft')}<span>Projetos</span>`
  backBtn.addEventListener('click', onBack)
  mainColumn.appendChild(backBtn)

  const header = document.createElement('div')
  header.className = 'view-header'
  header.style.marginTop = 'var(--space-3)'

  const identity = document.createElement('div')
  identity.className = 'detail-identity'
  identity.innerHTML = `
    <div class="project-card__icon" style="width:56px;height:56px;font-size:26px;background:${project.color || 'var(--color-accent)'}">
      ${project.icon || project.name.charAt(0).toUpperCase()}
    </div>
    <div>
      <h1 class="view-header__title">${escapeHtml(project.name)}</h1>
      <p class="view-header__subtitle">Desenvolvimento (pasta original): ${escapeHtml(project.directory)}</p>
    </div>
  `
  header.appendChild(identity)

  const headerActions = document.createElement('div')
  headerActions.className = 'view-header__actions'
  const openFolderBtn = createButton({ label: 'Abrir pasta…', variant: 'secondary', icon: icon('folder') })
  openFolderBtn.addEventListener('click', async () => {
    try {
      const pasta = await escolherPastaDoProjeto(project)
      if (pasta) {
        await window.api.projects.openInFolder(pasta.caminho)
        showToast({ title: pasta.tipo === 'isolada' ? 'Abrindo Produção (cópia isolada)' : 'Abrindo Desenvolvimento (pasta original)' })
      }
    } catch (err) {
      console.error('projects:openInFolder failed', err)
    }
  })
  headerActions.appendChild(agentToggleBtn)
  headerActions.appendChild(openFolderBtn)
  const editorBtn = createEditorButton({ project })
  headerActions.appendChild(editorBtn.element)
  header.appendChild(headerActions)

  mainColumn.appendChild(header)

  // ---- Segmented tab bar ----------------------------------------------
  const tabBar = document.createElement('div')
  tabBar.className = 'detail-tabs'
  mainColumn.appendChild(tabBar)

  const tabBody = document.createElement('div')
  tabBody.className = 'detail-tab-body'
  mainColumn.appendChild(tabBody)

  let activeTabId = TAB_IDS.OVERVIEW
  /** @type {Map<string, { element: HTMLElement, dispose?: () => void }>} tabId -> mounted content, kept so switching tabs doesn't rebuild heavy views (sqlite/terminal) needlessly unless explicitly disposed */
  const mounted = new Map()

  function disposeTab(tabId) {
    const entry = mounted.get(tabId)
    if (entry?.dispose) {
      try {
        entry.dispose()
      } catch (err) {
        console.error(`project-detail: dispose "${tabId}" failed`, err)
      }
    }
    mounted.delete(tabId)
  }

  function disposeAllTabs() {
    for (const tabId of Array.from(mounted.keys())) disposeTab(tabId)
  }
  teardownPreviousHeavyTabs = disposeAllTabs

  function renderTabBar() {
    tabBar.replaceChildren()
    for (const tab of TABS) {
      if (tab.separator) {
        const sep = document.createElement('span')
        sep.className = 'detail-tab-sep'
        tabBar.appendChild(sep)
        continue
      }
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'detail-tab' + (tab.id === activeTabId ? ' is-active' : '')
      btn.innerHTML = `${icon(tab.icon)}<span>${tab.label}</span>`
      btn.addEventListener('click', () => switchTab(tab.id))
      tabBar.appendChild(btn)
    }
  }

  function switchTab(tabId) {
    if (tabId === activeTabId) return
    // Heavy tabs (open db handles, PTY sessions) are torn down the
    // moment the user navigates away from them — only lightweight tabs
    // (overview/commands/actions/logs, which own no external resources
    // beyond IPC subscriptions already deduped by their own modules)
    // stay cached in `mounted` across switches.
    disposeTab(activeTabId)
    activeTabId = tabId
    renderTabBar()
    renderTabBody()
  }

  function renderTabBody() {
    tabBody.replaceChildren()
    let entry = mounted.get(activeTabId)
    if (!entry) {
      entry = buildTab(activeTabId)
      mounted.set(activeTabId, entry)
    }
    // Purely visual fade/slide-in on the newly shown tab body, applied
    // directly to `entry.element` (never a wrapper) so teardown logic
    // that watches that exact node — e.g. terminal-view.js's
    // MutationObserver checking `document.body.contains(root)` — keeps
    // working unmodified. Re-triggers on every switch, including when
    // a tab was already cached in `mounted` from a previous visit:
    // removing the class first (even if absent) and re-adding it next
    // frame restarts the transition each time rather than only once.
    entry.element.classList.remove('detail-tab-transition', 'is-entered')
    // Force a reflow so the class removal above is committed before we
    // re-add it — otherwise the browser can coalesce both mutations
    // into one style recalc and skip the transition on repeat visits.
    void entry.element.offsetWidth
    entry.element.classList.add('detail-tab-transition')
    tabBody.appendChild(entry.element)
    requestAnimationFrame(() => entry.element.classList.add('is-entered'))
  }

  function buildTab(tabId) {
    switch (tabId) {
      case TAB_IDS.OVERVIEW:
        return buildOverviewTab()
      case TAB_IDS.DEPLOY:
        return createDeploySection({ project, loadDataFileTree })
      case TAB_IDS.SQLITE:
        return buildSqliteTab()
      case TAB_IDS.JSON:
        return buildJsonTab()
      case TAB_IDS.TERMINAL:
        return buildTerminalTab()
      case TAB_IDS.MONITOR:
        return buildMonitorTab()
      case TAB_IDS.BOBY_FILES:
        return createBobyFilesTab({ project })
      default:
        return { element: document.createElement('div') }
    }
  }

  // ---- Visão geral tab --------------------------------------------------

  // ---- Origem dos arquivos de dados ---------------------------------
  // Lista, visualizador e download seguem a origem vigente, igual
  // terminal/editor: servidor rodando manda (produção = cópia isolada,
  // onde mora o banco designado preservado; original =
  // desenvolvimento); parado com cópia existente, a pessoa escolhe
  // explicitamente. Antes lia sempre a pasta original — em produção
  // o usuário via/editava/baixava o banco de desenvolvimento achando
  // que era o de produção.
  let dataOriginChoice = null // 'isolada' | 'original' (escolha quando parado)
  let dataOriginStatePromise = null
  function resolveDataOriginState() {
    if (!dataOriginStatePromise) {
      dataOriginStatePromise = (async () => {
        let info = null
        let running = false
        try {
          const [deployInfo, cmds, statuses] = await Promise.all([
            window.api.deploy.getInfo(project.id),
            window.api.commands.list(project.id),
            window.api.processes.listStatuses()
          ])
          info = deployInfo
          const ids = new Set(cmds.map((c) => c.id))
          running = statuses.some(
            (st) => ids.has(st.commandId) && (st.status === 'running' || st.status === 'starting')
          )
          var statusesDoProjeto = statuses.filter((st) => ids.has(st.commandId))
        } catch { info = null }
        const decisao = decidirPastaTerminal(info, running, statusesDoProjeto)
        return { info, running, decisao }
      })()
    }
    return dataOriginStatePromise
  }

  /** Origem efetiva ou null se parado e ainda sem escolha. */
  async function effectiveDataOrigin() {
    const { info, running, decisao } = await resolveDataOriginState()
    let tipo = null
    if (decisao.acao === 'abrir') tipo = decisao.tipo
    else tipo = dataOriginChoice
    if (!tipo) return { tipo: null, caminho: null, info, running, precisaEscolher: true }
    const caminho = tipo === 'isolada' && info?.snapshotDir ? info.snapshotDir : project.directory
    if (tipo === 'isolada' && !info?.snapshotDir) tipo = 'original'
    return { tipo, caminho, info, running, precisaEscolher: false }
  }

  function dataOriginBar(origem, { onChoose } = {}) {
    const barra = document.createElement('div')
    barra.className = `terminal-origin-bar terminal-origin-bar--${origem.tipo === 'isolada' ? 'isolated' : 'original'}`
    const rotulo = document.createElement('span')
    rotulo.textContent = 'Arquivos de dados de:'
    barra.append(rotulo, createFolderBadge({ tipo: origem.tipo, caminho: origem.caminho }))
    const nota = document.createElement('span')
    nota.className = 'terminal-origin-bar__nota'
    nota.textContent = origem.tipo === 'isolada'
      ? 'É o banco de produção (preservado ao aplicar). Abrir, editar e baixar mexem nele.'
      : 'É o banco de desenvolvimento, da pasta original.'
    barra.appendChild(nota)
    if (onChoose && origem.info?.snapshotDir && !origem.running) {
      const trocar = document.createElement('button')
      trocar.type = 'button'
      trocar.className = 'btn btn--secondary'
      trocar.textContent = origem.tipo === 'isolada' ? 'Ver os da pasta original' : 'Ver os de produção'
      trocar.addEventListener('click', () => onChoose(origem.tipo === 'isolada' ? 'original' : 'isolada'))
      barra.appendChild(trocar)
    }
    return barra
  }

  function dataOriginAsk(onChoose) {
    const box = document.createElement('div')
    box.className = 'terminal-origin-ask'
    const titulo = document.createElement('p')
    titulo.className = 'terminal-origin-ask__titulo'
    titulo.textContent = 'O servidor está parado. Você quer ver os arquivos de dados de onde?'
    box.appendChild(titulo)
    const opcoes = document.createElement('div')
    opcoes.className = 'terminal-origin-ask__opcoes'
    resolveDataOriginState().then(({ info }) => {
      const isoladaBtn = document.createElement('button')
      isoladaBtn.type = 'button'
      isoladaBtn.className = 'btn btn--secondary terminal-origin-ask__btn'
      isoladaBtn.append(createFolderBadge({ tipo: 'isolada', caminho: info?.snapshotDir }))
      isoladaBtn.addEventListener('click', () => onChoose('isolada'))
      const originalBtn = document.createElement('button')
      originalBtn.type = 'button'
      originalBtn.className = 'btn btn--secondary terminal-origin-ask__btn'
      originalBtn.append(createFolderBadge({ tipo: 'original', caminho: project.directory }))
      originalBtn.addEventListener('click', () => onChoose('original'))
      opcoes.append(isoladaBtn, originalBtn)
    })
    box.appendChild(opcoes)
    const nota = document.createElement('p')
    nota.className = 'terminal-origin-ask__nota'
    nota.textContent = 'Produção é a cópia isolada, onde o servidor grava de verdade. Pasta original é o desenvolvimento.'
    box.appendChild(nota)
    return box
  }

  function buildOverviewTab() {
    const wrap = document.createElement('div')

    // Primeiro o que importa: ligar/desligar. Detalhe técnico depois, pequeno.
    const hero = createCommandsHero({ project })
    wrap.appendChild(hero.element)

    // Internet logo abaixo do Servidor: ligar/desligar e o link,
    // sem jargão. O motor fica escondido no main.
    const internetCard = createInternetCard({ project })
    wrap.appendChild(internetCard.element)

    // Ações (botões personalizados) recolhidas: sem aba própria.
    const actionsCard = document.createElement('div')
    actionsCard.className = 'card'
    actionsCard.style.marginTop = 'var(--space-4)'
    const actionsTitleRow = document.createElement('div')
    actionsTitleRow.className = 'section-title-row'
    actionsTitleRow.innerHTML = `
      <div>
        <div class="section-title">Ações</div>
        <div class="section-hint">Botões personalizados deste projeto — backup, testes, limpar temporários.</div>
      </div>
    `
    const actionsToggle = createButton({ label: 'Abrir', variant: 'ghost', icon: icon('bolt') })
    actionsTitleRow.appendChild(actionsToggle)
    actionsCard.appendChild(actionsTitleRow)
    const actionsHost = document.createElement('div')
    actionsHost.hidden = true
    actionsCard.appendChild(actionsHost)
    let actionsEl = null
    actionsToggle.addEventListener('click', () => {
      const opening = actionsHost.hidden
      if (opening && !actionsEl) {
        actionsEl = createActionsSection({
          projectId: project.id,
          scopeLabel: 'Botões personalizados para este projeto — iniciar servidor, backup, limpar temporários, rodar testes, qualquer script.',
          emptyHint: 'Nenhuma ação cadastrada ainda para este projeto.',
          formTitle: 'Adicionar ação',
          defaultCwd: project.directory
        })
        actionsEl.classList.add('commands-manage')
        actionsHost.appendChild(actionsEl)
      }
      actionsHost.hidden = !opening
      actionsToggle.querySelector('span:last-child').textContent = opening ? 'Fechar' : 'Abrir'
    })
    wrap.appendChild(actionsCard)

    const infoCard = document.createElement('div')
    infoCard.className = 'card detail-details'
    infoCard.innerHTML = `
      <div class="detail-details__row"><span>Estado</span><strong id="live-process-summary">Verificando…</strong></div>
      <div class="detail-details__row"><span>Pasta original (desenvolvimento)</span><code>${escapeHtml(project.directory)}</code></div>
      ${project.tech ? `<div class="detail-details__row"><span>Tecnologia</span><strong>${escapeHtml(project.tech)}</strong></div>` : ''}
      ${project.port ? `<div class="detail-details__row"><span>Porta</span><strong>:${project.port}</strong></div>` : ''}
    `
    infoCard.style.marginTop = 'var(--space-4)'
    wrap.appendChild(infoCard)
    const liveSummaryEl = infoCard.querySelector('#live-process-summary')

    const dbSectionWrap = document.createElement('div')
    dbSectionWrap.style.marginTop = 'var(--space-5)'

    const dbCard = document.createElement('div')
    dbCard.className = 'card'

    const titleRow = document.createElement('div')
    titleRow.className = 'section-title-row'
    titleRow.innerHTML = `
      <div>
        <div class="section-title">Arquivos de dados</div>
        <div class="section-hint">
          Clique num arquivo para abrir na aba dele.
        </div>
      </div>
    `
    dbCard.appendChild(titleRow)

    const originHost = document.createElement('div')
    dbCard.appendChild(originHost)
    const treeHost = document.createElement('div')
    treeHost.innerHTML = `<div class="db-tree-empty">Procurando arquivos de dados…</div>`
    dbCard.appendChild(treeHost)

    dbSectionWrap.appendChild(dbCard)
    wrap.appendChild(dbSectionWrap)

    // Live aggregate across this project's registered commands — separate
    // concept from the persisted `project.status` field (which the user
    // sets manually). "Em execução" here means at least one of this
    // project's commands has a running child process right now.

    async function refreshLiveSummary() {
      let commands = []
      try {
        commands = await window.api.commands.list(project.id)
      } catch {
        return
      }
      if (commands.length === 0) return

      const statuses = await Promise.all(
        commands.map((cmd) =>
          window.api.processes.status(cmd.id).catch(() => ({ status: 'stopped', unexpectedExit: false }))
        )
      )

      const runningCount = statuses.filter((s) => s.status === 'running' || s.status === 'starting').length
      const hasUnexpectedExit = statuses.some((s) => s.status === 'exited' && s.unexpectedExit)

      let cls = 'stopped'
      let label = 'Nenhum em execução'
      if (runningCount > 0) {
        cls = 'running'
        label = `${runningCount} em execução`
      } else if (hasUnexpectedExit) {
        cls = 'error'
        label = 'Encerrou inesperadamente'
      }

      liveSummaryEl.textContent = cls === 'running' ? `● No ar (${label})` : cls === 'error' ? '● Caiu — veja os logs em Gerenciar comandos' : '○ Parado'
      liveSummaryEl.className = `detail-state detail-state--${cls}`
    }

    refreshLiveSummary()
    unsubscribePreviousLiveSummary = window.api.processes.onEvent((payload) => {
      if (payload && (payload.type === 'status' || payload.type === 'exit')) {
        refreshLiveSummary()
      }
    })

    async function renderDataFiles() {
      const origem = await effectiveDataOrigin()
      if (origem.precisaEscolher) {
        originHost.replaceChildren()
        treeHost.replaceChildren(dataOriginAsk((tipo) => {
          dataOriginChoice = tipo
          renderDataFiles()
        }))
        return
      }
      originHost.replaceChildren(dataOriginBar(origem, {
        onChoose: (tipo) => { dataOriginChoice = tipo; renderDataFiles() }
      }))
      treeHost.innerHTML = `<div class="db-tree-empty">Procurando arquivos de dados…</div>`
      try {
        const tree = await loadDataFileTree(origem)
        treeHost.replaceChildren(
          createDbTree({
            tree,
            onOpenFile: (filePath) => {
              const isJson = filePath.toLowerCase().endsWith('.json')
              switchTab(isJson ? TAB_IDS.JSON : TAB_IDS.SQLITE)
            }
          })
        )
      } catch (err) {
        console.error('projects:scanDataFiles failed', err)
        treeHost.innerHTML = `<div class="db-tree-empty">Falha ao buscar arquivos de dados: ${escapeHtml(err.message)}</div>`
      }
    }
    renderDataFiles()

    return {
      element: wrap,
      dispose: () => { hero.dispose(); internetCard.dispose() }
    }
  }

  // ---- Shared: discover this project's data files once, cached --------
  const dataFileTreeByOrigin = new Map()
  function loadDataFileTree(origem) {
    const chave = origem.caminho
    if (!dataFileTreeByOrigin.has(chave)) {
      dataFileTreeByOrigin.set(chave, window.api.projects.scanDataFiles(chave))
    }
    return dataFileTreeByOrigin.get(chave)
  }

  function collectPathsByKind(node, kind, out = []) {
    if (!node) return out
    if (node.type === 'file') {
      if (node.kind === kind) out.push(node.path)
      return out
    }
    for (const child of node.children || []) collectPathsByKind(child, kind, out)
    return out
  }

  // ---- Bancos de dados tab ------------------------------------------
  function buildSqliteTab() {
    const wrap = document.createElement('div')
    const hintHost = document.createElement('div')
    hintHost.className = 'section-hint'
    hintHost.style.marginBottom = 'var(--space-3)'
    hintHost.textContent = 'Bancos encontrados neste projeto abrem automaticamente abaixo.'
    wrap.appendChild(hintHost)

    const viewHost = document.createElement('div')
    wrap.appendChild(viewHost)

    let sqliteOpenPaths = []
    let viewElement = null
    const originHost = document.createElement('div')
    wrap.insertBefore(originHost, viewHost)

    function closeSqlitePaths(paths) {
      for (const path of paths) {
        window.api.sqlite.listOpen()
          .then((open) => {
            const match = open.find((d) => d.path === path)
            if (match) return window.api.sqlite.close(match.id)
          })
          .catch((err) => console.error('sqlite:close failed', err))
      }
    }

    async function loadSqlite() {
      // Trocar de origem fecha os bancos da origem anterior: handle
      // de produção não fica aberto escondido atrás do de dev.
      closeSqlitePaths(sqliteOpenPaths)
      sqliteOpenPaths = []
      const origem = await effectiveDataOrigin()
      if (origem.precisaEscolher) {
        viewHost.replaceChildren(dataOriginAsk((tipo) => { dataOriginChoice = tipo; loadSqlite() }))
        return
      }
      originHost.replaceChildren(dataOriginBar(origem, {
        onChoose: (tipo) => { dataOriginChoice = tipo; loadSqlite() }
      }))
      const tree = await loadDataFileTree(origem)
      {
        sqliteOpenPaths = collectPathsByKind(tree, 'sqlite')
        if (sqliteOpenPaths.length === 0) {
          hintHost.textContent = 'Nenhum arquivo .db, .sqlite ou .sqlite3 encontrado nesta origem.'
        }
        viewElement = renderSqliteView({ initialPaths: sqliteOpenPaths })
        viewHost.replaceChildren(viewElement)
      }
    }
    loadSqlite().catch((err) => {
      console.error('projects:scanDataFiles failed', err)
      hintHost.textContent = `Falha ao buscar bancos de dados: ${err.message}`
    })

    return {
      element: wrap,
      dispose: () => closeSqlitePaths(sqliteOpenPaths)
    }
  }

  // ---- Arquivos JSON tab --------------------------------------------
  function buildJsonTab() {
    const wrap = document.createElement('div')
    const hintHost = document.createElement('div')
    hintHost.className = 'section-hint'
    hintHost.style.marginBottom = 'var(--space-3)'
    wrap.appendChild(hintHost)

    const pickerHost = document.createElement('div')
    pickerHost.style.marginBottom = 'var(--space-3)'
    wrap.appendChild(pickerHost)

    const originHost = document.createElement('div')
    wrap.appendChild(originHost)
    const viewHost = document.createElement('div')
    wrap.appendChild(viewHost)

    async function loadJson() {
      const origem = await effectiveDataOrigin()
      if (origem.precisaEscolher) {
        viewHost.replaceChildren(dataOriginAsk((tipo) => { dataOriginChoice = tipo; loadJson() }))
        return
      }
      originHost.replaceChildren(dataOriginBar(origem, {
        onChoose: (tipo) => { dataOriginChoice = tipo; loadJson() }
      }))
      const tree = await loadDataFileTree(origem)
      {
        const jsonPaths = collectPathsByKind(tree, 'json')
        if (jsonPaths.length === 0) {
          hintHost.textContent = 'Nenhum arquivo .json encontrado nesta origem.'
          viewHost.replaceChildren(renderJsonView())
          return
        }

        hintHost.textContent = `${jsonPaths.length} arquivo${jsonPaths.length === 1 ? '' : 's'} JSON encontrado${jsonPaths.length === 1 ? '' : 's'} neste projeto:`

        const list = document.createElement('div')
        list.className = 'script-pick-list'
        for (const filePath of jsonPaths) {
          const item = document.createElement('button')
          item.type = 'button'
          item.className = 'script-pick-item'
          item.style.width = '100%'
          item.style.textAlign = 'left'
          item.style.cursor = 'pointer'
          item.innerHTML = `
            <div class="script-pick-item__text">
              <span class="script-pick-item__name">${escapeHtml(filePath.split(/[/\\]/).pop())}</span>
              <span class="script-pick-item__raw">${escapeHtml(filePath)}</span>
            </div>
          `
          item.addEventListener('click', () => {
            viewHost.replaceChildren(renderJsonView({ openPath: filePath }))
          })
          list.appendChild(item)
        }
        pickerHost.replaceChildren(list)

        // Auto-open the first discovered file so the tab is immediately useful.
        viewHost.replaceChildren(renderJsonView({ openPath: jsonPaths[0] }))
      }
    }
    loadJson().catch((err) => {
      console.error('projects:scanDataFiles failed', err)
      hintHost.textContent = `Falha ao buscar arquivos JSON: ${err.message}`
      viewHost.replaceChildren(renderJsonView())
    })

    return { element: wrap }
  }

  // ---- Terminal tab ---------------------------------------------------
  // Mesma regra do botão do editor (decisão do Caio): servidor rodando
  // na cópia isolada → terminal abre nela; rodando na original → abre
  // nela; parado → pergunta qual pasta (cópia só se existir). O selo
  // no topo diz onde abriu: Produção (vermelho) ou Desenvolvimento
  // (azul), com o caminho. Antes abria sempre na pasta original, mesmo
  // com o servidor rodando isolado — comando digitado ali mexia no
  // desenvolvimento achando que era produção, e vice-versa.
  function buildTerminalTab() {
    const wrap = document.createElement('div')
    wrap.className = 'detail-terminal-wrap'
    let terminalEl = null
    let disposed = false

    const carregando = document.createElement('div')
    carregando.className = 'terminal-origin-ask'
    carregando.textContent = 'Verificando de onde o servidor está rodando…'
    wrap.appendChild(carregando)

    function abrirTerminal(tipo, caminho) {
      if (disposed || terminalEl) return
      wrap.replaceChildren()
      const barra = document.createElement('div')
      barra.className = `terminal-origin-bar terminal-origin-bar--${tipo === 'isolada' ? 'isolated' : 'original'}`
      const rotulo = document.createElement('span')
      rotulo.textContent = 'Terminal aberto em:'
      barra.append(rotulo, createFolderBadge({ tipo, caminho }))
      const nota = document.createElement('span')
      nota.className = 'terminal-origin-bar__nota'
      nota.textContent =
        tipo === 'isolada'
          ? 'Comandos aqui mexem na cópia de produção.'
          : 'Comandos aqui mexem na pasta original.'
      barra.appendChild(nota)
      wrap.appendChild(barra)
      // xterm só carrega ao abrir a aba Terminal (code-split).
      terminalEl = document.createElement('div')
      wrap.appendChild(terminalEl)
      import('./terminal-view.js')
        .then((m) => {
          if (disposed || !terminalEl.isConnected) return
          const real = m.renderTerminalView({ cwd: caminho })
          terminalEl.replaceWith(real)
          terminalEl = real
        })
        .catch((err) => console.error('terminal-view lazy failed', err))
    }

    function perguntarPasta(info) {
      if (disposed) return
      wrap.replaceChildren()
      const box = document.createElement('div')
      box.className = 'terminal-origin-ask'
      const titulo = document.createElement('p')
      titulo.className = 'terminal-origin-ask__titulo'
      titulo.textContent = 'O servidor está parado. Em qual pasta você quer abrir o terminal?'
      box.appendChild(titulo)

      const opcoes = document.createElement('div')
      opcoes.className = 'terminal-origin-ask__opcoes'
      const originalBtn = document.createElement('button')
      originalBtn.type = 'button'
      originalBtn.className = 'btn btn--secondary terminal-origin-ask__btn'
      originalBtn.append(
        createFolderBadge({ tipo: 'original', caminho: project.directory })
      )
      originalBtn.addEventListener('click', () => abrirTerminal('original', project.directory))
      const isoladaBtn = document.createElement('button')
      isoladaBtn.type = 'button'
      isoladaBtn.className = 'btn btn--secondary terminal-origin-ask__btn'
      isoladaBtn.append(createFolderBadge({ tipo: 'isolada', caminho: info.snapshotDir }))
      isoladaBtn.addEventListener('click', () => abrirTerminal('isolada', info.snapshotDir))
      opcoes.append(originalBtn, isoladaBtn)
      box.appendChild(opcoes)

      const nota = document.createElement('p')
      nota.className = 'terminal-origin-ask__nota'
      nota.textContent =
        'Na cópia isolada os comandos mexem na produção; na pasta original, no desenvolvimento.'
      box.appendChild(nota)
      wrap.appendChild(box)
    }

    ;(async () => {
      let info = null
      let running = false
      let statusesDoProjeto = []
      try {
        const [deployInfo, cmds, statuses] = await Promise.all([
          window.api.deploy.getInfo(project.id),
          window.api.commands.list(project.id),
          window.api.processes.listStatuses()
        ])
        info = deployInfo
        const ids = new Set(cmds.map((c) => c.id))
        statusesDoProjeto = statuses.filter((st) => ids.has(st.commandId))
        running = statusesDoProjeto.some(
          (s) => s.status === 'running' || s.status === 'starting'
        )
      } catch {
        // Sem conseguir conferir, abre na original com o selo dizendo
        // isso — nunca finge que é a cópia isolada.
        info = null
      }
      if (disposed) return
      const decisao = decidirPastaTerminal(info, running, statusesDoProjeto)
      if (decisao.acao === 'perguntar' && info?.snapshotDir) {
        perguntarPasta(info)
      } else if (decisao.acao === 'abrir' && decisao.tipo === 'isolada' && info?.snapshotDir) {
        abrirTerminal('isolada', info.snapshotDir)
      } else {
        abrirTerminal('original', project.directory)
      }
    })()

    return {
      element: wrap,
      // terminal-view.js already tears itself down (kills PTYs, disposes
      // xterm, unsubscribes) via its own internal MutationObserver the
      // moment `terminalEl` leaves the DOM — which happens naturally
      // when this wrapper is removed from tabBody (tab switch) or the
      // whole section is replaced (leaving the project). `disposed`
      // also stops the async folder resolution above from mounting a
      // terminal (and spawning a PTY) after the tab already went away.
      dispose: () => {
        disposed = true
        terminalEl?.remove()
      }
    }
  }

  // ---- Monitor tab ------------------------------------------------------
  // Per-project resource monitoring: live RSS/CPU charts seeded from
  // projectHistory, a peaks panel, a daily report table, and a form to
  // edit this project's RAM governor settings (priority/ramLimitMb/
  // autoManage). All numbers come straight from window.api.projmon —
  // no simulated data; a project that never ran shows honest empty
  // states instead of zeros.
  function buildMonitorTab() {
    const wrap = document.createElement('div')
    wrap.className = 'project-monitor'

    // -- Charts ------------------------------------------------------
    const chartsGrid = document.createElement('div')
    chartsGrid.className = 'project-monitor__charts'

    function accentColor() {
      return getComputedStyle(document.body).getPropertyValue('--color-accent').trim() || '#0a84ff'
    }
    function dangerColor() {
      return getComputedStyle(document.body).getPropertyValue('--color-danger').trim() || '#ff3b30'
    }

    const ramChart = createMetricChart({
      title: 'Memória (RSS)',
      seriesLabels: ['RAM'],
      seriesColors: [accentColor()],
      // Series values are stored in MB (see ingestSample below), so
      // format via formatBytesHuman on the MB->bytes conversion to get
      // a human-readable MB/GB string rather than misreading MB as B.
      valueFormatter: (v) => (v == null ? '--' : formatBytesHuman(v * 1024 * 1024) ?? '--'),
      maxPoints: MONITOR_MAX_CHART_POINTS
    })
    const cpuChart = createMetricChart({
      title: 'CPU (%)',
      seriesLabels: ['CPU %'],
      seriesColors: [dangerColor()],
      valueFormatter: (v) => `${v.toFixed(0)}%`,
      maxPoints: MONITOR_MAX_CHART_POINTS
    })
    chartsGrid.appendChild(ramChart.element)
    chartsGrid.appendChild(cpuChart.element)
    wrap.appendChild(chartsGrid)

    // -- Headroom bar (live RSS vs configured limit) ------------------
    const headroomCard = document.createElement('div')
    headroomCard.className = 'card'
    headroomCard.innerHTML = `
      <div class="section-title-row">
        <div>
          <div class="section-title">Uso atual</div>
          <div class="section-hint">RAM (RSS) deste projeto agora, comparado ao limite configurado abaixo.</div>
        </div>
      </div>
    `
    const headroomBar = document.createElement('div')
    headroomBar.className = 'headroom-bar'
    headroomBar.innerHTML = `
      <div class="headroom-bar__row">
        <span class="headroom-current">Sem leituras ainda</span>
        <span class="headroom-limit"></span>
      </div>
      <div class="headroom-bar__track"><div class="headroom-bar__fill" style="width:0%"></div></div>
    `
    headroomCard.appendChild(headroomBar)
    wrap.appendChild(headroomCard)
    const headroomCurrentEl = headroomBar.querySelector('.headroom-current')
    const headroomLimitEl = headroomBar.querySelector('.headroom-limit')
    const headroomFillEl = headroomBar.querySelector('.headroom-bar__fill')

    function updateHeadroom(rssBytes, ramLimitMb) {
      if (rssBytes != null) {
        headroomCurrentEl.textContent = `${formatBytesHuman(rssBytes)} em uso`
      }
      if (ramLimitMb != null) {
        headroomLimitEl.textContent = `limite: ${ramLimitMb} MB`
        if (rssBytes != null) {
          const limitBytes = ramLimitMb * 1024 * 1024
          const percent = Math.max(0, Math.min(100, (rssBytes / limitBytes) * 100))
          headroomFillEl.style.width = `${percent}%`
          headroomFillEl.classList.toggle('headroom-bar__fill--warn', percent >= 85)
        }
      } else {
        headroomLimitEl.textContent = 'sem limite configurado'
        headroomFillEl.style.width = '0%'
        headroomFillEl.classList.remove('headroom-bar__fill--warn')
      }
    }

    // -- Peaks panel ---------------------------------------------------
    const peaksCard = document.createElement('div')
    peaksCard.className = 'card'
    peaksCard.innerHTML = `
      <div class="section-title-row">
        <div>
          <div class="section-title">Picos</div>
          <div class="section-hint">Maiores valores já registrados para este projeto.</div>
        </div>
      </div>
    `
    const peaksGrid = document.createElement('div')
    peaksGrid.className = 'project-monitor__peaks'
    peaksCard.appendChild(peaksGrid)
    wrap.appendChild(peaksCard)

    function renderPeaks(peaks) {
      peaksGrid.replaceChildren()
      peaksGrid.classList.remove('is-entered')
      peaksGrid.classList.add('enter')
      requestAnimationFrame(() => peaksGrid.classList.add('is-entered'))
      if (!peaks) {
        const empty = document.createElement('div')
        empty.className = 'empty-state'
        empty.innerHTML = `
          <div class="empty-state__icon">${icon('monitor')}</div>
          <div class="empty-state__title">Sem dados ainda</div>
          <div class="empty-state__text">Este projeto ainda não foi executado pelo app — inicie um comando para começar a coletar métricas.</div>
        `
        peaksGrid.appendChild(empty)
        return
      }
      const ramCard = document.createElement('div')
      ramCard.className = 'peak-card'
      const ramText = formatBytesHuman(peaks.peak_rss_bytes)
      ramCard.innerHTML = `
        <div class="peak-card__label">Pico de RAM</div>
        <div class="peak-card__value${ramText == null ? ' peak-card__value--unavailable' : ''}">${ramText ?? 'indisponível'}</div>
        <div class="peak-card__meta">${peaks.peak_rss_at ? formatDateTime(peaks.peak_rss_at) : ''}</div>
      `
      peaksGrid.appendChild(ramCard)

      const cpuCard = document.createElement('div')
      cpuCard.className = 'peak-card'
      const cpuText = peaks.peak_cpu != null ? `${peaks.peak_cpu.toFixed(1)}%` : null
      cpuCard.innerHTML = `
        <div class="peak-card__label">Pico de CPU</div>
        <div class="peak-card__value${cpuText == null ? ' peak-card__value--unavailable' : ''}">${cpuText ?? 'indisponível'}</div>
        <div class="peak-card__meta">${peaks.peak_cpu_at ? formatDateTime(peaks.peak_cpu_at) : ''}</div>
      `
      peaksGrid.appendChild(cpuCard)
    }

    // -- Daily report table ----------------------------------------------
    const dailyCard = document.createElement('div')
    dailyCard.className = 'card'
    dailyCard.innerHTML = `
      <div class="section-title-row">
        <div>
          <div class="section-title">Relatório diário</div>
          <div class="section-hint">Resumo por dia: pico de RAM/CPU, tempo ativo, reinícios e saídas inesperadas.</div>
        </div>
      </div>
    `
    const dailyHost = document.createElement('div')
    dailyCard.appendChild(dailyHost)
    wrap.appendChild(dailyCard)

    function renderDailyReports(reports) {
      if (!reports || reports.length === 0) {
        dailyHost.innerHTML = `<div class="db-tree-empty">Nenhum relatório diário ainda.</div>`
        return
      }
      const table = document.createElement('table')
      table.className = 'daily-report-table'
      table.innerHTML = `
        <thead>
          <tr>
            <th>Dia</th>
            <th class="num">Pico RAM</th>
            <th class="num">Pico CPU</th>
            <th class="num">Tempo ativo</th>
            <th class="num">Reinícios</th>
            <th class="num">Saídas inesperadas</th>
          </tr>
        </thead>
        <tbody></tbody>
      `
      const tbody = table.querySelector('tbody')
      const sorted = [...reports].sort((a, b) => (a.day < b.day ? 1 : -1))
      for (const r of sorted) {
        const tr = document.createElement('tr')
        const ram = formatBytesHuman(r.peak_rss_bytes) ?? '--'
        const cpu = r.peak_cpu != null ? `${r.peak_cpu.toFixed(1)}%` : '--'
        const exitsCls = r.unexpected_exits > 0 ? ' exits-warn' : ''
        tr.innerHTML = `
          <td>${escapeHtml(r.day)}</td>
          <td class="num">${ram}</td>
          <td class="num">${cpu}</td>
          <td class="num">${formatDuration(r.uptime_seconds)}</td>
          <td class="num">${r.restarts ?? 0}</td>
          <td class="num${exitsCls}">${r.unexpected_exits ?? 0}</td>
        `
        tbody.appendChild(tr)
      }
      table.classList.add('enter')
      dailyHost.replaceChildren(table)
      requestAnimationFrame(() => table.classList.add('is-entered'))
    }

    // -- RAM settings for this project ------------------------------------
    const settingsCard = document.createElement('div')
    settingsCard.className = 'card'
    settingsCard.innerHTML = `
      <div class="section-title-row">
        <div>
          <div class="section-title">Gerenciamento de RAM deste projeto</div>
          <div class="section-hint">
            O limite é um teto leve, verificado com base no uso real de
            memória (RSS). Com "gerenciar automaticamente" ligado, o
            governador global pode encerrar este projeto (respeitando a
            prioridade — menor prioridade primeiro) quando a memória do
            sistema estiver sob pressão, ou quando este projeto
            ultrapassar seu próprio limite.
          </div>
        </div>
      </div>
    `
    const settingsForm = document.createElement('div')
    settingsForm.className = 'project-ram-settings'
    settingsCard.appendChild(settingsForm)
    wrap.appendChild(settingsCard)

    // Priority segmented control.
    const priorityRow = document.createElement('div')
    priorityRow.className = 'project-ram-settings__row'
    priorityRow.innerHTML = `
      <div class="project-ram-settings__field">
        <div class="field__label">Prioridade</div>
        <div class="field__hint">Projetos com prioridade mais baixa são encerrados primeiro.</div>
      </div>
    `
    const priorityGroup = document.createElement('div')
    priorityGroup.className = 'priority-group'
    const priorityButtons = PRIORITY_LEVELS.map((level) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'priority-group__option'
      btn.textContent = level.label
      btn.dataset.value = String(level.value)
      priorityGroup.appendChild(btn)
      return btn
    })
    priorityRow.appendChild(priorityGroup)
    settingsForm.appendChild(priorityRow)

    let currentPriority = 0
    function syncPrioritySelection() {
      for (const btn of priorityButtons) {
        btn.classList.toggle('is-selected', Number(btn.dataset.value) === currentPriority)
      }
    }
    for (const btn of priorityButtons) {
      btn.addEventListener('click', () => {
        currentPriority = Number(btn.dataset.value)
        syncPrioritySelection()
      })
    }

    // RAM limit (MB) input.
    const limitRow = document.createElement('div')
    limitRow.className = 'project-ram-settings__row'
    limitRow.innerHTML = `
      <div class="project-ram-settings__field">
        <div class="field__label">Limite de RAM (MB)</div>
        <div class="field__hint">Deixe em branco para não aplicar limite.</div>
      </div>
    `
    const limitInput = document.createElement('input')
    limitInput.type = 'number'
    limitInput.min = '1'
    limitInput.step = '1'
    limitInput.className = 'field__input'
    limitInput.placeholder = 'Sem limite'
    limitInput.style.maxWidth = '140px'
    limitRow.appendChild(limitInput)
    settingsForm.appendChild(limitRow)

    // Auto-manage toggle.
    const autoRow = document.createElement('div')
    autoRow.className = 'project-ram-settings__row'
    autoRow.innerHTML = `
      <div class="project-ram-settings__field" style="max-width:420px">
        <div class="field__label">Gerenciar automaticamente</div>
        <div class="field__hint">Permite que o app encerre este projeto automaticamente sob pressão de RAM (apenas projetos com esta opção ligada entram no governador).</div>
      </div>
    `
    const autoToggle = document.createElement('label')
    autoToggle.className = 'switch'
    const autoInput = document.createElement('input')
    autoInput.type = 'checkbox'
    autoInput.setAttribute('aria-label', 'Gerenciar automaticamente')
    autoToggle.appendChild(autoInput)
    const autoSlider = document.createElement('span')
    autoSlider.className = 'switch__slider'
    autoToggle.appendChild(autoSlider)
    autoRow.appendChild(autoToggle)
    settingsForm.appendChild(autoRow)

    // Save row.
    const saveRow = document.createElement('div')
    saveRow.className = 'project-monitor__save-row'
    const saveBtn = createButton({ label: 'Salvar', variant: 'primary' })
    saveRow.appendChild(saveBtn)
    const saveNote = document.createElement('span')
    saveNote.className = 'project-monitor__save-note'
    saveRow.appendChild(saveNote)
    settingsForm.appendChild(saveRow)

    let currentRamLimitMb = null

    async function loadSettings() {
      try {
        const settings = await window.api.projmon.getProjectSettings(project.id)
        currentPriority = settings.priority
        currentRamLimitMb = settings.ramLimitMb
        syncPrioritySelection()
        limitInput.value = settings.ramLimitMb != null ? String(settings.ramLimitMb) : ''
        autoInput.checked = settings.autoManage
        updateHeadroom(latestRssBytes, settings.ramLimitMb)
      } catch (err) {
        console.error('projmon:getProjectSettings failed', err)
      }
    }

    saveBtn.addEventListener('click', async () => {
      const rawLimit = limitInput.value.trim()
      let ramLimitMb = null
      if (rawLimit !== '') {
        const parsed = Number.parseInt(rawLimit, 10)
        if (!Number.isInteger(parsed) || parsed <= 0) {
          saveNote.textContent = 'Limite inválido — use um número inteiro positivo de MB.'
          saveNote.classList.remove('project-monitor__save-note--ok')
          return
        }
        ramLimitMb = parsed
      }
      saveBtn.disabled = true
      saveNote.textContent = 'Salvando…'
      saveNote.classList.remove('project-monitor__save-note--ok')
      try {
        const updated = await window.api.projmon.setProjectSettings(project.id, {
          priority: currentPriority,
          ramLimitMb,
          autoManage: autoInput.checked
        })
        currentRamLimitMb = updated.ramLimitMb
        updateHeadroom(latestRssBytes, updated.ramLimitMb)
        saveNote.textContent = 'Salvo.'
        saveNote.classList.add('project-monitor__save-note--ok')
      } catch (err) {
        console.error('projmon:setProjectSettings failed', err)
        saveNote.textContent = `Falha ao salvar: ${err.message}`
        saveNote.classList.remove('project-monitor__save-note--ok')
      } finally {
        saveBtn.disabled = false
      }
    })

    // -- History buffers for the two charts (bounded) --------------------
    let xs = []
    let ramSeries = []
    let cpuSeries = []
    let sampleIndex = 0
    let latestRssBytes = null

    function pushBounded(arr, value) {
      arr.push(value)
      if (arr.length > MONITOR_MAX_CHART_POINTS) arr.shift()
    }

    function redrawCharts() {
      ramChart.setData(xs, [ramSeries])
      cpuChart.setData(xs, [cpuSeries])
    }

    function ingestSample(sample, { redraw = true } = {}) {
      if (!sample) return
      latestRssBytes = sample.rssBytes
      pushBounded(xs, sampleIndex++)
      pushBounded(ramSeries, sample.rssBytes != null ? sample.rssBytes / (1024 * 1024) : null)
      pushBounded(cpuSeries, sample.cpuPercent)
      if (redraw) redrawCharts()
      updateHeadroom(latestRssBytes, currentRamLimitMb)
    }

    function seedFromHistory(history) {
      xs = []
      ramSeries = []
      cpuSeries = []
      sampleIndex = 0
      const recent = history.slice(-MONITOR_MAX_CHART_POINTS)
      for (const sample of recent) ingestSample(sample, { redraw: false })
      redrawCharts()
    }

    // -- Wire up live subscription + initial seed -------------------------
    let unsubscribeSample = () => {}
    let unsubscribeTheme = () => {}

    async function bootstrap() {
      try {
        await window.api.projmon.start()
      } catch (err) {
        console.error('projmon:start failed', err)
      }

      try {
        const history = await window.api.projmon.projectHistory(project.id)
        if (Array.isArray(history) && history.length > 0) {
          seedFromHistory(history)
        }
      } catch (err) {
        console.error('projmon:projectHistory failed', err)
      }

      try {
        const peaks = await window.api.projmon.peaks(project.id)
        renderPeaks(peaks)
      } catch (err) {
        console.error('projmon:peaks failed', err)
        renderPeaks(null)
      }

      try {
        const reports = await window.api.projmon.dailyReports(project.id, {})
        renderDailyReports(reports)
      } catch (err) {
        console.error('projmon:dailyReports failed', err)
        renderDailyReports([])
      }

      await loadSettings()

      unsubscribeSample = window.api.projmon.onSample((payload) => {
        if (payload.projectId !== project.id) return
        ingestSample(payload)
      })
    }

    unsubscribeTheme = window.api.theme.onChange(() => {
      requestAnimationFrame(() => {
        ramChart.refreshTheme()
        cpuChart.refreshTheme()
      })
    })

    bootstrap()

    return {
      element: wrap,
      dispose: () => {
        unsubscribeSample()
        unsubscribeTheme()
        ramChart.destroy()
        cpuChart.destroy()
      }
    }
  }

  renderTabBar()
  renderTabBody()
  setAgentOpen(localStorage.getItem('homelab:agentPanelOpen') !== '0')

  return section
}

function escapeHtml(value) {
  const div = document.createElement('div')
  div.textContent = value ?? ''
  return div.innerHTML
}
