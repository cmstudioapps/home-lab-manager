import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { faceLockFlow, validatePin } from '../src/renderer/components/face-lock-flow.js'

const base = { enabled: false, armed: false, hasPin: false, idleMinutes: 5, people: [] }

test('fluxo: sem nada, passo atual é o 1 (PIN) e a frase manda começar por ele', () => {
  const flow = faceLockFlow(base)
  assert.equal(flow.currentStep, 1)
  assert.equal(flow.ready, false)
  assert.match(flow.headline, /passo 1/)
})

test('fluxo: com PIN e sem rosto, passo atual é o 2', () => {
  const flow = faceLockFlow({ ...base, hasPin: true })
  assert.equal(flow.pinDone, true)
  assert.equal(flow.currentStep, 2)
  assert.match(flow.headline, /passo 2/)
})

test('fluxo: PIN + rosto sem ativar = pronto, passo 3', () => {
  const flow = faceLockFlow({ ...base, hasPin: true, people: [{ id: 1, name: 'Caio' }] })
  assert.equal(flow.ready, true)
  assert.equal(flow.active, false)
  assert.equal(flow.currentStep, 3)
  assert.match(flow.headline, /passo 3/)
})

test('fluxo: ativo não tem passo pendente e a frase diz que está funcionando', () => {
  const flow = faceLockFlow({ ...base, enabled: true, armed: true, hasPin: true, people: [{ id: 1, name: 'Caio' }] })
  assert.equal(flow.active, true)
  assert.equal(flow.currentStep, null)
  assert.match(flow.headline, /^Ativo/)
})

test('PIN: validação em palavras simples, antes de salvar', () => {
  assert.equal(validatePin('', '').ok, false)
  assert.match(validatePin('12a4', '12a4').msg, /Só números/)
  assert.match(validatePin('123', '123').msg, /mínimo 4/)
  assert.match(validatePin('123456789', '123456789').msg, /máximo 8/)
  assert.match(validatePin('1234', '').msg, /repita/i)
  assert.match(validatePin('1234', '4321').msg, /não são iguais/)
  assert.equal(validatePin('1234', '1234').ok, true)
  assert.equal(validatePin('12345678', '12345678').ok, true)
})

test('tela: passos numerados na ordem PIN → rosto → ativar, sem jargão', () => {
  const src = readFileSync(new URL('../src/renderer/components/face-lock-settings.js', import.meta.url), 'utf8')
  const pin = src.indexOf('Crie um PIN')
  const rosto = src.indexOf('Cadastre um rosto')
  const ativar = src.indexOf('Ative o bloqueio')
  assert.ok(pin > -1 && rosto > pin && ativar > rosto, 'ordem dos passos na tela')
  assert.doesNotMatch(src, /template/i, 'sem jargão na tela')
  // Mesma API de sempre: nenhuma lógica nova no renderer.
  for (const call of ['setPin', 'enroll', 'removePerson', 'setEnabled', 'setIdleMinutes', 'lockNow', 'getStatus']) {
    assert.match(src, new RegExp(`facelock\\.${call}\\(`), call)
  }
})
