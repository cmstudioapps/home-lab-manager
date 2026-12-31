// Gate do bloqueio facial, aplicado centralmente pelo router IPC
// (ipc/router.js): com o app travado, NENHUM canal passa exceto os
// três que a tela de destrave precisa — consultar o estado, verificar
// o rosto e destravar com PIN. Sem isso o overlay era só visual: o
// renderer (ou qualquer script nele) continuava chamando terminal,
// processos, arquivos etc. por trás da tela de bloqueio.
//
// Módulo puro (sem Electron) pra ser testável em Node.

export const CHANNELS_ALLOWED_WHILE_LOCKED = new Set([
  'facelock:getStatus',
  'facelock:verify',
  'facelock:unlockWithPin'
])

export function channelAllowedWhileLocked(channel) {
  return CHANNELS_ALLOWED_WHILE_LOCKED.has(channel)
}

/**
 * @param {string} channel
 * @param {boolean} locked estado atual do bloqueio facial
 * @throws se travado e o canal não for um dos três de destrave
 */
export function assertChannelAllowed(channel, locked) {
  if (locked && !channelAllowedWhileLocked(channel)) {
    throw new Error('Home Lab travado pelo bloqueio facial. Destrave com o rosto ou o PIN para continuar.')
  }
}
