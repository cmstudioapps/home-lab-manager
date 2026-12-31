import { listMonitors, createMonitor, setMonitorEnabled, deleteMonitor, checkMonitorNow } from "./service.js";

// Como todo handler registrado pelo router IPC, o primeiro argumento
// é o event do Electron — o payload do renderer vem depois dele.
export function buildUrlMonitorHandlers() {
  return {
    "monitors:list": () => listMonitors(),
    "monitors:create": (_event, input) => createMonitor(input),
    "monitors:setEnabled": (_event, { id, enabled } = {}) => setMonitorEnabled(Number(id), Boolean(enabled)),
    "monitors:delete": (_event, { id } = {}) => deleteMonitor(Number(id)),
    "monitors:checkNow": (_event, { id } = {}) => checkMonitorNow(Number(id))
  };
}
