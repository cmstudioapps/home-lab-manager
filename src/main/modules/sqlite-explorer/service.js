// SQLite Explorer — Stage 7.
//
// Opens EXTERNAL SQLite database files the user points us at (never the
// app's own internal `homelab.db` — see main/core/db.js for that
// singleton). Every opened file gets its OWN dedicated better-sqlite3
// connection, tracked in an in-memory registry keyed by a server-
// generated `dbId`. The renderer never sees a file-system path turn
// directly into a query — every operation after `open`/`openPath` goes
// through this registry, and every SQL identifier (table/column name)
// that can't be parametrized is validated against the database's own
// `PRAGMA` metadata before it's interpolated into a SQL string. Only
// VALUES ever flow through bound parameters.

import Database from 'better-sqlite3'
import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

/** How long better-sqlite3 waits on a lock before throwing SQLITE_BUSY. */
const BUSY_TIMEOUT_MS = 5000

/** @typedef {{ id: string, path: string, db: import('better-sqlite3').Database, openedAt: string }} OpenHandle */

/** @type {Map<string, OpenHandle>} */
const openHandles = new Map()

/**
 * Wraps a thrown better-sqlite3 error so SQLITE_BUSY (and other native
 * errors) surface as a clear message instead of crashing the renderer
 * call or leaking a raw native error object across IPC.
 * @param {unknown} err
 * @param {string} context
 */
function rethrowClear(err, context) {
  const code = err && typeof err === 'object' ? err.code : undefined
  if (code === 'SQLITE_BUSY' || code === 'SQLITE_BUSY_SNAPSHOT') {
    throw new Error(`Database is busy (locked by another connection) while ${context}. Try again in a moment.`)
  }
  const message = err instanceof Error ? err.message : String(err)
  throw new Error(`${context} failed: ${message}`)
}

/**
 * Opens (or re-opens) a SQLite file at an absolute path and registers a
 * fresh connection + handle id. WAL mode is enabled so readers and a
 * single writer can coexist without constant SQLITE_BUSY; a bounded
 * busy timeout means lock contention surfaces as a clear error instead
 * of hanging or crashing.
 * @param {string} filePath
 * @returns {{ id: string, path: string }}
 */
export function openDatabase(filePath) {
  const resolved = path.resolve(filePath)

  try {
    const db = new Database(resolved, { timeout: BUSY_TIMEOUT_MS, fileMustExist: true })
    db.pragma('journal_mode = WAL')
    db.pragma('foreign_keys = ON')

    const id = crypto.randomUUID()
    openHandles.set(id, { id, path: resolved, db, openedAt: new Date().toISOString() })
    return { id, path: resolved }
  } catch (err) {
    rethrowClear(err, `opening database "${resolved}"`)
  }
}

/**
 * Returns the open handle for `dbId`, throwing a clear error if it
 * doesn't reference a currently-open connection. Centralizes the
 * "dbId must reference an open handle" security requirement — every
 * other exported function in this module goes through this first.
 * @param {string} dbId
 * @returns {OpenHandle}
 */
function requireHandle(dbId) {
  const handle = openHandles.get(dbId)
  if (!handle) {
    throw new Error(`No open database for id "${dbId}" — it may have been closed already`)
  }
  return handle
}

/**
 * @returns {{ id: string, path: string, openedAt: string }[]}
 */
export function listOpen() {
  return Array.from(openHandles.values()).map(({ id, path: p, openedAt }) => ({ id, path: p, openedAt }))
}

/**
 * Closes one open connection and removes it from the registry. Safe to
 * call on an id that's already gone (no-op).
 * @param {string} dbId
 */
export function closeDatabase(dbId) {
  const handle = openHandles.get(dbId)
  if (!handle) return { closed: false }
  try {
    handle.db.close()
  } finally {
    openHandles.delete(dbId)
  }
  return { closed: true }
}

/** Closes every open connection. Called from main/index.js before-quit. */
export function closeAll() {
  for (const id of Array.from(openHandles.keys())) closeDatabase(id)
}

