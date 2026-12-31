// Guardas da janela do app (main/index.js): abertura de janela,
// navegação e permissão de mídia. Módulo puro (sem Electron) pra ser
// testável em Node; o index.js só liga cada decisão no evento certo.

/** Só http/https pode sair pro navegador do sistema (shell.openExternal). */
export function isHttpUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl ?? ''))
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Navegação da janela principal só pode ficar no próprio app: o
 * index.html empacotado (file:) em produção, ou a origem do dev
 * server em desenvolvimento. Hash de rota não conta como troca de
 * documento. Qualquer outra URL (site externo, outro arquivo,
 * javascript:, data:) é negada — link externo abre no navegador do
 * sistema via setWindowOpenHandler, nunca dentro da janela do app.
 *
 * @param {string} rawUrl
 * @param {{ appFileUrl?: string|null, devServerUrl?: string|null }} appUrls
 */
export function isAllowedAppNavigation(rawUrl, { appFileUrl = null, devServerUrl = null } = {}) {
  let url
  try {
    url = new URL(String(rawUrl ?? ''))
  } catch {
    return false
  }

  if (devServerUrl) {
    try {
      return url.origin === new URL(devServerUrl).origin
    } catch {
      return false
    }
  }

  if (!appFileUrl) return false
  try {
    const appUrl = new URL(appFileUrl)
    return url.protocol === 'file:' && url.pathname === appUrl.pathname
  } catch {
    return false
  }
}

/**
 * Câmera é só pro bloqueio facial: permissão 'media', pedida pela
 * janela do app, e só vídeo (nunca áudio). `mediaTypes` é o formato
 * do setPermissionRequestHandler; `mediaType` (singular) é o do
 * setPermissionCheckHandler. Sem tipo declarado, nega.
 *
 * @param {{ permission?: string, isAppWindow?: boolean,
 *           mediaTypes?: string[]|null, mediaType?: string|null }} request
 */
export function isMediaPermissionAllowed({ permission, isAppWindow, mediaTypes = null, mediaType = null } = {}) {
  if (permission !== 'media' || !isAppWindow) return false
  const types = Array.isArray(mediaTypes) ? mediaTypes : mediaType ? [mediaType] : []
  return types.length > 0 && types.every((type) => type === 'video')
}
