// De onde o servidor roda, em linguagem simples e sem ambiguidade:
// pasta original (alterações valem na hora) ou cópia isolada de
// produção (alterações só entram ao aplicar). Usado no card da home,
// na Visão geral e na aba Produção — a mesma frase nos três lugares.

import { icon } from '../icons/icons.js'
import { confirmAction } from './confirm-dialog.js'

function dataCurta(iso) {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}

/**
 * @param {{ productionMode?: boolean, lastDeployedAt?: string|null, hasDeployment?: boolean }} info
 * @param {boolean} running algum comando do projeto está no ar
 * @returns {{ text: string, isolated: boolean }}
 */
export function fraseDePasta(info, running) {
  const isolated = Boolean(info?.productionMode)
  const quando = dataCurta(info?.lastDeployedAt)
  const temCopia = info?.hasDeployment ?? Boolean(info?.lastDeployedAt)
  if (isolated && !temCopia) {
    return {
      isolated,
      text: running
        ? 'Modo produção ligado, mas nada aplicado ainda'
        : 'Parado — modo produção ligado, mas nada aplicado ainda. Aplique antes de iniciar.'
    }
  }
  if (running) {
    return {
      isolated,
      text: isolated
        ? `Rodando da cópia isolada${quando ? ` de ${quando}` : ''} — alterações na pasta só entram ao aplicar`
        : 'Rodando da pasta original — alterações valem na hora'
    }
  }
  return {
    isolated,
    text: isolated
      ? `Parado — ao iniciar, roda da cópia isolada${quando ? ` de ${quando}` : ''}`
      : 'Parado — ao iniciar, roda da pasta original'
  }
}

/**
 * Frase de status da aba Produção conforme o estado REAL: "no ar" só
 * se algo está rodando, e da pasta que vale de verdade (produção
 * desligado roda da original mesmo com cópia guardada). Antes era
 * "No ar com a versão de…" fixo, mesmo parado/desligado.
 * @param {{ productionMode?: boolean, lastDeployedAt?: string|null, hasDeployment?: boolean }} info
 * @param {{ pending?: boolean, reason?: string }|null} pending
 * @param {boolean} running
 * @param {(iso: string|null) => string} formatDateTime
 */
export function fraseStatusProducao(info, pending, running, formatDateTime) {
  if (!info?.hasDeployment) {
    return info?.productionMode
      ? 'Modo produção ligado, mas nada aplicado ainda. Clique em "Aplicar primeira versão" antes de iniciar o servidor.'
      : 'Modo produção desligado: os comandos rodam direto da pasta original. Nada aplicado ainda — aplicar congela a primeira versão na cópia isolada.'
  }
  const quando = formatDateTime(info.lastDeployedAt)
  const base = running
    ? info.productionMode
      ? `No ar da cópia isolada de ${quando}.`
      : `No ar da pasta original (modo produção desligado). Cópia isolada de ${quando} guardada.`
    : info.productionMode
      ? `Parado — ao iniciar, roda da cópia isolada de ${quando}.`
      : `Parado — ao iniciar, roda da pasta original (modo produção desligado). Cópia isolada de ${quando} guardada.`
  if (pending?.reason === 'extra-folders-changed') {
    return `${base} Mas as pastas extras mudaram desde o último aplicar. Clique em "Aplicar alterações" pra cópia voltar a ser réplica completa.`
  }
  if (pending?.reason === 'copy-filter-outdated') {
    return `${base} Mas essa cópia foi feita com um filtro antigo que podia tirar arquivos das dependências (node_modules) e JSON de configuração (.cm-tunnel.json). Clique em "Aplicar alterações" pra recopiar completa.`
  }
  if (pending?.pending) {
    return `${base} Há alterações na pasta original ainda não aplicadas.`
  }
  return `${base} Nenhuma alteração pendente.`
}

/** Caminho resumido pra caber no selo: ~ no lugar da home, cauda se longo. */
export function caminhoResumido(caminho) {
  if (!caminho) return ''
  let curto = String(caminho).replace(/^\/home\/[^/]+/, '~').replace(/^\/Users\/[^/]+/, '~')
  const partes = curto.split('/').filter(Boolean)
  if (curto.length > 42 && partes.length > 3) curto = `…/${partes.slice(-3).join('/')}`
  return curto
}

/**
 * Selo de pasta: cor + ícone + texto, sem depender só da cor.
 * Cópia isolada é PRODUÇÃO no Home Lab: vermelho de alerta + caixa,
 * permissão ali tem que gritar. Pasta original é desenvolvimento:
 * azul calmo + pasta.
 * @param {{ tipo: 'isolada'|'original', caminho?: string }} pasta
 */