// ---------------------------------------------------------------------
// Identifier whitelisting — the core safety mechanism for anything that
// has to interpolate a table/column name into SQL text (bound params
// can only ever stand in for VALUES, never identifiers).
// ---------------------------------------------------------------------

/**
 * Returns the set of real table AND view names in the database, used to
 * whitelist any table name before it's interpolated into a query.
 * @param {import('better-sqlite3').Database} db
 */
function realTableNames(db) {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'")
    .all()
  return new Set(rows.map((r) => r.name))
}

/**
 * Validates `table` against the database's actual table/view list.
 * Throws if it isn't a real identifier — this is what makes it safe to
 * later interpolate `table` directly into SQL text.
 * @param {import('better-sqlite3').Database} db
 * @param {string} table
 */
function assertRealTable(db, table) {
  if (typeof table !== 'string' || table.length === 0) {
    throw new Error('Table name must be a non-empty string')
  }
  if (!realTableNames(db).has(table)) {
    throw new Error(`"${table}" is not a real table or view in this database`)
  }
  return table
}

/**
 * Returns the real column names of `table` (already whitelisted by the
 * caller) via PRAGMA table_info.
 * @param {import('better-sqlite3').Database} db
 * @param {string} table
 */
function realColumnNames(db, table) {
  const cols = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all()
  return cols.map((c) => c.name)
}

/**
 * Validates that every entry in `columns` is a real column of `table`.
 * @param {import('better-sqlite3').Database} db
 * @param {string} table
 * @param {string[]} columns
 */
function assertRealColumns(db, table, columns) {
  const real = new Set(realColumnNames(db, table))
  for (const col of columns) {
    if (!real.has(col)) {
      throw new Error(`"${col}" is not a real column of "${table}"`)
    }
  }
  return columns
}

/**
 * Wraps an already-validated SQL identifier in double quotes, escaping
 * any embedded quote. Only ever call this on strings that have already
 * passed assertRealTable/assertRealColumns (or are a fixed column list
 * sourced from PRAGMA) — never on raw user input.
 * @param {string} ident
 */
function quoteIdent(ident) {
  return `"${String(ident).replace(/"/g, '""')}"`
}

// ---------------------------------------------------------------------
// Schema introspection
// ---------------------------------------------------------------------

/**
 * Lists every table and view, each tagged with its `type` and a quick
 * row-count estimate (tables only — counting a view can be arbitrarily
 * expensive, so it's skipped for those).
 * @param {string} dbId
 */
