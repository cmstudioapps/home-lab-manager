// Portão de permissão da Boby (ordem do Caio): quem dispara a
// solicitação é o APP (main), nunca o agente/modelo. O modelo só
// chama a ferramenta; a função, ao ser chamada, passa por este
// portão antes de executar qualquer ação sensível — e só executa
// depois que a pessoa aprova no cartão na tela.
//
// Estrutural, não prompt: não existe parâmetro que o modelo possa
// mandar pra pular (aprovado/confirmado/senha são removidos dos
// parâmetros), ferramenta sensível sem descritor de confirmação
// derruba a montagem (fail-closed), sem canal de confirmação a
// ação é negada, e negar/expirar nunca executa.
//
// Senha/PIN: quando o descritor (código do main, nunca o modelo)
// marca `senha`, o cartão pede o campo mascarado. O valor só
// existe na memória do main durante a ação aprovada, é entregue
// só à implementação daquela ação e descartado em seguida —
// nunca salvo, nunca logado, nunca volta pro modelo (resultado
// da ferramenta é texto da implementação, sem a senha).

/** Toda ferramenta que muda estado ou tira dado da máquina. */
export const SENSITIVE_TOOLS = Object.freeze([
  'ativar_modo_isolado',
  'desativar_modo_isolado',
  'iniciar_servidor',
  'parar_servidor',
  'reiniciar_servidor',
  'rodar_comando',
  'aplicar_alteracoes',
  'voltar_versao',
  'baixar_banco',
  'baixar_copia_isolada',
  'editar_package_json',
  'criar_e_rodar_script_node',
  'editar_script_node',
  'apagar_script_node',
  'ligar_internet',
  'desligar_internet',
  'definir_numero_oficial_whatsapp',
  'remover_numero_oficial_whatsapp'
])

// Chaves que o modelo poderia tentar usar pra fingir aprovação ou
// injetar senha. Removidas sempre, em qualquer ferramenta sensível.
const APPROVAL_KEYS = new Set([
  'aprovado', 'aprovada', 'approved', 'confirmado', 'confirmada', 'confirmed',
  'confirm', 'confirmacao', 'permissao', 'permission', 'autorizado',
  'autorizada', 'autorizacao', 'senha', 'password', 'pin', 'root', 'sudo'
])

export function stripApprovalParams(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return params
  const clean = {}
  for (const [key, value] of Object.entries(params)) {
    if (APPROVAL_KEYS.has(key.toLowerCase())) continue
    clean[key] = value
  }
  return clean
}

const DENIALS = {
  rodar_comando: 'O usuário NÃO aprovou esse comando. Não rode de novo sem ele pedir.',
  aplicar_alteracoes: 'O usuário NÃO aprovou aplicar. Não insista.',
  voltar_versao: 'O usuário NÃO aprovou o rollback. Não insista.',
  editar_package_json: 'O usuário NÃO aprovou a edição do package.json. Não insista nem tente de outro jeito.',
  criar_e_rodar_script_node: 'O usuário NÃO aprovou o script. Não gravei nem rodei nada. Não insista nem tente de outro jeito.',
  editar_script_node: 'O usuário NÃO aprovou a edição do script. Não insista.',
  apagar_script_node: 'O usuário NÃO aprovou apagar o script. Não insista.',
  ligar_internet: 'O usuário NÃO aprovou colocar no ar na internet. Não insista nem tente de outro jeito.',
  desligar_internet: 'O usuário NÃO aprovou desligar a internet. Não insista.',
  definir_numero_oficial_whatsapp: 'O usuário NÃO aprovou travar no número oficial. Não insista nem tente de outro jeito.',
  remover_numero_oficial_whatsapp: 'O usuário NÃO aprovou remover o número oficial. Não insista.'
}

function denialFor(name) {
  return DENIALS[name] || 'O usuário NÃO aprovou essa ação na tela. Não insista nem tente de outro jeito.'
}

/**
 * Embrulha as ferramentas sensíveis com o portão.
 * @param {Record<string, Function>} tools implementações (params, infoAprovada)
 * @param {Record<string, (params:any)=>Promise<object>|object>} descriptors
 *   Descritor do main: valida antes e descreve o cartão
 *   { comando, titulo, pasta, origem, diff, senha?: {tipo, rotulo} }
 *   ou { erro } pra recusar sem cartão. Campos com `_` são internos
 *   (estado já validado que a implementação executa, sem divergir
 *   do que a pessoa aprovou) e nunca vão pra tela nem pro modelo.
 * @param {(info:object)=>Promise<boolean|{aprovado:boolean, senha?:string}>} requestConfirm
 *   Canal do app que mostra o cartão e espera a pessoa.
 */
export function wrapSensitiveTools(tools, descriptors, requestConfirm) {
  const wrapped = { ...tools }
  for (const name of SENSITIVE_TOOLS) {
    if (typeof tools[name] !== 'function') continue // readOnly removeu
    const describe = descriptors?.[name]
    if (typeof describe !== 'function') {
      throw new Error(`Ferramenta sensível "${name}" sem descritor de confirmação — montagem recusada (fail-closed).`)
    }
    const impl = tools[name]
    wrapped[name] = async (rawParams) => {
      const params = stripApprovalParams(rawParams)
      const info = await describe(params)
      if (info?.erro) return info.erro
      if (typeof requestConfirm !== 'function') return denialFor(name)
      // Só o que o cartão mostra atravessa pro renderer.
      const card = {
        comando: info.comando,
        titulo: info.titulo,
        pasta: info.pasta,
        origem: info.origem,
        diff: info.diff,
        senha: info.senha ? { tipo: info.senha.tipo, rotulo: info.senha.rotulo } : undefined
      }
      const answer = await requestConfirm(card)
      const approved = answer === true || answer?.aprovado === true
      if (!approved) return denialFor(name)
      // Senha exigida pelo descritor e não fornecida = não executa,
      // mesmo se o canal de confirmação disser "aprovado".
      let senha = typeof answer?.senha === 'string' && answer.senha ? answer.senha : null
      if (info.senha && !senha) return denialFor(name)
      try {
        return await impl(params, { ...info, senha })
      } finally {
        senha = null // descartada; nunca salva/logada/devolvida
      }
    }
  }
  return wrapped
}
