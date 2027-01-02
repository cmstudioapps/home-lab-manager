// Cross-platform "open at login" support.
//
// Electron's app.setLoginItemSettings() only works on macOS and Windows —
// on Linux it is a silent no-op (openAtLogin always reads back false and
// nothing is written). Since this app targets Debian/Linux first, we
// implement the Linux case ourselves with a standard XDG autostart
// `.desktop` file under ~/.config/autostart, and fall back to Electron's
// native API on macOS/Windows.

import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

const DESKTOP_FILE_NAME = 'home-lab-manager.desktop'

function autostartDir() {
  // XDG: $XDG_CONFIG_HOME/autostart, defaulting to ~/.config/autostart.
  const configHome = process.env.XDG_CONFIG_HOME || path.join(app.getPath('home'), '.config')
  return path.join(configHome, 'autostart')
}

function desktopFilePath() {
  return path.join(autostartDir(), DESKTOP_FILE_NAME)
}

/**
 * The command that launches this app. When packaged, that's the executable
 * itself; in development (running through the electron binary on an
 * unpackaged app) we also pass the app directory so it actually opens this
 * project rather than a bare Electron shell.
 */
function launchExec() {
  if (app.isPackaged) return quoteExecArg(process.execPath)
  return `${quoteExecArg(process.execPath)} ${quoteExecArg(app.getAppPath())}`
}

/**
 * Aplica aspas e escapes do campo Exec (Desktop Entry Specification).
 * Necessário porque o .deb instala em "/opt/Home Lab Manager/".
 */
function quoteExecArg(arg) {
  const quoted = `"${arg.replace(/["`$\\]/g, '\\$&')}"`
  return quoted.replace(/\\/g, '\\\\').replace(/%/g, '%%')
}

function desktopFileContents() {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Home Lab Manager',
    `Exec=${launchExec()}`,
    'X-GNOME-Autostart-enabled=true',
    'Terminal=false',
    ''
  ].join('\n')
}

/** @returns {boolean} whether open-at-login is currently enabled. */
export function getOpenAtLogin() {
  if (process.platform === 'linux') {
    try {
      const contents = fs.readFileSync(desktopFilePath(), 'utf-8')
      // Exec diferente do atual (ex.: formato antigo, sem aspas) conta como desativado.
      if (!contents.split('\n').includes(`Exec=${launchExec()}`)) return false
      // Treat an explicit `X-GNOME-Autostart-enabled=false` as disabled.
      return !/X-GNOME-Autostart-enabled\s*=\s*false/i.test(contents)
    } catch {
      return false
    }
  }
  return app.getLoginItemSettings().openAtLogin
}

/**
 * Enables or disables open-at-login, returning the resulting state.
 * @param {boolean} enabled
 * @returns {boolean}
 */
export function setOpenAtLogin(enabled) {
  if (process.platform === 'linux') {
    const filePath = desktopFilePath()
    if (enabled) {
      fs.mkdirSync(autostartDir(), { recursive: true })
      fs.writeFileSync(filePath, desktopFileContents(), 'utf-8')
    } else {
      try {
        fs.unlinkSync(filePath)
      } catch (err) {
        if (err.code !== 'ENOENT') throw err
      }
    }
    return getOpenAtLogin()
  }

  app.setLoginItemSettings({ openAtLogin: enabled })
  return app.getLoginItemSettings().openAtLogin
}
