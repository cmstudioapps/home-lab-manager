// Performance metrics collector — Stage 9.
//
// Polls REAL host metrics via `systeminformation` on an interval and
// keeps a bounded in-memory ring buffer of recent samples. There is NO
// simulated/mock data anywhere in this module: every field either
// comes straight from a `systeminformation` probe or is a delta/rate
// computed from two consecutive real samples. If a probe is
// unavailable on this machine (e.g. `cpuTemperature` on most desktops/
// VMs), the corresponding field is passed through as `null` rather
// than fabricated.
//
// Mirrors the shape of modules/processes/manager.js: a module-level
// listener list + `onEvent(cb)` for the main process to broadcast
// samples to all renderer windows, and a `stop()` export called from
// `before-quit`.

// Preguiçoso: systeminformation só entra quando o Monitor abre.
let siPromise = null
function loadSystemInformation() {
  if (!siPromise) siPromise = import('systeminformation').then((m) => m.default)
  return siPromise
}

/** Ring-buffer cap (samples) kept for history / late subscribers. */
const DEFAULT_HISTORY_CAP = 300

/** Default poll interval, ms. */
const DEFAULT_INTERVAL_MS = 2000

/** How many top processes (by CPU) to include per sample. */
const TOP_PROCESSES_COUNT = 8

/** @type {Array<(payload: object) => void>} */
const listeners = []

/** @type {Array<object>} bounded ring buffer of recent samples */
let history = []

/** @type {number} */
let historyCap = DEFAULT_HISTORY_CAP

/** @type {number} */
let intervalMs = DEFAULT_INTERVAL_MS

/** @type {NodeJS.Timeout | null} */
let timer = null

/** @type {boolean} guards against overlapping polls (processes probe is heavy) */
let polling = false

/** @type {object | null} most recent sample */
let latest = null

/** @type {{ at: number, rx: number, tx: number, readBytes: number, writeBytes: number } | null} */
let prevCounters = null

/**
 * Registers a listener invoked for every new sample. Used by
 * main/index.js to forward samples to all renderer windows via
 * webContents.send. Returns an unsubscribe fn.
 * @param {(payload: object) => void} fn
 */
export function onEvent(fn) {
  listeners.push(fn)
  return () => {
    const idx = listeners.indexOf(fn)
    if (idx >= 0) listeners.splice(idx, 1)
  }
}

function emit(sample) {
  for (const fn of listeners) {
    try {
      fn(sample)
    } catch (err) {
      console.error('metrics: event listener threw', err)
    }
  }
}

/**
 * Runs a probe, returning `null` (instead of throwing) if it fails or
 * is unsupported on this machine. Ensures one failing probe never kills
 * the whole poll cycle. Never substitutes a fabricated value.
 * @param {() => Promise<unknown>} fn
 */
async function safeProbe(fn) {
  try {
    return await fn()
  } catch (err) {
    console.error('metrics: probe failed', err.message)
    return null
  }
}

/**
 * Sums disk IO (rx/wx bytes) across all disks reported by `disksIO`,
 * and network rx/tx bytes across all non-internal interfaces reported
 * by `networkStats`. Returns raw cumulative counters (not rates) — the
 * caller computes deltas against the previous sample.
 */
function sumNetworkCounters(netStats) {
  if (!Array.isArray(netStats)) return { rx: null, tx: null }
  let rx = 0
  let tx = 0
  let any = false
  for (const iface of netStats) {
    if (typeof iface.rx_bytes === 'number' && typeof iface.tx_bytes === 'number') {
      rx += iface.rx_bytes
      tx += iface.tx_bytes
      any = true
    }
  }
  return any ? { rx, tx } : { rx: null, tx: null }
}

/**
 * Takes one real sample from systeminformation. Each probe is guarded
 * independently so a single failure (e.g. no temperature sensor)
 * doesn't abort the whole sample.
 */
