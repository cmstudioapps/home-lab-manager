// IPC handlers for the "production mode" / deploy feature. Depends on
// commandsService + processManager only here (not in service.js) to
// avoid a circular import between deploy/service.js and
// processes/manager.js — service.js's resolveEffectiveCwd() is the only
// thing processes/manager.js needs, and it has no dependency back.

import { dialog, shell, BrowserWindow } from 'electron'
import * as deployService from './service.js'
import * as commandsService from '../projects/commands-service.js'
import * as processManager from '../processes/manager.js'
import { assertPositiveInteger, assertBoolean, assertOptionalString } from '../../core/validate.js'

function listProjectCommandStatuses(projectId) {
  return commandsService.listCommands(projectId).map((cmd) => processManager.status(cmd.id).status)
}

export function buildDeployHandlers() {
  return {
    'deploy:getInfo': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return {
        ...deployService.getProjectDeploySettings(projectId),
        hasDeployment: deployService.hasDeployment(projectId)
      }
    },

    'deploy:setProductionMode': async (_event, projectId, enabled) => {
      assertPositiveInteger(projectId, 'projectId')
      assertBoolean(enabled, 'enabled')
      return deployService.setProductionMode(projectId, enabled)
    },

    'deploy:setIncludeJson': async (_event, projectId, enabled) => {
      assertPositiveInteger(projectId, 'projectId')
      assertBoolean(enabled, 'enabled')
      return deployService.setDeployIncludeJson(projectId, enabled)
    },

    'deploy:setIncludeSqlite': async (_event, projectId, enabled) => {
      assertPositiveInteger(projectId, 'projectId')
      assertBoolean(enabled, 'enabled')
      return deployService.setDeployIncludeSqlite(projectId, enabled)
    },

    'deploy:setProductionDbSource': async (_event, projectId, dbPath) => {
      assertPositiveInteger(projectId, 'projectId')
      assertOptionalString(dbPath, 'dbPath')
      return deployService.setProductionDbSource(projectId, dbPath ?? null)
    },

    // Pasta extra: sem caminho abre o seletor; com caminho (sugestão
    // detectada no código) adiciona direto. Validação no service.
    'deploy:addExtraFolder': async (event, projectId, sourcePath) => {
      assertPositiveInteger(projectId, 'projectId')
      assertOptionalString(sourcePath, 'sourcePath')
      if (sourcePath) return deployService.addExtraFolder(projectId, sourcePath)
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await dialog.showOpenDialog(win, {
        title: 'Escolha a pasta extra (irmã do projeto, ex.: siteweb)',
        properties: ['openDirectory']
      })
      if (result.canceled || result.filePaths.length === 0) return { canceled: true }
      return { canceled: false, ...deployService.addExtraFolder(projectId, result.filePaths[0]) }
    },

    'deploy:removeExtraFolder': async (_event, projectId, name) => {
      assertPositiveInteger(projectId, 'projectId')
      assertOptionalString(name, 'name')
      return deployService.removeExtraFolder(projectId, name)
    },

    'deploy:suggestExtraFolders': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return deployService.suggestExtraFolders(projectId)
    },

    'deploy:hasPendingChanges': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return deployService.hasPendingChanges(projectId)
    },

    'deploy:run': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return deployService.deploy(projectId, { listProjectCommandStatuses })
    },

    'deploy:listHistory': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return deployService.listHistory(projectId)
    },

    'deploy:rollback': async (_event, projectId, snapshotId) => {
      assertPositiveInteger(projectId, 'projectId')
      assertOptionalString(snapshotId, 'snapshotId')
      return deployService.rollback(projectId, snapshotId ?? null, { listProjectCommandStatuses })
    },

    'deploy:openSnapshot': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      if (!deployService.hasDeployment(projectId)) {
        throw new Error('Nada aplicado ainda neste projeto. Use "Aplicar alterações" primeiro.')
      }
      const dir = deployService.currentSnapshotDir(projectId)
      const error = await shell.openPath(dir)
      if (error) throw new Error(error)
      return { opened: dir }
    },

    'deploy:exportFolder': async (event, projectId, projectName) => {
      assertPositiveInteger(projectId, 'projectId')
      assertOptionalString(projectName, 'projectName')
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await dialog.showOpenDialog(win, {
        title: 'Escolha onde exportar a versão implantada',
        properties: ['openDirectory', 'createDirectory']
      })
      if (result.canceled || result.filePaths.length === 0) return { canceled: true }
      const { destDir } = await deployService.exportDeployment(
        projectId,
        result.filePaths[0],
        projectName || `projeto-${projectId}`
      )
      return { canceled: false, destDir }
    }
  }
}
