// Origem vigente das Ações — mesma regra do terminal/editor/arquivos
// de dados: servidor rodando manda (rodando na cópia isolada, a ação
// roda nela; rodando na original, nela); parado com cópia existente,
// quem clica escolhe; sem cópia, pasta original.
//
// Distinção padrão x customizado (não quebrar ação existente):
// - cwd vazio/nulo, igual à pasta do projeto ou DENTRO dela = padrão
//   do projeto: segue a origem vigente (subpasta vira a mesma
//   subpasta na cópia). Era assim que o formulário gravava: o campo
//   "Onde executar" vinha preenchido com a pasta original, então
//   tratar esse valor como escolha fixa manteria o bug pra sempre.
// - cwd FORA da árvore do projeto = caminho escolhido de propósito:
//   roda literalmente ali, sem seguir origem nenhuma.

import path from 'node:path'

function dentroDe(raiz, alvo) {
  const rel = path.relative(path.resolve(raiz), path.resolve(alvo))
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))
}

/** 'vigente' (segue isolado/original) ou 'customizado' (fixo). */
export function classificarCwdAcao({ cwd, projectDirectory }) {
  if (!projectDirectory) return 'customizado'
  if (!cwd) return 'vigente'
  return dentroDe(projectDirectory, cwd) ? 'vigente' : 'customizado'
}

/**
 * @param {{ cwd?: string|null, projectDirectory: string,
 *   snapshotDir?: string|null, productionMode?: boolean,
 *   hasDeployment?: boolean, running?: boolean,
 *   escolha?: 'isolada'|'original'|'automatico'|null }} args
 *   escolha 'automatico' = automação (ninguém pra perguntar): parado
 *   segue o modo produção, igual ao comando do servidor iniciaria.
 * @returns {{ cwd: string|null, tipo: 'isolada'|'original'|'customizado',
 *   precisaEscolher: boolean }}
 */
export function resolverCwdAcao({
  cwd,
  projectDirectory,
  snapshotDir,
  productionMode,
  hasDeployment,
  running,
  escolha
}) {
  if (classificarCwdAcao({ cwd, projectDirectory }) === 'customizado') {
    return { cwd: cwd || null, tipo: 'customizado', precisaEscolher: false }
  }
  const relativo = cwd ? path.relative(path.resolve(projectDirectory), path.resolve(cwd)) : ''
  let tipo
  if (running) {
    // Rodando em produção só é possível com cópia aplicada; produção
    // ligado sem cópia com algo no ar = subiu da original antes.
    tipo = productionMode && hasDeployment ? 'isolada' : 'original'
  } else if (escolha === 'isolada' || escolha === 'original') {
    tipo = escolha === 'isolada' && hasDeployment && snapshotDir ? 'isolada' : 'original'
  } else if (escolha === 'automatico') {
    tipo = productionMode && hasDeployment && snapshotDir ? 'isolada' : 'original'
  } else if (hasDeployment && snapshotDir) {
    return { cwd: null, tipo: 'original', precisaEscolher: true }
  } else {
    tipo = 'original'
  }
  const raiz = tipo === 'isolada' ? snapshotDir : projectDirectory
  return { cwd: path.join(raiz, relativo), tipo, precisaEscolher: false }
}