async function sampleOnce() {
  const si = await loadSystemInformation()
  const [load, mem, fsSize, disksIO, netStats, temp, procs] = await Promise.all([
    safeProbe(() => si.currentLoad()),
    safeProbe(() => si.mem()),
    safeProbe(() => si.fsSize()),
    safeProbe(() => si.disksIO()),
    safeProbe(() => si.networkStats()),
    safeProbe(() => si.cpuTemperature()),
    safeProbe(() => si.processes())
  ])

  const now = Date.now()

  const cpu = load
    ? {
        currentLoad: load.currentLoad ?? null,
        perCore: Array.isArray(load.cpus) ? load.cpus.map((c) => c.load ?? null) : null
      }
    : { currentLoad: null, perCore: null }

  const ram = mem
    ? {
        total: mem.total ?? null,
        used: mem.active ?? mem.used ?? null,
        free: mem.available ?? mem.free ?? null,
        usedPercent: mem.total ? ((mem.active ?? mem.used ?? 0) / mem.total) * 100 : null,
        swapTotal: mem.swaptotal ?? null,
        swapUsed: mem.swapused ?? null,
        swapUsedPercent: mem.swaptotal ? (mem.swapused / mem.swaptotal) * 100 : null
      }
    : { total: null, used: null, free: null, usedPercent: null, swapTotal: null, swapUsed: null, swapUsedPercent: null }

  // Aggregate real disk usage across mounted filesystems (skip
  // pseudo/duplicate mounts with size 0).
  let disk = { total: null, used: null, free: null, usedPercent: null }
  if (Array.isArray(fsSize) && fsSize.length > 0) {
    const real = fsSize.filter((f) => typeof f.size === 'number' && f.size > 0)
    const total = real.reduce((sum, f) => sum + f.size, 0)
    const used = real.reduce((sum, f) => sum + (f.used || 0), 0)
    if (total > 0) {
      disk = {
        total,
        used,
        free: total - used,
        usedPercent: (used / total) * 100
      }
    }
  }

  const diskIOCounters = disksIO
    ? { readBytes: disksIO.rIO ?? null, writeBytes: disksIO.wIO ?? null }
    : { readBytes: null, writeBytes: null }

  const netCounters = sumNetworkCounters(netStats)

  // Rates: computed as real deltas between this sample and the
  // previous one. On the very first sample there is no previous point,
  // so rates are null (never fabricated/guessed).
  let diskReadRate = null
  let diskWriteRate = null
  let netDownRate = null
  let netUpRate = null

  if (prevCounters) {
    const dtSec = Math.max((now - prevCounters.at) / 1000, 0.001)
    if (diskIOCounters.readBytes != null && prevCounters.readBytes != null) {
      diskReadRate = Math.max(0, (diskIOCounters.readBytes - prevCounters.readBytes) / dtSec)
    }
    if (diskIOCounters.writeBytes != null && prevCounters.writeBytes != null) {
      diskWriteRate = Math.max(0, (diskIOCounters.writeBytes - prevCounters.writeBytes) / dtSec)
    }
    if (netCounters.rx != null && prevCounters.rx != null) {
      netDownRate = Math.max(0, (netCounters.rx - prevCounters.rx) / dtSec)
    }
    if (netCounters.tx != null && prevCounters.tx != null) {
      netUpRate = Math.max(0, (netCounters.tx - prevCounters.tx) / dtSec)
    }
  }

  prevCounters = {
    at: now,
    rx: netCounters.rx,
    tx: netCounters.tx,
    readBytes: diskIOCounters.readBytes,
    writeBytes: diskIOCounters.writeBytes
  }

  // Temperature is honestly passed through as null when the machine
  // has no readable sensor (very common on desktops/VMs) — never
  // fabricated.
  const temperature = temp && typeof temp.main === 'number' && !Number.isNaN(temp.main) ? temp.main : null

  let processCount = null
  let topProcesses = []
  if (procs) {
    processCount = typeof procs.all === 'number' ? procs.all : null
    if (Array.isArray(procs.list)) {
      topProcesses = procs.list
        .slice()
        .sort((a, b) => (b.cpu || 0) - (a.cpu || 0))
        .slice(0, TOP_PROCESSES_COUNT)
        .map((p) => ({
          pid: p.pid,
          name: p.name,
          cpu: typeof p.cpu === 'number' ? p.cpu : null,
          memPercent: typeof p.mem === 'number' ? p.mem : null,
          memRss: typeof p.memRss === 'number' ? p.memRss * 1024 : null // memRss from si is KB
        }))
    }
  }

  return {
    at: now,
    cpu,
    ram,
    disk,
    diskIO: { readRate: diskReadRate, writeRate: diskWriteRate },
    network: { downRate: netDownRate, upRate: netUpRate },
    temperature,
    processCount,
    topProcesses
  }
}

async function pollOnce() {
  if (polling) return // guard against overlapping polls (processes probe is heavy)
  polling = true
  try {
    const sample = await sampleOnce()
    latest = sample
    history.push(sample)
    if (history.length > historyCap) {
      history.splice(0, history.length - historyCap)
    }
    emit(sample)
  } catch (err) {
    console.error('metrics: poll cycle failed', err)
  } finally {
    polling = false
  }
}

/**
 * Starts polling on `intervalMs` (or the currently configured
 * interval). No-op if already running.
 * @param {number} [ms]
 */
export function start(ms) {
  if (typeof ms === 'number' && ms > 0) intervalMs = ms
  if (timer) return { running: true, intervalMs, historyCap }
  // Fire an immediate sample so subscribers don't wait a full interval.
  pollOnce()
  timer = setInterval(pollOnce, intervalMs)
  return { running: true, intervalMs, historyCap }
}

/**
 * Stops polling. Safe to call repeatedly / before polling ever started.
 * Called from main/index.js on `before-quit`.
 */
export function stop() {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  return { running: false, intervalMs, historyCap }
}

/**
 * Changes the poll interval. Restarts the timer if currently running so
 * the new interval takes effect immediately.
 * @param {number} ms
 */
export function setInterval_(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 250) {
    throw new Error('Expected interval to be a number >= 250ms')
  }
  intervalMs = ms
  if (timer) {
    clearInterval(timer)
    timer = global.setInterval(pollOnce, intervalMs)
  }
  return { running: !!timer, intervalMs, historyCap }
}

/**
 * Returns the most recent sample, or null if none has been taken yet.
 */
export function getLatest() {
  return latest
}

/**
 * Returns a shallow copy of the bounded history ring buffer, oldest
 * first.
 */
export function getHistory() {
  return [...history]
}

/**
 * Configures the retention window (max samples kept in history).
 * Trims the buffer immediately if it shrinks below the current length.
 * @param {number} cap
 */
export function setHistoryCap(cap) {
  if (typeof cap !== 'number' || !Number.isInteger(cap) || cap < 10) {
    throw new Error('Expected history cap to be an integer >= 10')
  }
  historyCap = cap
  if (history.length > historyCap) {
    history = history.slice(history.length - historyCap)
  }
}

/**
 * Returns whether the poller is currently running (for diagnostics).
 */
export function isRunning() {
  return !!timer
}
