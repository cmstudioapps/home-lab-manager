// Única escrita do Boby (ordem do Caio): editar o package.json do
// projeto POR LINHA — nunca o arquivo inteiro — e só depois da
// confirmação explícita da pessoa na tela, vendo o diff linha a
// linha e o selo da pasta (Produção isolada / Desenvolvimento
// original). Todo o resto continua sem escrita por construção:
// comando é diagnóstico sem shell, banco é leitura.
//
// Guardas: só o package.json da raiz da pasta vigente (symlink pra
// outro arquivo é recusado pelo caminho real), JSON válido antes e
// depois, poucas linhas por vez, backup antes, escrita atômica
// (temporário na mesma pasta + rename) e, se o arquivo mudar
// enquanto a pessoa decide, aborta sem escrever.

import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

const MAX_EDICOES = 20
const MAX_LINHA = 500
const MAX_BYTES = 262144

function validarJsonObjeto(conteudo, quando) {
  let parsed
  try {
    parsed = JSON.parse(conteudo)
  } catch (err) {
    throw new Error(`package.json ${quando} não é JSON válido (${err.message}). Não editei nada.`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`package.json ${quando} precisa ser um objeto JSON. Não editei nada.`)
  }
}

/**
 * Planeja edições por linha sem tocar o disco.
 * Cada edição: { linha, novoTexto } troca a linha (1-based);
 * { linha, novoTexto: null } apaga; { inserirApos, novoTexto }
 * insere depois da linha indicada (0 = antes da primeira).
 * @returns {{ novoConteudo: string, diff: Array<{linha:number,tipo:string,antes:string|null,depois:string|null}> }}
 */
export function planPackageJsonEdit(conteudo, edicoes) {
  if (typeof conteudo !== 'string' || !conteudo) throw new Error('package.json vazio ou ilegível.')
  validarJsonObjeto(conteudo, 'atual')
  if (!Array.isArray(edicoes) || edicoes.length === 0) {
    throw new Error('Faltou a lista de edições por linha: [{"linha": 3, "novoTexto": "  \\"start\\": \\"node server.js\\","}].')
  }
  if (edicoes.length > MAX_EDICOES) {
    throw new Error(`Edições demais de uma vez (${edicoes.length}). O Boby edita o package.json por linha, no máximo ${MAX_EDICOES} linhas por confirmação — nunca o arquivo inteiro.`)
  }

  const quebra = conteudo.includes('\r\n') ? '\r\n' : '\n'
  const terminaComQuebra = conteudo.endsWith('\n')
  const linhas = conteudo.split(quebra)
  if (terminaComQuebra) linhas.pop()

  const alvos = new Set()
  const normalizadas = edicoes.map((edicao, i) => {
    if (!edicao || typeof edicao !== 'object') throw new Error(`Edição ${i + 1} mal formada.`)
    const inserir = edicao.inserirApos != null
    const linha = inserir ? edicao.inserirApos : edicao.linha
    if (!Number.isInteger(linha)) throw new Error(`Edição ${i + 1}: "linha" precisa ser o número da linha (1-based).`)
    const min = inserir ? 0 : 1
    if (linha < min || linha > linhas.length) {
      throw new Error(`Edição ${i + 1}: linha ${linha} não existe (o package.json tem ${linhas.length} linhas). Lê o arquivo de novo com ler_arquivo.`)
    }
    const chave = `${inserir ? 'inserir' : 'linha'}:${linha}`
    if (alvos.has(chave)) throw new Error(`Edição ${i + 1}: linha ${linha} aparece duas vezes. Uma edição por linha.`)
    alvos.add(chave)

    const novoTexto = edicao.novoTexto
    if (novoTexto === null && !inserir) return { tipo: 'remocao', linha, antes: linhas[linha - 1], depois: null }
    if (typeof novoTexto !== 'string') {
      throw new Error(`Edição ${i + 1}: "novoTexto" precisa ser o texto da linha nova (ou null pra apagar a linha).`)
    }
    if (/[\n\r\0]/.test(novoTexto)) {
      throw new Error(`Edição ${i + 1}: novoTexto é UMA linha só, sem quebra de linha. Pra várias linhas, uma edição por linha.`)
    }
    if (novoTexto.length > MAX_LINHA) throw new Error(`Edição ${i + 1}: linha nova longa demais (${novoTexto.length} caracteres).`)
    if (inserir) return { tipo: 'insercao', linha, antes: null, depois: novoTexto }
    if (linhas[linha - 1] === novoTexto) throw new Error(`Edição ${i + 1}: a linha ${linha} já está exatamente assim. Nada pra mudar.`)
    return { tipo: 'troca', linha, antes: linhas[linha - 1], depois: novoTexto }
  })

  // Aplica de baixo pra cima: número de linha continua valendo.
  const resultado = [...linhas]
  for (const edicao of [...normalizadas].sort((a, b) => b.linha - a.linha)) {
    if (edicao.tipo === 'troca') resultado[edicao.linha - 1] = edicao.depois
    else if (edicao.tipo === 'remocao') resultado.splice(edicao.linha - 1, 1)
    else resultado.splice(edicao.linha, 0, edicao.depois)
  }
  const novoConteudo = resultado.join(quebra) + (terminaComQuebra ? quebra : '')
  validarJsonObjeto(novoConteudo, 'depois da edição')
  return { novoConteudo, diff: normalizadas.sort((a, b) => a.linha - b.linha) }
}

