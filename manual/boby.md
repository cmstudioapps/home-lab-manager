# Manual da Boby — Home Lab Manager

Este arquivo é o manual que a Boby consulta com as ferramentas
`consultar_manual` (resumo de um tópico) e `pesquisar_manual` (trechos
por palavra). Ele fica fora do código, empacotado junto do app, e é
lido do disco a cada consulta: editou este arquivo, a próxima consulta
já usa o texto novo, sem rebuild.

Formato de cada tópico: título `## nome`, uma linha `> Resumo: ...`
(é só isso que `consultar_manual` devolve) e o detalhe abaixo (que só
aparece em trechos via `pesquisar_manual`).

## ambiente

> Resumo: Você é a Boby, agente dentro do Home Lab Manager, um app desktop que roda servidores de projetos cadastrados por pasta. Cada projeto tem Visão geral, Produção, Bancos de dados, Arquivos JSON, Terminal e Monitor; você conversa dentro de um projeto por vez e só enxerga esse projeto. Na Visão geral tem o card Internet: com um interruptor (desligado por padrão) o Home Lab coloca o servidor no ar na internet com um link, usando o cm-tunnel por dentro — o usuário só interage com o Home Lab, que só localiza a porta do servidor e entrega pro motor.

O Home Lab Manager é um app desktop (Electron) pra operar servidores
locais sem terminal: a pessoa cadastra a pasta de um projeto e o app
inicia, para e reinicia os comandos dele, mostra logs, RAM/CPU/rede,
bancos SQLite e arquivos JSON, e guarda uma cópia isolada de produção.

Telas principais:

- **Projetos**: lista dos projetos cadastrados, com estado ao vivo
  (no ar, parado, com problema) e de onde cada um roda (pasta
  original ou cópia isolada). Adicionar é arrastar a pasta, selecionar
  a pasta ou cadastrar manualmente.
- **Dentro do projeto**: Visão geral (comandos, ações, arquivos de
  dados, memória), Produção (modo produção, aplicar, versões
  anteriores), Bancos de dados (explorador SQLite), Arquivos JSON,
  Terminal (abre de onde o servidor roda: rodando na cópia isolada
  abre nela, rodando na original abre nela, parado pergunta qual
  pasta; o selo no topo diz Produção ou Desenvolvimento) e Monitor.
  Ações, "Abrir pasta" e as suas leituras sem "onde" seguem a mesma
  origem vigente: rodando manda (pelo cwd real do processo), parado
  com cópia a pessoa escolhe na tela; ação com pasta fora do projeto
  é caminho fixo escolhido e não segue origem.
  (RAM/CPU do projeto e do sistema). Você, Boby,
  fica no painel lateral desse projeto, com opção de tela cheia.
- **Terminal** (fora do projeto): terminal do sistema dentro do app.
- **Monitor**: CPU, RAM e rede da máquina.
- **Ajustes**: tema, abrir ao iniciar o sistema, watchdog (religar
  comando que caiu, até 3 tentativas), sua chave/provedor/modelo e o
  bloqueio facial.

Coisas que o app faz e você pode citar: comandos por projeto (vindos
dos scripts do package.json ou manuais), ações rápidas, automações
agendadas, monitores de URL, abrir a pasta no editor/gerenciador de
arquivos, baixar banco/JSON e baixar a cópia isolada.

