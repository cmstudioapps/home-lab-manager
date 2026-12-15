// IPC handlers for the sqlite:* channel namespace. Registered via
// ipc/router.js#registerHandlers from main/index.js, following the same
// envelope + validation conventions as modules/projects/handlers.js.
//
// better-sqlite3 itself is NEVER exposed to the renderer — every
// operation here goes through service.js, which keeps its own
// connections in an in-memory registry keyed by an opaque dbId. All
// inputs are validated before reaching the service layer; identifier
// (table/column) safety is enforced one layer down, against the
// database's real schema.

import { dialog, BrowserWindow } from 'electron'
import {
  assertString,
  assertPlainObject,
  assertOptionalString
} from '../../core/validate.js'
import * as sqliteService from './service.js'

const DB_FILE_FILTERS = [
  { name: 'SQLite Database', extensions: ['db', 'sqlite', 'sqlite3'] },
  { name: 'All Files', extensions: ['*'] }
]

function assertDbId(value) {
  return assertString(value, 'dbId')
}

function assertTableName(value) {
  return assertString(value, 'table')
}

/**
 * Validates the shared row-key/value payload shape used by
 * insert/update/delete (a flat object of column -> primitive value).
 * Values themselves are opaque to validation here — they're always
 * passed through as bound parameters, never interpolated — so this
 * only checks the envelope shape.
 * @param {unknown} value
 * @param {string} name
 */
function assertRowValues(value, name) {
  assertPlainObject(value, name)
  return value
}

export function buildSqliteHandlers() {
  return {
    // -----------------------------------------------------------------
    // Opening / registry
    // -----------------------------------------------------------------

    'sqlite:open': async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await dialog.showOpenDialog(win, {
        properties: ['openFile'],
        filters: DB_FILE_FILTERS
      })
      if (result.canceled || result.filePaths.length === 0) {
        return { canceled: true }
      }
      const opened = sqliteService.openDatabase(result.filePaths[0])
      return { canceled: false, ...opened }
    },

    'sqlite:openPath': async (_event, filePath) => {
      assertString(filePath, 'filePath')
      return sqliteService.openDatabase(filePath)
    },

    'sqlite:listOpen': () => sqliteService.listOpen(),

    'sqlite:close': async (_event, dbId) => {
      assertDbId(dbId)
      return sqliteService.closeDatabase(dbId)
    },

    'sqlite:closeAll': async () => {
      sqliteService.closeAll()
      return { closed: true }
    },

    // -----------------------------------------------------------------
    // Schema introspection
    // -----------------------------------------------------------------

    'sqlite:tables': async (_event, dbId) => {
      assertDbId(dbId)
      return sqliteService.listTables(dbId)
    },

    'sqlite:schema': async (_event, dbId, table) => {
      assertDbId(dbId)
      assertTableName(table)
      return sqliteService.getSchema(dbId, table)
    },

    // -----------------------------------------------------------------
    // Row browsing
    // -----------------------------------------------------------------

    'sqlite:rows': async (_event, dbId, table, options) => {
      assertDbId(dbId)
      assertTableName(table)
      const opts = options ?? {}
      assertPlainObject(opts, 'options')
      return sqliteService.getRows(dbId, table, opts)
    },

    'sqlite:search': async (_event, dbId, table, term, options) => {
      assertDbId(dbId)
      assertTableName(table)
      assertString(term, 'term')
      const opts = options ?? {}
      assertPlainObject(opts, 'options')
      return sqliteService.searchRows(dbId, table, term, opts)
    },

    // -----------------------------------------------------------------
    // Arbitrary SQL + mutation
    // -----------------------------------------------------------------

    'sqlite:exec': async (_event, dbId, sql, params) => {
      assertDbId(dbId)
      assertString(sql, 'sql')
      if (params !== undefined && !Array.isArray(params)) {
        throw new Error('Expected "params" to be an array')
      }
      return sqliteService.execSql(dbId, sql, params ?? [])
    },

    'sqlite:insertRow': async (_event, dbId, table, values) => {
      assertDbId(dbId)
      assertTableName(table)
      assertRowValues(values, 'values')
      return sqliteService.insertRow(dbId, table, values)
    },

    'sqlite:updateRow': async (_event, dbId, table, keyValues, patch) => {
      assertDbId(dbId)
      assertTableName(table)
      assertRowValues(keyValues, 'keyValues')
      assertRowValues(patch, 'patch')
      return sqliteService.updateRow(dbId, table, keyValues, patch)
    },

    'sqlite:deleteRow': async (_event, dbId, table, keyValues) => {
      assertDbId(dbId)
      assertTableName(table)
      assertRowValues(keyValues, 'keyValues')
      return sqliteService.deleteRow(dbId, table, keyValues)
    },

    // -----------------------------------------------------------------
    // Export + backup
    // -----------------------------------------------------------------

    'sqlite:exportJson': async (event, dbId, source) => {
      assertDbId(dbId)
      assertPlainObject(source, 'source')
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await dialog.showSaveDialog(win, {
        defaultPath: `${assertOptionalString(source.table, 'table') || 'export'}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      if (result.canceled || !result.filePath) return { canceled: true }
      const exported = await sqliteService.exportJson(dbId, source, result.filePath)
      return { canceled: false, ...exported }
    },

    'sqlite:exportCsv': async (event, dbId, source) => {
      assertDbId(dbId)
      assertPlainObject(source, 'source')
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await dialog.showSaveDialog(win, {
        defaultPath: `${assertOptionalString(source.table, 'table') || 'export'}.csv`,
        filters: [{ name: 'CSV', extensions: ['csv'] }]
      })
      if (result.canceled || !result.filePath) return { canceled: true }
      const exported = await sqliteService.exportCsv(dbId, source, result.filePath)
      return { canceled: false, ...exported }
    },

    'sqlite:backup': async (event, dbId) => {
      assertDbId(dbId)
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await dialog.showSaveDialog(win, {
        defaultPath: 'backup.db',
        filters: DB_FILE_FILTERS
      })
      if (result.canceled || !result.filePath) return { canceled: true }
      const backedUp = await sqliteService.backupDatabase(dbId, result.filePath)
      return { canceled: false, ...backedUp }
    }
  }
}

/** Closes every open database connection. Call from main/index.js before-quit. */
export function closeAll() {
  sqliteService.closeAll()
}
