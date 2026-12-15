// "Comandos" section — Stage 3 (select/add/edit/enable/disable/delete)
// + Stage 4 (real execution) + Stage 5 (durable per-command log panel)
// + UX pass (registered commands promoted to primary content, import/
// add forms collapsed behind disclosures, a shared live-status registry
// so the "Visão geral" hero can show the same run controls without a
// second IPC subscription).
//
// Lets the user SELECT which package.json scripts become registered,
// runnable commands, and/or add manual commands (for non-Node
// projects) — fully persisted via api.commands.*. Real Iniciar/Parar/
// Reiniciar controls and live status are wired through api.processes.*
// (which only ever takes a persisted command id — never a raw command
// string). A full Logs panel (components/log-viewer.js) sits under each
// row, backed by the on-disk per-command log file (modules/logs/*):
// stream filter, search, live-tail toggle, configurable limit, and a
// clear action. This section owns the single `processes:event`
// subscription (needed for status pills) and feeds new output lines
// into each row's log viewer via `appendLive` — the log viewer itself
// never polls for live data, only for history/search/pagination.
//
// Shared live registry (see createCommandsRegistry below): both this
// section and the "Visão geral" hero (createCommandsHero) read from the
// same per-project registry instance so there is exactly one
// `processes:event` listener per mounted project-detail view, no matter
// how many tabs render run controls.

import { icon } from '../icons/icons.js'
import { createButton } from '../components/button.js'
import { createLogViewer } from './log-viewer.js'
import { showToast } from './toast.js'

const PROCESS_STATUS_LABEL = {
  stopped: 'Parado',
  starting: 'Iniciando…',
  running: 'Executando',
  exited: 'Encerrado',
  error: 'Erro'
}

// The app re-renders views by replacing DOM subtrees wholesale (see
// renderer/app.js#render), with no explicit unmount hook anywhere in
// this codebase. To avoid stacking up IPC listeners (and leaking
// log-viewer debounce timers) every time the project detail view is
// re-entered, there is at most one registry alive at a time, keyed by
// project id. Both the Comandos tab and the Visão geral hero call
// `getOrCreateRegistry` for the SAME project and get back the SAME
// instance — whichever tab mounts first creates it, the other just
// attaches another render listener. Visiting a different project (or
// leaving the detail view) tears the current one down before a new one
// can be created.
let activeRegistry = null
let activeRegistryProjectId = null

function escapeHtml(value) {
  const div = document.createElement('div')
  div.textContent = value ?? ''
  return div.innerHTML
}

function statusText(proc) {
  const label = PROCESS_STATUS_LABEL[proc.status] ?? proc.status
  if (proc.status === 'exited' && proc.exitCode !== null) {
    return `${label} (código ${proc.exitCode}${proc.signal ? `, sinal ${proc.signal}` : ''})`
  }
  return label
}

/**
 * Owns registered-commands state, process status tracking, the single
 * `processes:event` subscription and the per-command log viewers for
 * one project. Never call this directly — use `getOrCreateRegistry` so
 * the Comandos tab and the Visão geral hero always share the same
 * instance instead of each opening their own subscription.
 *
 * @param {{ project: object }} options
 */
