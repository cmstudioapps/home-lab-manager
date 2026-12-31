// Project commands — Stage 3.
//
// Persists user-selected runnable commands (`project_commands` table)
// for a project: either derived from a package.json script, or entered
// manually (works for non-Node projects too). Execution is Stage 4 —
// this module only ever reads/writes SQLite rows, never spawns anything
// and never touches the project's own files.
//
// `command` + `args` are always stored separately (args as a JSON array
// of strings) so a later executor can use execFile/spawn without a
// shell — no shell-string concatenation happens anywhere in this file.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { getDb } from '../../core/db.js'
import { parseArgsJson, parseEnvJson } from '../../core/json-fields.js'

function rowToCommand(row) {
  if (!row) return null
  return {
    id: row.id,
    projectId: row.project_id,
    label: row.label,
    source: row.source,
    scriptName: row.script_name,
    command: row.command,
    args: parseArgsJson(row.args),
    cwd: row.cwd,
    env: parseEnvJson(row.env),
    enabled: Boolean(row.enabled),
    healthUrl: row.health_url ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

/**
 * Validates an optional health-check URL: must be a plain http(s) URL
 * when provided. Never executed as a shell/command — only ever used by
 * processes/manager.js#healthCheck as the target of a plain HTTP GET.
 * @param {unknown} value
 */
function assertOptionalHealthUrl(value) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') throw new Error('healthUrl must be a string')
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    throw new Error(`healthUrl is not a valid URL: ${value}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('healthUrl must use http or https')
  }
  return value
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

export function listCommands(projectId) {
  const db = getDb()
  assertProjectExists(db, projectId)
  const rows = db
    .prepare('SELECT * FROM project_commands WHERE project_id = ? ORDER BY created_at ASC')
    .all(projectId)
  return rows.map(rowToCommand)
}

export function getCommand(id) {
  const db = getDb()
  const row = db.prepare('SELECT * FROM project_commands WHERE id = ?').get(id)
  if (!row) throw new Error(`Command ${id} not found`)
  return rowToCommand(row)
}

/**
 * Registers one project_commands row per requested npm script name,
 * skipping scripts already registered for this project (by script_name)
 * so re-selecting doesn't create duplicates. command=<packageManager>,
 * args=['run', scriptName] — never a shell string.
 *
 * @param {number} projectId
 * @param {string[]} scriptNames
 * @param {'npm'|'pnpm'|'yarn'} [packageManager] - resolved by the caller
 *   (via scripts.js#readPackageScripts) rather than re-detected here,
 *   keeping this function a pure persistence step. Defaults to 'npm'.
 */
export function addCommandsFromScripts(projectId, scriptNames, packageManager = 'npm') {
  const db = getDb()
  const project = assertProjectExists(db, projectId)

  if (!Array.isArray(scriptNames) || scriptNames.length === 0) {
    throw new Error('scriptNames must be a non-empty array of strings')
  }
  for (const name of scriptNames) {
    if (typeof name !== 'string' || name.length === 0) {
      throw new Error('Every script name must be a non-empty string')
    }
  }

  const existing = new Set(
    db
      .prepare(
        "SELECT script_name FROM project_commands WHERE project_id = ? AND source = 'npm-script'"
      )
      .all(projectId)
      .map((row) => row.script_name)
  )

  const insertStmt = db.prepare(
    `INSERT INTO project_commands (project_id, label, source, script_name, command, args, cwd, env)
     VALUES (@projectId, @label, 'npm-script', @scriptName, @command, @args, @cwd, @env)`
  )

  const created = []
  const run = db.transaction(() => {
    for (const scriptName of scriptNames) {
      if (existing.has(scriptName)) continue
      const result = insertStmt.run({
        projectId,
        label: scriptName,
        scriptName,
        command: packageManager,
        args: JSON.stringify(['run', scriptName]),
        cwd: project.directory,
        env: JSON.stringify({})
      })
      created.push(result.lastInsertRowid)
      existing.add(scriptName)
    }
  })
  run()

  return created.map((id) => getCommand(id))
}

/**
 * @param {number} projectId
 * @param {{ label: string, command: string, args: string[], cwd?: string|null, env?: Record<string,string>, healthUrl?: string|null }} input
 */
export async function addManualCommand(projectId, input) {
  const db = getDb()
  const project = assertProjectExists(db, projectId)

  if (typeof input.label !== 'string' || input.label.length === 0) {
    throw new Error('label must be a non-empty string')
  }
  if (typeof input.command !== 'string' || input.command.length === 0) {
    throw new Error('command must be a non-empty string')
  }
  if (!Array.isArray(input.args) || input.args.some((a) => typeof a !== 'string')) {
    throw new Error('args must be an array of strings')
  }
  const env = input.env ?? {}
  if (typeof env !== 'object' || env === null || Array.isArray(env)) {
    throw new Error('env must be an object')
  }
  for (const [key, val] of Object.entries(env)) {
    if (typeof val !== 'string') throw new Error(`env.${key} must be a string`)
  }

  const cwd = await assertCwdExistsIfGiven(input.cwd ?? project.directory)
  const healthUrl = assertOptionalHealthUrl(input.healthUrl)

  const result = db
    .prepare(
      `INSERT INTO project_commands (project_id, label, source, script_name, command, args, cwd, env, health_url)
       VALUES (@projectId, @label, 'manual', NULL, @command, @args, @cwd, @env, @healthUrl)`
    )
    .run({
      projectId,
      label: input.label,
      command: input.command,
      args: JSON.stringify(input.args),
      cwd,
      env: JSON.stringify(env),
      healthUrl
    })

  return getCommand(result.lastInsertRowid)
}

/**
 * @param {number} id
 * @param {Partial<{ label: string, command: string, args: string[], cwd: string|null, env: Record<string,string>, healthUrl: string|null }>} patch
 */
export async function updateCommand(id, patch) {
  const db = getDb()
  const current = db.prepare('SELECT * FROM project_commands WHERE id = ?').get(id)
  if (!current) throw new Error(`Command ${id} not found`)

  const next = {
    label: patch.label !== undefined ? patch.label : current.label,
    command: patch.command !== undefined ? patch.command : current.command,
    args: patch.args !== undefined ? patch.args : parseArgsJson(current.args),
    cwd: patch.cwd !== undefined ? patch.cwd : current.cwd,
    env: patch.env !== undefined ? patch.env : parseEnvJson(current.env),
    healthUrl: patch.healthUrl !== undefined ? patch.healthUrl : current.health_url
  }

  if (typeof next.label !== 'string' || next.label.length === 0) {
    throw new Error('label must be a non-empty string')
  }
  if (typeof next.command !== 'string' || next.command.length === 0) {
    throw new Error('command must be a non-empty string')
  }
  if (!Array.isArray(next.args) || next.args.some((a) => typeof a !== 'string')) {
    throw new Error('args must be an array of strings')
  }
  if (typeof next.env !== 'object' || next.env === null || Array.isArray(next.env)) {
    throw new Error('env must be an object')
  }
  for (const [key, val] of Object.entries(next.env)) {
    if (typeof val !== 'string') throw new Error(`env.${key} must be a string`)
  }

  const cwd = await assertCwdExistsIfGiven(next.cwd)
  const healthUrl = assertOptionalHealthUrl(next.healthUrl)

  db.prepare(
    `UPDATE project_commands
     SET label = @label, command = @command, args = @args, cwd = @cwd, env = @env, health_url = @healthUrl,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = @id`
  ).run({
    id,
    label: next.label,
    command: next.command,
    args: JSON.stringify(next.args),
    cwd,
    env: JSON.stringify(next.env),
    healthUrl
  })

  return getCommand(id)
}

export function deleteCommand(id) {
  const db = getDb()
  const result = db.prepare('DELETE FROM project_commands WHERE id = ?').run(id)
  if (result.changes === 0) {
    throw new Error(`Command ${id} not found`)
  }
  return { id }
}

export function setCommandEnabled(id, enabled) {
  const db = getDb()
  const current = db.prepare('SELECT id FROM project_commands WHERE id = ?').get(id)
  if (!current) throw new Error(`Command ${id} not found`)

  db.prepare(
    `UPDATE project_commands
     SET enabled = @enabled, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = @id`
  ).run({ id, enabled: enabled ? 1 : 0 })

  return getCommand(id)
}
