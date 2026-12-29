// Command Palette (⌘K / Ctrl+K) — fast, keyboard-first way to jump
// anywhere and run anything: navigate to a screen, open a project, or
// start/stop any registered command or action from wherever you are.
//
// Self-contained: builds its own overlay, does its own fuzzy filtering
// and keyboard handling, and talks to the app only through the small
// `nav` object passed to initCommandPalette (plus window.api for data).

import { icon } from '../icons/icons.js'
import { showToast } from './toast.js'

/** @type {{ routes: {id,label,icon}[], setRoute: (id:string)=>void, openProject: (p:object)=>void } | null} */
let nav = null

let overlayEl = null
let inputEl = null
let listEl = null
let helpEl = null
let items = [] // current filtered items
let allItems = [] // full set for the current open session
let activeIndex = 0
let lastFocused = null

/**
 * @param {{ routes: Array<{id:string,label:string,icon:string}>, setRoute: (id:string)=>void, openProject: (project:object)=>void }} navigation
 */
export function initCommandPalette(navigation) {
  nav = navigation

  window.addEventListener('keydown', (event) => {
    const mod = event.metaKey || event.ctrlKey

    // ⌘K / Ctrl+K — toggle the palette.
    if (mod && (event.key === 'k' || event.key === 'K')) {
      event.preventDefault()
      isOpen() ? close() : open()
      return
    }

    // ⌘1..N — jump straight to a sidebar route.
    if (mod && !event.shiftKey && /^[1-9]$/.test(event.key)) {
      const idx = Number(event.key) - 1
      if (nav.routes[idx]) {
        event.preventDefault()
        nav.setRoute(nav.routes[idx].id)
      }
      return
    }

    // Shift + / (i.e. "?") — keyboard shortcuts help, when not typing.
    if (event.key === '?' && !isTypingTarget(event.target) && !isOpen()) {
      event.preventDefault()
      toggleHelp()
      return
    }

    if (event.key === 'Escape') {
      if (helpEl && helpEl.classList.contains('is-open')) {
        event.preventDefault()
        closeHelp()
      } else if (isOpen()) {
        event.preventDefault()
        close()
      }
    }
  })
}

function isTypingTarget(el) {
  if (!el) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable
}

function isOpen() {
  return overlayEl && overlayEl.classList.contains('is-open')
}

// --------------------------------------------------------------------
// Palette lifecycle
// --------------------------------------------------------------------

function ensureDom() {
  if (overlayEl) return

  overlayEl = document.createElement('div')
  overlayEl.className = 'cmdk'
  overlayEl.setAttribute('role', 'dialog')
  overlayEl.setAttribute('aria-modal', 'true')
  overlayEl.setAttribute('aria-label', 'Paleta de comandos')

  const panel = document.createElement('div')
  panel.className = 'cmdk__panel'

  const searchRow = document.createElement('div')
  searchRow.className = 'cmdk__search'
  const searchGlyph =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>'
  searchRow.innerHTML = `<span class="cmdk__search-icon">${searchGlyph}</span>`

  inputEl = document.createElement('input')
  inputEl.className = 'cmdk__input'
  inputEl.type = 'text'
  inputEl.placeholder = 'Buscar telas, projetos, comandos e ações…'
  inputEl.setAttribute('aria-label', 'Buscar')
  inputEl.autocomplete = 'off'
  inputEl.spellcheck = false
  searchRow.appendChild(inputEl)

  const kbd = document.createElement('span')
  kbd.className = 'cmdk__hint'
  kbd.textContent = 'esc'
  searchRow.appendChild(kbd)

  listEl = document.createElement('div')
  listEl.className = 'cmdk__list'
  listEl.setAttribute('role', 'listbox')

  const foot = document.createElement('div')
  foot.className = 'cmdk__foot'
  foot.innerHTML = `
    <span><kbd>↑</kbd><kbd>↓</kbd> navegar</span>
    <span><kbd>↵</kbd> selecionar</span>
    <span><kbd>esc</kbd> fechar</span>
  `

  panel.append(searchRow, listEl, foot)
  overlayEl.appendChild(panel)
  document.body.appendChild(overlayEl)

  overlayEl.addEventListener('mousedown', (e) => {
    if (e.target === overlayEl) close()
  })
  inputEl.addEventListener('input', () => {
    filter(inputEl.value)
  })
  inputEl.addEventListener('keydown', onInputKeydown)
}

