// Ajustes (Settings) view — the one view with real functional UI in
// Stage 1: a working theme selector wired end-to-end through
// window.api.theme.

import { createThemeToggle } from '../components/theme-toggle.js'
import { createAutomationsSection } from '../components/automations-section.js'
import { createGovernorSettingsSection } from '../components/governor-settings-section.js'
import { createFaceLockSettings } from '../components/face-lock-settings.js'
import { createWhatsappSettings } from '../components/whatsapp-settings.js'
import { showToast } from '../components/toast.js'

/**
 * @param {{ themeState: { mode: string, resolved: string }, onThemeSelect: (mode: string) => void }} options
 * @returns {{ element: HTMLElement, themeToggleEl: ReturnType<typeof createThemeToggle> }}
 */
export function renderSettingsView({ themeState, onThemeSelect, onUxChanged, onFaceLockChanged }) {
  const section = document.createElement('section')

  const header = document.createElement('div')
  header.className = 'view-header'
  header.innerHTML = `
    <h1 class="view-header__title">Ajustes</h1>
    <p class="view-header__subtitle">Preferências da aplicação.</p>
  `
  section.appendChild(header)

  // Ajustes por seção: muita informação numa página só confunde.
  // Navegação simples no topo, uma seção por vez, mesma identidade
  // visual e nenhuma função perdida — só organizada.
  const SECTIONS = [
    { id: 'geral', label: 'Geral', hint: 'Aparência e abertura do aplicativo.' },
    { id: 'servidores', label: 'Servidores', hint: 'Religar se cair, automações e memória RAM.' },
    { id: 'bloqueio', label: 'Bloqueio facial', hint: 'Travar o app e destravar pelo rosto ou PIN.' },
    { id: 'boby', label: 'Boby', hint: 'Provedor, chave e comportamento da agente.' },
    { id: 'whatsapp', label: 'WhatsApp', hint: 'Conversar com a Boby e permitir ações pelo zap.' }
  ]
  const nav = document.createElement('nav')
  nav.className = 'settings-nav'
  nav.setAttribute('aria-label', 'Seções dos Ajustes')
  const containers = {}
  const navButtons = {}
  let activeSection = localStorage.getItem('homelab:settingsSection')
  if (!SECTIONS.some((item) => item.id === activeSection)) activeSection = 'geral'
  function showSection(id) {
    activeSection = id
    localStorage.setItem('homelab:settingsSection', id)
    for (const item of SECTIONS) {
      containers[item.id].hidden = item.id !== id
      navButtons[item.id].classList.toggle('settings-nav__btn--active', item.id === id)
      navButtons[item.id].setAttribute('aria-current', item.id === id ? 'true' : 'false')
    }
  }
  for (const item of SECTIONS) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'settings-nav__btn'
    btn.textContent = item.label
    btn.addEventListener('click', () => showSection(item.id))
    nav.appendChild(btn)
    navButtons[item.id] = btn
    const wrap = document.createElement('div')
    wrap.className = 'settings-section'
    wrap.dataset.section = item.id
    const head = document.createElement('div')
    head.className = 'settings-section__head'
    head.innerHTML = `<h2 class="settings-section__title"></h2><p class="settings-section__hint"></p>`
    head.querySelector('.settings-section__title').textContent = item.label
    head.querySelector('.settings-section__hint').textContent = item.hint
    wrap.appendChild(head)
    containers[item.id] = wrap
  }
  section.appendChild(nav)
  for (const item of SECTIONS) section.appendChild(containers[item.id])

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

  containers.geral.appendChild(card)

  // UX simples: religar sozinho (watchdog)
  const uxCard = document.createElement('div')
  uxCard.className = 'card'
  const uxRows = [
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
  containers.servidores.appendChild(uxCard)

  // Automações — right below the autostart toggle on purpose: the
  // `boot` trigger type explicitly depends on "Abrir ao iniciar o
  // sistema" above, so keeping both in the same view/scroll keeps that
  // relationship visible without jumping between pages.
  containers.servidores.appendChild(createAutomationsSection())

  // Gerenciamento de RAM — global governor settings (window.api.projmon.*).
  // Per-project priority/limit/autoManage lives in each project's own
  // Monitor tab; this card only controls the master switch + mode +
  // system-wide threshold that the governor evaluates against.
  containers.servidores.appendChild(createGovernorSettingsSection())

  // Bloqueio facial do app: pessoas, PIN de reserva, inatividade.
  containers.bloqueio.appendChild(createFaceLockSettings({ onStatusChanged: onFaceLockChanged }))

  // Boby: provedor + chave/modelo por provedor. A chave é digitada
  // aqui, vai pro main e nunca volta — a tela só sabe se tem chave
  // salva em cada provedor ou não.
  const agentCard = document.createElement('div')
  agentCard.className = 'card'
  agentCard.innerHTML = `
    <div class="settings-row">
      <div>
        <div class="settings-row__label">Boby</div>
        <div class="settings-row__hint" id="agent-storage-hint">Chat do Boby dentro de cada projeto. A chave de cada provedor fica guardada criptografada neste computador e nunca aparece de novo na tela.</div>
      </div>
      <span class="status-pill" id="agent-key-status">Verificando…</span>
    </div>
    <div class="settings-row">
      <div>
        <div class="settings-row__label">Provedor</div>
        <div class="settings-row__hint">Trocar de provedor não apaga a chave nem o modelo dos outros.</div>
      </div>
      <select id="agent-provider-select" aria-label="Provedor do Boby">
        <option value="deepseek">DeepSeek</option>
        <option value="openai">OpenAI</option>
        <option value="gemini">Gemini</option>
      </select>
    </div>
    <div class="settings-row">
      <div>
        <div class="settings-row__label">Chave da API</div>
        <div class="settings-row__hint" id="agent-key-hint">Salvar vazio remove a chave deste provedor.</div>
      </div>
      <div style="display:flex;gap:var(--space-2)">
        <input type="password" id="agent-key-input" placeholder="Cole a chave…" autocomplete="off" style="min-width:220px" />
        <button type="button" class="btn btn--primary" id="agent-key-save">Salvar chave</button>
      </div>
    </div>
    <div class="settings-row">
      <div>
        <div class="settings-row__label">Modelo</div>
        <div class="settings-row__hint" id="agent-model-hint">Pode editar. Salvar vazio volta pro padrão deste provedor.</div>
      </div>
      <div style="display:flex;gap:var(--space-2)">
        <input type="text" id="agent-model-input" list="agent-model-options" autocomplete="off" spellcheck="false" style="min-width:220px" />
        <datalist id="agent-model-options"></datalist>
        <button type="button" class="btn btn--primary" id="agent-model-save">Salvar modelo</button>
      </div>
    </div>
    <div class="settings-row">
      <div>
        <div class="settings-row__label">Som ao receber mensagem</div>
        <div class="settings-row__hint">Um sonzinho discreto quando o Boby manda mensagem.</div>
      </div>
      <label class="switch"><input type="checkbox" id="agent-sound-input" aria-label="Som do Boby" /><span class="switch__slider"></span></label>
    </div>
    <div class="settings-row">
      <div>
        <div class="settings-row__label">Arquivos da Boby temporários</div>
        <div class="settings-row__hint">Ligado: o script que ela cria é apagado logo depois de rodar. Desligado: fica guardado na pasta dela, fora da árvore do projeto — nos dois casos, nunca dentro do projeto.</div>
      </div>
      <label class="switch"><input type="checkbox" id="agent-scripts-temporary-input" aria-label="Arquivos da Boby temporários" /><span class="switch__slider"></span></label>
    </div>
  `
  containers.boby.appendChild(agentCard)

  // WhatsApp da Boby: QR, método de autorização, pausa/economia.
  containers.whatsapp.appendChild(createWhatsappSettings())

  const keyStatus = agentCard.querySelector('#agent-key-status')
  const storageHint = agentCard.querySelector('#agent-storage-hint')
  const providerSelect = agentCard.querySelector('#agent-provider-select')
  const keyHint = agentCard.querySelector('#agent-key-hint')
  const keyInput = agentCard.querySelector('#agent-key-input')
  const keySave = agentCard.querySelector('#agent-key-save')
  const modelHint = agentCard.querySelector('#agent-model-hint')
  const modelInput = agentCard.querySelector('#agent-model-input')
  const modelOptions = agentCard.querySelector('#agent-model-options')
  const modelSave = agentCard.querySelector('#agent-model-save')
  const soundInput = agentCard.querySelector('#agent-sound-input')
  const scriptsTemporaryInput = agentCard.querySelector('#agent-scripts-temporary-input')
  let agentSettings = null

  function selectedProvider(settings = agentSettings) {
    return settings?.providers?.find((provider) => provider.id === settings.provider) || settings?.providers?.[0]
  }

  function setAgentBusy(busy) {
    providerSelect.disabled = busy
    keySave.disabled = busy
    modelSave.disabled = busy
  }

  function storageNotice(settings, provider) {
    const base = 'Chat do Boby dentro de cada projeto. A chave nunca aparece de novo na tela.'
    if (provider.hasStoredApiKey && !provider.hasApiKey) {
      return `${base} A chave salva da ${provider.label} não pôde ser lida neste computador — salva ela de novo.`
    }
    if (provider.keyStorage === 'local') {
      return `${base} A chave da ${provider.label} está criptografada localmente (AES-256-GCM): a chave-mestra fica fora do banco, em arquivo só do seu usuário (permissão 600). Isso protege o banco sozinho, mas não quem já tem acesso à sua conta e aos seus arquivos.`
    }
    if (provider.keyStorage === 'system') {
      return `${base} A chave da ${provider.label} está guardada no chaveiro do sistema.`
    }
    if (settings.preferredKeyStorage === 'local') {
      return `${base} O chaveiro do sistema não está disponível neste computador, então a chave será criptografada localmente (AES-256-GCM), com a chave-mestra fora do banco em arquivo só do seu usuário (permissão 600). Isso protege o banco sozinho, mas não quem já tem acesso à sua conta e aos seus arquivos.`
    }
    return `${base} A chave de cada provedor fica guardada no chaveiro do sistema.`
  }

  function renderAgentSettings(settings, { preserveModelInput = false } = {}) {
    agentSettings = settings
    const provider = selectedProvider(settings)
    if (!provider) return
    providerSelect.value = provider.id
    storageHint.textContent = storageNotice(settings, provider)
    keyStatus.textContent = provider.hasApiKey
      ? `Chave da ${provider.label} salva${provider.keyStorage === 'local' ? ' (criptografia local)' : ' (chaveiro do sistema)'}`
      : provider.hasStoredApiKey
        ? `Chave da ${provider.label} ilegível — salva de novo`
        : `Sem chave da ${provider.label}`
    keyHint.textContent = `${provider.keyHint} Salvar vazio remove a chave da ${provider.label}.`
    modelHint.textContent = `Padrão da ${provider.label}: ${provider.defaultModel}. Pode editar; salvar vazio volta pro padrão.`
    if (!preserveModelInput) modelInput.value = provider.model
    modelOptions.replaceChildren(...provider.models.map((model) => {
      const option = document.createElement('option')
      option.value = model
      return option
    }))
    soundInput.checked = settings.soundEnabled !== false
    scriptsTemporaryInput.checked = settings.scriptsTemporary === true
  }
  window.api.agent.getSettings().then(renderAgentSettings).catch(() => {
    keyStatus.textContent = 'Indisponível'
  })
  providerSelect.addEventListener('change', async () => {
    const previous = agentSettings?.provider
    setAgentBusy(true)
    try {
      const settings = await window.api.agent.setProvider(providerSelect.value)
      keyInput.value = ''
      renderAgentSettings(settings)
      const provider = selectedProvider(settings)
      showToast({
        title: 'Provedor atualizado',
        text: provider.hasApiKey
          ? `Agora o Boby usa ${provider.label} (${provider.model}).`
          : `Agora o Boby usa ${provider.label}. Falta salvar a chave dele.`,
        variant: 'info'
      })
    } catch (err) {
      if (previous) providerSelect.value = previous
      showToast({ title: 'Não consegui trocar o provedor', text: err?.message || 'Tenta de novo.', variant: 'warn' })
    } finally {
      setAgentBusy(false)
    }
  })
  keySave.addEventListener('click', async () => {
    const provider = selectedProvider()
    if (!provider) return
    setAgentBusy(true)
    try {
      const settings = await window.api.agent.setApiKey(provider.id, keyInput.value)
      keyInput.value = ''
      renderAgentSettings(settings, { preserveModelInput: true })
      const saved = settings.providers.find((item) => item.id === provider.id)
      showToast({
        title: saved?.hasApiKey ? 'Chave salva' : 'Chave removida',
        text: saved?.hasApiKey
          ? saved.keyStorage === 'local'
            ? `O Boby já pode conversar usando ${provider.label}. Sem chaveiro do sistema aqui, a chave ficou criptografada localmente, com a chave-mestra fora do banco (permissão 600).`
            : `O Boby já pode conversar usando ${provider.label}. A chave ficou no chaveiro do sistema.`
          : `Chave da ${provider.label} removida. As dos outros provedores continuam salvas.`,
        variant: 'info'
      })
    } catch (err) {
      showToast({ title: 'Não consegui salvar a chave', text: err?.message || 'Tenta de novo.', variant: 'warn' })
    } finally {
      setAgentBusy(false)
    }
  })
  async function saveModel() {
    const provider = selectedProvider()
    if (!provider) return
    setAgentBusy(true)
    try {
      const settings = await window.api.agent.setModel(provider.id, modelInput.value)
      renderAgentSettings(settings)
      const saved = settings.providers.find((item) => item.id === provider.id)
      showToast({
        title: 'Modelo atualizado',
        text: `Agora o Boby usa ${saved?.model || modelInput.value} na ${provider.label}.`,
        variant: 'info'
      })
    } catch (err) {
      showToast({ title: 'Não consegui trocar o modelo', text: err?.message || 'Tenta de novo.', variant: 'warn' })
    } finally {
      setAgentBusy(false)
    }
  }
  modelSave.addEventListener('click', saveModel)
  modelInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') saveModel()
  })
  scriptsTemporaryInput.addEventListener('change', async () => {
    try {
      renderAgentSettings(await window.api.agent.setScriptsTemporary(scriptsTemporaryInput.checked), { preserveModelInput: true })
      showToast({
        title: scriptsTemporaryInput.checked ? 'Arquivos da Boby temporários' : 'Arquivos da Boby mantidos',
        text: scriptsTemporaryInput.checked
          ? 'O script dela é apagado logo depois de rodar.'
          : 'O script dela fica guardado na pasta dela, fora do projeto.',
        variant: 'info'
      })
    } catch {
      scriptsTemporaryInput.checked = !scriptsTemporaryInput.checked
    }
  })
  soundInput.addEventListener('change', async () => {
    try {
      renderAgentSettings(await window.api.agent.setSound(soundInput.checked), { preserveModelInput: true })
    } catch {
      soundInput.checked = !soundInput.checked
    }
  })

  showSection(activeSection)
  return { element: section, themeToggleEl }
}
