# Home Lab Manager

Aplicativo desktop para **rodar servidores na sua própria máquina** sem
precisar viver no terminal. Você cadastra a pasta de um projeto, clica
em iniciar, e o app cuida do resto: mostra se está no ar, guarda os
logs, protege a versão que está rodando de alteração surpresa e avisa
se algo cair.

O objetivo é o mínimo que dê para rodar o servidor bem — não é uma
plataforma gigante. Rodar é o trabalho dele; colocar no ar na
internet é um interruptor opcional (desligado por padrão) no card
**Internet** de cada projeto — o Home Lab usa o
[cm-tunnel](https://github.com/cmstudioapps/cm-tunnel) por dentro,
só informando a porta do servidor, e você só interage com o Home Lab.

Feito para pessoas não técnicas usarem sem medo, sem esconder de quem é
técnico o que está acontecendo: banco de dados, arquivos JSON e
terminal ficam sempre visíveis dentro de cada projeto.

> Versão atual: **0.1.9** · Linux (Debian/Ubuntu, pacote `.deb`) ·
> Electron + HTML/CSS/JS puro (ESM, sem framework de front-end)

## Como funciona, em 1 minuto

1. **Adicione um projeto** — arrastando a pasta, pelo seletor de pasta
   ou cadastrando manualmente. O app detecta os scripts do
   `package.json` como comandos prontos (ex.: `npm start`); comando
   manual também dá, para qualquer stack.
2. **Projeto novo já nasce em modo produção** (ver abaixo). Antes do
   primeiro iniciar, abra a aba **Produção** e clique em **Aplicar
   primeira versão**.
3. **Inicie o servidor** na Visão geral. O cartão do projeto diz em
   palavras se está no ar, parado ou com problema — e de onde está
   rodando.
4. Mexeu no código? Nada muda no que está no ar até você clicar em
   **Aplicar alterações**. Deu ruim? Volte para uma versão anterior
   no histórico.

Fechar o app para os servidores que ele está rodando — antes de fechar,
ele avisa e pede confirmação, nomeando o que está no ar.

## Produção: a cópia isolada

Este é o coração do app.

- **Pasta original** (desenvolvimento, selo **azul**): onde o código é
  editado.
- **Cópia isolada** (produção, selo **vermelho**): cópia congelada do
  projeto, guardada na pasta de dados do Home Lab, fora da pasta do
  projeto. Com o **modo produção ligado**, os comandos rodam dela —
  alterar a pasta original **não** muda o que está no ar. Só entra ao
  aplicar. Com o modo desligado, roda direto da pasta original e
  alteração vale na hora.

### Réplica perfeita

A cópia isolada é uma **réplica perfeita da original**; a única
diferença é ser protegida de alteração surpresa. Tudo que o servidor
enxerga na original existe igual na cópia:

- código e arquivos do projeto, imagens, vídeos e assets;
- **JSON de configuração** sempre vai: `package.json`,
  `.cm-tunnel.json`, `tsconfig.json`, `firebase.json` e afins;
- **`.env`** sempre vai;
- **`node_modules` completo e intacto** — nada é tirado de dentro
  dele, independente do conteúdo;
- **pasta irmã referenciada no código** (ex.: páginas em `../siteweb`)
  entra **sozinha**, sem clique, como irmã da cópia — o caminho
  relativo resolve igual em produção. Pasta extra manual existe para
  pasta que o código não referencia, e dá para excluir uma automática
  (opt-out) na aba Produção.

**Única exceção: dados.** JSON de dados e banco SQLite ficam fora da
cópia por padrão — dado de produção não é réplica do dado de
desenvolvimento. Só entram marcando *"Trazer arquivos JSON no deploy"*
/ *"Trazer banco SQLite no deploy"* na aba Produção — ou aceitando
arquivos específicos na lista **"Arquivos de dados ignorados no
aplicar"** da mesma aba: um a um ou **"Aceitar todos"**, e só os
marcados entram ao aplicar, por cima do que estiver em produção, com
backup automático do arquivo de produção antes. Não marcado continua
ignorado (foi assim que um `versao.json` ignorado pôde ir pra produção
sem liberar todo JSON).

### Aplicar, voltar no tempo e o banco de produção

- **Aplicar alterações** tira uma cópia nova da pasta original e ela
  vira a cópia vigente. Precisa **parar o servidor antes** — aplicar
  com comando rodando é recusado. O botão só chama para ação quando há
  o que aplicar; sem pendência, mostra **"✓ Tudo aplicado"**.
  Pendência é detectada pelo conteúdo dos arquivos, não só pela data.
- **Histórico**: cada aplicar guarda a versão anterior — até **5
  versões**. *"Voltar pra esta versão"* por padrão restaura **só o
  código** (e as pastas extras) e **preserva o banco de produção
  atual** — rollback do banco é desativado por padrão. Voltar o banco
  daquela versão junto só na opção separada *"Voltar código e banco"*,
  com aviso de que o que foi gravado depois dela sai da produção
  ativa. A versão atual também fica guardada, então dá para voltar
  para frente depois.
- **Banco de produção preservado**: o arquivo escolhido no seletor da
  aba Produção é só a **semente** — copiado na primeira aplicação.
  Depois disso, quem vale é a cópia de produção, onde o servidor no ar
  grava. **Aplicar código nunca recopia o banco de desenvolvimento por
  cima**: presença, pedido, o que foi gravado em produção continua lá.
  Substituir só pelo botão próprio, com confirmação explícita e backup
  antes (últimos 5 backups guardados; se o backup falhar, nada é
  substituído). Limpar o seletor também não apaga a cópia preservada.
- **Baixar e abrir a cópia**: na aba Produção dá para **baixar a cópia
  isolada inteira** (com as pastas extras como irmãs) e **abrir a cópia
  no gerenciador de arquivos**. Arquivos de dados (SQLite e JSON) têm
  botão de baixar na lista; banco em WAL leva `-wal`/`-shm` junto.
  Lista, visualizador e download mostram só a origem vigente, sem
  misturar: rodando em produção, só os arquivos da cópia isolada (o
  banco de produção preservado); rodando na original, só os dela;
  parado com cópia existente, a pessoa escolhe, com selo Produção
  (vermelho) ou Desenvolvimento (azul) e o caminho.

### De onde está rodando, sempre claro

Card da home, Visão geral e aba Produção dizem em palavras: *"Rodando
da cópia isolada de 30/12, 09:49 — alterações na pasta só entram ao
aplicar"* ou *"Rodando da pasta original — alterações valem na hora"*.
Parado também diz de onde vai rodar ao iniciar.

O **botão de abrir no editor** (Zed, VS Code ou VSCodium, detectados
automaticamente; com mais de um, um seletor lembra a escolha) segue a
mesma regra: rodando na cópia abre a cópia, rodando na original abre a
original, parado pergunta qual pasta. A **aba Terminal** do projeto
segue a mesma regra, com selo Produção/Desenvolvimento no topo dizendo
onde os comandos vão mexer. **Ações**, **Abrir pasta** e as leituras
da Boby sem pasta explícita seguem a mesma origem vigente (rodando
manda pelo cwd real do processo; parado com cópia, a pessoa escolhe;
automação parada segue o modo produção). Ação/comando com caminho
dentro do projeto acompanha a origem; caminho fora da árvore é pasta
fixa escolhida de propósito.

## Dentro de cada projeto

- **Visão geral** — servidor primeiro, e logo abaixo o card
  **Internet**: interruptor desligado por padrão; ligar (1ª vez com
  confirmação de que qualquer pessoa com o link acessa) gera um link
  temporário pra copiar/abrir, sem pedir nada. **Usar meu domínio**
  é discreto e pede domínio + token uma vez só, guardado
  criptografado no app e nunca mostrado de novo. Servidor parado
  liga junto; parar o servidor derruba o link; religar sobe de novo
  (link temporário pode mudar, e o card avisa). Aplicação que já vem
  com túnel próprio é detectada e o card avisa em vez de duplicar.
  Um botão iniciar/parar por
  comando, estado em palavras, logs ("Ver saída do servidor"), ações
  rápidas recolhidas e "Gerenciar comandos" (scripts do `package.json`
  ou manuais, ativar/desativar, editar, excluir). O botão principal
  controla **só o comando principal** — nada de iniciar tudo junto sem
  você pedir. **Parar na mão não religa**: o watchdog só religa comando
  que **caiu** (até 3 tentativas, com espera crescente; desligável em
  Ajustes).
- **Produção** — modo produção, aplicar, histórico/rollback, pastas
  extras, banco de produção, baixar/abrir a cópia (detalhes acima).
- **Bancos de dados** — explorador SQLite dos `.db/.sqlite/.sqlite3`
  do projeto, distinguindo pasta original de cópia isolada: tabelas,
  linhas paginadas, busca, SQL, editar/inserir/excluir, estrutura,
  exportar JSON/CSV, backup a quente.
- **Arquivos JSON** — árvore + editor, formatar/minificar, validação
  com linha/coluna, busca de propriedades, salvar só em ação explícita.
- **Terminal** — PTY de verdade (node-pty + xterm.js), abrindo de onde
  o servidor roda (regra acima). Também existe um terminal global,
  fora de projeto.
- **Monitor** — RAM/CPU reais do projeto e da máquina, com gráficos.
- **Arquivos da Boby** — os scripts que a agente criou (ver abaixo),
  com o código em destaque de sintaxe. Não é um visualizador do código
  do projeto — o Home Lab não é um editor; é só para você ver o que a
  Boby gerou.

Fora do projeto: **Projetos** (lista com estado ao vivo — quem está no
ar ou com erro aparece primeiro), **Terminal** global, **Monitor** da
máquina (CPU, RAM, swap, disco, rede, temperatura quando a sonda
existe — sem dado simulado) e **Ajustes**.

Também tem: **ações rápidas** (botões por projeto), **automações**
(quando → o que fazer, em linguagem simples), **monitoramento de URL**
(alerta quando cai/volta, enquanto o app estiver aberto), **governança
de RAM** por projeto (prioridade e limite suave; sob pressão, para o
projeto gerenciado de menor prioridade — automaticamente ou pedindo
permissão; nunca toca em processo fora do app), tema claro/escuro e
abrir ao iniciar a sessão.

## Boby, a agente do Home Lab

Dentro de cada projeto, um painel de chat à direita (dividindo a tela,
com fechar/reabrir, divisória arrastável e tela cheia) conversa com a
**Boby**, uma agente de IA que opera **aquele projeto** — e só ele.

- **Você fornece a chave** em Ajustes > Boby: **DeepSeek, OpenAI ou
  Gemini** (chave e modelo por provedor; trocar não apaga os outros).
  A chave fica guardada criptografada — chaveiro do sistema quando ele
  é de verdade; sem chaveiro seguro, criptografia local AES-256-GCM
  com arquivo-mestra de permissão 600 fora do banco. **Nunca texto puro
  no banco, nunca aparece na tela, no log ou na conversa** — e a Boby
  não tem acesso a ela.
- **O que ela faz**: ver estado, modo isolado, RAM/CPU/rede, logs e
  último erro; iniciar/parar/reiniciar o servidor; ativar/desativar o
  modo produção; aplicar alterações e voltar versão; ler arquivos e
  buscar texto (original e isolado); listar e consultar bancos (só
  leitura, SELECT); baixar banco/cópia; resumir o projeto. Markdown no
  chat, som discreto ao responder (desligável) e compactação automática
  do histórico em conversas longas.
- **Manual dela**: a Boby não sabe tudo de cabeça — ela consulta um
  manual em Markdown (`manual/boby.md`, empacotado com o app) por
  resumo de tópico e busca por palavra, lido do disco a cada consulta.
  Como o app é open source, quem modificar o Home Lab descreve a
  funcionalidade nova no manual e a Boby já sabe usar, sem mexer no
  código dela.
- **Modo autônomo**: interruptor no painel. Ela observa estado, erros,
  pendências e CPU alta e avisa no chat quando algo muda — **só
  observa, não executa nada** nesse modo. Sem mudança, não chama o
  modelo (custo zero).

### Permissão é do app, não da agente

Quem dispara a solicitação de permissão é o **app**, não a Boby: ela
chama a função, e a função pede a sua aprovação na tela antes de
executar. Vale para toda ação sensível — iniciar/parar/reiniciar,
ativar/desativar modo produção, comando, aplicar, rollback, baixar
banco/cópia, editar `package.json` e criar/rodar script dela.

- O cartão mostra **selo com cor e caminho**: **Produção (cópia
  isolada)** em vermelho, **Desenvolvimento (pasta original)** em azul.
  Aplicar mostra origem → destino. Ao permitir/negar, o cartão vira
  registro fechado ("✓ Você permitiu" / "✕ Você negou"); sem resposta
  em 120s, expira e nada roda.
- Nas ações mais destrutivas, se você tem PIN definido, o cartão pede
  o **PIN** num campo mascarado (o mesmo PIN do bloqueio facial).
  PIN/senha nunca é salvo, logado nem volta para a Boby. O mecanismo
  também suporta senha de root, mas nenhuma ação atual precisa dela —
  não existe comando sudo livre.
- Não existe parâmetro que aprove por ela: a decisão é sempre sua, na
  tela.

### Boby no WhatsApp

Em **Ajustes > WhatsApp da Boby**, conecta por QR Code (aparelho
conectado) e a Boby passa a conversar pelo zap. Qualquer número pode
conversar: manda **"ping"** e prova quem é do jeito que **você
escolheu** nos Ajustes — PIN, foto do rosto cadastrado no bloqueio
facial, os dois, ou código de pareamento. Número autorizado é
revogável a qualquer hora; "projetos" lista e "usar <nome>" troca o
projeto da conversa. As ferramentas enviam o **pedido de permissão
pelo zap** (mesmo portão do app, selo Produção/Desenvolvimento):
responde sim/não, com PIN ou foto do rosto quando a ação exige.
Avisos do modo autônomo também chegam pros números autorizados.

**Número oficial único (opcional):** manda pra Boby "considere
apenas esse número permitido: +55…" (no painel ou num zap já
autorizado), ou trava direto nos Ajustes — sempre com confirmação
clara antes. Travado, **só esse número conversa e autoriza** pelo
WhatsApp; qualquer outro é recusado, mesmo acertando PIN, rosto ou
código. Trocar/remover é nos Ajustes (voltar a qualquer número com
prova), pelo painel ou pelo próprio número oficial — ninguém fica
trancado fora.

