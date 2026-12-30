// Guardas puras do agente (sem Electron/DB — testáveis isoladas).
// Regra do Caio: o agente NUNCA altera arquivos.
//
// Comando (crítico apontado em revisão externa, 2026-12-30): a versão
// anterior rodava shell livre com blocklist por regex — contornável
// com `python3 -c`, `node -e` etc., que escrevem arquivo. Agora não
// existe shell: só uma allowlist de comandos de diagnóstico, cada um
// com argumentos validados estruturalmente, executado via spawn sem
// shell. Sem interpretador, sem redirecionamento, sem encadeamento,
// escrita é impossível por construção — não por lista de proibidos.
//
// Caminho (segundo crítico): resolveInside valida o caminho REAL
// (realpath), não só o lexical. Symlink dentro do projeto apontando
// pra fora (~/.ssh, outro projeto) é recusado.

import fs from 'node:fs'
import path from 'node:path'

// --- Comando de diagnóstico: allowlist estrutural -------------------

// Cada entrada valida os argumentos e devolve { args, pathArgs } onde
// pathArgs são índices de argumentos que são caminho dentro do
// projeto (validados com realpath antes de rodar). null = recusado.
const flag = (re) => (a) => re.test(a)

const DIAGNOSTIC_COMMANDS = {
  ls: (args) => {
    const paths = []
    const out = []
    for (const a of args) {
      if (flag(/^-[lah1]+$/)(a)) out.push(a)
      else if (!a.startsWith('-') && paths.length === 0) { paths.push(out.length); out.push(a) }
      else return null
    }
    return { args: out, pathArgs: paths }
  },
  pwd: noArgs,
  whoami: noArgs,
  hostname: noArgs,
  date: noArgs,
  uptime: noArgs,
  uname: onlyFlags(/^-[asrmp]+$/),
  free: onlyFlags(/^-[hmg]$/),
  df: (args) => {
    const paths = []
    const out = []
    for (const a of args) {
      if (flag(/^-[hH]$/)(a)) out.push(a)
      else if (!a.startsWith('-') && paths.length === 0) { paths.push(out.length); out.push(a) }
      else return null
    }
    return { args: out, pathArgs: paths }
  },
  du: (args) => {
    const paths = []
    const out = []
    for (const a of args) {
      if (flag(/^-[sh]+$/)(a)) out.push(a)
      else if (!a.startsWith('-') && paths.length === 0) { paths.push(out.length); out.push(a) }
      else return null
    }
    return { args: out, pathArgs: paths }
  },
  ps: (args) => {
    if (args.length === 0) return { args: ['aux'], pathArgs: [] }
    if (args.length === 1 && /^(aux|-ef|-e)$/.test(args[0])) return { args, pathArgs: [] }
    return null
  },
  ss: onlyFlags(/^-[tlnpua]+$/),
  node: (args) =>
    args.length === 1 && /^(-v|--version)$/.test(args[0]) ? { args, pathArgs: [] } : null,
  npm: (args) => {
    if (args.length === 1 && /^(-v|--version)$/.test(args[0])) return { args, pathArgs: [] }
    const [sub, ...rest] = args
    if (!['ls', 'list', 'outdated'].includes(sub)) return null
    if (!rest.every((a) => /^--depth=\d+$/.test(a) || a === '--long')) return null
    return { args, pathArgs: [] }
  },
  git: (args) => {
    // Só leitura e sem conteúdo de arquivo (show/diff completo pode
    // vazar .env do histórico): estado, lista de commits, resumo.
    const [sub, ...rest] = args
    const ok = {
      status: (r) => r.every((a) => /^--(short|porcelain|branch)$/.test(a) || a === '-s' || a === '-b'),
      log: (r) => r.every((a) => a === '--oneline' || /^-\d+$/.test(a) || /^--max-count=\d+$/.test(a)),
      diff: (r) => r.length > 0 && r.every((a) => /^--(stat|name-only|name-status|shortstat)$/.test(a)),
      branch: (r) => r.every((a) => /^-[av]+$/.test(a) || a === '--list')
    }[sub]
    if (!ok || !ok(rest)) return null
    return { args: ['--no-pager', ...args], pathArgs: [] }
  }
}

