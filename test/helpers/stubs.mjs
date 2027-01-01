// Permite testar módulos do main em Node puro: electron vira stub e
// better-sqlite3 vira adaptador do node:sqlite (Node 22.13+).
// Importar antes do import() do módulo testado.
import { register } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const userData = mkdtempSync(path.join(os.tmpdir(), 'homelab-test-'))
process.on('exit', () => rmSync(userData, { recursive: true, force: true }))

const toUrl = (source) => `data:text/javascript,${encodeURIComponent(source)}`

const electron = toUrl(`
  export const app = { isPackaged: true, getPath: () => ${JSON.stringify(userData)} }
  export const dialog = {}, shell = {}, BrowserWindow = {}
`)

const sqlite = toUrl(`
  import { DatabaseSync } from 'node:sqlite'
  export default class Database {
    constructor(file) { this.db = new DatabaseSync(file) }
    pragma(text) { this.db.exec('PRAGMA ' + text) }
    exec(sql) { this.db.exec(sql) }
    prepare(sql) { return this.db.prepare(sql) }
    transaction(fn) { return fn }
    close() { this.db.close() }
  }
`)

register(toUrl(`
  const stubs = ${JSON.stringify({ electron, 'better-sqlite3': sqlite })}
  export const resolve = (specifier, context, next) =>
    stubs[specifier] ? { url: stubs[specifier], shortCircuit: true } : next(specifier, context)
`))
