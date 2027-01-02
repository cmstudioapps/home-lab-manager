// IPC handlers for the projects:* channel namespace. Registered via
// ipc/router.js#registerHandlers from main/index.js, following the same
// envelope + validation conventions as ipc/handlers.js.

import fs from 'node:fs'
import path from 'node:path'
import { dialog, shell, BrowserWindow } from 'electron'
import {
  assertString,
  assertPositiveInteger,
  assertOptionalString,
  assertOptionalPort,
  assertPlainObject,
  assertStringArray,
  assertStringRecord,
  assertBoolean
} from '../../core/validate.js'
import * as projectsService from './service.js'
import * as commandsService from './commands-service.js'
import { readPackageScripts } from './scripts.js'
import * as processManager from '../processes/manager.js'
import * as actionsService from '../actions/service.js'
import * as actionsRunner from '../actions/runner.js'

/**
 * Validates the shared "create/update" project payload shape. Returns a
 * normalized object; throws on anything malformed.
 * @param {unknown} input
 * @param {{ requireName?: boolean, requireDirectory?: boolean }} opts
 */
function normalizeProjectInput(input, { requireName = false, requireDirectory = false } = {}) {
  assertPlainObject(input, 'project')
  const out = {}

  if (requireName || input.name !== undefined) {
    out.name = assertString(input.name, 'name')
  }
  if (requireDirectory || input.directory !== undefined) {
    out.directory = assertString(input.directory, 'directory')
  }
  if (input.icon !== undefined) out.icon = assertOptionalString(input.icon, 'icon')
  if (input.color !== undefined) out.color = assertOptionalString(input.color, 'color')
  if (input.tech !== undefined) out.tech = assertOptionalString(input.tech, 'tech')
  if (input.port !== undefined) out.port = assertOptionalPort(input.port, 'port')
  if (input.status !== undefined) out.status = assertString(input.status, 'status')

  return out
}

/**
 * Validates the shared add/edit manual-command payload shape. `args`
 * and `env` are always kept as a real array / flat string record — this
 * is what guarantees exec+args stay separate from a shell string all
 * the way down to the database row.
 * @param {unknown} input
 * @param {{ requireLabel?: boolean, requireCommand?: boolean }} opts
 */

export function parseCommandLine(commandLine) {
  const tokens=[]; let current=""; let quote=null; let started=false;
  for (let i=0;i<commandLine.length;i+=1) {
    const ch=commandLine[i];
    if (quote) {
      if (ch===quote) { quote=null; continue; }
      if (ch===String.fromCharCode(92) && quote===String.fromCharCode(34) && i+1<commandLine.length) { current+=commandLine[i+1]; i+=1; continue; }
      current+=ch; continue;
    }
    if (ch===String.fromCharCode(39)||ch===String.fromCharCode(34)) { quote=ch; started=true; continue; }
    if (ch===String.fromCharCode(92) && i+1<commandLine.length) { current+=commandLine[i+1]; started=true; i+=1; continue; }
    if (/\s/.test(ch)) { if (started||current) { tokens.push(current); current=""; started=false; } continue; }
    if ("|&;<>`".includes(ch)||(ch==="$"&&commandLine[i+1]==="(")) throw new Error("Operadores de shell (|, &&, ;, >, <) nao sao suportados. Informe um unico comando, ex.: npm start");
    current+=ch; started=true;
  }
  if (quote) throw new Error("Aspas nao fechadas no comando. Confira e tente de novo.");
  if (started||current) tokens.push(current);
  if (!tokens.length||!tokens[0]) throw new Error("Informe o comando, ex.: npm start");
  return { command: tokens[0], args: tokens.slice(1) };
}

function normalizeManualCommandInput(input, { requireLabel = false, requireCommand = false } = {}) {
  if (typeof input.commandLine === "string") {
    const commandLine=input.commandLine.trim();
    if (!commandLine) throw new Error("Informe o comando, ex.: npm start");
    if (commandLine.length>2000) throw new Error("Comando muito longo (max. 2000 caracteres).");
    const parsed=parseCommandLine(commandLine);
    const cwdRaw=typeof input.cwd==="string"?input.cwd.trim():"";
    if (!cwdRaw) throw new Error("Informe onde executar: a pasta em que o comando roda.");
    const cwd=path.resolve(cwdRaw);
    let stat=null; try { stat=fs.statSync(cwd); } catch { stat=null; }
    if (!stat||!stat.isDirectory()) throw new Error("A pasta em Onde executar nao existe: "+cwd);
    return { label: commandLine.slice(0,200), command: parsed.command, args: parsed.args, cwd, env: input.env, healthUrl: input.healthUrl };
  }
  assertPlainObject(input, 'command')
  const out = {}

  if (requireLabel || input.label !== undefined) {
    out.label = assertString(input.label, 'label')
  }
  if (requireCommand || input.command !== undefined) {
    out.command = assertString(input.command, 'command')
  }
  if (requireCommand || input.args !== undefined) {
    out.args = assertStringArray(input.args ?? [], 'args')
  }
  if (input.cwd !== undefined) out.cwd = assertOptionalString(input.cwd, 'cwd')
  if (input.env !== undefined) out.env = assertStringRecord(input.env, 'env')
  if (input.healthUrl !== undefined) out.healthUrl = assertOptionalString(input.healthUrl, 'healthUrl')

  return out
}

/**
 * Lança erro se houver processo em execução. Excluir o cadastro nesse
 * estado deixaria o processo ativo sem controle pela interface.
 * @param {{ status: string }[]} statuses
 * @param {string} message
 */
