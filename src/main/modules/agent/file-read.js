// Leitura paginada pra Boby explorar arquivo aos poucos (ordem do
// Caio): código grande lido inteiro consome token à toa. Como nas
// IDEs de IA: primeiro resumo/outline e busca com contexto curto,
// depois só a faixa de linhas que interessa. Módulo puro, testável.

export const LINHAS_PADRAO = 200
export const LINHAS_MAX = 400
export const CHARS_MAX_PAGINA = 12000
export const OUTLINE_MAX = 80
export const BUSCA_LIMITE_PADRAO = 20
export const BUSCA_LIMITE_MAX = 40
export const BUSCA_CONTEXTO_MAX = 3

function inteiro(valor, padrao, min, max) {
  const n = Math.floor(Number(valor))
  if (!Number.isFinite(n)) return padrao
  return Math.min(max, Math.max(min, n))
}

export function dividirLinhas(content) {
  const linhas = String(content ?? '').split('\n')
  // Arquivo terminando em \n não ganha linha fantasma no fim.
  if (linhas.length > 1 && linhas[linhas.length - 1] === '') linhas.pop()
  return linhas
}

/**
 * Uma página do arquivo: faixa de linhas numeradas, com teto de
 * linhas E de caracteres. Sempre diz o total e como continuar.
 */
export function paginarLinhas(content, { caminho = 'arquivo', inicio, limite } = {}) {
  const linhas = dividirLinhas(content)
  const total = linhas.length
  const de = inteiro(inicio, 1, 1, Math.max(1, total))
  const quantas = inteiro(limite, LINHAS_PADRAO, 1, LINHAS_MAX)
  if (Number(inicio) > total) {
    return `${caminho}: ${total} linha(s) no total — a linha ${inicio} não existe. Pede inicio entre 1 e ${total}.`
  }
  const partes = []
  let chars = 0
  let ate = de - 1
  for (let i = de - 1; i < Math.min(total, de - 1 + quantas); i++) {
    const linha = `${i + 1}: ${linhas[i]}`
    if (partes.length && chars + linha.length > CHARS_MAX_PAGINA) break
    // Linha única gigante é cortada, nunca estoura o orçamento.
    partes.push(linha.length > CHARS_MAX_PAGINA ? `${linha.slice(0, CHARS_MAX_PAGINA)}… [linha cortada]` : linha)
    chars += linha.length + 1
    ate = i + 1
  }
  const cabeca = `${caminho} — linhas ${de}–${ate} de ${total} no total.`
  const rodape = ate < total
    ? `\n… continua: pede {"inicio":${ate + 1}} pra próxima página (limite até ${LINHAS_MAX} linhas por vez). Não leia o arquivo inteiro sem precisar — usa resumo_arquivo/buscar_texto pra ir direto ao trecho.`
    : '\n[fim do arquivo]'
  return `${cabeca}\n${partes.join('\n')}${rodape}`
}

const OUTLINE_REGRAS = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+[\w$]+/,
  /^\s*(?:export\s+)?(?:default\s+)?class\s+[\w$]+/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>/,
  /^\s*export\s+(?:const|let|var|function|class|default|\{)/,
  /^\s*(?:app|router|server)\.(?:get|post|put|patch|delete|use|all)\s*\(/,
  /^\s*(?:module\.exports|exports\.[\w$]+)\s*=/,
  /^#{1,4}\s+\S/,
  /^\s*(?:def|class)\s+\w+.*:\s*$/
]

/** Outline enxuto: funções/classes/exports/rotas/títulos com linha. */
export function outlineArquivo(content, { caminho = 'arquivo' } = {}) {
  const linhas = dividirLinhas(content)
  const achados = []
  // JSON: chaves de primeiro nível são o mapa do arquivo.
  const texto = String(content ?? '').trim()
  if (texto.startsWith('{') || texto.startsWith('[')) {
    try {
      const parsed = JSON.parse(texto)
      const chaves = Array.isArray(parsed) ? [`[lista com ${parsed.length} item(ns)]`] : Object.keys(parsed)
      return `${caminho} — ${linhas.length} linha(s), JSON. Chaves de primeiro nível: ${chaves.slice(0, OUTLINE_MAX).join(', ') || '(nenhuma)'}${chaves.length > OUTLINE_MAX ? ` … e mais ${chaves.length - OUTLINE_MAX}` : ''}. Lê por faixa com ler_arquivo {"inicio":N}.`
    } catch { /* não é JSON válido: segue pro outline de código */ }
  }
  linhas.forEach((linha, i) => {
    if (OUTLINE_REGRAS.some((re) => re.test(linha))) {
      achados.push(`${i + 1}: ${linha.trim().slice(0, 140)}`)
    }
  })
  const cabeca = `${caminho} — ${linhas.length} linha(s) no total, ${achados.length} marco(s) (função/classe/export/rota/título).`
  if (!achados.length) return `${cabeca}\nNenhum marco reconhecido — lê por faixa com ler_arquivo {"inicio":1,"limite":${LINHAS_PADRAO}} ou busca com buscar_texto.`
  const mostrados = achados.slice(0, OUTLINE_MAX)
  const resto = achados.length > OUTLINE_MAX ? `\n… e mais ${achados.length - OUTLINE_MAX} marco(s) (truncado). Busca o termo com buscar_texto pra ir direto.` : ''
  return `${cabeca}\n${mostrados.join('\n')}${resto}\nPra ver um trecho: ler_arquivo {"inicio":<linha do marco>,"limite":80}.`
}

/**
 * Busca com contexto curto: só as linhas que casam (+- contexto),
 * com total de ocorrências e aviso de truncamento. `arquivos` é
 * [{ caminho, content }] já filtrado/validado por quem chama.
 */
export function buscarComContexto(arquivos, termo, { contexto, limite } = {}) {
  const ctx = inteiro(contexto, 1, 0, BUSCA_CONTEXTO_MAX)
  const max = inteiro(limite, BUSCA_LIMITE_PADRAO, 1, BUSCA_LIMITE_MAX)
  const agulha = String(termo ?? '').toLowerCase()
  let total = 0
  let mostradas = 0
  const blocos = []
  for (const { caminho, content } of arquivos) {
    const linhas = dividirLinhas(content)
    const casam = []
    linhas.forEach((linha, i) => {
      if (linha.toLowerCase().includes(agulha)) casam.push(i)
    })
    total += casam.length
    for (const i of casam) {
      if (mostradas >= max) break
      mostradas++
      const de = Math.max(0, i - ctx)
      const ate = Math.min(linhas.length - 1, i + ctx)
      const trecho = []
      for (let j = de; j <= ate; j++) {
        trecho.push(`${j === i ? '>' : ' '} ${caminho}:${j + 1}: ${linhas[j].trim().slice(0, 180)}`)
      }
      blocos.push(trecho.join('\n'))
    }
  }
  if (!total) return `Nada encontrado para "${termo}".`
  const cabeca = `${total} ocorrência(s) de "${termo}"${mostradas < total ? ` — mostrando ${mostradas} (truncado)` : ''}, contexto de ${ctx} linha(s):`
  const rodape = mostradas < total
    ? `\n… refine o termo ou pede {"limite":${BUSCA_LIMITE_MAX}}; pra ver o trecho inteiro, ler_arquivo {"inicio":<linha>} no arquivo indicado.`
    : ''
  return `${cabeca}\n${blocos.join('\n--\n')}${rodape}`
}
