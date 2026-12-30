// Configuração do agente DeepSeek. A chave vive SÓ no processo main:
// guardada criptografada com safeStorage (chaveiro do sistema) na
// tabela settings, nunca devolvida ao renderer, nunca em log.

import { safeStorage } from 'electron'
import { getDb } from '../../core/db.js'

const KEY_SETTING = 'agent.deepseekKeyEnc'
const MODEL_SETTING = 'agent.model'
export const DEFAULT_MODEL = 'deepseek-chat'

function getSetting(key) {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key)
  return row ? row.value : null
}

function setSetting(key, value) {
  if (value === null) {
    getDb().prepare('DELETE FROM settings WHERE key = ?').run(key)
    return
  }
  getDb()
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value)
}

/** Só o que o renderer pode saber: tem chave ou não, e o modelo. */
export function getPublicSettings() {
  return {
    hasApiKey: Boolean(getSetting(KEY_SETTING)),
    model: getSetting(MODEL_SETTING) || DEFAULT_MODEL,
    soundEnabled: getSetting('agent.soundEnabled') !== '0',
    encryptionAvailable: safeStorage.isEncryptionAvailable()
  }
}

export function setSoundEnabled(enabled) {
  setSetting('agent.soundEnabled', enabled ? '1' : '0')
  return getPublicSettings()
}

export function isAutonomous(projectId) {
  return getSetting(`agent.autonomous.${projectId}`) === '1'
}

export function setAutonomousSetting(projectId, enabled) {
  setSetting(`agent.autonomous.${projectId}`, enabled ? '1' : '0')
}

export function setApiKey(apiKey) {
  const key = String(apiKey ?? '').trim()
  if (!key) {
    setSetting(KEY_SETTING, null)
    return getPublicSettings()
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Criptografia do sistema indisponível neste computador — não vou guardar a chave sem proteção.')
  }
  const encrypted = safeStorage.encryptString(key).toString('base64')
  setSetting(KEY_SETTING, encrypted)
  return getPublicSettings()
}

export function setModel(model) {
  const value = String(model ?? '').trim()
  if (!/^[a-zA-Z0-9._-]{1,80}$/.test(value)) throw new Error('Nome de modelo inválido.')
  setSetting(MODEL_SETTING, value)
  return getPublicSettings()
}

/** Uso interno do main. Nunca exponha o retorno via IPC. */
export function getApiKey() {
  const encrypted = getSetting(KEY_SETTING)
  if (!encrypted) return null
  try {
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
  } catch {
    return null
  }
}

export function getModel() {
  return getSetting(MODEL_SETTING) || DEFAULT_MODEL
}
