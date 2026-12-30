// Ajustes > Bloqueio facial: ativar/desativar, PIN de reserva,
// inatividade, cadastrar quantas pessoas quiser (nome + câmera),
// listar/remover. Foto nunca salva — só template criptografado.

import { createFaceCamera } from './face-camera.js'
import { confirmAction } from './confirm-dialog.js'
import { showToast } from './toast.js'

export function createFaceLockSettings({ onStatusChanged } = {}) {
  const card = document.createElement('div')
  card.className = 'card'
  card.innerHTML = `
    <div class="settings-row">
      <div>
        <div class="settings-row__label">Bloqueio facial</div>
        <div class="settings-row__hint" data-role="hint">Trava o app e destrava reconhecendo qualquer pessoa cadastrada. A foto é analisada na hora e nunca salva — só o template numérico criptografado fica neste computador.</div>
      </div>
      <label class="switch"><input type="checkbox" data-role="enabled" aria-label="Bloqueio facial" /><span class="switch__slider"></span></label>
    </div>
    <div class="settings-row">
      <div>
        <div class="settings-row__label">PIN de reserva</div>
        <div class="settings-row__hint" data-role="pin-hint">Obrigatório pra ativar: garante que você nunca fica travado fora.</div>
      </div>
      <div style="display:flex;gap:var(--space-2)">
        <input type="password" inputmode="numeric" autocomplete="off" placeholder="4 a 8 números" data-role="pin-input" style="min-width:160px" />
        <button type="button" class="btn btn--primary" data-role="pin-save">Salvar PIN</button>
      </div>
    </div>
    <div class="settings-row">
      <div>
        <div class="settings-row__label">Travar por inatividade</div>
        <div class="settings-row__hint">Sem mexer no app por esse tempo, ele bloqueia sozinho.</div>
      </div>
      <select data-role="idle" aria-label="Travar por inatividade">
        <option value="0">Nunca</option>
        <option value="1">1 minuto</option>
        <option value="5">5 minutos</option>
        <option value="10">10 minutos</option>
        <option value="30">30 minutos</option>
      </select>
    </div>
    <div class="settings-row">
      <div>
        <div class="settings-row__label">Pessoas cadastradas</div>
        <div class="settings-row__hint" data-role="people-hint">Ninguém ainda.</div>
      </div>
      <button type="button" class="btn btn--primary" data-role="add-person">Cadastrar pessoa</button>
    </div>
    <div data-role="people-list"></div>
    <div class="face-enroll" data-role="enroll" hidden>
      <div data-role="enroll-camera"></div>
      <div class="face-enroll__side">
        <input type="text" placeholder="Nome da pessoa" data-role="enroll-name" autocomplete="off" />
        <p class="face-lock__msg" data-role="enroll-msg" aria-live="polite">Posicione o rosto dentro do oval e capture.</p>
        <div style="display:flex;gap:var(--space-2)">
          <button type="button" class="btn btn--primary" data-role="enroll-capture">Capturar e cadastrar</button>
          <button type="button" class="btn btn--secondary" data-role="enroll-cancel">Cancelar</button>
        </div>
      </div>
    </div>
    <div class="settings-row">
      <div>
        <div class="settings-row__label">Bloquear agora</div>
        <div class="settings-row__hint">Trava o app na hora, pra testar o destrave.</div>
      </div>
      <button type="button" class="btn btn--secondary" data-role="lock-now">Bloquear</button>
    </div>
  `

  const enabledInput = card.querySelector('[data-role="enabled"]')
  const pinHint = card.querySelector('[data-role="pin-hint"]')
  const pinInput = card.querySelector('[data-role="pin-input"]')
  const pinSave = card.querySelector('[data-role="pin-save"]')
  const idleSelect = card.querySelector('[data-role="idle"]')
  const peopleHint = card.querySelector('[data-role="people-hint"]')
  const peopleList = card.querySelector('[data-role="people-list"]')
  const addPerson = card.querySelector('[data-role="add-person"]')
  const enrollBox = card.querySelector('[data-role="enroll"]')
  const enrollName = card.querySelector('[data-role="enroll-name"]')
  const enrollMsg = card.querySelector('[data-role="enroll-msg"]')
  const enrollCapture = card.querySelector('[data-role="enroll-capture"]')
  const enrollCancel = card.querySelector('[data-role="enroll-cancel"]')
  const lockNowBtn = card.querySelector('[data-role="lock-now"]')

  let camera = null

  function render(status) {
    enabledInput.checked = status.enabled
    idleSelect.value = String(status.idleMinutes)
    pinHint.textContent = status.hasPin
      ? 'PIN definido. Salvar outro troca o atual.'
      : 'Obrigatório pra ativar: garante que você nunca fica travado fora.'
    peopleHint.textContent = status.people.length
      ? `${status.people.length} pessoa(s) pode(m) destravar.`
      : 'Ninguém ainda. Cadastre pelo menos uma pessoa pra ativar.'
    lockNowBtn.disabled = !status.armed
    peopleList.replaceChildren(...status.people.map((person) => {
      const row = document.createElement('div')
      row.className = 'settings-row'
      const label = document.createElement('div')
      label.className = 'settings-row__label'
      label.textContent = person.name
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
      })
      row.append(label, remove)
      return row
    }))
  }

  async function refresh() {
    render(await window.api.facelock.getStatus())
  }
  refresh().catch(() => { peopleHint.textContent = 'Bloqueio facial indisponível.' })

  enabledInput.addEventListener('change', async () => {
    try {
      render(await window.api.facelock.setEnabled(enabledInput.checked))
      onStatusChanged?.()
      showToast({
        title: enabledInput.checked ? 'Bloqueio facial ativado' : 'Bloqueio facial desativado',
        text: enabledInput.checked ? 'O app vai abrir bloqueado e travar por inatividade.' : 'O app não vai mais travar sozinho.',
        variant: 'info'
      })
    } catch (err) {
      enabledInput.checked = !enabledInput.checked
      showToast({ title: 'Não consegui ativar', text: err?.message || 'Tenta de novo.', variant: 'warn' })
    }
  })

  pinSave.addEventListener('click', async () => {
    try {
      render(await window.api.facelock.setPin(pinInput.value))
      pinInput.value = ''
      onStatusChanged?.()
      showToast({ title: 'PIN salvo', text: 'É ele que destrava se a câmera falhar.', variant: 'info' })
    } catch (err) {
      showToast({ title: 'Não consegui salvar o PIN', text: err?.message || 'Tenta de novo.', variant: 'warn' })
    }
  })

  idleSelect.addEventListener('change', async () => {
    try {
      render(await window.api.facelock.setIdleMinutes(Number(idleSelect.value)))
      onStatusChanged?.()
    } catch (err) {
      showToast({ title: 'Não consegui salvar', text: err?.message || 'Tenta de novo.', variant: 'warn' })
      refresh()
    }
  })

  function closeEnroll() {
    camera?.stop()
    camera = null
    enrollBox.hidden = true
    card.querySelector('[data-role="enroll-camera"]').replaceChildren()
  }

  addPerson.addEventListener('click', async () => {
    if (!enrollBox.hidden) return
    enrollBox.hidden = false
    enrollMsg.textContent = 'Posicione o rosto dentro do oval e capture.'
    camera = createFaceCamera()
    card.querySelector('[data-role="enroll-camera"]').appendChild(camera.element)
    enrollName.focus()
    try {
      await camera.start()
    } catch {
      enrollMsg.textContent = 'Câmera indisponível. Confira a permissão da câmera e tente de novo.'
    }
  })
  enrollCancel.addEventListener('click', closeEnroll)

  enrollCapture.addEventListener('click', async () => {
    if (!camera) return
    enrollCapture.disabled = true
    enrollMsg.textContent = 'Capturando… fica parado(a) dentro do oval.'
    try {
      // 3 frames espaçados = template melhor que foto única.
      const frames = []
      for (let i = 0; i < 3; i++) {
        const frame = camera.capture()
        if (frame) frames.push(frame)
        await new Promise((resolve) => setTimeout(resolve, 600))
      }
      const result = await window.api.facelock.enroll(enrollName.value, frames)
      camera.setFeedback(result.ok ? 'ok' : result.reason)
      enrollMsg.textContent = result.msg || ''
      if (result.ok) {
        render(result)
        onStatusChanged?.()
        enrollName.value = ''
        setTimeout(closeEnroll, 900)
      }
    } catch (err) {
      enrollMsg.textContent = err?.message || 'Não consegui cadastrar. Tenta de novo.'
    } finally {
      enrollCapture.disabled = false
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
