import { app, BrowserWindow, nativeTheme, ipcMain, Menu, dialog, session, shell } from 'electron'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isHttpUrl, isAllowedAppNavigation, isMediaPermissionAllowed } from './core/window-guards.js'
import { registerHandlers } from './ipc/router.js'
import { buildHandlers, applyThemeToNativeTheme } from './ipc/handlers.js'
import { getThemePreference } from './core/config.js'
import { initDb } from './core/db.js'
import { buildProjectsHandlers } from './modules/projects/handlers.js'
import { buildProcessesHandlers } from './modules/processes/handlers.js'
import * as processManager from './modules/processes/manager.js'
import { buildTerminalHandlers } from './modules/terminal/handlers.js'
import * as terminalManager from './modules/terminal/manager.js'
import { buildLogsHandlers } from './modules/logs/handlers.js'
import * as logsAppender from './modules/logs/appender.js'
import * as commandsService from './modules/projects/commands-service.js'
import { buildSqliteHandlers, closeAll as closeAllSqlite } from './modules/sqlite-explorer/handlers.js'
import { buildJsonHandlers } from './modules/json-explorer/handlers.js'
import { buildMetricsHandlers } from './modules/metrics/handlers.js'
import * as metricsCollector from './modules/metrics/collector.js'
import { buildActionsHandlers, stopAll as stopAllActions } from './modules/actions/handlers.js'
import * as actionsRunner from './modules/actions/runner.js'
import { buildAutomationsHandlers } from './modules/automations/handlers.js'
import * as automationsScheduler from './modules/automations/scheduler.js'
import { buildProjmonHandlers } from './modules/projmon/handlers.js'
import { buildUrlMonitorHandlers } from './modules/url-monitor/handlers.js'
import { buildDeployHandlers } from './modules/deploy/handlers.js'
import { buildEditorsHandlers } from './modules/editors/handlers.js'
import { buildAgentHandlers } from './modules/agent/handlers.js'
import { buildFaceLockHandlers } from './modules/facelock/handlers.js'
import { buildInternetHandlers } from './modules/internet/handlers.js'
import { buildWhatsappHandlers } from './modules/whatsapp/handlers.js'
import { restoreWhatsapp, stopWhatsapp } from './modules/whatsapp/service.js'
import * as internetService from './modules/internet/service.js'
import { restoreAutonomousWatchers } from './modules/agent/service.js'
import { startUrlMonitors, stopUrlMonitors } from './modules/url-monitor/service.js'
import * as projmonSampler from './modules/projmon/sampler.js'
import * as projmonGovernor from './modules/projmon/governor.js'
import * as projmonSettings from './modules/projmon/settings-service.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const isDev = !app.isPackaged
const RENDERER_DEV_SERVER_URL = process.env['ELECTRON_RENDERER_URL']

/** @type {BrowserWindow | null} */
let mainWindow = null

