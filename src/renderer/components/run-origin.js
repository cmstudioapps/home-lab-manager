// De onde o servidor roda, em linguagem simples e sem ambiguidade:
// pasta original (alterações valem na hora) ou cópia isolada de
// produção (alterações só entram ao aplicar). Usado no card da home,
// na Visão geral e na aba Produção — a mesma frase nos três lugares.

import { icon } from '../icons/icons.js'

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

/** Linha visual da frase: ícone + texto, cor distinta pra cópia isolada. */
export function createRunOriginLine(info, running) {
  const { text, isolated } = fraseDePasta(info, running)
  const el = document.createElement('div')
  el.className = `run-origin${isolated ? ' run-origin--isolated' : ''}`
  el.innerHTML = `${icon(isolated ? 'archiveBox' : 'folder')}<span></span>`
  el.querySelector('span').textContent = text
  return el
}