export function createFolderBadge(pasta) {
  const isolada = pasta?.tipo === 'isolada'
  const el = document.createElement('span')
  el.className = `folder-badge folder-badge--${isolada ? 'isolated' : 'original'}`
  if (pasta?.caminho) el.title = pasta.caminho
  el.innerHTML = `${icon(isolada ? 'archiveBox' : 'folder')}<strong></strong><span class="folder-badge__path"></span>`
  el.querySelector('strong').textContent = isolada ? 'Produção (cópia isolada)' : 'Desenvolvimento (pasta original)'
  el.querySelector('.folder-badge__path').textContent = caminhoResumido(pasta?.caminho)
  return el
}

/**
 * Em qual pasta a aba Terminal do projeto abre — mesma regra do botão
 * do editor (decisão do Caio): servidor rodando manda (rodando na
 * cópia isolada abre nela, rodando na original abre nela); parado
 * pergunta qual, e a cópia só entra na pergunta se existir. Sem cópia
 * não há o que perguntar: abre na original.
 * @param {{ productionMode?: boolean, hasDeployment?: boolean }} info
 * @param {boolean} running algum comando do projeto está no ar
 * @returns {{ acao: 'abrir', tipo: 'isolada'|'original' } | { acao: 'perguntar' }}
 */
export function decidirPastaTerminal(info, running, statuses) {
  const temCopia = Boolean(info?.hasDeployment)
  if (running) {
    // Cwd real do processo no ar manda: ligar/desligar produção com
    // servidor rodando não muda de onde ele roda até reiniciar.
    const cwds = (statuses || [])
      .filter((st) => st.status === 'running' || st.status === 'starting')
      .map((st) => st.cwd)
      .filter(Boolean)
    if (cwds.length && info?.snapshotDir) {
      const snap = info.snapshotDir.replace(/\/$/, '')
      if (cwds.some((c) => c === snap || c.startsWith(snap + '/'))) return { acao: 'abrir', tipo: 'isolada' }
      return { acao: 'abrir', tipo: 'original' }
    }
    return { acao: 'abrir', tipo: info?.productionMode && temCopia ? 'isolada' : 'original' }
  }
  if (temCopia) return { acao: 'perguntar' }
  return { acao: 'abrir', tipo: 'original' }
}

/** Linha visual da frase: ícone + texto, cor distinta pra cópia isolada. */
export function createRunOriginLine(info, running) {
  const { text, isolated } = fraseDePasta(info, running)
  const el = document.createElement('div')
  el.className = `run-origin${isolated ? ' run-origin--isolated' : ''}`
  el.innerHTML = `${icon(isolated ? 'archiveBox' : 'folder')}<span></span>`
  el.querySelector('span').textContent = text
  return el
}

/**
 * Qual pasta abrir no gerenciador de arquivos — mesma regra do
 * editor/terminal: rodando manda, parado com cópia pergunta, sem
 * cópia abre a original. Antes "Abrir pasta" abria sempre a
 * original, mesmo com produção rodando na cópia isolada.
 * @param {{ id: number, directory: string }} project
 * @returns {Promise<{ caminho: string, tipo: 'isolada'|'original' }|null>}
 */
export async function escolherPastaDoProjeto(project) {
  let info = null
  let running = false
  let statuses = []
  try {
    const [deployInfo, cmds, sts] = await Promise.all([
      window.api.deploy.getInfo(project.id),
      window.api.commands.list(project.id),
      window.api.processes.listStatuses()
    ])
    info = deployInfo
    statuses = sts
    const ids = new Set(cmds.map((c) => c.id))
    running = statuses.some(
      (st) => ids.has(st.commandId) && (st.status === 'running' || st.status === 'starting')
    )
  } catch { /* sem estado, abre a original como antes */ }
  const decisao = decidirPastaTerminal(info, running, statuses)
  if (decisao.acao === 'perguntar' && info?.snapshotDir) {
    const resposta = await confirmAction({
      title: 'Abrir qual pasta?',
      message:
        'O servidor está parado. Produção é a cópia isolada, onde o servidor grava de verdade. Desenvolvimento é a pasta original.',
      confirmLabel: 'Produção (cópia isolada)',
      extraLabel: 'Desenvolvimento (pasta original)',
      cancelLabel: 'Cancelar'
    })
    if (!resposta) return null
    return resposta === 'extra'
      ? { caminho: project.directory, tipo: 'original' }
      : { caminho: info.snapshotDir, tipo: 'isolada' }
  }
  return decisao.tipo === 'isolada' && info?.snapshotDir
    ? { caminho: info.snapshotDir, tipo: 'isolada' }
    : { caminho: project.directory, tipo: 'original' }
}
