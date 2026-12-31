// Ferramentas do agente, escopo = projeto atual, validação no main.
// O que ele PODE (ordem do Caio): rodar comando de diagnóstico,
// ver/ativar/desativar modo isolado, RAM/CPU/rede, iniciar/parar
// servidor e comandos, ler arquivos, buscar no banco isolado e no
// da pasta original. Única escrita: editar o package.json por
// linha, com diff na tela (package-json-edit.js); e script Node
// dela em pasta separada fora do projeto (node-script.js).
//
// PERMISSÃO (ordem do Caio): quem dispara a solicitação é o APP,
// não o agente. Toda ação sensível (SENSITIVE_TOOLS) passa pelo
// portão em permission-gate.js: o modelo só chama a ferramenta, a
// função pede a confirmação no cartão (com PIN/senha mascarada
// quando o descritor do main exige) e só executa depois do sim da
// pessoa. Não há parâmetro que pule isso. Fora isso, alterar
// arquivo é impossível por construção: banco é somente leitura e
// comando é allowlist de diagnóstico sem shell (guards.js).
// Caminho é validado pelo realpath: symlink pra fora é recusado.

import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { getProject, scanDataFiles } from '../projects/service.js'
import { listCommands } from '../projects/commands-service.js'
import * as processManager from '../processes/manager.js'
import * as deploy from '../deploy/service.js'
import * as internet from '../internet/service.js'
import * as projmonSampler from '../projmon/sampler.js'
import * as metricsCollector from '../metrics/collector.js'
import { parseDiagnosticCommand, blockedSqlReason, isSecretPath, resolveInside, truncateText } from './guards.js'
import { lerManual, consultarManual, pesquisarManual } from './manual.js'
import { paginarLinhas, outlineArquivo, buscarComContexto } from './file-read.js'
import { applyPackageJsonEdit, diffTexto, lerPackageJsonEditavel, planPackageJsonEdit } from './package-json-edit.js'
import { SENSITIVE_TOOLS, wrapSensitiveTools } from './permission-gate.js'
import { getOfficialNumber, setOfficialNumber, clearOfficialNumber } from '../whatsapp/official.js'
import { normalizePhoneNumber } from '../whatsapp/core.js'
import {
  criarERodarScriptNode, listarScriptsNode, listarScriptsResumo, editarScriptNode, apagarScriptNode,
  validarNomeScript, validarCodigo, validarArgumentos, textoConfirmacao, checarReuso
} from './node-script.js'

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.cache', 'vendor'])
const COMMAND_TIMEOUT_MS = 30000
// Teto só de memória: a leitura em si é paginada (file-read.js),
// arquivo grande não é recusado — ela explora aos poucos.
const MAX_FILE_BYTES = 2000000

function json(value) {
  return JSON.stringify(value, null, 1)
}

/** Pastas extras efetivas (automática entra sozinha) + excluídas. */
async function pastasExtrasInfo(projectId) {
  const info = await deploy.getDeployInfo(projectId).catch(() => null)
  if (!info) return { pastasExtras: [], pastasExtrasExcluidas: [] }
  return {
    pastasExtras: info.extraFolders.map((e) => ({
      referencia: `../${e.name}`,
      origem: e.sourcePath,
      entrada: e.origin === 'automatica' ? 'automática (referenciada no código)' : 'manual'
    })),
    pastasExtrasExcluidas: info.excludedExtraFolders.map((e) => `../${e.name}`)
  }
}

function rootsFor(project) {
  return {
    original: project.directory,
    isolado: deploy.hasDeployment(project.id) ? deploy.currentSnapshotDir(project.id) : null
  }
}

/** Pasta onde a ação vai agir, pro selo do cartão de confirmação. */
function pastaInfo(project, tipo) {
  return {
    tipo,
    caminho: tipo === 'isolada' ? deploy.currentSnapshotDir(project.id) : project.directory
  }
}

function rootFor(project, onde) {
  const roots = rootsFor(project)
  const key = onde === 'isolado' ? 'isolado' : 'original'
  if (!roots[key]) throw new Error('Ainda não existe cópia isolada deste projeto. Aplica uma versão na aba Produção primeiro.')
  return roots[key]
}

function commandOfProject(projectId, commandId) {
  const commands = listCommands(projectId)
  if (commandId == null) {
    const main = commands.find((c) => c.enabled) || commands[0]
    if (!main) throw new Error('Este projeto não tem nenhum comando cadastrado.')
    return main
  }
  const found = commands.find((c) => c.id === Number(commandId))
  if (!found) throw new Error(`Comando ${commandId} não é deste projeto.`)
  return found
}

function statusLine(projectId) {
  return listCommands(projectId).map((cmd) => {
    const s = processManager.status(cmd.id)
    return { id: cmd.id, nome: cmd.label, comando: [cmd.command, ...cmd.args].join(' '), estado: s.status, pid: s.pid }
  })
}

async function walkFiles(root, { maxFiles = 400 } = {}) {
  const out = []
  async function walk(dir, depth) {
    if (depth > 6 || out.length >= maxFiles) return
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (out.length >= maxFiles) break
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue
        await walk(path.join(dir, entry.name), depth + 1)
      } else if (entry.isFile()) {
        out.push(path.relative(root, path.join(dir, entry.name)))
      }
    }
  }
  await walk(root, 0)
  return out
}

function flattenDataTree(tree, root) {
  const files = []
  const walk = (node) => {
    if (!node) return
    if (node.type === 'file') files.push({ caminho: path.relative(root, node.path), tipo: node.kind, tamanhoBytes: node.size })
    for (const child of node.children || []) walk(child)
  }
  walk(tree)
  return files
}

function openReadonlyDb(project, onde, banco) {
  const root = rootFor(project, onde)
  const resolved = resolveInside(root, banco)
  if (!['.db', '.sqlite', '.sqlite3'].includes(path.extname(resolved).toLowerCase())) {
    throw new Error('Isso não é um banco SQLite (.db/.sqlite/.sqlite3).')
  }
  return new Database(resolved, { readonly: true, fileMustExist: true })
}

