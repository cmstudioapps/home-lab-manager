// Arquivos de dados IGNORADOS no aplicar (JSON/SQLite de dados) e o
// aceite seletivo deles (Caio, 2027-01-01): por padrão continuam fora
// da cópia isolada, pra dado de desenvolvimento não afetar produção.
// Na tela de aplicar a pessoa pode selecionar quais quer ACEITAR —
// um a um ou todos de uma vez — e só esses entram, por cima do que
// estiver em produção, com backup do arquivo de produção antes.
// Não selecionado = ignorado, exatamente como antes.
//
// Módulo puro (sem Electron/DB), testável em Node puro:
// test/deploy-ignored-data.test.js. Quem monta as raízes (projeto +
// pastas extras) e chama isto é service.js.

import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { isDataFileExcluded, isInside } from './filter.js'

const SKIP_DIR_NAMES = new Set(['.git', 'node_modules'])
const MAX_ENTRIES = 20000
const SQLITE_SIDECARS = ['-wal', '-shm', '-journal']

function kindOf(name) {
  return name.toLowerCase().endsWith('.json') ? 'json' : 'sqlite'
}

function isSqliteSidecar(name) {
  const lower = name.toLowerCase()
  return SQLITE_SIDECARS.some((suffix) => {
    if (!lower.endsWith(suffix)) return false
    const base = lower.slice(0, -suffix.length)
    return ['.db', '.sqlite', '.sqlite3'].some((ext) => base.endsWith(ext))
  })
}

/** Hash em fluxo: arquivo grande não entra inteiro na RAM. */
async function hashFile(filePath) {
  const hash = createHash('sha256')
  for await (const chunk of fsSync.createReadStream(filePath)) hash.update(chunk)
  return hash.digest('hex')
}

/**
 * Estado do arquivo em produção comparado ao da pasta original:
 * 'novo' (não existe em produção), 'diferente' ou 'igual'.
 */
async function productionState(sourcePath, productionPath, sourceSize) {
  let stat
  try {
    stat = await fs.stat(productionPath)
  } catch {
    return 'novo'
  }
  if (!stat.isFile()) return 'novo'
  if (stat.size !== sourceSize) return 'diferente'
  try {
    const [a, b] = await Promise.all([hashFile(sourcePath), hashFile(productionPath)])
    return a === b ? 'igual' : 'diferente'
  } catch {
    return 'diferente'
  }
}

/**
 * Lista os arquivos de dados que o aplicar IGNORA hoje: JSON de dados
 * e SQLite que o filtro deixa fora com as opções atuais do projeto
 * (config JSON/.env já viajam e nunca entram aqui; node_modules vai
 * completo e também não entra; o banco de produção designado tem
 * fluxo próprio e fica fora da lista, com os sidecars dele).
 * Sidecar de SQLite comum (-wal/-shm/-journal) não é item próprio:
 * aceitar o banco copia ele de forma consistente (backup WAL-safe).
 *
 * @param {{ roots: Array<{prefix: string, sourceDir: string, productionDir: string|null}>,
 *           settings: {deployIncludeJson: boolean, deployIncludeSqlite: boolean},
 *           designatedDbPath?: string|null }} args
 *   prefix '' = projeto; '../nome' = pasta extra (o id que a tela vê
 *   e devolve no aceite é prefix + caminho relativo).
 * @returns {Promise<Array<{id: string, kind: 'json'|'sqlite', size: number,
 *   productionState: 'novo'|'diferente'|'igual', sourcePath: string,
 *   productionPath: string|null, relativePath: string, prefix: string}>>}
 */
export async function listIgnoredDataFiles({ roots, settings, designatedDbPath = null }) {
  const designated = designatedDbPath
    ? new Set([designatedDbPath, ...SQLITE_SIDECARS.map((s) => `${designatedDbPath}${s}`)])
    : null
  const found = []
  let budget = 0

  for (const root of roots) {
    async function walk(dir, relBase) {
      if (budget > MAX_ENTRIES) return
      let entries
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if (budget > MAX_ENTRIES) return
        budget += 1
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (!SKIP_DIR_NAMES.has(entry.name)) await walk(full, rel)
          continue
        }
        // Só arquivo regular: symlink de dado não entra na lista —
        // aceitar copiaria o conteúdo do alvo, que pode estar fora
        // do projeto; ignorado continua ignorado, como hoje.
        if (!entry.isFile()) continue
        if (!isDataFileExcluded(entry.name, settings)) continue
        if (isSqliteSidecar(entry.name)) continue
        if (designated && designated.has(full)) continue
        let size
        try {
          size = (await fs.stat(full)).size
        } catch {
          continue // sumiu entre listar e medir
        }
        const productionPath = root.productionDir ? path.join(root.productionDir, rel) : null
        found.push({
          id: root.prefix ? `${root.prefix}/${rel}` : rel,
          kind: kindOf(entry.name),
          size,
          productionState: productionPath
            ? await productionState(full, productionPath, size)
            : 'novo',
          sourcePath: full,
          productionPath,
          relativePath: rel,
          prefix: root.prefix
        })
      }
    }
    await walk(root.sourceDir, '')
  }
  return found.sort((a, b) => a.id.localeCompare(b.id))
}