async function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 880,
    minHeight: 560,
    show: false,
    backgroundColor: '#00000000',
    icon: app.isPackaged ? path.join(process.resourcesPath, 'icon.png') : path.join(__dirname, '../../build/icon.png'),
    // Frameless: the renderer draws its own slim, branded title bar
    // (styled with the same design tokens as the rest of the app)
    // instead of the OS's generic chrome, which otherwise duplicates the
    // sidebar's "Home Lab" brand mark and clashes with the app's
    // minimalist identity. Window controls are reimplemented via IPC
    // below (minimize/maximize/close) — see wireWindowControls().
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
  })
  mainWindow.setMenuBarVisibility(false)

  // Janela nova nunca abre dentro do app: link http/https (ex.: os do
  // chat do Boby, target=_blank) vai pro navegador do sistema e
  // qualquer outro esquema é simplesmente negado.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) shell.openExternal(url).catch(() => {})
    return { action: 'deny' }
  })

  // A janela principal só navega no próprio app (index empacotado ou
  // dev server). Arrastar um link/arquivo pra dentro ou um redirect
  // não pode trocar o renderer — que tem a ponte IPC — por conteúdo
  // de fora.
  const rendererFileUrl = pathToFileURL(path.join(__dirname, '../renderer/index.html')).href
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const allowed = isAllowedAppNavigation(url, {
      appFileUrl: rendererFileUrl,
      devServerUrl: isDev ? RENDERER_DEV_SERVER_URL : null
    })
    if (!allowed) event.preventDefault()
  })

  // Closing the window stops every managed server (before-quit ->
  // stopAll). A non-technical user must not do that by accident:
  // confirm, naming what is running, before letting the close happen.
  let closeConfirmed = false
  mainWindow.on('close', async (event) => {
    if (closeConfirmed) return
    const running = processManager.listRunning()
    if (running.length === 0) return
    event.preventDefault()
    const names = running.map((r) => `• ${r.label}`).join('\n')
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['Cancelar', 'Fechar e parar tudo'],
      defaultId: 0,
      cancelId: 0,
      title: 'Fechar o Home Lab?',
      message: 'Estes servidores estão no ar e vão parar se você fechar:',
      detail: names
    })
    if (response === 1) {
      closeConfirmed = true
      mainWindow?.close()
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  if (isDev && RENDERER_DEV_SERVER_URL) {
    await mainWindow.loadURL(RENDERER_DEV_SERVER_URL)
  } else {
    await mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

/**
 * Broadcasts the resolved light/dark mode to all renderers whenever
 * Electron's nativeTheme changes (either because the OS theme changed,
 * or because we set themeSource ourselves).
 */
function wireNativeThemeBroadcast() {
  nativeTheme.on('updated', () => {
    const resolved = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('theme:changed', { resolved, mode: nativeTheme.themeSource })
    }
  })
}

/**
 * Minimize/maximize/close for the custom in-renderer title bar (the
 * window is `frame: false`, so there are no native OS buttons for
 * these). Registered as plain `ipcMain.on` rather than through the
 * `{ok,data}` registerHandlers envelope since these are fire-and-forget
 * commands with no meaningful return value — the renderer learns the
 * resulting maximized state from the `maximize`/`unmaximize` events
 * wired below, not from the call's return.
 */
function wireWindowControls() {
  ipcMain.on('window:minimize', () => mainWindow?.minimize())
  ipcMain.on('window:toggleMaximize', () => {
    if (!mainWindow) return
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
  ipcMain.on('window:close', () => mainWindow?.close())
  ipcMain.handle('window:isMaximized', () => mainWindow?.isMaximized() ?? false)
}

/** Broadcasts maximize/unmaximize so the custom title bar can swap its
 * restore/maximize icon to match actual window state (including when
 * the user double-clicks the title bar or uses an OS-level shortcut). */
function wireMaximizeBroadcast() {
  if (!mainWindow) return
  const send = () => mainWindow?.webContents.send('window:maximizedChanged', mainWindow.isMaximized())
  mainWindow.on('maximize', send)
  mainWindow.on('unmaximize', send)
}

/**
 * Forwards every process-manager event (status changes, output chunks,
 * exits) to all renderer windows on a single dedicated channel. The
 * renderer never talks to child_process directly — this is the only
 * path by which it learns about process state.
 */
function wireProcessEventsBroadcast() {
  processManager.onEvent((payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('processes:event', payload)
    }
  })
}

/**
 * Forwards every terminal PTY event (output data, exit) to all renderer
 * windows. The renderer never talks to node-pty directly — this is the
 * only path by which it learns about PTY output.
 */
function wireTerminalEventsBroadcast() {
  terminalManager.onEvent((payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      const channel = payload.type === 'data' ? 'terminal:data' : 'terminal:exit'
      win.webContents.send(channel, payload)
    }
  })
}

/**
 * Wires the logs appender to the process manager's output events so
 * every chunk a managed process produces is also durably written to
 * its per-command log file on disk (see modules/logs/appender.js).
 */
/**
 * Forwards each real system-metrics sample to all renderer windows. The
 * collector only polls while at least one `metrics:start` is active.
 */
function wireMetricsBroadcast() {
  metricsCollector.onEvent((sample) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('metrics:sample', sample)
    }
  })
}

/**
 * Forwards every action-runner event (status changes, output chunks,
 * exits) to all renderer windows on a single dedicated channel. Mirrors
 * wireProcessEventsBroadcast — the renderer never talks to
 * child_process directly for actions either.
 */
function wireActionsEventsBroadcast() {
  actionsRunner.onEvent((payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('actions:event', payload)
    }
  })
}

function wireLogsAppender() {
  logsAppender.wireToProcessManager(processManager, (commandId) => {
    try {
      return commandsService.getCommand(commandId).projectId
    } catch {
      return null
    }
  })
}

/**
 * Forwards every automation fire event (fired/skipped/error) to all
 * renderer windows on a dedicated `automations:event` channel, mirroring
 * wireProcessEventsBroadcast/wireActionsEventsBroadcast.
 */
function wireAutomationsEventsBroadcast() {
  automationsScheduler.onEvent((payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('automations:event', payload)
    }
  })
}

/**
 * Forwards every per-project resource sample to all renderer windows.
 * Mirrors wireMetricsBroadcast exactly, on a dedicated `projmon:sample`
 * channel.
 */
function wireProjmonSampleBroadcast() {
  projmonSampler.onEvent((payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('projmon:sample', payload)
    }
  })
}

/**
 * Forwards every governor decision ('action'/'request') to all
 * renderer windows on a dedicated `projmon:governor` channel.
 */
function wireProjmonGovernorBroadcast() {
  projmonGovernor.onEvent((payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('projmon:governor', payload)
    }
  })
}

