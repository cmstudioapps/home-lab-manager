// JSON Explorer view (Stage 8) — top-level 'json' route. Open a .json
// file (native dialog, or a path handed in from elsewhere in the app),
// browse it as a collapsible tree, edit the raw text, format/minify/
// validate it, search keys & values, and save explicitly (Save / Save
// As) — never automatically.
//
// Expected preload surface (see integration notes for exact wiring):
//   window.api.json.open()                  -> { canceled, file: { path, name, size, mtime, content } | null }
//   window.api.json.openPath(path)          -> { file: { path, name, size, mtime, content } }
//   window.api.json.read(path)               -> { file: { path, name, size, mtime, content } }
//   window.api.json.validate(text)           -> { valid: true, value } | { valid: false, error: { message, line, column, offset } }
//   window.api.json.format(text)             -> { content }
//   window.api.json.minify(text)             -> { content }
//   window.api.json.search(text, query)      -> { results: [{ path, matchType, key, value }] }
//   window.api.json.save(path, content)      -> { file: { path, size, mtime } }
//   window.api.json.saveAs(content, options) -> { canceled, file: { path, size, mtime } | null }

import { icon } from '../icons/icons.js'
import { createButton } from '../components/button.js'
import { createJsonTree } from '../components/json-tree.js'

/**
 * @param {{ openPath?: string|null }} [options] - if provided, the view
 *   immediately opens this absolute path instead of showing the empty
 *   state (e.g. invoked from the project data-file tree later).
 * @returns {HTMLElement}
 */
