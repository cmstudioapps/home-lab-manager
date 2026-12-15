// IPC handlers for the logs:* channel namespace — Stage 5.
//
// Every handler takes a `commandId` (a persisted project_commands row
// id, same convention as `processes:*`) and resolves its projectId via
// commands-service before touching any file — the renderer never
// supplies a raw file path.

import { assertPositiveInteger, assertOneOf, assertOptionalString, assertBoundedInteger } from '../../core/validate.js'
import * as commandsService from '../projects/commands-service.js'
import * as reader from './reader.js'
import * as appender from './appender.js'

function resolveProjectId(commandId) {
  const cmd = commandsService.getCommand(commandId)
  return cmd.projectId
}

export function buildLogsHandlers() {
  return {
    'logs:read': async (_event, commandId, options = {}) => {
      assertPositiveInteger(commandId, 'commandId')
      const projectId = resolveProjectId(commandId)

      const stream = options?.stream ? assertOneOf(options.stream, ['stdout', 'stderr', 'all'], 'stream') : 'all'
      const search = assertOptionalString(options?.search, 'search')
      const limit = options?.limit !== undefined ? assertPositiveInteger(options.limit, 'limit') : undefined
      const before = options?.before !== undefined && options.before !== null
        ? assertBoundedInteger(options.before, 'before', { min: 0, max: Number.MAX_SAFE_INTEGER })
        : undefined

      return reader.readPage(projectId, commandId, { stream, search: search || undefined, limit, before })
    },

    'logs:clear': async (_event, commandId) => {
      assertPositiveInteger(commandId, 'commandId')
      const projectId = resolveProjectId(commandId)
      appender.clearLog(projectId, commandId)
      return null
    }
  }
}
