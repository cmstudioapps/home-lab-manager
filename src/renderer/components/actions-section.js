// "Ações" section — Stage 6.
//
// Renders a list of user-configured action buttons (persisted `actions`
// rows — see main/modules/actions/*) with Run/Stop controls, an
// add/edit form, and an optional live output panel. Used both:
//   - scoped to a project (project-detail-view.js passes `projectId`)
//   - globally for Quick Actions (actions-view.js passes `projectId: null`)
//
// The renderer NEVER sends a raw command to run — every run/stop call
// references a persisted action id; main loads the row and decides what
// to spawn (see api.actions.* in preload/index.js). This section owns
// the single `actions:event` subscription needed for status pills +
// live output, same pattern as components/commands-section.js.

import { icon } from '../icons/icons.js'
import { createButton } from './button.js'

const RUN_STATUS_LABEL = {
  idle: 'Ocioso',
  starting: 'Iniciando…',
  running: 'Executando',
  exited: 'Concluído',
  error: 'Erro'
}

const ICON_PICKER_OPTIONS = ['bolt', 'play', 'rocket', 'wrench', 'refreshCw', 'archiveBox', 'beaker', 'trash', 'terminal', 'database']

// The app re-renders views by replacing DOM subtrees wholesale, with no
// explicit unmount hook anywhere in this codebase. To avoid stacking up
// IPC listeners every time a view is re-entered, each new section
// instance tears down the previous one's subscription before creating
// its own. Tracked per "scope" (project vs global) since both kinds of
// sections could theoretically coexist across different views, but in
// practice only one is ever mounted at a time.
let unsubscribePrevious = null

function escapeHtml(value) {
  const div = document.createElement('div')
  div.textContent = value ?? ''
  return div.innerHTML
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

/** Small list-editor for args / env rows, shared with commands-section.js's pattern. */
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

function createIconPicker(initialIcon) {
  const wrap = document.createElement('div')
  wrap.className = 'emoji-grid'
  let selected = initialIcon && ICON_PICKER_OPTIONS.includes(initialIcon) ? initialIcon : ICON_PICKER_OPTIONS[0]

  const buttons = ICON_PICKER_OPTIONS.map((name) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'emoji-option' + (name === selected ? ' is-selected' : '')
    btn.innerHTML = icon(name)
    btn.style.display = 'flex'
    btn.setAttribute('aria-label', name)
    btn.addEventListener('click', () => {
      selected = name
      for (const b of buttons) b.classList.remove('is-selected')
      btn.classList.add('is-selected')
    })
    wrap.appendChild(btn)
    return btn
  })

  return {
    element: wrap,
    getValue: () => selected
  }
}

/**
 * @param {{ projectId: number|null, scopeLabel: string, emptyHint: string,
 *           formTitle: string, defaultCwd?: string|null }} options
 * - `projectId: null` renders the global Quick Actions scope.
 * - `defaultCwd` pre-fills/placeholders the cwd field (e.g. the
 *   project's directory) — purely a UX hint, never enforced.
 * @returns {HTMLElement}
 */