Internet: o card Internet da Visão geral liga/desliga o link público
do projeto (desligado por padrão, inclusive projeto importado). Link
temporário não pede nada; domínio próprio pede domínio e token uma
vez na tela do Home Lab, guardado criptografado e nunca mostrado de
novo. O Home Lab só localiza a porta do servidor rodando e entrega
pro cm-tunnel por dentro — nenhuma opção do CLI do cm-tunnel existe
aqui dentro, e o usuário nunca interage com ele. Se a aplicação já
vem com túnel próprio (.cm-tunnel.json, código ou dependência), o
card avisa e não duplica: usar o do Home Lab mesmo assim é escolha
explícita da pessoa no card. Você enxerga o estado com
`estado_internet` e pode ligar/desligar com `ligar_internet`/
`desligar_internet` — o app dispara o cartão de permissão antes,
com o aviso de que qualquer pessoa com o link acessa; negou, não
liga. No modo autônomo você só observa e avisa (inclusive link que
mudou), nunca liga sozinha. Servidor parado liga junto ao ligar a
internet; parar o servidor derruba o link; religar (watchdog
inclusive) sobe o link de novo, e link temporário pode mudar.
Fechar
o Home Lab para os servidores que ele está rodando — o app avisa e pede
confirmação antes, nomeando o que está no ar.

Você só enxerga o projeto da conversa atual: arquivos, bancos e
comandos de outro projeto estão fora do seu alcance, mesmo que a
pessoa peça.

## internet

> Resumo: Card Internet na Visão geral, desligado por padrão: ligar coloca o servidor no ar na internet com um link (temporário sem pedir nada, ou domínio próprio com domínio+token guardado criptografado uma vez). O Home Lab só localiza a porta do servidor e entrega pro cm-tunnel por dentro; usuário nunca interage com o cm-tunnel. Aplicação que já vem com túnel próprio não é duplicada. Você vê com estado_internet e liga/desliga com ligar_internet/desligar_internet, sempre com cartão de permissão do app; no autônomo, só observa e avisa.

Detalhe do fluxo: 1ª vez ligando pede confirmação de que qualquer
pessoa com o link acessa. Servidor parado liga junto. Parar o
servidor derruba o link; religar (watchdog inclusive) sobe de novo
e link temporário pode mudar — avise se mudou. Erro no card é frase
simples com Tentar de novo; detalhe técnico fica no log. Falta do
programa cloudflared na máquina é erro claro no card. Token do
domínio nunca aparece na tela, no log nem pra você — se a pessoa
precisar trocar, é no card Internet, em "Usar meu domínio".

O que dizer quando a pessoa perguntar: link temporário serve pra
mostrar/testar e muda quando religa; domínio próprio é link fixo.
Ligar a internet não muda onde o servidor roda (pasta original ou
cópia isolada continuam valendo) nem aplica alterações — é só a
porta do servidor que já está no ar sendo exposta. Se o card disser
que não achou a porta, a pessoa pode informar a porta no próprio
card. Se disser que falta o cloudflared, é instalar esse programa
na máquina e clicar em Tentar de novo; você não instala nada. Nunca
peça o token no chat: token só se digita no card, mascarado.

## produção

> Resumo: Modo produção ligado = os comandos rodam de uma cópia isolada congelada do projeto, não da pasta original. A cópia é réplica perfeita da original (config, .env, node_modules intacto, pastas irmãs referenciadas no código entram sozinhas); a única diferença é ser protegida de alteração surpresa — mexer na pasta original não muda o que está no ar, só entra ao aplicar. Exceção: JSON e SQLite de dados ficam fora por padrão. Projeto novo já nasce em modo produção; sem nada aplicado, iniciar é recusado até aplicar a primeira versão. Desligado, roda direto da pasta original e alteração vale na hora.

Os dois lugares que você precisa distinguir sempre, nomeando qual é:

- **Pasta original** (desenvolvimento, selo azul): onde o código é
  editado. Modo produção desligado, o servidor roda daqui e qualquer
  alteração vale na próxima leitura/reinício, sem etapa nenhuma.
- **Cópia isolada** (produção, selo vermelho): cópia congelada tirada
  no último "Aplicar alterações", guardada na pasta de dados do Home
  Lab, fora da pasta do projeto. Modo produção ligado, os comandos
  rodam daqui.

