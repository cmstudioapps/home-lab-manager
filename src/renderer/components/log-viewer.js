// Per-command log viewer — Stage 5.
//
// Replaces the Stage 4 bare `<div class="command-output">` with a real
// panel: stream filter (stdout/stderr/all), substring search (filters
// + highlights), a live-tail toggle, a configurable line limit, and a
// "Limpar" action that truncates the on-disk log file.
//
// History/search/pagination always goes through `window.api.logs.read`
// (bounded, paged reads backed by the on-disk log file — see
// main/modules/logs/reader.js). Live tail does NOT poll that endpoint;
// the caller (commands-section.js, which already subscribes to
// `processes:event` for status pills) feeds new lines in directly via
// `appendLive()`, matching the doc's "reuse the existing processes:event
// stream" requirement. The file remains the durable backing store used
// only for history/search/reload, never for the live path.

import { icon } from '../icons/icons.js'
import { showToast } from './toast.js'
import { confirmAction } from './confirm-dialog.js'

const LINE_LIMIT_OPTIONS = [100, 200, 500, 1000]
const DEFAULT_LIMIT = 200

function escapeHtml(value) {
  const div = document.createElement('div')
  div.textContent = value ?? ''
  return div.innerHTML
}

/**
 * Wraps case-insensitive matches of `query` in <mark> for highlight,
 * operating on already-HTML-escaped text.
 * @param {string} escapedText
 * @param {string} query
 */
function highlight(escapedText, query) {
  if (!query) return escapedText
  const escapedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return escapedText.replace(new RegExp(`(${escapedQuery})`, 'ig'), '<mark>$1</mark>')
}

/**
 * @param {{ commandId: number }} options
 * @returns {{ element: HTMLElement, appendLive: (stream: 'stdout'|'stderr', line: string) => void, destroy: () => void }}
 */
