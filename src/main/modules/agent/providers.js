// Provedores do Boby. Os três falam o formato Chat Completions
// compatível com OpenAI (messages + stream SSE), então o harness é o
// mesmo: só mudam endpoint, chave, modelo e texto de erro.

export const PROVIDERS = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    endpoint: 'https://api.deepseek.com/chat/completions',
    defaultModel: 'deepseek-flash',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    keyHint: 'Pega em platform.deepseek.com.'
  },
  {
    id: 'openai',
    label: 'OpenAI',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    defaultModel: 'gpt-6-luna',
    models: ['gpt-6-luna', 'gpt-6.2-sol'],
    keyHint: 'Pega em platform.openai.com/api-keys.'
  },
  {
    id: 'gemini',
    label: 'Gemini',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    defaultModel: 'gemini-3.8-flash',
    models: ['gemini-3.8-flash', 'gemini-3.5-flash-lite'],
    keyHint: 'Pega em aistudio.google.com/apikey.'
  }
]

export const DEFAULT_PROVIDER_ID = 'deepseek'

const LEGACY_MODELS = {
  deepseek: {
    // Nomes antigos da DeepSeek, aposentados: caem no modelo atual.
    'deepseek-chat': 'deepseek-flash',
    'deepseek-reasoner': 'deepseek-flash'
  }
}

export function isProviderId(value) {
  return PROVIDERS.some((provider) => provider.id === value)
}

export function requireProvider(value) {
  const provider = PROVIDERS.find((item) => item.id === value)
  if (!provider) throw new Error('Provedor inválido. Escolhe DeepSeek, OpenAI ou Gemini.')
  return provider
}

export function providerOrDefault(value) {
  return PROVIDERS.find((item) => item.id === value) || PROVIDERS[0]
}

export function normalizeModel(providerId, model) {
  const provider = requireProvider(providerId)
  const value = String(model ?? '').trim()
  if (!value) return provider.defaultModel
  const normalized = LEGACY_MODELS[provider.id]?.[value] || value
  if (!/^[a-zA-Z0-9._:/-]{1,120}$/.test(normalized)) {
    throw new Error('Nome de modelo inválido.')
  }
  return normalized
}
