# Internet por projeto (cm-tunnel embutido)

Cada projeto pode ser colocado no ar na internet com um clique, sem o
usuário instalar nada além do Home Lab:

- O **cm-tunnel** entra como dependência pinada (`cm-tunnel@1.10.1`) e
  roda como processo filho via `ELECTRON_RUN_AS_NODE=1`, apontando pro
  servidor do projeto que já está rodando.
- A configuração é **individual por projeto**: as escolhas do túnel
  ficam em `.cm-tunnel.json` na pasta do projeto (mesmo arquivo que o
  CLI do cm-tunnel usa — viaja com o projeto); o banco do Home Lab só
  guarda o que é dele (colocar no ar junto com o servidor, página de
  "volto já", último endereço).
- O token do Cloudflare **nunca** entra no banco, na tela ou nos logs.
  Fica no `.env` do projeto, onde o cm-tunnel já espera.
- Na tela, nada de jargão: "Colocar no ar na internet", "Tirar da
  internet", estado numa frase simples, erros com motivo + o que fazer.
  Termos técnicos só em "Detalhes técnicos".

## cloudflared

O binário `cloudflared` não é versionado neste repositório. O app
procura, nesta ordem: ao lado do app empacotado (`extraResources`),
`build/cloudflared` em desenvolvimento, ou o PATH do sistema. Para o
pacote .deb sair completo, coloque o binário em `build/cloudflared`
antes de empacotar (ele está no `.gitignore`) — sem ele, o botão avisa
em português o que falta em vez de fingir que ligou.
