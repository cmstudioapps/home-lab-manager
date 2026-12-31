// Banco de produção designado: camada de segurança do deploy.
//
// O arquivo que a pessoa escolhe no seletor da aba Produção é só a
// SEMENTE: na primeira aplicação ele é copiado pra cópia isolada e,
// a partir daí, quem vale é a cópia de PRODUÇÃO (onde o servidor no
// ar grava presença, pedidos, o que for). Reaplicar código NUNCA
// recopia o arquivo da pasta original por cima dela sem consentimento
// explícito — era exatamente esse o bug: aplicar uma correção de
// código apagava os dados gravados em produção desde o último deploy.
//
// Módulo puro (fs/path, backup injetado) pra regra ser testável em
// Node sem Electron: service.js injeta o backup WAL-safe do
// better-sqlite3; o teste injeta uma cópia comum e prova o conteúdo.

import fs from 'node:fs/promises'
import path from 'node:path'

/** Quantos backups de substituição guardar por projeto. */
export const PRODUCTION_DB_BACKUP_LIMIT = 5

/**
 * Decide o que o deploy faz com o banco designado.
 *
 * @param {{ designatedRelativePath: string|null,
 *           deployedRelativePath: string|null,
 *           hasProductionCopy: boolean,
 *           replaceConfirmed: boolean }} args
 * @returns {{ action: 'none'|'seed'|'preserve'|'replace'|'remove'|'needs-confirmation' }}
 *   none: nenhum banco designado e nenhuma cópia de produção.
 *   remove: nenhum designado, cópia preservada existe e a pessoa
 *     confirmou apagar (backup antes, igual substituir).
 *   seed: ainda não existe cópia de produção — semeia da pasta original.
 *   preserve: cópia de produção existe e fica como está (padrão).
 *   replace: pessoa confirmou explicitamente substituir pelo arquivo
 *     da pasta original (backup antes, ver backupProductionDb).
 *   needs-confirmation: o seletor passou a apontar pra outro arquivo
 *     e já existe cópia de produção — trocar de banco é substituição,
 *     então o deploy para e pede a confirmação explícita em vez de
 *     decidir sozinho.
 */
export function decideProductionDbAction({
  designatedRelativePath,
  deployedRelativePath,
  hasProductionCopy,
  replaceConfirmed
}) {
  if (!designatedRelativePath) {
    // Limpar o seletor não apaga dado de produção: a cópia continua
    // preservada na isolada até a pessoa confirmar remover.
    if (!hasProductionCopy) return { action: 'none' }
    return { action: replaceConfirmed ? 'remove' : 'preserve' }
  }
  if (!hasProductionCopy) return { action: 'seed' }
  if (replaceConfirmed) return { action: 'replace' }
  if (deployedRelativePath && deployedRelativePath !== designatedRelativePath) {
    return { action: 'needs-confirmation' }
  }
  return { action: 'preserve' }
}

/** Sidecars do SQLite em WAL: acompanham o banco, nunca ficam órfãos. */
export const DB_SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal']

/**
 * Decide o que o ROLLBACK faz com o banco de produção (Caio,
 * 2026-12-31): voltar o banco junto só com aceite explícito da
 * pessoa; sem aceite, rollback é só código e o banco de produção
 * ATUAL é preservado — igual o aplicar faz. Sem cópia atual, o
 * banco da versão antiga também não ressuscita sozinho.
 */
export function planRollbackProductionDb({ restoreConfirmed, currentRelativePath, hasCurrentCopy, targetRelativePath }) {
  if (restoreConfirmed === true) return { action: 'restore', destRelativePath: targetRelativePath ?? null }
  if (hasCurrentCopy && currentRelativePath) {
    return { action: 'preserve', destRelativePath: currentRelativePath }
  }
  return { action: 'remove-target', destRelativePath: null }
}

/** Apaga um banco e seus sidecars WAL (arquivo ausente é ok). */
export async function removeDbFiles(dbPath) {
  if (!dbPath) return
  await fs.rm(dbPath, { force: true })
  for (const suffix of DB_SIDECAR_SUFFIXES) {
    await fs.rm(`${dbPath}${suffix}`, { force: true })
  }
}

/**
 * Coloca o banco certo dentro do snapshot novo, na posição relativa
 * que o código espera. preserve copia DA CÓPIA DE PRODUÇÃO atual;
 * seed/replace copiam do arquivo da pasta original. A cópia em si é
 * injetada (backupDb) porque em produção ela precisa ser o backup
 * WAL-safe do better-sqlite3, nunca cópia crua de bytes.
 */
export async function placeProductionDb({ action, devDbPath, productionDbPath, destPath, backupDb }) {
  if (action === 'none' || action === 'remove') return null
  const sourcePath = action === 'preserve' ? productionDbPath : devDbPath
  await fs.mkdir(path.dirname(destPath), { recursive: true })
  await backupDb(sourcePath, destPath)
  return { action, sourcePath, destPath }
}

/**
 * Backup da cópia de produção ANTES de qualquer substituição, em
 * deployments/<id>/db-backups/<carimbo>-<arquivo>. Se o backup
 * falhar, a exceção sobe e o deploy aborta com a produção intacta —
 * substituir sem backup não é uma opção. Guarda os últimos
 * PRODUCTION_DB_BACKUP_LIMIT.
 */
export async function backupProductionDb({ productionDbPath, backupDir, stamp, backupDb }) {
  await fs.mkdir(backupDir, { recursive: true })
  const backupName = `${stamp}-${path.basename(productionDbPath)}`
  const backupPath = path.join(backupDir, backupName)
  await backupDb(productionDbPath, backupPath)
  const entries = (await fs.readdir(backupDir)).sort()
  for (const old of entries.slice(0, Math.max(0, entries.length - PRODUCTION_DB_BACKUP_LIMIT))) {
    await fs.rm(path.join(backupDir, old), { recursive: true, force: true })
  }
  return { backupName, backupPath }
}
