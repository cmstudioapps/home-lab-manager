import { parseCommandLine, assertNoneRunning } from '../projects/handlers.js';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
// IPC handlers for the actions:* channel namespace — Stage 6.
//
// SECURITY: `actions:run`/`actions:stop`/`actions:output` take an
// `actionId` (a positive integer referencing a persisted `actions` row)
// and NEVER a raw command/exec/args from the renderer. runner.js loads
// the row from SQLite and decides what to spawn; the renderer has no
// way to inject an arbitrary executable or argument list through this
// surface. `actions:create`/`actions:update` accept structured fields
// (name/command/args array/cwd/env object/...) which service.js
// validates — never a single shell string.

import {
  assertPositiveInteger,
  assertOptionalPositiveInteger,
  assertString,
  assertOptionalString,
  assertStringArray,
  assertStringRecord,
  assertBoolean,
  assertPlainObject
} from '../../core/validate.js'
import * as actionsService from './service.js'
import * as runner from './runner.js'

/**
 * Validates the shape of a create/update action payload in-place,
 * normalizing optional fields. Mutates nothing in `service.js` — just
 * guards the IPC boundary before handing off a plain object.
 * @param {unknown} input
 * @param {{ partial?: boolean }} [opts]
 */
function sanitizeActionInput(input, { partial = false } = {}) {
  if (input && typeof input === "object" && typeof input.commandLine === "string") {
    const commandLine = input.commandLine.trim();
    if (!commandLine) throw new Error("Informe o comando, ex.: npm run build");
    const parsed = parseCommandLine(commandLine);
    const cwdRaw = typeof input.cwd === "string" ? input.cwd.trim() : "";
    // Vazio em ação de projeto = pasta vigente (segue isolado/original
    // ao rodar). Ação global não tem projeto: caminho é obrigatório.
    if (!cwdRaw && !input.projectId) throw new Error("Informe onde executar: a pasta em que o comando roda.");
    const cwd = cwdRaw ? resolve(cwdRaw) : null;
    if (cwd && (!existsSync(cwd) || !statSync(cwd).isDirectory())) throw new Error("A pasta em Onde executar nao existe: " + cwd);
    input = { ...input, name: (typeof input.name === "string" && input.name.trim()) || commandLine.slice(0, 200), command: parsed.command, args: parsed.args, cwd };
  }
  assertPlainObject(input, 'input')
  const out = {}

  if (!partial || input.projectId !== undefined) {
    out.projectId = assertOptionalPositiveInteger(input.projectId, 'projectId')
  }
  if (!partial || input.name !== undefined) {
    out.name = assertString(input.name, 'name')
  }
  if (!partial || input.icon !== undefined) {
    out.icon = assertOptionalString(input.icon, 'icon')
  }
  if (!partial || input.description !== undefined) {
    out.description = assertOptionalString(input.description, 'description')
  }
  if (!partial || input.command !== undefined) {
    out.command = assertString(input.command, 'command')
  }
  if (!partial || input.args !== undefined) {
    out.args = assertStringArray(input.args ?? [], 'args')
  }
  if (!partial || input.cwd !== undefined) {
    out.cwd = assertOptionalString(input.cwd, 'cwd')
  }
  if (!partial || input.env !== undefined) {
    out.env = assertStringRecord(input.env, 'env')
  }
  if (!partial || input.confirm !== undefined) {
    out.confirm = input.confirm === undefined ? false : assertBoolean(Boolean(input.confirm), 'confirm')
  }
  if (!partial || input.showOutput !== undefined) {
    out.showOutput = input.showOutput === undefined ? true : assertBoolean(Boolean(input.showOutput), 'showOutput')
  }
  if (!partial || input.sortOrder !== undefined) {
    if (input.sortOrder !== undefined && input.sortOrder !== null) {
      if (typeof input.sortOrder !== 'number' || !Number.isInteger(input.sortOrder)) {
        throw new Error('sortOrder must be an integer')
      }
      out.sortOrder = input.sortOrder
    }
  }

  return out
}

export function buildActionsHandlers() {
  return {
    'actions:list': async (_event, projectId) => {
      const normalized = assertOptionalPositiveInteger(projectId, 'projectId')
      return actionsService.listActions({ projectId: normalized })
    },

    'actions:listGlobal': async () => {
      return actionsService.listGlobalActions()
    },

    'actions:create': async (_event, input) => {
      const sanitized = sanitizeActionInput(input, { partial: false })
      return actionsService.createAction(sanitized)
    },

    'actions:update': async (_event, id, patch) => {
      assertPositiveInteger(id, 'id')
      const sanitized = sanitizeActionInput(patch ?? {}, { partial: true })
      return actionsService.updateAction(id, sanitized)
    },

    'actions:delete': async (_event, id) => {
      assertPositiveInteger(id, 'id')
      assertNoneRunning([runner.status(id)], 'Esta ação está rodando. Pare antes de excluir.')
      return actionsService.deleteAction(id)
    },

    'actions:run': async (_event, actionId, escolha) => {
      assertPositiveInteger(actionId, 'actionId')
      if (escolha !== undefined && escolha !== null && !['isolada', 'original'].includes(escolha)) {
        throw new Error('escolha deve ser "isolada" ou "original"')
      }
      return runner.run(actionId, escolha ?? null)
    },

    'actions:stop': async (_event, actionId) => {
      assertPositiveInteger(actionId, 'actionId')
      return runner.stop(actionId)
    },

    'actions:status': async (_event, actionId) => {
      assertPositiveInteger(actionId, 'actionId')
      return runner.status(actionId)
    },

    'actions:output': async (_event, actionId) => {
      assertPositiveInteger(actionId, 'actionId')
      return runner.getOutputBuffer(actionId)
    }
  }
}

/**
 * Before-quit cleanup hook, mirroring processManager.stopAll() /
 * terminalManager.killAll(). Exported so main/index.js can call it
 * alongside the other module cleanups.
 */
export async function stopAll() {
  return runner.stopAll()
}
