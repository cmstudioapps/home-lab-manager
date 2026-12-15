// IPC handlers for the terminal:* channel namespace — Stage 5.
//
// SECURITY: these handlers only ever let the renderer create a session
// (which runs the user's own shell — no renderer-supplied executable
// path other than an optional, already-on-disk shell override), write
// raw keystroke data to it, resize it, or kill it. There is no handler
// that accepts an arbitrary command to execute — that's deliberately
// out of scope here; `processes:*` (Stage 4) is the only path that runs
// a specific program, and always from a persisted row id, never a
// renderer-supplied string.

import { assertSessionId, assertBoundedInteger, assertString } from '../../core/validate.js'
import * as manager from './manager.js'

function assertOptionalCwd(value) {
  if (value === undefined || value === null || value === '') return undefined
  return assertString(value, 'cwd')
}

export function buildTerminalHandlers() {
  return {
    'terminal:create': async (_event, options = {}) => {
      const cwd = assertOptionalCwd(options?.cwd)
      const cols = options?.cols !== undefined ? assertBoundedInteger(options.cols, 'cols') : undefined
      const rows = options?.rows !== undefined ? assertBoundedInteger(options.rows, 'rows') : undefined
      return manager.create({ cwd, cols, rows })
    },

    'terminal:write': async (_event, sessionId, data) => {
      assertSessionId(sessionId, 'sessionId')
      assertString(data, 'data')
      manager.write(sessionId, data)
      return null
    },

    'terminal:resize': async (_event, sessionId, cols, rows) => {
      assertSessionId(sessionId, 'sessionId')
      assertBoundedInteger(cols, 'cols')
      assertBoundedInteger(rows, 'rows')
      manager.resize(sessionId, cols, rows)
      return null
    },

    'terminal:kill': async (_event, sessionId) => {
      assertSessionId(sessionId, 'sessionId')
      manager.kill(sessionId)
      return null
    }
  }
}
