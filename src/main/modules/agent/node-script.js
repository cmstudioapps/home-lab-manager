// Script Node do Boby (ordem do Caio): ele pode CRIAR um script e
// EXECUTAR — mas quem dispara a permissão é o app, não o agente.
// O código completo aparece no cartão de confirmação (com selo da
// pasta) e só é gravado DEPOIS da aprovação; negou, não grava nem
// roda. Roda com as permissões do usuário, sem shell, com timeout
// e saída truncada — o aviso disso vai explícito no cartão.
//
// Guardas: nome simples validado (sem caminho, sem ..), pasta
// DELA separada, fora da árvore do projeto (userData por projeto):
// arquivo da Boby não se mistura com arquivo do projeto, e ela só
// edita/apaga os próprios scripts ali. Código com teto, escrita
// atômica, symlink recusado.

import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { truncateText } from './guards.js'

const MAX_CODIGO = 32768
const MAX_ARGUMENTOS = 10
const TIMEOUT_MS = 30000

/** Nome simples: letras/números/._-, termina em .js, sem caminho. */
export function validarNomeScript(nome) {
  const limpo = String(nome ?? '').trim()
  if (!limpo) throw new Error('Faltou o nome do script (ex.: "checar-banco.js").')
  if (limpo.length > 64 || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.js$/.test(limpo) || limpo.includes('..')) {
    throw new Error(`Nome de script inválido: "${limpo}". Use só letras, números, ponto, hífen ou underline, terminando em .js — sem pasta, sem caminho.`)
  }
  return limpo
}

export function validarCodigo(codigo) {
  if (typeof codigo !== 'string' || !codigo.trim()) throw new Error('Faltou o código do script.')
  if (codigo.includes('\0')) throw new Error('Código com caractere inválido — não gravei nada.')
  if (codigo.length > MAX_CODIGO) {
    throw new Error(`Código grande demais (${codigo.length} caracteres, máximo ${MAX_CODIGO}). Divide em partes ou resume.`)
  }
  return codigo
}

export function validarArgumentos(argumentos) {
  if (argumentos == null) return []
  if (!Array.isArray(argumentos) || argumentos.length > MAX_ARGUMENTOS) {
    throw new Error(`"argumentos" precisa ser uma lista de até ${MAX_ARGUMENTOS} textos.`)
  }
  return argumentos.map((a) => {
    const texto = String(a)
    if (texto.length > 500 || texto.includes('\0')) throw new Error('Argumento longo ou inválido demais.')
    return texto
  })
}

/** Texto do cartão: aviso explícito + código COMPLETO. */
export function textoConfirmacao({ nome, codigo, argumentos, jaExiste, temporario = false }) {
  return [
    `⚠ Script Node novo${jaExiste ? ' (substitui o script dela que já existe com esse nome)' : ''}: ${nome} (pasta da Boby, fora do projeto)`,
    'Ele roda com as permissões do seu usuário: pode ler, alterar e apagar arquivos que você pode. Só aprove se o código abaixo é exatamente o que você quer.',
    temporario
      ? 'Arquivos da Boby temporários: este script é apagado logo depois de rodar.'
      : 'Arquivos da Boby mantidos: este script fica guardado na pasta dela, fora do projeto.',
    argumentos.length ? `Argumentos: ${argumentos.join(' ')}` : null,
    '--- código completo ---',
    codigo
  ].filter(Boolean).join('\n')
}

function rodarNode(scriptPath, argumentos, cwd, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn('node', [scriptPath, ...argumentos], {
      cwd,
      shell: false,
      // Ambiente mínimo: nada de vazar chave/token do processo.
      env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG, TERM: 'dumb' }
    })
    let out = ''
    let estourou = false
    const timer = setTimeout(() => {
      estourou = true
      child.kill('SIGKILL')
    }, timeoutMs)
    const juntar = (d) => { if (out.length < 262144) out += d }
    child.stdout.on('data', juntar)
    child.stderr.on('data', juntar)
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({ codigoSaida: null, saida: truncateText(`Erro ao rodar: ${err.message}`) })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const aviso = estourou ? `\n[tempo esgotado: script encerrado em ${Math.round(timeoutMs / 1000)}s]` : ''
      resolve({ codigoSaida: code, saida: truncateText(`[código de saída ${code}]\n${out || '(sem saída)'}${aviso}`) })
    })
  })
}

/**
 * Cria e roda o script com confirmação do app.
 * `confirm(texto)` é o cartão na tela (com selo da pasta);
 * false = não grava nada, nem a pasta dedicada.
 */
async function pastaDela(scriptsDir, { criar = false } = {}) {
  if (!scriptsDir) throw new Error('Sem pasta de scripts da Boby configurada — não gravei nada.')
  const stat = await fs.lstat(scriptsDir).catch(() => null)
  if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
    throw new Error('A pasta de scripts da Boby é um link ou não é pasta de verdade — não gravei nada.')
  }
  if (!stat && criar) await fs.mkdir(scriptsDir, { recursive: true })
  return scriptsDir
}

async function alvoProprio(scriptsDir, nomeLimpo) {
  const alvo = path.join(scriptsDir, nomeLimpo)
  const stat = await fs.lstat(alvo).catch(() => null)
  if (stat && (stat.isSymbolicLink() || !stat.isFile())) {
    throw new Error(`Já existe um ${nomeLimpo} que não é arquivo comum (link ou pasta) — não mexi em nada.`)
  }
  return { alvo, existe: Boolean(stat) }
}

