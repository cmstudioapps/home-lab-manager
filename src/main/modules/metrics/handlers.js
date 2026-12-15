// IPC handlers for the metrics:* channel namespace — Stage 9.
//
// All metrics returned here come from modules/metrics/collector.js,
// which samples REAL host metrics via `systeminformation`. No handler
// in this file fabricates or simulates any value.

import { assertBoundedInteger } from '../../core/validate.js'
import * as collector from './collector.js'

export function buildMetricsHandlers() {
  return {
    'metrics:getLatest': async () => collector.getLatest(),

    'metrics:getHistory': async () => collector.getHistory(),

    'metrics:start': async (_event, intervalMs) => {
      if (intervalMs !== undefined && intervalMs !== null) {
        assertBoundedInteger(intervalMs, 'intervalMs', { min: 250, max: 60000 })
        return collector.start(intervalMs)
      }
      return collector.start()
    },

    'metrics:stop': async () => collector.stop(),

    'metrics:setInterval': async (_event, intervalMs) => {
      assertBoundedInteger(intervalMs, 'intervalMs', { min: 250, max: 60000 })
      return collector.setInterval_(intervalMs)
    }
  }
}