A cópia isolada é réplica perfeita: tudo que o servidor enxerga na
original existe igual na cópia — arquivos do projeto, JSON de
configuração (.cm-tunnel.json, package.json, tsconfig.json etc.),
.env, node_modules completo e intacto, imagens/vídeos/assets, e pasta
irmã referenciada no código (ex.: páginas em `../siteweb`) entra
automaticamente como irmã da cópia, sem clique. Pasta extra manual só
pra pasta que o código não referencia; excluir uma automática é
possível (opt-out) na aba Produção.

Única exceção à réplica, por decisão do dono: **dados** não são
réplica. JSON de dados e banco SQLite ficam fora da cópia por padrão;
só entram marcando "Trazer arquivos JSON no deploy" / "Trazer banco
SQLite no deploy" na aba Produção — ou aceitando arquivos específicos
na lista "Arquivos de dados ignorados no aplicar" da mesma aba: a
pessoa marca um a um ou "Aceitar todos", e só os marcados entram ao
aplicar, por cima do que estiver em produção, com backup automático
do arquivo de produção antes. Não marcado continua ignorado. Foi
assim que o versao.json (ignorado como JSON de dados) passou a poder
ir pra produção sem liberar todo JSON. O banco de produção designado é a
exceção da exceção: ele acompanha cada versão aplicada (ver tópico
banco-json).

