// Projects module — Stage 2.
//
// CRUD for project definitions (persisted in SQLite), best-effort tech
// detection, and a read-only "data file finder" that walks a project
// directory looking for *.db/*.sqlite/*.sqlite3 and *.json files.
//
// IMPORTANT: every filesystem touch in this module is READ-ONLY. We
// never write into a user's registered project directory.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { getDb } from '../../core/db.js'

const STATUS_VALUES = ['stopped', 'running', 'error']

// ---------------------------------------------------------------------
// Row <-> domain mapping
// ---------------------------------------------------------------------

function rowToProject(row) {
  if (!row) return null
  return {
    id: row.id,
    name: row.name,
    directory: row.directory,
    icon: row.icon,
    color: row.color,
    tech: row.tech,
    port: row.port,
    status: row.status,
    // De onde o servidor roda (pasta original x cópia isolada): o
    // renderer mostra isso no card/Visão geral sem IPC extra.
    productionMode: Boolean(row.production_mode),
    lastDeployedAt: row.last_deployed_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

// ---------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------

export function listProjects() {
  const db = getDb()
  const rows = db.prepare('SELECT * FROM projects ORDER BY created_at ASC').all()
  return rows.map(rowToProject)
}

export function getProject(id) {
  const db = getDb()
  const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
  if (!row) throw new Error(`Project ${id} not found`)
  return rowToProject(row)
}

/**
 * Validates that `directory` exists on disk and is actually a directory.
 * Read-only check — never creates or modifies anything.
 * @param {string} directory
 */
async function assertDirectoryExists(directory) {
  let stat
  try {
    stat = await fs.stat(directory)
  } catch {
    throw new Error(`Directory does not exist: ${directory}`)
  }
  if (!stat.isDirectory()) {
    throw new Error(`Not a directory: ${directory}`)
  }
}

/**
 * @param {{ name: string, directory: string, icon?: string|null, color?: string|null,
 *           tech?: string|null, port?: number|null, status?: string }} input
 */
export async function createProject(input) {
  const directory = path.resolve(input.directory)
  await assertDirectoryExists(directory)

  const db = getDb()
  const existing = db.prepare('SELECT id FROM projects WHERE directory = ?').get(directory)
  if (existing) {
    throw new Error(`A project is already registered for this directory: ${directory}`)
  }

  const status = input.status && STATUS_VALUES.includes(input.status) ? input.status : 'stopped'

  try {
    // Projeto novo já nasce em modo produção (production_mode = 1):
    // importar/criar não pede clique extra pra proteger o servidor.
    // Nasce SEM cópia aplicada — iniciar antes de aplicar a primeira
    // versão é recusado com orientação (deploy/resolveEffectiveCwd),
    // e a frase de origem no card/Produção diz isso. Só o INSERT
    // muda: o DEFAULT da coluna e projetos existentes ficam como estão.
    const result = db
      .prepare(
        `INSERT INTO projects (name, directory, icon, color, tech, port, status, production_mode)
         VALUES (@name, @directory, @icon, @color, @tech, @port, @status, 1)`
      )
      .run({
        name: input.name,
        directory,
        icon: input.icon ?? null,
        color: input.color ?? null,
        tech: input.tech ?? null,
        port: input.port ?? null,
        status
      })
    return getProject(result.lastInsertRowid)
  } catch (err) {
    if (String(err.message).includes('UNIQUE constraint failed')) {
      throw new Error(`A project is already registered for this directory: ${directory}`)
    }
    throw err
  }
}

/**
 * @param {number} id
 * @param {Partial<{ name: string, icon: string|null, color: string|null,
 *                    tech: string|null, port: number|null, status: string }>} patch
 */
export async function updateProject(id, patch) {
  const db = getDb()
  const current = db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
  if (!current) throw new Error(`Project ${id} not found`)

  if (patch.status !== undefined && !STATUS_VALUES.includes(patch.status)) {
    throw new Error(`Invalid status "${patch.status}"`)
  }

  const next = {
    name: patch.name !== undefined ? patch.name : current.name,
    icon: patch.icon !== undefined ? patch.icon : current.icon,
    color: patch.color !== undefined ? patch.color : current.color,
    tech: patch.tech !== undefined ? patch.tech : current.tech,
    port: patch.port !== undefined ? patch.port : current.port,
    status: patch.status !== undefined ? patch.status : current.status
  }

  db.prepare(
    `UPDATE projects
     SET name = @name, icon = @icon, color = @color, tech = @tech, port = @port,
         status = @status, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = @id`
  ).run({ ...next, id })

  return getProject(id)
}

export function deleteProject(id) {
  const db = getDb()
  const result = db.prepare('DELETE FROM projects WHERE id = ?').run(id)
  if (result.changes === 0) {
    throw new Error(`Project ${id} not found`)
  }
  return { id }
}

// ---------------------------------------------------------------------
// Tech detection (best-effort, read-only)
// ---------------------------------------------------------------------

const MARKER_FILES = [
  { file: 'package.json', tech: 'Node.js' },
  { file: 'requirements.txt', tech: 'Python' },
  { file: 'pyproject.toml', tech: 'Python' },
  { file: 'go.mod', tech: 'Go' },
  { file: 'Cargo.toml', tech: 'Rust' },
  { file: 'composer.json', tech: 'PHP' },
  { file: 'Gemfile', tech: 'Ruby' },
  { file: 'Dockerfile', tech: 'Docker' }
]

async function readJsonIfExists(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf-8')
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/**
 * Best-effort stack detection by probing well-known marker files in the
 * project root. Pure read-only — never writes to the inspected files.
 * @param {string} directory
 * @returns {Promise<{ tech: string|null, suggestedName: string|null, suggestedPort: number|null }>}
 */
export async function detectTech(directory) {
  const resolved = path.resolve(directory)
  await assertDirectoryExists(resolved)

  let tech = null
  let suggestedName = null
  let suggestedPort = null

  for (const marker of MARKER_FILES) {
    const markerPath = path.join(resolved, marker.file)
    try {
      await fs.access(markerPath)
    } catch {
      continue
    }
    tech = marker.tech
    if (marker.file === 'package.json') {
      const pkg = await readJsonIfExists(markerPath)
      if (pkg) {
        if (typeof pkg.name === 'string') suggestedName = pkg.name
        // Best-effort: look for a literal "PORT=<number>" in any npm
        // script string. Deliberately shallow — we never execute or
        // parse real JS here.
        const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}
        for (const scriptBody of Object.values(scripts)) {
          if (typeof scriptBody !== 'string') continue
          const match = scriptBody.match(/PORT\s*=\s*(\d{2,5})/)
          if (match) {
            suggestedPort = Number(match[1])
            break
          }
        }
      }
    }
    // First match wins; marker order above is a reasonable priority.
    break
  }

  if (!suggestedName) {
    suggestedName = path.basename(resolved)
  }

  return { tech, suggestedName, suggestedPort }
}

// ---------------------------------------------------------------------
// Data file scanner (read-only: SQLite-family + JSON files)
// ---------------------------------------------------------------------

const SKIP_DIR_NAMES = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.cache', 'vendor'])
const DB_EXTENSIONS = new Set(['.db', '.sqlite', '.sqlite3'])
const JSON_EXTENSIONS = new Set(['.json'])
const MAX_DEPTH = 8
const MAX_ENTRIES = 5000

function isDotFolder(name) {
  return name.startsWith('.')
}

/**
 * Maps a file extension to its data-file `kind`, or null if the file
 * isn't one we track (source code and everything else is ignored).
 * @param {string} ext - lowercased extension including the leading dot
 * @returns {'sqlite'|'json'|null}
 */
function kindForExtension(ext) {
  if (DB_EXTENSIONS.has(ext)) return 'sqlite'
  if (JSON_EXTENSIONS.has(ext)) return 'json'
  return null
}

/**
 * Recursively walks `dir` looking only for SQLite-family files
 * (*.db/*.sqlite/*.sqlite3) and *.json files. Returns a pruned tree
 * containing only folders that lead to a matching file, plus the file
 * nodes themselves (tagged with `kind`) — every other file/folder is
 * ignored entirely. Read-only: no file is opened, moved, or altered;
 * JSON contents are never parsed here, only stat'd.
 *
 * @param {string} dir - absolute directory to scan
 * @param {{ depth?: number, budget?: { count: number } }} [ctx]
 * @returns {Promise<{ type: 'folder', name: string, path: string, children: any[] } | null>}
 */
async function walkForDataFiles(dir, ctx = {}) {
  const depth = ctx.depth ?? 0
  const budget = ctx.budget ?? { count: 0 }

  if (depth > MAX_DEPTH || budget.count > MAX_ENTRIES) return null

  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return null
  }

  const children = []

  for (const entry of entries) {
    if (budget.count > MAX_ENTRIES) break
    budget.count += 1

    if (entry.isDirectory()) {
      if (SKIP_DIR_NAMES.has(entry.name) || isDotFolder(entry.name)) continue
      const childPath = path.join(dir, entry.name)
      const subtree = await walkForDataFiles(childPath, { depth: depth + 1, budget })
      if (subtree) children.push(subtree)
      continue
    }

    if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase()
      const kind = kindForExtension(ext)
      if (!kind) continue
      const filePath = path.join(dir, entry.name)
      try {
        const stat = await fs.stat(filePath)
        children.push({
          type: 'file',
          kind,
          name: entry.name,
          path: filePath,
          size: stat.size,
          mtime: stat.mtime.toISOString()
        })
      } catch {
        // Unreadable file (permissions, race) — skip silently.
      }
    }
  }

  if (children.length === 0) return null

  return {
    type: 'folder',
    name: path.basename(dir) || dir,
    path: dir,
    children
  }
}

/**
 * Scans a project directory for SQLite-family database files and JSON
 * files, pruning any branch of the tree that doesn't lead to one.
 * Read-only; the budget above still bounds traversal even for
 * directories with thousands of matching files.
 * @param {string} directory
 */
export async function scanDataFiles(directory) {
  const resolved = path.resolve(directory)
  await assertDirectoryExists(resolved)
  const tree = await walkForDataFiles(resolved, { depth: 0, budget: { count: 0 } })
  return tree ?? { type: 'folder', name: path.basename(resolved), path: resolved, children: [] }
}

// Backward-compatible alias in case anything else still references the
// original DB-only scanner name.
export const scanDatabases = scanDataFiles

export function projectDirectoryById(id) {
  const db = getDb()
  const row = db.prepare('SELECT directory FROM projects WHERE id = ?').get(id)
  if (!row) throw new Error(`Project ${id} not found`)
  return row.directory
}
