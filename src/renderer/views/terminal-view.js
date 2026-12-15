// Terminal view — Stage 5.
//
// Full-bleed, multi-session interactive terminal. Each tab owns one
// xterm.js instance wired to one main-process PTY session
// (window.api.terminal.*). Sessions are independent: typing in one
// never affects another, and closing/killing one leaves the rest
// running. The renderer never gets raw ipcRenderer or node-pty — only
// the named create/write/resize/kill/onData/onExit functions exposed
// by the preload script.

import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { icon } from '../icons/icons.js'
import { createButton } from '../components/button.js'

/**
 * Reads the current resolved CSS custom properties so the xterm theme
 * matches the app's design tokens (and stays correct across light/dark
 * switches without hardcoding colors here).
 */
function readXtermTheme() {
  const styles = getComputedStyle(document.body)
  const get = (name) => styles.getPropertyValue(name).trim()
  return {
    background: get('--color-bg-elevated') || '#1c1c1e',
    foreground: get('--color-text-primary') || '#f5f5f7',
    cursor: get('--color-accent') || '#409cff',
    cursorAccent: get('--color-bg-elevated') || '#1c1c1e',
    selectionBackground: get('--color-accent-soft') || 'rgba(64,156,255,0.3)',
    black: '#1c1c1e',
    red: '#ff6961',
    green: '#34c759',
    yellow: '#ff9f0a',
    blue: '#409cff',
    magenta: '#bf5af2',
    cyan: '#64d2ff',
    white: '#f5f5f7',
    brightBlack: '#6e6e73',
    brightRed: '#ff8a80',
    brightGreen: '#63d77d',
    brightYellow: '#ffd60a',
    brightBlue: '#64b4ff',
    brightMagenta: '#da8fff',
    brightCyan: '#8fe3ff',
    brightWhite: '#ffffff'
  }
}

/** @typedef {{ id: string, title: string, term: Terminal, fit: FitAddon, host: HTMLElement, tabEl: HTMLElement, unsubData: () => void, unsubExit: () => void, exited: boolean }} SessionEntry */

/**
 * @param {{ theme?: { mode: string, resolved: string }, cwd?: string|null }} [options]
 *   `cwd` spawns every session's PTY rooted at that directory (e.g. a
 *   project's folder, when this view is mounted inside the project
 *   detail "Terminal" tab). Omitted/null keeps the default home dir
 *   used by the global Terminal route.
 * @returns {HTMLElement}
 */