async function gravarAtomico(pasta, alvo, codigo) {
  const temporario = path.join(pasta, `.boby-${randomUUID()}.tmp`)
  try {
    await fs.writeFile(temporario, codigo, { flag: 'wx', mode: 0o600 })
    await fs.rename(temporario, alvo)
  } catch (err) {
    await fs.unlink(temporario).catch(() => {})
    throw new Error(`Falha ao gravar o script (${err.message}).`)
  }
}

/**
 * Cria e roda o script com confirmação do app. O arquivo fica na
 * pasta dela (scriptsDir, fora do projeto); roda com cwd na pasta
 * vigente do projeto. `confirm(texto)` é o cartão na tela (com
 * selo da pasta); false = não grava nada, nem a pasta dela.
 */
export async function criarERodarScriptNode({ scriptsDir, cwd, nome, codigo, argumentos, confirm, temporario = false, timeoutMs = TIMEOUT_MS }) {
  if (typeof confirm !== 'function') throw new Error('Script sem confirmação não existe.')
  const nomeLimpo = validarNomeScript(nome)
  const codigoLimpo = validarCodigo(codigo)
  const args = validarArgumentos(argumentos)
  const pasta = await pastaDela(scriptsDir)
  const { alvo, existe } = await alvoProprio(pasta, nomeLimpo)

  const aprovado = await confirm(textoConfirmacao({ nome: nomeLimpo, codigo: codigoLimpo, argumentos: args, jaExiste: existe, temporario }))
  if (!aprovado) return { aplicado: false }

  await pastaDela(scriptsDir, { criar: true })
  await gravarAtomico(pasta, alvo, codigoLimpo)
  try {
    const { codigoSaida, saida } = await rodarNode(alvo, args, cwd, timeoutMs)
    return { aplicado: true, caminho: alvo, nome: nomeLimpo, codigoSaida, saida, temporario: Boolean(temporario) }
  } finally {
    // Temporário: apaga logo depois de rodar, mesmo se der erro.
    if (temporario) await fs.unlink(alvo).catch(() => {})
  }
}

/** Lista só os scripts dela (pasta separada). */
export async function listarScriptsNode({ scriptsDir }) {
  const pasta = await pastaDela(scriptsDir)
  const entries = await fs.readdir(pasta, { withFileTypes: true }).catch(() => [])
  return entries.filter((e) => e.isFile() && e.name.endsWith('.js')).map((e) => e.name).sort()
}

/** Edita SÓ script dela que já existe, código completo no cartão. */
export async function editarScriptNode({ scriptsDir, nome, codigo, confirm }) {
  if (typeof confirm !== 'function') throw new Error('Edição sem confirmação não existe.')
  const nomeLimpo = validarNomeScript(nome)
  const codigoLimpo = validarCodigo(codigo)
  const pasta = await pastaDela(scriptsDir)
  const { alvo, existe } = await alvoProprio(pasta, nomeLimpo)
  if (!existe) throw new Error(`Não existe script dela chamado ${nomeLimpo}. Ela só edita os próprios scripts, na pasta dela — arquivo do projeto ela não edita.`)
  const aprovado = await confirm([
    `⚠ Editar script da Boby: ${nomeLimpo} (pasta dela, fora do projeto)`,
    '--- código completo novo ---',
    codigoLimpo
  ].join('\n'))
  if (!aprovado) return { aplicado: false }
  await gravarAtomico(pasta, alvo, codigoLimpo)
  return { aplicado: true, caminho: alvo, nome: nomeLimpo }
}

/** Apaga SÓ script dela, com confirmação. */
export async function apagarScriptNode({ scriptsDir, nome, confirm }) {
  if (typeof confirm !== 'function') throw new Error('Apagar sem confirmação não existe.')
  const nomeLimpo = validarNomeScript(nome)
  const pasta = await pastaDela(scriptsDir)
  const { alvo, existe } = await alvoProprio(pasta, nomeLimpo)
  if (!existe) throw new Error(`Não existe script dela chamado ${nomeLimpo} pra apagar.`)
  const aprovado = await confirm(`⚠ Apagar o script da Boby: ${nomeLimpo} (pasta dela, fora do projeto). Arquivo do projeto ela não apaga.`)
  if (!aprovado) return { aplicado: false }
  await fs.unlink(alvo)
  return { aplicado: true, nome: nomeLimpo }
}

/** Lista detalhada pra área "Arquivos da Boby" (só os dela). */
export async function listarScriptsDetalhado({ scriptsDir }) {
  const pasta = await pastaDela(scriptsDir)
  const entries = await fs.readdir(pasta, { withFileTypes: true }).catch(() => [])
  const arquivos = []
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.js')) continue
    const stat = await fs.stat(path.join(pasta, e.name)).catch(() => null)
    if (stat) arquivos.push({ nome: e.name, tamanho: stat.size, modificadoEm: stat.mtimeMs })
  }
  return arquivos.sort((a, b) => a.nome.localeCompare(b.nome))
}

/** Lê SÓ script dela pra pessoa ver o código (somente leitura). */
export async function lerScriptNode({ scriptsDir, nome }) {
  const nomeLimpo = validarNomeScript(nome)
  const pasta = await pastaDela(scriptsDir)
  const { alvo, existe } = await alvoProprio(pasta, nomeLimpo)
  if (!existe) throw new Error(`Não existe arquivo da Boby chamado ${nomeLimpo} (temporário some depois de rodar).`)
  const stat = await fs.stat(alvo)
  if (stat.size > MAX_CODIGO) throw new Error('Arquivo grande demais pra mostrar aqui.')
  const codigo = await fs.readFile(alvo, 'utf8')
  return { nome: nomeLimpo, codigo, tamanho: stat.size, modificadoEm: stat.mtimeMs }
}