/** Texto do diff pro cartão de confirmação (uma linha por mudança). */
export function diffTexto(diff) {
  return diff
    .map((d) => {
      if (d.tipo === 'insercao') return `linha ${d.linha + 1} (nova):\n+ ${d.depois}`
      if (d.tipo === 'remocao') return `linha ${d.linha} (apagar):\n- ${d.antes}`
      return `linha ${d.linha}:\n- ${d.antes}\n+ ${d.depois}`
    })
    .join('\n')
}

/**
 * Edita <rootDir>/package.json com confirmação, backup e escrita
 * atômica. `confirm(diff)` é o cartão na tela (com selo da pasta);
 * false = não escreve nada, nem backup.
 */
/**
 * Lê o package.json editável da raiz (mesmas guardas da escrita:
 * sem symlink, arquivo comum, tamanho teto). Usado pelo portão de
 * permissão pra montar o diff do cartão antes da aprovação.
 */
export async function lerPackageJsonEditavel(rootDir) {
  const realRoot = await fs.realpath(rootDir)
  const alvo = path.join(realRoot, 'package.json')
  const stat = await fs.lstat(alvo).catch(() => null)
  if (!stat) throw new Error('Não existe package.json na raiz desta pasta. Nada pra editar.')
  if (stat.isSymbolicLink() || (await fs.realpath(alvo)) !== alvo) {
    throw new Error('O package.json desta pasta é um link pra outro arquivo — o Boby só edita o package.json de verdade, dentro da pasta do projeto.')
  }
  if (!stat.isFile()) throw new Error('package.json não é um arquivo comum. Não editei nada.')
  if (stat.size > MAX_BYTES) throw new Error(`package.json grande demais (${stat.size} bytes). Não editei nada.`)
  return { realRoot, alvo, stat, conteudo: await fs.readFile(alvo, 'utf8') }
}

export async function applyPackageJsonEdit({ rootDir, edicoes, confirm, backupDir, conteudoAprovado }) {
  if (typeof confirm !== 'function') throw new Error('Edição sem confirmação não existe.')
  if (!backupDir) throw new Error('Sem pasta de backup configurada — não editei nada.')

  const { realRoot, alvo, stat, conteudo } = await lerPackageJsonEditavel(rootDir)
  // O diff aprovado no cartão foi calculado sobre este conteúdo;
  // se o arquivo já é outro, a aprovação não vale pra ele.
  if (conteudoAprovado != null && conteudo !== conteudoAprovado) {
    throw new Error('O package.json mudou desde que o diff foi mostrado — não editei nada. Pede de novo pra ver o diff atual.')
  }
  const { novoConteudo, diff } = planPackageJsonEdit(conteudo, edicoes)

  const aprovado = await confirm(diff)
  if (!aprovado) return { aplicado: false, diff }

  // Mudou enquanto a pessoa decidia? O diff aprovado não vale mais.
  if ((await fs.readFile(alvo, 'utf8')) !== conteudo) {
    throw new Error('O package.json mudou enquanto você decidia — não editei nada. Pede de novo pra ver o diff atual.')
  }

  await fs.mkdir(backupDir, { recursive: true })
  const carimbo = new Date().toISOString().replace(/[:.]/g, '-')
  const backupPath = path.join(backupDir, `package.json.${carimbo}.bak`)
  await fs.writeFile(backupPath, conteudo, { flag: 'wx', mode: 0o600 })

  const temporario = path.join(realRoot, `.package.json.boby-${randomUUID()}.tmp`)
  try {
    await fs.writeFile(temporario, novoConteudo, { flag: 'wx', mode: stat.mode })
    await fs.rename(temporario, alvo)
  } catch (err) {
    await fs.unlink(temporario).catch(() => {})
    throw new Error(`Falha ao gravar o package.json (${err.message}). O original continua intacto; backup em ${backupPath}.`)
  }
  return { aplicado: true, diff, backupPath }
}
