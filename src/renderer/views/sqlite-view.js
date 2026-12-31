// SQLite Explorer view — Stage 7.
//
// Left panel: every opened database file + its tables/views. Main
// panel: three tabs against the currently-selected table — Data (rows,
// paginated, inline edit/insert/delete, search), Structure (columns,
// indexes, foreign keys), and SQL console (arbitrary statements against
// the whole open database). Everything here calls window.api.sqlite.*;
// no SQL or file I/O happens in the renderer itself.

import { icon } from '../icons/icons.js'
import { createButton } from '../components/button.js'
import { createModal } from '../components/modal.js'
import { createSqliteTable } from '../components/sqlite-table.js'
import { showToast } from '../components/toast.js'
import { confirmAction } from '../components/confirm-dialog.js'

const PAGE_SIZE = 50

/**
 * Retorna só as colunas alteradas no formulário. Como os campos são
 * texto, regravar as demais converteria BLOB em string e '' em NULL.
 */
export function changedValues(row, values) {
  return Object.fromEntries(
    Object.entries(values).filter(([col, value]) => String(value ?? '') !== String(row[col] ?? ''))
  )
}

/**
 * @param {{ initialPaths?: string[] }} [options] - absolute paths to
 *   auto-open on mount (e.g. a project's discovered .db/.sqlite files
 *   when this view is embedded in the project detail "Bancos de dados"
 *   tab). Omitted/empty keeps the plain standalone behavior (nothing
 *   open until the user clicks "Abrir banco").
 * @returns {HTMLElement}
 */
