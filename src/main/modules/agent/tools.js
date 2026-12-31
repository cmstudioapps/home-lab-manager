// Ferramentas do agente, escopo = projeto atual, validação no main.
// O que ele PODE (ordem do Caio): rodar comando de diagnóstico (com
// confirmação), ver/ativar/desativar modo isolado, RAM/CPU/rede,
// iniciar/parar servidor e comandos, ler arquivos, buscar no banco
// isolado e no da pasta original. Única escrita: editar o
// package.json por linha, com confirmação e diff na tela
// (package-json-edit.js). Fora isso, alterar arquivo é impossível
// por construção: banco é somente leitura e comando é allowlist de
// diagnóstico sem shell (guards.js). Caminho é validado pelo
// realpath: symlink pra fora do projeto é recusado.

import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { getProject, scanDataFiles } from '../projects/service.js'
import { listCommands } from '../projects/commands-service.js'
import * as processManager from '../processes/manager.js'
import * as deploy from '../deploy/service.js'
import * as projmonSampler from '../projmon/sampler.js'
import * as metricsCollector from '../metrics/collector.js'
import { parseDiagnosticCommand, blockedSqlReason, isSecretPath, resolveInside, truncateText } from './guards.js'
import { lerManual, consultarManual, pesquisarManual } from './manual.js'
import { applyPackageJsonEdit, diffTexto } from './package-json-edit.js'

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.cache', 'vendor'])
const COMMAND_TIMEOUT_MS = 30000
const MAX_FILE_BYTES = 32768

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
const ACTION_TOOLS = new Set(['ativar_modo_isolado','desativar_modo_isolado','iniciar_servidor','parar_servidor','reiniciar_servidor','rodar_comando','aplicar_alteracoes','voltar_versao','baixar_banco','baixar_copia_isolada','editar_package_json'])

