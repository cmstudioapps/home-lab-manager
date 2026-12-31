// Actions module — Stage 6.
//
// CRUD for user-configured "action" buttons (`actions` table): start
// server, restart, backup, clear temp, run tests, or any custom script.
// `project_id` NULL means a global "Quick Action" reachable without
// opening a project.
//
// Same invariant as modules/projects/commands-service.js: `command` +
// `args` are always stored separately (args as a JSON array of strings)
// so runner.js can spawn via child_process.spawn with shell:false —
// never a concatenated shell string. This module only ever reads/writes
// SQLite rows; it never spawns anything itself.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { getDb } from '../../core/db.js'
import { parseArgsJson, parseEnvJson } from '../../core/json-fields.js'

function rowToAction(row) {
  if (!row) return null
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    icon: row.icon,
    description: row.description,
    command: row.command,
    args: parseArgsJson(row.args),
    cwd: row.cwd,
    projectDirectory: row.project_directory ?? null,
    env: parseEnvJson(row.env),
    confirm: Boolean(row.confirm),
    showOutput: Boolean(row.show_output),
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function assertProjectExists(db, projectId) {
  const row = db.prepare('SELECT id, directory FROM projects WHERE id = ?').get(projectId)
  if (!row) throw new Error(`Project ${projectId} not found`)
  return row
}

/**
 * Validates that `cwd` (if given) exists and is a directory. Read-only.
 * @param {string|null|undefined} cwd
 */
async function assertCwdExistsIfGiven(cwd) {
  if (cwd === undefined || cwd === null || cwd === '') return null
  const resolved = path.resolve(cwd)
  let stat
  try {
    stat = await fs.stat(resolved)
  } catch {
    throw new Error(`cwd does not exist: ${resolved}`)
  }
  if (!stat.isDirectory()) {
    throw new Error(`cwd is not a directory: ${resolved}`)
  }
  return resolved
}

function assertName(value) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('name must be a non-empty string')
  }
  return value
}

function assertCommand(value) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('command must be a non-empty string')
  }
  return value
}

function assertArgs(value) {
  if (!Array.isArray(value) || value.some((a) => typeof a !== 'string')) {
    throw new Error('args must be an array of strings')
  }
  return value
}

function assertEnv(value) {
  const env = value ?? {}
  if (typeof env !== 'object' || env === null || Array.isArray(env)) {
    throw new Error('env must be an object')
  }
  for (const [key, val] of Object.entries(env)) {
    if (typeof val !== 'string') throw new Error(`env.${key} must be a string`)
  }
  return env
}

/**
 * Lists actions, optionally scoped to a project. `projectId: null/undefined`
 * returns global Quick Actions (project_id IS NULL).
 * @param {{ projectId?: number|null }} [options]
 */
export function listActions({ projectId } = {}) {
  const db = getDb()
  if (projectId === undefined || projectId === null) {
    return db
      .prepare('SELECT a.*, NULL AS project_directory FROM actions a WHERE a.project_id IS NULL ORDER BY a.sort_order ASC, a.created_at ASC')
      .all()
      .map(rowToAction)
  }
  assertProjectExists(db, projectId)
  return db
    .prepare('SELECT a.*, p.directory AS project_directory FROM actions a LEFT JOIN projects p ON p.id = a.project_id WHERE a.project_id = ? ORDER BY a.sort_order ASC, a.created_at ASC')
    .all(projectId)
    .map(rowToAction)
}

/** Convenience alias — global Quick Actions only. */
export function listGlobalActions() {
  return listActions({ projectId: null })
}

export function getAction(id) {
  const db = getDb()
  const row = db.prepare('SELECT a.*, p.directory AS project_directory FROM actions a LEFT JOIN projects p ON p.id = a.project_id WHERE a.id = ?').get(id)
  if (!row) throw new Error(`Action ${id} not found`)
  return rowToAction(row)
}

/**
 * @param {{ projectId?: number|null, name: string, icon?: string|null,
 *           description?: string|null, command: string, args?: string[],
 *           cwd?: string|null, env?: Record<string,string>,
 *           confirm?: boolean, showOutput?: boolean, sortOrder?: number }} input
 */
