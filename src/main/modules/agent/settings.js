// Configuração do Boby (DeepSeek/OpenAI/Gemini). As chaves vivem SÓ
// no processo main: guardadas criptografadas com safeStorage
// (chaveiro do sistema) na tabela settings, uma por provedor, nunca
// devolvidas ao renderer, nunca em log.

import { safeStorage } from 'electron'
import { getDb } from '../../core/db.js'
import { PROVIDERS, normalizeModel, providerOrDefault, requireProvider } from './providers.js'

const PROVIDER_SETTING = 'agent.provider'

// DeepSeek mantém as chaves antigas pra não perder chave/modelo já
// salvos antes de existirem outros provedores.
const KEY_SETTINGS = {
  deepseek: 'agent.deepseekKeyEnc',
  openai: 'agent.openaiKeyEnc',
  gemini: 'agent.geminiKeyEnc'
}
const MODEL_SETTINGS = {
  deepseek: 'agent.model',
  openai: 'agent.openaiModel',
  gemini: 'agent.geminiModel'
}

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

export function getProviderId() {
  return providerOrDefault(getSetting(PROVIDER_SETTING)).id
}

export function getModel(providerId = getProviderId()) {
  const provider = requireProvider(providerId)
  return normalizeModel(provider.id, getSetting(MODEL_SETTINGS[provider.id]))
}

function publicProvider(provider) {
  return {
    id: provider.id,
    label: provider.label,
    hasApiKey: Boolean(getSetting(KEY_SETTINGS[provider.id])),
    model: getModel(provider.id),
    defaultModel: provider.defaultModel,
    models: provider.models,
    keyHint: provider.keyHint
  }
}

/** Só o que o renderer pode saber: provedor, tem chave ou não, modelo. */
export function getPublicSettings() {
  const providers = PROVIDERS.map(publicProvider)
  const active = providers.find((provider) => provider.id === getProviderId()) || providers[0]
  return {
    provider: active.id,
    providerLabel: active.label,
    hasApiKey: active.hasApiKey,
    model: active.model,
    providers,
    soundEnabled: getSetting('agent.soundEnabled') !== '0',
    encryptionAvailable: safeStorage.isEncryptionAvailable()
  }
}

export function setProvider(providerId) {
  const provider = requireProvider(providerId)
  setSetting(PROVIDER_SETTING, provider.id)
  return getPublicSettings()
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

export function setApiKey(providerId, apiKey) {
  const provider = requireProvider(providerId)
  const key = String(apiKey ?? '').trim()
  if (!key) {
    setSetting(KEY_SETTINGS[provider.id], null)
    return getPublicSettings()
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Criptografia do sistema indisponível neste computador — não vou guardar a chave sem proteção.')
  }
  const encrypted = safeStorage.encryptString(key).toString('base64')
  setSetting(KEY_SETTINGS[provider.id], encrypted)
  return getPublicSettings()
}

export function setModel(providerId, model) {
  const provider = requireProvider(providerId)
  const value = String(model ?? '').trim()
  if (!value) {
    // Vazio volta pro padrão daquele provedor.
    setSetting(MODEL_SETTINGS[provider.id], null)
    return getPublicSettings()
  }
  setSetting(MODEL_SETTINGS[provider.id], normalizeModel(provider.id, value))
  return getPublicSettings()
}

/** Uso interno do main. Nunca exponha o retorno via IPC. */
export function getApiKey(providerId = getProviderId()) {
  const provider = requireProvider(providerId)
  const encrypted = getSetting(KEY_SETTINGS[provider.id])
  if (!encrypted) return null
  try {
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
  } catch {
    return null
  }
}

/** Uso interno do main: provedor ativo + chave + modelo, num retrato só. */
export function getActiveConfig() {
  const provider = providerOrDefault(getProviderId())
  return {
    provider,
    apiKey: getApiKey(provider.id),
    model: getModel(provider.id)
  }
}