**Ritmo humano (só no WhatsApp, chat do app não muda):** ligado por
padrão, a Boby mostra "digitando…", demora um tempo natural e
variável, espaça as mensagens numa fila e reage de vez em quando —
responder instantâneo em rajada tem cara de robô e o WhatsApp pode
banir o número. Permissão urgente demora menos, mas nunca é
instantânea. Intensidade (leve/natural/calmo) e desligar ficam nos
Ajustes.

Memória: por padrão fica **ligado o tempo todo** depois de conectado.
Botão **Pausar** libera a RAM mantendo as credenciais (religar não
pede QR novo) — só desliga se você mandar. Ciclo de **economia
opcional, desligado por padrão**: conecta por X minutos a cada Y só
pra ver mensagem nova; fora da janela, a resposta atrasa. A
biblioteca (Baileys) é de **versão fixada** atrás de um adaptador
isolado: você não atualiza toda hora — só muda numa atualização do
Home Lab, se quebrar ou por segurança, e o botão nos Ajustes só
avisa, nunca obriga. Não é integração oficial: o número conectado
pode ser bloqueado pelo WhatsApp. Falha do WhatsApp nunca derruba o
Home Lab nem os servidores.

### O que a Boby não faz (por construção)

- **Não altera arquivo do projeto** — com uma única exceção: o
  `package.json` da pasta vigente, editado **por linha** (trocar,
  inserir ou apagar, no máximo 20 linhas por vez, nunca o arquivo
  inteiro), com diff linha a linha aprovado na tela, backup antes e
  gravação atômica. Editar na cópia isolada muda produção na hora, mas
  o próximo aplicar traz o da pasta original por cima — ela avisa isso.
