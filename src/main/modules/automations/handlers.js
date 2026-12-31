// IPC handlers for the automations:* channel namespace — Stage 6.5.
//
// SECURITY: these handlers never accept a raw command/exec/args from
// the renderer. `targetType`/`targetId` reference an EXISTING
// project_commands or actions row (validated by service.js); dispatch
// at fire-time goes through scheduler.js, which calls the same
// processManager.start()/actionsRunner.run() every other feature uses.
// There is no code path from renderer input to an arbitrary
// executable/argv added by this module.

import {
  assertPositiveInteger,
  assertString,
  assertOptionalString,
  assertBoolean,
  assertPlainObject,
  assertOneOf
} from '../../core/validate.js'
import * as automationsService from './service.js'
import * as scheduler from './scheduler.js'

const TRIGGER_TYPES = ['app-launch', 'boot', 'schedule']
const SCHEDULE_KINDS = ['interval', 'daily']
const TARGET_TYPES = ['command', 'action']

/**
 * Validates the shape of a create/update automation payload in-place.
 * Mutates nothing in service.js — just guards the IPC boundary before
 * handing off a plain object. `partial` skips fields the caller didn't
 * send (used for update, where service.js merges with the current row).
 * @param {unknown} input
 * @param {{ partial?: boolean }} [opts]
 */
function sanitizeAutomationInput(input, { partial = false } = {}) {
  assertPlainObject(input, 'input')
  const out = {}

  if (!partial || input.name !== undefined) {
    out.name = assertString(input.name, 'name')
  }
  if (!partial || input.enabled !== undefined) {
    out.enabled = input.enabled === undefined ? true : assertBoolean(Boolean(input.enabled), 'enabled')
  }
  if (!partial || input.triggerType !== undefined) {
    out.triggerType = assertOneOf(input.triggerType, TRIGGER_TYPES, 'triggerType')
  }
  if (!partial || input.scheduleKind !== undefined) {
    out.scheduleKind =
      input.scheduleKind === undefined || input.scheduleKind === null
        ? null
        : assertOneOf(input.scheduleKind, SCHEDULE_KINDS, 'scheduleKind')
  }
  if (!partial || input.intervalMinutes !== undefined) {
    if (input.intervalMinutes === undefined || input.intervalMinutes === null) {
      out.intervalMinutes = null
    } else {
      if (
        typeof input.intervalMinutes !== 'number' ||
        !Number.isInteger(input.intervalMinutes) ||
        input.intervalMinutes <= 0 ||
        input.intervalMinutes > automationsService.MAX_INTERVAL_MINUTES
      ) {
        throw new Error(`intervalMinutes must be an integer between 1 and ${automationsService.MAX_INTERVAL_MINUTES}`)
      }
      out.intervalMinutes = input.intervalMinutes
    }
  }
  if (!partial || input.dailyTime !== undefined) {
    out.dailyTime = assertOptionalString(input.dailyTime, 'dailyTime')
  }
  if (!partial || input.targetType !== undefined) {
    out.targetType = assertOneOf(input.targetType, TARGET_TYPES, 'targetType')
  }
  if (!partial || input.targetId !== undefined) {
    out.targetId = assertPositiveInteger(input.targetId, 'targetId')
  }

  return out
}

export function buildAutomationsHandlers() {
  return {
    'automations:list': async () => {
      return automationsService.listAutomations()
    },

    'automations:listTargets': async () => {
      return automationsService.listTargets()
    },

    'automations:create': async (_event, input) => {
      const sanitized = sanitizeAutomationInput(input, { partial: false })
      const created = automationsService.createAutomation(sanitized)
      scheduler.reload()
      return created
    },

    'automations:update': async (_event, id, patch) => {
      assertPositiveInteger(id, 'id')
      const sanitized = sanitizeAutomationInput(patch ?? {}, { partial: true })
      const updated = automationsService.updateAutomation(id, sanitized)
      scheduler.reload()
      return updated
    },

    'automations:delete': async (_event, id) => {
      assertPositiveInteger(id, 'id')
      const result = automationsService.deleteAutomation(id)
      scheduler.reload()
      return result
    },

    'automations:setEnabled': async (_event, id, enabled) => {
      assertPositiveInteger(id, 'id')
      assertBoolean(enabled, 'enabled')
      const updated = automationsService.setEnabled(id, enabled)
      scheduler.reload()
      return updated
    },

    'automations:runNow': async (_event, id) => {
      assertPositiveInteger(id, 'id')
      return scheduler.runNow(id)
    }
  }
}
