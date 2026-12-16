import { Notification } from "electron";
import { getDb } from "../../core/db.js";

const TIMEOUT_MS = 5000;
const timers = new Map();
let running = false;

export function normalizeMonitorUrl(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) throw new Error("Informe a URL para monitorar, ex.: http://localhost:3000");
  let url;
  try { url = new URL(value); } catch { throw new Error("URL invalida. Use algo como http://localhost:3000 ou https://exemplo.com"); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("A URL precisa comecar com http:// ou https://");
  return url.toString();
}

export async function pingUrl(rawUrl, timeoutMs = TIMEOUT_MS) {
  const url = normalizeMonitorUrl(rawUrl);
  const started = Date.now();
  try {
    const res = await fetch(url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
    try { await res.body?.cancel(); } catch { /* ignore */ }
    return { status: res.status < 500 ? "on" : "off", httpStatus: res.status, responseMs: Date.now() - started, error: res.status < 500 ? null : "HTTP " + res.status };
  } catch (err) {
    const msg = err && err.name === "TimeoutError" ? "Tempo esgotado (" + Math.round(timeoutMs / 1000) + "s)" : (err && err.cause && err.cause.message) || (err && err.message) || "Erro de rede";
    return { status: "off", httpStatus: null, responseMs: Date.now() - started, error: String(msg) };
  }
}

function rowToMonitor(row) {
  return { id: row.id, name: row.name, url: row.url, intervalSeconds: row.interval_seconds, enabled: row.enabled === 1, lastStatus: row.last_status, lastCheckedAt: row.last_checked_at, lastHttpStatus: row.last_http_status, lastResponseMs: row.last_response_ms, lastError: row.last_error, createdAt: row.created_at };
}

export function listMonitors() {
  const db = getDb();
  const monitors = db.prepare("SELECT * FROM url_monitors ORDER BY id").all().map(rowToMonitor);
  const events = db.prepare("SELECT e.id, e.monitor_id AS monitorId, e.status, e.message, e.created_at AS createdAt, m.url FROM url_monitor_events e LEFT JOIN url_monitors m ON m.id = e.monitor_id ORDER BY e.id DESC LIMIT 20").all();
  return { monitors, events };
}

function notify(title, body) {
  try { if (Notification.isSupported()) new Notification({ title, body }).show(); } catch (err) { console.warn("url-monitor notify", err); }
}

async function checkMonitor(id) {
  const db = getDb();
  const row = db.prepare("SELECT * FROM url_monitors WHERE id = ?").get(id);
  if (!row || row.enabled !== 1) return null;
  const result = await pingUrl(row.url);
  const now = new Date().toISOString();
  db.prepare("UPDATE url_monitors SET last_status=?, last_checked_at=?, last_http_status=?, last_response_ms=?, last_error=?, updated_at=? WHERE id=?").run(result.status, now, result.httpStatus, result.responseMs, result.error, now, id);
  if (row.last_status && row.last_status !== result.status) {
    const message = result.status === "off" ? "Caiu: " + row.url + (result.error ? " (" + result.error + ")" : "") : "Voltou: " + row.url + (result.httpStatus ? " (HTTP " + result.httpStatus + ")" : "");
    db.prepare("INSERT INTO url_monitor_events (monitor_id, status, message, created_at) VALUES (?, ?, ?, ?)").run(id, result.status, message, now);
    notify(result.status === "off" ? "Monitoramento: fora do ar" : "Monitoramento: de volta", message);
    console.info("url-monitor", message);
  }
  return result;
}

function schedule(id, delayMs) {
  clearTimeout(timers.get(id));
  if (!running) return;
  timers.set(id, setTimeout(async () => {
    try { await checkMonitor(id); } catch (err) { console.warn("url-monitor check", err); }
    const row = getDb().prepare("SELECT interval_seconds, enabled FROM url_monitors WHERE id = ?").get(id);
    if (row && row.enabled === 1) schedule(id, Math.max(5, row.interval_seconds) * 1000);
  }, delayMs));
}

export function startUrlMonitors() {
  running = true;
  for (const row of getDb().prepare("SELECT id FROM url_monitors WHERE enabled = 1").all()) schedule(row.id, 1000);
}

export function stopUrlMonitors() {
  running = false;
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
}

export async function createMonitor(input) {
  const url = normalizeMonitorUrl(input && input.url);
  let interval = Number(input && input.intervalSeconds);
  if (!Number.isFinite(interval) || interval <= 0) interval = 30;
  interval = Math.min(3600, Math.max(5, Math.round(interval)));
  const name = (input && typeof input.name === "string" && input.name.trim()) || new URL(url).host;
  const now = new Date().toISOString();
  const info = getDb().prepare("INSERT INTO url_monitors (name, url, interval_seconds, enabled, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)").run(name, url, interval, now, now);
  const id = Number(info.lastInsertRowid);
  if (running) schedule(id, 10);
  return listMonitors();
}

export function setMonitorEnabled(id, enabled) {
  getDb().prepare("UPDATE url_monitors SET enabled=?, updated_at=? WHERE id=?").run(enabled ? 1 : 0, new Date().toISOString(), id);
  if (enabled && running) schedule(id, 10); else clearTimeout(timers.get(id));
  return listMonitors();
}

export function deleteMonitor(id) {
  clearTimeout(timers.get(id)); timers.delete(id);
  getDb().prepare("DELETE FROM url_monitor_events WHERE monitor_id = ?").run(id);
  getDb().prepare("DELETE FROM url_monitors WHERE id = ?").run(id);
  return listMonitors();
}

export async function checkMonitorNow(id) {
  await checkMonitor(id);
  return listMonitors();
}
