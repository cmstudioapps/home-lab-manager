# Contribuindo com o Home Lab Manager

O Home Lab é o ambiente onde os servidores das pessoas moram. Ele
roda, muitas vezes, numa máquina modesta — cada MB que ele segura
à toa é um MB que falta pro servidor que ele existe pra rodar.

Por isso, **memória (RAM) é prioridade de implementação neste
projeto e critério de revisão de pull request**. Não é um
"seria bom": é uma das perguntas que toda atualização precisa
responder, venha de quem vier. PR que funciona mas segura memória
sem necessidade volta para ajuste.

## Checklist de memória (vale para todo PR)

Antes de abrir o pull request, confira item a item:

- [ ] **Motor pesado é preguiçoso (lazy).** Biblioteca, modelo ou
      módulo pesado só carrega quando a pessoa usa a função —
      nunca na abertura do app "por via das dúvidas". É o padrão
      que reconhecimento facial, túnel, terminal, métricas e a
      Boby já seguem.
- [ ] **Libera depois do uso.** O que carregou sob demanda é
      devolvido quando o uso acaba (ou pouco depois): modelo
      descarregado, buffer limpo, handle fechado, listener
      removido. Nada pesado mora na RAM pela sessão inteira por
      causa de um uso de poucos segundos.
- [ ] **Buffer tem teto.** Toda fila, histórico, cache ou buffer
      de saída tem limite de quantidade **e** de tamanho por item,
      e é devolvido quando o processo/uso que o criou morre.
      Linha de log gigante não pode virar dezenas de MB guardados.
- [ ] **Polling só sob demanda.** Nenhum timer roda sem
      necessidade: recurso desligado não tem timer, tela fechada
      não coleta, e varredura olha só o que o app gerencia —
      nunca a máquina inteira em loop.
- [ ] **Nada entra na abertura sem necessidade.** Import novo no
      processo principal ou no bundle do renderer precisa se
      justificar: quem só abre o app pra iniciar um servidor não
      paga o custo de função que não abriu. Tela pesada entra por
      carregamento sob demanda (code-split/lazy), como Terminal e
      Monitor.
- [ ] **Ambiente limpo pros servidores.** No fim, a pergunta é
      simples: com a sua mudança, sobra mais ou menos máquina pro
      servidor rodar? Se a resposta for "menos", explique no PR
      por que vale a pena — ou ajuste até não custar.

Se algum item não se aplica à sua mudança, diga isso no PR em vez
de só marcar a caixinha. E se a mudança **melhora** o uso de
memória, conte como: é o tipo de PR que a gente mais gosta de
receber.

## O resto continua valendo

- **Intuitivo para quem não é técnico** ou não entra: estado em
  palavras, feedback visual em todo clique, erro em linguagem
  simples dizendo o que fazer.
- **O mínimo para rodar o servidor bem.** Nada de virar plataforma
  megazord: funcionalidade nova precisa servir a rodar servidor
  na própria máquina.
- **Estude a parte que vai mexer** e entenda por que ela está ali
  antes de mudar ou remover. Correção na causa, não no sintoma.
- **Testes verdes** (`npm test`) e build verde antes de pedir
  revisão; comportamento novo ganha teste novo.
- Se a sua mudança cria função nova da Boby ou muda o que ela
  pode fazer, documente no `manual/boby.md` — é de lá que ela
  aprende, sem mexer no código dela.
