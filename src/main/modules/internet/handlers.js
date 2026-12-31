// IPC internet:* — card Internet da Visão geral.
// Renderer só manda projectId e escolhas simples; porta, token e
// motor (cm-tunnel) são resolvidos no main e nunca voltam pra tela.

import { assertPositiveInteger } from '../../core/validate.js'
import * as internet from './service.js'

function bool(value) {
  return value === true
}

export function buildInternetHandlers() {
  return {
    'internet:getState': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return internet.publicState(projectId)
    },
    'internet:setEnabled': async (_event, projectId, enabled, options) => {
      assertPositiveInteger(projectId, 'projectId')
      return internet.setInternetEnabled(projectId, bool(enabled), {
        confirmed: bool(options?.confirmed),
        ignoreOwnTunnel: bool(options?.ignoreOwnTunnel)
      })
    },
    'internet:setMode': async (_event, projectId, input) => {
      assertPositiveInteger(projectId, 'projectId')
      const mode = input?.mode === 'domain' ? 'domain' : input?.mode === 'quick' ? 'quick' : null
      if (!mode) throw new Error('Modo inválido.')
      return internet.setInternetMode(projectId, {
        mode,
        domain: typeof input?.domain === 'string' ? input.domain.slice(0, 300) : undefined,
        token: typeof input?.token === 'string' ? input.token.slice(0, 2000) : undefined
      })
    },
    'internet:setPort': async (_event, projectId, port) => {
      assertPositiveInteger(projectId, 'projectId')
      return internet.setInternetPort(projectId, port ?? null)
    },
    'internet:retry': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return internet.retryInternet(projectId)
    },
    'internet:openUrl': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return internet.openInternetUrl(projectId)
    },
    'internet:ackUrlChanged': async (_event, projectId) => {
      assertPositiveInteger(projectId, 'projectId')
      return internet.ackUrlChanged(projectId)
    }
  }
}
