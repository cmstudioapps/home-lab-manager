// Automations module — Stage 6.5.
//
// CRUD for user-configured trigger -> action automations (`automations`
// table). This module never executes anything itself — it only
// validates and persists rows. Dispatching to the process manager /
// actions runner happens in scheduler.js, which loads a target exactly
// the same way processes/manager.js and actions/runner.js already do
// (by id, resolved from SQLite). There is no raw-command path here.
//
// `target_type` + `target_id` deliberately has no hard FK (it spans two
// tables: project_commands and actions) — existence is validated here
// at create/update time instead. If a target is later deleted, the row
// becomes "dangling"; the scheduler skips it gracefully rather than
// crashing (see scheduler.js#resolveTarget).

import { getDb } from '../../core/db.js'
import { parseArgsJson } from '../../core/json-fields.js'
import * as commandsService from '../projects/commands-service.js'
import * as actionsService from '../actions/service.js'

const TRIGGER_TYPES = ['app-launch', 'boot', 'schedule']
const SCHEDULE_KINDS = ['interval', 'daily']
const TARGET_TYPES = ['command', 'action']

const DAILY_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

function rowToAutomation(row) {
  if (!row) return null
  return {
    id: row.id,
    name: row.name,
    enabled: Boolean(row.enabled),
    triggerType: row.trigger_type,
    scheduleKind: row.schedule_kind,
    intervalMinutes: row.interval_minutes,
    dailyTime: row.daily_time,
    targetType: row.target_type,
    targetId: row.target_id,
    lastRunAt: row.last_run_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function assertName(value) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('name must be a non-empty string')
  }
  return value.trim()
}

function assertTriggerType(value) {
  if (!TRIGGER_TYPES.includes(value)) {
    throw new Error(`triggerType must be one of [${TRIGGER_TYPES.join(', ')}]`)
  }
  return value
}

function assertTargetType(value) {
  if (!TARGET_TYPES.includes(value)) {
    throw new Error(`targetType must be one of [${TARGET_TYPES.join(', ')}]`)
  }
  return value
}

export const MAX_INTERVAL_MINUTES = 43200 // 30 dias

function assertIntervalMinutes(value) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > MAX_INTERVAL_MINUTES) {
    throw new Error(`intervalMinutes must be an integer between 1 and ${MAX_INTERVAL_MINUTES}`)
  }
  return value
}

function assertDailyTime(value) {
  if (typeof value !== 'string' || !DAILY_TIME_RE.test(value)) {
    throw new Error('dailyTime must match HH:MM (24h)')
  }
  return value
}

/**
 * Validates that trigger_type/schedule fields are internally consistent
 * and returns the normalized schedule fields (schedule_kind,
 * interval_minutes, daily_time) to persist — null for everything when
 * triggerType isn't 'schedule'.
 * @param {string} triggerType
 * @param {{ scheduleKind?: string, intervalMinutes?: number, dailyTime?: string }} input
 */
function normalizeSchedule(triggerType, input) {
  if (triggerType !== 'schedule') {
    return { scheduleKind: null, intervalMinutes: null, dailyTime: null }
  }

  if (!SCHEDULE_KINDS.includes(input.scheduleKind)) {
    throw new Error(`scheduleKind must be one of [${SCHEDULE_KINDS.join(', ')}] when triggerType is "schedule"`)
  }

  if (input.scheduleKind === 'interval') {
    const intervalMinutes = assertIntervalMinutes(input.intervalMinutes)
    return { scheduleKind: 'interval', intervalMinutes, dailyTime: null }
  }

  // 'daily'
  const dailyTime = assertDailyTime(input.dailyTime)
  return { scheduleKind: 'daily', intervalMinutes: null, dailyTime }
}

/**
 * Validates that the referenced target actually exists. Throws if not
 * found — used at create/update time so a dangling reference can never
 * be created fresh (it can only become dangling later, if the target
 * is deleted afterwards — see scheduler.js for that case).
 * @param {'command'|'action'} targetType
 * @param {number} targetId
 */
function assertTargetExists(targetType, targetId) {
  if (typeof targetId !== 'number' || !Number.isInteger(targetId) || targetId <= 0) {
    throw new Error('targetId must be a positive integer')
  }
  try {
    if (targetType === 'command') {
      commandsService.getCommand(targetId)
    } else {
      actionsService.getAction(targetId)
    }
  } catch {
    throw new Error(`${targetType} target ${targetId} not found`)
  }
  return targetId
}

/**
 * Returns the available run targets for the automation picker: all
 * project_commands rows (with their project name) + all actions rows
 * (with their project name, or null for global Quick Actions).
 */
export function listTargets() {
  const db = getDb()

  const commandRows = db
    .prepare(
      `SELECT pc.id, pc.label, pc.command, pc.args, p.id AS project_id, p.name AS project_name
       FROM project_commands pc
       JOIN projects p ON p.id = pc.project_id
       ORDER BY p.name ASC, pc.label ASC`
    )
    .all()
    .map((row) => ({
      targetType: 'command',
      targetId: row.id,
      label: row.label,
      summary: `${row.command} ${parseArgsJson(row.args).join(' ')}`.trim(),
      projectId: row.project_id,
      projectName: row.project_name
    }))

  const actionRows = db
    .prepare(
      `SELECT a.id, a.name, a.command, a.args, p.id AS project_id, p.name AS project_name
       FROM actions a
       LEFT JOIN projects p ON p.id = a.project_id
       ORDER BY p.name ASC, a.name ASC`
    )
    .all()
    .map((row) => ({
      targetType: 'action',
      targetId: row.id,
      label: row.name,
      summary: `${row.command} ${parseArgsJson(row.args).join(' ')}`.trim(),
      projectId: row.project_id,
      projectName: row.project_name ?? null
    }))

  return { commands: commandRows, actions: actionRows }
}

