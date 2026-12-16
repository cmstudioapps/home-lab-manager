import { listMonitors, createMonitor, setMonitorEnabled, deleteMonitor, checkMonitorNow } from "./service.js";

export function buildUrlMonitorHandlers() {
  return {
    "monitors:list": () => listMonitors(),
    "monitors:create": (input) => createMonitor(input),
    "monitors:setEnabled": ({ id, enabled } = {}) => setMonitorEnabled(Number(id), Boolean(enabled)),
    "monitors:delete": ({ id } = {}) => deleteMonitor(Number(id)),
    "monitors:checkNow": ({ id } = {}) => checkMonitorNow(Number(id))
  };
}
