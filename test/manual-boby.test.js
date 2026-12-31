import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  parseManual,
  consultarManual,
  pesquisarManual,
  lerManual
} from '../src/main/modules/agent/manual.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const manualReal = readFileSync(path.join(root, 'manual', 'boby.md'), 'utf8')

const TOPICOS = ['ambiente', 'internet', 'produção', 'aplicar', 'rollback', 'limites', 'comandos', 'banco-json', 'bloqueio-facial', 'whatsapp']

test('manual real: os 9 tópicos existem, cada um com resumo enxuto', () => {
  const topicos = parseManual(manualReal)
  assert.deepEqual(topicos.map((t) => t.nome), TOPICOS)
  for (const t of topicos) {
    assert.ok(t.resumo.length > 80, `${t.nome}: resumo curto demais`)
    assert.ok(t.resumo.length < 900, `${t.nome}: resumo não é enxuto (${t.resumo.length})`)
    assert.ok(t.corpo.length > t.resumo.length, `${t.nome}: corpo devia detalhar além do resumo`)
  }
})

test('consultar_manual: só o resumo do tópico, nunca o manual inteiro', () => {
  const resposta = consultarManual(manualReal, 'produção')
  assert.match(resposta, /réplica perfeita/)
  assert.ok(resposta.length < manualReal.length / 4, 'resposta grande demais pra um resumo')
  // Detalhe que só existe no corpo não vaza no resumo.
  assert.doesNotMatch(resposta, /selo vermelho\): cópia congelada/)
  // Sem acento e por pedaço do nome também casa.
  assert.match(consultarManual(manualReal, 'producao'), /Manual — produção/)
  assert.match(consultarManual(manualReal, 'bloqueio'), /Manual — bloqueio-facial/)
})

test('consultar_manual: tópico desconhecido lista os tópicos, sem inventar', () => {
  const resposta = consultarManual(manualReal, 'tunelamento')
  assert.match(resposta, /não existe no manual/)
  for (const nome of TOPICOS) assert.ok(resposta.includes(nome), nome)
})

test('pesquisar_manual: só trechos relacionados, limitados', () => {
  const resposta = pesquisarManual(manualReal, 'rollback')
  assert.match(resposta, /\[rollback\]/)
  assert.ok(resposta.length < manualReal.length / 3, 'busca devolveu texto demais')
  assert.match(pesquisarManual(manualReal, 'PIN'), /bloqueio-facial/)
  assert.match(pesquisarManual(manualReal, 'xilofone'), /Nada no manual/)
  assert.match(pesquisarManual(manualReal, ''), /Faltou a palavra/)
})

test('lerManual: relê do disco a cada consulta (editou o .md, vale já)', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'manual-boby-'))
  const arquivo = path.join(dir, 'boby.md')
  writeFileSync(arquivo, '# M\n\n## ambiente\n\n> Resumo: versão um.\n\nCorpo um.\n')
  assert.match(consultarManual(await lerManual(arquivo), 'ambiente'), /versão um/)
  writeFileSync(arquivo, '# M\n\n## ambiente\n\n> Resumo: versão dois.\n\nCorpo dois.\n')
  assert.match(consultarManual(await lerManual(arquivo), 'ambiente'), /versão dois/)
})

test('manual empacotado: extraResources leva manual/boby.md pra fora do código', () => {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.ok(
    pkg.build.extraResources.some((e) => e.from === 'manual/boby.md' && e.to === 'manual/boby.md'),
    'extraResources sem o manual'
  )
})

test('tools da Boby expõem consultar/pesquisar manual; prompt só aponta', () => {
  const tools = readFileSync(path.join(root, 'src/main/modules/agent/tools.js'), 'utf8')
  assert.match(tools, /async consultar_manual\(params\)/)
  assert.match(tools, /async pesquisar_manual\(params\)/)
  assert.match(tools, /\[\[!consultar_manual:/)
  assert.match(tools, /\[\[!pesquisar_manual:/)
  // Leitura: não entra na lista de ação (modo autônomo pode consultar).
  const gate = readFileSync(path.join(root, 'src/main/modules/agent/permission-gate.js'), 'utf8')
  const actionTools = gate.match(/SENSITIVE_TOOLS = Object\.freeze\(\[([^\]]*)\]\)/)[1]
  assert.doesNotMatch(actionTools, /manual/)

  const service = readFileSync(path.join(root, 'src/main/modules/agent/service.js'), 'utf8')
  assert.match(service, /MANUAL: você tem um manual/)
  assert.match(service, /Consulte ANTES de explicar/)
  // Conteúdo do manual não mora no prompt.
  assert.doesNotMatch(service, /réplica perfeita/)
  assert.doesNotMatch(service, /5 versões/)
})
