// Branded yes/no confirmation dialog — a thin wrapper around modal.js,
// meant to fully replace window.confirm() across the app. Native
// confirm()/alert() block the whole process, look like OS chrome, and
// don't match the rest of the design system. This reuses createModal's
// existing open/close + enter/leave animation and focus-trap/restore
// behaviour instead of reinventing any of that.

import { createModal } from './modal.js'

/**
 * @param {{
 *   title: string,
 *   message: string,
 *   confirmLabel?: string,
 *   cancelLabel?: string,
 *   danger?: boolean,
 *   extraLabel?: string,
 *   extraDanger?: boolean
 * }} options
 * @returns {Promise<boolean|'extra'>} true if confirmed, false if
 *   cancelled/dismissed, 'extra' if the separate extra action (when
 *   extraLabel is given) was chosen. Enter always means the main
 *   confirm — the extra action is never the accidental default.
 */
export function confirmAction({
  title,
  message,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  danger = false,
  extraLabel = null,
  extraDanger = false
}) {
  return new Promise((resolve) => {
    let settled = false
    function settle(value) {
      if (settled) return
      settled = true
      resolve(value)
    }

    const body = document.createElement('div')
    body.className = 'confirm-dialog'

    const messageEl = document.createElement('p')
    // `white-space: pre-line` (see activity.css) so messages carrying
    // "\n\n" (e.g. the action-run confirmation that echoes a command
    // line) render as real line breaks instead of collapsing to a
    // single line, while still being set via textContent (never HTML)
    // to avoid any injection risk from user-provided names/commands.
    messageEl.className = 'confirm-dialog__message'
    messageEl.textContent = message
    body.appendChild(messageEl)

    const actions = document.createElement('div')
    actions.className = 'confirm-dialog__actions'

    const cancelBtn = document.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.className = 'btn btn--secondary'
    cancelBtn.textContent = cancelLabel

    const confirmBtn = document.createElement('button')
    confirmBtn.type = 'button'
    confirmBtn.className = danger
      ? 'btn btn--primary confirm-dialog__btn--danger'
      : 'btn btn--primary'
    confirmBtn.textContent = confirmLabel

    actions.appendChild(cancelBtn)
    if (extraLabel) {
      const extraBtn = document.createElement('button')
      extraBtn.type = 'button'
      extraBtn.className = extraDanger
        ? 'btn btn--secondary confirm-dialog__btn--extra-danger'
        : 'btn btn--secondary'
      extraBtn.textContent = extraLabel
      extraBtn.addEventListener('click', () => {
        settle('extra')
        modal.close()
      })
      actions.appendChild(extraBtn)
    }
    actions.appendChild(confirmBtn)
    body.appendChild(actions)

    // Destructive dialogs default focus to Cancel, so an accidental
    // Enter press (e.g. muscle memory from dismissing the previous
    // dialog) can't trigger the delete. Non-destructive confirmations
    // default to the confirm action, matching what users expect from a
    // plain "are you sure?" prompt.
    const defaultFocusEl = danger ? cancelBtn : confirmBtn

    const modal = createModal({
      title,
      children: [body],
      initialFocus: defaultFocusEl,
      onClose: () => settle(false)
    })

    cancelBtn.addEventListener('click', () => {
      settle(false)
      modal.close()
    })
    confirmBtn.addEventListener('click', () => {
      settle(true)
      modal.close()
    })

    // Enter confirms when focus is anywhere inside the dialog, EXCEPT
    // when focus is sitting on the cancel button itself — there, Enter
    // should activate Cancel (native button behaviour), not be
    // hijacked into a confirm.
    modal.element.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return
      if (document.activeElement === cancelBtn) return
      e.preventDefault()
      settle(true)
      modal.close()
    })

    document.body.appendChild(modal.element)
  })
}
