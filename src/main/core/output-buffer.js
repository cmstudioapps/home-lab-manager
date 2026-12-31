// Buffer de saída com teto de verdade (RAM é prioridade: o Home Lab
// é o ambiente limpo onde os servidores moram, não pode segurar
// memória à toa). Além do teto de linhas, cada linha tem teto de
// tamanho: servidor cuspindo uma linha de 50MB não guarda 50MB.

export const OUTPUT_LINE_CAP = 8192
export const OUTPUT_BUFFER_CAP = 500
// Depois que o processo morre, a saída recente ainda serve pra
// diagnosticar; passado esse tempo, o buffer é devolvido.
export const OUTPUT_RETENTION_MS = 10 * 60_000

export function capOutputLine(line, cap = OUTPUT_LINE_CAP) {
  const text = String(line ?? '')
  if (text.length <= cap) return text
  return `${text.slice(0, cap)}… [linha cortada: ${text.length} caracteres]`
}

export function pushOutputLines(buffer, stream, text, cap = OUTPUT_BUFFER_CAP) {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .filter((l, i, arr) => !(i === arr.length - 1 && l === ''))
  for (const line of lines) {
    buffer.push({ stream, line: capOutputLine(line), at: Date.now() })
    if (buffer.length > cap) buffer.shift()
  }
  return buffer
}

/**
 * Agenda a limpeza do buffer de uma entry morta. Só limpa se a entry
 * continuar sendo a atual e fora de execução — restart dentro da
 * janela mantém a saída (é o comportamento de hoje).
 */
export function scheduleOutputCleanup(entry, isStillCurrent, delayMs = OUTPUT_RETENTION_MS) {
  const timer = setTimeout(() => {
    if (!isStillCurrent()) return
    if (entry.status === 'running' || entry.status === 'starting') return
    entry.outputBuffer.length = 0
  }, delayMs)
  timer.unref?.()
  return timer
}
