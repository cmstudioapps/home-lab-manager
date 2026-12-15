// "Gerenciamento de RAM" card — global RAM governor settings, shown in
// Ajustes (settings-view.js). Controls the master switch, the
// auto/ask mode choice, and the system memory threshold the governor
// evaluates against. Per-project priority/limit/autoManage settings
// live in each project's own Monitor tab (project-detail-view.js) —
// this card never touches those.
//
// Persists via window.api.projmon.setGovernorSettings, loads via
// getGovernorSettings. Mirrors the load/edit/save pattern already used
// by the autostart toggle in settings-view.js and the per-project RAM
// settings form in project-detail-view.js.

import { icon } from '../icons/icons.js'
import { showToast } from './toast.js'

const MODE_OPTIONS = [
  {
    value: 'auto',
    label: 'Encerrar automaticamente por prioridade',
    hint: 'Sem perguntar: ao faltar memória, encerra primeiro o projeto marcado como de menor prioridade entre os que têm "gerenciar automaticamente" ligado.'
  },
  {
    value: 'ask',
    label: 'Pedir permissão antes de encerrar',
    hint: 'Mais seguro: mostra uma janela com o projeto sugerido e só encerra se você confirmar.'
  }
]

export function createGovernorSettingsSection() {
  const card = document.createElement('div')
  card.className = 'card'

  card.innerHTML = `
    <div class="section-title-row">
      <div>
        <div class="section-title">Gerenciamento de RAM</div>
        <div class="section-hint">
          Libera memória encerrando projetos deste app quando o sistema
          fica sob pressão. Nunca mexe em outros programas do seu computador.
        </div>
      </div>
    </div>
    <div class="governor-scope-note">
      ${icon('alertTriangle')}
      <span>
        Só projetos executados por este app e com "gerenciar automaticamente"
        ligado (na aba Monitor de cada projeto) podem ser encerrados pelo
        governador — todo o resto do sistema fica fora do alcance dele.
      </span>
    </div>
  `

  // -- Master switch -----------------------------------------------------
  const enabledRow = document.createElement('div')
  enabledRow.className = 'settings-row'
  enabledRow.innerHTML = `
    <div>
      <div class="settings-row__label">Ativar governador de RAM</div>
      <div class="settings-row__hint">Desligado por padrão — nada é encerrado automaticamente até você ligar isto.</div>
    </div>
  `
  const enabledToggle = document.createElement('label')
  enabledToggle.className = 'switch'
  const enabledInput = document.createElement('input')
  enabledInput.type = 'checkbox'
  enabledInput.setAttribute('aria-label', 'Ativar governador de RAM')
  enabledToggle.appendChild(enabledInput)
  const enabledSlider = document.createElement('span')
  enabledSlider.className = 'switch__slider'
  enabledToggle.appendChild(enabledSlider)
  enabledRow.appendChild(enabledToggle)
  card.appendChild(enabledRow)

  // -- Mode choice ---------------------------------------------------------
  const modeRow = document.createElement('div')
  modeRow.className = 'settings-row'
  modeRow.style.flexDirection = 'column'
  modeRow.style.alignItems = 'stretch'
  modeRow.innerHTML = `
    <div style="margin-bottom:var(--space-2)">
      <div class="settings-row__label">Quando a memória estiver sob pressão</div>
    </div>
  `
  const modeGroup = document.createElement('div')
  modeGroup.className = 'choice-group'
  modeGroup.setAttribute('role', 'radiogroup')
  const modeButtons = MODE_OPTIONS.map((opt) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'choice-option'
    btn.dataset.value = opt.value
    btn.innerHTML = `
      <span class="choice-option__radio"></span>
      <span class="choice-option__body">
        <span class="choice-option__label">${opt.label}</span>
        <span class="choice-option__hint">${opt.hint}</span>
      </span>
    `
    modeGroup.appendChild(btn)
    return btn
  })
  modeRow.appendChild(modeGroup)
  card.appendChild(modeRow)

  let currentMode = 'ask'
  function syncModeSelection() {
    for (const btn of modeButtons) {
      btn.classList.toggle('is-selected', btn.dataset.value === currentMode)
    }
  }
  for (const btn of modeButtons) {
    btn.addEventListener('click', () => {
      currentMode = btn.dataset.value
      syncModeSelection()
    })
  }

  // -- Memory threshold ------------------------------------------------
  const thresholdRow = document.createElement('div')
  thresholdRow.className = 'settings-row'
  thresholdRow.innerHTML = `
    <div>
      <div class="settings-row__label">Limite de memória do sistema</div>
      <div class="settings-row__hint">Acima dessa porcentagem de RAM usada no computador, o governador age (de acordo com o modo escolhido acima).</div>
    </div>
  `
  const thresholdControls = document.createElement('div')
  thresholdControls.style.display = 'flex'
  thresholdControls.style.alignItems = 'center'
  thresholdControls.style.gap = 'var(--space-3)'

  const thresholdSlider = document.createElement('input')
  thresholdSlider.type = 'range'
  thresholdSlider.min = '50'
  thresholdSlider.max = '99'
  thresholdSlider.step = '1'
  thresholdSlider.style.width = '160px'

  const thresholdValue = document.createElement('span')
  thresholdValue.className = 'field__hint'
  thresholdValue.style.minWidth = '42px'
  thresholdValue.style.textAlign = 'right'

  thresholdSlider.addEventListener('input', () => {
    thresholdValue.textContent = `${thresholdSlider.value}%`
  })

  thresholdControls.appendChild(thresholdSlider)
  thresholdControls.appendChild(thresholdValue)
  thresholdRow.appendChild(thresholdControls)
  card.appendChild(thresholdRow)

  // -- Advanced: poll interval (kept small/tucked away) -----------------
  const pollRow = document.createElement('div')
  pollRow.className = 'settings-row'
  pollRow.innerHTML = `
    <div>
      <div class="settings-row__label">Intervalo de verificação (avançado)</div>
      <div class="settings-row__hint">De quanto em quanto tempo o governador reavalia a memória, em milissegundos. O padrão funciona bem para a maioria dos casos.</div>
    </div>
  `
  const pollInput = document.createElement('input')
  pollInput.type = 'number'
  pollInput.min = '500'
  pollInput.max = '60000'
  pollInput.step = '500'
  pollInput.className = 'field__input'
  pollInput.style.maxWidth = '120px'
  pollRow.appendChild(pollInput)
  card.appendChild(pollRow)

  // -- Save row ------------------------------------------------------------
  const saveRow = document.createElement('div')
  saveRow.className = 'settings-row'
  const saveBtn = document.createElement('button')
  saveBtn.type = 'button'
  saveBtn.className = 'btn btn--primary'
  saveBtn.textContent = 'Salvar'
  const saveNote = document.createElement('span')
  saveNote.className = 'settings-row__hint'
  saveRow.appendChild(saveBtn)
  saveRow.appendChild(saveNote)
  card.appendChild(saveRow)

  async function load() {
    try {
      const settings = await window.api.projmon.getGovernorSettings()
      enabledInput.checked = settings.enabled
      currentMode = settings.mode
      syncModeSelection()
      thresholdSlider.value = String(settings.memThresholdPercent)
      thresholdValue.textContent = `${settings.memThresholdPercent}%`
      pollInput.value = String(settings.pollMs)
    } catch (err) {
      console.error('projmon:getGovernorSettings failed', err)
      saveNote.textContent = 'Falha ao carregar configurações do governador.'
      saveNote.className = 'settings-row__hint settings-row__hint--error'
    }
  }

  saveBtn.addEventListener('click', async () => {
    const memThresholdPercent = Number(thresholdSlider.value)
    const pollMs = Number.parseInt(pollInput.value, 10)
    if (!Number.isInteger(pollMs) || pollMs < 500 || pollMs > 60000) {
      saveNote.textContent = 'Intervalo inválido — use um valor entre 500 e 60000 ms.'
      saveNote.className = 'settings-row__hint settings-row__hint--error'
      return
    }
    saveBtn.disabled = true
    saveNote.textContent = 'Salvando…'
    saveNote.className = 'settings-row__hint'
    try {
      const updated = await window.api.projmon.setGovernorSettings({
        enabled: enabledInput.checked,
        mode: currentMode,
        memThresholdPercent,
        pollMs
      })
      enabledInput.checked = updated.enabled
      currentMode = updated.mode
      syncModeSelection()
      thresholdSlider.value = String(updated.memThresholdPercent)
      thresholdValue.textContent = `${updated.memThresholdPercent}%`
      pollInput.value = String(updated.pollMs)
      saveNote.textContent = 'Salvo.'
      saveNote.className = 'settings-row__hint settings-row__hint--success'
      showToast({
        title: 'Configuração de RAM salva',
        text: updated.enabled ? 'Governador ativo.' : 'Governador desativado.',
        variant: 'info'
      })
    } catch (err) {
      console.error('projmon:setGovernorSettings failed', err)
      saveNote.textContent = `Falha ao salvar: ${err.message}`
      saveNote.className = 'settings-row__hint settings-row__hint--error'
      showToast({ title: 'Falha ao salvar configuração de RAM', text: err?.message, variant: 'warn' })
    } finally {
      saveBtn.disabled = false
    }
  })

  load()

  return card
}
