// projmon settings persistence — Stage 10.
//
// Two kinds of settings:
//   - Per-project resource settings (priority/ram_limit_mb/auto_manage)
//     -> columns added on `projects` by migration 006.
//   - Global governor settings (enabled/mode/mem_threshold_percent/
//     poll_ms) -> rows in the existing `settings` key/value table,
//     seeded with defaults by migration 007 — exactly the same table
//     core/config.js already uses for the `theme` setting.
//
// This module is pure persistence: no validation (that's core/validate.js,
// enforced by modules/projmon/handlers.js) and no process control.

import { getDb } from '../../core/db.js'

function assertProjectExists(db, projectId) {
  const row = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)
  if (!row) throw new Error(`Project ${projectId} not found`)
}

/**
 * @param {number} projectId
 * @returns {{ priority: number, ramLimitMb: number|null, autoManage: boolean }}
 */
export function getProjectSettings(projectId) {
  const db = getDb()
  const row = db
    .prepare('SELECT priority, ram_limit_mb, auto_manage FROM projects WHERE id = ?')
    .get(projectId)
  if (!row) throw new Error(`Project ${projectId} not found`)
  return {
    priority: row.priority,
    ramLimitMb: row.ram_limit_mb,
    autoManage: Boolean(row.auto_manage)
  }
}

/**
 * @param {number} projectId
 * @param {{ priority: number, ramLimitMb: number|null, autoManage: boolean }} next - already validated
 */
export function setProjectSettings(projectId, next) {
  const db = getDb()
  assertProjectExists(db, projectId)
  db.prepare(
    `UPDATE projects
     SET priority = @priority, ram_limit_mb = @ramLimitMb, auto_manage = @autoManage,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = @id`
  ).run({
    id: projectId,
    priority: next.priority,
    ramLimitMb: next.ramLimitMb,
    autoManage: next.autoManage ? 1 : 0
  })
  return getProjectSettings(projectId)
}

/**
 * Returns resource settings for every project at once, keyed by
 * project id — used by the sampler/governor on every tick without one
 * query per project.
 * @returns {Map<number, { priority: number, ramLimitMb: number|null, autoManage: boolean }>}
 */
export function getAllProjectSettings() {
  const db = getDb()
  const rows = db.prepare('SELECT id, priority, ram_limit_mb, auto_manage FROM projects').all()
  const map = new Map()
  for (const row of rows) {
    map.set(row.id, {
      priority: row.priority,
      ramLimitMb: row.ram_limit_mb,
      autoManage: Boolean(row.auto_manage)
    })
  }
  return map
}

const GOVERNOR_KEYS = {
  enabled: 'governor.enabled',
  mode: 'governor.mode',
  memThresholdPercent: 'governor.mem_threshold_percent',
  pollMs: 'governor.poll_ms'
}

/**
 * @returns {{ enabled: boolean, mode: 'auto'|'ask', memThresholdPercent: number, pollMs: number }}
 */
export function getGovernorSettings() {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT key, value FROM settings WHERE key IN (?, ?, ?, ?)`
    )
    .all(GOVERNOR_KEYS.enabled, GOVERNOR_KEYS.mode, GOVERNOR_KEYS.memThresholdPercent, GOVERNOR_KEYS.pollMs)
  const byKey = Object.fromEntries(rows.map((r) => [r.key, r.value]))
  return {
    enabled: (byKey[GOVERNOR_KEYS.enabled] ?? 'false') === 'true',
    mode: byKey[GOVERNOR_KEYS.mode] ?? 'ask',
    memThresholdPercent: Number(byKey[GOVERNOR_KEYS.memThresholdPercent] ?? 90),
    pollMs: Number(byKey[GOVERNOR_KEYS.pollMs] ?? 2000)
  }
}

/**
 * @param {{ enabled: boolean, mode: 'auto'|'ask', memThresholdPercent: number, pollMs: number }} next - already validated
 */
export function setGovernorSettings(next) {
  const db = getDb()
  const upsert = db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  )
  const run = db.transaction(() => {
    upsert.run(GOVERNOR_KEYS.enabled, next.enabled ? 'true' : 'false')
    upsert.run(GOVERNOR_KEYS.mode, next.mode)
    upsert.run(GOVERNOR_KEYS.memThresholdPercent, String(next.memThresholdPercent))
    upsert.run(GOVERNOR_KEYS.pollMs, String(next.pollMs))
  })
  run()
  return getGovernorSettings()
}