async function open() {
  ensureDom()
  lastFocused = document.activeElement
  overlayEl.classList.add('is-open')
  inputEl.value = ''
  listEl.innerHTML = `<div class="cmdk__empty">Carregando…</div>`
  requestAnimationFrame(() => inputEl.focus())

  allItems = await buildItems()
  filter('')
}

function close() {
  if (!overlayEl) return
  overlayEl.classList.remove('is-open')
  items = []
  allItems = []
  if (lastFocused && typeof lastFocused.focus === 'function') lastFocused.focus()
}

// --------------------------------------------------------------------
// Items
// --------------------------------------------------------------------

async function buildItems() {
  const result = []

  for (const r of nav.routes) {
    result.push({
      group: 'Telas',
      label: r.label,
      sub: 'Abrir tela',
      iconName: r.icon,
      keywords: r.label.toLowerCase(),
      run: () => nav.setRoute(r.id)
    })
  }

  const [projects, targets] = await Promise.all([
    window.api.projects.list().catch(() => []),
    window.api.automations.listTargets().catch(() => ({ commands: [], actions: [] }))
  ])

  for (const p of projects) {
    result.push({
      group: 'Projetos',
      label: p.name,
      sub: p.directory || 'Abrir projeto',
      iconName: 'projects',
      keywords: `${p.name} ${p.directory || ''} ${p.tech || ''}`.toLowerCase(),
      run: () => nav.openProject(p)
    })
  }

  for (const c of targets.commands || []) {
    result.push({
      group: 'Executar',
      label: c.label,
      sub: `${c.projectName} · ${c.summary}`,
      iconName: 'play',
      keywords: `${c.label} ${c.projectName} ${c.summary}`.toLowerCase(),
      run: async () => {
        await window.api.processes.start(c.targetId)
        showToast({ title: `Iniciando "${c.label}"`, text: c.projectName })
      }
    })
  }

  for (const a of targets.actions || []) {
    result.push({
      group: 'Executar',
      label: a.label,
      sub: a.projectName ? `${a.projectName} · ação` : 'Ação global',
      iconName: 'bolt',
      keywords: `${a.label} ${a.projectName || ''} acao`.toLowerCase(),
      run: async () => {
        await window.api.actions.run(a.targetId)
        showToast({ title: `Executando "${a.label}"`, text: a.projectName || 'Ação global' })
      }
    })
  }

  return result
}

// --------------------------------------------------------------------
// Filtering + rendering
// --------------------------------------------------------------------

