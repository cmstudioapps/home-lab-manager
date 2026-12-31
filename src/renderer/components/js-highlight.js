// Syntax highlight JS seguro: tokeniza e monta spans com
// textContent — código nunca vira innerHTML.
const KEYWORDS = new Set('const let var function return if else for while do switch case break continue new class extends import from export default async await try catch finally throw typeof instanceof in of null undefined true false this'.split(' '))
const RE = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*")|\b(\d+(?:\.\d+)?)\b|([A-Za-z_$][\w$]*)|(\s+)|(.)/g
export function tokenizeJs(code) {
  const tokens = []
  for (const m of String(code ?? '').matchAll(RE)) {
    const [text, comment, string, number, word] = m
    const type = comment ? 'comment' : string ? 'string' : number ? 'number'
      : word ? (KEYWORDS.has(word) ? 'keyword' : 'name') : 'plain'
    tokens.push({ text, type })
  }
  return tokens
}
export function renderHighlightedCode(code) {
  const pre = document.createElement('pre')
  pre.className = 'boby-code'
  String(code ?? '').split('\n').forEach((line, i) => {
    const row = document.createElement('div')
    row.className = 'boby-code__line'
    const num = document.createElement('span')
    num.className = 'boby-code__num'
    num.textContent = String(i + 1)
    const body = document.createElement('code')
    for (const t of tokenizeJs(line)) {
      const span = document.createElement('span')
      span.className = `boby-code__tok--${t.type}`
      span.textContent = t.text
      body.appendChild(span)
    }
    if (!line) body.textContent = ' '
    row.append(num, body)
    pre.appendChild(row)
  })
  return pre
}
