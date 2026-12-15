// Read-only package.json script discovery — Stage 3.
//
// `readPackageScripts` never writes to the inspected project directory;
// it only reads `package.json` (and probes for lockfiles) to let the
// user pick which npm scripts become registered, runnable commands
// (persisted in `project_commands`, actually executed starting Stage 4).

import { promises as fs } from 'node:fs'
import path from 'node:path'

const LOCKFILE_TO_MANAGER = [
  { file: 'pnpm-lock.yaml', manager: 'pnpm' },
  { file: 'yarn.lock', manager: 'yarn' },
  { file: 'package-lock.json', manager: 'npm' }
]

/**
 * Detects the package manager for a directory by lockfile presence.
 * Falls back to 'npm' when no lockfile is found. Read-only.
 * @param {string} directory - absolute, already-resolved directory
 * @returns {Promise<'npm'|'pnpm'|'yarn'>}
 */
async function detectPackageManager(directory) {
  for (const { file, manager } of LOCKFILE_TO_MANAGER) {
    try {
      await fs.access(path.join(directory, file))
      return manager
    } catch {
      // lockfile not present — keep checking
    }
  }
  return 'npm'
}

/**
 * Reads and parses `<directory>/package.json` (read-only) and returns
 * its declared scripts plus the detected package manager. Never writes
 * to package.json or any other file.
 *
 * @param {string} directory
 * @returns {Promise<{ scripts: { name: string, raw: string }[], packageManager: 'npm'|'pnpm'|'yarn', hasPackageJson: boolean }>}
 */
export async function readPackageScripts(directory) {
  const resolved = path.resolve(directory)
  const pkgPath = path.join(resolved, 'package.json')

  let raw
  try {
    raw = await fs.readFile(pkgPath, 'utf-8')
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { scripts: [], packageManager: 'npm', hasPackageJson: false }
    }
    throw new Error(`Failed to read package.json: ${err.message}`)
  }

  let pkg
  try {
    pkg = JSON.parse(raw)
  } catch (err) {
    throw new Error(`Invalid package.json: ${err.message}`)
  }

  const scriptsObj = pkg && typeof pkg.scripts === 'object' && pkg.scripts !== null ? pkg.scripts : {}
  const scripts = Object.entries(scriptsObj)
    .filter(([, value]) => typeof value === 'string')
    .map(([name, rawScript]) => ({ name, raw: rawScript }))

  const packageManager = await detectPackageManager(resolved)

  return { scripts, packageManager, hasPackageJson: true }
}