export function renderJsonView(options = {}) {
  const { openPath = null } = options

  /** @type {{ path: string|null, name: string|null, content: string, dirty: boolean, lastValidation: object|null }} */
  const state = {
    path: null,
    name: null,
    content: '',
    dirty: false,
    lastValidation: null
  }

  const section = document.createElement('section')

  // ---- Header -----------------------------------------------------
  const header = document.createElement('div')
  header.className = 'view-header'
  header.innerHTML = `
    <div>
      <h1 class="view-header__title">JSON</h1>
      <p class="view-header__subtitle">Abra, edite e valide arquivos JSON locais.</p>
    </div>
  `
  section.appendChild(header)

  // ---- Toolbar card -------------------------------------------------
  const toolbarCard = document.createElement('div')
  toolbarCard.className = 'card json-toolbar-card'

  const toolbar = document.createElement('div')
  toolbar.className = 'json-toolbar'

  const openBtn = createButton({ label: 'Abrir', variant: 'secondary', icon: icon('folder') })
  const saveBtn = createButton({ label: 'Salvar', variant: 'primary', icon: icon('upload') })
  const saveAsBtn = createButton({ label: 'Salvar como…', variant: 'secondary' })
  const formatBtn = createButton({ label: 'Formatar', variant: 'secondary' })
  const minifyBtn = createButton({ label: 'Minificar', variant: 'secondary' })
  const validateBtn = createButton({ label: 'Validar', variant: 'secondary' })

  for (const btn of [openBtn, saveBtn, saveAsBtn, formatBtn, minifyBtn, validateBtn]) {
    toolbar.appendChild(btn)
  }
  toolbarCard.appendChild(toolbar)

  const fileMeta = document.createElement('div')
  fileMeta.className = 'json-file-meta'
  toolbarCard.appendChild(fileMeta)

  const statusLine = document.createElement('div')
  statusLine.className = 'json-status-line'
  toolbarCard.appendChild(statusLine)

  section.appendChild(toolbarCard)

  // ---- Search row ---------------------------------------------------
  const searchCard = document.createElement('div')
  searchCard.className = 'card json-search-card'
  searchCard.innerHTML = `
    <div class="json-search-row">
      <span class="json-search-row__icon">${icon('file')}</span>
      <input type="text" class="json-search-input" placeholder="Buscar chaves ou valores…" />
      <span class="json-search-row__count"></span>
    </div>
  `
  section.appendChild(searchCard)
  const searchInput = searchCard.querySelector('.json-search-input')
  const searchCount = searchCard.querySelector('.json-search-row__count')

  // ---- Body: tree + editor split -------------------------------------
  const bodyCard = document.createElement('div')
  bodyCard.className = 'card json-body-card'

  const emptyState = document.createElement('div')
  emptyState.className = 'empty-state'
  emptyState.innerHTML = `
    <div class="empty-state__icon">${icon('json')}</div>
    <div class="empty-state__title">Nenhum arquivo aberto</div>
    <div class="empty-state__text">
      Clique em "Abrir" para escolher um arquivo .json do seu computador.
      Ele é somente lido até que você escolha salvar.
    </div>
  `

  const splitWrap = document.createElement('div')
  splitWrap.className = 'json-split'

  const treePane = document.createElement('div')
  treePane.className = 'json-pane json-pane--tree'
  const treePaneTitle = document.createElement('div')
  treePaneTitle.className = 'json-pane__title'
  treePaneTitle.textContent = 'Árvore'
  treePane.appendChild(treePaneTitle)
  const treeHost = document.createElement('div')
  treeHost.className = 'json-tree-host'
  treePane.appendChild(treeHost)

  const editorPane = document.createElement('div')
  editorPane.className = 'json-pane json-pane--editor'
  const editorPaneTitle = document.createElement('div')
  editorPaneTitle.className = 'json-pane__title'
  editorPaneTitle.textContent = 'Texto'
  editorPane.appendChild(editorPaneTitle)
  const textarea = document.createElement('textarea')
  textarea.className = 'json-editor'
  textarea.spellcheck = false
  textarea.placeholder = 'Conteúdo JSON…'
  editorPane.appendChild(textarea)

  splitWrap.appendChild(treePane)
  splitWrap.appendChild(editorPane)
  bodyCard.appendChild(emptyState)
  bodyCard.appendChild(splitWrap)
  section.appendChild(bodyCard)

  // ---------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------

  function setButtonsEnabled(hasFile) {
    saveBtn.disabled = !hasFile
    saveAsBtn.disabled = !hasFile
    formatBtn.disabled = !hasFile
    minifyBtn.disabled = !hasFile
    validateBtn.disabled = !hasFile
    searchInput.disabled = !hasFile
  }

  function renderEmptyOrSplit() {
    const hasFile = state.path !== null || state.content.length > 0
    emptyState.style.display = hasFile ? 'none' : ''
    splitWrap.style.display = hasFile ? '' : 'none'
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }

  function renderFileMeta() {
    if (!state.path) {
      fileMeta.textContent = ''
      return
    }
    const dirtyTag = state.dirty ? ' · alterações não salvas' : ''
    fileMeta.innerHTML = `
      <span class="json-file-meta__name" title="${escapeHtml(state.path)}">${escapeHtml(state.name ?? '')}</span>
      <span class="json-file-meta__path">${escapeHtml(state.path)}</span>
      <span class="json-file-meta__dirty">${dirtyTag}</span>
    `
  }

  function setStatus(kind, message) {
    statusLine.className = `json-status-line json-status-line--${kind}`
    statusLine.innerHTML =
      kind === 'ok'
        ? `<span class="json-status-line__icon">✓</span><span>${escapeHtml(message)}</span>`
        : kind === 'error'
          ? `<span class="json-status-line__icon">✗</span><span>${escapeHtml(message)}</span>`
          : `<span>${escapeHtml(message)}</span>`
  }

  function clearStatus() {
    statusLine.className = 'json-status-line'
    statusLine.textContent = ''
  }

  async function refreshTree() {
    const text = textarea.value
    const result = await window.api.json.validate(text)
    state.lastValidation = result
    if (result.valid) {
      const treeEl = createJsonTree({ value: result.value })
      treeEl.classList.add('enter')
      treeHost.replaceChildren(treeEl)
      requestAnimationFrame(() => treeEl.classList.add('is-entered'))
    } else {
      treeHost.innerHTML = `
        <div class="db-tree-empty json-tree-error">
          JSON inválido — corrija no editor para ver a árvore.<br/>
          Linha ${result.error.line}, coluna ${result.error.column}: ${escapeHtml(result.error.message)}
        </div>
      `
    }
    return result
  }

  function loadFile(file) {
    state.path = file.path
    state.name = file.name
    state.content = file.content
    state.dirty = false
    textarea.value = file.content
    renderFileMeta()
    renderEmptyOrSplit()
    setButtonsEnabled(true)
    clearStatus()
    refreshTree()
  }

  async function doOpen() {
    try {
      const result = await window.api.json.open()
      if (result.canceled || !result.file) return
      loadFile(result.file)
      setStatus('info', `Aberto: ${result.file.name}`)
    } catch (err) {
      setStatus('error', `Falha ao abrir: ${err.message}`)
    }
  }

  async function doSave() {
    if (!state.path) return
    try {
      const result = await window.api.json.validate(textarea.value)
      if (!result.valid) {
        setStatus('error', `Não é possível salvar: linha ${result.error.line}, coluna ${result.error.column} — ${result.error.message}`)
        return
      }
      const saved = await window.api.json.save(state.path, textarea.value)
      state.content = textarea.value
      state.dirty = false
      renderFileMeta()
      setStatus('ok', `Salvo em ${saved.file.path}`)
    } catch (err) {
      setStatus('error', `Falha ao salvar: ${err.message}`)
    }
  }

  async function doSaveAs() {
    try {
      const result = await window.api.json.saveAs(textarea.value, {
        defaultPath: state.name ?? 'untitled.json'
      })
      if (result.canceled || !result.file) return
      state.path = result.file.path
      state.name = result.file.path.split(/[/\\]/).pop()
      state.content = textarea.value
      state.dirty = false
      renderFileMeta()
      setButtonsEnabled(true)
      renderEmptyOrSplit()
      setStatus('ok', `Salvo em ${result.file.path}`)
    } catch (err) {
      setStatus('error', `Falha ao salvar como: ${err.message}`)
    }
  }

  async function doFormat() {
    try {
      const { content } = await window.api.json.format(textarea.value)
      textarea.value = content
      state.dirty = state.path !== null && content !== state.content
      renderFileMeta()
      setStatus('ok', 'Formatado (2 espaços).')
      refreshTree()
    } catch (err) {
      setStatus('error', `Não é possível formatar: ${err.message}`)
    }
  }

  async function doMinify() {
    try {
      const { content } = await window.api.json.minify(textarea.value)
      textarea.value = content
      state.dirty = state.path !== null && content !== state.content
      renderFileMeta()
      setStatus('ok', 'Minificado.')
      refreshTree()
    } catch (err) {
      setStatus('error', `Não é possível minificar: ${err.message}`)
    }
  }

  async function doValidate() {
    const result = await refreshTree()
    if (result.valid) {
      setStatus('ok', 'JSON válido.')
    } else {
      setStatus('error', `Linha ${result.error.line}, coluna ${result.error.column}: ${result.error.message}`)
    }
  }

  let searchDebounceHandle = null
  async function doSearch() {
    const query = searchInput.value.trim()
    if (!query) {
      searchCount.textContent = ''
      refreshTree()
      return
    }
    try {
      const { results } = await window.api.json.search(textarea.value, query)
      searchCount.textContent = `${results.length} resultado${results.length === 1 ? '' : 's'}`
      const validation = await window.api.json.validate(textarea.value)
      if (validation.valid) {
        const highlightPaths = new Set(results.map((r) => r.path))
        treeHost.replaceChildren(createJsonTree({ value: validation.value, highlightPaths }))
      }
    } catch (err) {
      searchCount.textContent = ''
      setStatus('error', err.message)
    }
  }

  // ---------------------------------------------------------------
  // Wiring
  // ---------------------------------------------------------------

  openBtn.addEventListener('click', doOpen)
  saveBtn.addEventListener('click', doSave)
  saveAsBtn.addEventListener('click', doSaveAs)
  formatBtn.addEventListener('click', doFormat)
  minifyBtn.addEventListener('click', doMinify)
  validateBtn.addEventListener('click', doValidate)

  textarea.addEventListener('input', () => {
    state.dirty = state.path !== null && textarea.value !== state.content
    renderFileMeta()
  })

  searchInput.addEventListener('input', () => {
    if (searchDebounceHandle) clearTimeout(searchDebounceHandle)
    searchDebounceHandle = setTimeout(doSearch, 200)
  })

  // ---------------------------------------------------------------
  // Initial state
  // ---------------------------------------------------------------

  setButtonsEnabled(false)
  renderEmptyOrSplit()

  if (openPath) {
    window.api.json
      .openPath(openPath)
      .then((result) => {
        loadFile(result.file)
        setStatus('info', `Aberto: ${result.file.name}`)
      })
      .catch((err) => {
        setStatus('error', `Falha ao abrir: ${err.message}`)
      })
  }

  return section
}

function escapeHtml(value) {
  const div = document.createElement('div')
  div.textContent = value ?? ''
  return div.innerHTML
}
