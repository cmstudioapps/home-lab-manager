// Collapsible tree renderer for a parsed JSON value — visual language
// (chevrons, row hover, monospace meta) mirrors components/db-tree.js
// so the JSON explorer feels consistent with the rest of the app, even
// though the data shape here is a live JS value instead of a scanned
// file listing.

import { icon } from '../icons/icons.js'

const PREVIEW_MAX_LENGTH = 80

function typeOf(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value // 'object' | 'string' | 'number' | 'boolean' | 'undefined'
}

function isExpandable(value) {
  const t = typeOf(value)
  return t === 'object' || t === 'array'
}

function formatScalarPreview(value) {
  if (typeof value === 'string') {
    const trimmed = value.length > PREVIEW_MAX_LENGTH ? `${value.slice(0, PREVIEW_MAX_LENGTH)}…` : value
    return `"${trimmed}"`
  }
  return String(value)
}

function childCountLabel(value) {
  if (Array.isArray(value)) return `[${value.length}]`
  return `{${Object.keys(value).length}}`
}

/**
 * @param {{ key: string|number|null, value: unknown, path: string }} entry
 * @param {{ highlightPaths: Set<string> }} ctx
 * @param {number} depth
 * @returns {HTMLElement}
 */
function renderNode(entry, ctx, depth) {
  const { key, value, path: nodePath } = entry
  const expandable = isExpandable(value)

  const wrap = document.createElement('div')
  wrap.className = 'json-tree__node'

  const row = document.createElement('button')
  row.type = 'button'
  row.className = 'json-tree__row db-tree__row'
  if (ctx.highlightPaths.has(nodePath)) row.classList.add('json-tree__row--match')
  row.title = nodePath || '(root)'

  const chevron = document.createElement('span')
  chevron.className = 'db-tree__chevron'
  chevron.innerHTML = expandable ? icon('chevronDown') : ''
  row.appendChild(chevron)

  if (key !== null) {
    const keyEl = document.createElement('span')
    keyEl.className = 'json-tree__key'
    keyEl.textContent = typeof key === 'number' ? `[${key}]` : key
    row.appendChild(keyEl)
  }

  if (expandable) {
    const countEl = document.createElement('span')
    countEl.className = 'json-tree__count'
    countEl.textContent = childCountLabel(value)
    row.appendChild(countEl)
  } else {
    const valueEl = document.createElement('span')
    valueEl.className = `json-tree__value json-tree__value--${typeOf(value)}`
    valueEl.textContent = formatScalarPreview(value)
    row.appendChild(valueEl)
  }

  wrap.appendChild(row)

  if (expandable) {
    const childrenWrap = document.createElement('div')
    childrenWrap.className = 'db-tree__children'

    const entries = Array.isArray(value)
      ? value.map((v, i) => ({ key: i, value: v, path: `${nodePath}[${i}]` }))
      : Object.entries(value).map(([k, v]) => ({ key: k, value: v, path: nodePath ? `${nodePath}.${k}` : k }))

    if (entries.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'json-tree__empty-children'
      empty.textContent = Array.isArray(value) ? '(array vazio)' : '(objeto vazio)'
      childrenWrap.appendChild(empty)
    } else {
      for (const child of entries) {
        childrenWrap.appendChild(renderNode(child, ctx, depth + 1))
      }
    }

    wrap.appendChild(childrenWrap)

    // Auto-expand the first couple of levels so a freshly opened file
    // shows useful structure immediately; deeper levels start collapsed
    // to avoid rendering huge subtrees up front.
    let expanded = depth < 2
    childrenWrap.style.display = expanded ? '' : 'none'
    chevron.innerHTML = icon(expanded ? 'chevronDown' : 'chevronRight')

    row.addEventListener('click', () => {
      expanded = !expanded
      childrenWrap.style.display = expanded ? '' : 'none'
      chevron.innerHTML = icon(expanded ? 'chevronDown' : 'chevronRight')
    })
  }

  return wrap
}

/**
 * Renders a full collapsible tree for `value`. `highlightPaths` is an
 * optional Set of dotted/bracketed paths (as produced by
 * service.js#searchJsonValue) to visually mark as search matches.
 * @param {{ value: unknown, highlightPaths?: Set<string> }} options
 * @returns {HTMLElement}
 */
export function createJsonTree({ value, highlightPaths = new Set() }) {
  const container = document.createElement('div')
  container.className = 'json-tree db-tree'

  if (value === undefined) {
    const empty = document.createElement('div')
    empty.className = 'db-tree-empty'
    empty.textContent = 'Nada para mostrar.'
    container.appendChild(empty)
    return container
  }

  const ctx = { highlightPaths }
  container.appendChild(renderNode({ key: null, value, path: '' }, ctx, 0))
  return container
}
