// IPC handlers for the processes:* channel namespace — Stage 4.
//
// SECURITY: every handler here takes a `commandId` (a positive integer
// referencing a persisted `project_commands` row) and NEVER a raw
// command/exec/args from the renderer. manager.js loads the row from
// SQLite and decides what to spawn; the renderer has no way to inject
// an arbitrary executable or argument list through this surface.

import { assertPositiveInteger } from '../../core/validate.js'
import * as manager from './manager.js'

export function buildProcessesHandlers() {
  return {
    'processes:start': async (_event, commandId) => {
      assertPositiveInteger(commandId, 'commandId')
      return manager.start(commandId)
    },

    'processes:stop': async (_event, commandId) => {
      assertPositiveInteger(commandId, 'commandId')
      return manager.stop(commandId)
    },

    'processes:restart': async (_event, commandId) => {
      assertPositiveInteger(commandId, 'commandId')
      return manager.restart(commandId)
    },

    'processes:status': async (_event, commandId) => {
      assertPositiveInteger(commandId, 'commandId')
      return manager.status(commandId)
    },

    'processes:listStatuses': async () => {
      return manager.listStatuses()
    },

    'processes:outputBuffer': async (_event, commandId) => {
      assertPositiveInteger(commandId, 'commandId')
      return manager.getOutputBuffer(commandId)
    },

    'processes:healthCheck': async (_event, commandId) => {
      assertPositiveInteger(commandId, 'commandId')
      return manager.healthCheckForCommand(commandId)
    }
  }
}