- **Não roda comando livre.** Comando dela é só diagnóstico de lista
  fechada (`ls`, `df -h`, `free -h`, `ps`, `git status`, `node -v`…),
  sem shell, sem interpretador, sem encadeamento — escrita via comando
  é impossível, não só proibida.
- **Não lê segredo** (`.env`, chaves, credenciais — nem via symlink com
  nome inocente) e **não sai do projeto**: caminho é validado pelo
  caminho real, symlink apontando para fora é recusado.
- **Não escreve no banco**: consulta é só SELECT.

### Scripts próprios da Boby

Para diagnosticar algo que as ferramentas prontas não cobrem, a Boby
pode **criar e rodar um script Node próprio** — com o **código completo
aprovado por você** no cartão, com selo da pasta onde vai rodar e aviso
de que roda com as permissões do seu usuário. Negou, não grava nem roda.

- Os arquivos dela ficam em **pasta separada, fora da árvore do
  projeto** — não se misturam com os arquivos do projeto e não entram
  no deploy. Ela só edita/apaga os scripts dela, com escrita atômica.
- Em Ajustes > Boby você escolhe: **temporários** (apagados logo depois
  de rodar) ou **mantidos** na pasta dela. O cartão diz qual vale antes
  de aprovar.
- **Reuso primeiro**: antes de criar, ela lista os que já tem (com
  resumo de 1 linha). Código idêntico ou muito parecido com um existente
  é **recusado apontando o existente** para reutilizar/editar — nada de
  arquivo infinito para a mesma coisa. Teto de 50 scripts guardados por
  projeto.