/**
 * @param {number} projectId
 * @param {{ requestConfirm: (info: {comando: string, titulo?: string, pasta?: object, origem?: object}) => Promise<boolean> }} ctx
 */
const ACTION_TOOLS = new Set(SENSITIVE_TOOLS)

export function buildTools(projectId, ctx, { readOnly = false } = {}) {
  const project = getProject(projectId)

  // Pasta vigente pro selo do cartão e pras leituras sem "onde":
  // servidor RODANDO manda (rodando na original é desenvolvimento,
  // mesmo com modo produção ligado depois); parado, onde ele
  // iniciaria (produção com cópia = isolada). Mesma regra do
  // terminal/editor/arquivos/ações.
  const vigente = () => {
    const settings = deploy.getProjectDeploySettings(projectId)
    const temCopia = deploy.hasDeployment(projectId)
    const statuses = listCommands(projectId).map((c) => processManager.status(c.id))
    const rodando = statuses.some((st) => st.status === 'running' || st.status === 'starting')
    // Cwd real do spawn manda: ligar produção com servidor no ar não
    // muda de onde ele roda até reiniciar.
    const snap = temCopia ? deploy.currentSnapshotDir(projectId) : null
    const cwds = statuses.filter((st) => st.status === 'running' || st.status === 'starting').map((st) => st.cwd).filter(Boolean)
    const isolada = rodando && cwds.length && snap
      ? cwds.some((c) => c === snap || c.startsWith(snap + '/'))
      : settings.productionMode && temCopia
    return { isolada, rootDir: isolada ? deploy.currentSnapshotDir(projectId) : project.directory, rodando }
  }
  // "onde" omitido = pasta vigente, nunca original por padrão
  // silencioso (em produção isso lia o banco de desenvolvimento).
  const ondeEfetivo = (onde) =>
    onde === 'isolado' || onde === 'original' ? onde : vigente().isolada ? 'isolado' : 'original'
  // PIN no cartão só nas ações mais destrutivas e só se a pessoa
  // já tem PIN definido (bloqueio facial). Quem decide é o main
  // (ctx.pinRequired), nunca o modelo. Senha root: nenhuma ação
  // atual precisa; o mecanismo aceita senha:{tipo:'root'} num
  // descritor futuro, sem comando sudo livre.
  const senhaPin = () =>
    ctx.pinRequired?.() ? { tipo: 'pin', rotulo: 'Digite seu PIN pra confirmar' } : undefined

  // Leitura paginada (file-read.js): resolve onde ler — pasta
  // original, cópia isolada ou pasta DELA (onde:"boby", só os
  // scripts dela) — com as mesmas guardas de segredo/symlink.
  async function lerConteudo(params) {
    let root
    let caminho = String(params?.caminho ?? '')
    if (params?.onde === 'boby') {
      if (!ctx.scriptsDir) throw new Error('Pasta de scripts da Boby indisponível.')
      caminho = validarNomeScript(caminho)
      root = ctx.scriptsDir
    } else {
      root = rootFor(project, ondeEfetivo(params?.onde))
    }
    const resolved = resolveInside(root, caminho)
    const relative = path.relative(resolveInside(root, '.'), resolved)
    if (isSecretPath(relative) || isSecretPath(caminho)) {
      return { erro: 'Arquivo de segredo — não leio nem mostro esse tipo de arquivo.' }
    }
    const stat = await fs.stat(resolved)
    if (!stat.isFile()) return { erro: 'Isso é uma pasta, não um arquivo. Usa listar_arquivos.' }
    if (stat.size > MAX_FILE_BYTES) {
      return { erro: `Arquivo grande demais pra ler aqui (${stat.size} bytes). Busca o trecho com buscar_texto ou pede outro arquivo.` }
    }
    const content = await fs.readFile(resolved, 'utf8')
    if (content.includes('\0')) return { erro: 'Arquivo binário — não dá pra ler como texto.' }
    return { caminho, content }
  }

  const tools = {
    // Manual lido do disco a cada consulta (manual/boby.md fora do
    // código): resumo enxuto por tópico ou só trechos por palavra —
    // o manual inteiro nunca vai pro modelo.
    async consultar_manual(params) {
      return consultarManual(await lerManual(), params?.topico)
    },

    async pesquisar_manual(params) {
      return pesquisarManual(await lerManual(), params?.palavra)
    },

    async estado_projeto() {
      const settings = deploy.getProjectDeploySettings(projectId)
      return json({
        projeto: project.name,
        pastaOriginal: project.directory,
        modoIsolado: settings.productionMode,
        temCopiaIsolada: deploy.hasDeployment(projectId),
        copiaAplicadaEm: settings.lastDeployedAt,
        ...(await pastasExtrasInfo(projectId)),
        // Produção ligada sem cópia (projeto novo) não roda de lugar
        // nenhum ainda: dizer "cópia isolada" seria inventar estado.
        rodandoDe: (() => {
          const rodando = listCommands(projectId).some((c) => {
            const st = processManager.status(c.id).status
            return st === 'running' || st === 'starting'
          })
          if (!rodando) {
            return !settings.productionMode
              ? 'parado — ao iniciar, pasta original'
              : deploy.hasDeployment(projectId)
                ? 'parado — ao iniciar, cópia isolada'
                : 'parado — nada aplicado ainda, aplicar a primeira versão antes de iniciar'
          }
          return settings.productionMode && deploy.hasDeployment(projectId)
            ? 'cópia isolada (produção)'
            : 'pasta original (desenvolvimento)'
        })(),
        comandos: statusLine(projectId),
        internet: internet.publicState(projectId)
      })
    },

    async ver_modo_isolado() {
      const settings = deploy.getProjectDeploySettings(projectId)
      return json({
        modoIsolado: settings.productionMode,
        temCopiaIsolada: deploy.hasDeployment(projectId),
        copiaAplicadaEm: settings.lastDeployedAt,
        ...(await pastasExtrasInfo(projectId)),
        pendencias: await deploy.hasPendingChanges(projectId).catch(() => null)
      })
    },

    async ativar_modo_isolado() {
      // Projeto novo já nasce em modo produção, sem cópia: ativar de
      // novo não é erro, falta é aplicar a primeira versão.
      if (deploy.getProjectDeploySettings(projectId).productionMode && !deploy.hasDeployment(projectId)) {
        return 'O modo produção já está LIGADO (projeto novo nasce assim), mas ainda não existe cópia isolada. Aplica a primeira versão na aba Produção — ou pede pra eu aplicar — antes de iniciar.'
      }
      if (!deploy.hasDeployment(projectId)) {
        return 'Não ativei: ainda não existe cópia isolada. Aplica uma versão na aba Produção primeiro.'
      }
      deploy.setProductionMode(projectId, true)
      return 'Modo isolado ATIVADO. Na próxima vez que o servidor iniciar, roda da cópia isolada. Se já está rodando, precisa reiniciar pra trocar de pasta.'
    },

    async desativar_modo_isolado() {
      deploy.setProductionMode(projectId, false)
      return 'Modo isolado DESATIVADO. Na próxima vez que o servidor iniciar, roda da pasta original. Se já está rodando, precisa reiniciar pra trocar de pasta.'
    },

    async recursos() {
      const latest = projmonSampler.getLatestByProject().find((e) => e.projectId === projectId)?.sample ?? null
      const system = metricsCollector.getLatest()
      return json({
        projeto: latest
          ? { ramBytes: latest.rssBytes ?? null, cpuPercent: latest.cpuPercent ?? null }
          : 'sem amostra (servidor parado ou monitor ainda aquecendo)',
        sistema: system
          ? {
              cpuPercent: system.cpu?.currentLoad ?? null,
              ramUsadaBytes: system.ram?.used ?? null,
              ramTotalBytes: system.ram?.total ?? null,
              redeDownloadBytesPorSegundo: system.network?.downRate ?? null,
              redeUploadBytesPorSegundo: system.network?.upRate ?? null
            }
          : 'monitor do sistema sem amostra ainda'
      })
    },

    async iniciar_servidor(params) {
      const cmd = commandOfProject(projectId, params?.comandoId)
      const s = processManager.start(cmd.id)
      return `Iniciei "${cmd.label}" (id ${cmd.id}). Estado agora: ${s.status}.`
    },

    async parar_servidor(params) {
      const cmd = commandOfProject(projectId, params?.comandoId)
      const s = await processManager.stop(cmd.id)
      return `Parei "${cmd.label}" (id ${cmd.id}). Estado agora: ${s?.status ?? 'stopped'}.`
    },

    async reiniciar_servidor(params) {
      const cmd = commandOfProject(projectId, params?.comandoId)
      const s = await processManager.restart(cmd.id)
      return `Reinicie "${cmd.label}" (id ${cmd.id}). Estado agora: ${s?.status ?? 'starting'}.`
    },

    async logs_servidor(params) {
      const cmd = commandOfProject(projectId, params?.comandoId)
      const lines = processManager.getOutputBuffer(cmd.id).slice(-60).map((l) => l.line)
      return lines.length ? truncateText(lines.join('\n')) : 'Sem saída registrada ainda pra este comando.'
    },

    async rodar_comando(params, info) {
      const { parsed, args, cwd } = info._aprovado
      return await new Promise((resolve) => {
        const child = spawn(parsed.file, args, {
          cwd,
          shell: false,
          // Ambiente mínimo: nada de vazar chave/token do processo.
          env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG, TERM: 'dumb', GIT_PAGER: 'cat', PAGER: 'cat' }
        })
        let out = ''
        const timer = setTimeout(() => {
          child.kill('SIGKILL')
          out += '\n[tempo esgotado: comando encerrado em 30s]'
        }, COMMAND_TIMEOUT_MS)
        child.stdout.on('data', (d) => { out += d })
        child.stderr.on('data', (d) => { out += d })
        child.on('error', (err) => {
          clearTimeout(timer)
          resolve(`Erro ao rodar: ${err.message}`)
        })
        child.on('close', (code) => {
          clearTimeout(timer)
          resolve(truncateText(`[código de saída ${code}]\n${out || '(sem saída)'}`))
        })
      })
    },

    async listar_arquivos(params) {
      const root = rootFor(project, ondeEfetivo(params?.onde))
      const sub = params?.pasta ? resolveInside(root, params.pasta) : root
      const files = await walkFiles(sub)
      return json({ onde: ondeEfetivo(params?.onde), total: files.length, arquivos: files })
    },

    async ler_arquivo(params) {
      const { caminho, content, erro } = await lerConteudo(params)
      if (erro) return erro
      return paginarLinhas(content, { caminho, inicio: params?.inicio, limite: params?.limite })
    },

    async resumo_arquivo(params) {
      const { caminho, content, erro } = await lerConteudo(params)
      if (erro) return erro
      return outlineArquivo(content, { caminho })
    },

    async buscar_texto(params) {
      const termo = String(params?.termo ?? '').trim()
      if (!termo) return 'Faltou o termo de busca.'
      const arquivos = []
      if (params?.onde === 'boby') {
        for (const nome of await listarScriptsNode({ scriptsDir: ctx.scriptsDir })) {
          const { content, erro } = await lerConteudo({ onde: 'boby', caminho: nome }).catch(() => ({ erro: true }))
          if (!erro) arquivos.push({ caminho: nome, content })
        }
      } else {
        const root = rootFor(project, ondeEfetivo(params?.onde))
        for (const relative of await walkFiles(root, { maxFiles: 600 })) {
          if (isSecretPath(relative)) continue
          try {
            const full = resolveInside(root, relative)
            const stat = await fs.stat(full)
            if (stat.size > 262144) continue
            const content = await fs.readFile(full, 'utf8')
            if (!content.includes('\0')) arquivos.push({ caminho: relative, content })
          } catch { /* binário/ilegível/fora */ }
        }
      }
      return buscarComContexto(arquivos, termo, { contexto: params?.contexto, limite: params?.limite })
    },

    async listar_bancos() {
      const roots = rootsFor(project)
      const original = flattenDataTree(await scanDataFiles(roots.original), roots.original)
      const isolado = roots.isolado
        ? flattenDataTree(await scanDataFiles(roots.isolado), roots.isolado)
        : 'sem cópia isolada ainda'
      return json({ original, isolado })
    },

    async tabelas_banco(params) {
      const db = openReadonlyDb(project, ondeEfetivo(params?.onde), params?.banco)
      try {
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
        return json(tables.map((t) => t.name))
      } finally {
        db.close()
      }
    },

    async consultar_banco(params) {
      const blocked = blockedSqlReason(params?.sql)
      if (blocked) return blocked
      const db = openReadonlyDb(project, ondeEfetivo(params?.onde), params?.banco)
      try {
        const stmt = db.prepare(String(params.sql).trim().replace(/;\s*$/, ''))
        if (!stmt.reader) return 'Consulta sem resultado de leitura — bloqueada.'
        const rows = stmt.all().slice(0, 100)
        return truncateText(json({ linhas: rows.length, resultado: rows }))
      } finally {
        db.close()
      }
    },

    async ultimo_erro(params) {
      const cmd = commandOfProject(projectId, params?.comandoId)
      const lines = processManager.getOutputBuffer(cmd.id)
      const errors = lines.filter((l) => /error|erro|exception|falha|failed|EADDRINUSE|ECONNREFUSED/i.test(l.line)).slice(-15)
      const s = processManager.status(cmd.id)
      return json({ comando: cmd.label, estado: s.status, exitCode: s.exitCode, linhasDeErro: errors.map((l) => l.line) })
    },

    async pendencias_aplicar() {
      const settings = deploy.getProjectDeploySettings(projectId)
      return json({
        temCopiaIsolada: deploy.hasDeployment(projectId),
        copiaAplicadaEm: settings.lastDeployedAt,
        ...(await pastasExtrasInfo(projectId)),
        temAlteracaoPendente: await deploy.hasPendingChanges(projectId).catch(() => null),
        versoesAnteriores: (await deploy.listHistory(projectId)).map((h) => ({ id: h.id, aplicadaEm: h.deployedAt, temBancoDaquelaVersao: Boolean(h.hasProductionDb) }))
      })
    },

    async aplicar_alteracoes() {
      const result = await deploy.deploy(projectId, {
        listProjectCommandStatuses: () => listCommands(projectId).map((c) => processManager.status(c.id).status)
      })
      return `Alterações aplicadas na cópia isolada. ${json(result ?? {})}`
    },

    async voltar_versao(params) {
      // Padrão: só código, banco de produção preservado. Banco junto
      // só se voltarBancoJunto === true E a pessoa aceitar no cartão
      // (o descritor mostra o aviso de perda antes).
      const result = await deploy.rollback(projectId, params?.snapshotId ?? null, {
        listProjectCommandStatuses: () => listCommands(projectId).map((c) => processManager.status(c.id).status)
      }, { restoreProductionDb: params?.voltarBancoJunto === true })
      return result?.rollbackRestoredDb
        ? `Voltei código e banco pra versão anterior, como a pessoa aceitou no cartão. ${json(result ?? {})}`
        : `Voltei só o código pra versão anterior; banco de produção atual preservado. ${json(result ?? {})}`
    },

    async porta_uptime(params) {
      const cmd = commandOfProject(projectId, params?.comandoId)
      const s = processManager.status(cmd.id)
      let responde = null
      if (cmd.healthUrl) responde = await processManager.healthCheckForCommand(cmd.id).catch((e) => ({ reachable: false, error: e.message }))
      else if (project.port) responde = await processManager.healthCheck(`http://127.0.0.1:${project.port}/`).catch(() => null)
      return json({
        comando: cmd.label,
        estado: s.status,
        porta: project.port,
        noArDesde: s.startedAt,
        uptimeSegundos: s.startedAt && s.status === 'running' ? Math.floor((Date.now() - new Date(s.startedAt).getTime()) / 1000) : null,
        respondeHttp: responde
      })
    },

    async baixar_banco(params) {
      const root = rootFor(project, ondeEfetivo(params?.onde))
      const resolved = resolveInside(root, params?.banco)
      if (!['.db', '.sqlite', '.sqlite3', '.json'].includes(path.extname(resolved).toLowerCase())) {
        return 'Só dá pra baixar banco (.db/.sqlite) ou JSON.'
      }
      const result = await ctx.downloadFile(resolved)
      return result?.canceled ? 'Download cancelado na janela de salvar.' : `Baixado para ${result.destPath}.`
    },

    async baixar_copia_isolada() {
      if (!deploy.hasDeployment(projectId)) return 'Ainda não existe cópia isolada pra baixar.'
      const result = await ctx.exportSnapshot(project.name)
      return result?.canceled ? 'Download cancelado na janela de escolha.' : `Cópia isolada exportada para ${result.destDir}.`
    },

    async editar_package_json(params, info) {
      const { rootDir, isolada, conteudo, diff } = info._aprovado
      const result = await applyPackageJsonEdit({
        rootDir,
        edicoes: params?.edicoes,
        backupDir: ctx.backupDir,
        conteudoAprovado: conteudo,
        // A aprovação já aconteceu no portão; aqui só confere que
        // o diff a gravar é exatamente o diff que a pessoa viu.
        confirm: async (diffAtual) => JSON.stringify(diffAtual) === JSON.stringify(diff)
      })
      if (!result.aplicado) return 'O usuário NÃO aprovou a edição do package.json. Não insista nem tente de outro jeito.'
      return `package.json editado (${result.diff.length} linha(s)) na ${isolada ? 'cópia isolada (produção)' : 'pasta original (desenvolvimento)'}. Backup do anterior em ${result.backupPath}. Se o servidor está rodando, pode precisar reiniciar pra valer.`
    },

    async criar_e_rodar_script_node(params) {
      // Pasta vigente só como cwd e selo; o arquivo fica na pasta
      // dela (userData por projeto), fora da árvore do projeto.
      const settings = deploy.getProjectDeploySettings(projectId)
      const isolada = settings.productionMode && deploy.hasDeployment(projectId)
      const cwd = isolada ? deploy.currentSnapshotDir(projectId) : project.directory
      const result = await criarERodarScriptNode({
        scriptsDir: ctx.scriptsDir,
        cwd,
        nome: params?.nome,
        codigo: params?.codigo,
        argumentos: params?.argumentos,
        temporario: Boolean(ctx.scriptsTemporary),
        criarOutroMesmoAssim: params?.criarOutroMesmoAssim === true,
        // Aprovação já aconteceu no portão, com código completo.
        confirm: async () => true
      })
      if (!result.aplicado) return 'O usuário NÃO aprovou o script. Não gravei nem rodei nada. Não insista nem tente de outro jeito.'
      return `Script ${result.nome} ${result.temporario ? 'rodado e apagado (temporário)' : 'gravado na pasta da Boby (fora do projeto)'} e rodado na ${isolada ? 'cópia isolada (produção)' : 'pasta original (desenvolvimento)'}.
${result.saida}`
    },

    async listar_scripts_node() {
      const scripts = await listarScriptsResumo({ scriptsDir: ctx.scriptsDir })
      return scripts.length
        ? json({ scriptsDaBoby: scripts, regra: 'Antes de criar script novo, reutiliza ou edita um destes se já faz a mesma coisa. Duplicado é recusado.' })
        : 'A Boby ainda não tem nenhum script dela neste projeto.'
    },

    async editar_script_node(params) {
      const settings = deploy.getProjectDeploySettings(projectId)
      const isolada = settings.productionMode && deploy.hasDeployment(projectId)
      const result = await editarScriptNode({
        scriptsDir: ctx.scriptsDir,
        nome: params?.nome,
        codigo: params?.codigo,
        criarOutroMesmoAssim: params?.criarOutroMesmoAssim === true,
        confirm: async () => true
      })
      if (!result.aplicado) return 'O usuário NÃO aprovou a edição do script. Não insista.'
      return `Script ${result.nome} editado na pasta da Boby. Não rodei — pra rodar, usa criar_e_rodar_script_node com o mesmo nome e código.`
    },

    async apagar_script_node(params) {
      const settings = deploy.getProjectDeploySettings(projectId)
      const isolada = settings.productionMode && deploy.hasDeployment(projectId)
      const result = await apagarScriptNode({
        scriptsDir: ctx.scriptsDir,
        nome: params?.nome,
        confirm: async () => true
      })
      if (!result.aplicado) return 'O usuário NÃO aprovou apagar o script. Não insista.'
      return `Script ${result.nome} apagado da pasta da Boby.`
    },

    async estado_internet() {
      return json(internet.publicState(projectId))
    },

    async ligar_internet() {
      // Confirmação já aconteceu no cartão do app. Túnel próprio
      // da aplicação nunca é duplicado por aqui: o descritor
      // recusa antes do cartão e manda a pessoa decidir no card.
      const state = await internet.setInternetEnabled(projectId, true, { confirmed: true })
      return state.url
        ? `Internet LIGADA. Link: ${state.url}`
        : `Internet ligada (${state.phrase}). O link aparece no card Internet da Visão geral assim que o servidor subir.`
    },

    async desligar_internet() {
      await internet.setInternetEnabled(projectId, false)
      return 'Internet DESLIGADA. O servidor continua rodando só nesta máquina.'
    },

    async estado_whatsapp() {
      const official = getOfficialNumber()
      return json({
        numeroOficialUnico: official ? `+${official}` : null,
        modo: official
          ? 'só o número oficial conversa e autoriza pelo WhatsApp; outro número é recusado mesmo acertando PIN/rosto/código'
          : 'qualquer número pode conversar mandando "ping" e provando quem é (PIN/rosto/código, conforme Ajustes)'
      })
    },

    async definir_numero_oficial_whatsapp(params) {
      const digits = setOfficialNumber(params?.numero)
      return `Número oficial único definido: +${digits}. Só ele conversa e autoriza pelo WhatsApp — qualquer outro é recusado, mesmo acertando PIN, rosto ou código. Pra desfazer: Ajustes > WhatsApp no app, ou pedir pra remover.`
    },

    async remover_numero_oficial_whatsapp() {
      clearOfficialNumber()
      return 'Número oficial removido. Volto a aceitar qualquer número que mandar "ping" e provar quem é (PIN/rosto/código, conforme Ajustes).'
    },

    async resumir_projeto() {
      const settings = deploy.getProjectDeploySettings(projectId)
      const vig = vigente()
      const files = await walkFiles(vig.rootDir)
      const roots = rootsFor(project)
      return json({
        projeto: project.name,
        pastaVigente: vig.rootDir,
        origemVigente: vig.isolada ? 'cópia isolada (produção)' : 'pasta original (desenvolvimento)',
        pastaOriginal: project.directory,
        tecnologia: project.tech,
        porta: project.port,
        modoIsolado: settings.productionMode,
        copiaAplicadaEm: settings.lastDeployedAt,
        comandos: statusLine(projectId),
        totalArquivos: files.length,
        arquivosPrincipais: files.filter((f) => !f.includes('/')).slice(0, 30),
        bancosVigente: flattenDataTree(await scanDataFiles(vig.rootDir), vig.rootDir),
        temCopiaIsolada: Boolean(roots.isolado)
      })
    }
  }
  if (readOnly) for (const name of ACTION_TOOLS) delete tools[name]

  // Descritores de confirmação (código do main): validam ANTES do
  // cartão e descrevem exatamente o que vai acontecer, com selo da
  // pasta. O portão (permission-gate.js) dispara o cartão e só
  // chama a implementação depois do sim da pessoa — o modelo não
  // tem como pular, aprovar por parâmetro nem injetar senha.
  const descritorServidor = (acao, titulo) => (params) => {
    const cmd = commandOfProject(projectId, params?.comandoId)
    const { isolada } = vigente()
    return {
      comando: `${acao} "${cmd.label}": ${[cmd.command, ...cmd.args].join(' ')}`,
      titulo,
      pasta: pastaInfo(project, isolada ? 'isolada' : 'original')
    }
  }
  const descriptors = {
    ativar_modo_isolado: () => {
      if (deploy.getProjectDeploySettings(projectId).productionMode && !deploy.hasDeployment(projectId)) {
        return { erro: 'O modo produção já está LIGADO (projeto novo nasce assim), mas ainda não existe cópia isolada. Aplica a primeira versão na aba Produção — ou pede pra eu aplicar — antes de iniciar.' }
      }
      if (!deploy.hasDeployment(projectId)) {
        return { erro: 'Não ativei: ainda não existe cópia isolada. Aplica uma versão na aba Produção primeiro.' }
      }
      return {
        comando: 'Ativar o modo produção: o servidor passa a rodar da cópia isolada (precisa reiniciar se já está no ar).',
        titulo: 'O Boby quer ativar o modo produção:',
        pasta: pastaInfo(project, 'isolada')
      }
    },
    desativar_modo_isolado: () => ({
      comando: 'Desativar o modo produção: o servidor passa a rodar direto da pasta original (precisa reiniciar se já está no ar).',
      titulo: 'O Boby quer desativar o modo produção:',
      pasta: pastaInfo(project, 'original'),
      senha: senhaPin()
    }),
    iniciar_servidor: descritorServidor('Iniciar', 'O Boby quer iniciar o servidor:'),
    parar_servidor: descritorServidor('Parar', 'O Boby quer parar o servidor:'),
    reiniciar_servidor: descritorServidor('Reiniciar', 'O Boby quer reiniciar o servidor:'),
    rodar_comando: (params) => {
      const comando = String(params?.comando ?? '').trim()
      // Allowlist de diagnóstico, sem shell: escrita impossível por
      // construção (nada de interpretador/redirecionamento/cadeia).
      const parsed = parseDiagnosticCommand(comando)
      if (parsed.error) return { erro: parsed.error }
      // Pasta decidida ANTES de confirmar: o selo do cartão mostra
      // exatamente onde o comando vai rodar.
      const { isolada, rootDir: cwd } = vigente()
      const args = [...parsed.args]
      for (const i of parsed.pathArgs) {
        try {
          args[i] = resolveInside(cwd, args[i])
        } catch (err) {
          return { erro: err.message }
        }
      }
      return {
        comando: [parsed.file, ...args].join(' '),
        titulo: 'O Boby quer rodar este comando:',
        pasta: pastaInfo(project, isolada ? 'isolada' : 'original'),
        _aprovado: { parsed, args, cwd }
      }
    },
    aplicar_alteracoes: () => ({
      comando: 'Aplicar alterações da pasta original na cópia isolada (deploy). O banco de produção é preservado — aplicar nunca substitui os dados gravados em produção.',
      titulo: 'O Boby quer aplicar as alterações:',
      origem: pastaInfo(project, 'original'),
      pasta: pastaInfo(project, 'isolada'),
      senha: senhaPin()
    }),
    voltar_versao: (params) => ({
      comando: params?.voltarBancoJunto === true
        ? `⚠ Voltar CÓDIGO E BANCO da cópia isolada pra versão anterior${params?.snapshotId ? ` (${params.snapshotId})` : ''} (rollback). O banco de produção também volta pra aquela época: o que foi gravado depois dela sai da produção ativa (a versão atual fica guardada no histórico). Só permita se é isso mesmo que você quer.`
        : `Voltar só o CÓDIGO da cópia isolada pra versão anterior${params?.snapshotId ? ` (${params.snapshotId})` : ''} (rollback). O banco de produção atual é PRESERVADO — nenhum dado gravado em produção se perde.`,
      titulo: 'O Boby quer voltar a versão:',
      pasta: pastaInfo(project, 'isolada'),
      senha: senhaPin()
    }),
    baixar_banco: (params) => {
      const onde = ondeEfetivo(params?.onde)
      const root = rootFor(project, onde)
      const resolved = resolveInside(root, params?.banco)
      if (!['.db', '.sqlite', '.sqlite3', '.json'].includes(path.extname(resolved).toLowerCase())) {
        return { erro: 'Só dá pra baixar banco (.db/.sqlite) ou JSON.' }
      }
      return {
        comando: `Baixar uma cópia de ${path.basename(resolved)} (${onde === 'isolado' ? 'cópia isolada' : 'pasta original'}). Depois você escolhe onde salvar.`,
        titulo: 'O Boby quer baixar este arquivo:',
        pasta: pastaInfo(project, onde === 'isolado' ? 'isolada' : 'original'),
        senha: senhaPin()
      }
    },
    baixar_copia_isolada: () => {
      if (!deploy.hasDeployment(projectId)) return { erro: 'Ainda não existe cópia isolada pra baixar.' }
      return {
        comando: 'Baixar a cópia isolada inteira do projeto (inclui .env e configs). Depois você escolhe onde salvar.',
        titulo: 'O Boby quer baixar a cópia isolada:',
        pasta: pastaInfo(project, 'isolada'),
        senha: senhaPin()
      }
    },
    editar_package_json: async (params) => {
      const { isolada, rootDir } = vigente()
      const { conteudo } = await lerPackageJsonEditavel(rootDir)
      const { diff } = planPackageJsonEdit(conteudo, params?.edicoes)
      return {
        comando: `package.json (${isolada ? 'cópia isolada' : 'pasta original'})\n${diffTexto(diff)}`,
        titulo: 'O Boby quer editar o package.json, linha a linha:',
        pasta: pastaInfo(project, isolada ? 'isolada' : 'original'),
        diff,
        senha: senhaPin(),
        _aprovado: { rootDir, isolada, conteudo, diff }
      }
    },
    criar_e_rodar_script_node: async (params) => {
      try {
        const nome = validarNomeScript(params?.nome)
        const codigo = validarCodigo(params?.codigo)
        const argumentos = validarArgumentos(params?.argumentos)
        const { isolada } = vigente()
        const existentes = await listarScriptsNode({ scriptsDir: ctx.scriptsDir })
        // Reuso: duplicado/parecido é recusado aqui, sem cartão,
        // apontando o existente pra reutilizar/editar.
        const avisoDuplicado = await checarReuso({ scriptsDir: ctx.scriptsDir, nome, codigo, criarOutroMesmoAssim: params?.criarOutroMesmoAssim === true, jaExiste: existentes.includes(nome) })
        return {
          comando: textoConfirmacao({ nome, codigo, argumentos, jaExiste: existentes.includes(nome), temporario: Boolean(ctx.scriptsTemporary), avisoDuplicado }),
          titulo: 'O Boby quer criar e rodar este script Node:',
          pasta: pastaInfo(project, isolada ? 'isolada' : 'original'),
          senha: senhaPin()
        }
      } catch (err) { return { erro: err.message } }
    },
    editar_script_node: async (params) => {
      try {
        const nome = validarNomeScript(params?.nome)
        const codigo = validarCodigo(params?.codigo)
        if (!(await listarScriptsNode({ scriptsDir: ctx.scriptsDir })).includes(nome)) {
          return { erro: `Não existe script dela chamado ${nome}. Ela só edita os próprios scripts, na pasta dela — arquivo do projeto ela não edita.` }
        }
        const { isolada } = vigente()
        const avisoDuplicado = await checarReuso({ scriptsDir: ctx.scriptsDir, nome, codigo, criarOutroMesmoAssim: params?.criarOutroMesmoAssim === true })
        return {
          comando: [`⚠ Editar script da Boby: ${nome} (pasta dela, fora do projeto)`, avisoDuplicado, '--- código completo novo ---', codigo].filter(Boolean).join('\n'),
          titulo: 'O Boby quer editar um script dela:',
          pasta: pastaInfo(project, isolada ? 'isolada' : 'original'),
          senha: senhaPin()
        }
      } catch (err) { return { erro: err.message } }
    },
    apagar_script_node: async (params) => {
      try {
        const nome = validarNomeScript(params?.nome)
        if (!(await listarScriptsNode({ scriptsDir: ctx.scriptsDir })).includes(nome)) {
          return { erro: `Não existe script dela chamado ${nome} pra apagar.` }
        }
        const { isolada } = vigente()
        return {
          comando: `⚠ Apagar o script da Boby: ${nome} (pasta dela, fora do projeto). Arquivo do projeto ela não apaga.`,
          titulo: 'O Boby quer apagar um script dela:',
          pasta: pastaInfo(project, isolada ? 'isolada' : 'original'),
          senha: senhaPin()
        }
      } catch (err) { return { erro: err.message } }
    },
    ligar_internet: () => {
      const state = internet.publicState(projectId)
      if (state.hasOwnTunnel && !state.ignoreOwnTunnel) {
        return { erro: `Não liguei: esta aplicação já vem com túnel próprio (${state.ownTunnelReason}). Ligar o do Home Lab criaria um segundo link pro mesmo servidor. Se a pessoa quiser mesmo assim, ela decide no card Internet da Visão geral.` }
      }
      if (state.enabled && state.status === 'online') {
        return { erro: `Já está no ar na internet: ${state.url}` }
      }
      const { isolada } = vigente()
      return {
        comando: `Colocar "${project.name}" no ar na internet${state.mode === 'domain' && state.domain ? ` no domínio ${state.domain}` : ' com link temporário'}. Qualquer pessoa com o link acessa esse servidor.${state.serverRunning ? '' : ' O servidor está parado e liga junto.'}`,
        titulo: 'O Boby quer colocar no ar na internet:',
        pasta: pastaInfo(project, isolada ? 'isolada' : 'original'),
        senha: senhaPin()
      }
    },
    desligar_internet: () => {
      const state = internet.publicState(projectId)
      if (!state.enabled) return { erro: 'A internet deste projeto já está desligada.' }
      const { isolada } = vigente()
      return {
        comando: `Desligar a internet de "${project.name}"${state.url ? ` (${state.url} sai do ar)` : ''}. O servidor continua rodando só nesta máquina.`,
        titulo: 'O Boby quer desligar a internet:',
        pasta: pastaInfo(project, isolada ? 'isolada' : 'original')
      }
    },
    definir_numero_oficial_whatsapp: (params) => {
      const digits = normalizePhoneNumber(params?.numero)
      if (!digits) return { erro: 'Número inválido. Pede o número com DDI e DDD, ex.: +55 11 99999-9999, e tenta de novo.' }
      const { isolada } = vigente()
      return {
        comando: `Travar o WhatsApp da Boby no número oficial único +${digits}. Só ele conversa e autoriza pelo zap — qualquer outro número é recusado, mesmo acertando PIN, rosto ou código. Dá pra desfazer nos Ajustes > WhatsApp do app.`,
        titulo: 'O Boby quer definir o número oficial único do WhatsApp:',
        pasta: pastaInfo(project, isolada ? 'isolada' : 'original'),
        senha: senhaPin()
      }
    },
    remover_numero_oficial_whatsapp: () => {
      if (!getOfficialNumber()) return { erro: 'Não tem número oficial definido: já aceito qualquer número com prova.' }
      const { isolada } = vigente()
      return {
        comando: `Remover o número oficial único (+${getOfficialNumber()}) do WhatsApp da Boby. Volta a aceitar qualquer número que mandar "ping" e provar quem é (PIN/rosto/código).`,
        titulo: 'O Boby quer remover o número oficial do WhatsApp:',
        pasta: pastaInfo(project, isolada ? 'isolada' : 'original'),
        senha: senhaPin()
      }
    }
  }
  return wrapSensitiveTools(tools, descriptors, ctx.requestConfirm)
}

