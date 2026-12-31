// Automations scheduler — Stage 6.5.
//
// The engine behind the `automations` table. Dispatches to EXISTING
// safe-exec surfaces only:
//   - target_type 'command' -> processManager.start(targetId)   (Stage 4)
//   - target_type 'action'  -> actionsRunner.run(targetId)      (Stage 6)
// There is no new execution primitive here; this module never spawns a
// process itself, it only decides *when* to call `start`/`run` with an
// id that already went through commands-service/actions-service
// validation.
//
// Trigger semantics:
//   - 'app-launch': fires once, shortly after the app is ready.
//   - 'boot': fires at the exact same moment as 'app-launch' — there is
//     no real OS-level boot hook here (Electron apps don't get one
//     cross-platform without extra native tooling). "boot" is honestly
//     just "app-launch" at runtime; what makes it *meaningful* as a
//     boot trigger is the user also enabling "open at login"
//     (app:setLoginItem, Stage 4) so the app (and therefore this
//     automation) actually runs when the computer starts. The renderer
//     surfaces that dependency explicitly — see settings-view.js.
//   - 'schedule': either a `setInterval` (every N minutes) or a daily
//     timer that fires once per local day at HH:MM, re-arming itself
//     for the next day after each fire.
//
// Timer lifecycle: all live timers are kept in a single registry keyed
// by automation id so `reload()` can cleanly tear down and rebuild
// everything after any CRUD change, and `stopAll()` can clear
// everything on before-quit. Each automation also gets a `running`
// guard so an overlapping fire (e.g. a 1-minute interval whose target
// takes longer than a minute) is skipped rather than double-dispatched.

import * as automationsService from './service.js'
import * as processManager from '../processes/manager.js'
import * as actionsRunner from '../actions/runner.js'

/** @type {Map<number, NodeJS.Timeout>} automationId -> active timer (interval or daily re-arm timeout) */
const timers = new Map()

/** @type {Set<number>} automationId currently mid-dispatch, to prevent overlap */
const runningGuard = new Set()

/** @type {Array<(payload: object) => void>} */
const listeners = []

let initialized = false

/**
 * Registers a listener invoked for every automation fire. Used by
 * main/index.js to forward events to all renderer windows via
 * webContents.send on the `automations:event` channel.
 * @param {(payload: object) => void} fn
 * @returns {() => void} unsubscribe
 */
export function onEvent(fn) {
  listeners.push(fn)
  return () => {
    const idx = listeners.indexOf(fn)
    if (idx >= 0) listeners.splice(idx, 1)
  }
}

function emit(payload) {
  for (const fn of listeners) {
    try {
      fn(payload)
    } catch (err) {
      console.error('automations: event listener threw', err)
    }
  }
}

function clearTimer(id) {
  const handle = timers.get(id)
  if (handle) {
    clearTimeout(handle)
    clearInterval(handle)
    timers.delete(id)
  }
}

function clearAllTimers() {
  for (const id of Array.from(timers.keys())) clearTimer(id)
}

/**
 * Dispatches an automation to the existing processManager/actionsRunner
 * by id — the only two execution surfaces this module ever touches.
 * Handles a dangling target (deleted after the automation was created)
 * gracefully: logs + emits a 'skipped' event instead of throwing.
 * @param {object} automation - row from service.listAutomations/get
 * @param {string} reason - 'app-launch' | 'boot' | 'schedule' | 'manual'
 */
async function dispatch(automation, reason) {
  if (runningGuard.has(automation.id)) {
    emit({ type: 'skipped', automationId: automation.id, reason: 'overlap' })
    return
  }

  if (!automationsService.targetExists(automation)) {
    console.error(
      `automations: automation ${automation.id} ("${automation.name}") has a dangling ${automation.targetType} target ${automation.targetId} — skipping`
    )
    emit({ type: 'skipped', automationId: automation.id, reason: 'missing-target' })
    return
  }

  runningGuard.add(automation.id)
  try {
    if (automation.targetType === 'command') {
      processManager.start(automation.targetId)
    } else {
      actionsRunner.run(automation.targetId, 'automatico') // parado: segue o modo produção, ninguém pra perguntar
    }
    const updated = automationsService.markRan(automation.id)
    emit({ type: 'fired', automationId: automation.id, reason, lastRunAt: updated.lastRunAt })
  } catch (err) {
    console.error(`automations: dispatch failed for automation ${automation.id}`, err)
    emit({ type: 'error', automationId: automation.id, reason, error: err.message })
  } finally {
    // Both start() and run() return as soon as the child is spawned
    // (they don't await completion), so release the guard right after
    // dispatch rather than waiting for the underlying process to exit —
    // the guard only needs to prevent a *second scheduler fire* from
    // re-dispatching while this one is still being set up.
    runningGuard.delete(automation.id)
  }
}

