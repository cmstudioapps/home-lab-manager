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
import { showToast } from './toast.js'
import { confirmAction } from './confirm-dialog.js'
import { createFolderBadge, decidirPastaTerminal } from './run-origin.js'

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

function formatActionCommand(a) {
  const parts=[a.command||"", ...(Array.isArray(a.args)?a.args:[])];
  return parts.filter(Boolean).map((part)=>/\s/.test(part)?String.fromCharCode(34)+String(part).replace(/"/g,String.fromCharCode(92)+String.fromCharCode(34))+String.fromCharCode(34):part).join(" ");
}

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
  // Origem vigente do projeto (igual terminal/editor/arquivos):
  // servidor rodando manda; parado com cópia, executar pergunta.
  let origemInfo = null
  let origemRunning = false
  let origemStatuses = []
  async function refreshOrigem() {
    if (!projectId) return
    try {
      const [info, cmds, statuses] = await Promise.all([
        window.api.deploy.getInfo(projectId),
        window.api.commands.list(projectId),
        window.api.processes.listStatuses()
      ])
      origemInfo = info
      const ids = new Set(cmds.map((c) => c.id))
      origemStatuses = statuses.filter((st) => ids.has(st.commandId))
      origemRunning = origemStatuses.some(
        (st) => st.status === 'running' || st.status === 'starting'
      )
    } catch { /* mantém último estado; o main decide de novo ao rodar */ }
  }
  function cwdSegueOrigem(action) {
    if (!projectId) return false
    if (!action.cwd) return true
    const raiz = action.projectDirectory || defaultCwd
    if (!raiz) return false
    return action.cwd === raiz || action.cwd.startsWith(raiz.replace(/\/$/, '') + '/')
  }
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
    await refreshOrigem()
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

    if (cwdSegueOrigem(action)) {
      const decisao = decidirPastaTerminal(origemInfo, origemRunning, origemStatuses)
      const seloWrap = document.createElement('div')
      seloWrap.className = 'command-row__meta'
      if (decisao.acao === 'perguntar') {
        seloWrap.textContent = 'Onde executar: pergunta ao executar (servidor parado) — Produção (cópia isolada) ou Desenvolvimento (pasta original)'
      } else {
        seloWrap.append(
          document.createTextNode('Onde executar: '),
          createFolderBadge({
            tipo: decisao.tipo,
            caminho: decisao.tipo === 'isolada' ? origemInfo?.snapshotDir : action.projectDirectory || defaultCwd
          })
        )
      }
      main.appendChild(seloWrap)
    }
    const meta = document.createElement('div')
    meta.className = 'command-row__meta'
    const metaParts = []
    if (action.cwd && !cwdSegueOrigem(action)) metaParts.push(`pasta fixa escolhida: ${action.cwd}`)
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
      let escolha = null
      if (cwdSegueOrigem(action)) {
        await refreshOrigem()
        const decisao = decidirPastaTerminal(origemInfo, origemRunning, origemStatuses)
        if (decisao.acao === 'perguntar') {
          const resposta = await confirmAction({
            title: 'Onde executar a ação?',
            message: `O servidor está parado. A ação "${action.name}" roda onde?\n\nProdução é a cópia isolada, onde o servidor grava de verdade. Desenvolvimento é a pasta original.`,
            confirmLabel: 'Produção (cópia isolada)',
            extraLabel: 'Desenvolvimento (pasta original)',
            cancelLabel: 'Cancelar'
          })
          if (!resposta) return
          escolha = resposta === 'extra' ? 'original' : 'isolada'
        }
      }
      if (action.confirm) {
        const confirmed = await confirmAction({
          title: 'Executar ação',
          message: `Executar a ação "${action.name}"?\n\n${action.command} ${action.args.join(' ')}`,
          confirmLabel: 'Executar'
        })
        if (!confirmed) return
      }
      runBtn.disabled = true
      try {
        if (action.showOutput) outputLines.set(action.id, [])
        const resultado = await window.api.actions.run(action.id, escolha)
        if (resultado?.pasta?.tipo === 'isolada') showToast({ title: 'Executando em Produção (cópia isolada)' })
        else if (resultado?.pasta?.tipo === 'original') showToast({ title: 'Executando em Desenvolvimento (pasta original)' })
        else if (resultado?.pasta?.tipo === 'customizado') showToast({ title: `Executando na pasta fixa: ${resultado.pasta.caminho}` })
        await refreshOrigem(); renderList()
      } catch (err) {
        console.error('actions:run failed', err)
        showToast({ title: 'Falha ao executar', text: err.message, variant: 'warn' })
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
        showToast({ title: 'Falha ao parar', text: err.message, variant: 'warn' })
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
      const confirmed = await confirmAction({
        title: 'Excluir ação',
        message: `Excluir a ação "${action.name}"?`,
        confirmLabel: 'Excluir',
        danger: true
      })
      if (!confirmed) return
      try {
        await window.api.actions.delete(action.id)
        await refresh()
      } catch (err) {
        console.error('actions:delete failed', err)
        showToast({ title: 'Falha ao excluir', text: err.message, variant: 'warn' })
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

  function renderForm({ mode, initial }) {
    const editing = mode === "edit" ? initial : null
    const wrap = document.createElement("div")
    const form = document.createElement("form")
    form.className = "actions-form"; form.noValidate = true
    const commandField = createField({ label: "Comando", hint: "Um comando direto, ex.: npm run build" })
    const commandInput = document.createElement("input")
    commandInput.className = "field__input field__input--mono"; commandInput.placeholder = "npm run build"
    commandInput.value = editing ? formatActionCommand(editing) : ""
    commandField.appendChild(commandInput)
    const cwdField = createField({ label: "Onde executar", hint: projectId ? "Vazio = pasta vigente do projeto: segue Produção (cópia isolada) ou Desenvolvimento (pasta original), igual ao servidor. Caminho dentro do projeto segue a origem; fora dele é pasta fixa." : "Pasta em que o comando roda." })
    const cwdInput = document.createElement("input")
    cwdInput.className = "field__input field__input--mono"; cwdInput.placeholder = projectId ? "Pasta vigente do projeto (vazio)" : "/home/caio/Documentos/meu-projeto"
    cwdInput.value = editing && editing.cwd && editing.cwd !== (editing.projectDirectory || defaultCwd) ? editing.cwd : ""
    cwdField.appendChild(cwdInput)
    const nameField = createField({ label: "Texto do botao (opcional)", hint: "Se deixar vazio, usa o proprio comando." })
    const nameInput = document.createElement("input")
    nameInput.className = "field__input"; nameInput.placeholder = "Ex.: Build"
    nameInput.value = editing && editing.name && editing.name !== formatActionCommand(editing) ? editing.name : ""
    nameField.appendChild(nameInput)
    const error = document.createElement("p"); error.className = "field__error"; error.hidden = true
    const actionsRow = document.createElement("div"); actionsRow.className = "actions-form__actions"
    const submit = createButton({ label: editing ? "Salvar botao" : "Criar botao", variant: "primary", type: "submit" })
    const cancel = createButton({ label: "Cancelar", variant: "ghost" })
    cancel.addEventListener("click", () => { formHost.replaceChildren(renderForm({ mode: "create", initial: null })) })
    actionsRow.append(submit, cancel)
    form.append(commandField, cwdField, nameField, error, actionsRow)
    form.addEventListener("submit", async (event) => {
      event.preventDefault()
      const commandLine = commandInput.value.trim(); const cwd = cwdInput.value.trim()
      if (!commandLine) { error.textContent = "Informe o comando, ex.: npm run build"; error.hidden = false; commandInput.focus(); return }
      if (!cwd && !projectId) { error.textContent = "Informe onde executar: a pasta em que o comando roda."; error.hidden = false; cwdInput.focus(); return }
      error.hidden = true; submit.disabled = true
      // actions:create recebe UM objeto (preload/main); o escopo vai
      // dentro dele como projectId (null = ação global). Passar
      // (projectId, payload) fazia o main receber o número como input.
      const payload = { projectId, commandLine, cwd, name: nameInput.value.trim(), icon: editing ? editing.icon : "play", description: editing ? editing.description : null, env: editing ? editing.env : {}, confirm: editing ? editing.confirm : false, showOutput: editing ? editing.showOutput : true }
      try {
        if (editing) await window.api.actions.update(editing.id, payload)
        else await window.api.actions.create(payload)
        showToast(editing ? "Botao atualizado." : "Botao criado.", "success")
        await refresh(); formHost.replaceChildren(renderForm({ mode: "create", initial: null }))
      } catch (err) { error.textContent = err && err.message ? err.message : "Nao foi possivel salvar o botao."; error.hidden = false }
      finally { submit.disabled = false }
    })
    wrap.appendChild(form); return wrap
  }
formHost.appendChild(renderForm({ mode: 'create', initial: {} }))

  refresh()

  return card
}