- Você vê tudo na aba **Arquivos da Boby**: lista, código só leitura
  com destaque de sintaxe e números de linha, copiar e apagar com
  confirmação — deixando claro que são arquivos dela, fora do projeto.
- **Leitura aos poucos, sem queimar token**: arquivo grande não é lido
  inteiro. Ela primeiro pede o resumo/outline (funções, classes,
  exports com número da linha) ou busca com contexto curto, depois lê
  só a faixa de linhas que interessa — igual IA em IDE. Vale para
  arquivos do projeto e para os scripts dela.

## Bloqueio facial

Em Ajustes, um fluxo guiado em 3 passos: **1. crie um PIN** (obrigatório,
é a garantia de nunca ficar travado fora), **2. cadastre um rosto**
(dá para cadastrar várias pessoas; câmera oval com borda
verde/âmbar/vermelha guiando a posição), **3. ative o bloqueio**.

- O app abre bloqueado, tem botão **Bloquear** na barra lateral e pode
  travar sozinho após minutos de inatividade. Enquanto bloqueado, as
  funções do app ficam inacessíveis de verdade (não é só uma tela por
  cima).
- A **foto nunca é salva**: é analisada na hora e vira um molde
  numérico criptografado, guardado só nesta máquina. Nada sai do
  computador.
