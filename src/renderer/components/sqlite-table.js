// Reusable data grid for the SQLite Explorer: renders a set of columns
// + rows, optionally with inline-editable cells and a trailing actions
// column (edit/delete). Purely presentational — callers own all state
// and pass fresh data in; this module never calls window.api itself.

import { icon } from '../icons/icons.js'

function formatCell(value) {
  if (value === null || value === undefined) return ''
  if (value instanceof Uint8Array) return `<blob ${value.length}b>`
  return String(value)
}

/**
 * @param {{
 *   columns: string[],
 *   rows: Record<string, unknown>[],
 *   editable?: boolean,
 *   onEditRow?: (row: Record<string, unknown>) => void,
 *   onDeleteRow?: (row: Record<string, unknown>) => void
 * }} options
 * @returns {HTMLElement}
 */
export function createSqliteTable({ columns, rows, editable = false, onEditRow, onDeleteRow }) {
  const wrap = document.createElement('div')
  wrap.className = 'sqlite-table-wrap'

  if (!columns || columns.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'sqlite-table-empty'
    empty.textContent = 'Sem colunas para exibir.'
    wrap.appendChild(empty)
    return wrap
  }

  const table = document.createElement('table')
  table.className = 'sqlite-table'

  const thead = document.createElement('thead')
  const headRow = document.createElement('tr')
  for (const col of columns) {
    const th = document.createElement('th')
    th.textContent = col
    headRow.appendChild(th)
  }
  if (editable) {
    const th = document.createElement('th')
    th.className = 'sqlite-table__actions-head'
    th.textContent = ''
    headRow.appendChild(th)
  }
  thead.appendChild(headRow)
  table.appendChild(thead)

  const tbody = document.createElement('tbody')

  if (!rows || rows.length === 0) {
    const tr = document.createElement('tr')
    const td = document.createElement('td')
    td.colSpan = columns.length + (editable ? 1 : 0)
    td.className = 'sqlite-table__empty-cell'
    td.textContent = 'Nenhuma linha encontrada.'
    tr.appendChild(td)
    tbody.appendChild(tr)
  } else {
    for (const row of rows) {
      const tr = document.createElement('tr')
      for (const col of columns) {
        const td = document.createElement('td')
        td.textContent = formatCell(row[col])
        td.title = formatCell(row[col])
        tr.appendChild(td)
      }
      if (editable) {
        const td = document.createElement('td')
        td.className = 'sqlite-table__actions'

        const editBtn = document.createElement('button')
        editBtn.type = 'button'
        editBtn.className = 'sqlite-table__action-btn'
        editBtn.innerHTML = icon('pencil')
        editBtn.title = 'Editar linha'
        editBtn.addEventListener('click', () => onEditRow?.(row))
        td.appendChild(editBtn)

        const delBtn = document.createElement('button')
        delBtn.type = 'button'
        delBtn.className = 'sqlite-table__action-btn sqlite-table__action-btn--danger'
        delBtn.innerHTML = icon('trash')
        delBtn.title = 'Excluir linha'
        delBtn.addEventListener('click', () => onDeleteRow?.(row))
        td.appendChild(delBtn)

        tr.appendChild(td)
      }
      tbody.appendChild(tr)
    }
  }

  table.appendChild(tbody)
  wrap.appendChild(table)
  return wrap
}
