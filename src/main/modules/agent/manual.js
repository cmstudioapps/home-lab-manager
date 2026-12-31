// Manual da Boby: arquivo .md FORA do código (manual/boby.md no repo,
// empacotado via extraResources), lido do disco a CADA consulta — sem
// cache, então editar o .md já vale na próxima pergunta, sem rebuild.
//
// Economia de token por construção: consultar_manual devolve só o
// resumo do tópico (linha "> Resumo:"), pesquisar_manual devolve só
// trechos que casam com a palavra. O manual inteiro nunca vai pro
// modelo de uma vez.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MAX_RESUMO_CHARS = 1600
const MAX_TRECHOS = 8
const MAX_TRECHO_CHARS = 420

/** Sem acento, minúsculo, só [a-z0-9 ] — pra casar "produção" com "producao". */
export function normalizar(texto) {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * Quebra o markdown em tópicos `## nome`. Cada tópico: nome, resumo
 * (linhas "> Resumo:" e continuações ">") e corpo (o resto).
 * @param {string} markdown
 * @returns {{ nome: string, resumo: string, corpo: string }[]}
 */
export function parseManual(markdown) {
  const topicos = []
  let atual = null
  for (const linha of String(markdown ?? '').split('\n')) {
    const titulo = linha.match(/^##\s+(.+?)\s*$/)
    if (titulo) {
      atual = { nome: titulo[1].trim(), resumoLinhas: [], corpoLinhas: [] }
      topicos.push(atual)
      continue
    }
    if (!atual) continue // preâmbulo antes do primeiro tópico não é consultável
    const resumo = linha.match(/^>\s?(?:Resumo:\s*)?(.*)$/)
    if (resumo && (linha.startsWith('> Resumo:') || atual.resumoLinhas.length > 0 && atual.corpoLinhas.every((l) => !l.trim()))) {
      if (resumo[1].trim()) atual.resumoLinhas.push(resumo[1].trim())
      continue
    }
    atual.corpoLinhas.push(linha)
  }
  return topicos.map((t) => ({
    nome: t.nome,
    resumo: t.resumoLinhas.join(' ').trim(),
    corpo: t.corpoLinhas.join('\n').trim()
  }))
}

function truncar(texto, max) {
  const s = String(texto ?? '').trim()
  return s.length > max ? `${s.slice(0, max).trimEnd()}…` : s
}

/**
 * Resumo enxuto de UM tópico — nunca o manual inteiro, nem o corpo
 * inteiro do tópico. Tópico desconhecido devolve a lista de tópicos.
 * @param {string} markdown
 * @param {string} topico
 */
export function consultarManual(markdown, topico) {
  const topicos = parseManual(markdown)
  const alvo = normalizar(topico)
  const lista = topicos.map((t) => t.nome).join(', ')
  if (!alvo) return `Faltou o tópico. Tópicos do manual: ${lista}.`
  const achado =
    topicos.find((t) => normalizar(t.nome) === alvo) ??
    topicos.find((t) => normalizar(t.nome).includes(alvo) || alvo.includes(normalizar(t.nome)))
  if (!achado) return `Tópico "${topico}" não existe no manual. Tópicos: ${lista}. Pra procurar por palavra, usa pesquisar_manual.`
  // Sem linha de resumo no arquivo: primeiro parágrafo do corpo,
  // truncado — continua enxuto, nunca o tópico inteiro.
  const resumo = achado.resumo || achado.corpo.split(/\n\s*\n/)[0]?.replace(/\s+/g, ' ') || ''
  return `Manual — ${achado.nome} (resumo):\n${truncar(resumo, MAX_RESUMO_CHARS)}\n\nDetalhe de um ponto específico: pesquisar_manual com a palavra-chave.`
}

/**
 * Só os trechos (parágrafos/itens) que contêm a palavra/frase, com o
 * tópico de cada um, limitados em quantidade e tamanho.
 * @param {string} markdown
 * @param {string} palavra
 */
export function pesquisarManual(markdown, palavra) {
  const termo = normalizar(palavra)
  if (termo.length < 2) return 'Faltou a palavra de busca (pelo menos 2 letras).'
  const topicos = parseManual(markdown)
  const trechos = []
  const coletar = (agulha) => {
    for (const topico of topicos) {
      const blocos = `${topico.resumo}\n\n${topico.corpo}`.split(/\n\s*\n/)
      for (const bloco of blocos) {
        if (trechos.length >= MAX_TRECHOS) return
        const limpo = bloco.replace(/\s+/g, ' ').trim()
        if (!limpo || !normalizar(limpo).includes(agulha)) continue
        const trecho = `[${topico.nome}] ${truncar(limpo, MAX_TRECHO_CHARS)}`
        if (!trechos.includes(trecho)) trechos.push(trecho)
      }
    }
  }
  coletar(termo)
  // Frase inteira não casou: tenta as palavras dela, uma a uma.
  if (trechos.length === 0 && termo.includes(' ')) {
    for (const parte of termo.split(' ')) {
      if (parte.length >= 3) coletar(parte)
      if (trechos.length >= MAX_TRECHOS) break
    }
  }
  if (trechos.length === 0) {
    return `Nada no manual sobre "${palavra}". Tópicos: ${topicos.map((t) => t.nome).join(', ')}.`
  }
  return `Trechos do manual sobre "${palavra}":\n${trechos.join('\n')}`
}

/**
 * Onde o manual mora, em ordem: empacotado (extraResources ->
 * resources/manual/boby.md), dev a partir do bundle (out/main ->
 * ../../manual), fonte direta nos testes (src/main/modules/agent ->
 * ../../../../manual) e cwd como último recurso.
 */
export function candidatosManual() {
  const aqui = path.dirname(fileURLToPath(import.meta.url))
  const candidatos = []
  if (process.resourcesPath) candidatos.push(path.join(process.resourcesPath, 'manual', 'boby.md'))
  candidatos.push(
    path.join(aqui, '..', '..', 'manual', 'boby.md'),
    path.join(aqui, '..', '..', '..', '..', 'manual', 'boby.md'),
    path.join(process.cwd(), 'manual', 'boby.md')
  )
  return [...new Set(candidatos)]
}

/** Lê o manual do disco agora (sem cache). `caminho` força um arquivo (testes). */
export async function lerManual(caminho = null) {
  const candidatos = caminho ? [caminho] : candidatosManual()
  for (const candidato of candidatos) {
    try {
      return await fs.readFile(candidato, 'utf8')
    } catch { /* tenta o próximo */ }
  }
  throw new Error('Manual da Boby não encontrado no disco (manual/boby.md). Responda sem inventar e avise que o manual sumiu.')
}
