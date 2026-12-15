// IPC handlers for the projmon:* channel namespace — Stage 10.
//
// Thin wrapper: validates every input via core/validate.js, then
// delegates to sampler.js / governor.js / settings-service.js. Mirrors
// the buildXHandlers() pattern used by every other module (see
// modules/metrics/handlers.js, modules/actions/handlers.js).

import {
  assertPositiveInteger,
  assertOneOf,
  assertBoolean,
  assertInteger,
  assertOptionalRamLimitMb,
  assertBoundedNumber,
  assertBoundedInteger,
  assertString,
  assertOptionalString
} from '../../core/validate.js'
import * as sampler from './sampler.js'
import * as governor from './governor.js'
import * as settingsService from './settings-service.js'

function assertProjectSettingsPatch(patch) {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
    throw new Error('Expected project settings patch to be an object')
  }
  return {
    priority: assertInteger(patch.priority, 'priority'),
    ramLimitMb: assertOptionalRamLimitMb(patch.ramLimitMb, 'ramLimitMb'),
    autoManage: assertBoolean(patch.autoManage, 'autoManage')
  }
}

function assertGovernorSettingsPatch(patch) {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
    throw new Error('Expected governor settings to be an object')
  }
  return {
    enabled: assertBoolean(patch.enabled, 'enabled'),
    mode: assertOneOf(patch.mode, ['auto', 'ask'], 'mode'),
    memThresholdPercent: assertBoundedNumber(patch.memThresholdPercent, 'memThresholdPercent', { min: 1, max: 100 }),
    pollMs: assertBoundedInteger(patch.pollMs, 'pollMs', { min: 500, max: 60000 })
  }
}

export function buildProjmonHandlers() {
  return {
    'projmon:projectHistory': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return sampler.getProjectHistory(projectId)
    },

    'projmon:latest': async () => sampler.getLatestByProject(),

    'projmon:peaks': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return sampler.getPeaks(projectId)
    },

    'projmon:dailyReports': async (_event, projectId, range) => {
      assertPositiveInteger(projectId, 'projectId')
      const from = range && range.from !== undefined ? assertOptionalString(range.from, 'from') : null
      const to = range && range.to !== undefined ? assertOptionalString(range.to, 'to') : null
      return sampler.getDailyReports(projectId, { from, to })
    },

    'projmon:getProjectSettings': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return settingsService.getProjectSettings(projectId)
    },

    'projmon:setProjectSettings': async (_event, projectId, patch) => {
      assertPositiveInteger(projectId, 'projectId')
      const validated = assertProjectSettingsPatch(patch)
      return settingsService.setProjectSettings(projectId, validated)
    },

    'projmon:getGovernorSettings': async () => settingsService.getGovernorSettings(),

    'projmon:setGovernorSettings': async (_event, patch) => {
      const validated = assertGovernorSettingsPatch(patch)
      const persisted = settingsService.setGovernorSettings(validated)
      governor.applySettings(persisted, sampler.getLatestByProject)
      return persisted
    },

    'projmon:governorRespond': async (_event, requestId, approve) => {
      assertString(requestId, 'requestId')
      assertBoolean(approve, 'approve')
      return governor.respondToRequest(requestId, approve)
    },

    'projmon:start': async () => {
      const samplerState = sampler.start()
      const governorState = governor.start(sampler.getLatestByProject)
      return { sampler: samplerState, governor: governorState }
    },

    'projmon:stop': async () => {
      const samplerState = sampler.stop()
      const governorState = governor.stop()
      return { sampler: samplerState, governor: governorState }
    }
  }
}