function createCommandsRegistry({ project }) {
  /** @type {object[]} */
  let registeredCommands = []
  /** @type {Map<number, object>} commandId -> latest process status payload */
  const processState = new Map()
  /** @type {Map<number, ReturnType<typeof createLogViewer>>} */
  const logViewers = new Map()
  /** @type {Set<() => void>} fired whenever commands/status change */
  const listeners = new Set()

  let unsubscribeProcessEvents = null

  function notify() {
    for (const fn of listeners) fn()
  }

  function getCommandById(id) {
    return registeredCommands.find((c) => c.id === id)
  }

  function getOrCreateLogViewer(commandId) {
    let viewer = logViewers.get(commandId)
    if (!viewer) {
      viewer = createLogViewer({ commandId })
      logViewers.set(commandId, viewer)
    }
    return viewer
  }

  function wireProcessEvents() {
    if (unsubscribeProcessEvents) return
    unsubscribeProcessEvents = window.api.processes.onEvent((payload) => {
      if (!payload || typeof payload.commandId !== 'number') return
      if (!getCommandById(payload.commandId)) return

      if (payload.type === 'status') {
        processState.set(payload.commandId, {
          status: payload.status,
          exitCode: payload.exitCode ?? null,
          signal: payload.signal ?? null,
          unexpectedExit: payload.unexpectedExit ?? false
        })
        notify()
      } else if (payload.type === 'output') {
        const viewer = logViewers.get(payload.commandId)
        if (viewer) {
          for (const line of payload.chunk.split(/\r?\n/).filter((l, i, arr) => !(i === arr.length - 1 && l === ''))) {
            viewer.appendLive(payload.stream, line)
          }
        }
      } else if (payload.type === 'exit') {
        const cmd = getCommandById(payload.commandId)
        processState.set(payload.commandId, {
          status: 'exited',
          exitCode: payload.exitCode,
          signal: payload.signal,
          unexpectedExit: payload.unexpectedExit
        })
        if (payload.unexpectedExit && cmd) {
          showToast({
            title: `"${cmd.label}" encerrou sozinho`,
            text: payload.exitCode != null ? `Código de saída ${payload.exitCode}` : undefined,
            variant: 'warn'
          })
        }
        notify()
      }
    })
  }

  async function hydrateProcessStatuses() {
    try {
      const statuses = await window.api.processes.listStatuses()
      for (const s of statuses) {
        processState.set(s.commandId, {
          status: s.status,
          exitCode: s.exitCode,
          signal: s.signal,
          unexpectedExit: s.unexpectedExit
        })
      }
    } catch (err) {
      console.error('processes:listStatuses failed', err)
    }
  }

  async function refresh() {
    try {
      registeredCommands = await window.api.commands.list(project.id)
    } catch (err) {
      console.error('commands:list failed', err)
      registeredCommands = []
    }
    await hydrateProcessStatuses()
    wireProcessEvents()
    notify()
  }

  async function start(cmd) {
    try {
      await window.api.processes.start(cmd.id)
    } catch (err) {
      console.error('processes:start failed', err)
      showToast({ title: `Falha ao iniciar "${cmd.label}"`, text: err.message, variant: 'warn' })
      throw err
    }
  }

  async function stop(cmd) {
    try {
      await window.api.processes.stop(cmd.id)
    } catch (err) {
      console.error('processes:stop failed', err)
      showToast({ title: `Falha ao parar "${cmd.label}"`, text: err.message, variant: 'warn' })
      throw err
    }
  }

  async function restart(cmd) {
    try {
      await window.api.processes.restart(cmd.id)
    } catch (err) {
      console.error('processes:restart failed', err)
      showToast({ title: `Falha ao reiniciar "${cmd.label}"`, text: err.message, variant: 'warn' })
      throw err
    }
  }

  const registry = {
    get commands() {
      return registeredCommands
    },
    getCommandById,
    getStatus(commandId) {
      return processState.get(commandId) || { status: 'stopped', exitCode: null, signal: null, unexpectedExit: false }
    },
    getOrCreateLogViewer,
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    refresh,
    start,
    stop,
    restart
  }

  registry.destroy = () => {
    if (unsubscribeProcessEvents) unsubscribeProcessEvents()
    for (const viewer of logViewers.values()) viewer.destroy()
    logViewers.clear()
    listeners.clear()
  }

  return registry
}

/**
 * Returns the single live registry for `project`, creating one if
 * needed. If a registry for a DIFFERENT project is currently active
 * (i.e. the user navigated to another project without this module
 * being told to tear down — defensive only, project-detail-view.js
 * already disposes heavy tabs on navigation) it is torn down first so
 * there is never more than one `processes:event` subscription alive.
 *
 * @param {{ project: object }} options
 */
function getOrCreateRegistry({ project }) {
  if (activeRegistry && activeRegistryProjectId !== project.id) {
    activeRegistry.destroy()
    activeRegistry = null
    activeRegistryProjectId = null
  }
  if (!activeRegistry) {
    activeRegistry = createCommandsRegistry({ project })
    activeRegistryProjectId = project.id
  }
  return activeRegistry
}

/**
 * Tears down the currently active registry (if any), releasing its
 * `processes:event` subscription and log-viewer instances. Call this
 * when leaving the project entirely — project-detail-view.js does this
 * from its own teardown-previous-detail-view hook, matching the pattern
 * every other heavy tab in that file already follows.
 */
export function destroyCommandsRegistry() {
  if (activeRegistry) {
    activeRegistry.destroy()
    activeRegistry = null
    activeRegistryProjectId = null
  }
}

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
 * Small list-editor for args / env rows, shared by the manual-command
 * add + edit forms. Kept generic over 1 column (args) or 2 (env k/v).
 */
