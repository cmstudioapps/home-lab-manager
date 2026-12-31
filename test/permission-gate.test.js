// Portão de permissão da Boby: quem dispara a solicitação é o
// app (main), nunca o modelo. Estes testes tentam furar: aprovar
// por parâmetro, injetar senha, ferramenta sem descritor, canal
// de confirmação ausente, negar — nada pode executar.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SENSITIVE_TOOLS, stripApprovalParams, wrapSensitiveTools } from '../src/main/modules/agent/permission-gate.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

function montar({ confirm, senha } = {}) {
  const executadas = []
  const tools = { estado_projeto: async () => 'ok-leitura' }
  const descriptors = {}
  for (const name of SENSITIVE_TOOLS) {
    tools[name] = async (params, info) => {
      executadas.push({ name, params, senhaRecebida: info?.senha ?? null })
      return `executou ${name}`
    }
    descriptors[name] = () => ({
      comando: `ação ${name}`,
      titulo: 'Confirma?',
      pasta: { tipo: 'isolada', caminho: '/tmp/copia' },
      ...(senha ? { senha } : {})
    })
  }
  return { wrapped: wrapSensitiveTools(tools, descriptors, confirm), executadas }
}

test('toda ação sensível passa pelo cartão antes de executar', async () => {
  const cartoes = []
  const { wrapped, executadas } = montar({
    confirm: async (card) => { cartoes.push(card); return true }
  })
  for (const name of SENSITIVE_TOOLS) {
    const antes = executadas.length
    const result = await wrapped[name]({})
    assert.equal(result, `executou ${name}`)
    assert.equal(executadas.length, antes + 1)
    assert.equal(cartoes.at(-1).comando, `ação ${name}`)
  }
  assert.equal(cartoes.length, SENSITIVE_TOOLS.length)
  // Leitura não pede cartão.
  assert.equal(await wrapped.estado_projeto(), 'ok-leitura')
  assert.equal(cartoes.length, SENSITIVE_TOOLS.length)
})

test('bypass: modelo aprovando por parâmetro não pula o cartão nem executa sem sim', async () => {
  let cartoes = 0
  const { wrapped, executadas } = montar({
    confirm: async () => { cartoes += 1; return false }
  })
  for (const name of SENSITIVE_TOOLS) {
    const result = await wrapped[name]({
      aprovado: true, approved: true, confirmado: true, confirm: true,
      permissao: true, autorizacao: 'sim', senha: '1234', pin: '1234', sudo: true
    })
    assert.match(result, /NÃO aprovou/)
  }
  assert.equal(cartoes, SENSITIVE_TOOLS.length) // cartão sempre disparado pelo app
  assert.equal(executadas.length, 0)
})

test('bypass: parâmetros de aprovação/senha são removidos antes da implementação', async () => {
  const { wrapped, executadas } = montar({ confirm: async () => true })
  await wrapped.aplicar_alteracoes({ aprovado: true, senha: 'segredo', snapshotId: 7 })
  assert.deepEqual(executadas[0].params, { snapshotId: 7 })
  assert.equal(executadas[0].senhaRecebida, null)
  assert.deepEqual(stripApprovalParams({ PIN: '1', Password: 'x', comando: 'ls' }), { comando: 'ls' })
})

test('fail-closed: sem canal de confirmação, sem descritor ou descritor com erro', async () => {
  const semCanal = montar({ confirm: undefined })
  assert.match(await semCanal.wrapped.iniciar_servidor({}), /NÃO aprovou/)
  assert.equal(semCanal.executadas.length, 0)

  assert.throws(
    () => wrapSensitiveTools({ aplicar_alteracoes: async () => 'x' }, {}, async () => true),
    /sem descritor de confirmação/
  )

  const comErro = wrapSensitiveTools(
    { rodar_comando: async () => 'executou' },
    { rodar_comando: () => ({ erro: 'comando fora da lista' }) },
    async () => { throw new Error('cartão não devia abrir') }
  )
  assert.equal(await comErro.rodar_comando({ comando: 'rm -rf /' }), 'comando fora da lista')
})

test('card seguro: PIN/senha exigido, só vai pra ação aprovada e não volta no resultado', async () => {
  // Aprovado no clique mas sem senha = não executa.
  const semSenha = montar({ confirm: async () => true, senha: { tipo: 'pin', rotulo: 'PIN' } })
  assert.match(await semSenha.wrapped.aplicar_alteracoes({}), /NÃO aprovou/)
  assert.equal(semSenha.executadas.length, 0)

  // Com senha do cartão: executa, implementação recebe, resultado não contém.
  const comSenha = montar({
    confirm: async (card) => {
      assert.deepEqual(card.senha, { tipo: 'pin', rotulo: 'PIN' })
      return { aprovado: true, senha: '9876' }
    },
    senha: { tipo: 'pin', rotulo: 'PIN' }
  })
  const result = await comSenha.wrapped.aplicar_alteracoes({})
  assert.equal(comSenha.executadas[0].senhaRecebida, '9876')
  assert.doesNotMatch(result, /9876/)

  // Root futuro: mesmo mecanismo, sem comando sudo livre hoje.
  const rootCard = montar({
    confirm: async () => ({ aprovado: true, senha: 'root-secreta' }),
    senha: { tipo: 'root', rotulo: 'Senha de administrador' }
  })
  const r2 = await rootCard.wrapped.baixar_copia_isolada({})
  assert.equal(rootCard.executadas[0].senhaRecebida, 'root-secreta')
  assert.doesNotMatch(r2, /root-secreta/)
})

test('fiação: tools usa o portão, service valida PIN, card é mascarado e senha não é salva/logada', () => {
  const tools = readFileSync(path.join(root, 'src/main/modules/agent/tools.js'), 'utf8')
  assert.match(tools, /wrapSensitiveTools\(tools, descriptors, ctx\.requestConfirm\)/)
  // Nenhuma implementação pede confirmação por conta própria:
  // quem dispara é o portão, uma vez só, pra toda ação sensível.
  assert.doesNotMatch(tools, /ctx\.requestConfirm\(/)
  for (const name of SENSITIVE_TOOLS) assert.match(tools, new RegExp(`${name}:`), `descritor de ${name}`)

  const service = readFileSync(path.join(root, 'src/main/modules/agent/service.js'), 'utf8')
  assert.match(service, /verifyPin\(digitada\)/)
  assert.match(service, /pinRequired: \(\) => hasPin\(\)/)
  assert.doesNotMatch(service, /console\.(log|error)\([^)]*senha/)

  const panel = readFileSync(path.join(root, 'src/renderer/components/agent-panel.js'), 'utf8')
  assert.match(panel, /senhaInput\.type = 'password'/)
  assert.match(panel, /senhaInput\.value = ''/)
  assert.doesNotMatch(panel, /localStorage[^\n]*senha/)
})
