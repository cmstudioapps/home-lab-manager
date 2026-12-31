// Stage 1 demo handlers: prove the IPC pipe end-to-end and expose the
// theme preference pipeline (persisted via core/config.js, applied via
// Electron's nativeTheme).

import { app, nativeTheme } from 'electron'
import { assertBoolean, assertOneOf } from '../core/validate.js'
import { getThemePreference, setThemePreference, getUxSettings, setUxSettings } from '../core/config.js'
import { getOpenAtLogin, setOpenAtLogin } from '../core/autostart.js'

const THEME_MODES = ['light', 'dark', 'system']

/**
 * Applies a theme preference to Electron's nativeTheme, which in turn
 * drives `prefers-color-scheme` in all renderers and native chrome.
 * @param {'light'|'dark'|'system'} mode
 */
export function applyThemeToNativeTheme(mode) {
  nativeTheme.themeSource = mode
}

/**
 * Builds the handler map consumed by ipc/router.js#registerHandlers.
 */
export function buildHandlers() {
  return {
    // Versão real do app (package.json empacotado): a sidebar mostra
    // esta, nunca um número fixo no renderer.
    'app:ping': () => ({ pong: true, time: Date.now(), version: app.getVersion() }),

    'theme:get': async () => {
      const mode = await getThemePreference()
      return { mode, resolved: nativeTheme.shouldUseDarkColors ? 'dark' : 'light' }
    },

    'theme:set': async (_event, mode) => {
      assertOneOf(mode, THEME_MODES, 'mode')
      const saved = await setThemePreference(mode)
      applyThemeToNativeTheme(saved)
      return { mode: saved, resolved: nativeTheme.shouldUseDarkColors ? 'dark' : 'light' }
    },

    // "Abrir ao iniciar o sistema" toggle in Ajustes. On Linux this writes
    // an XDG autostart .desktop file (Electron's native API is a no-op
    // there); on macOS/Windows it uses the native login-item settings.
    'app:getLoginItem': async () => {
      return { openAtLogin: getOpenAtLogin() }
    },

    'ux:get': async () => getUxSettings(),

    'ux:set': async (_event, patch) => {
      if (patch?.watchdogEnabled !== undefined) assertBoolean(patch.watchdogEnabled, 'watchdogEnabled')
      return setUxSettings(patch ?? {})
    },

    'app:setLoginItem': async (_event, enabled) => {
      assertBoolean(enabled, 'enabled')
      return { openAtLogin: setOpenAtLogin(enabled) }
    }
  }
}