function createListEditor({ columns, addLabel }) {
  const wrap = document.createElement('div')
  wrap.className = 'list-editor'

  const rowsHost = document.createElement('div')
  rowsHost.className = 'list-editor__rows'
  wrap.appendChild(rowsHost)

  const rows = []

  function addRow(values = []) {
    const row = document.createElement('div')
    row.className = 'list-editor__row'

    const inputs = columns.map((col, i) => {
      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'field__input'
      input.placeholder = col.placeholder
      input.value = values[i] ?? ''
      row.appendChild(input)
      return input
    })

    const removeBtn = document.createElement('button')
    removeBtn.type = 'button'
    removeBtn.className = 'list-editor__remove'
    removeBtn.innerHTML = icon('trash')
    removeBtn.setAttribute('aria-label', 'Remover')
    removeBtn.addEventListener('click', () => {
      row.remove()
      const idx = rows.indexOf(entry)
      if (idx >= 0) rows.splice(idx, 1)
    })
    row.appendChild(removeBtn)

    const entry = { row, inputs }
    rows.push(entry)
    rowsHost.appendChild(row)
  }

  const addBtn = document.createElement('button')
  addBtn.type = 'button'
  addBtn.className = 'list-editor__add'
  addBtn.innerHTML = `${icon('plus')}<span>${addLabel}</span>`
  addBtn.addEventListener('click', () => addRow())
  wrap.appendChild(addBtn)

  return {
    element: wrap,
    addRow,
    /** @returns {string[][]} non-empty rows, trimmed */
    getValues() {
      return rows
        .map((entry) => entry.inputs.map((input) => input.value.trim()))
        .filter((values) => values.some((v) => v.length > 0))
    }
  }
}

/**
 * A disclosure: a header button (chevron + title + optional count badge)
 * that toggles a body. Collapsed by default unless `startOpen`. Used to
 * hide the "import scripts" picker and the "add manual command" form
 * behind an explicit action once the primary content (registered
 * commands) has something to show.
 *
 * @param {{ title: string, hint?: string, startOpen?: boolean, badge?: string }} options
 */
function createDisclosure({ title, hint, startOpen = false, badge }) {
  const wrap = document.createElement('div')
  wrap.className = 'disclosure'

  const header = document.createElement('button')
  header.type = 'button'
  header.className = 'disclosure__header'

  const chevron = document.createElement('span')
  chevron.className = 'disclosure__chevron'
  header.appendChild(chevron)

  const titleWrap = document.createElement('div')
  titleWrap.className = 'disclosure__title-wrap'
  const titleEl = document.createElement('span')
  titleEl.className = 'disclosure__title'
  titleEl.textContent = title
  titleWrap.appendChild(titleEl)
  if (hint) {
    const hintEl = document.createElement('span')
    hintEl.className = 'disclosure__hint'
    hintEl.textContent = hint
    titleWrap.appendChild(hintEl)
  }
  header.appendChild(titleWrap)

  if (badge) {
    const badgeEl = document.createElement('span')
    badgeEl.className = 'disclosure__badge'
    badgeEl.textContent = badge
    header.appendChild(badgeEl)
  }

  wrap.appendChild(header)

  const body = document.createElement('div')
  body.className = 'disclosure__body'
  wrap.appendChild(body)

  let open = startOpen
  function sync() {
    chevron.innerHTML = icon(open ? 'chevronDown' : 'chevronRight')
    body.style.display = open ? '' : 'none'
    wrap.classList.toggle('is-open', open)
  }
  sync()

  header.addEventListener('click', () => {
    open = !open
    sync()
  })

  return {
    element: wrap,
    body,
    setOpen(value) {
      open = value
      sync()
    },
    isOpen: () => open
  }
}

/**
 * Compact run-control row shared by the commands list and the overview
 * hero: label, source tag, live status pill, Iniciar/Parar/Reiniciar.
 * Does not include the log viewer — callers decide whether to show it.
 *
 * @param {{ cmd: object, registry: ReturnType<typeof createCommandsRegistry>, compact?: boolean, onChange?: () => void }} options
 */
