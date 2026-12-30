import { getPublicSettings, setApiKey, setModel, setSoundEnabled } from './settings.js'
import { listHistory, clearHistory, sendMessage, resolveConfirm, cancel, setAutonomous, getAutonomous } from './service.js'

export function buildAgentHandlers() {
  return {
    'agent:getSettings': () => getPublicSettings(),
    'agent:setApiKey': (_event, apiKey) => setApiKey(apiKey),
    'agent:setModel': (_event, model) => setModel(model),
    'agent:setSound': (_event, enabled) => setSoundEnabled(enabled),
    'agent:getAutonomous': (_event, projectId) => getAutonomous(projectId),
    'agent:setAutonomous': (_event, projectId, enabled) => setAutonomous(projectId, enabled),
    'agent:history': (_event, projectId) => listHistory(projectId),
    'agent:clearHistory': (_event, projectId) => clearHistory(projectId),
    'agent:confirmResponse': (_event, requestId, approved) => resolveConfirm(requestId, approved),
    'agent:cancel': (_event, projectId) => cancel(projectId),
    'agent:send': (event, projectId, text) =>
      sendMessage(projectId, text, (payload) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('agent:event', { projectId, ...payload })
        }
      }, event.sender)
  }
}