export async function createAction(input) {
  const db = getDb()
  const projectId = input.projectId ?? null
  if (projectId !== null) assertProjectExists(db, projectId)
  // Sem cwd = pasta vigente do projeto (segue cópia isolada/original
  // na hora de rodar — ver origin.js). Gravar a pasta original aqui
  // congelava a ação no desenvolvimento mesmo em produção.

  const name = assertName(input.name)
  const command = assertCommand(input.command)
  const args = assertArgs(input.args ?? [])
  const env = assertEnv(input.env)
  const cwd = await assertCwdExistsIfGiven(input.cwd ?? null)

  const result = db
    .prepare(
      `INSERT INTO actions (project_id, name, icon, description, command, args, cwd, env, confirm, show_output, sort_order)
       VALUES (@projectId, @name, @icon, @description, @command, @args, @cwd, @env, @confirm, @showOutput, @sortOrder)`
    )
    .run({
      projectId,
      name,
      icon: input.icon ?? null,
      description: input.description ?? null,
      command,
      args: JSON.stringify(args),
      cwd,
      env: JSON.stringify(env),
      confirm: input.confirm ? 1 : 0,
      showOutput: input.showOutput === false ? 0 : 1,
      sortOrder: Number.isInteger(input.sortOrder) ? input.sortOrder : 0
    })

  return getAction(result.lastInsertRowid)
}

/**
 * @param {number} id
 * @param {Partial<{ name: string, icon: string|null, description: string|null,
 *                    command: string, args: string[], cwd: string|null,
 *                    env: Record<string,string>, confirm: boolean,
 *                    showOutput: boolean, sortOrder: number }>} patch
 */
export async function updateAction(id, patch) {
  const db = getDb()
  const current = db.prepare('SELECT * FROM actions WHERE id = ?').get(id)
  if (!current) throw new Error(`Action ${id} not found`)

  const next = {
    name: patch.name !== undefined ? patch.name : current.name,
    icon: patch.icon !== undefined ? patch.icon : current.icon,
    description: patch.description !== undefined ? patch.description : current.description,
    command: patch.command !== undefined ? patch.command : current.command,
    args: patch.args !== undefined ? patch.args : parseArgsJson(current.args),
    cwd: patch.cwd !== undefined ? patch.cwd : current.cwd,
    env: patch.env !== undefined ? patch.env : parseEnvJson(current.env),
    confirm: patch.confirm !== undefined ? patch.confirm : Boolean(current.confirm),
    showOutput: patch.showOutput !== undefined ? patch.showOutput : Boolean(current.show_output),
    sortOrder: patch.sortOrder !== undefined ? patch.sortOrder : current.sort_order
  }

  assertName(next.name)
  assertCommand(next.command)
  assertArgs(next.args)
  assertEnv(next.env)
  const cwd = await assertCwdExistsIfGiven(next.cwd)

  db.prepare(
    `UPDATE actions
     SET name = @name, icon = @icon, description = @description, command = @command,
         args = @args, cwd = @cwd, env = @env, confirm = @confirm, show_output = @showOutput,
         sort_order = @sortOrder, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = @id`
  ).run({
    id,
    name: next.name,
    icon: next.icon,
    description: next.description,
    command: next.command,
    args: JSON.stringify(next.args),
    cwd,
    env: JSON.stringify(next.env),
    confirm: next.confirm ? 1 : 0,
    showOutput: next.showOutput ? 1 : 0,
    sortOrder: next.sortOrder
  })

  return getAction(id)
}

export function deleteAction(id) {
  const db = getDb()
  const result = db.prepare('DELETE FROM actions WHERE id = ?').run(id)
  if (result.changes === 0) {
    throw new Error(`Action ${id} not found`)
  }
  return { id }
}

/**
 * Persists a new relative ordering for a set of actions (drag-reorder).
 * Optional convenience — not required for the button to run.
 * @param {number[]} orderedIds
 */
export function reorder(orderedIds) {
  if (!Array.isArray(orderedIds) || orderedIds.some((id) => !Number.isInteger(id))) {
    throw new Error('orderedIds must be an array of integers')
  }
  const db = getDb()
  const stmt = db.prepare(
    `UPDATE actions SET sort_order = @sortOrder, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = @id`
  )
  const run = db.transaction(() => {
    orderedIds.forEach((id, index) => {
      stmt.run({ id, sortOrder: index })
    })
  })
  run()
  return orderedIds.map((id) => getAction(id))
}