- Câmera negada, sem câmera ou modelo falhando: **cai para o PIN** —
  ninguém fica travado fora. PIN errado 5 vezes seguidas espera 30s.

## Instalação (Debian/Ubuntu)

Baixe o `.deb` e instale:

```bash
sudo apt install ./home-lab-manager_<versao>_amd64.deb
```

## Rodar do código / buildar

Requisitos: Node.js 20+, npm 9+, Linux (alvo principal: Debian). As
dependências nativas (`better-sqlite3`, `node-pty`) são recompiladas
para a ABI do Electron pelo hook `postinstall` — no Debian, instale
`build-essential` e `python3`.

```bash
npm install

npm run dev     # desenvolvimento (electron-vite, hot-reload do renderer)
npm run build   # build de produção em ./out (não precisa de display)
npm run start   # preview de um build de produção
npm test        # testes automatizados (node --test)
npm run dist    # empacota o .deb em ./release
```

> O Electron precisa de display (X11/Wayland) para mostrar a janela.
> `npm run build` e `npm test` não precisam.

Em máquina fraca (4 GB de RAM), feche o app e outros programas pesados
antes de `npm run dist` — build + app aberto + servidores juntos podem
travar a máquina. O pacote já é enxugado de propósito: o bloqueio
facial usa só o descriptor da `sensive18` (Human + tfjs-node), e os
outros motores que ela arrasta (OCR, NSFW, Whisper/CLIP, ffmpeg…),
sourcemaps e modelos não faciais ficam fora do `.deb` (regras
`build.files` do `package.json`); em dev continuam instalados.

## Arquitetura (para quem desenvolve)

Três camadas do Electron com isolamento rigoroso, uma pasta por domínio:

