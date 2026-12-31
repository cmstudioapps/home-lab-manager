// Harness do agente: loop modelo -> ferramentas -> modelo, usando a
// lib tools-llm (marcadores [[!ferramenta:{json}]] no texto).
// Puro/injetável de propósito: `chat` e `tools` vêm de fora, então dá
// pra testar com mock sem chave real nem Electron.

// Preguiçoso: tools-llm só entra quando a Boby conversa de verdade.
let executeMutedToolsPromise = null
function loadExecuteMutedTools() {
  if (!executeMutedToolsPromise) {
    executeMutedToolsPromise = import('tools-llm').then((m) => m.executeMutedTools)
  }
  return executeMutedToolsPromise
}

const MARKER_HINT = /\[\[!?[a-zA-Z_][\w-]*(?::[^\]]*)?\]\]?/

export function stripMarkers(text) {
  return String(text ?? '')
    .replace(/\[\[!?[a-zA-Z_][\w-]*(?::[^\]]*)?\]\]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function signature(tool, args) {
  try {
    return `${tool}:${JSON.stringify(args)}`
  } catch {
    return `${tool}:${String(args)}`
  }
}

function truncate(text, max = 2000) {
  const value = typeof text === 'string' ? text : JSON.stringify(text)
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/**
 * Embrulha as ferramentas detectando repetição: mesma ferramenta com
 * os mesmos argumentos em seguida (ou 3+ vezes no total) não executa
 * de novo — devolve o resultado anterior com aviso. Isso evita loop
 * do modelo e, principalmente, pedir a mesma confirmação de comando
 * duas vezes pro usuário.
 */
function wrapTools(tools, state) {
  const seen = new Map() // assinatura -> { count, result, error }
  let lastSignature = null
  const wrapped = {}
  for (const [name, fn] of Object.entries(tools)) {
    if (typeof fn !== 'function') continue
    wrapped[name] = async (...args) => {
      const sig = signature(name, args)
      const entry = seen.get(sig)
      if (entry && (sig === lastSignature || entry.count >= 3)) {
        state.repeatsThisRound += 1
        const previous = entry.error ? `erro: ${entry.error}` : truncate(entry.result)
        return (
          `[repetição detectada] Você já chamou ${name} com os mesmos argumentos ` +
          `e o resultado foi: ${previous}\n` +
          'Não repita essa chamada. Use outra ferramenta ou responda com o que já sabe.'
        )
      }
      lastSignature = sig
      try {
        const result = await fn(...args)
        seen.set(sig, { count: (entry?.count ?? 0) + 1, result, error: null })
        return result
      } catch (err) {
        seen.set(sig, { count: (entry?.count ?? 0) + 1, result: null, error: err?.message || String(err) })
        throw err
      }
    }
  }
  return wrapped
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
export async function runAgentLoop({ chat, tools, messages, maxRounds = 20, onEvent = () => {} }) {
  const conversation = [...messages]
  const toolCalls = []
  const state = { repeatsThisRound: 0 }
  const wrappedTools = wrapTools(tools, state)
  let lastFeedback = ''
  let repeatOnlyRounds = 0
  let feedbackInConversation = false
  let round = 0

  for (round = 1; round <= maxRounds; round++) {
    onEvent({ type: 'status', state: 'thinking', round })
    const raw = await chat(conversation, (delta) => onEvent({ type: 'delta', text: delta, round }))
    const text = String(raw ?? '')

    if (!MARKER_HINT.test(text)) {
      return { text: text.trim(), rounds: round, toolCalls }
    }

    onEvent({ type: 'status', state: 'tools', round })
    state.repeatsThisRound = 0
    const executeMutedTools = await loadExecuteMutedTools()
    const { results, errors, history } = await executeMutedTools(text, wrappedTools)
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
    lastFeedback = feedback
    feedbackInConversation = false

    conversation.push({ role: 'assistant', content: text })

    // Rodada só de repetições = modelo girando em círculo. Duas
    // seguidas e a gente encerra resumindo, em vez de queimar rodadas.
    const onlyRepeats = history.length > 0 && state.repeatsThisRound >= history.length
    repeatOnlyRounds = onlyRepeats ? repeatOnlyRounds + 1 : 0
    if (repeatOnlyRounds >= 2) break
    feedbackInConversation = true

    const remaining = maxRounds - round
    conversation.push({
      role: 'user',
      content:
        `Resultados das ferramentas:\n\n${feedback}\n\n` +
        'Continue: use outra ferramenta se precisar, ou responda ao usuário em português, direto, sem marcadores.' +
        (remaining <= 3
          ? `\n\nAtenção: restam só ${remaining} rodada(s) de ferramentas. Priorize concluir e responder com o que já descobriu.`
          : '')
    })
    onEvent({ type: 'status', state: 'thinking', round: round + 1 })
  }

  // Estourou o limite (ou entrou em repetição): em vez de desistir,
  // uma última chamada SEM ferramentas pra resumir o que descobriu.
  const summaryRound = Math.min(round, maxRounds) + 1
  try {
    onEvent({ type: 'status', state: 'thinking', round: summaryRound })
    const raw = await chat(
      [
        ...conversation,
        {
          role: 'user',
          content:
            (feedbackInConversation ? '' : `Resultados das ferramentas:\n\n${lastFeedback}\n\n`) +
            'Acabaram as rodadas de ferramentas. NÃO use marcadores nem peça outra ferramenta. ' +
            'Responda agora ao usuário em português, direto: o que você descobriu, o que já fez ' +
            'e o que ainda ficou faltando ou incerto. Não invente nada além dos resultados acima.'
        }
      ],
      (delta) => onEvent({ type: 'delta', text: delta, round: summaryRound })
    )
    const text = stripMarkers(raw)
    if (text) return { text, rounds: summaryRound, toolCalls }
  } catch {
    // Cai pro resumo montado aqui embaixo.
  }

  const usedTools = [...new Set(toolCalls.map((c) => c.tool))].join(', ')
  return {
    text:
      `Investiguei com ${toolCalls.length} chamada(s) de ferramenta (${usedTools || 'nenhuma'}), ` +
      `mas não consegui fechar uma resposta completa.` +
      (lastFeedback ? `\n\nÚltimo resultado que obtive:\n${truncate(lastFeedback, 1500)}` : ''),
    rounds: summaryRound,
    toolCalls
  }
}