export function listTables(dbId) {
  const { db } = requireHandle(dbId)
  const rows = db
    .prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all()

  return rows.map((row) => {
    let rowCount = null
    if (row.type === 'table') {
      try {
        rowCount = db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(row.name)}`).get().n
      } catch {
        rowCount = null
      }
    }
    return { name: row.name, type: row.type, rowCount }
  })
}

/**
 * Full schema detail for one table/view: columns (PRAGMA table_info),
 * indexes (PRAGMA index_list + index_info), and foreign keys
 * (PRAGMA foreign_key_list).
 * @param {string} dbId
 * @param {string} table
 */
export function getSchema(dbId, table) {
  const { db } = requireHandle(dbId)
  assertRealTable(db, table)
  const q = quoteIdent(table)

  const columns = db.prepare(`PRAGMA table_info(${q})`).all().map((c) => ({
    name: c.name,
    type: c.type,
    notNull: Boolean(c.notnull),
    defaultValue: c.dflt_value,
    pk: Boolean(c.pk)
  }))

  const indexList = db.prepare(`PRAGMA index_list(${q})`).all()
  const indexes = indexList.map((idx) => ({
    name: idx.name,
    unique: Boolean(idx.unique),
    origin: idx.origin,
    columns: db
      .prepare(`PRAGMA index_info(${quoteIdent(idx.name)})`)
      .all()
      .map((c) => c.name)
  }))

  const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${q})`).all().map((fk) => ({
    id: fk.id,
    table: fk.table,
    from: fk.from,
    to: fk.to,
    onUpdate: fk.on_update,
    onDelete: fk.on_delete
  }))

  return { table, columns, indexes, foreignKeys }
}

// ---------------------------------------------------------------------
// Row browsing
// ---------------------------------------------------------------------

/**
 * Indica se a linha precisa do rowid como identificador (tabela sem
 * chave primária). `SELECT *` não inclui o rowid.
 * @param {import('better-sqlite3').Database} db
 * @param {string} table
 */
function needsRowid(db, table) {
  const { type } = db.prepare('SELECT type FROM sqlite_master WHERE name = ?').get(table)
  if (type !== 'table') return false
  return !db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all().some((c) => c.pk || c.name.toLowerCase() === 'rowid')
}

/**
 * Paginated row fetch with total count.
 * @param {string} dbId
 * @param {string} table
 * @param {{ limit?: number, offset?: number }} [opts]
 */
export function getRows(dbId, table, { limit = 100, offset = 0 } = {}) {
  const { db } = requireHandle(dbId)
  assertRealTable(db, table)
  const q = quoteIdent(table)

  const safeLimit = Math.max(1, Math.min(1000, Number(limit) || 100))
  const safeOffset = Math.max(0, Number(offset) || 0)

  const total = db.prepare(`SELECT COUNT(*) AS n FROM ${q}`).get().n
  const withRowid = needsRowid(db, table)
  const rows = db.prepare(`SELECT ${withRowid ? 'rowid, *' : '*'} FROM ${q} LIMIT ? OFFSET ?`).all(safeLimit, safeOffset)
  // O rowid identifica a linha, mas não é exibido como coluna.
  const columns = rows.length > 0
    ? Object.keys(rows[0]).filter((c) => !withRowid || c !== 'rowid')
    : realColumnNames(db, table)

  return { table, columns, rows, total, limit: safeLimit, offset: safeOffset }
}

/**
 * Substring search across every TEXT-affinity column of `table`
 * (parametrized — the search term is always bound, never concatenated).
 * @param {string} dbId
 * @param {string} table
 * @param {string} term
 * @param {{ limit?: number, offset?: number }} [opts]
 */
export function searchRows(dbId, table, term, { limit = 100, offset = 0 } = {}) {
  const { db } = requireHandle(dbId)
  assertRealTable(db, table)
  const q = quoteIdent(table)

  const columns = db.prepare(`PRAGMA table_info(${q})`).all()
  const textColumns = columns
    .filter((c) => /char|clob|text|varchar/i.test(c.type || '') || !c.type)
    .map((c) => c.name)

  if (textColumns.length === 0) {
    return { table, columns: columns.map((c) => c.name), rows: [], total: 0, limit, offset }
  }

  const safeLimit = Math.max(1, Math.min(1000, Number(limit) || 100))
  const safeOffset = Math.max(0, Number(offset) || 0)
  // ESCAPE se aplica só ao próprio LIKE, por isso vai em cada coluna.
  const whereClause = textColumns.map((c) => `${quoteIdent(c)} LIKE ? ESCAPE '\\'`).join(' OR ')
  const likeTerm = `%${String(term).replace(/[%_\\]/g, (m) => `\\${m}`)}%`
  const params = textColumns.map(() => likeTerm)

  const total = db
    .prepare(`SELECT COUNT(*) AS n FROM ${q} WHERE ${whereClause}`)
    .get(...params).n
  const rows = db
    .prepare(`SELECT ${needsRowid(db, table) ? 'rowid, *' : '*'} FROM ${q} WHERE ${whereClause} LIMIT ? OFFSET ?`)
    .all(...params, safeLimit, safeOffset)

  return {
    table,
    columns: columns.map((c) => c.name),
    rows,
    total,
    limit: safeLimit,
    offset: safeOffset
  }
}

// ---------------------------------------------------------------------
// Arbitrary SQL + row mutation
// ---------------------------------------------------------------------

/**
 * Runs arbitrary SQL. SELECT (and other row-returning statements like
 * PRAGMA/EXPLAIN) returns `{ columns, rows }`; writes run inside a
 * transaction and return `{ changes, lastInsertRowid }`.
 * @param {string} dbId
 * @param {string} sql
 * @param {unknown[]} [params]
 */
export function execSql(dbId, sql, params = []) {
  const { db } = requireHandle(dbId)
  const trimmed = String(sql).trim()
  if (trimmed.length === 0) throw new Error('SQL statement is empty')

  try {
    const stmt = db.prepare(trimmed)
    if (stmt.reader) {
      const rows = stmt.all(...params)
      const columns = rows.length > 0 ? Object.keys(rows[0]) : (stmt.columns?.() ?? []).map((c) => c.name)
      return { kind: 'rows', columns, rows }
    }

    const run = db.transaction((p) => stmt.run(...p))
    const info = run(params)
    return { kind: 'write', changes: info.changes, lastInsertRowid: info.lastInsertRowid }
  } catch (err) {
    rethrowClear(err, 'running SQL')
  }
}

/**
 * Inserts one row. `values` keys are validated against the table's real
 * columns; only the VALUES are bound as parameters.
 * @param {string} dbId
 * @param {string} table
 * @param {Record<string, unknown>} values
 */
export function insertRow(dbId, table, values) {
  const { db } = requireHandle(dbId)
  assertRealTable(db, table)
  const columns = Object.keys(values ?? {})
  if (columns.length === 0) throw new Error('insertRow requires at least one column/value pair')
  assertRealColumns(db, table, columns)

  const q = quoteIdent(table)
  const colList = columns.map(quoteIdent).join(', ')
  const placeholders = columns.map(() => '?').join(', ')
  const stmt = db.prepare(`INSERT INTO ${q} (${colList}) VALUES (${placeholders})`)

  try {
    const info = stmt.run(...columns.map((c) => values[c]))
    return { changes: info.changes, lastInsertRowid: info.lastInsertRowid }
  } catch (err) {
    rethrowClear(err, `inserting into "${table}"`)
  }
}

/**
 * Updates one row, matched by a whitelisted set of key columns (the
 * table's primary key columns, or `rowid` as a fallback for tables
 * without an explicit PK). Both the SET clause's columns and the WHERE
 * clause's key columns are validated against the real schema before
 * being interpolated; every value is bound.
 * @param {string} dbId
 * @param {string} table
 * @param {Record<string, unknown>} keyValues - identifies the row (e.g. { id: 5 } or { rowid: 5 })
 * @param {Record<string, unknown>} patch - columns to set
 */
export function updateRow(dbId, table, keyValues, patch) {
  const { db } = requireHandle(dbId)
  assertRealTable(db, table)

  const patchColumns = Object.keys(patch ?? {})
  if (patchColumns.length === 0) throw new Error('updateRow requires at least one column to update')
  assertRealColumns(db, table, patchColumns)

  const keyColumns = Object.keys(keyValues ?? {})
  if (keyColumns.length === 0) throw new Error('updateRow requires at least one key column to match the row')
  for (const col of keyColumns) {
    if (col !== 'rowid') assertRealColumns(db, table, [col])
  }

  const q = quoteIdent(table)
  const setClause = patchColumns.map((c) => `${quoteIdent(c)} = ?`).join(', ')
  const whereClause = keyColumns.map((c) => `${quoteIdent(c)} = ?`).join(' AND ')
  const stmt = db.prepare(`UPDATE ${q} SET ${setClause} WHERE ${whereClause}`)

  try {
    const info = stmt.run(...patchColumns.map((c) => patch[c]), ...keyColumns.map((c) => keyValues[c]))
    return { changes: info.changes }
  } catch (err) {
    rethrowClear(err, `updating "${table}"`)
  }
}

/**
 * Deletes one row, matched the same way as updateRow (whitelisted key
 * columns, bound values).
 * @param {string} dbId
 * @param {string} table
 * @param {Record<string, unknown>} keyValues
 */
export function deleteRow(dbId, table, keyValues) {
  const { db } = requireHandle(dbId)
  assertRealTable(db, table)

  const keyColumns = Object.keys(keyValues ?? {})
  if (keyColumns.length === 0) throw new Error('deleteRow requires at least one key column to match the row')
  for (const col of keyColumns) {
    if (col !== 'rowid') assertRealColumns(db, table, [col])
  }

  const q = quoteIdent(table)
  const whereClause = keyColumns.map((c) => `${quoteIdent(c)} = ?`).join(' AND ')
  const stmt = db.prepare(`DELETE FROM ${q} WHERE ${whereClause}`)

  try {
    const info = stmt.run(...keyColumns.map((c) => keyValues[c]))
    return { changes: info.changes }
  } catch (err) {
    rethrowClear(err, `deleting from "${table}"`)
  }
}

// ---------------------------------------------------------------------
// Export + backup
// ---------------------------------------------------------------------

/**
 * Runs `query` (or a whole-table SELECT if `table` is given instead)
 * and writes the result to `destPath` as pretty JSON.
 * @param {string} dbId
 * @param {{ table?: string, sql?: string, params?: unknown[] }} source
 * @param {string} destPath
 */
export async function exportJson(dbId, source, destPath) {
  const { rows } = resolveExportRows(dbId, source)
  await fs.writeFile(destPath, JSON.stringify(rows, null, 2), 'utf-8')
  return { path: destPath, rowCount: rows.length }
}

/**
 * Runs `query` (or a whole-table SELECT) and writes the result to
 * `destPath` as CSV (comma-separated, double-quote escaped, CRLF-free).
 * @param {string} dbId
 * @param {{ table?: string, sql?: string, params?: unknown[] }} source
 * @param {string} destPath
 */
export async function exportCsv(dbId, source, destPath) {
  const { columns, rows } = resolveExportRows(dbId, source)

  const escapeCell = (value) => {
    if (value === null || value === undefined) return ''
    const str = value instanceof Buffer ? value.toString('base64') : String(value)
    if (/[",\n\r]/.test(str)) return `"${str.replace(/"/g, '""')}"`
    return str
  }

  const lines = [columns.map(escapeCell).join(',')]
  for (const row of rows) {
    lines.push(columns.map((c) => escapeCell(row[c])).join(','))
  }

  await fs.writeFile(destPath, lines.join('\n'), 'utf-8')
  return { path: destPath, rowCount: rows.length }
}

/**
 * Shared resolution for export sources: either a whitelisted whole
 * table, or an arbitrary read-only SQL statement.
 * @param {string} dbId
 * @param {{ table?: string, sql?: string, params?: unknown[] }} source
 */
function resolveExportRows(dbId, source) {
  const { db } = requireHandle(dbId)

  if (source?.table) {
    assertRealTable(db, source.table)
    const rows = db.prepare(`SELECT * FROM ${quoteIdent(source.table)}`).all()
    const columns = rows.length > 0 ? Object.keys(rows[0]) : realColumnNames(db, source.table)
    return { columns, rows }
  }

  if (source?.sql) {
    const stmt = db.prepare(String(source.sql).trim())
    if (!stmt.reader) {
      throw new Error('Only SELECT-style queries can be exported')
    }
    const rows = stmt.all(...(source.params ?? []))
    const columns = rows.length > 0 ? Object.keys(rows[0]) : (stmt.columns?.() ?? []).map((c) => c.name)
    return { columns, rows }
  }

  throw new Error('exportJson/exportCsv requires either { table } or { sql }')
}

/**
 * Backs up the live database file to `destPath` using better-sqlite3's
 * native `.backup()` (safe to call on a database that's actively being
 * written to — it's the same mechanism as the sqlite3 CLI's `.backup`).
 * @param {string} dbId
 * @param {string} destPath
 */
export async function backupDatabase(dbId, destPath) {
  const { db } = requireHandle(dbId)
  try {
    await db.backup(destPath)
    return { path: destPath }
  } catch (err) {
    rethrowClear(err, 'backing up database')
  }
}