function filter(query) {
  const q = query.trim().toLowerCase()
  if (!q) {
    items = allItems.slice()
  } else {
    items = allItems
      .map((it) => ({ it, score: matchScore(it.keywords, q) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => a.score - b.score)
      .map((x) => x.it)
  }
  activeIndex = 0
  renderList()
}

/** Lower score = better match. -1 = no match. */
function matchScore(haystack, q) {
  const idx = haystack.indexOf(q)
  if (idx >= 0) return idx
  // subsequence fallback (fuzzy)
  let hi = 0
  for (let i = 0; i < q.length; i++) {
    hi = haystack.indexOf(q[i], hi)
    if (hi === -1) return -1
    hi++
  }
  return 1000
}

function renderList() {
  if (items.length === 0) {
    listEl.innerHTML = `<div class="cmdk__empty">Nada encontrado</div>`
    return
  }

  listEl.innerHTML = ''
  let currentGroup = null
  items.forEach((it, i) => {
    if (it.group !== currentGroup) {
      currentGroup = it.group
      const gh = document.createElement('div')
      gh.className = 'cmdk__group'
      gh.textContent = it.group
      listEl.appendChild(gh)
    }
    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'cmdk__item' + (i === activeIndex ? ' is-active' : '')
    row.dataset.index = String(i)
    row.setAttribute('role', 'option')
    row.innerHTML = `
      <span class="cmdk__item-icon">${icon(it.iconName)}</span>
      <span class="cmdk__item-text">
        <span class="cmdk__item-label"></span>
        <span class="cmdk__item-sub"></span>
      </span>
    `
    row.querySelector('.cmdk__item-label').textContent = it.label
    row.querySelector('.cmdk__item-sub').textContent = it.sub || ''
    row.addEventListener('mousemove', () => setActive(i))
    row.addEventListener('click', () => execute(i))
    listEl.appendChild(row)
  })
  scrollActiveIntoView()
}

function setActive(i) {
  if (i === activeIndex) return
  activeIndex = i
  for (const el of listEl.querySelectorAll('.cmdk__item')) {
    el.classList.toggle('is-active', Number(el.dataset.index) === activeIndex)
  }
}

function scrollActiveIntoView() {
  const el = listEl.querySelector('.cmdk__item.is-active')
  if (el) el.scrollIntoView({ block: 'nearest' })
}

function onInputKeydown(e) {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    if (items.length) {
      activeIndex = (activeIndex + 1) % items.length
      renderList()
    }
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    if (items.length) {
      activeIndex = (activeIndex - 1 + items.length) % items.length
      renderList()
    }
  } else if (e.key === 'Enter') {
    e.preventDefault()
    execute(activeIndex)
  }
}

async function execute(i) {
  const it = items[i]
  if (!it) return
  close()
  try {
    await it.run()
  } catch (err) {
    showToast({ title: 'Não foi possível executar', text: err.message, variant: 'warn' })
  }
}

// --------------------------------------------------------------------
// Keyboard shortcuts help overlay (?)
// --------------------------------------------------------------------

const SHORTCUTS = [
  { keys: ['⌘', 'K'], label: 'Abrir a paleta de comandos' },
  { keys: ['⌘', '1–4'], label: 'Ir para Projetos / Terminal / Monitor / Ajustes' },
  { keys: ['?'], label: 'Mostrar estes atalhos' },
  { keys: ['esc'], label: 'Fechar paleta / diálogo' }
]

function toggleHelp() {
  ensureHelpDom()
  helpEl.classList.contains('is-open') ? closeHelp() : helpEl.classList.add('is-open')
}

function closeHelp() {
  if (helpEl) helpEl.classList.remove('is-open')
}

function ensureHelpDom() {
  if (helpEl) return
  helpEl = document.createElement('div')
  helpEl.className = 'cmdk-help'
  helpEl.setAttribute('role', 'dialog')
  helpEl.setAttribute('aria-label', 'Atalhos de teclado')

  const panel = document.createElement('div')
  panel.className = 'cmdk-help__panel'
  panel.innerHTML = `<div class="cmdk-help__title">Atalhos de teclado</div>`

  for (const s of SHORTCUTS) {
    const row = document.createElement('div')
    row.className = 'cmdk-help__row'
    const keys = s.keys.map((k) => `<kbd>${k}</kbd>`).join('')
    row.innerHTML = `<span class="cmdk-help__keys">${keys}</span><span class="cmdk-help__label"></span>`
    row.querySelector('.cmdk-help__label').textContent = s.label
    panel.appendChild(row)
  }

  helpEl.appendChild(panel)
  document.body.appendChild(helpEl)
  helpEl.addEventListener('mousedown', (e) => {
    if (e.target === helpEl) closeHelp()
  })
}