export function buildTools(projectId, ctx, { readOnly = false } = {}) {
  const project = getProject(projectId)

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
        rodandoDe: !settings.productionMode
          ? 'pasta original'
          : deploy.hasDeployment(projectId)
            ? 'cópia isolada'
            : 'nada aplicado ainda — aplicar a primeira versão antes de iniciar',
        comandos: statusLine(projectId)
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

    async rodar_comando(params) {
      const comando = String(params?.comando ?? '').trim()
      // Allowlist de diagnóstico, sem shell: escrita impossível por
      // construção (nada de interpretador/redirecionamento/cadeia).
      const parsed = parseDiagnosticCommand(comando)
      if (parsed.error) return parsed.error
      // Pasta decidida ANTES de confirmar: o selo do cartão mostra
      // exatamente onde o comando vai rodar.
      const settings = deploy.getProjectDeploySettings(projectId)
      const isolada = settings.productionMode && deploy.hasDeployment(projectId)
      const cwd = isolada ? deploy.currentSnapshotDir(projectId) : project.directory
      // Argumento-caminho só dentro do projeto, pelo caminho real
      // (symlink pra fora é recusado) e reescrito pro caminho real.
      const args = [...parsed.args]
      for (const i of parsed.pathArgs) {
        try {
          args[i] = resolveInside(cwd, args[i])
        } catch (err) {
          return err.message
        }
      }
      const approved = await ctx.requestConfirm({
        comando: [parsed.file, ...args].join(' '),
        titulo: 'O Boby quer rodar este comando:',
        pasta: pastaInfo(project, isolada ? 'isolada' : 'original')
      })
      if (!approved) return 'O usuário NÃO aprovou esse comando. Não rode de novo sem ele pedir.'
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
      const root = rootFor(project, params?.onde)
      const sub = params?.pasta ? resolveInside(root, params.pasta) : root
      const files = await walkFiles(sub)
      return json({ onde: params?.onde === 'isolado' ? 'isolado' : 'original', total: files.length, arquivos: files })
    },

    async ler_arquivo(params) {
      const root = rootFor(project, params?.onde)
      const resolved = resolveInside(root, params?.caminho)
      // Segredo pelo caminho REAL: symlink com nome inocente apontando
      // pra .env dentro do projeto também é recusado.
      const relative = path.relative(resolveInside(root, '.'), resolved)
      if (isSecretPath(relative) || isSecretPath(String(params?.caminho ?? ''))) return 'Arquivo de segredo — não leio nem mostro esse tipo de arquivo.'
      const stat = await fs.stat(resolved)
      if (!stat.isFile()) return 'Isso é uma pasta, não um arquivo. Usa listar_arquivos.'
      if (stat.size > MAX_FILE_BYTES * 4) return `Arquivo grande demais (${stat.size} bytes). Pede um trecho ou outro arquivo.`
      const content = await fs.readFile(resolved, 'utf8')
      if (content.includes('\0')) return 'Arquivo binário — não dá pra ler como texto.'
      return truncateText(content, MAX_FILE_BYTES)
    },

    async buscar_texto(params) {
      const termo = String(params?.termo ?? '').trim()
      if (!termo) return 'Faltou o termo de busca.'
      const root = rootFor(project, params?.onde)
      const files = await walkFiles(root, { maxFiles: 600 })
      const hits = []
      for (const relative of files) {
        if (hits.length >= 40 || isSecretPath(relative)) continue
        let full
        try {
          // Realpath por arquivo: walk já pula symlink, mas a corrida
          // validação/leitura não pode abrir caminho pra fora.
          full = resolveInside(root, relative)
          const stat = await fs.stat(full)
          if (stat.size > 262144) continue
          const lines = (await fs.readFile(full, 'utf8')).split('\n')
          lines.forEach((line, i) => {
            if (hits.length < 40 && line.toLowerCase().includes(termo.toLowerCase())) {
              hits.push(`${relative}:${i + 1}: ${line.trim().slice(0, 200)}`)
            }
          })
        } catch { /* binário/ilegível */ }
      }
      return hits.length ? truncateText(hits.join('\n')) : `Nada encontrado para "${termo}".`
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
      const db = openReadonlyDb(project, params?.onde, params?.banco)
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
      const db = openReadonlyDb(project, params?.onde, params?.banco)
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
        versoesAnteriores: (await deploy.listHistory(projectId)).map((h) => ({ id: h.id, aplicadaEm: h.deployedAt }))
      })
    },

    async aplicar_alteracoes() {
      const approved = await ctx.requestConfirm({
        comando: 'Aplicar alterações da pasta original na cópia isolada (deploy). O banco de produção é preservado — aplicar nunca substitui os dados gravados em produção.',
        titulo: 'O Boby quer aplicar as alterações:',
        origem: pastaInfo(project, 'original'),
        pasta: pastaInfo(project, 'isolada')
      })
      if (!approved) return 'O usuário NÃO aprovou aplicar. Não insista.'
      const result = await deploy.deploy(projectId, {
        listProjectCommandStatuses: () => listCommands(projectId).map((c) => processManager.status(c.id).status)
      })
      return `Alterações aplicadas na cópia isolada. ${json(result ?? {})}`
    },

    async voltar_versao(params) {
      const approved = await ctx.requestConfirm({
        comando: `Voltar a cópia isolada pra versão anterior${params?.snapshotId ? ` (${params.snapshotId})` : ''} (rollback)`,
        titulo: 'O Boby quer voltar a versão:',
        pasta: pastaInfo(project, 'isolada')
      })
      if (!approved) return 'O usuário NÃO aprovou o rollback. Não insista.'
      const result = await deploy.rollback(projectId, params?.snapshotId ?? null, {
        listProjectCommandStatuses: () => listCommands(projectId).map((c) => processManager.status(c.id).status)
      })
      return `Voltei pra versão anterior. ${json(result ?? {})}`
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
      const root = rootFor(project, params?.onde)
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

    async editar_package_json(params) {
      // Pasta vigente, igual ao rodar_comando: produção com cópia
      // edita o package.json da cópia isolada; senão, o da original.
      // O selo do cartão mostra exatamente onde vai escrever.
      const settings = deploy.getProjectDeploySettings(projectId)
      const isolada = settings.productionMode && deploy.hasDeployment(projectId)
      const rootDir = isolada ? deploy.currentSnapshotDir(projectId) : project.directory
      const result = await applyPackageJsonEdit({
        rootDir,
        edicoes: params?.edicoes,
        backupDir: ctx.backupDir,
        confirm: (diff) => ctx.requestConfirm({
          comando: `package.json (${isolada ? 'cópia isolada' : 'pasta original'})\n${diffTexto(diff)}`,
          titulo: 'O Boby quer editar o package.json, linha a linha:',
          pasta: pastaInfo(project, isolada ? 'isolada' : 'original'),
          diff
        })
      })
      if (!result.aplicado) return 'O usuário NÃO aprovou a edição do package.json. Não insista nem tente de outro jeito.'
      return `package.json editado (${result.diff.length} linha(s)) na ${isolada ? 'cópia isolada (produção)' : 'pasta original (desenvolvimento)'}. Backup do anterior em ${result.backupPath}. Se o servidor está rodando, pode precisar reiniciar pra valer.`
    },

    async resumir_projeto() {
      const settings = deploy.getProjectDeploySettings(projectId)
      const files = await walkFiles(project.directory)
      const roots = rootsFor(project)
      return json({
        projeto: project.name,
        pasta: project.directory,
        tecnologia: project.tech,
        porta: project.port,
        modoIsolado: settings.productionMode,
        copiaAplicadaEm: settings.lastDeployedAt,
        comandos: statusLine(projectId),
        totalArquivos: files.length,
        arquivosPrincipais: files.filter((f) => !f.includes('/')).slice(0, 30),
        bancosOriginal: flattenDataTree(await scanDataFiles(roots.original), roots.original),
        temCopiaIsolada: Boolean(roots.isolado)
      })
    }
  }
  if (readOnly) for (const name of ACTION_TOOLS) delete tools[name]
  return tools
}

