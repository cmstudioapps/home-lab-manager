// Detecta editores de código instalados (Zed, VS Code, VSCodium) e abre
// uma pasta neles. Spawn detached, sem shell: o caminho vai como
// argumento, nunca concatenado numa string de comando.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

const CANDIDATES = [
  { id: 'zed', label: 'Zed', commands: ['zed'] },
  { id: 'code', label: 'VS Code', commands: ['code'] },
  { id: 'codium', label: 'VSCodium', commands: ['codium'] }
]

function searchDirs() {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  // App lançado pelo menu pode vir com PATH enxuto; ~/.local/bin é onde
  // Zed/VS Code costumam cair em instalação manual.
  dirs.push(path.join(os.homedir(), '.local', 'bin'), '/usr/local/bin')
  return [...new Set(dirs)]
}

function findExecutable(command) {
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';')
    : ['']
  for (const dir of searchDirs()) {
    for (const ext of exts) {
      const full = path.join(dir, command + ext.toLowerCase())
      try {
        fs.accessSync(full, fs.constants.X_OK)
        if (fs.statSync(full).isFile()) return full
      } catch { /* não está aqui */ }
    }
  }
  return null
}

let cache = null

/** @returns {{ id: string, label: string, commandPath: string }[]} */
export function listInstalledEditors() {
  if (cache) return cache
  cache = []
  for (const candidate of CANDIDATES) {
    for (const command of candidate.commands) {
      const commandPath = findExecutable(command)
      if (commandPath) {
        cache.push({ id: candidate.id, label: candidate.label, commandPath })
        break
      }
    }
  }
  return cache
}

export async function openInEditor(editorId, directory) {
  const editor = listInstalledEditors().find((e) => e.id === editorId)
  if (!editor) {
    throw new Error('Esse editor não foi encontrado instalado nesta máquina.')
  }
  const stat = await fs.promises.stat(directory).catch(() => null)
  if (!stat?.isDirectory()) {
    throw new Error('A pasta não existe mais no disco.')
  }
  await new Promise((resolve, reject) => {
    const child = spawn(editor.commandPath, [directory], {
      detached: true,
      stdio: 'ignore',
      shell: false
    })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
  return { editor: editor.label, opened: directory }
}