export function createLogViewer({ commandId }) {
  const root = document.createElement('div')
  root.className = 'log-viewer'

  // ---- toolbar --------------------------------------------------------

  const toolbar = document.createElement('div')
  toolbar.className = 'log-viewer__toolbar'

  const streamSelect = document.createElement('select')
  streamSelect.className = 'log-viewer__select'
  streamSelect.innerHTML = `
    <option value="all">stdout + stderr</option>
    <option value="stdout">apenas stdout</option>
    <option value="stderr">apenas stderr</option>
  `
  toolbar.appendChild(streamSelect)

  const searchInput = document.createElement('input')
  searchInput.type = 'search'
  searchInput.className = 'log-viewer__search'
  searchInput.placeholder = 'Buscar no log…'
  toolbar.appendChild(searchInput)

  const limitSelect = document.createElement('select')
  limitSelect.className = 'log-viewer__select'
  limitSelect.innerHTML = LINE_LIMIT_OPTIONS.map((n) => `<option value="${n}">${n} linhas</option>`).join('')
  limitSelect.value = String(DEFAULT_LIMIT)
  toolbar.appendChild(limitSelect)

  const liveToggleLabel = document.createElement('label')
  liveToggleLabel.className = 'log-viewer__live-toggle'
  const liveToggle = document.createElement('input')
  liveToggle.type = 'checkbox'
  liveToggle.checked = true
  liveToggleLabel.appendChild(liveToggle)
  liveToggleLabel.appendChild(document.createTextNode('ao vivo'))
  toolbar.appendChild(liveToggleLabel)

  const clearBtn = document.createElement('button')
  clearBtn.type = 'button'
  clearBtn.className = 'icon-btn icon-btn--danger'
  clearBtn.innerHTML = icon('trash')
  clearBtn.setAttribute('aria-label', 'Limpar log')
  clearBtn.title = 'Limpar log (apaga o arquivo em disco)'
  toolbar.appendChild(clearBtn)

  root.appendChild(toolbar)

  // ---- body -------------------------------------------------------

  const loadOlderBtn = document.createElement('button')
  loadOlderBtn.type = 'button'
  loadOlderBtn.className = 'log-viewer__load-older'
  loadOlderBtn.textContent = 'Carregar mais antigas'
  loadOlderBtn.style.display = 'none'
  root.appendChild(loadOlderBtn)

  const body = document.createElement('div')
  body.className = 'log-viewer__body'
  root.appendChild(body)

  // ---- state --------------------------------------------------------

  let query = ''
  let streamFilter = 'all'
  let limit = DEFAULT_LIMIT
  let liveEnabled = true
  /** Byte cursor for "load older"; null means no more history. */
  let nextBefore = null
  let destroyed = false

  function matchesFilters(stream, text) {
    if (streamFilter !== 'all' && stream !== streamFilter) return false
    if (query && !text.toLowerCase().includes(query.toLowerCase())) return false
    return true
  }

  function renderLineEl(stream, text, at) {
    const lineEl = document.createElement('div')
    lineEl.className = `log-viewer__line log-viewer__line--${stream}`
    const escaped = escapeHtml(text)
    lineEl.innerHTML = highlight(escaped, query)
    if (at) lineEl.title = at
    return lineEl
  }

  function isScrolledToBottom() {
    return body.scrollHeight - body.scrollTop - body.clientHeight < 24
  }

  /**
   * Live-path entry point — called by the owning commands-section for
   * every new output chunk's split lines. Never touches disk; purely
   * appends to the DOM if the line currently passes the active filters
   * and the live-tail toggle is on.
   */
  function appendLive(stream, text) {
    if (destroyed) return
    if (!liveEnabled) return
    if (!matchesFilters(stream, text)) return

    const wasAtBottom = isScrolledToBottom()
    body.appendChild(renderLineEl(stream, text, null))

    // Keep the DOM bounded to the configured limit even while tailing
    // live, same spirit as the Stage 4 output ring buffer.
    while (body.children.length > limit) {
      body.firstElementChild?.remove()
    }
    if (wasAtBottom) body.scrollTop = body.scrollHeight
  }

  /**
   * (Re)loads the newest page from disk, replacing the body contents.
   * Used on first mount and whenever a filter/search/limit changes.
   */
  async function reload() {
    try {
      const page = await window.api.logs.read(commandId, { stream: streamFilter, search: query || undefined, limit })
      body.replaceChildren()
      if (page.lines.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'log-viewer__empty'
        empty.textContent = 'Sem linhas de log ainda.'
        body.appendChild(empty)
      } else {
        for (const { stream, text, at } of page.lines) {
          body.appendChild(renderLineEl(stream, text, at))
        }
      }
      body.scrollTop = body.scrollHeight
      nextBefore = page.nextBefore
      loadOlderBtn.style.display = nextBefore ? '' : 'none'
    } catch (err) {
      console.error('logs:read failed', err)
      body.replaceChildren()
      const errEl = document.createElement('div')
      errEl.className = 'log-viewer__empty'
      errEl.textContent = `Falha ao carregar log: ${err.message}`
      body.appendChild(errEl)
    }
  }

  async function loadOlder() {
    if (!nextBefore) return
    loadOlderBtn.disabled = true
    try {
      const page = await window.api.logs.read(commandId, {
        stream: streamFilter,
        search: query || undefined,
        limit,
        before: nextBefore
      })
      const previousScrollHeight = body.scrollHeight
      const fragment = document.createDocumentFragment()
      for (const { stream, text, at } of page.lines) {
        fragment.appendChild(renderLineEl(stream, text, at))
      }
      body.insertBefore(fragment, body.firstChild)
      // Preserve scroll position relative to the content that was
      // already visible, instead of jumping to the top.
      body.scrollTop = body.scrollHeight - previousScrollHeight
      nextBefore = page.nextBefore
      loadOlderBtn.style.display = nextBefore ? '' : 'none'
    } catch (err) {
      console.error('logs:read (older) failed', err)
    } finally {
      loadOlderBtn.disabled = false
    }
  }

  let searchDebounceTimer = null
  searchInput.addEventListener('input', () => {
    clearTimeout(searchDebounceTimer)
    searchDebounceTimer = setTimeout(() => {
      query = searchInput.value.trim()
      reload()
    }, 200)
  })

  streamSelect.addEventListener('change', () => {
    streamFilter = streamSelect.value
    reload()
  })

  limitSelect.addEventListener('change', () => {
    limit = Number(limitSelect.value) || DEFAULT_LIMIT
    reload()
  })

  liveToggle.addEventListener('change', () => {
    liveEnabled = liveToggle.checked
  })

  loadOlderBtn.addEventListener('click', loadOlder)

  clearBtn.addEventListener('click', async () => {
    const confirmed = await confirmAction({
      title: 'Limpar log',
      message: 'Limpar o log deste comando? Isso apaga o histórico salvo em disco.',
      confirmLabel: 'Limpar',
      danger: true
    })
    if (!confirmed) return
    clearBtn.disabled = true
    try {
      await window.api.logs.clear(commandId)
      nextBefore = null
      body.replaceChildren()
      const empty = document.createElement('div')
      empty.className = 'log-viewer__empty'
      empty.textContent = 'Log limpo.'
      body.appendChild(empty)
    } catch (err) {
      console.error('logs:clear failed', err)
      showToast({ title: 'Falha ao limpar log', text: err.message, variant: 'warn' })
    } finally {
      clearBtn.disabled = false
    }
  })

  reload()

  return {
    element: root,
    appendLive,
    destroy() {
      destroyed = true
      clearTimeout(searchDebounceTimer)
    }
  }
}
