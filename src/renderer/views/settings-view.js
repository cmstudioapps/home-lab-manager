// Ajustes (Settings) view — the one view with real functional UI in
// Stage 1: a working theme selector wired end-to-end through
// window.api.theme.

import { createThemeToggle } from '../components/theme-toggle.js'
import { createAutomationsSection } from '../components/automations-section.js'
import { createGovernorSettingsSection } from '../components/governor-settings-section.js'
import { showToast } from '../components/toast.js'

/**
 * @param {{ themeState: { mode: string, resolved: string }, onThemeSelect: (mode: string) => void }} options
 * @returns {{ element: HTMLElement, themeToggleEl: ReturnType<typeof createThemeToggle> }}
 */
export function renderSettingsView({ themeState, onThemeSelect, onUxChanged }) {
  const section = document.createElement('section')

  const header = document.createElement('div')
  header.className = 'view-header'
  header.innerHTML = `
    <h1 class="view-header__title">Ajustes</h1>
    <p class="view-header__subtitle">Preferências da aplicação.</p>
  `
  section.appendChild(header)

  const card = document.createElement('div')
  card.className = 'card'

  const row = document.createElement('div')
  row.className = 'settings-row'

  const labelWrap = document.createElement('div')
  labelWrap.innerHTML = `
    <div class="settings-row__label">Aparência</div>
    <div class="settings-row__hint">Escolha entre tema claro, escuro, ou siga o sistema operacional.</div>
  `

  const themeToggleEl = createThemeToggle({
    currentMode: themeState.mode,
    onSelect: onThemeSelect
  })

  row.appendChild(labelWrap)
  row.appendChild(themeToggleEl)
  card.appendChild(row)

  const autostartRow = document.createElement('div')
  autostartRow.className = 'settings-row'

  const autostartLabelWrap = document.createElement('div')
  autostartLabelWrap.innerHTML = `
    <div class="settings-row__label">Abrir ao iniciar o sistema</div>
    <div class="settings-row__hint">O aplicativo abre sozinho quando você faz login no computador. Necessário para automações do tipo "Ao ligar o computador".</div>
  `
  autostartRow.appendChild(autostartLabelWrap)

  const autostartToggle = document.createElement('label')
  autostartToggle.className = 'switch'
  const autostartInput = document.createElement('input')
  autostartInput.type = 'checkbox'
  autostartInput.disabled = true
  autostartInput.setAttribute('aria-label', 'Abrir ao iniciar o sistema')
  autostartToggle.appendChild(autostartInput)
  const autostartSlider = document.createElement('span')
  autostartSlider.className = 'switch__slider'
  autostartToggle.appendChild(autostartSlider)
  autostartRow.appendChild(autostartToggle)

  card.appendChild(autostartRow)

  window.api.app
    .getLoginItem()
    .then(({ openAtLogin }) => {
      autostartInput.checked = openAtLogin
      autostartInput.disabled = false
    })
    .catch((err) => {
      console.error('app:getLoginItem failed', err)
      autostartInput.disabled = false
    })

  autostartInput.addEventListener('change', async () => {
    const desired = autostartInput.checked
    autostartInput.disabled = true
    try {
      const result = await window.api.app.setLoginItem(desired)
      autostartInput.checked = result.openAtLogin
      showToast({
        title: result.openAtLogin ? 'Abertura no login ativada' : 'Abertura no login desativada',
        text: result.openAtLogin
          ? 'O app vai abrir sozinho no próximo login.'
          : 'O app não abrirá mais sozinho ao ligar o computador.',
        variant: 'info'
      })
    } catch (err) {
      console.error('app:setLoginItem failed', err)
      autostartInput.checked = !desired
      showToast({
        title: 'Não foi possível alterar essa opção',
        text: err?.message || 'Tente novamente em instantes.',
        variant: 'warn'
      })
    } finally {
      autostartInput.disabled = false
    }
  })

  const statusRow = document.createElement('div')
  statusRow.className = 'settings-row'
  statusRow.innerHTML = `
    <div>
      <div class="settings-row__label">Status da aplicação</div>
      <div class="settings-row__hint">Resolução atual: <strong id="theme-resolved-label">${themeState.resolved}</strong></div>
    </div>
    <span class="status-pill"><span class="status-pill__dot"></span>Conectado ao processo principal</span>
  `
  card.appendChild(statusRow)

  section.appendChild(card)

  // UX simples: modo avançado + religar sozinho (watchdog)
  const uxCard = document.createElement('div')
  uxCard.className = 'card'
  const uxRows = [
    {
      key: 'advancedMode',
      label: 'Modo avançado',
      hint: 'Mostra Terminal, Bancos de dados e Arquivos JSON. Desligado, a tela fica só com projetos, comandos e logs.'
    },
    {
      key: 'watchdogEnabled',
      label: 'Religar sozinho se cair',
      hint: 'Se um servidor cair sozinho, o Home Lab tenta religar (3 tentativas) e avisa você.'
    }
  ]
  const uxInputs = {}
  for (const { key, label, hint } of uxRows) {
    const r = document.createElement('div')
    r.className = 'settings-row'
    const lw = document.createElement('div')
    lw.innerHTML = `<div class="settings-row__label">${label}</div><div class="settings-row__hint">${hint}</div>`
    r.appendChild(lw)
    const toggle = document.createElement('label')
    toggle.className = 'switch'
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.disabled = true
    input.setAttribute('aria-label', label)
    toggle.appendChild(input)
    const slider = document.createElement('span')
    slider.className = 'switch__slider'
    toggle.appendChild(slider)
    r.appendChild(toggle)
    uxCard.appendChild(r)
    uxInputs[key] = input
    input.addEventListener('change', async () => {
      input.disabled = true
      try {
        const ux = await window.api.ux.set({ [key]: input.checked })
        input.checked = ux[key]
        onUxChanged?.(ux)
      } catch (err) {
        input.checked = !input.checked
        showToast({ title: 'Não foi possível alterar essa opção', text: err?.message || 'Tente novamente.', variant: 'warn' })
      } finally {
        input.disabled = false
      }
    })
  }
  window.api.ux.get().then((ux) => {
    for (const { key } of uxRows) {
      uxInputs[key].checked = ux[key]
      uxInputs[key].disabled = false
    }
  }).catch(() => {
    for (const { key } of uxRows) uxInputs[key].disabled = false
  })
  section.appendChild(uxCard)

  // Automações — right below the autostart toggle on purpose: the
  // `boot` trigger type explicitly depends on "Abrir ao iniciar o
  // sistema" above, so keeping both in the same view/scroll keeps that
  // relationship visible without jumping between pages.
  section.appendChild(createAutomationsSection())

  // Gerenciamento de RAM — global governor settings (window.api.projmon.*).
  // Per-project priority/limit/autoManage lives in each project's own
  // Monitor tab; this card only controls the master switch + mode +
  // system-wide threshold that the governor evaluates against.
  section.appendChild(createGovernorSettingsSection())

  return { element: section, themeToggleEl }
}
