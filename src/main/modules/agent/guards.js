// Guardas puras do agente (sem Electron/DB — testáveis isoladas).
// Regra do Caio: o agente NUNCA altera arquivos. Não existe tool de
// escrita; além disso, comando arbitrário passa por confirmação do
// usuário E por esta lista de bloqueio de comandos que escrevem, e
// consulta em banco é somente leitura (SELECT/WITH/PRAGMA de leitura).

import path from 'node:path'

const WRITE_COMMAND_PATTERNS = [
  /(^|[\s;&|])(rm|rmdir|mv|cp|mkdir|touch|tee|dd|truncate|chmod|chown|ln|install|shred)\b/,
  /(^|[\s;&|])sed\s+[^|;&]*-i\b/,
  /(^|[\s;&|])(npm|pnpm|yarn)\s+(install|add|remove|uninstall|update|ci)\b/,
  /(^|[\s;&|])git\s+(commit|push|pull|checkout|reset|clean|stash|merge|rebase|add|rm|mv)\b/,
  /(^|[\s;&|])(kill|killall|pkill|shutdown|reboot|systemctl|service)\b/,
  />/, // qualquer redirecionamento escreve em arquivo
  /\bDROP\s+(TABLE|DATABASE)\b/i,
  /\b(INSERT|UPDATE|DELETE)\s+(INTO|FROM|\w+\s+SET)\b/i
]

/** @returns {string|null} motivo do bloqueio, ou null se liberado */
export function blockedCommandReason(command) {
  if (typeof command !== 'string' || !command.trim()) return 'Comando vazio.'
  if (command.length > 2000) return 'Comando longo demais.'
  for (const pattern of WRITE_COMMAND_PATTERNS) {
    if (pattern.test(command)) {
      return 'Comando bloqueado: o agente não pode alterar arquivos nem encerrar processos do sistema. Use as ferramentas de iniciar/parar servidor.'
    }
  }
  return null
}

const READONLY_SQL = /^\s*(SELECT|WITH|PRAGMA\s+(table_info|table_list|database_list|index_list|foreign_key_list|integrity_check|quick_check)\b|EXPLAIN\b)/i
const FORBIDDEN_SQL = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|TRUNCATE|VACUUM|REINDEX|ATTACH|DETACH)\b/i

/** @returns {string|null} motivo do bloqueio, ou null se é leitura */
export function blockedSqlReason(sql) {
  if (typeof sql !== 'string' || !sql.trim()) return 'Consulta vazia.'
  const trimmed = sql.trim().replace(/;\s*$/, '')
  if (trimmed.includes(';')) return 'Uma consulta por vez, sem ponto e vírgula no meio.'
  if (!READONLY_SQL.test(trimmed)) {
    return 'Só leitura: a consulta precisa começar com SELECT (ou WITH ... SELECT).'
  }
  if (FORBIDDEN_SQL.test(trimmed)) {
    return 'Consulta bloqueada: contém comando de escrita. O agente só lê o banco.'
  }
  return null
}

const SECRET_FILE = /(^|\/)(\.env(\..*)?|segredos.*|.*\.(pem|key|p12|pfx)|id_rsa.*|credentials.*)$/i

export function isSecretPath(relativePath) {
  return SECRET_FILE.test(String(relativePath).replace(/\\/g, '/'))
}

/**
 * Resolve `relative` dentro de `root`, recusando fuga da pasta
 * (../, caminho absoluto pra fora, etc). Retorna o caminho absoluto.
 */
export function resolveInside(root, relative) {
  const rel = String(relative ?? '.').trim() || '.'
  const resolved = path.resolve(root, rel)
  const inside = path.relative(path.resolve(root), resolved)
  if (inside.startsWith('..') || path.isAbsolute(inside)) {
    throw new Error('Caminho fora da pasta do projeto — o agente só enxerga este projeto.')
  }
  return resolved
}

export function truncateText(text, max = 8000) {
  const s = String(text ?? '')
  return s.length > max ? `${s.slice(0, max)}\n… [truncado, ${s.length} caracteres no total]` : s
}