export function renderSqliteView(options = {}) {
  const { initialPaths = [] } = options
  const root = document.createElement('section')
  root.className = 'sqlite-view'

  // ---- Toolbar -------------------------------------------------------
  const header = document.createElement('div')
  header.className = 'view-header'
  header.innerHTML = `
    <div>
      <h1 class="view-header__title">SQLite</h1>
      <p class="view-header__subtitle">Explore e consulte bancos de dados SQLite.</p>
    </div>
  `
  const actions = document.createElement('div')
  actions.className = 'view-header__actions'

  const openBtn = createButton({ label: 'Abrir banco', variant: 'primary', icon: icon('folder') })
  const exportJsonBtn = createButton({ label: 'Exportar JSON', variant: 'secondary', icon: icon('upload') })
  const exportCsvBtn = createButton({ label: 'Exportar CSV', variant: 'secondary', icon: icon('upload') })
  const backupBtn = createButton({ label: 'Backup', variant: 'ghost', icon: icon('database') })

  actions.appendChild(openBtn)
  actions.appendChild(exportJsonBtn)
  actions.appendChild(exportCsvBtn)
  actions.appendChild(backupBtn)
  header.appendChild(actions)
  root.appendChild(header)

  // ---- Layout: left db/table tree + main panel ------------------------
  const layout = document.createElement('div')
  layout.className = 'sqlite-layout'
  root.appendChild(layout)

  const sidebar = document.createElement('div')
  sidebar.className = 'sqlite-sidebar card'
  layout.appendChild(sidebar)

  const main = document.createElement('div')
  main.className = 'sqlite-main'
  layout.appendChild(main)

  // ---- State -----------------------------------------------------------
  /** @type {{ id: string, path: string }[]} */
  let openDbs = []
  /** @type {string|null} */
  let activeDbId = null
  /** @type {Array<{name:string,type:string,rowCount:number|null}>} */
  let activeTables = []
  /** @type {string|null} */
  let activeTable = null
  /** @type {'data'|'structure'|'sql'} */
  let activeTab = 'data'
  let dataOffset = 0
  let dataSearchTerm = ''

  function activeDb() {
    return openDbs.find((d) => d.id === activeDbId) || null
  }

  // ---- Sidebar rendering -------------------------------------------------
  function renderSidebar() {
    sidebar.replaceChildren()

    if (openDbs.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty-state'
      empty.innerHTML = `
        <div class="empty-state__icon">${icon('sqlite')}</div>
        <div class="empty-state__title">Nenhum banco aberto</div>
        <div class="empty-state__text">
          Clique em "Abrir banco" acima e escolha um arquivo .db, .sqlite
          ou .sqlite3. Depois de aberto, suas tabelas e views aparecem
          aqui na lateral — clique em uma para ver os dados.
        </div>
      `
      sidebar.appendChild(empty)
      return
    }

    const sidebarHint = document.createElement('div')
    sidebarHint.className = 'sqlite-sidebar__hint'
    sidebarHint.textContent = 'Bancos abertos'
    sidebar.appendChild(sidebarHint)

    for (const dbEntry of openDbs) {
      const dbBlock = document.createElement('div')
      dbBlock.className = 'sqlite-db-block' + (dbEntry.id === activeDbId ? ' is-active' : '')

      const dbHeader = document.createElement('div')
      dbHeader.className = 'sqlite-db-header'

      const dbIcon = document.createElement('span')
      dbIcon.className = 'sqlite-db-header__icon'
      dbIcon.innerHTML = icon('database')
      dbHeader.appendChild(dbIcon)

      const dbName = document.createElement('span')
      dbName.className = 'sqlite-db-header__name'
      dbName.textContent = dbEntry.path.split('/').pop()
      dbName.title = dbEntry.path
      dbHeader.appendChild(dbName)

      const closeDbBtn = document.createElement('button')
      closeDbBtn.type = 'button'
      closeDbBtn.className = 'sqlite-db-header__close'
      closeDbBtn.innerHTML = '×'
      closeDbBtn.title = 'Fechar banco'
      closeDbBtn.addEventListener('click', async (e) => {
        e.stopPropagation()
        await closeDb(dbEntry.id)
      })
      dbHeader.appendChild(closeDbBtn)

      dbHeader.addEventListener('click', () => selectDb(dbEntry.id))
      dbBlock.appendChild(dbHeader)

      if (dbEntry.id === activeDbId) {
        const tableList = document.createElement('div')
        tableList.className = 'sqlite-table-list'

        if (activeTables.length === 0) {
          const none = document.createElement('div')
          none.className = 'sqlite-table-list__empty'
          none.textContent = 'Este banco não tem tabelas nem views.'
          tableList.appendChild(none)
        } else {
          const label = document.createElement('div')
          label.className = 'sqlite-table-list__label'
          label.textContent = `Tabelas e views (${activeTables.length})`
          tableList.appendChild(label)
        }

        for (const t of activeTables) {
          const item = document.createElement('button')
          item.type = 'button'
          item.className = 'sqlite-table-item' + (t.name === activeTable ? ' is-active' : '')
          // Nome de tabela vem do arquivo .db aberto — texto, nunca
          // HTML (banco de terceiro com tabela "<img onerror=...>"
          // não pode virar markup na janela que tem a ponte IPC).
          const itemIcon = document.createElement('span')
          itemIcon.className = 'sqlite-table-item__icon'
          itemIcon.innerHTML = icon(t.type === 'view' ? 'file' : 'database')
          const itemName = document.createElement('span')
          itemName.className = 'sqlite-table-item__name'
          itemName.textContent = t.name
          const itemMeta = document.createElement('span')
          itemMeta.className = 'sqlite-table-item__meta'
          itemMeta.textContent = t.type === 'view' ? 'view' : String(t.rowCount ?? '—')
          item.append(itemIcon, itemName, itemMeta)
          item.addEventListener('click', () => selectTable(t.name))
          tableList.appendChild(item)
        }

        dbBlock.appendChild(tableList)
      }

      sidebar.appendChild(dbBlock)
    }
  }

  // ---- Main panel rendering ------------------------------------------
  function renderMain() {
    main.replaceChildren()

    if (!activeDbId) {
      const empty = document.createElement('div')
      empty.className = 'card'
      empty.innerHTML = `
        <div class="empty-state">
          <div class="empty-state__icon">${icon('sqlite')}</div>
          <div class="empty-state__title">Nenhum banco selecionado</div>
          <div class="empty-state__text">
            Abra um banco SQLite (.db, .sqlite, .sqlite3) para ver suas
            tabelas na lateral, navegar pelos dados em grade paginada,
            inspecionar a estrutura das colunas/índices, ou rodar SQL
            livre no console.
          </div>
        </div>
      `
      main.appendChild(empty)
      return
    }

    const tabs = document.createElement('div')
    tabs.className = 'sqlite-tabs'
    const tabDefs = [
      { id: 'data', label: 'Dados', hint: 'Ver e editar linhas' },
      { id: 'structure', label: 'Estrutura', hint: 'Colunas, índices, chaves estrangeiras' },
      { id: 'sql', label: 'Console SQL', hint: 'Rodar qualquer consulta' }
    ]
    for (const t of tabDefs) {
      const tabBtn = document.createElement('button')
      tabBtn.type = 'button'
      tabBtn.className = 'sqlite-tab' + (t.id === activeTab ? ' is-active' : '')
      tabBtn.title = t.hint
      tabBtn.textContent = t.label
      tabBtn.addEventListener('click', () => {
        activeTab = t.id
        renderMain()
      })
      tabs.appendChild(tabBtn)
    }
    main.appendChild(tabs)

    const panel = document.createElement('div')
    panel.className = 'sqlite-panel'
    main.appendChild(panel)

    if (activeTab === 'sql') {
      panel.appendChild(buildSqlConsole())
      return
    }

    if (!activeTable) {
      const empty = document.createElement('div')
      empty.className = 'card'
      empty.innerHTML = `
        <div class="empty-state">
          <div class="empty-state__icon">${icon('database')}</div>
          <div class="empty-state__title">Selecione uma tabela ou view</div>
          <div class="empty-state__text">Escolha uma na lista à esquerda para ver seus dados ou estrutura — ou use o Console SQL acima para consultar o banco inteiro sem escolher uma tabela.</div>
        </div>
      `
      panel.appendChild(empty)
      return
    }

    if (activeTab === 'structure') {
      panel.appendChild(buildStructureTab())
    } else {
      panel.appendChild(buildDataTab())
    }
  }

  // ---- Data tab --------------------------------------------------------
  function buildDataTab() {
    const container = document.createElement('div')
    container.className = 'sqlite-data-tab'

    const isView = activeTables.find((t) => t.name === activeTable)?.type === 'view'
    const dataHeading = document.createElement('div')
    dataHeading.className = 'sqlite-data-heading'
    // Nome da tabela via textContent — mesmo motivo da lateral.
    const headingName = document.createElement('span')
    headingName.className = 'sqlite-data-heading__name'
    headingName.textContent = activeTable
    const headingHint = document.createElement('span')
    headingHint.className = 'sqlite-data-heading__hint'
    headingHint.textContent = isView ? 'view (somente leitura)' : 'tabela — clique numa linha para editar'
    dataHeading.append(headingName, headingHint)
    container.appendChild(dataHeading)

    const toolbar = document.createElement('div')
    toolbar.className = 'sqlite-data-toolbar'

    const searchInput = document.createElement('input')
    searchInput.type = 'search'
    searchInput.className = 'field__input sqlite-search-input'
    searchInput.placeholder = 'Buscar em colunas de texto...'
    searchInput.title = 'Filtra as linhas por um texto, em todas as colunas de texto da tabela'
    searchInput.value = dataSearchTerm
    toolbar.appendChild(searchInput)

    const insertBtn = createButton({ label: 'Inserir linha', variant: 'secondary', icon: icon('plus') })
    toolbar.appendChild(insertBtn)

    const refreshBtn = createButton({ label: 'Atualizar', variant: 'ghost', icon: icon('refreshCw') })
    toolbar.appendChild(refreshBtn)

    container.appendChild(toolbar)

    const gridHost = document.createElement('div')
    container.appendChild(gridHost)

    const pager = document.createElement('div')
    pager.className = 'sqlite-pager'
    container.appendChild(pager)

    const isViewTable = activeTables.find((t) => t.name === activeTable)?.type === 'view'

    let schemaCache = null

    async function ensureSchema() {
      if (!schemaCache) {
        schemaCache = await window.api.sqlite.schema(activeDbId, activeTable)
      }
      return schemaCache
    }

    async function loadPage() {
      gridHost.replaceChildren()
      gridHost.appendChild(buildGridSkeleton())
      try {
        const result = dataSearchTerm
          ? await window.api.sqlite.search(activeDbId, activeTable, dataSearchTerm, { limit: PAGE_SIZE, offset: dataOffset })
          : await window.api.sqlite.rows(activeDbId, activeTable, { limit: PAGE_SIZE, offset: dataOffset })

        const tableEl = createSqliteTable({
          columns: result.columns,
          rows: result.rows,
          editable: !isViewTable,
          onEditRow: (row) => openRowEditor(row),
          onDeleteRow: (row) => handleDeleteRow(row)
        })
        // Fade/rise the freshly loaded grid in instead of popping it in
        // — same reusable `.enter` utility used elsewhere for async
        // content (see components.css).
        tableEl.classList.add('enter')
        gridHost.replaceChildren(tableEl)
        requestAnimationFrame(() => tableEl.classList.add('is-entered'))
        renderPager(result.total)
      } catch (err) {
        gridHost.replaceChildren(buildErrorHint(err))
      }
    }

    function renderPager(total) {
      pager.replaceChildren()
      const start = total === 0 ? 0 : dataOffset + 1
      const end = Math.min(dataOffset + PAGE_SIZE, total)
      const label = document.createElement('span')
      label.className = 'sqlite-pager__label'
      label.textContent = total === 0
        ? (dataSearchTerm ? 'Nenhuma linha encontrada para essa busca' : 'Nenhuma linha')
        : `${start}-${end} de ${total} linha${total === 1 ? '' : 's'}`
      pager.appendChild(label)

      const prevBtn = createButton({ label: 'Anterior', variant: 'ghost' })
      prevBtn.disabled = dataOffset <= 0
      prevBtn.addEventListener('click', () => {
        dataOffset = Math.max(0, dataOffset - PAGE_SIZE)
        loadPage()
      })
      pager.appendChild(prevBtn)

      const nextBtn = createButton({ label: 'Próxima', variant: 'ghost' })
      nextBtn.disabled = dataOffset + PAGE_SIZE >= total
      nextBtn.addEventListener('click', () => {
        dataOffset += PAGE_SIZE
        loadPage()
      })
      pager.appendChild(nextBtn)
    }

    let searchDebounce = null
    searchInput.addEventListener('input', () => {
      clearTimeout(searchDebounce)
      searchDebounce = setTimeout(() => {
        dataSearchTerm = searchInput.value.trim()
        dataOffset = 0
        loadPage()
      }, 250)
    })

    refreshBtn.addEventListener('click', () => loadPage())

    insertBtn.disabled = isViewTable
    insertBtn.addEventListener('click', async () => {
      const schema = await ensureSchema()
      openRowForm({
        title: `Inserir linha em "${activeTable}"`,
        columns: schema.columns,
        initialValues: {},
        onSubmit: async (values) => {
          await window.api.sqlite.insertRow(activeDbId, activeTable, values)
          await loadPage()
          await refreshTableList()
          showToast({ title: 'Linha inserida', text: `Em "${activeTable}"` })
        }
      })
    })

    async function openRowEditor(row) {
      const schema = await ensureSchema()
      const pkCols = schema.columns.filter((c) => c.pk).map((c) => c.name)
      const keyCols = pkCols.length > 0 ? pkCols : ['rowid']
      const keyValues = {}
      for (const k of keyCols) keyValues[k] = row[k]

      openRowForm({
        title: `Editar linha em "${activeTable}"`,
        columns: schema.columns,
        initialValues: row,
        lockedColumns: keyCols,
        onSubmit: async (values) => {
          const patch = changedValues(row, values)
          if (Object.keys(patch).length === 0) return
          await window.api.sqlite.updateRow(activeDbId, activeTable, keyValues, patch)
          await loadPage()
          showToast({ title: 'Linha salva', text: `Em "${activeTable}"` })
        }
      })
    }

    async function handleDeleteRow(row) {
      const confirmed = await confirmAction({
        title: 'Excluir linha',
        message: 'Excluir esta linha? Essa ação não pode ser desfeita.',
        confirmLabel: 'Excluir',
        danger: true
      })
      if (!confirmed) return
      try {
        const schema = await ensureSchema()
        const pkCols = schema.columns.filter((c) => c.pk).map((c) => c.name)
        const keyCols = pkCols.length > 0 ? pkCols : ['rowid']
        const keyValues = {}
        for (const k of keyCols) keyValues[k] = row[k]
        await window.api.sqlite.deleteRow(activeDbId, activeTable, keyValues)
        await loadPage()
        await refreshTableList()
        showToast({ title: 'Linha excluída', text: `Em "${activeTable}"` })
      } catch (err) {
        showToast({ title: 'Falha ao excluir linha', text: err.message, variant: 'warn' })
      }
    }

    loadPage()
    return container
  }

  function openRowForm({ title, columns, initialValues, lockedColumns = [], onSubmit }) {
    const form = document.createElement('form')
    form.className = 'sqlite-row-form'

    const inputs = {}
    for (const col of columns) {
      const field = document.createElement('div')
      field.className = 'field'

      const label = document.createElement('label')
      label.className = 'field__label'
      label.textContent = `${col.name}${col.pk ? ' (PK)' : ''}${col.notNull ? ' *' : ''}`
      field.appendChild(label)

      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'field__input'
      input.name = col.name
      const current = initialValues[col.name]
      input.value = current === null || current === undefined ? '' : String(current)
      input.placeholder = col.type || ''
      if (lockedColumns.includes(col.name)) input.disabled = true
      field.appendChild(input)

      inputs[col.name] = input
      form.appendChild(field)
    }

    const errorBox = document.createElement('div')
    errorBox.className = 'field__error'
    errorBox.style.display = 'none'
    form.appendChild(errorBox)

    const footer = document.createElement('div')
    footer.className = 'sqlite-row-form__footer'
    const cancelBtn = createButton({ label: 'Cancelar', variant: 'ghost' })
    const saveBtn = createButton({ label: 'Salvar', variant: 'primary' })
    saveBtn.type = 'submit'
    footer.appendChild(cancelBtn)
    footer.appendChild(saveBtn)
    form.appendChild(footer)

    const modal = createModal({ title, children: [form], onClose: () => {} })
    cancelBtn.addEventListener('click', () => modal.close())

    form.addEventListener('submit', async (e) => {
      e.preventDefault()
      const values = {}
      for (const col of columns) {
        if (lockedColumns.includes(col.name)) continue
        const raw = inputs[col.name].value
        values[col.name] = raw === '' ? null : raw
      }
      try {
        await onSubmit(values)
        modal.close()
      } catch (err) {
        errorBox.textContent = err.message
        errorBox.style.display = ''
      }
    })

    document.body.appendChild(modal.element)
  }

  // ---- Structure tab -----------------------------------------------
  function buildStructureTab() {
    const container = document.createElement('div')
    container.className = 'sqlite-structure-tab'
    container.appendChild(buildLoadingHint())

    window.api.sqlite
      .schema(activeDbId, activeTable)
      .then((schema) => {
        container.replaceChildren()

        const colsCard = document.createElement('div')
        colsCard.className = 'card sqlite-structure-card'
        colsCard.innerHTML = `<h3 class="sqlite-structure-card__title">Colunas</h3>`
        colsCard.appendChild(
          createSqliteTable({
            columns: ['name', 'type', 'notNull', 'default', 'pk'],
            rows: schema.columns.map((c) => ({
              name: c.name,
              type: c.type || '',
              notNull: c.notNull ? 'sim' : 'não',
              default: c.defaultValue ?? '',
              pk: c.pk ? 'sim' : 'não'
            }))
          })
        )
        container.appendChild(colsCard)

        const idxCard = document.createElement('div')
        idxCard.className = 'card sqlite-structure-card'
        idxCard.innerHTML = `<h3 class="sqlite-structure-card__title">Índices</h3>`
        idxCard.appendChild(
          createSqliteTable({
            columns: ['name', 'unique', 'columns'],
            rows: schema.indexes.map((i) => ({
              name: i.name,
              unique: i.unique ? 'sim' : 'não',
              columns: i.columns.join(', ')
            }))
          })
        )
        container.appendChild(idxCard)

        const fkCard = document.createElement('div')
        fkCard.className = 'card sqlite-structure-card'
        fkCard.innerHTML = `<h3 class="sqlite-structure-card__title">Chaves estrangeiras</h3>`
        fkCard.appendChild(
          createSqliteTable({
            columns: ['from', 'table', 'to', 'onUpdate', 'onDelete'],
            rows: schema.foreignKeys.map((fk) => ({
              from: fk.from,
              table: fk.table,
              to: fk.to,
              onUpdate: fk.onUpdate,
              onDelete: fk.onDelete
            }))
          })
        )
        container.appendChild(fkCard)
      })
      .catch((err) => {
        container.replaceChildren(buildErrorHint(err))
      })

    return container
  }

  // ---- SQL console -------------------------------------------------
  function buildSqlConsole() {
    const container = document.createElement('div')
    container.className = 'sqlite-sql-console'

    const hint = document.createElement('div')
    hint.className = 'section-hint'
    hint.style.marginBottom = 'var(--space-1)'
    hint.textContent = 'Qualquer instrução SQL contra o banco inteiro — não só a tabela selecionada. Use Cmd/Ctrl+Enter para executar.'
    container.appendChild(hint)

    const textarea = document.createElement('textarea')
    textarea.className = 'sqlite-sql-console__input'
    textarea.placeholder = 'SELECT * FROM minha_tabela LIMIT 100;'
    textarea.setAttribute('aria-label', 'Consulta SQL')
    textarea.spellcheck = false
    container.appendChild(textarea)

    const toolbar = document.createElement('div')
    toolbar.className = 'sqlite-sql-console__toolbar'
    const runBtn = createButton({ label: 'Executar', variant: 'primary', icon: icon('play') })
    toolbar.appendChild(runBtn)
    const statusLabel = document.createElement('span')
    statusLabel.className = 'sqlite-sql-console__status'
    toolbar.appendChild(statusLabel)
    container.appendChild(toolbar)

    const resultHost = document.createElement('div')
    resultHost.className = 'sqlite-sql-console__result'
    container.appendChild(resultHost)

    async function run() {
      const sql = textarea.value.trim()
      if (!sql) return
      runBtn.disabled = true
      statusLabel.classList.remove('sqlite-sql-console__status--error')
      statusLabel.textContent = 'Executando...'
      resultHost.replaceChildren()
      try {
        const result = await window.api.sqlite.exec(activeDbId, sql)
        if (result.kind === 'rows') {
          statusLabel.textContent = `${result.rows.length} linha(s)`
          resultHost.appendChild(createSqliteTable({ columns: result.columns, rows: result.rows }))
        } else {
          statusLabel.textContent = `${result.changes} linha(s) afetada(s)${result.lastInsertRowid ? ` · último id: ${result.lastInsertRowid}` : ''}`
          showToast({ title: 'Consulta executada', text: `${result.changes} linha(s) afetada(s)` })
        }
        await refreshTableList()
      } catch (err) {
        statusLabel.textContent = 'Falhou'
        statusLabel.classList.add('sqlite-sql-console__status--error')
        resultHost.appendChild(buildErrorHint(err))
      } finally {
        runBtn.disabled = false
      }
    }

    runBtn.addEventListener('click', run)
    textarea.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') run()
    })

    return container
  }

  // ---- Helpers --------------------------------------------------------
  function buildLoadingHint() {
    const el = document.createElement('div')
    el.className = 'sqlite-loading-hint'
    el.textContent = 'Carregando...'
    return el
  }

  // Minimal shimmer placeholder for the data grid while a page loads —
  // same row/column proportions as the real table so swapping it out
  // for actual data causes no layout shift.
  function buildGridSkeleton() {
    const wrap = document.createElement('div')
    wrap.className = 'sqlite-table-wrap sqlite-grid-skeleton'
    for (let r = 0; r < 6; r++) {
      const row = document.createElement('div')
      row.className = 'sqlite-grid-skeleton__row'
      for (let c = 0; c < 4; c++) {
        const cell = document.createElement('div')
        cell.className = 'sqlite-grid-skeleton__cell shimmer'
        row.appendChild(cell)
      }
      wrap.appendChild(row)
    }
    return wrap
  }

  function buildErrorHint(err) {
    const el = document.createElement('div')
    el.className = 'sqlite-error-hint'
    el.textContent = err?.message || String(err)
    return el
  }

  // ---- Actions ----------------------------------------------------------
  async function refreshOpenList() {
    openDbs = await window.api.sqlite.listOpen()
  }

  async function refreshTableList() {
    if (!activeDbId) {
      activeTables = []
      return
    }
    activeTables = await window.api.sqlite.tables(activeDbId)
  }

  async function selectDb(dbId) {
    activeDbId = dbId
    activeTable = null
    dataOffset = 0
    dataSearchTerm = ''
    await refreshTableList()
    renderSidebar()
    renderMain()
  }

  function selectTable(name) {
    activeTable = name
    activeTab = 'data'
    dataOffset = 0
    dataSearchTerm = ''
    renderSidebar()
    renderMain()
  }

  async function closeDb(dbId) {
    await window.api.sqlite.close(dbId)
    await refreshOpenList()
    if (activeDbId === dbId) {
      activeDbId = openDbs[0]?.id ?? null
      activeTable = null
      await refreshTableList()
    }
    renderSidebar()
    renderMain()
  }

  openBtn.addEventListener('click', async () => {
    try {
      const result = await window.api.sqlite.open()
      if (result.canceled) return
      await refreshOpenList()
      await selectDb(result.id)
    } catch (err) {
      showToast({ title: 'Falha ao abrir banco', text: err.message, variant: 'warn' })
    }
  })

  exportJsonBtn.addEventListener('click', async () => {
    if (!activeDbId) {
      showToast({ title: 'Abra um banco e selecione uma tabela primeiro', variant: 'warn' })
      return
    }
    try {
      const source = activeTable ? { table: activeTable } : null
      if (!source) {
        showToast({ title: 'Selecione uma tabela para exportar', variant: 'warn' })
        return
      }
      const result = await window.api.sqlite.exportJson(activeDbId, source)
      if (!result.canceled) showToast({ title: 'Exportado para JSON', text: `${result.rowCount} linha(s) em ${result.path}` })
    } catch (err) {
      showToast({ title: 'Falha ao exportar JSON', text: err.message, variant: 'warn' })
    }
  })

  exportCsvBtn.addEventListener('click', async () => {
    if (!activeDbId || !activeTable) {
      showToast({ title: 'Abra um banco e selecione uma tabela primeiro', variant: 'warn' })
      return
    }
    try {
      const result = await window.api.sqlite.exportCsv(activeDbId, { table: activeTable })
      if (!result.canceled) showToast({ title: 'Exportado para CSV', text: `${result.rowCount} linha(s) em ${result.path}` })
    } catch (err) {
      showToast({ title: 'Falha ao exportar CSV', text: err.message, variant: 'warn' })
    }
  })

  backupBtn.addEventListener('click', async () => {
    if (!activeDbId) {
      showToast({ title: 'Abra um banco primeiro', variant: 'warn' })
      return
    }
    try {
      const result = await window.api.sqlite.backup(activeDbId)
      if (!result.canceled) showToast({ title: 'Backup salvo', text: result.path })
    } catch (err) {
      showToast({ title: 'Falha ao fazer backup', text: err.message, variant: 'warn' })
    }
  })

  // ---- Initial load -----------------------------------------------------
  refreshOpenList().then(async () => {
    if (initialPaths.length > 0) {
      for (const filePath of initialPaths) {
        try {
          const result = await window.api.sqlite.openPath(filePath)
          await refreshOpenList()
          await selectDb(result.id)
        } catch (err) {
          console.error('sqlite:openPath failed', err)
        }
      }
      return
    }
    renderSidebar()
    renderMain()
  })

  return root
}
