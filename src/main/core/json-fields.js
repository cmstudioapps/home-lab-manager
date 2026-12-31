// Guarded parsing for the JSON text columns that store a command's
// args/env (`project_commands.args`, `actions.env`, …). One corrupt
// row (hand-edited DB, partial write, older bug) must not take down
// every list/start that touches it with a raw SyntaxError: args fall
// back to [] and env to {}, and non-string entries are dropped —
// spawn() would reject them anyway, just later and less clearly.

/** @param {unknown} raw - JSON text from the DB @returns {string[]} */
export function parseArgsJson(raw) {
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((a) => typeof a === 'string')
  } catch {
    return []
  }
}

/** @param {unknown} raw - JSON text from the DB @returns {Record<string, string>} */
export function parseEnvJson(raw) {
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const env = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string') env[key] = value
    }
    return env
  } catch {
    return {}
  }
}
