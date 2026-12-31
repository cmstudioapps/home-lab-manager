import {
  getStatus, connect, pause, resume, disconnect, setMethod,
  setEconomy, revokeAuthorized, rotatePairCode, checkLibraryUpdate,
  setOfficialNumber, clearOfficialNumber, setPacing
} from './service.js'

export function buildWhatsappHandlers() {
  return {
    'whatsapp:getStatus': () => getStatus(),
    'whatsapp:connect': () => connect(),
    // Pausar libera RAM mantendo credenciais; religar sem QR novo.
    'whatsapp:pause': () => pause(),
    'whatsapp:resume': () => resume(),
    'whatsapp:disconnect': () => disconnect(),
    'whatsapp:setMethod': (_e, method) => setMethod(method),
    'whatsapp:setEconomy': (_e, config) => setEconomy(config ?? {}),
    'whatsapp:revoke': (_e, jid) => revokeAuthorized(jid),
    'whatsapp:rotatePairCode': () => rotatePairCode(),
    'whatsapp:checkLibraryUpdate': () => checkLibraryUpdate(),
    'whatsapp:setOfficialNumber': (_e, numero) => setOfficialNumber(numero),
    'whatsapp:clearOfficialNumber': () => clearOfficialNumber(),
    'whatsapp:setPacing': (_e, config) => setPacing(config ?? {})
  }
}