/**
 * Resolve os ids aceitos contra a lista REAL recém-calculada: id que
 * não está na lista (adulterado, arquivo que sumiu, config que já
 * viaja) é recusado — caminho nenhum vem da tela, só o id.
 */
export function resolveAcceptedDataFiles(ignored, acceptedIds) {
  if (acceptedIds === undefined || acceptedIds === null) return []
  if (!Array.isArray(acceptedIds) || acceptedIds.some((id) => typeof id !== 'string')) {
    throw new Error('A seleção de arquivos aceitos precisa ser uma lista de nomes.')
  }
  const byId = new Map(ignored.map((entry) => [entry.id, entry]))
  const resolved = []
  for (const id of [...new Set(acceptedIds)]) {
    const entry = byId.get(id)
    if (!entry) {
      throw new Error(
        `"${id}" não é um arquivo de dados ignorado deste projeto (pode ter sumido ou já viajar no aplicar). Atualize a lista e tente de novo.`
      )
    }
    resolved.push(entry)
  }
  return resolved
}

/**
 * Coloca os arquivos aceitos dentro da cópia NOVA (ainda temporária,
 * antes da troca): o da pasta original entra por cima do de
 * produção. Antes, o arquivo que está em produção ganha backup em
 * backupDir (mesmo caminho relativo; pasta extra vira subpasta com o
 * nome dela, sem o ../). SQLite entra por cópia consistente
 * (backupDb injetado, WAL-safe) e sidecar velho do destino sai antes,
 * pra WAL de outra época não ser reaplicado.
 *
 * @param {Array} accepted entradas de listIgnoredDataFiles já resolvidas
 * @param {{ tmpDirByPrefix: Map<string,string>, backupDir: string,
 *           backupDb: (src: string, dest: string) => Promise<void> }} args
 * @returns {Promise<{accepted: string[], backups: string[]}>}
 */
export async function placeAcceptedDataFiles(accepted, { tmpDirByPrefix, backupDir, backupDb }) {
  const backups = []
  for (const entry of accepted) {
    const tmpDir = tmpDirByPrefix.get(entry.prefix)
    if (!tmpDir) throw new Error(`Pasta de destino não encontrada pra "${entry.id}".`)
    const destPath = path.join(tmpDir, entry.relativePath)
    if (!isInside(tmpDir, destPath)) {
      throw new Error(`"${entry.id}" apontaria pra fora da cópia isolada. Aceite recusado.`)
    }

    // Backup do que está em produção ANTES de sobrescrever. Sem
    // arquivo em produção não há o que guardar.
    if (entry.productionPath && fsSync.existsSync(entry.productionPath)) {
      const backupRel = entry.prefix
        ? path.join(entry.prefix.replace(/^\.\.\//, ''), entry.relativePath)
        : entry.relativePath
      const backupPath = path.join(backupDir, backupRel)
      if (!isInside(backupDir, backupPath)) {
        throw new Error(`Backup de "${entry.id}" apontaria pra fora da pasta de backups. Aceite recusado.`)
      }
      await fs.mkdir(path.dirname(backupPath), { recursive: true })
      if (entry.kind === 'sqlite') {
        try {
          await backupDb(entry.productionPath, backupPath)
        } catch {
          // Arquivo em produção que não é SQLite válido: guarda os
          // bytes como estão — backup não pode ser o motivo de o
          // aceite falhar nem de dado sumir sem cópia.
          await fs.copyFile(entry.productionPath, backupPath)
        }
      } else {
        await fs.copyFile(entry.productionPath, backupPath)
      }
      backups.push(entry.id)
    }

    await fs.mkdir(path.dirname(destPath), { recursive: true })
    if (entry.kind === 'sqlite') {
      for (const suffix of SQLITE_SIDECARS) {
        await fs.rm(`${destPath}${suffix}`, { force: true }).catch(() => {})
      }
      await backupDb(entry.sourcePath, destPath)
    } else {
      await fs.copyFile(entry.sourcePath, destPath)
    }
  }
  return { accepted: accepted.map((e) => e.id), backups }
}