function noArgs(args) {
  return args.length === 0 ? { args: [], pathArgs: [] } : null
}
function onlyFlags(re) {
  return (args) => (args.every((a) => re.test(a)) ? { args, pathArgs: [] } : null)
}

/** Tokeniza respeitando aspas simples/duplas; null se aspas abertas. */
function tokenize(command) {
  const tokens = []
  let cur = ''
  let quote = null
  let has = false
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = null
      else cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      has = true
    } else if (/\s/.test(ch)) {
      if (has || cur) { tokens.push(cur); cur = ''; has = false }
    } else {
      cur += ch
    }
  }
  if (quote) return null
  if (has || cur) tokens.push(cur)
  return tokens
}

/**
 * Valida um comando do Boby. Retorna { file, args, pathArgs } pronto
 * pra spawn SEM shell, ou { error } com o motivo em linguagem simples.
 */
export function parseDiagnosticCommand(command) {
  if (typeof command !== 'string' || !command.trim()) return { error: 'Comando vazio.' }
  if (command.length > 500) return { error: 'Comando longo demais.' }
  // Metacaracteres de shell não têm uso num comando de diagnóstico;
  // recusar deixa o cartão de confirmação dizer exatamente o que roda.
  if (/[;&|><`$()\n\r\\]/.test(command)) {
    return { error: 'Comando bloqueado: sem shell, sem encadeamento, sem redirecionamento. Um comando de diagnóstico por vez (ls, git status, df -h…).' }
  }
  const tokens = tokenize(command.trim())
  if (!tokens || tokens.length === 0) return { error: 'Comando mal formado (aspas abertas?).' }
  const [file, ...args] = tokens
  const spec = DIAGNOSTIC_COMMANDS[file]
  if (!spec) {
    return {
      error: `Comando bloqueado: o Boby só roda diagnóstico da lista (${Object.keys(DIAGNOSTIC_COMMANDS).join(', ')}), sem shell nem interpretador — assim ele nunca altera arquivo. Pra ler arquivo usa ler_arquivo; pra servidor, iniciar/parar.`
    }
  }
  const parsed = spec(args)
  if (!parsed) return { error: `Argumentos não permitidos pra "${file}". Só as formas de diagnóstico/leitura.` }
  return { file, args: parsed.args, pathArgs: parsed.pathArgs }
}

/** Compat: motivo do bloqueio ou null. */
export function blockedCommandReason(command) {
  return parseDiagnosticCommand(command).error ?? null
}

// --- SQL somente leitura ---------------------------------------------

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
    return 'Consulta bloqueada: contém comando de escrita. O Boby só lê o banco.'
  }
  return null
}

const SECRET_FILE = /(^|\/)(\.env(\..*)?|segredos.*|.*\.(pem|key|p12|pfx)|id_rsa.*|credentials.*)$/i

export function isSecretPath(relativePath) {
  return SECRET_FILE.test(String(relativePath).replace(/\\/g, '/'))
}

// --- Caminho dentro do projeto, pelo caminho REAL --------------------

/** realpath do trecho existente mais profundo + resto lexical. */
function realpathDeepest(p) {
  let current = p
  const rest = []
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...rest.reverse())
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return p
      rest.push(path.basename(current))
      current = parent
    }
  }
}

/**
 * Resolve `relative` dentro de `root` recusando fuga — inclusive por
 * symlink: o caminho real final tem que estar dentro do caminho real
 * da raiz. Retorna o caminho real absoluto.
 */
export function resolveInside(root, relative) {
  const rel = String(relative ?? '.').trim() || '.'
  const realRoot = realpathDeepest(path.resolve(root))
  const realTarget = realpathDeepest(path.resolve(root, rel))
  const inside = path.relative(realRoot, realTarget)
  if (inside.startsWith('..' + path.sep) || inside === '..' || path.isAbsolute(inside)) {
    throw new Error('Caminho fora da pasta do projeto — o Boby só enxerga este projeto (symlink pra fora também não vale).')
  }
  return realTarget
}

export function truncateText(text, max = 8000) {
  const s = String(text ?? '')
  return s.length > max ? `${s.slice(0, max)}\n… [truncado, ${s.length} caracteres no total]` : s
}
