// IPC handlers editors:* — abrir pasta original ou cópia isolada no
// editor. O renderer só manda projectId + editorId; o caminho é
// resolvido aqui no main (nunca vem solto da tela).

import * as editorsService from './service.js'
import * as projectsService from '../projects/service.js'
import * as deployService from '../deploy/service.js'
import { assertPositiveInteger, assertString } from '../../core/validate.js'

export function buildEditorsHandlers() {
  return {
    'editors:list': async () =>
      editorsService.listInstalledEditors().map(({ id, label }) => ({ id, label })),

    'editors:openProject': async (_event, projectId, editorId) => {
      assertPositiveInteger(projectId, 'projectId')
      assertString(editorId, 'editorId')
      const project = projectsService.getProject(projectId)
      if (!project) throw new Error('Projeto não encontrado.')
      return editorsService.openInEditor(editorId, project.directory)
    },

    'editors:openSnapshot': async (_event, projectId, editorId) => {
      assertPositiveInteger(projectId, 'projectId')
      assertString(editorId, 'editorId')
      if (!deployService.hasDeployment(projectId)) {
        throw new Error('Nada aplicado ainda neste projeto. Use "Aplicar alterações" primeiro.')
      }
      return editorsService.openInEditor(editorId, deployService.currentSnapshotDir(projectId))
    }
  }
}