export const TOOL_DOCS = `
Ferramentas (use marcadores, um por linha, JSON como parâmetro quando houver):
- [[!consultar_manual:{"topico":"produção"}]] — resumo enxuto de um tópico do manual (ambiente, internet, produção, aplicar, rollback, limites, comandos, banco-json, bloqueio-facial)
- [[!pesquisar_manual:{"palavra":"rollback"}]] — só trechos do manual que falam da palavra
- [[!estado_projeto]] — nome, pasta, modo isolado e estado de cada comando
- [[!ver_modo_isolado]] — se está no modo isolado, cópia aplicada e pendências
- [[!ativar_modo_isolado]] / [[!desativar_modo_isolado]] — o app pede confirmação na tela antes
- [[!recursos]] — RAM e CPU do projeto, CPU/RAM/rede do sistema
- [[!iniciar_servidor]] / [[!parar_servidor]] / [[!reiniciar_servidor]] — comando principal; ou {"comandoId": 3} pra um específico; o app pede confirmação na tela antes
- [[!logs_servidor]] — últimas linhas de saída do servidor
- [[!rodar_comando:{"comando":"ls -la"}]] — SÓ diagnóstico da lista (ls, pwd, df -h, free -h, ps, ss, git status/log/diff --stat, npm ls, node -v…), sem shell; o usuário confirma antes na tela
- [[!listar_arquivos:{"onde":"original"}]] — onde: "original" ou "isolado" (omitido = pasta vigente, de onde o servidor roda); aceita "pasta"
- [[!resumo_arquivo:{"caminho":"server.js","onde":"original"}]] — outline enxuto (funções/exports/rotas + linha, total de linhas): comece por aqui em arquivo grande, não leia inteiro
- [[!ler_arquivo:{"caminho":"server.js","onde":"original","inicio":120,"limite":80}]] — só uma faixa de linhas numeradas (padrão 200, máx. 400); o resultado diz o total e como continuar. onde aceita "boby" pros seus scripts
- [[!buscar_texto:{"termo":"porta","onde":"original","contexto":1,"limite":20}]] — ocorrências com contexto curto e total; refine o termo em vez de ler arquivo inteiro
- [[!listar_bancos]] — bancos/JSON da pasta original e da cópia isolada
- [[!tabelas_banco:{"onde":"isolado","banco":"dados.db"}]]
- [[!ultimo_erro]] — linhas de erro recentes + estado (pra explicar o que quebrou)
- [[!pendencias_aplicar]] — tem alteração esperando aplicar? pastas extras (../siteweb) e sugestões? versões anteriores?
- [[!aplicar_alteracoes]] — aplica na cópia isolada; usuário confirma na tela
- [[!voltar_versao]] — rollback SÓ do código da cópia, banco de produção atual preservado (padrão); usuário confirma na tela. Banco junto só com {"voltarBancoJunto":true} e só quando a pessoa pedir explicitamente voltar o banco também — o cartão avisa que dado gravado depois daquela versão sai da produção ativa. Na dúvida, NÃO mande voltarBancoJunto
- [[!estado_internet]] — internet do projeto: ligado/desligado, link, se a aplicação já vem com túnel próprio
- [[!ligar_internet]] / [[!desligar_internet]] — coloca/tira o servidor da internet (link temporário, ou domínio já configurado no card Internet); o app pede confirmação na tela antes, com aviso de que qualquer pessoa com o link acessa. Aplicação que já vem com túnel próprio NÃO é duplicada: avisa a pessoa em vez de ligar. No modo autônomo você só observa e avisa, nunca liga sozinha
- [[!estado_whatsapp]] — número oficial único do WhatsApp (se houver) ou modo qualquer número com prova
- [[!definir_numero_oficial_whatsapp:{"numero":"+55 11 99999-9999"}]] — SÓ quando a pessoa mandar considerar apenas um número permitido: trava o WhatsApp nesse número oficial único, outro número é recusado mesmo acertando PIN/rosto/código; o app pede confirmação (e PIN, se houver) antes de travar. Sem número na mensagem, pergunta qual é — nunca inventa
- [[!remover_numero_oficial_whatsapp]] — volta a aceitar qualquer número com prova; confirmação na tela antes
- [[!porta_uptime]] — porta, no ar desde quando, responde HTTP?
- [[!baixar_banco:{"onde":"isolado","banco":"dados.db"}]] / [[!baixar_copia_isolada]] — o app pede confirmação (e PIN, se houver) antes
- [[!resumir_projeto]] — resumo geral do projeto
- [[!editar_package_json:{"edicoes":[{"linha":5,"novoTexto":"  \"start\": \"node server.js\","}]}]] — ÚNICA escrita: package.json da pasta vigente, por linha (troca; "novoTexto":null apaga; {"inserirApos":5,"novoTexto":"..."} insere), nunca o arquivo inteiro; usuário confirma vendo o diff. Lê o arquivo antes pra acertar o número da linha
- [[!listar_scripts_node]] — lista os scripts dela com resumo de 1 linha. REGRA DE REUSO: chama isto ANTES de criar qualquer script; se já tem um que faz a mesma coisa, reutiliza ele (criar_e_rodar com o mesmo nome/código) ou edita ele (editar_script_node) — NÃO cria outro arquivo pra mesma coisa
- [[!criar_e_rodar_script_node:{"nome":"checar.js","codigo":"console.log('oi')"}]] — cria script Node na pasta DELA (fora do projeto, não se mistura) e roda na pasta vigente, sem shell, com timeout; código completo vai no cartão e o usuário aprova antes — negou, não grava nem roda. Roda com permissões do usuário: avise isso. Duplicado (código idêntico ou muito parecido com um existente, outro nome) é RECUSADO apontando o existente; "criarOutroMesmoAssim":true só quando é de verdade outra coisa, e o cartão avisa a pessoa. Teto de scripts guardados: passou dele, reutiliza/edita ou apaga obsoleto antes
- [[!editar_script_node:{"nome":"checar.js","codigo":"..."}]] / [[!apagar_script_node:{"nome":"checar.js"}]] — só os scripts dela, com confirmação pra editar/apagar; apagar é pra script obsoleto/duplicado que não serve mais. Arquivo do projeto ela NÃO edita nem apaga (única exceção: package.json por linha)
- [[!consultar_banco:{"onde":"original","banco":"dados.db","sql":"SELECT * FROM usuarios LIMIT 10"}]] — SOMENTE leitura
`.trim()
