// Tiny validation helpers used by the IPC router and handlers.
// Kept dependency-free and deliberately small for Stage 1.

/**
 * Asserts that a value is a non-empty string.
 * @param {unknown} value
 * @param {string} name - field name, used in the thrown error message
 * @returns {string}
 */
export function assertString(value, name = 'value') {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`Expected "${name}" to be a non-empty string`)
  }
  return value
}

/**
 * Asserts that a value is one of a fixed set of allowed values.
 * @param {unknown} value
 * @param {readonly unknown[]} allowed
 * @param {string} name
 */
export function assertOneOf(value, allowed, name = 'value') {
  if (!allowed.includes(value)) {
    throw new Error(`Expected "${name}" to be one of [${allowed.join(', ')}], got ${String(value)}`)
  }
  return value
}

/**
 * Asserts that a channel name follows the "domain:action" convention.
 * @param {string} channel
 */
export function assertChannelName(channel) {
  assertString(channel, 'channel')
  if (!/^[a-z0-9]+:[a-z0-9-]+$/i.test(channel)) {
    throw new Error(`Invalid IPC channel name: "${channel}" (expected "domain:action")`)
  }
  return channel
}

/**
 * Asserts that a value is a positive integer (e.g. a db row id).
 * @param {unknown} value
 * @param {string} name
 */
export function assertPositiveInteger(value, name = 'value') {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`Expected "${name}" to be a positive integer, got ${String(value)}`)
  }
  return value
}

/**
 * Asserts that a value is either null/undefined or a non-empty string,
 * returning a normalized value (undefined -> null) for optional text
 * fields such as icon/color/tech.
 * @param {unknown} value
 * @param {string} name
 */
export function assertOptionalString(value, name = 'value') {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw new Error(`Expected "${name}" to be a string or null, got ${typeof value}`)
  }
  return value
}

/**
 * Asserts that a value is either null/undefined or a positive integer
 * (e.g. an optional port number). Allows 0-65535 range for ports.
 * @param {unknown} value
 * @param {string} name
 */
export function assertOptionalPort(value, name = 'value') {
  if (value === undefined || value === null || value === '') return null
  const num = typeof value === 'string' ? Number(value) : value
  if (typeof num !== 'number' || !Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error(`Expected "${name}" to be a valid port (1-65535), got ${String(value)}`)
  }
  return num
}

/**
 * Asserts that a value is a plain object (not null, not an array).
 * @param {unknown} value
 * @param {string} name
 */
export function assertPlainObject(value, name = 'value') {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Expected "${name}" to be an object`)
  }
  return value
}

/**
 * Asserts that a value is an array of non-empty strings (e.g. CLI args).
 * An empty array is valid (no arguments).
 * @param {unknown} value
 * @param {string} name
 */
export function assertStringArray(value, name = 'value') {
  if (!Array.isArray(value)) {
    throw new Error(`Expected "${name}" to be an array of strings`)
  }
  for (const item of value) {
    if (typeof item !== 'string') {
      throw new Error(`Expected every item in "${name}" to be a string`)
    }
  }
  return value
}

/**
 * Asserts that a value is a flat object mapping string keys to string
 * values (e.g. an environment variable map). Returns {} for null/undefined.
 * @param {unknown} value
 * @param {string} name
 */
export function assertStringRecord(value, name = 'value') {
  if (value === undefined || value === null) return {}
  assertPlainObject(value, name)
  for (const [key, val] of Object.entries(value)) {
    if (typeof val !== 'string') {
      throw new Error(`Expected "${name}.${key}" to be a string`)
    }
  }
  return value
}

/**
 * Asserts that a value is either null/undefined, or a boolean/0/1
 * suitable for an `enabled` flag, normalizing to a strict boolean.
 * @param {unknown} value
 * @param {string} name
 */
export function assertBoolean(value, name = 'value') {
  if (typeof value !== 'boolean') {
    throw new Error(`Expected "${name}" to be a boolean`)
  }
  return value
}

/**
 * Asserts that a value is a non-empty string suitable as an opaque
 * session/handle id (e.g. a terminal PTY session id). IDs are always
 * generated server-side and only ever echoed back by the renderer —
 * this just guards against wrong types reaching the registry lookup.
 * @param {unknown} value
 * @param {string} name
 */
export function assertSessionId(value, name = 'value') {
  return assertString(value, name)
}

/**
 * Asserts that a value is either null/undefined (global scope) or a
 * positive integer (a project id). Used by actions:* handlers where
 * `projectId: null` means a global Quick Action.
 * @param {unknown} value
 * @param {string} name
 */
export function assertOptionalPositiveInteger(value, name = 'value') {
  if (value === undefined || value === null) return null
  return assertPositiveInteger(value, name)
}

/**
 * Asserts that a value is a finite integer within [min, max]. Used for
 * PTY cols/rows so a malformed resize/create call can't pass something
 * absurd (a huge number, NaN, a string) down to the native addon.
 * @param {unknown} value
 * @param {string} name
 * @param {{ min?: number, max?: number }} [bounds]
 */
export function assertBoundedInteger(value, name = 'value', { min = 1, max = 1000 } = {}) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Expected "${name}" to be an integer between ${min} and ${max}, got ${String(value)}`)
  }
  return value
}

/**
 * Asserts that a value is an integer (any sign, no bounds) — used for
 * `priority`, where "higher = more protected" is relative and negative
 * values are a legitimate way to deprioritize a project below default.
 * @param {unknown} value
 * @param {string} name
 */
export function assertInteger(value, name = 'value') {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`Expected "${name}" to be an integer, got ${String(value)}`)
  }
  return value
}

/**
 * Asserts that a value is either null/undefined, or a positive integer
 * representing a RAM limit in megabytes (nullable soft per-project
 * limit — see projmon/sampler.js + governor.js).
 * @param {unknown} value
 * @param {string} name
 */
export function assertOptionalRamLimitMb(value, name = 'value') {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`Expected "${name}" to be a positive integer (MB) or null, got ${String(value)}`)
  }
  return value
}

/**
 * Asserts a finite number within [min, max] (e.g. a percentage
 * threshold). Unlike assertBoundedInteger, does not require an integer.
 * @param {unknown} value
 * @param {string} name
 * @param {{ min?: number, max?: number }} [bounds]
 */
export function assertBoundedNumber(value, name = 'value', { min = 0, max = 100 } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`Expected "${name}" to be a number between ${min} and ${max}, got ${String(value)}`)
  }
  return value
}