export const TOOL_DOCS = `
Ferramentas (use marcadores, um por linha, JSON como parâmetro quando houver):
- [[!consultar_manual:{"topico":"produção"}]] — resumo enxuto de um tópico do manual (ambiente, produção, aplicar, rollback, limites, comandos, banco-json, bloqueio-facial)
- [[!pesquisar_manual:{"palavra":"rollback"}]] — só trechos do manual que falam da palavra
- [[!estado_projeto]] — nome, pasta, modo isolado e estado de cada comando
- [[!ver_modo_isolado]] — se está no modo isolado, cópia aplicada e pendências
- [[!ativar_modo_isolado]] / [[!desativar_modo_isolado]]
- [[!recursos]] — RAM e CPU do projeto, CPU/RAM/rede do sistema
- [[!iniciar_servidor]] / [[!parar_servidor]] / [[!reiniciar_servidor]] — comando principal; ou {"comandoId": 3} pra um específico
- [[!logs_servidor]] — últimas linhas de saída do servidor
- [[!rodar_comando:{"comando":"ls -la"}]] — SÓ diagnóstico da lista (ls, pwd, df -h, free -h, ps, ss, git status/log/diff --stat, npm ls, node -v…), sem shell; o usuário confirma antes na tela
- [[!listar_arquivos:{"onde":"original"}]] — onde: "original" ou "isolado"; aceita "pasta"
- [[!ler_arquivo:{"caminho":"package.json","onde":"original"}]]
- [[!buscar_texto:{"termo":"porta","onde":"original"}]]
- [[!listar_bancos]] — bancos/JSON da pasta original e da cópia isolada
- [[!tabelas_banco:{"onde":"isolado","banco":"dados.db"}]]
- [[!ultimo_erro]] — linhas de erro recentes + estado (pra explicar o que quebrou)
- [[!pendencias_aplicar]] — tem alteração esperando aplicar? pastas extras (../siteweb) e sugestões? versões anteriores?
- [[!aplicar_alteracoes]] — aplica na cópia isolada; usuário confirma na tela
- [[!voltar_versao]] — rollback da cópia; usuário confirma na tela
- [[!porta_uptime]] — porta, no ar desde quando, responde HTTP?
- [[!baixar_banco:{"onde":"isolado","banco":"dados.db"}]] / [[!baixar_copia_isolada]]
- [[!resumir_projeto]] — resumo geral do projeto
- [[!editar_package_json:{"edicoes":[{"linha":5,"novoTexto":"  \"start\": \"node server.js\","}]}]] — ÚNICA escrita: package.json da pasta vigente, por linha (troca; "novoTexto":null apaga; {"inserirApos":5,"novoTexto":"..."} insere), nunca o arquivo inteiro; usuário confirma vendo o diff. Lê o arquivo antes pra acertar o número da linha
- [[!consultar_banco:{"onde":"original","banco":"dados.db","sql":"SELECT * FROM usuarios LIMIT 10"}]] — SOMENTE leitura
`.trim()
