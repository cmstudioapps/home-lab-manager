// Cliente único do Boby: DeepSeek, OpenAI e Gemini no formato Chat
// Completions compatível com OpenAI, com streaming SSE. Só muda o
// endpoint (providers.js). A chave entra aqui e não sai: erro nunca
// ecoa a chave.

import { requireProvider } from './providers.js'

function sanitizeDetail(detail, apiKey) {
  let clean = String(detail ?? '')
  if (apiKey) clean = clean.split(apiKey).join('[chave oculta]')
  return clean
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [chave oculta]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[chave oculta]')
    .replace(/\bAIza[A-Za-z0-9_-]{8,}\b/g, '[chave oculta]')
    .trim()
    .slice(0, 300)
}

function parseProviderError(bodyText, apiKey) {
  try {
    const parsed = JSON.parse(bodyText)
    // OpenAI/DeepSeek: { error: { message, code, type } }
    // Gemini (compatível): às vezes [{ error: { message, status } }]
    const error = Array.isArray(parsed) ? parsed[0]?.error : parsed?.error
    return {
      message: sanitizeDetail(error?.message || parsed?.message || '', apiKey),
      code: String(error?.code || error?.status || error?.type || '')
    }
  } catch {
    return { message: sanitizeDetail(bodyText, apiKey), code: '' }
  }
}

function friendlyError(provider, status, bodyText, model, apiKey) {
  const { message: detail, code } = parseProviderError(bodyText, apiKey)
  const label = provider.label
  if (status === 401 || status === 403) {
    return `Chave da ${label} recusada ou sem permissão. Confere a chave em Ajustes > Boby.`
  }
  if (status === 402) return `Sem saldo na conta ${label}. Recarrega lá e tenta de novo.`
  if (status === 404) {
    return `Modelo "${model}" não encontrado ou sem acesso na ${label}. Confere o modelo em Ajustes > Boby.`
  }
  if (status === 429) {
    if (/insufficient_quota|quota|billing|balance|credit|saldo/i.test(`${code} ${detail}`)) {
      return `Sem saldo ou cota na conta ${label}. Confere o faturamento lá e tenta de novo.`
    }
    return `${label} limitou as chamadas agora. Espera um pouco e tenta de novo.`
  }
  if (status >= 500) return `A ${label} caiu do lado deles. Tenta de novo em instantes.`
  if (status === 400 && /model/i.test(detail)) {
    return `A ${label} recusou o modelo "${model}". Confere o modelo em Ajustes > Boby${detail ? `: ${detail}` : ''}.`
  }
  return `${label} respondeu erro ${status}${detail ? `: ${detail}` : ''}.`
}

function deltaText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => (typeof part === 'string' ? part : part?.text || ''))
    .join('')
}

/**
 * @param {{ provider: string|object, apiKey: string, model: string,
 *           messages: Array<object>, onDelta?: (text: string) => void,
 *           signal?: AbortSignal }} options
 * @returns {Promise<string>} texto completo da resposta
 */
export async function chatCompletion({ provider, apiKey, model, messages, onDelta = () => {}, signal }) {
  const meta = requireProvider(provider?.id ?? provider)
  let response
  try {
    response = await fetch(meta.endpoint, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      // Sem temperature: o suporte varia por modelo/provedor e um
      // parâmetro recusado derrubaria a chamada inteira.
      body: JSON.stringify({ model, messages, stream: true })
    })
  } catch (err) {
    if (err?.name === 'AbortError') throw err
    throw new Error(`Sem conexão com a ${meta.label}. Confere a internet e tenta de novo.`)
  }

  if (!response.ok) {
    throw new Error(friendlyError(meta, response.status, await response.text().catch(() => ''), model, apiKey))
  }
  if (!response.body) throw new Error(`${meta.label} respondeu sem conteúdo.`)

  const decoder = new TextDecoder()
  let buffer = ''
  let full = ''

  function consumeLine(line) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('data:')) return
    const data = trimmed.slice(5).trim()
    if (!data || data === '[DONE]') return
    try {
      const delta = deltaText(JSON.parse(data)?.choices?.[0]?.delta?.content)
      if (delta) {
        full += delta
        onDelta(delta)
      }
    } catch { /* linha parcial/keepalive */ }
  }

  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) consumeLine(line)
  }
  buffer += decoder.decode()
  if (buffer.trim()) consumeLine(buffer)
  return full
}