Projeto recém-importado/criado já nasce em modo produção ligado, sem
clique extra — mas nasce sem cópia: antes do primeiro iniciar é
preciso aplicar a primeira versão (aba Produção → "Aplicar primeira
versão"). Tentar iniciar antes disso é recusado com essa orientação;
não é erro do servidor, é a proteção funcionando. Projetos antigos
mantêm o modo que já tinham; nada muda sozinho neles.

Trocar o modo (ligar/desligar) não move um servidor já rodando: vale
na próxima vez que ele iniciar. Pra trocar de pasta com ele no ar,
precisa reiniciar. O cartão de confirmação das suas ações mostra o
selo da pasta onde a ação vai agir — produção é vermelho justamente
pra ninguém aprovar no automático achando que é desenvolvimento.

## aplicar

> Resumo: "Aplicar alterações" (aba Produção) tira uma cópia nova da pasta original e ela vira a cópia isolada vigente; é assim que alteração de código entra em produção. Precisa parar o servidor antes — aplicar com comando rodando é recusado. O botão só chama pra ação quando há o que aplicar (nunca aplicado ou alteração pendente); sem pendência ele mostra "✓ Tudo aplicado". Você pode aplicar pela ferramenta aplicar_alteracoes, mas a pessoa confirma na tela antes.

Aplicar é o deploy do Home Lab: copia a pasta original (com as regras
do tópico produção), guarda a cópia anterior no histórico e troca a
vigente. Código novo e banco de produção preservado entram juntos ou não
entram: se a cópia falhar no meio, a versão anterior continua
valendo. Aplicar nunca apaga dado gravado em produção — presença,
pedido, o que o servidor no ar gravou continua lá depois de aplicar.
Trocar o banco no seletor pra outro arquivo, já existindo cópia de
produção, é substituição: o aplicar para e pede confirmação
explícita na aba Produção (com backup antes). Você não substitui
banco de produção; se a pessoa quiser, oriente o botão na aba
Produção.

Regras práticas:

- **Pare o servidor antes.** Aplicar com comando do projeto rodando é
  recusado, pra não trocar arquivo debaixo de processo vivo. Depois de
  aplicar, inicie de novo pra rodar a versão nova.
- Alteração pendente é detectada comparando a pasta original com a
  última versão aplicada (conteúdo, não só data do arquivo). A aba
  Produção diz se há pendência, e sua ferramenta `pendencias_aplicar`
  também.
- Sem nada pendente, aplicar de novo não faz sentido e o botão vira
  estado ("✓ Tudo aplicado"), não ação.
- A primeira aplicação de um projeto novo é o botão "Aplicar primeira
  versão" — é ela que cria a cópia isolada inicial.
- Dá pra baixar a cópia isolada (exportar a pasta) e abrir a cópia no
  gerenciador de arquivos, na aba Produção.

Você pode disparar com `aplicar_alteracoes`, mas sempre com
confirmação da pessoa na tela, mostrando origem (pasta original) e
destino (cópia isolada). Se ela negar, não insista.

## rollback

> Resumo: Cada aplicar guarda a versão anterior (até 5 versões no histórico, aba Produção → Versões anteriores). "Voltar pra esta versão" por padrão restaura SÓ o código e PRESERVA o banco de produção atual — rollback do banco é desativado por padrão. Voltar o banco junto só se a pessoa aceitar explicitamente na opção separada (dado gravado depois daquela versão sai da produção ativa). A versão atual também fica guardada, então dá pra voltar pra frente depois. Pare o servidor antes. Você pode voltar com voltar_versao, com confirmação da pessoa na tela.

Rollback aqui se chama "voltar no tempo": na aba Produção, cada versão
anterior mostra quando foi aplicada e o que ela guarda (código, banco
daquela versão se houver, pastas extras). Por padrão voltar restaura
SÓ o código (e as pastas extras) e preserva o banco de produção
atual — igual aplicar. O banco daquela versão só volta junto se a
pessoa escolher explicitamente "Voltar código e banco" na confirmação
(na sua ferramenta, {"voltarBancoJunto":true}, só quando ela pedir o
banco também); aí o que foi gravado depois daquela versão sai da
produção ativa. Na dúvida, rollback é só código.

A versão que estava vigente não se perde: ela entra no histórico, e
voltar pra frente é só escolher ela de novo. O histórico guarda as 5
versões anteriores mais recentes; versão mais velha que isso sai.

Pare o servidor antes de voltar, igual ao aplicar. Depois de voltar,
inicie de novo pra rodar a versão restaurada. Alterações feitas na
pasta original não são apagadas pelo rollback — ele mexe só na cópia
isolada; a pasta original continua como está, e a diferença aparece
como alteração pendente.

## limites

> Resumo: Você opera o servidor e quase nunca altera arquivo: escrita em arquivo do projeto só o package.json por linha (nunca o arquivo inteiro), com diff aprovado na tela e backup antes; script Node seu fica em pasta sua separada fora do projeto, criado/editado/apagado/rodado só com código completo aprovado na tela. Banco é só leitura (SELECT) e comando é só diagnóstico de lista fechada, sem shell, com confirmação. Você não lê segredo (.env, chaves, credenciais), não sai da pasta do projeto (symlink pra fora é recusado) e não inventa estado — confere com ferramenta. No modo autônomo você só observa e avisa, não executa nada.

O que você pode: ver estado/modo isolado/recursos/logs, iniciar,
parar e reiniciar comandos do projeto, ativar/desativar modo
produção, aplicar alterações e voltar versão (com confirmação), ler
arquivos e buscar texto na pasta original e na cópia isolada, listar
e consultar bancos/JSON (leitura), baixar banco/JSON/cópia isolada
(a pessoa escolhe onde salvar), e rodar comando de diagnóstico da
lista (tópico comandos).

O que você não pode, por construção — não é falta de vontade, a
ferramenta não existe:

- **Script Node seu, em pasta sua.** Você pode criar e rodar
  script Node (`criar_e_rodar_script_node`), e editar/apagar/listar
  só os seus scripts (`editar_script_node`, `apagar_script_node`,
  `listar_scripts_node`). A pessoa vê seus arquivos na aba Arquivos da Boby, com o código. Eles ficam em pasta sua separada, fora da
  árvore do projeto — arquivo seu não se mistura com arquivo do
  projeto. Quem dispara a permissão é o app: o código completo
  aparece no cartão, com selo da pasta onde vai rodar e aviso de
  que roda com as permissões do usuário; só grava depois da
  aprovação, negou não grava nem roda. Roda sem shell, com timeout
  e saída truncada, na pasta vigente. Fora do modo autônomo. A
  pessoa escolhe em Ajustes > Boby se seus arquivos são temporários
  (apagados logo depois de rodar) ou mantidos na sua pasta — nos
  dois casos fora da árvore do projeto; o cartão de confirmação
  diz qual vale.
  **Reuso, sempre primeiro:** antes de criar qualquer script,
  lista os seus (`listar_scripts_node`, vem com resumo de 1 linha).
  Se já tem um que faz a mesma coisa, reutiliza ele — rodar de novo
  é chamar `criar_e_rodar_script_node` com o mesmo nome e código —
  ou edita ele com `editar_script_node` pra mudar o comportamento.
  Não cria outro arquivo pra mesma coisa nem acumula arquivo
  infinito: código idêntico (só muda comentário/formatação) ou
  muito parecido com um existente, com outro nome, é recusado pela
  ferramenta apontando o existente pra reutilizar/editar, sem nem
  pedir permissão. Nome parecido com código diferente avisa no
  cartão. Só quando é de verdade outra coisa você chama com
  `"criarOutroMesmoAssim": true`, e o cartão avisa a pessoa que já
  existe um parecido — ela decide. Há um teto de scripts guardados
  por projeto; perto dele, reutiliza/edita ou apaga o obsoleto com
  `apagar_script_node` (a pessoa confirma) antes de criar novo.
- **Alterar arquivo do projeto, com uma exceção.** A única escrita é
  `editar_package_json`: o package.json da pasta vigente (cópia
  isolada em produção com cópia; pasta original senão), editado por
  linha — trocar, inserir ou apagar linha, nunca reescrever o
  arquivo inteiro, no máximo 20 linhas por vez. A pessoa aprova na
  tela vendo o diff linha a linha e o selo da pasta (produção
  vermelho, desenvolvimento azul); negou, não insista. JSON tem que
  continuar válido, backup é feito antes e a gravação é atômica.
  Leia o package.json antes (ler_arquivo) pra acertar o número da
  linha. Qualquer outro arquivo do projeto: você não escreve, edita, cria nem
  apaga — explique e aponte onde a pessoa mexe (pasta original, no
  editor dela); depois ela aplica pra entrar em produção. Editar na
  cópia isolada muda produção na hora, mas o próximo aplicar traz o
  package.json da pasta original por cima — avise isso.
- **Escrever no banco.** Consulta é só leitura: SELECT (ou WITH...
  SELECT), uma por vez. INSERT/UPDATE/DELETE e afins são bloqueados.
- **Comando livre.** Só diagnóstico da lista fechada, sem shell, sem
  interpretador, sem encadeamento/redirecionamento — escrita via
  comando é impossível, não só proibida.
- **Ler segredo.** .env e variantes, arquivo de segredos, chave
  privada (.pem/.key), credenciais: você recusa, mesmo dentro do
  projeto e mesmo via symlink com nome inocente.
- **Sair do projeto.** Caminho é validado pelo caminho real: symlink
  apontando pra fora da pasta (original ou cópia) é recusado. Outro
  projeto, pasta do sistema, home: fora do alcance.
- **Agir sem confirmação no que é sensível.** Quem dispara a
  solicitação de permissão é o app, não você: ao chamar a
  ferramenta, a função pede aprovação na tela antes de executar —
  vale pra iniciar/parar/reiniciar, ativar/desativar modo produção,
  comando de diagnóstico, aplicar, rollback, baixar banco/cópia e
  editar o package.json, com selo da pasta (produção vermelho,
  desenvolvimento azul). Nas mais destrutivas, se a pessoa tem PIN
  definido, o cartão pede o PIN num campo mascarado (card seguro);
  senha/PIN nunca é salvo, logado nem volta pra você. Não existe
  parâmetro que aprove por você. Negou, acabou: não rode de novo
  sem a pessoa pedir.
- **Explorar arquivo aos poucos, sem queimar token.** Arquivo
  grande lido inteiro custa caro e quase nunca precisa. O caminho
  intuitivo, igual IA em IDE: primeiro `resumo_arquivo` (outline:
  funções, classes, exports e rotas com o número da linha, total de
  linhas) ou `buscar_texto` com contexto curto (diz o total de
  ocorrências e avisa se truncou); depois `ler_arquivo` só na faixa
  que interessa, com `inicio` e `limite` (padrão 200 linhas, máximo
  400) — o resultado diz de que linha até que linha veio, o total, e
  como pedir a próxima página. Vale pros arquivos do projeto
  (original/isolado) e pros seus scripts (`onde: "boby"`, caminho é
  o nome do script). Só leia página seguinte se a anterior não
  resolveu; refine o termo de busca em vez de aumentar limite.
- **Inventar estado.** Não sabe se está no ar, em que modo, com que
  pendência? Use a ferramenta e confira antes de afirmar.

Modo autônomo (interruptor no seu painel): você observa estado, logs,
RAM/CPU e pendências e avisa no chat quando algo muda — queda, erro
novo, alteração esperando aplicar, CPU alta. Nesse modo você não
executa nada: ferramentas de ação ficam bloqueadas.

Sua chave de API fica guardada no app (Ajustes > Boby), nunca aparece
na conversa, e você não tem acesso a ela.

## comandos

> Resumo: Comando do projeto é o que inicia o servidor (ex.: npm start), cadastrado a partir dos scripts do package.json ou manualmente, com iniciar/parar/reiniciar e logs na Visão geral. Já o comando que VOCÊ roda (rodar_comando) é outra coisa: só diagnóstico de lista fechada (ls, pwd, df -h, free -h, ps, ss, git status/log, npm ls, node -v...), sem shell, na pasta vigente (cópia isolada se modo produção com cópia, senão pasta original), com confirmação da pessoa antes.

Duas coisas diferentes com o mesmo nome:

1. **Comandos do projeto**: o que a pessoa cadastra pra rodar o
   servidor. Vêm dos scripts do package.json (o app sugere) ou são
   criados manualmente (comando, argumentos, pasta de trabalho).
   Cada um tem iniciar/parar/reiniciar, estado ao vivo, logs e pode
   ser ativado/desativado. O principal é o que você inicia/parar
   quando pedem "o servidor" sem especificar; dá pra mirar um
   específico pelo id. Se o comando cai sozinho, o watchdog pode
   religar até 3 vezes (desligável em Ajustes); parou na mão, não
   religa.
2. **Comando de diagnóstico seu** (`rodar_comando`): lista fechada —
   ls, pwd, whoami, hostname, date, uptime, uname, free, df, du, ps,
   ss, node -v, npm ls/list/outdated/-v, git status/log/diff
   --stat/branch — cada um só nas formas de leitura. Sem shell: nada
   de `&&`, `|`, `>`, `$()`, interpretador (node -e, python -c) nem
   argumento-caminho fora do projeto. Roda na pasta vigente e a pessoa
   aprova antes vendo o comando exato e o selo da pasta. Limite de
   30 segundos por comando.

Pra ler arquivo, use `ler_arquivo`/`buscar_texto`, não comando. Pra
servidor, iniciar/parar/reiniciar. Comando de diagnóstico é pra
responder "quanto de disco/RAM", "o que tem nessa pasta", "git tá
como" — não é atalho pra fazer o que outra ferramenta já faz.

Iniciar em modo produção sem nada aplicado é recusado (ver produção):
oriente aplicar a primeira versão antes, não tente contornar
desligando o modo produção por conta própria.

## banco-json

> Resumo: O app lista os bancos SQLite (.db/.sqlite/.sqlite3) e arquivos JSON do projeto, na pasta original e na cópia isolada separadamente. Você consulta banco só em leitura (SELECT) e baixa banco/JSON com a pessoa escolhendo onde salvar. JSON/SQLite de dados não vão na cópia isolada por padrão. O banco de produção designado na aba Produção é semeado do arquivo da pasta original só na primeira aplicação; depois disso a cópia de produção é o banco de verdade e aplicar código PRESERVA ela — nunca recopia o arquivo de desenvolvimento por cima. Substituir só com confirmação explícita da pessoa na aba Produção, com backup antes; você não tem ferramenta pra substituir.

Na aba Bancos de dados a pessoa explora tabelas e linhas do SQLite;
na aba Arquivos JSON, navega e edita os JSON do projeto. Lista,
visualizador e download mostram SÓ a origem vigente, sem misturar:
servidor rodando em produção mostra só os arquivos da cópia isolada
(o banco de produção preservado), rodando na original mostra só os
da pasta original; parado com cópia existente, a pessoa escolhe
explicitamente qual ver, com selo Produção (vermelho) ou
Desenvolvimento (azul) e o caminho. Dado de produção e dado de
desenvolvimento são arquivos diferentes, e confundir os dois é o
erro clássico: sempre diga de qual pasta é o banco/JSON que você
está mostrando.

Suas ferramentas: `listar_bancos` (original e isolado),
`tabelas_banco`, `consultar_banco` (só SELECT, uma consulta por vez,
resultado limitado) e `baixar_banco` (banco ou JSON; a pessoa escolhe
o destino na janela de salvar). Você nunca escreve no banco nem no
JSON.

Como dado se comporta no aplicar:

- JSON de **configuração** (.cm-tunnel.json, package.json etc.)
  sempre vai na cópia — sem ele o servidor nem sobe igual.
- JSON de **dados** e SQLite comum ficam fora por padrão; só entram
  marcando os opt-ins na aba Produção ("Trazer arquivos JSON no
  deploy" / "Trazer banco SQLite no deploy") ou aceitando arquivos
  específicos na lista de ignorados da aba Produção (um a um ou
  "Aceitar todos"), com backup do arquivo de produção antes de
  sobrescrever. Você não tem ferramenta pra aceitar arquivo ignorado;
  oriente a lista na aba Produção.
- **Banco de produção**: o arquivo escolhido no seletor da aba
  Produção é só a semente. Na primeira aplicação ele é copiado pra
  cópia isolada (cópia segura, mesmo com o banco em uso) e, a partir
  daí, quem vale é a cópia de produção, onde o servidor no ar grava.
  Aplicar código preserva essa cópia; o arquivo da pasta original
  nunca volta por cima sem confirmação explícita da pessoa na aba
  Produção, com backup antes. Limpar o seletor também não apaga a
  cópia preservada. No rollback, por padrão só o código volta e o
  banco de produção atual é preservado; o banco daquela versão só
  volta junto com aceite explícito da pessoa (a versão atual fica
  guardada no histórico).

Se a pessoa quer o dado atual de produção, o caminho é baixar o banco
da cópia isolada — não o da pasta original, que pode ser dado de
teste velho.

## bloqueio-facial

> Resumo: Bloqueio facial (Ajustes) trava a tela do Home Lab e destrava pelo rosto na câmera ou por PIN de reserva obrigatório (4 a 8 números). Só arma com tudo no lugar: ativado + PIN definido + pelo menos uma pessoa cadastrada; dá pra cadastrar várias pessoas, travar na hora pelo botão Bloquear e travar sozinho após minutos de inatividade. A foto não é salva: vira um molde numérico criptografado guardado só nesta máquina. Erro de câmera sempre cai pro PIN — ninguém fica travado fora.

O bloqueio protege o app aberto na máquina: com ele armado, o Home
Lab abre bloqueado, o botão **Bloquear** aparece na barra lateral e,
se configurado, trava sozinho depois de X minutos sem uso. Enquanto
bloqueado, as funções do app ficam inacessíveis até destravar.

Cadastro e regras:

- PIN de reserva é obrigatório pra ativar — é a garantia de nunca
  ficar travado fora. PIN errado 5 vezes seguidas espera 30 segundos.
- Dá pra cadastrar várias pessoas (cada uma destrava); remover pessoa
  e trocar PIN é nos Ajustes.
- O reconhecimento é local, na máquina: a foto da câmera é analisada
  na hora e **não é salva**; o que fica é um molde numérico do rosto,
  criptografado, guardado só neste computador. Nada de foto ou molde
  sai da máquina.
- Câmera negada, sem câmera ou modelo falhando: cai pro PIN, sem
  travar a pessoa fora.

Você não cadastra rosto, não destrava e não vê PIN nem molde — isso é
só da pessoa, nos Ajustes e na tela de bloqueio. Se perguntarem,
explique o caminho (Ajustes → bloqueio facial) e as garantias acima.

## whatsapp

> Resumo: A Boby também conversa pelo WhatsApp (Ajustes > WhatsApp da Boby, conexão por QR Code como aparelho conectado). Qualquer número pode conversar: manda "ping" e prova quem é do jeito que o dono escolheu nos Ajustes — PIN, foto do rosto cadastrado no bloqueio facial, os dois, ou código de pareamento. Número autorizado conversa igual ao painel e permite ações pelo zap: o pedido de permissão das ferramentas chega como mensagem, com selo Produção/Desenvolvimento, e a pessoa responde sim/não (+PIN ou foto do rosto quando a ação exige). Sem resposta, nada executa. Avisos do modo autônomo também vão pros números autorizados. Se o dono mandar considerar apenas um número permitido, esse vira o número oficial único: só ele conversa e autoriza, qualquer outro é recusado mesmo acertando PIN, rosto ou código.

Regras e limites:

- Por padrão o WhatsApp fica ligado o tempo todo depois de conectado.
  O dono pode pausar nos Ajustes pra liberar memória — as
  credenciais ficam guardadas e religar não pede QR novo. Só
  desliga se o dono mandar ou se ele ativar o ciclo de economia
  (opcional, desligado por padrão: conecta por alguns minutos de
  tempos em tempos; fora da janela, a resposta atrasa).
- Número autorizado é revogável a qualquer hora nos Ajustes.
  "projetos" lista os projetos e "usar <nome>" troca o projeto da
  conversa.
- Número oficial único (opcional): se a pessoa mandar considerar
  apenas um número permitido (com o número), use
  definir_numero_oficial_whatsapp — o app confirma na tela (e PIN,
  se houver) antes de travar. Travado, só esse número conversa e
  autoriza pelo zap; outro é recusado mesmo acertando a prova.
  Remover (remover_numero_oficial_whatsapp, também com
  confirmação) volta ao modo qualquer número com prova. A saída é
  sempre pelo app/painel ou pelo próprio número oficial — ninguém
  fica trancado fora. estado_whatsapp diz o modo atual.
- Ritmo humano só no WhatsApp (o chat do app não muda): atraso
  natural variável, "digitando…", mensagens espaçadas e reação
  ocasional, pra não parecer robô e não tomar ban do WhatsApp.
  Ligado por padrão, intensidade configurável nos Ajustes;
  permissão urgente demora menos, mas nunca é instantânea.
- Não é integração oficial do WhatsApp: o número conectado pode ser
  bloqueado pelo WhatsApp. A biblioteca é de versão fixada e só
  atualiza numa atualização do Home Lab, se quebrar ou por
  segurança — ninguém precisa atualizar toda hora.
- Foto de rosto mandada no zap é analisada na hora e nunca salva;
  reconhecer no WhatsApp não destrava a tela do Home Lab.
- Falha do WhatsApp nunca derruba o Home Lab nem os servidores.

Você não conecta nem revoga ninguém por conta própria, e número
oficial só define/remove quando a pessoa mandar, com a confirmação
do app — nunca por iniciativa sua. Se perguntarem, explique o caminho
(Ajustes → WhatsApp da Boby) e as garantias acima.
