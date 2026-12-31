import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  validarNomeScript, textoConfirmacao,
  criarERodarScriptNode, listarScriptsNode, editarScriptNode, apagarScriptNode
} from '../src/main/modules/agent/node-script.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
function cenario() {
  const base = mkdtempSync(path.join(tmpdir(), 'boby-script-'))
  return { projeto: base, scriptsDir: path.join(base, '..', `boby-scripts-${path.basename(base)}`) }
}

test('nome validado: sem caminho, sem .., só .js', () => {
  assert.equal(validarNomeScript('checar-banco.js'), 'checar-banco.js')
  for (const ruim of ['../evil.js', 'pasta/x.js', '/tmp/x.js', '..js', '.oculto.js', 'x.mjs', 'x', 'a b.js', '']) {
    assert.throws(() => validarNomeScript(ruim), /Nome de script inválido|Faltou o nome/, ruim)
  }
})

test('negou: não grava nem roda, nem cria a pasta dela', async () => {
  const { projeto, scriptsDir } = cenario()
  let texto = ''
  const r = await criarERodarScriptNode({
    scriptsDir, cwd: projeto, nome: 'oi.js', codigo: "console.log('oi')",
    confirm: async (t) => { texto = t; return false }
  })
  assert.equal(r.aplicado, false)
  assert.equal(existsSync(scriptsDir), false)
  assert.match(texto, /permissões do seu usuário/)
  assert.match(texto, /console\.log\('oi'\)/)
})

test('aprovado: grava fora do projeto, roda sem shell, saída truncada', async () => {
  const { projeto, scriptsDir } = cenario()
  const r = await criarERodarScriptNode({
    scriptsDir, cwd: projeto, nome: 'oi.js',
    codigo: "console.log('cwd', process.cwd()); console.log('arg', process.argv[2])",
    argumentos: ['a;b'],
    confirm: async () => true
  })
  assert.equal(r.aplicado, true)
  assert.equal(r.codigoSaida, 0)
  assert.match(r.saida, /arg a;b/)
  assert.equal(existsSync(path.join(projeto, 'oi.js')), false)
  assert.equal(readFileSync(path.join(scriptsDir, 'oi.js'), 'utf8').includes('process.cwd'), true)
  assert.deepEqual(await listarScriptsNode({ scriptsDir }), ['oi.js'])
})

test('temporário apaga após rodar; manter guarda na pasta dela', async () => {
  const { projeto, scriptsDir } = cenario()
  let texto = ''
  const r = await criarERodarScriptNode({
    scriptsDir, cwd: projeto, nome: 'temp.js', codigo: "console.log('x')",
    temporario: true, confirm: async (t) => { texto = t; return true }
  })
  assert.match(texto, /temporários: este script é apagado/)
  assert.equal(existsSync(path.join(scriptsDir, 'temp.js')), false)
  assert.match(r.saida, /x/)
  await criarERodarScriptNode({
    scriptsDir, cwd: projeto, nome: 'fica.js', codigo: "console.log('y')",
    temporario: false, confirm: async () => true
  })
  assert.equal(existsSync(path.join(scriptsDir, 'fica.js')), true)
})

test('timeout mata script infinito', async () => {
  const { projeto, scriptsDir } = cenario()
  const r = await criarERodarScriptNode({
    scriptsDir, cwd: projeto, nome: 'loop.js', codigo: 'while (true) {}',
    confirm: async () => true, timeoutMs: 500
  })
  assert.match(r.saida, /tempo esgotado/)
})

test('editar/apagar só os dela, atômico sem temporário sobrando', async () => {
  const { projeto, scriptsDir } = cenario()
  await criarERodarScriptNode({ scriptsDir, cwd: projeto, nome: 'a.js', codigo: "console.log(1)", confirm: async () => true })
  const negado = await editarScriptNode({ scriptsDir, nome: 'a.js', codigo: "console.log(2)", confirm: async () => false })
  assert.equal(negado.aplicado, false)
  assert.match(readFileSync(path.join(scriptsDir, 'a.js'), 'utf8'), /console\.log\(1\)/)
  const editado = await editarScriptNode({ scriptsDir, nome: 'a.js', codigo: "console.log(2)", confirm: async () => true })
  assert.equal(editado.aplicado, true)
  assert.match(readFileSync(path.join(scriptsDir, 'a.js'), 'utf8'), /console\.log\(2\)/)
  assert.deepEqual(readdirSync(scriptsDir), ['a.js'])
  await assert.rejects(
    editarScriptNode({ scriptsDir, nome: 'server.js', codigo: 'x', confirm: async () => true }),
    /só edita os próprios scripts/
  )
  const apagado = await apagarScriptNode({ scriptsDir, nome: 'a.js', confirm: async () => true })
  assert.equal(apagado.aplicado, true)
  assert.deepEqual(await listarScriptsNode({ scriptsDir }), [])
})

test('symlink na pasta dela é recusado', async () => {
  const { projeto, scriptsDir } = cenario()
  const { mkdirSync } = await import('node:fs')
  mkdirSync(scriptsDir, { recursive: true })
  writeFileSync(path.join(projeto, 'alvo.js'), 'console.log(9)')
  symlinkSync(path.join(projeto, 'alvo.js'), path.join(scriptsDir, 'link.js'))
  await assert.rejects(
    criarERodarScriptNode({ scriptsDir, cwd: projeto, nome: 'link.js', codigo: 'console.log(1)', confirm: async () => true }),
    /não é arquivo comum/
  )
})

test('fiação: tool, autônomo fora, selo, manual, prompt, scriptsDir fora do projeto', () => {
  const tools = readFileSync(path.join(root, 'src/main/modules/agent/tools.js'), 'utf8')
  const service = readFileSync(path.join(root, 'src/main/modules/agent/service.js'), 'utf8')
  const manual = readFileSync(path.join(root, 'manual/boby.md'), 'utf8')
  assert.match(tools, /criar_e_rodar_script_node\(params\)/)
  const gate = readFileSync(path.join(root, 'src/main/modules/agent/permission-gate.js'), 'utf8')
  assert.match(gate, /'criar_e_rodar_script_node'/)
  assert.match(gate, /'editar_script_node'/)
  assert.match(tools, /criar_e_rodar_script_node: async \(params\)/)
  assert.match(service, /boby-scripts/)
  assert.match(service, /Quem dispara a permissão é o app/)
  assert.match(manual, /pasta sua separada, fora da/)
  assert.match(manual, /temporários/)
  const view = readFileSync(path.join(root, 'src/renderer/views/settings-view.js'), 'utf8')
  assert.match(view, /Arquivos da Boby temporários/)
  assert.match(view, /setScriptsTemporary/)
  assert.match(textoConfirmacao({ nome: 'x.js', codigo: 'CODIGO', argumentos: [], jaExiste: false }), /código completo ---\nCODIGO/)
})
