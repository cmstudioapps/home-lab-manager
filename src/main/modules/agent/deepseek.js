// Cliente DeepSeek (API compatível com OpenAI), com streaming SSE.
// A chave entra aqui e não sai: erro nunca ecoa a chave.

const ENDPOINT = 'https://api.deepseek.com/chat/completions'

function friendlyError(status, bodyText) {
  if (status === 401) return 'Chave da DeepSeek recusada. Confere a chave em Ajustes.'
  if (status === 402) return 'Sem saldo na conta DeepSeek. Recarrega lá e tenta de novo.'
  if (status === 429) return 'DeepSeek limitou as chamadas agora. Espera um pouco e tenta de novo.'
  if (status >= 500) return 'A DeepSeek caiu do lado deles. Tenta de novo em instantes.'
  let detail = ''
  try {
    detail = JSON.parse(bodyText)?.error?.message || ''
  } catch { /* corpo não-JSON */ }
  return `DeepSeek respondeu erro ${status}${detail ? `: ${detail}` : ''}.`
}

/**
 * @param {{ apiKey: string, model: string, messages: Array<object>,
 *           onDelta?: (text: string) => void, signal?: AbortSignal }} options
 * @returns {Promise<string>} texto completo da resposta
 */
export async function chatDeepSeek({ apiKey, model, messages, onDelta = () => {}, signal }) {
  let response
  try {
    response = await fetch(ENDPOINT, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({ model, messages, stream: true, temperature: 0.3 })
    })
  } catch (err) {
    if (err?.name === 'AbortError') throw err
    throw new Error('Sem conexão com a DeepSeek. Confere a internet e tenta de novo.')
  }

  if (!response.ok) {
    throw new Error(friendlyError(response.status, await response.text().catch(() => '')))
  }
  if (!response.body) throw new Error('DeepSeek respondeu sem conteúdo.')

  const decoder = new TextDecoder()
  let buffer = ''
  let full = ''
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('data:')) continue
      const data = trimmed.slice(5).trim()
      if (data === '[DONE]') continue
      try {
        const delta = JSON.parse(data)?.choices?.[0]?.delta?.content
        if (typeof delta === 'string' && delta) {
          full += delta
          onDelta(delta)
        }
      } catch { /* linha parcial/keepalive */ }
    }
  }
  return full
}