function renderRunControls({ cmd, registry, compact = false }) {
  const proc = registry.getStatus(cmd.id)
  const isRunning = proc.status === 'running' || proc.status === 'starting'

  const row = document.createElement('div')
  row.className = 'run-controls' + (compact ? ' run-controls--compact' : '')

  const info = document.createElement('div')
  info.className = 'run-controls__info'

  const top = document.createElement('div')
  top.className = 'run-controls__top'

  const label = document.createElement('span')
  label.className = 'run-controls__label'
  label.textContent = cmd.label
  top.appendChild(label)

  const statusPill = document.createElement('span')
  statusPill.className = `process-status process-status--${proc.status}`
  statusPill.innerHTML = `<span class="process-status__dot"></span>${escapeHtml(statusText(proc))}`
  top.appendChild(statusPill)

  info.appendChild(top)

  if (!compact) {
    const sourceTag = document.createElement('span')
    sourceTag.className = 'command-row__tag'
    sourceTag.textContent = cmd.source === 'npm-script' ? 'script npm' : 'manual'
    top.appendChild(sourceTag)

    const exec = document.createElement('div')
    exec.className = 'command-row__exec'
    const argsPart = cmd.args.length > 0 ? ` ${cmd.args.join(' ')}` : ''
    exec.textContent = `${cmd.command}${argsPart}`
    info.appendChild(exec)
  }

  row.appendChild(info)

  const actions = document.createElement('div')
  actions.className = 'run-controls__actions'

  const startBtn = createButton({ label: 'Iniciar', variant: 'primary', icon: icon('play') })
  startBtn.disabled = isRunning || !cmd.enabled
  startBtn.addEventListener('click', async () => {
    startBtn.disabled = true
    try {
      await registry.start(cmd)
      showToast({ title: `"${cmd.label}" iniciado` })
    } catch {
      startBtn.disabled = false
    }
  })
  actions.appendChild(startBtn)

  const stopBtn = createButton({ label: 'Parar', variant: 'secondary', icon: icon('stopCircle') })
  stopBtn.disabled = !isRunning
  stopBtn.addEventListener('click', async () => {
    stopBtn.disabled = true
    try {
      await registry.stop(cmd)
      showToast({ title: `"${cmd.label}" parado` })
    } catch {
      stopBtn.disabled = false
    }
  })
  actions.appendChild(stopBtn)

  const restartBtn = createButton({ label: 'Reiniciar', variant: 'secondary', icon: icon('refreshCw') })
  restartBtn.disabled = !cmd.enabled
  restartBtn.addEventListener('click', async () => {
    restartBtn.disabled = true
    try {
      await registry.restart(cmd)
      showToast({ title: `"${cmd.label}" reiniciado` })
    } catch {
      // error toast already shown by registry.restart
    } finally {
      restartBtn.disabled = false
    }
  })
  actions.appendChild(restartBtn)

  row.appendChild(actions)

  if (!cmd.enabled) {
    const disabledNote = document.createElement('span')
    disabledNote.className = 'run-controls__disabled-note'
    disabledNote.textContent = 'Desativado'
    row.appendChild(disabledNote)
  }

  return row
}

/**
 * Compact "hero" for the Visão geral tab: every registered command with
 * prominent run controls + live status, no forms, no log viewers. Reads
 * from the same per-project registry as the Comandos tab so there is
 * only one `processes:event` subscription active at a time.
 *
 * @param {{ project: object, onGoToCommands: () => void }} options
 * @returns {{ element: HTMLElement, dispose: () => void }}
 */
export function createCommandsHero({ project, onGoToCommands }) {
  const registry = getOrCreateRegistry({ project })

  const card = document.createElement('div')
  card.className = 'card commands-hero'

  const titleRow = document.createElement('div')
  titleRow.className = 'section-title-row'
  titleRow.innerHTML = `
    <div>
      <div class="section-title">Executar</div>
      <div class="section-hint">Inicie, pare ou reinicie os comandos deste projeto sem sair da visão geral.</div>
    </div>
  `
  card.appendChild(titleRow)

  const listHost = document.createElement('div')
  listHost.className = 'commands-hero__list'
  card.appendChild(listHost)

  function render() {
    listHost.replaceChildren()
    if (registry.commands.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty-state empty-state--compact'
      empty.innerHTML = `
        <div class="empty-state__icon">${icon('terminal')}</div>
        <div class="empty-state__title">Nenhum comando ainda</div>
        <div class="empty-state__text">Registre um script do package.json ou um comando manual na aba "Comandos" para poder iniciá-lo por aqui.</div>
      `
      const goBtn = createButton({ label: 'Ir para Comandos', variant: 'primary', icon: icon('terminal') })
      goBtn.addEventListener('click', onGoToCommands)
      empty.appendChild(goBtn)
      listHost.appendChild(empty)
      return
    }
    for (const cmd of registry.commands) {
      listHost.appendChild(renderRunControls({ cmd, registry, compact: true }))
    }
  }

  // Subscribe BEFORE refreshing: refresh() already calls notify() once
  // it's done, which is what actually triggers the first render — an
  // extra `.then(render)` here would double-render (and, worse, double
  // -append into scriptsDisclosure.body/listHost, since those render
  // functions don't always start by clearing every child).
  const unsubscribe = registry.subscribe(render)
  registry.refresh()

  return {
    element: card,
    dispose: () => {
      unsubscribe()
      // Note: does NOT call registry.destroy() — the registry is a
      // per-project singleton shared with the Comandos tab (see
      // getOrCreateRegistry). Disposing just this view's render
      // listener is enough; the registry itself is only torn down via
      // destroyCommandsRegistry() when the project detail view as a
      // whole is left (see project-detail-view.js).
    }
  }
}

/**
 * @param {{ project: object }} options
 * @returns {HTMLElement}
 */
