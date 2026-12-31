// Configuração do Boby (DeepSeek/OpenAI/Gemini). As chaves vivem SÓ
// no processo main: guardadas criptografadas na tabela settings,
// uma por provedor — no chaveiro do sistema quando ele existe de
// verdade, senão com criptografia local (ver key-storage.js).
// Nunca devolvidas ao renderer, nunca em log, nunca texto puro.

import { app, safeStorage } from 'electron'
import { getDb } from '../../core/db.js'
import { decryptApiKey, encryptApiKey, storedKeyStorage, systemEncryptionAvailable } from './key-storage.js'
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

function keyStorageOptions() {
  return { safeStorage, userDataDir: app.getPath('userData') }
}

function readStoredKey(providerId) {
  const stored = getSetting(KEY_SETTINGS[providerId])
  if (!stored) return { stored: null, decrypted: null }
  const decrypted = decryptApiKey(stored, keyStorageOptions())
  if (decrypted?.needsMigration) {
    // Valor antigo protegido só pelo basic_text: regrava já com a
    // proteção atual (chaveiro de verdade ou fallback local).
    try {
      setSetting(KEY_SETTINGS[providerId], encryptApiKey(decrypted.apiKey, keyStorageOptions()).value)
    } catch { /* migração é melhoria; a chave lida continua valendo */ }
  }
  return { stored, decrypted }
}

function publicProvider(provider) {
  const { stored, decrypted } = readStoredKey(provider.id)
  return {
    id: provider.id,
    label: provider.label,
    // hasApiKey = chave utilizável agora. Chave gravada mas ilegível
    // (ex.: chaveiro sumiu) aparece separada pra UI pedir salvar de novo.
    hasApiKey: Boolean(decrypted?.apiKey),
    hasStoredApiKey: Boolean(stored),
    keyStorage: storedKeyStorage(stored),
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
    // Arquivos da Boby: temporários (apaga após rodar) ou mantidos
    // na pasta dela fora do projeto. Padrão: manter.
    scriptsTemporary: getSetting('agent.scriptsTemporary') === '1',
    // Onde uma chave salva agora vai ficar: chaveiro do sistema ou
    // criptografia local. Salvar nunca é recusado por falta de chaveiro.
    preferredKeyStorage: systemEncryptionAvailable(safeStorage) ? 'system' : 'local',
    systemEncryptionAvailable: systemEncryptionAvailable(safeStorage),
    encryptionAvailable: true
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

export function setScriptsTemporary(enabled) {
  setSetting('agent.scriptsTemporary', enabled ? '1' : '0')
  return getPublicSettings()
}

export function isScriptsTemporary() {
  return getSetting('agent.scriptsTemporary') === '1'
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
  const { value } = encryptApiKey(key, keyStorageOptions())
  setSetting(KEY_SETTINGS[provider.id], value)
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
  return readStoredKey(provider.id).decrypted?.apiKey ?? null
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
