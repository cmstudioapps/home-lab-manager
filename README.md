# Home Lab Manager

Aplicativo desktop (Electron + HTML/CSS/JS puro, ESM — sem framework de
front-end) para gerenciar um home lab pessoal a partir de uma janela
elegante e minimalista: projetos, processos, terminal integrado, logs,
botões personalizados, automações, exploradores de SQLite/JSON,
monitoramento do sistema e de URLs, e gestão inteligente de RAM por
projeto.

## Funcionalidades

- **Galeria de projetos** — adicione arrastando e soltando, pelo seletor
  de pasta ou manualmente. Detecção de stack no melhor esforço
  (Node/Python/Go/Rust/PHP/Ruby/Docker). Os arquivos originais do
  projeto nunca são modificados.
- **Scripts do `package.json`** — detectados e selecionáveis como
  comandos executáveis sem tocar no arquivo. Comandos manuais (qualquer
  stack) também, no formato simples: só o comando e onde executar.
- **Gerenciamento de processos** — iniciar/parar/reiniciar, códigos de
  saída, detecção de saída inesperada, processos simultâneos, cwd/env/
  args configuráveis. Executável e argumentos sempre separados
  (`spawn`, nunca uma string de shell). O estado do processo é mantido
  separado das verificações de saúde HTTP.
- **Terminal integrado** — PTY de verdade (node-pty + xterm.js),
  várias sessões independentes, redimensionável, global ou restrito à
  pasta de um projeto.
- **Logs** — por comando, stdout/stderr separados, busca + filtro,
  leitura incremental (limitada) do disco com rotação por tamanho.
- **Botões personalizados** — botões configuráveis por projeto no
  formato simples: só o comando e onde executar, com o texto do botão
  opcional.
- **Automações** — em linguagem simples: **Quando** (ao abrir o app, ao
  ligar o computador, de tempos em tempos ou todo dia em um horário)
  → **O que fazer** (executar um comando ou botão de um projeto, com a
  opção de criar o comando na hora). Opção "abrir ao iniciar a sessão"
  nos Ajustes.
- **Explorador de SQLite** — abra qualquer `.db/.sqlite/.sqlite3`, navegue
  por tabelas/views, linhas paginadas, busca, execute SQL,
  edite/insira/exclua (parametrizado, identificadores validados contra
  o schema real), estrutura/índices/FKs, exporte JSON/CSV, backup a
  quente. Acessado pela árvore de arquivos de dados de cada projeto.
- **Explorador de JSON** — árvore + editor, formatar/minificar,
  validação com linha/coluna, busca de propriedades, salvar só em ação
  explícita.
- **Monitoramento** — métricas reais do sistema (systeminformation):
  CPU, RAM, swap, temperatura, uso/IO de disco, rede, processos.
  Gráficos bonitos em uPlot, retenção limitada em memória. Sem dados
  simulados — sondas indisponíveis são mostradas como tal.
- **Monitoramento de URL** — acompanhe qualquer URL http(s) em um
  intervalo; alertas por notificação desktop + lista no app só quando
  ela cai ou volta; roda enquanto o app estiver aberto.
- **Monitoramento por projeto** — RSS/CPU reais da árvore de processos
  via `/proc`, picos de todos os tempos e relatórios diários (pico de
  RAM/CPU, uptime, reinícios, saídas inesperadas).
- **Governança inteligente de RAM** — defina prioridade, um limite
  suave de RAM e gerenciamento automático por projeto. Sob pressão de
  memória (ou quando um projeto passa do limite), o governador para o
  projeto gerenciado de menor prioridade — automaticamente ou pedindo
  permissão (você escolhe). Ele **só para projetos rodando dentro do
  app**; nunca toca em nenhum outro processo do sistema.

## Instalação (Debian/Ubuntu)

Baixe o `.deb` da release mais recente e instale:

```bash
sudo apt install ./home-lab-manager_<version>_amd64.deb
```