export function createCommandsSection({ project }) {
  const registry = getOrCreateRegistry({ project })

  const card = document.createElement('div')
  card.className = 'card'

  const titleRow = document.createElement('div')
  titleRow.className = 'section-title-row'
  titleRow.innerHTML = `
    <div>
      <div class="section-title">Comandos</div>
      <div class="section-hint">
        Um "comando" é algo que este app sabe iniciar, parar e acompanhar —
        um script do package.json ou um programa qualquer. Registre um
        abaixo para controlá-lo com Iniciar/Parar/Reiniciar e ver a saída
        ao vivo.
      </div>
    </div>
  `

  const addBtn = createButton({ label: 'Adicionar comando', variant: 'primary', icon: icon('plus') })
  titleRow.appendChild(addBtn)
  card.appendChild(titleRow)

  const listHost = document.createElement('div')
  listHost.className = 'commands-list'
  card.appendChild(listHost)

  const disclosuresHost = document.createElement('div')
  disclosuresHost.className = 'commands-disclosures'
  card.appendChild(disclosuresHost)

  // ---- "Importar scripts" disclosure -----------------------------------
  const scriptsDisclosure = createDisclosure({
    title: 'Importar scripts do package.json',
    hint: 'Cada script vira um comando registrado, pronto para Iniciar/Parar.'
  })
  disclosuresHost.appendChild(scriptsDisclosure.element)

  // ---- "Adicionar comando manual" disclosure ---------------------------
  const manualDisclosure = createDisclosure({
    title: 'Adicionar comando manual',
    hint: 'Para comandos fora do package.json — qualquer executável + argumentos.'
  })
  disclosuresHost.appendChild(manualDisclosure.element)

  addBtn.addEventListener('click', () => {
    manualDisclosure.setOpen(true)
    manualDisclosure.element.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  })

  let manualFormEl = renderManualForm({ mode: 'create', initial: {} })
  manualDisclosure.body.appendChild(manualFormEl)

  function openEditForm(cmd) {
    const editForm = renderManualForm({ mode: 'edit', initial: cmd })
    manualDisclosure.body.appendChild(editForm)
    manualDisclosure.setOpen(true)
    editForm.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }

  // ---- registered commands list ----------------------------------------

  // Tracks whether the disclosures were force-opened because the
  // project had zero commands, so the FIRST time a command gets
  // registered we can collapse them back automatically (matches "stay
  // open while empty, collapse once there's something to show"). After
  // that first transition the user's own open/close clicks are never
  // overridden again.
  let forcedOpenForEmptyState = false

  function render() {
    renderList()
    renderScriptsSection()
  }

  function renderList() {
    listHost.replaceChildren()

    if (registry.commands.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty-state'
      empty.innerHTML = `
        <div class="empty-state__icon">${icon('terminal')}</div>
        <div class="empty-state__title">Nenhum comando registrado ainda</div>
        <div class="empty-state__text">
          Comece importando os scripts do package.json deste projeto, ou
          adicione um comando manual (útil para projetos que não usam
          Node). Depois de registrado, você controla o comando por aqui —
          iniciar, parar, reiniciar e ver os logs.
        </div>
      `
      listHost.appendChild(empty)
      // With zero commands, both disclosures start open so the user
      // isn't stuck guessing where to go.
      scriptsDisclosure.setOpen(true)
      manualDisclosure.setOpen(true)
      forcedOpenForEmptyState = true
      return
    }

    if (forcedOpenForEmptyState) {
      forcedOpenForEmptyState = false
      scriptsDisclosure.setOpen(false)
      manualDisclosure.setOpen(false)
    }

    for (const cmd of registry.commands) {
      listHost.appendChild(renderCommandRow(cmd))
    }
  }

  function renderCommandRow(cmd) {
    const wrapper = document.createElement('div')
    wrapper.className = 'command-row-wrapper'
    wrapper.dataset.commandId = String(cmd.id)

    const row = document.createElement('div')
    row.className = 'command-row' + (cmd.enabled ? '' : ' command-row--disabled')

    const runControls = renderRunControls({ cmd, registry })
    row.appendChild(runControls)

    const extraActions = document.createElement('div')
    extraActions.className = 'command-row__extra-actions'

    if (cmd.healthUrl) {
      const healthBtn = createButton({ label: 'Verificar HTTP', variant: 'ghost' })
      healthBtn.title = `Testa alcançabilidade HTTP de ${cmd.healthUrl} — separado do status do processo`
      healthBtn.addEventListener('click', async () => {
        healthBtn.disabled = true
        const originalLabel = healthBtn.querySelector('span').textContent
        try {
          const result = await window.api.processes.healthCheck(cmd.id)
          healthBtn.querySelector('span').textContent = result.reachable
            ? `OK (${result.statusCode})`
            : 'Inacessível'
        } catch (err) {
          console.error('processes:healthCheck failed', err)
          healthBtn.querySelector('span').textContent = 'Falhou'
        } finally {
          setTimeout(() => {
            healthBtn.querySelector('span').textContent = originalLabel
            healthBtn.disabled = false
          }, 2500)
        }
      })
      extraActions.appendChild(healthBtn)
    }

    const toggle = document.createElement('label')
    toggle.className = 'switch'
    const toggleInput = document.createElement('input')
    toggleInput.type = 'checkbox'
    toggleInput.checked = cmd.enabled
    toggleInput.setAttribute('aria-label', cmd.enabled ? 'Desativar comando' : 'Ativar comando')
    toggle.appendChild(toggleInput)
    const slider = document.createElement('span')
    slider.className = 'switch__slider'
    toggle.appendChild(slider)
    toggleInput.addEventListener('change', async () => {
      toggleInput.disabled = true
      try {
        await window.api.commands.setEnabled(cmd.id, toggleInput.checked)
        await registry.refresh()
      } catch (err) {
        console.error('commands:setEnabled failed', err)
        toggleInput.checked = !toggleInput.checked
        toggleInput.disabled = false
      }
    })
    extraActions.appendChild(toggle)

    const editBtn = document.createElement('button')
    editBtn.type = 'button'
    editBtn.className = 'icon-btn'
    editBtn.innerHTML = icon('pencil')
    editBtn.setAttribute('aria-label', 'Editar comando')
    editBtn.addEventListener('click', () => openEditForm(cmd))
    extraActions.appendChild(editBtn)

    const deleteBtn = document.createElement('button')
    deleteBtn.type = 'button'
    deleteBtn.className = 'icon-btn icon-btn--danger'
    deleteBtn.innerHTML = icon('trash')
    deleteBtn.setAttribute('aria-label', 'Excluir comando')
    deleteBtn.addEventListener('click', async () => {
      const confirmed = window.confirm(`Excluir o comando "${cmd.label}"?`)
      if (!confirmed) return
      try {
        await window.api.commands.delete(cmd.id)
        await registry.refresh()
        showToast({ title: `"${cmd.label}" excluído` })
      } catch (err) {
        console.error('commands:delete failed', err)
        showToast({ title: `Falha ao excluir "${cmd.label}"`, text: err.message, variant: 'warn' })
      }
    })
    extraActions.appendChild(deleteBtn)

    row.appendChild(extraActions)

    if (cmd.cwd || Object.keys(cmd.env || {}).length > 0) {
      const meta = document.createElement('div')
      meta.className = 'command-row__meta'
      const metaParts = []
      if (cmd.cwd) metaParts.push(`cwd: ${cmd.cwd}`)
      const envKeys = Object.keys(cmd.env || {})
      if (envKeys.length > 0) metaParts.push(`env: ${envKeys.join(', ')}`)
      meta.textContent = metaParts.join('  ·  ')
      row.appendChild(meta)
    }

    if (cmd.unexpectedExit) {
      const unexpectedTag = document.createElement('span')
      unexpectedTag.className = 'command-row__tag command-row__tag--warn'
      unexpectedTag.textContent = 'encerrou sozinho'
      row.appendChild(unexpectedTag)
    }

    wrapper.appendChild(row)

    // Reuses the same log viewer instance across re-renders so an
    // in-progress search/filter survives a status pill update instead
    // of being wiped on every start/stop.
    const logViewer = registry.getOrCreateLogViewer(cmd.id)
    wrapper.appendChild(logViewer.element)

    return wrapper
  }

  // ---- npm scripts selection ------------------------------------------

  let detected = { scripts: [], packageManager: 'npm', hasPackageJson: false }

  async function renderScriptsSection() {
    scriptsDisclosure.body.replaceChildren()

    try {
      detected = await window.api.commands.readPackageScripts(project.id)
    } catch (err) {
      console.error('commands:readPackageScripts failed', err)
      detected = { scripts: [], packageManager: 'npm', hasPackageJson: false }
    }

    if (!detected.hasPackageJson) {
      const hint = document.createElement('div')
      hint.className = 'section-hint'
      hint.textContent = 'Nenhum package.json encontrado neste projeto — use "Adicionar comando manual" abaixo.'
      scriptsDisclosure.body.appendChild(hint)
      scriptsDisclosure.element.style.display = registry.commands.length === 0 ? '' : 'none'
      return
    }
    scriptsDisclosure.element.style.display = ''

    if (detected.scripts.length === 0) {
      const hint = document.createElement('div')
      hint.className = 'section-hint'
      hint.textContent = 'O package.json não declara nenhum script.'
      scriptsDisclosure.body.appendChild(hint)
      return
    }

    const registeredScriptNames = new Set(
      registry.commands.filter((c) => c.source === 'npm-script').map((c) => c.scriptName)
    )
    const pendingCount = detected.scripts.filter((s) => !registeredScriptNames.has(s.name)).length

    const scriptsBadge = document.createElement('span')
    scriptsBadge.className = 'disclosure__badge'
    scriptsBadge.textContent = String(pendingCount)
    const existingBadge = scriptsDisclosure.element.querySelector('.disclosure__header .disclosure__badge')
    if (existingBadge) existingBadge.remove()
    if (pendingCount > 0) scriptsDisclosure.element.querySelector('.disclosure__header').appendChild(scriptsBadge)

    const explainer = document.createElement('div')
    explainer.className = 'section-hint'
    explainer.style.marginBottom = 'var(--space-3)'
    explainer.textContent = `Gerenciador detectado: ${detected.packageManager}. Scripts já registrados aparecem marcados e desativados abaixo — eles continuam editáveis na lista principal.`
    scriptsDisclosure.body.appendChild(explainer)

    const list = document.createElement('div')
    list.className = 'script-pick-list'

    const checkboxes = []

    for (const script of detected.scripts) {
      const alreadyRegistered = registeredScriptNames.has(script.name)

      const item = document.createElement('label')
      item.className = 'script-pick-item' + (alreadyRegistered ? ' script-pick-item--registered' : '')

      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.disabled = alreadyRegistered
      checkbox.checked = alreadyRegistered
      item.appendChild(checkbox)
      checkboxes.push({ name: script.name, checkbox, alreadyRegistered })

      const text = document.createElement('div')
      text.className = 'script-pick-item__text'
      text.innerHTML = `
        <span class="script-pick-item__name">${escapeHtml(script.name)}</span>
        <span class="script-pick-item__raw">${escapeHtml(script.raw)}</span>
      `
      item.appendChild(text)

      if (alreadyRegistered) {
        const badge = document.createElement('span')
        badge.className = 'db-tree__kind'
        badge.textContent = 'registrado'
        item.appendChild(badge)
      }

      list.appendChild(item)
    }

    scriptsDisclosure.body.appendChild(list)

    const addSelectedBtn = createButton({ label: 'Registrar selecionados', variant: 'primary', icon: icon('plus') })
    addSelectedBtn.style.marginTop = 'var(--space-3)'
    addSelectedBtn.addEventListener('click', async () => {
      const toAdd = checkboxes.filter((c) => c.checkbox.checked && !c.alreadyRegistered).map((c) => c.name)
      if (toAdd.length === 0) return
      addSelectedBtn.disabled = true
      try {
        await window.api.commands.addFromScripts(project.id, toAdd, detected.packageManager)
        await registry.refresh()
        showToast({ title: `${toAdd.length} comando${toAdd.length === 1 ? '' : 's'} registrado${toAdd.length === 1 ? '' : 's'}` })
      } catch (err) {
        console.error('commands:addFromScripts failed', err)
        showToast({ title: 'Falha ao registrar scripts', text: err.message, variant: 'warn' })
      } finally {
        addSelectedBtn.disabled = false
      }
    })
    scriptsDisclosure.body.appendChild(addSelectedBtn)
  }

  // ---- manual command form --------------------------------------------

  function renderManualForm({ mode, initial } = { mode: 'create', initial: {} }) {
    const wrap = document.createElement('div')
    wrap.className = 'manual-command-form'

    if (mode === 'create') {
      const note = document.createElement('div')
      note.className = 'field__hint'
      note.style.marginBottom = 'var(--space-3)'
      note.textContent = 'O executável (ex: npm, python3, ./script.sh) e os argumentos ficam separados de propósito — isso evita erros de parsing de aspas/espaços ao iniciar o processo.'
      wrap.appendChild(note)
    }

    const heading = document.createElement('div')
    heading.className = 'section-title'
    heading.style.fontSize = 'var(--text-md)'
    heading.style.marginBottom = 'var(--space-3)'
    heading.textContent = mode === 'create' ? 'Novo comando manual' : `Editar "${initial.label}"`
    wrap.appendChild(heading)

    const fields = document.createElement('div')
    fields.style.display = 'flex'
    fields.style.flexDirection = 'column'
    fields.style.gap = 'var(--space-4)'

    const labelField = createField({ label: 'Rótulo' })
    const labelInput = document.createElement('input')
    labelInput.type = 'text'
    labelInput.className = 'field__input'
    labelInput.placeholder = 'Ex: Build de produção'
    labelInput.value = initial.label ?? ''
    labelField.appendChild(labelInput)
    fields.appendChild(labelField)

    const execRow = document.createElement('div')
    execRow.className = 'field-row'

    const execField = createField({ label: 'Executável', hint: 'Só o binário/comando, sem argumentos' })
    const execInput = document.createElement('input')
    execInput.type = 'text'
    execInput.className = 'field__input'
    execInput.placeholder = 'Ex: npm, python3, ./script.sh'
    execInput.value = initial.command ?? ''
    execField.appendChild(execInput)
    execRow.appendChild(execField)
    fields.appendChild(execRow)

    const argsField = createField({ label: 'Argumentos', hint: 'Um argumento por linha — mantidos separados do executável' })
    const argsEditor = createListEditor({ columns: [{ placeholder: 'Ex: run, build, --flag' }], addLabel: 'Adicionar argumento' })
    for (const arg of initial.args ?? []) argsEditor.addRow([arg])
    if (!initial.args || initial.args.length === 0) argsEditor.addRow()
    argsField.appendChild(argsEditor.element)
    fields.appendChild(argsField)

    const cwdField = createField({ label: 'Diretório de trabalho (opcional)', hint: 'Padrão: diretório do projeto' })
    const cwdInput = document.createElement('input')
    cwdInput.type = 'text'
    cwdInput.className = 'field__input'
    cwdInput.placeholder = project.directory
    cwdInput.value = initial.cwd && initial.cwd !== project.directory ? initial.cwd : ''
    cwdField.appendChild(cwdInput)
    fields.appendChild(cwdField)

    const envField = createField({ label: 'Variáveis de ambiente (opcional)' })
    const envEditor = createListEditor({
      columns: [{ placeholder: 'CHAVE' }, { placeholder: 'valor' }],
      addLabel: 'Adicionar variável'
    })
    for (const [key, value] of Object.entries(initial.env ?? {})) envEditor.addRow([key, value])
    envField.appendChild(envEditor.element)
    fields.appendChild(envField)

    const healthUrlField = createField({
      label: 'URL de verificação HTTP (opcional)',
      hint: 'Alcançabilidade HTTP — não é o mesmo que o status do processo'
    })
    const healthUrlInput = document.createElement('input')
    healthUrlInput.type = 'text'
    healthUrlInput.className = 'field__input'
    healthUrlInput.placeholder = 'Ex: http://localhost:3000/health'
    healthUrlInput.value = initial.healthUrl ?? ''
    healthUrlField.appendChild(healthUrlInput)
    fields.appendChild(healthUrlField)

    const errorEl = document.createElement('div')
    errorEl.className = 'field__error'
    errorEl.style.display = 'none'
    fields.appendChild(errorEl)

    const footer = document.createElement('div')
    footer.className = 'modal-footer'
    footer.style.paddingTop = '0'

    const cancelBtn = createButton({ label: 'Cancelar', variant: 'ghost' })
    cancelBtn.addEventListener('click', () => {
      if (mode === 'edit') {
        wrap.remove()
      } else {
        manualDisclosure.setOpen(false)
      }
    })
    footer.appendChild(cancelBtn)

    const submitBtn = createButton({
      label: mode === 'create' ? 'Adicionar comando' : 'Salvar alterações',
      variant: 'primary'
    })
    footer.appendChild(submitBtn)
    fields.appendChild(footer)

    wrap.appendChild(fields)

    submitBtn.addEventListener('click', async () => {
      errorEl.style.display = 'none'

      const label = labelInput.value.trim()
      const command = execInput.value.trim()
      const args = argsEditor.getValues().map((row) => row[0])
      const cwd = cwdInput.value.trim() || null
      const healthUrl = healthUrlInput.value.trim() || null
      const envRows = envEditor.getValues()
      const env = {}
      for (const [key, value] of envRows) {
        if (!key) continue
        env[key] = value ?? ''
      }

      if (!label) {
        errorEl.textContent = 'Informe um rótulo para o comando.'
        errorEl.style.display = 'block'
        return
      }
      if (!command) {
        errorEl.textContent = 'Informe o executável.'
        errorEl.style.display = 'block'
        return
      }

      submitBtn.disabled = true
      try {
        if (mode === 'create') {
          await window.api.commands.addManual(project.id, { label, command, args, cwd, env, healthUrl })
          labelInput.value = ''
          execInput.value = ''
          argsEditor.element.querySelector('.list-editor__rows').replaceChildren()
          argsEditor.addRow()
          envEditor.element.querySelector('.list-editor__rows').replaceChildren()
          cwdInput.value = ''
          healthUrlInput.value = ''
          manualDisclosure.setOpen(false)
          showToast({ title: `"${label}" registrado` })
        } else {
          await window.api.commands.update(initial.id, { label, command, args, cwd, env, healthUrl })
          wrap.remove()
          showToast({ title: `"${label}" atualizado` })
        }
        await registry.refresh()
      } catch (err) {
        console.error('commands:addManual/update failed', err)
        errorEl.textContent = err?.message || 'Falha ao salvar o comando.'
        errorEl.style.display = 'block'
      } finally {
        submitBtn.disabled = false
      }
    })

    return wrap
  }

  // This tab is never disposed on tab-switch (see project-detail-view.js
  // buildTab — only heavy tabs with open handles/PTYs get a `dispose`),
  // so its render-listener subscription lives as long as the registry
  // itself and is cleaned up together with it by destroyCommandsRegistry
  // when the whole project detail view is left.
  //
  // Subscribe BEFORE refreshing — refresh() calls notify() itself once
  // the command list + process statuses are loaded, so calling render()
  // again afterwards here would double-render.
  registry.subscribe(render)
  registry.refresh()

  return card
}
