// IPC handlers for the json:* channel namespace. Registered via
// ipc/router.js#registerHandlers from main/index.js, following the same
// envelope + validation conventions as modules/projects/handlers.js.
//
// Files are only ever written from `json:save` / `json:saveAs`, and
// only after the content has round-tripped through JSON.parse — see
// service.js#saveJsonFile. Nothing here auto-writes as a side effect of
// opening, reading, validating, formatting or searching.

import { dialog, BrowserWindow } from 'electron'
import { assertString, assertPlainObject } from '../../core/validate.js'
import * as jsonService from './service.js'

/**
 * Asserts a value is a non-empty string, used for the handful of
 * free-text fields (file content, search query) that `assertString`
 * already covers but where we want a more specific field name in the
 * error message.
 * @param {unknown} value
 * @param {string} name
 */
function assertText(value, name) {
  if (typeof value !== 'string') {
    throw new Error(`Expected "${name}" to be a string`)
  }
  return value
}

export function buildJsonHandlers() {
  return {
    // Opens a native "choose a .json file" dialog and, if the user
    // picked one, reads it immediately so the renderer gets content in
    // one round trip.
    'json:open': async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await dialog.showOpenDialog(win, {
        title: 'Abrir arquivo JSON',
        properties: ['openFile'],
        filters: [
          { name: 'JSON', extensions: ['json'] },
          { name: 'Todos os arquivos', extensions: ['*'] }
        ]
      })
      if (result.canceled || result.filePaths.length === 0) {
        return { canceled: true, file: null }
      }
      const file = await jsonService.readJsonFile(result.filePaths[0])
      return { canceled: false, file }
    },

    // Opens a specific absolute path directly (e.g. from the project
    // detail "Arquivos de dados" tree) without going through a dialog.
    'json:openPath': async (_event, filePath) => {
      assertString(filePath, 'filePath')
      const file = await jsonService.readJsonFile(filePath)
      return { file }
    },

    // Re-reads a previously opened file's current on-disk content —
    // used for an explicit "reload from disk" action, kept separate
    // from openPath for clarity at call sites.
    'json:read': async (_event, filePath) => {
      assertString(filePath, 'filePath')
      const file = await jsonService.readJsonFile(filePath)
      return { file }
    },

    // Validates arbitrary JSON text (e.g. the live editor buffer, which
    // may not match what's on disk yet). Never throws for a syntax
    // error — that's a *valid* { valid:false, error } result, not a
    // handler failure.
    'json:validate': async (_event, text) => {
      assertText(text, 'text')
      return jsonService.validateJsonText(text)
    },

    // Formats (prettify) or minifies text, or runs a key/value search
    // over parsed JSON — grouped under one "transform" handler would
    // blur intent, so each gets its own channel per the task contract.
    'json:format': async (_event, text) => {
      assertText(text, 'text')
      return { content: jsonService.formatJsonText(text) }
    },

    'json:minify': async (_event, text) => {
      assertText(text, 'text')
      return { content: jsonService.minifyJsonText(text) }
    },

    'json:search': async (_event, text, query) => {
      assertText(text, 'text')
      assertString(query, 'query')
      const parsed = jsonService.validateJsonText(text)
      if (!parsed.valid) {
        const err = new Error(`Cannot search: content is not valid JSON (${parsed.error.message})`)
        throw err
      }
      return { results: jsonService.searchJsonValue(parsed.value, query) }
    },

    // Saves to the path the content was opened/last saved from. Only
    // ever called on an explicit user action (toolbar "Salvar") — see
    // module doc comment above.
    'json:save': async (_event, filePath, content) => {
      assertString(filePath, 'filePath')
      assertText(content, 'content')
      const saved = await jsonService.saveJsonFile(filePath, content)
      return { file: saved }
    },

    // "Save As": prompts for a destination path, then writes there.
    // `suggestedName`/`defaultPath` are optional hints for the dialog.
    'json:saveAs': async (event, content, options) => {
      assertText(content, 'content')
      const opts = options === undefined || options === null ? {} : assertPlainObject(options, 'options')

      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await dialog.showSaveDialog(win, {
        title: 'Salvar JSON como',
        defaultPath: typeof opts.defaultPath === 'string' ? opts.defaultPath : 'untitled.json',
        filters: [
          { name: 'JSON', extensions: ['json'] },
          { name: 'Todos os arquivos', extensions: ['*'] }
        ]
      })
      if (result.canceled || !result.filePath) {
        return { canceled: true, file: null }
      }
      const saved = await jsonService.saveJsonFile(result.filePath, content)
      return { canceled: false, file: saved }
    }
  }
}
