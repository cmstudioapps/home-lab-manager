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
return deployService.getDeployInfo(projectId)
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

    // Pasta extra manual (não referenciada no código — a referenciada
    // entra sozinha): sem caminho abre o seletor. Validação no service.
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

    'deploy:includeExtraFolder': async (_event, projectId, name) => {
      assertPositiveInteger(projectId, 'projectId')
      assertOptionalString(name, 'name')
      return deployService.includeExtraFolder(projectId, name)
    },

    'deploy:hasPendingChanges': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return deployService.hasPendingChanges(projectId)
    },

    // options.replaceProductionDb só vem do botão de substituição com
    // confirmação explícita na aba Produção. Sem ele, aplicar preserva
    // o banco de produção — nunca recopia o da pasta original por cima.
    'deploy:run': async (_event, projectId, options) => {
      assertPositiveInteger(projectId, 'projectId')
      if (options !== undefined && options !== null && typeof options !== 'object') {
        throw new Error('options precisa ser um objeto')
      }
      if (options?.replaceProductionDb !== undefined) {
        assertBoolean(options.replaceProductionDb, 'replaceProductionDb')
      }
      // acceptedDataFiles: ids selecionados na tela (um a um ou
      // "aceitar todos"). O service resolve contra a lista real de
      // ignorados — caminho nenhum é aceito daqui.
      if (
        options?.acceptedDataFiles !== undefined &&
        (!Array.isArray(options.acceptedDataFiles) ||
          options.acceptedDataFiles.length > 1000 ||
          options.acceptedDataFiles.some((id) => typeof id !== 'string' || id.length > 1024))
      ) {
        throw new Error('acceptedDataFiles precisa ser uma lista de nomes de arquivos')
      }
      return deployService.deploy(projectId, { listProjectCommandStatuses }, {
        replaceProductionDb: options?.replaceProductionDb === true,
        acceptedDataFiles: options?.acceptedDataFiles
      })
    },

    'deploy:listHistory': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return deployService.listHistory(projectId)
    },

    // options.restoreProductionDb só vem do botão separado "Voltar
    // código e banco", com aviso de perda. Sem ele (padrão), rollback
    // é só código e o banco de produção atual é preservado.
    'deploy:rollback': async (_event, projectId, snapshotId, options) => {
      assertPositiveInteger(projectId, 'projectId')
      assertOptionalString(snapshotId, 'snapshotId')
      if (options !== undefined && options !== null && typeof options !== 'object') {
        throw new Error('options precisa ser um objeto')
      }
      if (options?.restoreProductionDb !== undefined) {
        assertBoolean(options.restoreProductionDb, 'restoreProductionDb')
      }
      return deployService.rollback(projectId, snapshotId ?? null, { listProjectCommandStatuses }, {
        restoreProductionDb: options?.restoreProductionDb === true
      })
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
