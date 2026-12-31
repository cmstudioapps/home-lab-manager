## O que muda

<!-- Descreva a mudança em linguagem simples: o que a pessoa ganha com ela. -->

## Como foi testado

<!-- Testes automatizados, build, clique real na janela — o que você exercitou de verdade. -->

## Checklist de memória (prioridade do projeto)

O Home Lab é o ambiente onde os servidores moram: cada MB que ele
segura à toa falta pro projeto. Memória é critério de revisão —
marque o que vale para esta mudança e explique o que não se aplica.

- [ ] **Motor pesado lazy:** nada pesado carrega na abertura do app;
      só entra quando a pessoa usa a função.
- [ ] **Libera após o uso:** o que carregou sob demanda é devolvido
      (modelo descarregado, buffer limpo, handle fechado, listener
      removido) — nada mora na RAM pela sessão inteira à toa.
- [ ] **Buffers com teto:** fila/histórico/cache/buffer de saída tem
      limite de quantidade e de tamanho por item, e é devolvido
      quando o processo/uso morre.
- [ ] **Polling só sob demanda:** nenhum timer roda sem necessidade
      (recurso desligado sem timer, tela fechada sem coleta, sem
      varrer a máquina inteira em loop).
- [ ] **Abertura leve:** import novo no main/bundle se justifica;
      tela pesada entra sob demanda (code-split/lazy).
- [ ] **Ambiente limpo pros servidores:** esta mudança não reduz a
      máquina disponível pro servidor rodar — ou, se reduz, o custo
      está explicado abaixo e vale a pena.

<!-- Custo de memória desta mudança, se houver, e por que vale a pena: -->
