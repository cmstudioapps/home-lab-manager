// Preload script: the ONLY bridge between the sandboxed renderer and the
// main process. Runs with contextIsolation:true + sandbox:true, so it has
// access to a limited Node/Electron API surface but the renderer itself
// gets none of it directly — only what we explicitly expose below.
//
// Never expose `ipcRenderer` itself or any Node globals. Expose small,
// named, purpose-built functions instead.

import { contextBridge, ipcRenderer } from 'electron'

/**
 * Invokes a main-process IPC handler registered via ipc/router.js and
 * unwraps its { ok, data } / { ok: false, error } envelope, throwing a
 * real Error on failure so renderer call sites can use plain try/catch.
 * @param {string} channel
 * @param {...unknown} args
 */
async function invoke(channel, ...args) {
  const response = await ipcRenderer.invoke(channel, ...args)
  if (!response || typeof response !== 'object') {
    throw new Error(`Malformed IPC response from "${channel}"`)
  }
  if (!response.ok) {
    throw new Error(response.error || `IPC call to "${channel}" failed`)
  }
  return response.data
}

const api = {
  app: {
    ping: () => invoke('app:ping'),
    getLoginItem: () => invoke('app:getLoginItem'),
    setLoginItem: (enabled) => invoke('app:setLoginItem', enabled)
  },
  ux: {
    get: () => invoke('ux:get'),
    set: (patch) => invoke('ux:set', patch)
  },
  theme: {
    get: () => invoke('theme:get'),
    set: (mode) => invoke('theme:set', mode),
    /**
     * Subscribes to main-process theme change broadcasts.
     * @param {(payload: { resolved: 'light'|'dark', mode: string }) => void} callback
     * @returns {() => void} unsubscribe function
     */
    onChange: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('theme:changed', listener)
      return () => ipcRenderer.removeListener('theme:changed', listener)
    }
  },
  projects: {
    list: () => invoke('projects:list'),
    create: (input) => invoke('projects:create', input),
    update: (id, patch) => invoke('projects:update', id, patch),
    delete: (id) => invoke('projects:delete', id),
    detectTech: (directory) => invoke('projects:detectTech', directory),
    scanDataFiles: (target) => invoke('projects:scanDataFiles', target),
    downloadDataFile: (filePath) => invoke('projects:downloadDataFile', filePath),
    openInFolder: (target) => invoke('projects:openInFolder', target),
    pickDirectory: () => invoke('projects:pickDirectory')
  },
  commands: {
    readPackageScripts: (target) => invoke('commands:readPackageScripts', target),
    list: (projectId) => invoke('commands:list', projectId),
    addFromScripts: (projectId, scriptNames, packageManager) =>
      invoke('commands:addFromScripts', projectId, scriptNames, packageManager),
    addManual: (projectId, input) => invoke('commands:addManual', projectId, input),
    update: (id, patch) => invoke('commands:update', id, patch),
    delete: (id) => invoke('commands:delete', id),
    setEnabled: (id, enabled) => invoke('commands:setEnabled', id, enabled)
  },
  processes: {
    // `commandId` always refers to a persisted project_commands row —
    // the renderer never passes a raw command/exec/args here. The main
    // process loads the row and decides what to spawn.
    start: (commandId) => invoke('processes:start', commandId),
    stop: (commandId) => invoke('processes:stop', commandId),
    restart: (commandId) => invoke('processes:restart', commandId),
    status: (commandId) => invoke('processes:status', commandId),
    listStatuses: () => invoke('processes:listStatuses'),
    outputBuffer: (commandId) => invoke('processes:outputBuffer', commandId),
    /** Plain HTTP reachability probe — NOT process status. */
    healthCheck: (commandId) => invoke('processes:healthCheck', commandId),
    /**
     * Subscribes to main-process process lifecycle/output broadcasts.
     * @param {(payload: object) => void} callback
     * @returns {() => void} unsubscribe function
     */
    onEvent: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('processes:event', listener)
      return () => ipcRenderer.removeListener('processes:event', listener)
    }
  },
  terminal: {
    // A real interactive shell (node-pty), isolated to this one
    // namespace. There is no "run this command" function here — only
    // create/write/resize/kill against a session id the main process
    // hands back from `create`. The renderer never sees node-pty or
    // ipcRenderer directly.
    create: (options) => invoke('terminal:create', options),
    write: (sessionId, data) => invoke('terminal:write', sessionId, data),
    resize: (sessionId, cols, rows) => invoke('terminal:resize', sessionId, cols, rows),
    kill: (sessionId) => invoke('terminal:kill', sessionId),
    /**
     * Subscribes to PTY output chunks for ALL sessions; callers filter
     * by `payload.sessionId`. Returns an unsubscribe function.
     * @param {(payload: { type: 'data', sessionId: string, data: string }) => void} callback
     */
    onData: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('terminal:data', listener)
      return () => ipcRenderer.removeListener('terminal:data', listener)
    },
    /**
     * Subscribes to PTY exit notifications for ALL sessions; callers
     * filter by `payload.sessionId`. Returns an unsubscribe function.
     * @param {(payload: { type: 'exit', sessionId: string, exitCode: number|null, signal: string|null }) => void} callback
     */
    onExit: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('terminal:exit', listener)
      return () => ipcRenderer.removeListener('terminal:exit', listener)
    }
  },
  logs: {
    // `commandId` always refers to a persisted project_commands row —
    // same convention as `processes.*`. The main process resolves the
    // on-disk log file path itself; the renderer never supplies one.
    read: (commandId, options) => invoke('logs:read', commandId, options),
    clear: (commandId) => invoke('logs:clear', commandId)
  },
  sqlite: {
    // External SQLite databases the user opens. `dbId` references an
    // open handle held in the main process — the renderer never touches
    // better-sqlite3. Table/column identifiers are whitelisted against
    // the live schema in main before use.
    open: () => invoke('sqlite:open'),
    openPath: (filePath) => invoke('sqlite:openPath', filePath),
    listOpen: () => invoke('sqlite:listOpen'),
    close: (dbId) => invoke('sqlite:close', dbId),
    closeAll: () => invoke('sqlite:closeAll'),
    tables: (dbId) => invoke('sqlite:tables', dbId),
    schema: (dbId, table) => invoke('sqlite:schema', dbId, table),
    rows: (dbId, table, options) => invoke('sqlite:rows', dbId, table, options),
    search: (dbId, table, term, options) => invoke('sqlite:search', dbId, table, term, options),
    exec: (dbId, sql, params) => invoke('sqlite:exec', dbId, sql, params),
    insertRow: (dbId, table, values) => invoke('sqlite:insertRow', dbId, table, values),
    updateRow: (dbId, table, keyValues, patch) =>
      invoke('sqlite:updateRow', dbId, table, keyValues, patch),
    deleteRow: (dbId, table, keyValues) => invoke('sqlite:deleteRow', dbId, table, keyValues),
    exportJson: (dbId, source) => invoke('sqlite:exportJson', dbId, source),
    exportCsv: (dbId, source) => invoke('sqlite:exportCsv', dbId, source),
    backup: (dbId) => invoke('sqlite:backup', dbId)
  },
  json: {
    // JSON files are only written back to disk on explicit save, and
    // only after the content re-parses as valid JSON in the main process.
    open: () => invoke('json:open'),
    openPath: (filePath) => invoke('json:openPath', filePath),
    read: (filePath) => invoke('json:read', filePath),
    validate: (text) => invoke('json:validate', text),
    format: (text) => invoke('json:format', text),
    minify: (text) => invoke('json:minify', text),
    search: (text, query) => invoke('json:search', text, query),
    save: (filePath, content) => invoke('json:save', filePath, content),
    saveAs: (content, options) => invoke('json:saveAs', content, options)
  },
  actions: {
    // `actionId` always refers to a persisted `actions` row — the
    // renderer never passes a raw command/exec/args here. The main
    // process loads the row and decides what to spawn (same convention
    // as `processes.*`/`commandId`). `projectId: null/undefined` scopes
    // list to global Quick Actions.
    list: (projectId) => invoke('actions:list', projectId),
    listGlobal: () => invoke('actions:listGlobal'),
    create: (input) => invoke('actions:create', input),
    update: (id, patch) => invoke('actions:update', id, patch),
    delete: (id) => invoke('actions:delete', id),
    run: (actionId, escolha) => invoke('actions:run', actionId, escolha ?? null),
    stop: (actionId) => invoke('actions:stop', actionId),
    status: (actionId) => invoke('actions:status', actionId),
    output: (actionId) => invoke('actions:output', actionId),
    /**
     * Subscribes to main-process action run broadcasts (status changes,
     * output chunks, exits), tagged by `payload.actionId`.
     * @param {(payload: object) => void} callback
     * @returns {() => void} unsubscribe function
     */
    onEvent: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('actions:event', listener)
      return () => ipcRenderer.removeListener('actions:event', listener)
    }
  },
  automations: {
    // `targetId` always refers to a persisted project_commands or
    // actions row (paired with `targetType: 'command'|'action'`) — the
    // renderer never passes a raw command/exec/args here. The main
    // process loads that row and dispatches to the same
    // processManager.start()/actionsRunner.run() every other feature
    // uses (see modules/automations/scheduler.js).
    list: () => invoke('automations:list'),
    listTargets: () => invoke('automations:listTargets'),
    create: (input) => invoke('automations:create', input),
    update: (id, patch) => invoke('automations:update', id, patch),
    delete: (id) => invoke('automations:delete', id),
    setEnabled: (id, enabled) => invoke('automations:setEnabled', id, enabled),
    runNow: (id) => invoke('automations:runNow', id),
    /**
     * Subscribes to main-process automation fire broadcasts (fired/
     * skipped/error), tagged by `payload.automationId`.
     * @param {(payload: object) => void} callback
     * @returns {() => void} unsubscribe function
     */
    onEvent: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('automations:event', listener)
      return () => ipcRenderer.removeListener('automations:event', listener)
    }
  },
  metrics: {
    // Real system metrics sampled via systeminformation in main. No
    // simulated values — unavailable probes come through as null.
    getLatest: () => invoke('metrics:getLatest'),
    getHistory: () => invoke('metrics:getHistory'),
    start: (intervalMs) => invoke('metrics:start', intervalMs),
    stop: () => invoke('metrics:stop'),
    setInterval: (intervalMs) => invoke('metrics:setInterval', intervalMs),
    /**
     * Subscribes to main-process metric sample broadcasts.
     * @param {(sample: object) => void} callback
     * @returns {() => void} unsubscribe function
     */
    onSample: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('metrics:sample', listener)
      return () => ipcRenderer.removeListener('metrics:sample', listener)
    }
  },
  projmon: {
    // Per-project resource monitoring + RAM governor. `projectId`
    // always refers to a persisted `projects` row, same convention as
    // every other namespace above.
    projectHistory: (projectId) => invoke('projmon:projectHistory', projectId),
    latest: () => invoke('projmon:latest'),
    peaks: (projectId) => invoke('projmon:peaks', projectId),
    dailyReports: (projectId, range) => invoke('projmon:dailyReports', projectId, range),
    getProjectSettings: (projectId) => invoke('projmon:getProjectSettings', projectId),
    setProjectSettings: (projectId, patch) => invoke('projmon:setProjectSettings', projectId, patch),
    getGovernorSettings: () => invoke('projmon:getGovernorSettings'),
    setGovernorSettings: (patch) => invoke('projmon:setGovernorSettings', patch),
    governorRespond: (requestId, approve) => invoke('projmon:governorRespond', requestId, approve),
    start: () => invoke('projmon:start'),
    stop: () => invoke('projmon:stop'),
    /**
     * Subscribes to per-project resource sample broadcasts.
     * @param {(payload: { projectId: number, rssBytes: number|null, cpuPercent: number|null, at: string }) => void} callback
     * @returns {() => void} unsubscribe function
     */
    onSample: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('projmon:sample', listener)
      return () => ipcRenderer.removeListener('projmon:sample', listener)
    },
    /**
     * Subscribes to governor decision broadcasts ('action'/'request').
     * @param {(payload: object) => void} callback
     * @returns {() => void} unsubscribe function
     */
    onGovernor: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('projmon:governor', listener)
      return () => ipcRenderer.removeListener('projmon:governor', listener)
    }
  },
  deploy: {
    // Modo produção/deploy: snapshot congelado por projeto. `projectId`
    // sempre refere a uma linha persistida de `projects`.
    getInfo: (projectId) => invoke('deploy:getInfo', projectId),
    setProductionMode: (projectId, enabled) => invoke('deploy:setProductionMode', projectId, enabled),
    setIncludeJson: (projectId, enabled) => invoke('deploy:setIncludeJson', projectId, enabled),
    setIncludeSqlite: (projectId, enabled) => invoke('deploy:setIncludeSqlite', projectId, enabled),
    setProductionDbSource: (projectId, dbPath) => invoke('deploy:setProductionDbSource', projectId, dbPath),
    addExtraFolder: (projectId, sourcePath) => invoke('deploy:addExtraFolder', projectId, sourcePath ?? null),
    removeExtraFolder: (projectId, name) => invoke('deploy:removeExtraFolder', projectId, name),
    includeExtraFolder: (projectId, name) => invoke('deploy:includeExtraFolder', projectId, name),
    hasPendingChanges: (projectId) => invoke('deploy:hasPendingChanges', projectId),
    run: (projectId, options) => invoke('deploy:run', projectId, options ?? null),
    listHistory: (projectId) => invoke('deploy:listHistory', projectId),
    rollback: (projectId, snapshotId, options) => invoke('deploy:rollback', projectId, snapshotId, options ?? null),
    exportFolder: (projectId, projectName) => invoke('deploy:exportFolder', projectId, projectName),
    openSnapshot: (projectId) => invoke('deploy:openSnapshot', projectId)
  },
  agent: {
    // Chat do Boby por projeto (DeepSeek/OpenAI/Gemini). As chaves
    // NUNCA voltam pro renderer: getSettings só diz provedor, se tem
    // chave salva em cada um e qual o modelo de cada um.
    getSettings: () => invoke('agent:getSettings'),
    setProvider: (provider) => invoke('agent:setProvider', provider),
    setApiKey: (provider, apiKey) => invoke('agent:setApiKey', provider, apiKey),
    setModel: (provider, model) => invoke('agent:setModel', provider, model),
    setSound: (enabled) => invoke('agent:setSound', enabled),
    setScriptsTemporary: (enabled) => invoke('agent:setScriptsTemporary', enabled),
    getAutonomous: (projectId) => invoke('agent:getAutonomous', projectId),
    setAutonomous: (projectId, enabled) => invoke('agent:setAutonomous', projectId, enabled),
    history: (projectId) => invoke('agent:history', projectId),
    clearHistory: (projectId) => invoke('agent:clearHistory', projectId),
    send: (projectId, text) => invoke('agent:send', projectId, text),
    cancel: (projectId) => invoke('agent:cancel', projectId),
    listBobyFiles: (projectId) => invoke('agent:listBobyFiles', projectId),
    readBobyFile: (projectId, nome) => invoke('agent:readBobyFile', projectId, nome),
    deleteBobyFile: (projectId, nome) => invoke('agent:deleteBobyFile', projectId, nome),
    confirmResponse: (requestId, approved, senha) => invoke('agent:confirmResponse', requestId, approved, senha),
    /** Eventos do agente: delta/status/tool/confirm/done/error. */
    onEvent: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('agent:event', listener)
      return () => ipcRenderer.removeListener('agent:event', listener)
    }
  },
  facelock: {
    getStatus: () => invoke('facelock:getStatus'),
    setEnabled: (enabled) => invoke('facelock:setEnabled', enabled),
    setIdleMinutes: (minutes) => invoke('facelock:setIdleMinutes', minutes),
    setPin: (pin) => invoke('facelock:setPin', pin),
    lockNow: () => invoke('facelock:lockNow'),
    unlockWithPin: (pin) => invoke('facelock:unlockWithPin', pin),
    enroll: (name, frames) => invoke('facelock:enroll', name, frames),
    removePerson: (id) => invoke('facelock:removePerson', id),
    verify: (frame) => invoke('facelock:verify', frame),
    checkPosition: (frame) => invoke('facelock:checkPosition', frame)
  },
  internet: {
    // Internet nativa: usuário só fala com o Home Lab. Token do
    // domínio vai uma vez pro main e nunca volta; estado não traz
    // token nem detalhe do motor.
    getState: (projectId) => invoke('internet:getState', projectId),
    setEnabled: (projectId, enabled, options) => invoke('internet:setEnabled', projectId, enabled, options ?? null),
    setMode: (projectId, input) => invoke('internet:setMode', projectId, input),
    setPort: (projectId, port) => invoke('internet:setPort', projectId, port ?? null),
    retry: (projectId) => invoke('internet:retry', projectId),
    openUrl: (projectId) => invoke('internet:openUrl', projectId),
    ackUrlChanged: (projectId) => invoke('internet:ackUrlChanged', projectId),
    onEvent: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('internet:event', listener)
      return () => ipcRenderer.removeListener('internet:event', listener)
    }
  },
  whatsapp: {
    getStatus: () => invoke('whatsapp:getStatus'),
    connect: () => invoke('whatsapp:connect'),
    pause: () => invoke('whatsapp:pause'),
    resume: () => invoke('whatsapp:resume'),
    disconnect: () => invoke('whatsapp:disconnect'),
    setMethod: (method) => invoke('whatsapp:setMethod', method),
    setEconomy: (config) => invoke('whatsapp:setEconomy', config),
    revoke: (jid) => invoke('whatsapp:revoke', jid),
    rotatePairCode: () => invoke('whatsapp:rotatePairCode'),
    checkLibraryUpdate: () => invoke('whatsapp:checkLibraryUpdate'),
    setOfficialNumber: (numero) => invoke('whatsapp:setOfficialNumber', numero),
    clearOfficialNumber: () => invoke('whatsapp:clearOfficialNumber'),
    setPacing: (config) => invoke('whatsapp:setPacing', config),
    onEvent: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('whatsapp:event', listener)
      return () => ipcRenderer.removeListener('whatsapp:event', listener)
    }
  },
  editors: {
    list: () => invoke('editors:list'),
    openProject: (projectId, editorId) => invoke('editors:openProject', projectId, editorId),
    openSnapshot: (projectId, editorId) => invoke('editors:openSnapshot', projectId, editorId)
  },
  monitors: {
    // Mesmo invoke() de todo o resto: desembrulha o { ok, data } do
    // router e lança Error de verdade quando o main recusa — o
    // renderer espera { monitors, events }, não o envelope.
    list: () => invoke('monitors:list'),
    create: (input) => invoke('monitors:create', input),
    setEnabled: (id, enabled) => invoke('monitors:setEnabled', { id, enabled }),
    delete: (id) => invoke('monitors:delete', { id }),
    checkNow: (id) => invoke('monitors:checkNow', { id })
  },
  window: {
    // The window is frame:false — these back the custom in-renderer
    // title bar's controls. Fire-and-forget (no return value needed);
    // `onMaximizedChange` is how the bar learns the resulting state.
    minimize: () => ipcRenderer.send('window:minimize'),
    toggleMaximize: () => ipcRenderer.send('window:toggleMaximize'),
    close: () => ipcRenderer.send('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    /**
     * @param {(maximized: boolean) => void} callback
     * @returns {() => void} unsubscribe function
     */
    onMaximizedChange: (callback) => {
      const listener = (_event, maximized) => callback(maximized)
      ipcRenderer.on('window:maximizedChanged', listener)
      return () => ipcRenderer.removeListener('window:maximizedChanged', listener)
    }
  }
}

contextBridge.exposeInMainWorld('api', api)