```
src/
  main/                      Processo principal (Node, privilegiado)
    index.js                 BrowserWindow, ciclo de vida, handlers + broadcasts
    core/                    SQLite interno + migrações, config, validação IPC
    ipc/                     registerHandlers() — envelope {ok, data}
    modules/                 Um módulo service+handlers por domínio:
      projects/  processes/  deploy/  agent/  facelock/  editors/
      terminal/  logs/  actions/  automations/  sqlite-explorer/
      json-explorer/  metrics/  projmon/  url-monitor/
  preload/
    index.js                 contextBridge → window.api (a ÚNICA ponte)
  renderer/                  UI (JS/HTML/CSS puro, sandboxed, sem Node)
    views/  components/  icons/  styles/
manual/
  boby.md                    Manual que a Boby consulta (empacotado)
test/                        Testes (node --test)
```

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
  O renderer só enxerga a superfície nomeada `window.api`.
- Todo handler valida a entrada no processo principal e retorna o
  envelope uniforme `{ ok, data }` / `{ ok: false, error }`.
- Comando de projeto roda com `spawn(exec, args, { shell: false })`,
  executável e argumentos separados. O renderer só referencia um **id
  de comando já persistido**, nunca uma string crua (o PTY do Terminal
  interativo é o único shell intencional).
- O harness da Boby usa a biblioteca `tools-llm`: loop modelo →
  ferramentas → resultados, com teto de rodadas, anti-repetição e
  resumo do que achou se estourar o limite. As ações sensíveis passam
  por um **portão de permissão único** no processo principal.
- Estado do app (projetos, comandos, histórico de chat, ajustes) fica
  num SQLite local na pasta de dados do usuário; as cópias isoladas
  ficam em `deployments/<id>/` nessa mesma pasta.

## Memória (ambiente limpo pros servidores)

O Home Lab é o ambiente onde os servidores moram: cada MB que ele
segura à toa falta pro projeto. Por isso os motores pesados são
preguiçosos (reconhecimento facial, túnel, terminal, métricas e a
Boby só carregam ao usar — e os modelos faciais são liberados depois
do destrave), buffers de saída têm teto de linhas e de tamanho e
são devolvidos depois que o processo morre, e nenhum polling roda
sem necessidade (governor desligado não tem timer, internet sem
projeto habilitado não confere nada, o sampler só lê a árvore dos
processos gerenciados).

**Memória é prioridade de implementação e critério de revisão de
pull request.** Toda atualização — venha de quem vier — é avaliada
também por quanto de RAM ela segura e por quanto tempo: motor
pesado carrega preguiçoso (só ao usar) e libera depois do uso,
buffer tem teto, polling só roda sob demanda e nada entra na
abertura do app sem necessidade. PR que segura memória à toa volta
para ajuste, mesmo funcionando. O checklist completo está no
[`CONTRIBUTING.md`](CONTRIBUTING.md) e no template de pull request.

## Limites honestos

- **Cópia isolada é isolamento por diretório, não sandbox.** O servidor
  roda com as permissões do seu usuário, como rodaria no terminal. A
  cópia protege de alteração surpresa e de misturar desenvolvimento com
  produção — não é uma jaula de segurança contra código malicioso.
- **Internet é opcional e desligada por padrão.** Ligar expõe o
  servidor pra qualquer pessoa com o link — a 1ª vez pede confirmação
  dizendo isso. Link temporário muda quando religa; domínio próprio
  precisa do token do seu túnel (guardado criptografado no app) e do
  programa `cloudflared` instalado na máquina — sem ele, o card diz o
  que falta. O Home Lab só informa a porta do servidor pro motor
  (cm-tunnel); nenhuma opção do CLI dele existe aqui dentro.
- **Linux primeiro**: o pacote é `.deb`. Outros sistemas não são alvo
  atual.
- **Fechar o app para os servidores** que ele roda (com aviso e
  confirmação). Não é um serviço do sistema rodando em segundo plano.
- Os testes automatizados cobrem a lógica (deploy, banco de produção,
  permissão da Boby, scripts, leitura paginada, bloqueio facial…), mas
  **clique real na janela** continua sendo o teste que vale para a
  experiência — nem tudo foi exercitado clicando em toda versão.
- A Boby depende da sua chave e do provedor escolhido: sem chave, sem
  saldo ou com o provedor fora do ar, o chat mostra o erro e o resto do
  app segue funcionando normalmente.
- O reconhecimento facial é local e calibrado para destravar o app na
  sua máquina — não é biometria de alta segurança nem substitui a senha
  do sistema.

## Licença

MIT (declarada no `package.json`).