async function bootstrap() {
  // No native application menu — the renderer draws its own title bar
  // and every action the old File/Edit/View/Window/Help menu exposed
  // (if any) lives in the app itself (command palette, Ajustes, etc).
  // Also removes the Alt-key reveal that `autoHideMenuBar` still allowed.
  Menu.setApplicationMenu(null)

  // Open + migrate the internal SQLite db before anything else touches
  // settings or projects.
  await initDb()

  // Restore the persisted theme preference before any window is created
  // so the very first paint already uses the right theme.
  const savedTheme = await getThemePreference()
  applyThemeToNativeTheme(savedTheme)

  registerHandlers(buildHandlers())
  registerHandlers(buildProjectsHandlers())
  registerHandlers(buildProcessesHandlers())
  registerHandlers(buildTerminalHandlers())
  registerHandlers(buildLogsHandlers())
  registerHandlers(buildSqliteHandlers())
  registerHandlers(buildJsonHandlers())
  registerHandlers(buildMetricsHandlers())
  registerHandlers(buildActionsHandlers())
  registerHandlers(buildAutomationsHandlers())
  registerHandlers(buildProjmonHandlers())
  registerHandlers(buildUrlMonitorHandlers())
  registerHandlers(buildDeployHandlers())
  registerHandlers(buildEditorsHandlers())
  registerHandlers(buildAgentHandlers())
  registerHandlers(buildFaceLockHandlers())
  registerHandlers(buildInternetHandlers())
  registerHandlers(buildWhatsappHandlers())
  // Câmera só pro bloqueio facial (cadastro e destrave): permissão
  // 'media', só da janela do app e só vídeo — nunca áudio, nunca
  // outra janela/conteúdo. Qualquer outra permissão continua negada.
  const isAppWindow = (webContents) => Boolean(mainWindow) && webContents === mainWindow.webContents
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(
      isMediaPermissionAllowed({
        permission,
        isAppWindow: isAppWindow(webContents),
        mediaTypes: details?.mediaTypes
      })
    )
  })
  session.defaultSession.setPermissionCheckHandler((webContents, permission, _requestingOrigin, details) =>
    isMediaPermissionAllowed({
      permission,
      isAppWindow: isAppWindow(webContents),
      mediaType: details?.mediaType
    })
  )
  restoreAutonomousWatchers()
  restoreWhatsapp()
  internetService.startInternetWatcher()
  internetService.onEvent((payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('internet:event', payload)
    }
  })
  startUrlMonitors()
  wireNativeThemeBroadcast()
  wireProcessEventsBroadcast()
  wireTerminalEventsBroadcast()
  wireMetricsBroadcast()
  wireActionsEventsBroadcast()
  wireAutomationsEventsBroadcast()
  wireProjmonSampleBroadcast()
  wireProjmonGovernorBroadcast()
  wireLogsAppender()
  wireWindowControls()

  await createMainWindow()
  wireMaximizeBroadcast()

  // Fire app-launch/boot automations and arm schedule timers only after
  // the window exists and every handler/broadcast is wired, so the
  // renderer can observe `automations:event` for anything that fires
  // immediately on startup.
  await automationsScheduler.init()

  // Start the per-project resource sampler unconditionally (it's cheap
  // when nothing is running — see sampler.js's lifecycle doc comment)
  // and the governor on top of it; the governor itself stays inert
  // unless governor.enabled is true in persisted settings.
  projmonSampler.start()
  const governorSettings = projmonSettings.getGovernorSettings()
  projmonGovernor.applySettings(governorSettings, projmonSampler.getLatestByProject)
  projmonGovernor.start(projmonSampler.getLatestByProject)
}

app.whenReady().then(bootstrap)

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createMainWindow()
  }
})

// Defensive cleanup in case any module registers listeners that should
// not linger across reloads in dev.
app.on('before-quit', (event) => {
  ipcMain.removeAllListeners()

  // Make sure no spawned process (or its child tree), and no PTY
  // session, survives the app quitting. stopAll() is async (SIGTERM,
  // then a grace period, then SIGKILL) so we delay the actual quit
  // until it settles; terminal sessions are killed synchronously right
  // alongside it.
  event.preventDefault()
  terminalManager.killAll()
  metricsCollector.stop()
  automationsScheduler.stopAll()
  projmonGovernor.stop()
  projmonSampler.stop()
  closeAllSqlite()
  Promise.all([
    processManager.stopAll().catch((err) => console.error('processes: stopAll on before-quit failed', err)),
    stopAllActions().catch((err) => console.error('actions: stopAll on before-quit failed', err)),
    internetService.stopAllInternet().catch((err) => console.error('internet: stopAll on before-quit failed', err)),
    stopWhatsapp().catch(() => {})
  ]).finally(() => app.exit(0))
})
