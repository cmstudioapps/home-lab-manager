// IPC handlers for tunnel:* — per-project internet publishing.
// The renderer only ever passes a projectId (and the guided-setup
// answers); it never supplies a command, a path or a token.

import { assertPositiveInteger, assertPlainObject } from '../../core/validate.js'
import * as tunnel from './service.js'

export function buildTunnelHandlers() {
  return {
    'tunnel:getState': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return tunnel.getState(projectId)
    },
    'tunnel:listStates': async () => tunnel.listStates(),
    'tunnel:configure': async (_event, projectId, input) => {
      assertPositiveInteger(projectId, 'projectId')
      assertPlainObject(input ?? {}, 'config')
      return tunnel.configure(projectId, input ?? {})
    },
    'tunnel:start': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return tunnel.start(projectId)
    },
    'tunnel:stop': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return tunnel.stop(projectId)
    }
  }
}
