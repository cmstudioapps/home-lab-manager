// Fluxo guiado do bloqueio por rosto, em palavras simples.
// Só decide o que a tela mostra (passo atual, frase de estado,
// validação do PIN antes de salvar) — a regra de verdade continua
// no main (facelock/service.js): ativar exige PIN + alguém cadastrado.

export function faceLockFlow(status) {
  const pinDone = Boolean(status?.hasPin)
  const faceDone = (status?.people?.length ?? 0) > 0
  const active = Boolean(status?.armed)
  const ready = pinDone && faceDone

  let headline
  let currentStep
  if (active) {
    headline = 'Ativo — o app trava sozinho e destrava pelo rosto ou pelo PIN.'
    currentStep = null
  } else if (!pinDone) {
    headline = 'Desligado — comece pelo passo 1: crie um PIN.'
    currentStep = 1
  } else if (!faceDone) {
    headline = 'Desligado — falta o passo 2: cadastrar um rosto.'
    currentStep = 2
  } else if (status?.enabled) {
    // Ligado mas sem travar não deveria acontecer (o main barra),
    // mas se acontecer a tela diz a verdade em vez de fingir ativo.
    headline = 'Ligado, mas ainda não está travando — confira os passos abaixo.'
    currentStep = 3
  } else {
    headline = 'Tudo pronto — só falta ativar no passo 3.'
    currentStep = 3
  }

  return { pinDone, faceDone, ready, active, currentStep, headline }
}

/** Validação do PIN na tela, pra pessoa corrigir antes de salvar. */
export function validatePin(pin, confirm) {
  const value = String(pin ?? '')
  const again = String(confirm ?? '')
  if (!value && !again) return { ok: false, msg: 'Escolha de 4 a 8 números. É esse código que destrava o app se a câmera falhar.' }
  if (/\D/.test(value)) return { ok: false, msg: 'Só números, sem letras nem espaços.' }
  if (value.length < 4) return { ok: false, msg: `Faltam números: são ${value.length} de no mínimo 4.` }
  if (value.length > 8) return { ok: false, msg: 'No máximo 8 números.' }
  if (!again) return { ok: false, msg: 'Agora repita o mesmo PIN no campo de baixo.' }
  if (value !== again) return { ok: false, msg: 'Os dois PINs não são iguais. Confira e tente de novo.' }
  return { ok: true, msg: 'PIN certinho — pode salvar.' }
}
