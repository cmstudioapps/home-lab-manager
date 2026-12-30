// Harness do agente: loop modelo -> ferramentas -> modelo, usando a
// lib tools-llm (marcadores [[!ferramenta:{json}]] no texto).
// Puro/injetável de propósito: `chat` e `tools` vêm de fora, então dá
// pra testar com mock sem chave real nem Electron.

import { executeMutedTools } from 'tools-llm'

const MARKER_HINT = /\[\[!?[a-zA-Z_][\w-]*(?::[^\]]*)?\]\]?/

export function stripMarkers(text) {
  return String(text ?? '')
    .replace(/\[\[!?[a-zA-Z_][\w-]*(?::[^\]]*)?\]\]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * @param {{
 *   chat: (messages: Array<{role:string,content:string}>, onDelta?: (t:string)=>void) => Promise<string>,
 *   tools: Record<string, (...args:any[]) => Promise<any>|any>,
 *   messages: Array<{role:string,content:string}>,
 *   maxRounds?: number,
 *   onEvent?: (event: object) => void
 * }} options
 * @returns {Promise<{ text: string, rounds: number, toolCalls: Array<{tool:string,args:any[]}> }>}
 */
export async function runAgentLoop({ chat, tools, messages, maxRounds = 8, onEvent = () => {} }) {
  const conversation = [...messages]
  const toolCalls = []

  for (let round = 1; round <= maxRounds; round++) {
    onEvent({ type: 'status', state: 'thinking', round })
    const raw = await chat(conversation, (delta) => onEvent({ type: 'delta', text: delta, round }))
    const text = String(raw ?? '')

    if (!MARKER_HINT.test(text)) {
      return { text: text.trim(), rounds: round, toolCalls }
    }

    onEvent({ type: 'status', state: 'tools', round })
    const { results, errors, history } = await executeMutedTools(text, tools)
    toolCalls.push(...history)
    for (const call of history) onEvent({ type: 'tool', tool: call.tool, round })

    if (results.length === 0 && errors.length === 0) {
      // Marcador que não era ferramenta de verdade: entrega o texto limpo.
      return { text: stripMarkers(text), rounds: round, toolCalls }
    }

    const feedback = [
      ...results.map((r) => `[resultado de ${r.tool}]\n${typeof r.result === 'string' ? r.result : JSON.stringify(r.result)}`),
      ...errors.map((e) => `[erro em ${e.tool}] ${e.error}`)
    ].join('\n\n')

    conversation.push({ role: 'assistant', content: text })
    conversation.push({
      role: 'user',
      content:
        `Resultados das ferramentas:\n\n${feedback}\n\n` +
        'Continue: use outra ferramenta se precisar, ou responda ao usuário em português, direto, sem marcadores.'
    })
    onEvent({ type: 'status', state: 'thinking', round: round + 1 })
  }

  return {
    text: 'Parei depois de várias ferramentas seguidas sem chegar numa resposta. Tenta perguntar de outro jeito, mais direto.',
    rounds: maxRounds,
    toolCalls
  }
}