export function renderTerminalView(options = {}) {
  const { cwd = null } = options
  const root = document.createElement('section')
  root.className = 'terminal-view'

  const toolbar = document.createElement('div')
  toolbar.className = 'terminal-view__toolbar'

  const tabsBar = document.createElement('div')
  tabsBar.className = 'terminal-tabs'
  toolbar.appendChild(tabsBar)

  const toolbarActions = document.createElement('div')
  toolbarActions.className = 'terminal-view__toolbar-actions'

  const newTabBtn = createButton({ label: 'Nova sessão', variant: 'secondary', icon: icon('plus') })
  toolbarActions.appendChild(newTabBtn)

  const clearBtn = createButton({ label: 'Limpar', variant: 'ghost' })
  toolbarActions.appendChild(clearBtn)

  const closeBtn = createButton({ label: 'Fechar sessão', variant: 'ghost' })
  toolbarActions.appendChild(closeBtn)

  toolbar.appendChild(toolbarActions)
  root.appendChild(toolbar)

  const stage = document.createElement('div')
  stage.className = 'terminal-stage'
  root.appendChild(stage)

  /** @type {Map<string, SessionEntry>} */
  const sessionsById = new Map()
  /** @type {string|null} */
  let activeId = null
  let nextTabNumber = 1

  function activeSession() {
    return activeId ? sessionsById.get(activeId) : null
  }

  function setActive(id) {
    activeId = id
    for (const session of sessionsById.values()) {
      const isActive = session.id === id
      session.host.classList.toggle('is-active', isActive)
      session.tabEl.classList.toggle('is-active', isActive)
    }
    const session = sessionsById.get(id)
    if (session) {
      session.fit.fit()
      session.term.focus()
    }
    updateToolbarEnabled()
  }

  function updateToolbarEnabled() {
    const hasActive = Boolean(activeSession())
    clearBtn.disabled = !hasActive
    closeBtn.disabled = !hasActive
  }

  function renderEmptyHint() {
    if (sessionsById.size > 0) return
    stage.querySelector('.terminal-empty')?.remove()
    const empty = document.createElement('div')
    empty.className = 'terminal-empty'
    empty.textContent = 'Nenhuma sessão aberta. Clique em "Nova sessão" para iniciar um shell.'
    stage.appendChild(empty)
  }

  async function openSession() {
    stage.querySelector('.terminal-empty')?.remove()

    const tabEl = document.createElement('button')
    tabEl.type = 'button'
    tabEl.className = 'terminal-tab'
    const title = `Sessão ${nextTabNumber++}`
    tabEl.innerHTML = `<span class="terminal-tab__dot"></span><span class="terminal-tab__label">${title}</span>`
    tabsBar.appendChild(tabEl)

    const host = document.createElement('div')
    host.className = 'terminal-host'
    stage.appendChild(host)

    const term = new Terminal({
      fontFamily: 'var(--font-mono)',
      fontSize: 13,
      cursorBlink: true,
      theme: readXtermTheme(),
      scrollback: 5000,
      allowProposedApi: true
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)

    let id
    try {
      const createOptions = { cols: 80, rows: 24 }
      if (cwd) createOptions.cwd = cwd
      const result = await window.api.terminal.create(createOptions)
      id = result.id
      // node-pty was spawned with a placeholder size; immediately fit to
      // the real host element and push the true size to the PTY.
    } catch (err) {
      console.error('terminal:create failed', err)
      term.writeln(`\r\n\x1b[31mFalha ao criar sessão: ${err.message}\x1b[0m`)
      return
    }

    const unsubData = window.api.terminal.onData((payload) => {
      if (payload.sessionId !== id) return
      term.write(payload.data)
    })
    const unsubExit = window.api.terminal.onExit((payload) => {
      if (payload.sessionId !== id) return
      const session = sessionsById.get(id)
      if (session) session.exited = true
      term.writeln(`\r\n\x1b[2m[sessão encerrada${payload.exitCode !== null ? ` — código ${payload.exitCode}` : ''}]\x1b[0m`)
      tabEl.classList.add('is-exited')
    })

    term.onData((data) => {
      const session = sessionsById.get(id)
      if (!session || session.exited) return
      window.api.terminal.write(id, data).catch((err) => console.error('terminal:write failed', err))
    })

    tabEl.addEventListener('click', () => setActive(id))

    const session = { id, title, term, fit, host, tabEl, unsubData, unsubExit, exited: false }
    sessionsById.set(id, session)
    setActive(id)

    // Fit after layout settles, then push the real size to the PTY so
    // the shell's line-wrapping matches the visible area from the start.
    requestAnimationFrame(() => {
      fit.fit()
      pushResize(session)
    })

    return session
  }

  function pushResize(session) {
    const { cols, rows } = session.term
    window.api.terminal.resize(session.id, cols, rows).catch((err) => console.error('terminal:resize failed', err))
  }

  async function closeSession(id) {
    const session = sessionsById.get(id)
    if (!session) return

    session.unsubData()
    session.unsubExit()
    try {
      await window.api.terminal.kill(id)
    } catch (err) {
      console.error('terminal:kill failed', err)
    }
    session.term.dispose()
    session.host.remove()
    session.tabEl.remove()
    sessionsById.delete(id)

    if (activeId === id) {
      const remaining = Array.from(sessionsById.keys())
      activeId = remaining.length > 0 ? remaining[remaining.length - 1] : null
      if (activeId) setActive(activeId)
      else updateToolbarEnabled()
    }
    renderEmptyHint()
  }

  newTabBtn.addEventListener('click', () => openSession())

  clearBtn.addEventListener('click', () => {
    const session = activeSession()
    if (session) session.term.clear()
  })

  closeBtn.addEventListener('click', () => {
    if (activeId) closeSession(activeId)
  })

  // Resize all sessions' PTYs + fit their xterm instances whenever the
  // stage container changes size (window resize, sidebar collapse,
  // etc.) — keeps the terminal genuinely resizable with the window.
  const resizeObserver = new ResizeObserver(() => {
    const session = activeSession()
    if (!session) return
    session.fit.fit()
    pushResize(session)
  })
  resizeObserver.observe(stage)

  // React to app theme changes (light/dark/system) without tearing
  // down any running session — xterm supports live theme updates.
  const unsubscribeTheme = window.api.theme.onChange(() => {
    // Wait a tick so the CSS custom properties have actually updated
    // on `document.body` before we read them back out.
    requestAnimationFrame(() => {
      const theme = readXtermTheme()
      for (const session of sessionsById.values()) {
        session.term.options.theme = theme
      }
    })
  })

  // Views are swapped wholesale (replaceChildren) with no unmount hook
  // in this app; detect our own removal from the DOM to tear down
  // sessions/observers/subscriptions instead of leaking them.
  const teardownObserver = new MutationObserver(() => {
    if (document.body.contains(root)) return
    teardownObserver.disconnect()
    resizeObserver.disconnect()
    unsubscribeTheme()
    for (const id of Array.from(sessionsById.keys())) closeSession(id)
  })
  teardownObserver.observe(document.getElementById('app'), { childList: true, subtree: true })

  renderEmptyHint()
  updateToolbarEnabled()
  openSession()

  return root
}
