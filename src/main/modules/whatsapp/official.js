// Número oficial único do WhatsApp da Boby — estado isolado
// (só banco, sem serviço/agente) pra Boby pelo painel e o serviço
// do zap lerem o mesmo lugar sem ciclo de import.
//
// Com número oficial definido, SÓ ele conversa e autoriza pelo
// WhatsApp: qualquer outro é recusado mesmo acertando PIN, rosto
// ou código. Sem número oficial, vale qualquer número com prova.
// A saída nunca é pelo zap de outro número: é nos Ajustes do app
// (ou pelo próprio número oficial/painel, com confirmação).

import { getDb } from '../../core/db.js'
import { normalizePhoneNumber, jidForNumber } from './core.js'

const KEY = 'whatsapp.officialNumber'

function getSetting(key) {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key)
  return row ? row.value : null
}
function setSetting(key, value) {
  if (value === null) { getDb().prepare('DELETE FROM settings WHERE key = ?').run(key); return }
  getDb().prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value))
}

/** Dígitos com DDI do número oficial, ou null (modo qualquer número). */
export function getOfficialNumber() {
  return normalizePhoneNumber(getSetting(KEY))
}

/**
 * Trava no número oficial único. Ele já entra como autorizado
 * (conversa direto; ação sensível continua pedindo a prova do
 * método escolhido). Retorna os dígitos normalizados.
 */
export function setOfficialNumber(input) {
  const digits = normalizePhoneNumber(input)
  if (!digits) throw new Error('Número inválido. Manda com DDI e DDD, ex.: +55 11 99999-9999.')
  setSetting(KEY, digits)
  getDb().prepare('INSERT INTO whatsapp_authorized (jid, name) VALUES (?, ?) ON CONFLICT(jid) DO NOTHING')
    .run(jidForNumber(digits), null)
  return digits
}

/** Volta ao modo qualquer número com prova. Autorizados ficam. */
export function clearOfficialNumber() {
  setSetting(KEY, null)
}
