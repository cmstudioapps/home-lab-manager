// App-level settings, now backed by the `settings` key/value table in
// SQLite (see core/db.js) instead of a hand-rolled preferences.json.
// Stage 1 used a JSON file; Stage 2 migrates it into the db (see
// core/db.js#migrateLegacyPreferences) while keeping this exact same
// public API so nothing else in the app needs to change.

import { getDb } from './db.js'

const DEFAULT_THEME = 'system' // 'light' | 'dark' | 'system'

/**
 * Reads a single setting value by key, or `fallback` if unset.
 * @param {string} key
 * @param {string} [fallback]
 */
function getSetting(key, fallback) {
  const db = getDb()
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
  return row ? row.value : fallback
}

/**
 * Upserts a single setting value.
 * @param {string} key
 * @param {string} value
 */
function setSetting(key, value) {
  const db = getDb()
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value)
  return value
}

/**
 * Convenience getter for just the theme preference.
 * @returns {Promise<'light'|'dark'|'system'>}
 */
export async function getThemePreference() {
  return getSetting('theme', DEFAULT_THEME)
}

/**
 * Convenience setter for just the theme preference.
 * @param {'light'|'dark'|'system'} theme
 */
export async function setThemePreference(theme) {
  return setSetting('theme', theme)
}

// UX preferences (2026-12-29): watchdogEnabled controls auto-restart
// of commands that exit unexpectedly. Terminal/JSON/SQLite are always
// visible — Caio explicitly wants them shown, no advanced-mode hiding.
export function getUxSettings() {
  return {
    watchdogEnabled: getSetting('ux.watchdogEnabled', '1') === '1'
  }
}

export function setUxSettings(patch) {
  if (typeof patch?.watchdogEnabled === 'boolean') setSetting('ux.watchdogEnabled', patch.watchdogEnabled ? '1' : '0')
  return getUxSettings()
}