export function createActionsSection({ projectId, scopeLabel, emptyHint, formTitle, defaultCwd = null }) {
  if (unsubscribePrevious) {
    unsubscribePrevious()
    unsubscribePrevious = null
  }

  const card = document.createElement('div')
  card.className = 'card'

  const titleRow = document.createElement('div')
  titleRow.className = 'section-title-row'
  titleRow.innerHTML = `
    <div>
      <div class="section-title">Ações</div>
      <div class="section-hint">${escapeHtml(scopeLabel)}</div>
    </div>
  `
  card.appendChild(titleRow)

  const formHost = document.createElement('div')
  card.appendChild(formHost)

  const listHost = document.createElement('div')
  listHost.className = 'commands-list'
  listHost.style.marginTop = 'var(--space-4)'
  card.appendChild(listHost)

  let actions = []
  /** @type {Map<number, object>} actionId -> latest run status payload */
  const runState = new Map()
  /** @type {Map<number, string[]>} actionId -> bounded in-memory output lines (not persisted, mirrors Stage-4 ring buffer idea) */
  const outputLines = new Map()
  const OUTPUT_CAP = 500

  function getActionById(id) {
    return actions.find((a) => a.id === id)
  }

  function appendOutputLine(actionId, stream, line) {
    let lines = outputLines.get(actionId)
    if (!lines) {
      lines = []
      outputLines.set(actionId, lines)
    }
    lines.push({ stream, line })
    if (lines.length > OUTPUT_CAP) lines.shift()
  }

  function updateActionRow(actionId) {
    const row = listHost.querySelector(`[data-action-id="${actionId}"]`)
    const action = getActionById(actionId)
    if (row && action) row.replaceWith(renderActionRow(action))
  }

  let unsubscribeEvents = null
  function wireEvents() {
    if (unsubscribeEvents) return
    unsubscribeEvents = window.api.actions.onEvent((payload) => {
      if (!payload || typeof payload.actionId !== 'number') return
      if (!getActionById(payload.actionId)) return

      if (payload.type === 'status') {
        runState.set(payload.actionId, {
          status: payload.status,
          exitCode: payload.exitCode ?? null,
          signal: payload.signal ?? null
        })
        updateActionRow(payload.actionId)
      } else if (payload.type === 'output') {
        for (const line of payload.chunk.split(/\r?\n/).filter((l, i, arr) => !(i === arr.length - 1 && l === ''))) {
          appendOutputLine(payload.actionId, payload.stream, line)
        }
        const panel = listHost.querySelector(`[data-action-id="${payload.actionId}"] .log-viewer__body[data-live-output]`)
        if (panel) {
          const atBottom = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 24
          const lineEl = document.createElement('div')
          lineEl.className = `log-viewer__line log-viewer__line--${payload.stream}`
          lineEl.textContent = payload.chunk.replace(/\r?\n$/, '')
          panel.appendChild(lineEl)
          while (panel.children.length > OUTPUT_CAP) panel.firstElementChild?.remove()
          if (atBottom) panel.scrollTop = panel.scrollHeight
        }
      } else if (payload.type === 'exit') {
        runState.set(payload.actionId, {
          status: 'exited',
          exitCode: payload.exitCode,
          signal: payload.signal,
          success: payload.success
        })
        updateActionRow(payload.actionId)
      }
    })
    unsubscribePrevious = unsubscribeEvents
  }

  async function hydrateRunStatuses() {
    await Promise.all(
      actions.map(async (a) => {
        try {
          const s = await window.api.actions.status(a.id)
          runState.set(a.id, s)
        } catch {
          // leave default idle state
        }
      })
    )
  }

  async function hydrateOutputBuffers() {
    await Promise.all(
      actions
        .filter((a) => a.showOutput)
        .map(async (a) => {
          try {
            const buf = await window.api.actions.output(a.id)
            outputLines.set(a.id, buf.map((entry) => ({ stream: entry.stream, line: entry.line })))
          } catch {
            // ignore
          }
        })
    )
  }

  async function refresh() {
    try {
      actions = await window.api.actions.list(projectId)
    } catch (err) {
      console.error('actions:list failed', err)
      actions = []
    }
    await hydrateRunStatuses()
    await hydrateOutputBuffers()
    wireEvents()
    renderList()
  }

  function renderList() {
    listHost.replaceChildren()

    if (actions.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'db-tree-empty'
      empty.textContent = emptyHint
      listHost.appendChild(empty)
      return
    }

    for (const action of actions) {
      listHost.appendChild(renderActionRow(action))
    }
  }

  function renderActionRow(action) {
    const run = runState.get(action.id) || { status: 'idle', exitCode: null, signal: null }
    const isRunning = run.status === 'running' || run.status === 'starting'

    const row = document.createElement('div')
    row.className = 'command-row'

    const main = document.createElement('div')
    main.className = 'command-row__main'

    const top = document.createElement('div')
    top.className = 'command-row__top'

    if (action.icon) {
      const iconWrap = document.createElement('span')
      iconWrap.style.display = 'flex'
      iconWrap.style.width = '16px'
      iconWrap.style.height = '16px'
      iconWrap.style.color = 'var(--color-text-secondary)'
      iconWrap.innerHTML = icon(action.icon)
      top.appendChild(iconWrap)
    }

    const label = document.createElement('span')
    label.className = 'command-row__label'
    label.textContent = action.name
    top.appendChild(label)

    const statusPill = document.createElement('span')
    statusPill.className = `process-status process-status--${statusToClass(run.status)}`
    let statusText = RUN_STATUS_LABEL[run.status] ?? run.status
    if (run.status === 'exited' && run.exitCode !== null) {
      statusText += run.exitCode === 0 ? ' (sucesso)' : ` (falhou, código ${run.exitCode})`
    }
    statusPill.innerHTML = `<span class="process-status__dot"></span>${statusText}`
    top.appendChild(statusPill)

    main.appendChild(top)

    if (action.description) {
      const desc = document.createElement('div')
      desc.className = 'command-row__meta'
      desc.textContent = action.description
      main.appendChild(desc)
    }

    const exec = document.createElement('div')
    exec.className = 'command-row__exec'
    const argsPart = action.args.length > 0 ? ` ${action.args.join(' ')}` : ''
    exec.textContent = `${action.command}${argsPart}`
    main.appendChild(exec)

    const meta = document.createElement('div')
    meta.className = 'command-row__meta'
    const metaParts = []
    if (action.cwd) metaParts.push(`cwd: ${action.cwd}`)
    const envKeys = Object.keys(action.env || {})
    if (envKeys.length > 0) metaParts.push(`env: ${envKeys.join(', ')}`)
    if (action.confirm) metaParts.push('requer confirmação')
    meta.textContent = metaParts.join('  ·  ')
    if (metaParts.length > 0) main.appendChild(meta)

    row.appendChild(main)

    const actionsRow = document.createElement('div')
    actionsRow.className = 'command-row__actions'

    const runBtn = createButton({ label: 'Executar', variant: 'primary', icon: icon('play') })
    runBtn.disabled = isRunning
    runBtn.addEventListener('click', async () => {
      if (action.confirm) {
        const confirmed = window.confirm(`Executar a ação "${action.name}"?\n\n${action.command} ${action.args.join(' ')}`)
        if (!confirmed) return
      }
      runBtn.disabled = true
      try {
        if (action.showOutput) outputLines.set(action.id, [])
        await window.api.actions.run(action.id)
      } catch (err) {
        console.error('actions:run failed', err)
        window.alert(`Falha ao executar: ${err.message}`)
        runBtn.disabled = false
      }
    })
    actionsRow.appendChild(runBtn)

    const stopBtn = createButton({ label: 'Parar', variant: 'secondary', icon: icon('stopCircle') })
    stopBtn.disabled = !isRunning
    stopBtn.addEventListener('click', async () => {
      stopBtn.disabled = true
      try {
        await window.api.actions.stop(action.id)
      } catch (err) {
        console.error('actions:stop failed', err)
        window.alert(`Falha ao parar: ${err.message}`)
        stopBtn.disabled = false
      }
    })
    actionsRow.appendChild(stopBtn)

    const editBtn = document.createElement('button')
    editBtn.type = 'button'
    editBtn.className = 'icon-btn'
    editBtn.innerHTML = icon('pencil')
    editBtn.setAttribute('aria-label', 'Editar ação')
    editBtn.addEventListener('click', () => openEditForm(action))
    actionsRow.appendChild(editBtn)

    const deleteBtn = document.createElement('button')
    deleteBtn.type = 'button'
    deleteBtn.className = 'icon-btn icon-btn--danger'
    deleteBtn.innerHTML = icon('trash')
    deleteBtn.setAttribute('aria-label', 'Excluir ação')
    deleteBtn.addEventListener('click', async () => {
      const confirmed = window.confirm(`Excluir a ação "${action.name}"?`)
      if (!confirmed) return
      try {
        await window.api.actions.delete(action.id)
        await refresh()
      } catch (err) {
        console.error('actions:delete failed', err)
        window.alert(`Falha ao excluir: ${err.message}`)
      }
    })
    actionsRow.appendChild(deleteBtn)

    row.appendChild(actionsRow)

    const wrapper = document.createElement('div')
    wrapper.className = 'command-row-wrapper'
    wrapper.dataset.actionId = String(action.id)
    wrapper.appendChild(row)

    if (action.showOutput) {
      wrapper.appendChild(renderOutputPanel(action))
    }

    return wrapper
  }

  function renderOutputPanel(action) {
    const panelWrap = document.createElement('div')
    panelWrap.className = 'log-viewer'

    const toolbar = document.createElement('div')
    toolbar.className = 'log-viewer__toolbar'
    const label = document.createElement('span')
    label.className = 'field__label'
    label.textContent = 'Saída'
    toolbar.appendChild(label)
    panelWrap.appendChild(toolbar)

    const body = document.createElement('div')
    body.className = 'log-viewer__body'
    body.setAttribute('data-live-output', '1')

    const lines = outputLines.get(action.id) || []
    if (lines.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'log-viewer__empty'
      empty.textContent = 'Sem saída ainda.'
      body.appendChild(empty)
    } else {
      for (const { stream, line } of lines) {
        const lineEl = document.createElement('div')
        lineEl.className = `log-viewer__line log-viewer__line--${stream}`
        lineEl.textContent = line
        body.appendChild(lineEl)
      }
      body.scrollTop = body.scrollHeight
    }

    panelWrap.appendChild(body)
    return panelWrap
  }

  function statusToClass(status) {
    if (status === 'running' || status === 'starting') return status
    if (status === 'exited') return 'exited'
    if (status === 'error') return 'error'
    return 'stopped'
  }

  // ---- add/edit form ----------------------------------------------

  function openEditForm(action) {
    formHost.replaceChildren(renderForm({ mode: 'edit', initial: action }))
    formHost.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }

  function renderForm({ mode, initial } = { mode: 'create', initial: {} }) {
    const wrap = document.createElement('div')
    wrap.className = 'card manual-command-form'
    wrap.style.marginTop = 'var(--space-4)'
    wrap.style.background = 'var(--color-bg)'

    const heading = document.createElement('div')
    heading.className = 'section-title'
    heading.style.fontSize = 'var(--text-md)'
    heading.style.marginBottom = 'var(--space-3)'
    heading.textContent = mode === 'create' ? formTitle : `Editar "${initial.name}"`
    wrap.appendChild(heading)

    const fields = document.createElement('div')
    fields.style.display = 'flex'
    fields.style.flexDirection = 'column'
    fields.style.gap = 'var(--space-4)'

    const iconField = createField({ label: 'Ícone' })
    const iconPicker = createIconPicker(initial.icon)
    iconField.appendChild(iconPicker.element)
    fields.appendChild(iconField)

    const nameField = createField({ label: 'Nome' })
    const nameInput = document.createElement('input')
    nameInput.type = 'text'
    nameInput.className = 'field__input'
    nameInput.placeholder = 'Ex: Backup do banco'
    nameInput.value = initial.name ?? ''
    nameField.appendChild(nameInput)
    fields.appendChild(nameField)

    const descField = createField({ label: 'Descrição (opcional)' })
    const descInput = document.createElement('input')
    descInput.type = 'text'
    descInput.className = 'field__input'
    descInput.placeholder = 'Ex: Copia o banco de dados para /backups'
    descInput.value = initial.description ?? ''
    descField.appendChild(descInput)
    fields.appendChild(descField)

    const execRow = document.createElement('div')
    execRow.className = 'field-row'
    const execField = createField({ label: 'Executável', hint: 'Só o binário/comando, sem argumentos' })
    const execInput = document.createElement('input')
    execInput.type = 'text'
    execInput.className = 'field__input'
    execInput.placeholder = 'Ex: npm, python3, ./backup.sh'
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

    const cwdField = createField({
      label: 'Diretório de trabalho (opcional)',
      hint: defaultCwd ? `Padrão: diretório do projeto` : 'Padrão: diretório do usuário'
    })
    const cwdInput = document.createElement('input')
    cwdInput.type = 'text'
    cwdInput.className = 'field__input'
    cwdInput.placeholder = defaultCwd || '~'
    cwdInput.value = initial.cwd && initial.cwd !== defaultCwd ? initial.cwd : ''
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

    const togglesRow = document.createElement('div')
    togglesRow.style.display = 'flex'
    togglesRow.style.gap = 'var(--space-5)'

    const confirmToggleWrap = document.createElement('label')
    confirmToggleWrap.className = 'switch'
    confirmToggleWrap.style.display = 'inline-flex'
    confirmToggleWrap.style.alignItems = 'center'
    confirmToggleWrap.style.gap = 'var(--space-2)'
    const confirmInput = document.createElement('input')
    confirmInput.type = 'checkbox'
    confirmInput.checked = Boolean(initial.confirm)
    confirmToggleWrap.appendChild(confirmInput)
    const confirmSlider = document.createElement('span')
    confirmSlider.className = 'switch__slider'
    confirmToggleWrap.appendChild(confirmSlider)
    const confirmLabelText = document.createElement('span')
    confirmLabelText.className = 'field__label'
    confirmLabelText.textContent = 'Pedir confirmação antes de executar'
    confirmToggleWrap.appendChild(confirmLabelText)
    togglesRow.appendChild(confirmToggleWrap)

    const outputToggleWrap = document.createElement('label')
    outputToggleWrap.className = 'switch'
    outputToggleWrap.style.display = 'inline-flex'
    outputToggleWrap.style.alignItems = 'center'
    outputToggleWrap.style.gap = 'var(--space-2)'
    const outputInput = document.createElement('input')
    outputInput.type = 'checkbox'
    outputInput.checked = initial.showOutput !== false
    outputToggleWrap.appendChild(outputInput)
    const outputSlider = document.createElement('span')
    outputSlider.className = 'switch__slider'
    outputToggleWrap.appendChild(outputSlider)
    const outputLabelText = document.createElement('span')
    outputLabelText.className = 'field__label'
    outputLabelText.textContent = 'Mostrar painel de saída'
    outputToggleWrap.appendChild(outputLabelText)
    togglesRow.appendChild(outputToggleWrap)

    fields.appendChild(togglesRow)

    const errorEl = document.createElement('div')
    errorEl.className = 'field__error'
    errorEl.style.display = 'none'
    fields.appendChild(errorEl)

    const footer = document.createElement('div')
    footer.className = 'modal-footer'
    footer.style.paddingTop = '0'

    if (mode === 'edit') {
      const cancelBtn = createButton({ label: 'Cancelar', variant: 'ghost' })
      cancelBtn.addEventListener('click', () => wrap.remove())
      footer.appendChild(cancelBtn)
    }

    const submitBtn = createButton({
      label: mode === 'create' ? 'Adicionar ação' : 'Salvar alterações',
      variant: 'primary'
    })
    footer.appendChild(submitBtn)
    fields.appendChild(footer)

    wrap.appendChild(fields)

    submitBtn.addEventListener('click', async () => {
      errorEl.style.display = 'none'

      const name = nameInput.value.trim()
      const description = descInput.value.trim() || null
      const command = execInput.value.trim()
      const args = argsEditor.getValues().map((row) => row[0])
      const cwd = cwdInput.value.trim() || null
      const envRows = envEditor.getValues()
      const env = {}
      for (const [key, value] of envRows) {
        if (!key) continue
        env[key] = value ?? ''
      }
      const iconName = iconPicker.getValue()
      const confirm = confirmInput.checked
      const showOutput = outputInput.checked

      if (!name) {
        errorEl.textContent = 'Informe um nome para a ação.'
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
          await window.api.actions.create({
            projectId,
            name,
            icon: iconName,
            description,
            command,
            args,
            cwd,
            env,
            confirm,
            showOutput
          })
          nameInput.value = ''
          descInput.value = ''
          execInput.value = ''
          argsEditor.element.querySelector('.list-editor__rows').replaceChildren()
          argsEditor.addRow()
          envEditor.element.querySelector('.list-editor__rows').replaceChildren()
          cwdInput.value = ''
          confirmInput.checked = false
          outputInput.checked = true
        } else {
          await window.api.actions.update(initial.id, {
            name,
            icon: iconName,
            description,
            command,
            args,
            cwd,
            env,
            confirm,
            showOutput
          })
          wrap.remove()
        }
        await refresh()
      } catch (err) {
        console.error('actions:create/update failed', err)
        errorEl.textContent = err?.message || 'Falha ao salvar a ação.'
        errorEl.style.display = 'block'
      } finally {
        submitBtn.disabled = false
      }
    })

    return wrap
  }

  formHost.appendChild(renderForm({ mode: 'create', initial: {} }))

  refresh()

  return card
}