/**
 * Arms a daily timer for `automation` that fires once per local day at
 * `dailyTime` (HH:MM), then re-arms itself for the following day after
 * every fire — including the very first one, so it survives indefinitely
 * without drifting (each re-arm recomputes "next HH:MM" from `now`).
 * @param {object} automation
 */
function armDaily(automation) {
  const [hh, mm] = automation.dailyTime.split(':').map(Number)

  function msUntilNext() {
    const now = new Date()
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0)
    if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1)
    return next.getTime() - now.getTime()
  }

  function scheduleNext() {
    const handle = setTimeout(async () => {
      await dispatch(automation, 'schedule')
      scheduleNext()
    }, msUntilNext())
    timers.set(automation.id, handle)
  }

  scheduleNext()
}

/**
 * Arms a repeating interval timer (every `intervalMinutes` minutes).
 * @param {object} automation
 */
const MAX_TIMER_MS = 2147483647 // 2^31 - 1: acima disso o Node corta pra 1ms

function armInterval(automation) {
  // Linhas antigas podem ter intervalMinutes acima do teto atual;
  // clampa em vez de disparar em loop por overflow do timer.
  const minutes = Math.min(automation.intervalMinutes, automationsService.MAX_INTERVAL_MINUTES)
  const intervalMs = minutes * 60 * 1000
  let deadline = Date.now() + intervalMs
  const scheduleChunk = () => {
    const remaining = deadline - Date.now()
    const handle = setTimeout(() => {
      if (Date.now() >= deadline) {
        deadline = Date.now() + intervalMs
        dispatch(automation, 'schedule')
      }
      scheduleChunk()
    }, Math.min(Math.max(remaining, 0), MAX_TIMER_MS))
    timers.set(automation.id, handle)
  }
  scheduleChunk()
}

/**
 * Builds timers for every enabled 'schedule' automation. Does NOT touch
 * app-launch/boot automations — those only ever fire once, at init().
 */
function armSchedules(automations) {
  for (const automation of automations) {
    if (!automation.enabled || automation.triggerType !== 'schedule') continue
    if (automation.scheduleKind === 'interval') armInterval(automation)
    else if (automation.scheduleKind === 'daily') armDaily(automation)
  }
}

/**
 * Fires every enabled app-launch/boot automation once, staggered by a
 * small delay between each so a burst of automations doesn't hammer the
 * process manager/actions runner in the same tick.
 */
async function fireLaunchTriggers(automations) {
  const launchy = automations.filter((a) => a.enabled && (a.triggerType === 'app-launch' || a.triggerType === 'boot'))
  const STAGGER_MS = 300
  for (let i = 0; i < launchy.length; i++) {
    const automation = launchy[i]
    setTimeout(() => {
      dispatch(automation, automation.triggerType)
    }, i * STAGGER_MS)
  }
}

/**
 * Call once during app bootstrap, AFTER the db + IPC handlers are
 * ready. Fires app-launch/boot automations once and arms schedule
 * timers for the rest.
 */
export async function init() {
  if (initialized) return
  initialized = true
  const automations = automationsService.listAutomations()
  await fireLaunchTriggers(automations)
  armSchedules(automations)
}

/**
 * Tears down every live timer and rebuilds them from the current DB
 * state. Call after any automation CRUD change (create/update/delete/
 * setEnabled) so edits take effect immediately without an app restart.
 * Deliberately does NOT re-fire app-launch/boot automations — those are
 * "once per app session" by definition, not "once per edit".
 */
export function reload() {
  clearAllTimers()
  const automations = automationsService.listAutomations()
  armSchedules(automations)
}

/**
 * Manually fires a single automation right now regardless of its
 * trigger type or enabled flag — used by the UI's "test" / run-now
 * button. Still goes through the same dangling-target guard and still
 * updates last_run_at.
 * @param {number} automationId
 */
export async function runNow(automationId) {
  const automation = automationsService.getAutomation(automationId)
  await dispatch(automation, 'manual')
  return automationsService.getAutomation(automationId)
}

/**
 * Clears every live timer. Call from before-quit so no interval/timeout
 * keeps the event loop alive after the window closes.
 */
export function stopAll() {
  clearAllTimers()
  initialized = false
}
