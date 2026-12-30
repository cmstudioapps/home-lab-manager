// Tela de bloqueio facial: cobre o app inteiro, reconhece qualquer
// pessoa cadastrada e destrava mostrando quem. PIN de reserva sempre
// disponível — erro de câmera/modelo cai pro PIN, nunca trava fora.

import { createFaceCamera } from './face-camera.js'

/**
 * @param {{ onUnlock: (status: object, name?: string) => void }} options
 * @returns {{ element: HTMLElement, destroy: () => void }}
 */
export function createFaceLock({ onUnlock }) {
  const overlay = document.createElement('div')
  overlay.className = 'face-lock'
  overlay.innerHTML = `
    <div class="face-lock__card">
      <h1 class="face-lock__title">Home Lab bloqueado</h1>
      <p class="face-lock__hint" data-role="hint">Olhe pra câmera, dentro do oval.</p>
      <div data-role="camera"></div>
      <p class="face-lock__msg" data-role="msg" aria-live="polite"></p>
      <form class="face-lock__pin" data-role="pin-form" hidden>
        <input type="password" inputmode="numeric" autocomplete="off"
               placeholder="PIN de reserva" aria-label="PIN de reserva" data-role="pin-input" />
        <button type="submit" class="btn btn--primary">Destravar com PIN</button>
      </form>
      <button type="button" class="btn btn--secondary" data-role="pin-toggle">Usar PIN</button>
    </div>
  `

  const hint = overlay.querySelector('[data-role="hint"]')
  const msg = overlay.querySelector('[data-role="msg"]')
  const pinForm = overlay.querySelector('[data-role="pin-form"]')
  const pinInput = overlay.querySelector('[data-role="pin-input"]')
  const pinToggle = overlay.querySelector('[data-role="pin-toggle"]')

  const camera = createFaceCamera()
  overlay.querySelector('[data-role="camera"]').appendChild(camera.element)

  let destroyed = false
  let verifying = false
  let timer = null

  function showPin(focus = true) {
    pinForm.hidden = false
    pinToggle.hidden = true
    if (focus) pinInput.focus()
  }
  pinToggle.addEventListener('click', () => showPin())

  pinForm.addEventListener('submit', async (event) => {
    event.preventDefault()
    try {
      const status = await window.api.facelock.unlockWithPin(pinInput.value)
      finish(status)
    } catch (err) {
      msg.textContent = err?.message || 'PIN incorreto.'
      pinInput.select()
    }
  })

  function finish(status, name) {
    if (destroyed) return
    if (name) {
      msg.textContent = `Olá, ${name}!`
      camera.setFeedback('ok')
    }
    setTimeout(() => {
      destroy()
      onUnlock(status, name)
    }, name ? 700 : 0)
  }

  async function tick() {
    if (destroyed || verifying) return
    const frame = camera.capture()
    if (!frame) return
    verifying = true
    try {
      const result = await window.api.facelock.verify(frame)
      if (destroyed) return
      if (result.ok) {
        finish(result, result.name)
        return
      }
      camera.setFeedback(result.reason)
      // Sem rosto fica em silêncio; o resto orienta.
      msg.textContent = result.reason === 'no-face' ? '' : (result.msg || '')
    } catch {
      // Modelo/câmera falhou: PIN assume, sem travar ninguém fora.
      if (!destroyed) {
        hint.textContent = 'Reconhecimento indisponível agora. Use o PIN de reserva.'
        showPin(false)
      }
    } finally {
      verifying = false
    }
  }

  camera.start()
    .then(() => {
      timer = setInterval(tick, 1500)
      tick()
    })
    .catch(() => {
      hint.textContent = 'Câmera indisponível. Use o PIN de reserva.'
      camera.element.hidden = true
      showPin()
    })

  function destroy() {
    destroyed = true
    if (timer) clearInterval(timer)
    camera.stop()
    overlay.remove()
  }

  return { element: overlay, destroy }
}
