// Renders the read-only tree returned by api.projects.scanDataFiles:
// only folders that lead to a .db/.sqlite/.sqlite3 or .json file, plus
// the file nodes themselves (tagged by `kind`). Clicking a file OPENS
// it in the embedded explorer for that kind — a .db/.sqlite/.sqlite3
// opens in the "Bancos de dados" tab's SQLite explorer, a .json opens
// in the "Arquivos JSON" tab's editor (see onOpenFile, wired by
// project-detail-view.js to switchTab). This is in-app navigation, NOT
// "reveal in file manager" — the row makes that explicit via an "Abrir"
// affordance + a kind-specific hover hint instead of a vague tooltip.

import { icon } from '../icons/icons.js'
import { showToast } from './toast.js'

const KIND_ICON = { sqlite: 'sqlite', json: 'json' }
const KIND_LABEL = { sqlite: 'DB', json: 'JSON' }
const KIND_OPEN_HINT = {
  sqlite: 'Abrir no explorador SQLite',
  json: 'Abrir no editor JSON'
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatDate(iso) {
  try {
    return new Date(iso).toLocaleString('pt-BR')
  } catch {
    return iso
  }
}

/**
 * @param {{ type:'folder', name:string, path:string, children:any[] }} node
 * @param {(filePath:string) => void} onOpenFile
 * @param {number} depth
 * @returns {HTMLElement}
 */
function countFiles(node) {
  let total = 0
  for (const child of node.children || []) {
    total += child.type === 'folder' ? countFiles(child) : 1
  }
  return total
}

function renderFolderNode(node, onOpenFile, depth) {
  const wrap = document.createElement('div')
  wrap.className = 'db-tree__node'

  const row = document.createElement('button')
  row.type = 'button'
  row.className = 'db-tree__row db-tree__row--folder'

  const chevron = document.createElement('span')
  chevron.className = 'db-tree__chevron'
  chevron.innerHTML = icon('chevronDown')
  row.appendChild(chevron)

  const folderIcon = document.createElement('span')
  folderIcon.className = 'db-tree__icon'
  folderIcon.innerHTML = icon('folder')
  row.appendChild(folderIcon)

  const name = document.createElement('span')
  name.className = 'db-tree__name'
  name.textContent = node.name
  name.title = node.path
  row.appendChild(name)

  const count = document.createElement('span')
  count.className = 'db-tree__count'
  const total = countFiles(node)
  count.textContent = total === 1 ? '1 arquivo' : `${total} arquivos`
  row.appendChild(count)

  wrap.appendChild(row)

  const childrenWrap = document.createElement('div')
  childrenWrap.className = 'db-tree__children'
  for (const child of node.children) {
    childrenWrap.appendChild(
      child.type === 'folder'
        ? renderFolderNode(child, onOpenFile, depth + 1)
        : renderFileNode(child, onOpenFile)
    )
  }
  wrap.appendChild(childrenWrap)

  let expanded = true
  row.addEventListener('click', () => {
    expanded = !expanded
    childrenWrap.style.display = expanded ? '' : 'none'
    chevron.innerHTML = icon(expanded ? 'chevronDown' : 'chevronRight')
  })

  return wrap
}

/**
 * @param {{ type:'file', kind:'sqlite'|'json', name:string, path:string, size:number, mtime:string }} node
 * @param {(filePath:string) => void} onOpenFile
 */
function renderFileNode(node, onOpenFile) {
  const openHint = KIND_OPEN_HINT[node.kind] ?? 'Abrir'

  const row = document.createElement('button')
  row.type = 'button'
  row.className = 'db-tree__row db-tree__row--file'
  row.title = `${node.path}\n${openHint}`

  const spacer = document.createElement('span')
  spacer.className = 'db-tree__chevron'
  row.appendChild(spacer)

  const fileIcon = document.createElement('span')
  fileIcon.className = 'db-tree__icon'
  fileIcon.innerHTML = icon(KIND_ICON[node.kind] ?? 'database')
  row.appendChild(fileIcon)

  const name = document.createElement('span')
  name.className = 'db-tree__name'
  name.textContent = node.name
  row.appendChild(name)

  const kindTag = document.createElement('span')
  kindTag.className = `db-tree__kind db-tree__kind--${node.kind}`
  kindTag.textContent = KIND_LABEL[node.kind] ?? node.kind
  row.appendChild(kindTag)

  const meta = document.createElement('span')
  meta.className = 'db-tree__meta'
  meta.textContent = `${formatBytes(node.size)} · ${formatDate(node.mtime)}`
  row.appendChild(meta)

  const openAction = document.createElement('span')
  openAction.className = 'db-tree__open-action'
  openAction.innerHTML = `${icon('chevronRight')}<span>${openHint}</span>`
  row.appendChild(openAction)

  row.addEventListener('click', () => onOpenFile(node.path))

  // Baixar cópia do arquivo (banco/JSON) — botão irmão da linha, porque
  // botão dentro de botão é inválido e o clique não pode abrir o arquivo.
  const wrap = document.createElement('div')
  wrap.className = 'db-tree__file-wrap'
  const downloadBtn = document.createElement('button')
  downloadBtn.type = 'button'
  downloadBtn.className = 'icon-btn db-tree__download'
  downloadBtn.innerHTML = icon('download')
  downloadBtn.title = `Baixar cópia de ${node.name}`
  downloadBtn.setAttribute('aria-label', `Baixar cópia de ${node.name}`)
  downloadBtn.addEventListener('click', async (e) => {
    e.stopPropagation()
    if (downloadBtn.disabled) return
    downloadBtn.disabled = true
    try {
      const result = await window.api.projects.downloadDataFile(node.path)
      if (!result.canceled) {
        showToast({ title: 'Arquivo baixado', text: result.destPath })
      }
    } catch (err) {
      showToast({ title: 'Não foi possível baixar', text: err?.message || 'Tente novamente.', variant: 'warn' })
    } finally {
      downloadBtn.disabled = false
    }
  })
  wrap.append(row, downloadBtn)
  return wrap
}

/**
 * @param {{ tree: { type:'folder', name:string, path:string, children:any[] }, onOpenFile: (filePath:string) => void }} options
 * @returns {HTMLElement}
 */
export function createDbTree({ tree, onOpenFile }) {
  const container = document.createElement('div')
  container.className = 'db-tree'

  if (!tree.children || tree.children.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'db-tree-empty'
    empty.textContent = 'Nenhum arquivo .db, .sqlite, .sqlite3 ou .json encontrado neste projeto.'
    container.appendChild(empty)
    return container
  }

  for (const child of tree.children) {
    container.appendChild(
      child.type === 'folder' ? renderFolderNode(child, onOpenFile, 0) : renderFileNode(child, onOpenFile)
    )
  }

  return container
}
