// Ajustes > Bloqueio por rosto: fluxo guiado em 3 passos pra quem
// não é técnico — 1) criar um PIN, 2) cadastrar um rosto, 3) ativar.
// A lógica de verdade (PIN obrigatório, código protegido,
// foto nunca salva) continua no main; aqui só a ordem fica óbvia:
// cada passo mostra se já foi feito, qual é o próximo e o que falta.

import { createFaceCamera } from './face-camera.js'
import { confirmAction } from './confirm-dialog.js'
import { showToast } from './toast.js'
import { faceLockFlow, validatePin } from './face-lock-flow.js'

export function createFaceLockSettings({ onStatusChanged } = {}) {
  const card = document.createElement('div')
  card.className = 'card face-setup'
  card.innerHTML = `
    <div class="face-setup__head">
      <div class="settings-row__label">Bloqueio por rosto</div>
      <p class="face-setup__status" data-role="status" aria-live="polite">Carregando…</p>
      <p class="settings-row__hint">Trava o app e destrava reconhecendo quem foi cadastrado. A foto é analisada na hora e nunca salva — fica só um código numérico protegido neste computador.</p>
    </div>

    <section class="face-step" data-step="1">
      <div class="face-step__badge" data-role="badge-1">1</div>
      <div class="face-step__body">
        <div class="face-step__title">Crie um PIN</div>
        <p class="settings-row__hint" data-role="pin-state">Um código de números pra destravar o app se a câmera falhar. Sem ele você poderia ficar travado fora — por isso ele vem primeiro.</p>
        <div data-role="pin-form">
          <label class="face-field">PIN (4 a 8 números)
            <input type="password" inputmode="numeric" autocomplete="new-password" placeholder="Ex.: 1234" data-role="pin-input" />
          </label>
          <label class="face-field">Repita o PIN
            <input type="password" inputmode="numeric" autocomplete="new-password" placeholder="O mesmo código de novo" data-role="pin-confirm" />
          </label>
          <p class="face-step__msg" data-role="pin-msg" aria-live="polite"></p>
          <button type="button" class="btn btn--primary" data-role="pin-save" disabled>Salvar PIN</button>
        </div>
        <button type="button" class="btn btn--secondary" data-role="pin-change" hidden>Trocar o PIN</button>
      </div>
    </section>

    <section class="face-step" data-step="2">
      <div class="face-step__badge" data-role="badge-2">2</div>
      <div class="face-step__body">
        <div class="face-step__title">Cadastre um rosto</div>
        <p class="settings-row__hint" data-role="people-hint">Quem for cadastrado consegue destravar só olhando pra câmera. Pode cadastrar quantas pessoas quiser.</p>
        <div data-role="people-list"></div>
        <button type="button" class="btn btn--primary" data-role="add-person">Cadastrar um rosto</button>
        <div class="face-enroll" data-role="enroll" hidden>
          <div class="face-enroll__side">
            <label class="face-field">Nome da pessoa
              <input type="text" placeholder="Ex.: Caio" data-role="enroll-name" autocomplete="off" />
            </label>
            <p class="settings-row__hint">Depois olhe pra câmera, encaixe o rosto dentro do oval e toque em capturar. A borda fica verde quando está no lugar certo.</p>
            <p class="face-step__msg" data-role="enroll-position" aria-live="polite">Abrindo a câmera…</p>
            <p class="face-step__msg" data-role="enroll-msg" aria-live="polite"></p>
            <div style="display:flex;gap:var(--space-2)">
              <button type="button" class="btn btn--primary" data-role="enroll-capture" disabled>Capturar e cadastrar</button>
              <button type="button" class="btn btn--secondary" data-role="enroll-cancel">Cancelar</button>
            </div>
          </div>
          <div data-role="enroll-camera"></div>
        </div>
      </div>
    </section>

    <section class="face-step" data-step="3">
      <div class="face-step__badge" data-role="badge-3">3</div>
      <div class="face-step__body">
        <div class="face-step__title">Ative o bloqueio</div>
        <p class="settings-row__hint" data-role="activate-hint"></p>
        <button type="button" class="btn btn--primary face-setup__activate" data-role="activate">Ativar bloqueio</button>
        <div data-role="active-options" hidden>
          <div class="settings-row">
            <div>
              <div class="settings-row__label">Travar sozinho</div>
              <div class="settings-row__hint">Sem mexer no app por esse tempo, ele bloqueia sozinho.</div>
            </div>
            <select data-role="idle" aria-label="Travar sozinho depois de">
              <option value="0">Nunca</option>
              <option value="1">1 minuto</option>
              <option value="5">5 minutos</option>
              <option value="10">10 minutos</option>
              <option value="30">30 minutos</option>
            </select>
          </div>
          <div class="settings-row">
            <div>
              <div class="settings-row__label">Testar agora</div>
              <div class="settings-row__hint">Trava o app na hora pra você ver o destrave funcionando.</div>
            </div>
            <button type="button" class="btn btn--secondary" data-role="lock-now">Bloquear agora</button>
          </div>
        </div>
      </div>
    </section>
  `

  const $ = (role) => card.querySelector(`[data-role="${role}"]`)
  const statusEl = $('status')
  const pinState = $('pin-state')
  const pinForm = $('pin-form')
  const pinInput = $('pin-input')
  const pinConfirm = $('pin-confirm')
  const pinMsg = $('pin-msg')
  const pinSave = $('pin-save')
  const pinChange = $('pin-change')
  const peopleHint = $('people-hint')
  const peopleList = $('people-list')
  const addPerson = $('add-person')
  const enrollBox = $('enroll')
  const enrollName = $('enroll-name')
  const enrollMsg = $('enroll-msg')
  const enrollPosition = $('enroll-position')
  const enrollCapture = $('enroll-capture')
  const enrollCancel = $('enroll-cancel')
  const activateHint = $('activate-hint')
  const activateBtn = $('activate')
  const activeOptions = $('active-options')
  const idleSelect = $('idle')
  const lockNowBtn = $('lock-now')

  let camera = null
  let positionTimer = null
  let positionChecking = false
  let faceAligned = false
  let capturing = false
  let changingPin = false
  let lastStatus = null

  function paintStep(step, state) {
    const section = card.querySelector(`[data-step="${step}"]`)
    const badge = $(`badge-${step}`)
    section.dataset.state = state // done | current | todo
    badge.textContent = state === 'done' ? '✓' : String(step)
  }

  function render(status) {
    lastStatus = status
    const flow = faceLockFlow(status)
    statusEl.textContent = flow.headline
    statusEl.dataset.active = flow.active ? 'true' : 'false'

    paintStep(1, flow.pinDone ? 'done' : flow.currentStep === 1 ? 'current' : 'todo')
    paintStep(2, flow.faceDone ? 'done' : flow.currentStep === 2 ? 'current' : 'todo')
    paintStep(3, flow.active ? 'done' : flow.currentStep === 3 ? 'current' : 'todo')

    // Passo 1: PIN feito vira frase + botão de trocar; formulário só
    // aparece quando falta PIN ou a pessoa pediu pra trocar.
    const showPinForm = !flow.pinDone || changingPin
    pinForm.hidden = !showPinForm
    pinChange.hidden = !flow.pinDone || changingPin
    pinState.textContent = flow.pinDone && !changingPin
      ? '✓ PIN criado. Se a câmera falhar, é ele que destrava o app.'
      : 'Um código de números pra destravar o app se a câmera falhar. Sem ele você poderia ficar travado fora — por isso ele vem primeiro.'
    if (showPinForm) updatePinMsg()

    // Passo 2
    peopleHint.textContent = status.people.length
      ? `${status.people.length} ${status.people.length === 1 ? 'pessoa consegue' : 'pessoas conseguem'} destravar pelo rosto.`
      : 'Quem for cadastrado consegue destravar só olhando pra câmera. Pode cadastrar quantas pessoas quiser.'
    addPerson.textContent = status.people.length ? 'Cadastrar outra pessoa' : 'Cadastrar um rosto'
    peopleList.replaceChildren(...status.people.map((person) => {
      const row = document.createElement('div')
      row.className = 'face-person'
      const label = document.createElement('span')
      label.textContent = `✓ ${person.name}`
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'btn btn--secondary'
      remove.textContent = 'Remover'
      remove.addEventListener('click', async () => {
        const ok = await confirmAction({
          title: 'Remover pessoa?',
          message: `${person.name} não vai mais conseguir destravar o Home Lab pelo rosto.`,
          confirmLabel: 'Remover',
          danger: true
        })
        if (!ok) return
        render(await window.api.facelock.removePerson(person.id))
        onStatusChanged?.()
        showToast({ title: 'Pessoa removida', text: `${person.name} não destrava mais pelo rosto.`, variant: 'info' })
      })
      row.append(label, remove)
      return row
    }))

    // Passo 3: botão grande diz o que faz; se ainda não dá, diz o porquê.
    idleSelect.value = String(status.idleMinutes)
    activeOptions.hidden = !flow.active
    if (flow.active) {
      activateBtn.textContent = 'Desativar bloqueio'
      activateBtn.className = 'btn btn--secondary face-setup__activate'
      activateBtn.disabled = false
      activateHint.textContent = 'Está funcionando: o app abre bloqueado e destrava pelo rosto ou pelo PIN.'
    } else {
      activateBtn.textContent = 'Ativar bloqueio'
      activateBtn.className = 'btn btn--primary face-setup__activate'
      activateBtn.disabled = !flow.ready
      activateHint.textContent = flow.ready
        ? 'PIN e rosto prontos. Ao ativar, o app passa a abrir bloqueado.'
        : !flow.pinDone
          ? 'Ainda não dá pra ativar: falta criar o PIN no passo 1.'
          : 'Ainda não dá pra ativar: falta cadastrar um rosto no passo 2.'
    }
  }

  async function refresh() {
    render(await window.api.facelock.getStatus())
  }
  refresh().catch(() => { statusEl.textContent = 'Bloqueio por rosto indisponível neste computador.' })

  // --- Passo 1: PIN ---------------------------------------------------
  function updatePinMsg() {
    const { ok, msg } = validatePin(pinInput.value, pinConfirm.value)
    pinMsg.textContent = msg
    pinMsg.dataset.ok = ok ? 'true' : 'false'
    pinSave.disabled = !ok
  }
  pinInput.addEventListener('input', updatePinMsg)
  pinConfirm.addEventListener('input', updatePinMsg)
  for (const input of [pinInput, pinConfirm]) {
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !pinSave.disabled) pinSave.click()
    })
  }
  pinChange.addEventListener('click', () => {
    changingPin = true
    if (lastStatus) render(lastStatus)
    pinInput.focus()
  })
  pinSave.addEventListener('click', async () => {
    pinSave.disabled = true
    pinSave.textContent = 'Salvando…'
    try {
      const status = await window.api.facelock.setPin(pinInput.value)
      pinInput.value = ''
      pinConfirm.value = ''
      changingPin = false
      render(status)
      onStatusChanged?.()
      showToast({
        title: '✓ PIN salvo',
        text: status.people.length ? 'Agora é só ativar no passo 3.' : 'Passo 1 pronto. Agora cadastre um rosto no passo 2.',
        variant: 'info'
      })
      if (!status.people.length) addPerson.focus()
    } catch (err) {
      pinMsg.textContent = err?.message || 'Não consegui salvar o PIN. Tenta de novo.'
      pinMsg.dataset.ok = 'false'
    } finally {
      pinSave.textContent = 'Salvar PIN'
      updatePinMsg()
    }
  })

  // --- Passo 2: rosto ---------------------------------------------------
  function stopPositionFeedback() {
    if (positionTimer) clearInterval(positionTimer)
    positionTimer = null
    faceAligned = false
  }

  // Feedback ao vivo igual à página de scan do ClasseID: checa a
  // posição sozinho (sem clique), borda verde alinhado / âmbar fora
  // do oval ou vários / vermelha longe, frase dizendo o que fazer.
  // Capturar só habilita alinhado — nada de capturar no escuro.
  async function checkPositionOnce() {
    if (!camera || positionChecking || capturing || enrollBox.hidden) return
    const frame = camera.capture()
    if (!frame) return
    positionChecking = true
    try {
      const result = await window.api.facelock.checkPosition(frame)
      if (!camera || enrollBox.hidden) return
      faceAligned = Boolean(result.ok)
      camera.setFeedback(result.ok ? 'ok' : result.reason)
      enrollPosition.textContent = result.detalhe
        ? `${result.msg} (${result.detalhe})`
        : result.msg
      enrollPosition.dataset.ok = result.ok ? 'true' : 'false'
      updateCaptureEnabled()
    } catch (err) {
      faceAligned = false
      enrollPosition.textContent = err?.message || 'Reconhecimento facial indisponível agora.'
      enrollPosition.dataset.ok = 'false'
      updateCaptureEnabled()
    } finally {
      positionChecking = false
    }
  }

  function closeEnroll() {
    stopPositionFeedback()
    camera?.stop()
    camera = null
    enrollBox.hidden = true
    addPerson.hidden = false
    card.querySelector('[data-role="enroll-camera"]').replaceChildren()
  }

  addPerson.addEventListener('click', async () => {
    if (!enrollBox.hidden) return
    enrollBox.hidden = false
    addPerson.hidden = true
    enrollMsg.textContent = 'Escreva o nome e encaixe o rosto no oval.'
    enrollMsg.dataset.ok = 'false'
    enrollPosition.textContent = 'Carregando o reconhecimento facial… a primeira vez leva alguns segundos.'
    enrollPosition.dataset.ok = 'false'
    faceAligned = false
    updateCaptureEnabled()
    camera = createFaceCamera()
    card.querySelector('[data-role="enroll-camera"]').appendChild(camera.element)
    enrollName.focus()
    try {
      await camera.start()
      checkPositionOnce()
      positionTimer = setInterval(checkPositionOnce, 900)
    } catch {
      enrollPosition.textContent = 'Câmera indisponível. Confira a permissão da câmera e tente de novo.'
    }
  })
  enrollCancel.addEventListener('click', closeEnroll)

  function updateCaptureEnabled() {
    const hasName = Boolean(enrollName.value.trim())
    enrollCapture.disabled = capturing || !hasName || !faceAligned
    enrollCapture.title = !hasName
      ? 'Escreva o nome da pessoa primeiro'
      : !faceAligned
        ? 'Encaixe o rosto no oval até a borda ficar verde'
        : ''
    if (!hasName) enrollMsg.textContent = 'Primeiro escreva o nome da pessoa.'
    else if (enrollMsg.textContent.startsWith('Primeiro escreva')) enrollMsg.textContent = ''
  }
  enrollName.addEventListener('input', updateCaptureEnabled)
  enrollName.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !enrollCapture.disabled) enrollCapture.click()
  })

  enrollCapture.addEventListener('click', async () => {
    if (!camera || !faceAligned) return
    capturing = true
    enrollCapture.disabled = true
    enrollCapture.textContent = 'Capturando…'
    enrollMsg.textContent = 'Fica parado(a) dentro do oval…'
    try {
      // 3 frames espaçados = cadastro melhor que foto única.
      const frames = []
      for (let i = 0; i < 3; i++) {
        const frame = camera.capture()
        if (frame) frames.push(frame)
        await new Promise((resolve) => setTimeout(resolve, 600))
      }
      const name = enrollName.value.trim()
      const result = await window.api.facelock.enroll(name, frames)
      camera.setFeedback(result.ok ? 'ok' : result.reason)
      enrollMsg.textContent = result.ok ? `✓ ${name} cadastrado(a)!` : (result.msg || 'Não deu. Tenta de novo.')
      enrollMsg.dataset.ok = result.ok ? 'true' : 'false'
      if (result.ok) {
        render(result)
        onStatusChanged?.()
        enrollName.value = ''
        showToast({
          title: `✓ ${name} cadastrado(a)`,
          text: result.hasPin && !result.armed ? 'Agora é só ativar no passo 3.' : 'Essa pessoa já consegue destravar pelo rosto.',
          variant: 'info'
        })
        setTimeout(closeEnroll, 900)
      }
    } catch (err) {
      enrollMsg.textContent = err?.message || 'Não consegui cadastrar. Tenta de novo.'
      enrollMsg.dataset.ok = 'false'
    } finally {
      capturing = false
      enrollCapture.textContent = 'Capturar e cadastrar'
      updateCaptureEnabled()
    }
  })

  // --- Passo 3: ativar ---------------------------------------------------
  activateBtn.addEventListener('click', async () => {
    const activating = !lastStatus?.armed
    activateBtn.disabled = true
    activateBtn.textContent = activating ? 'Ativando…' : 'Desativando…'
    try {
      render(await window.api.facelock.setEnabled(activating))
      onStatusChanged?.()
      showToast({
        title: activating ? '✓ Bloqueio ativado' : 'Bloqueio desativado',
        text: activating
          ? 'O app vai abrir bloqueado. Teste com o botão "Bloquear agora".'
          : 'O app não vai mais travar sozinho. PIN e rostos continuam salvos.',
        variant: 'info'
      })
    } catch (err) {
      if (lastStatus) render(lastStatus)
      showToast({ title: 'Não consegui mudar', text: err?.message || 'Tenta de novo.', variant: 'warn' })
    }
  })

  idleSelect.addEventListener('change', async () => {
    try {
      render(await window.api.facelock.setIdleMinutes(Number(idleSelect.value)))
      onStatusChanged?.()
      showToast({
        title: '✓ Salvo',
        text: idleSelect.value === '0' ? 'O app não trava sozinho por inatividade.' : `O app trava sozinho depois de ${idleSelect.selectedOptions[0].textContent} sem uso.`,
        variant: 'info'
      })
    } catch (err) {
      showToast({ title: 'Não consegui salvar', text: err?.message || 'Tenta de novo.', variant: 'warn' })
      refresh()
    }
  })

  lockNowBtn.addEventListener('click', async () => {
    try {
      await window.api.facelock.lockNow()
      onStatusChanged?.()
    } catch (err) {
      showToast({ title: 'Não consegui bloquear', text: err?.message || 'Tenta de novo.', variant: 'warn' })
    }
  })

  // Câmera não fica ligada se a tela de Ajustes sair do DOM.
  new MutationObserver((_, observer) => {
    if (!card.isConnected) {
      closeEnroll()
      observer.disconnect()
    }
  }).observe(document.body, { childList: true, subtree: true })

  return card
}
