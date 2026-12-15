// Central IPC registration helper.
//
// Wraps `ipcMain.handle` so every handler:
//   - has its channel name validated up front ("domain:action" shape)
//   - cannot be double-registered by accident
//   - always resolves with a uniform envelope: { ok: true, data } or
//     { ok: false, error } — renderer code never has to deal with thrown
//     exceptions crossing the IPC boundary.

import { ipcMain } from 'electron'
import { assertChannelName } from '../core/validate.js'

const registeredChannels = new Set()

/**
 * Registers a map of channel -> handler function with ipcMain.
 * Each handler receives (event, ...args) and may return a value or a
 * Promise. Return value is wrapped as { ok: true, data }. Thrown errors
 * are caught and wrapped as { ok: false, error: message }.
 *
 * @param {Record<string, (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown>} handlers
 */
export function registerHandlers(handlers) {
  for (const [channel, handler] of Object.entries(handlers)) {
    assertChannelName(channel)

    if (registeredChannels.has(channel)) {
      throw new Error(`IPC channel "${channel}" is already registered`)
    }

    if (typeof handler !== 'function') {
      throw new Error(`Handler for "${channel}" must be a function`)
    }

    ipcMain.handle(channel, async (event, ...args) => {
      try {
        const data = await handler(event, ...args)
        return { ok: true, data }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })

    registeredChannels.add(channel)
  }
}

/**
 * Returns the list of currently registered IPC channels. Mainly useful
 * for debugging / tests.
 */
export function listRegisteredChannels() {
  return Array.from(registeredChannels)
}