export function assertNoneRunning(statuses, message) {
  if (statuses.some((s) => s.status === 'running' || s.status === 'starting')) throw new Error(message)
}

export function buildProjectsHandlers() {
  return {
    'projects:list': () => projectsService.listProjects(),

    'projects:create': async (_event, input) => {
      const normalized = normalizeProjectInput(input, { requireName: true, requireDirectory: true })
      return projectsService.createProject(normalized)
    },

    'projects:update': async (_event, id, patch) => {
      assertPositiveInteger(id, 'id')
      const normalized = normalizeProjectInput(patch ?? {})
      return projectsService.updateProject(id, normalized)
    },

    'projects:delete': async (_event, id) => {
      assertPositiveInteger(id, 'id')
      assertNoneRunning(
        [
          ...commandsService.listCommands(id).map((c) => processManager.status(c.id)),
          ...actionsService.listActions({ projectId: id }).map((a) => actionsRunner.status(a.id))
        ],
        'Este projeto ainda tem servidor ou ação rodando. Pare antes de remover o projeto.'
      )
      return projectsService.deleteProject(id)
    },

    'projects:detectTech': async (_event, directory) => {
      assertString(directory, 'directory')
      return projectsService.detectTech(directory)
    },

    'projects:scanDataFiles': async (_event, target) => {
      let directory
      if (typeof target === 'number') {
        directory = projectsService.projectDirectoryById(target)
      } else {
        directory = assertString(target, 'directory')
      }
      return projectsService.scanDataFiles(directory)
    },

    // Baixar uma cópia de um arquivo de dados (banco SQLite ou JSON)
    // pra onde o usuário escolher. Só leitura na origem; banco em WAL
    // leva -wal/-shm junto pra cópia não nascer inconsistente.
    'projects:downloadDataFile': async (event, filePath) => {
      assertString(filePath, 'filePath')
      const ext = path.extname(filePath).toLowerCase()
      if (!['.db', '.sqlite', '.sqlite3', '.json'].includes(ext)) {
        throw new Error('Só dá pra baixar banco (.db/.sqlite) ou arquivo JSON.')
      }
      if (!fs.existsSync(filePath)) throw new Error('Arquivo não encontrado.')
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await dialog.showSaveDialog(win, {
        title: 'Baixar cópia do arquivo',
        defaultPath: path.basename(filePath)
      })
      if (result.canceled || !result.filePath) return { canceled: true }
      await fs.promises.copyFile(filePath, result.filePath)
      const extras = []
      if (ext !== '.json') {
        for (const suffix of ['-wal', '-shm']) {
          if (fs.existsSync(filePath + suffix)) {
            await fs.promises.copyFile(filePath + suffix, result.filePath + suffix)
            extras.push(suffix)
          }
        }
      }
      return { canceled: false, destPath: result.filePath, extras }
    },

    'projects:openInFolder': async (_event, target) => {
      // `target` may be a directory path (card action) or a specific
      // file path (reveal a .db file) — both go through showItemInFolder
      // so the OS file manager highlights the right entry. For a bare
      // directory we open it directly instead, since there's nothing to
      // "reveal" inside its own parent.
      assertString(target, 'target')
      if (target.endsWith('/') || !/\.[^/.]+$/.test(target)) {
        const error = await shell.openPath(target)
        if (error) throw new Error(error)
        return { opened: target }
      }
      shell.showItemInFolder(target)
      return { revealed: target }
    },

    'projects:pickDirectory': async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await dialog.showOpenDialog(win, {
        properties: ['openDirectory']
      })
      if (result.canceled || result.filePaths.length === 0) {
        return { canceled: true, directory: null }
      }
      return { canceled: false, directory: result.filePaths[0] }
    },

    // -----------------------------------------------------------------
    // Commands (Stage 3) — read package.json scripts and persist which
    // ones (plus any manual entries) are registered as runnable
    // commands. No process is ever spawned here; that's Stage 4.
    // -----------------------------------------------------------------

    'commands:readPackageScripts': async (_event, target) => {
      let directory
      if (typeof target === 'number') {
        directory = projectsService.projectDirectoryById(target)
      } else {
        directory = assertString(target, 'directory')
      }
      return readPackageScripts(directory)
    },

    'commands:list': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return commandsService.listCommands(projectId)
    },

    'commands:addFromScripts': async (_event, projectId, scriptNames, packageManager) => {
      assertPositiveInteger(projectId, 'projectId')
      assertStringArray(scriptNames, 'scriptNames')
      const pm = assertOptionalString(packageManager, 'packageManager') || 'npm'
      return commandsService.addCommandsFromScripts(projectId, scriptNames, pm)
    },

    'commands:addManual': async (_event, projectId, input) => {
      assertPositiveInteger(projectId, 'projectId')
      const normalized = normalizeManualCommandInput(input, { requireLabel: true, requireCommand: true })
      return commandsService.addManualCommand(projectId, normalized)
    },

    'commands:update': async (_event, id, patch) => {
      assertPositiveInteger(id, 'id')
      const normalized = normalizeManualCommandInput(patch ?? {})
      return commandsService.updateCommand(id, normalized)
    },

    'commands:delete': async (_event, id) => {
      assertPositiveInteger(id, 'id')
      assertNoneRunning([processManager.status(id)], 'Este comando está rodando. Pare antes de excluir.')
      return commandsService.deleteCommand(id)
    },

    'commands:setEnabled': async (_event, id, enabled) => {
      assertPositiveInteger(id, 'id')
      assertBoolean(enabled, 'enabled')
      return commandsService.setCommandEnabled(id, enabled)
    }
  }
}