Para buildar a partir do código, veja Requisitos/Como rodar abaixo.

## Requisitos

- Node.js 20+
- npm 9+
- Linux (alvo principal: Debian; empacotamento: `.deb` via
  electron-builder). As dependências nativas (`better-sqlite3`,
  `node-pty`) são recompiladas para a ABI do Electron automaticamente
  pelo hook `postinstall`. No Debian você precisa de
  `build-essential` + `python3` para a recompilação nativa.

## Como rodar

```bash
npm install

npm run dev     # desenvolvimento (electron-vite, hot-reload do renderer)
npm run build   # build de produção em ./out (sem precisar de display)
npm run start   # preview de um build de produção
npm run dist    # empacota um .deb em ./release
```

> O Electron precisa de um servidor de display (X11/Wayland) para mostrar
> a janela. `npm run build` nunca precisa de display e deve sempre
> funcionar.

O bloqueio facial usa só o descriptor facial da `sensive18` (Human +
tfjs-node). Os outros motores que ela arrasta (OCR, NSFW, Whisper/CLIP,
ffmpeg, toxicidade), sourcemaps e modelos não faciais são excluídos do
pacote nas regras `build.files` do `package.json` — em dev continuam
instalados normalmente. Sem isso o staging passava de 1,4 GB e o
`app-builder` morria por falta de memória/disco em máquina fraca.

## Arquitetura

Três camadas do Electron com isolamento rigoroso, uma pasta por domínio:

```
src/
  main/                      Processo principal (Node, privilegiado)
    index.js                 BrowserWindow, ciclo de vida, handlers + broadcasts
    core/
      db.js                  SQLite interno (better-sqlite3) + migrações sequenciais
      config.js              Preferência de tema (tabela de configurações)
      validate.js            Validadores de entrada IPC
    ipc/
      router.js              registerHandlers() — validação de canal + envelope {ok,data}
      handlers.js            app:*, theme:*
    modules/                 Um módulo service+handlers por domínio:
      projects/  processes/  terminal/  logs/  actions/
      automations/  sqlite-explorer/  json-explorer/  metrics/  projmon/
      url-monitor/
  preload/
    index.js                 contextBridge → window.api (a ÚNICA ponte renderer↔main)
  renderer/                  UI (JS/HTML/CSS puro, sandboxed, sem Node)
    app.js                   Shell do app + roteador por hash (Projetos · Terminal · Monitor · Ajustes)
    views/  components/  icons/  styles/
```

Cada funcionalidade do renderer fala com o main só por uma função
`window.api.<domínio>.*` nomeada. Todo handler é registrado via
`registerHandlers`, valida a entrada no processo principal e retorna o
envelope uniforme `{ ok, data }` / `{ ok: false, error }`. As
ferramentas específicas de projeto (comandos, botões, logs, bancos de
dados, JSON, monitor por projeto, terminal) ficam dentro da tela de
detalhe do projeto; só as ferramentas gerais (Terminal, Monitor) e os
Ajustes são globais.

### Segurança

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
  O preload é empacotado como CommonJS (exigência do carregador de
  preload sandboxed).
- O renderer nunca recebe globais do Node nem o `ipcRenderer` cru — só
  a superfície estreita e nomeada `window.api`.
- Toda execução de comando/botão/processo usa
  `spawn(exec, args, {shell:false})`, com executável e argumentos
  separados. O renderer só pode referenciar um **id de comando/botão
  já persistido**; nunca pode passar uma string de comando crua para
  ser executada (o PTY do Terminal interativo é o único shell
  intencional e isolado).

### Temas

O `nativeTheme.themeSource` no main controla o modo claro/escuro
resolvido. `api.theme.set('light'|'dark'|'system')` persiste a escolha e
atualiza o `nativeTheme`; o main faz broadcast de `theme:changed` e o
renderer define `data-theme` no `<body>` para o `tokens.css` reagir na
hora.