export function listAutomations() {
  const db = getDb()
  return db.prepare('SELECT * FROM automations ORDER BY created_at ASC').all().map(rowToAutomation)
}

export function getAutomation(id) {
  const db = getDb()
  const row = db.prepare('SELECT * FROM automations WHERE id = ?').get(id)
  if (!row) throw new Error(`Automation ${id} not found`)
  return rowToAutomation(row)
}

/**
 * @param {{ name: string, enabled?: boolean, triggerType: string,
 *           scheduleKind?: string, intervalMinutes?: number, dailyTime?: string,
 *           targetType: string, targetId: number }} input
 */
export function createAutomation(input) {
  const db = getDb()

  const name = assertName(input.name)
  const triggerType = assertTriggerType(input.triggerType)
  const targetType = assertTargetType(input.targetType)
  const targetId = assertTargetExists(targetType, input.targetId)
  const schedule = normalizeSchedule(triggerType, input)
  const enabled = input.enabled === undefined ? true : Boolean(input.enabled)

  const result = db
    .prepare(
      `INSERT INTO automations (name, enabled, trigger_type, schedule_kind, interval_minutes, daily_time, target_type, target_id)
       VALUES (@name, @enabled, @triggerType, @scheduleKind, @intervalMinutes, @dailyTime, @targetType, @targetId)`
    )
    .run({
      name,
      enabled: enabled ? 1 : 0,
      triggerType,
      scheduleKind: schedule.scheduleKind,
      intervalMinutes: schedule.intervalMinutes,
      dailyTime: schedule.dailyTime,
      targetType,
      targetId
    })

  return getAutomation(result.lastInsertRowid)
}

/**
 * @param {number} id
 * @param {Partial<{ name: string, enabled: boolean, triggerType: string,
 *                    scheduleKind: string, intervalMinutes: number, dailyTime: string,
 *                    targetType: string, targetId: number }>} patch
 */
export function updateAutomation(id, patch) {
  const db = getDb()
  const current = db.prepare('SELECT * FROM automations WHERE id = ?').get(id)
  if (!current) throw new Error(`Automation ${id} not found`)

  const next = {
    name: patch.name !== undefined ? patch.name : current.name,
    enabled: patch.enabled !== undefined ? patch.enabled : Boolean(current.enabled),
    triggerType: patch.triggerType !== undefined ? patch.triggerType : current.trigger_type,
    targetType: patch.targetType !== undefined ? patch.targetType : current.target_type,
    targetId: patch.targetId !== undefined ? patch.targetId : current.target_id
  }

  const scheduleInput = {
    scheduleKind: patch.scheduleKind !== undefined ? patch.scheduleKind : current.schedule_kind,
    intervalMinutes: patch.intervalMinutes !== undefined ? patch.intervalMinutes : current.interval_minutes,
    dailyTime: patch.dailyTime !== undefined ? patch.dailyTime : current.daily_time
  }

  const name = assertName(next.name)
  const triggerType = assertTriggerType(next.triggerType)
  const targetType = assertTargetType(next.targetType)
  const targetId = assertTargetExists(targetType, next.targetId)
  const schedule = normalizeSchedule(triggerType, scheduleInput)

  db.prepare(
    `UPDATE automations
     SET name = @name, enabled = @enabled, trigger_type = @triggerType,
         schedule_kind = @scheduleKind, interval_minutes = @intervalMinutes, daily_time = @dailyTime,
         target_type = @targetType, target_id = @targetId,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = @id`
  ).run({
    id,
    name,
    enabled: next.enabled ? 1 : 0,
    triggerType,
    scheduleKind: schedule.scheduleKind,
    intervalMinutes: schedule.intervalMinutes,
    dailyTime: schedule.dailyTime,
    targetType,
    targetId
  })

  return getAutomation(id)
}

export function deleteAutomation(id) {
  const db = getDb()
  const result = db.prepare('DELETE FROM automations WHERE id = ?').run(id)
  if (result.changes === 0) {
    throw new Error(`Automation ${id} not found`)
  }
  return { id }
}

export function setEnabled(id, enabled) {
  const db = getDb()
  const current = db.prepare('SELECT id FROM automations WHERE id = ?').get(id)
  if (!current) throw new Error(`Automation ${id} not found`)

  db.prepare(
    `UPDATE automations SET enabled = @enabled, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = @id`
  ).run({ id, enabled: enabled ? 1 : 0 })

  return getAutomation(id)
}

/**
 * Records that an automation fired just now. Called by scheduler.js
 * right after a successful dispatch (not necessarily a successful
 * *run* — mirrors "last run" semantics, not "last success").
 * @param {number} id
 */
export function markRan(id) {
  const db = getDb()
  db.prepare(
    `UPDATE automations SET last_run_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = @id`
  ).run({ id })
  const row = db.prepare('SELECT * FROM automations WHERE id = ?').get(id)
  return rowToAutomation(row)
}

/**
 * Checks whether an automation's target still exists. Returns false for
 * a dangling reference (target row deleted after the automation was
 * created) so the scheduler can skip it gracefully instead of crashing.
 * @param {{ targetType: string, targetId: number }} automation
 */
export function targetExists({ targetType, targetId }) {
  try {
    if (targetType === 'command') {
      commandsService.getCommand(targetId)
    } else {
      actionsService.getAction(targetId)
    }
    return true
  } catch {
    return false
  }
}
