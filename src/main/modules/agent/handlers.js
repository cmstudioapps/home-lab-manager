import { getPublicSettings, setApiKey, setModel, setProvider, setSoundEnabled, setScriptsTemporary } from './settings.js'
import { listHistory, clearHistory, sendMessage, resolveConfirm, cancel, setAutonomous, getAutonomous, listBobyFiles, readBobyFile, deleteBobyFile } from './service.js'

export function buildAgentHandlers() {
  return {
    'agent:getSettings': () => getPublicSettings(),
    'agent:setProvider': (_event, provider) => setProvider(provider),
    'agent:setApiKey': (_event, provider, apiKey) => setApiKey(provider, apiKey),
    'agent:setModel': (_event, provider, model) => setModel(provider, model),
    'agent:setSound': (_event, enabled) => setSoundEnabled(enabled),
    'agent:setScriptsTemporary': (_event, enabled) => setScriptsTemporary(enabled),
    'agent:getAutonomous': (_event, projectId) => getAutonomous(projectId),
    'agent:setAutonomous': (_event, projectId, enabled) => setAutonomous(projectId, enabled),
    'agent:history': (_event, projectId) => listHistory(projectId),
    'agent:clearHistory': (_event, projectId) => clearHistory(projectId),
    'agent:confirmResponse': (_event, requestId, approved, senha) => resolveConfirm(requestId, approved, senha),
    'agent:listBobyFiles': (_e, projectId) => listBobyFiles(projectId),
    'agent:readBobyFile': (_e, projectId, nome) => readBobyFile(projectId, nome),
    'agent:deleteBobyFile': (_e, projectId, nome) => deleteBobyFile(projectId, nome),
    'agent:cancel': (_event, projectId) => cancel(projectId),
    'agent:send': (event, projectId, text) =>
      sendMessage(projectId, text, (payload) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('agent:event', { projectId, ...payload })
        }
      }, event.sender)
  }
}
