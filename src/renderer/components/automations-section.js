// "Automações" section — Stage 6.5.
//
// Lets the user tie a TRIGGER (app-launch / boot / schedule) to an
// ACTION target (an existing project_commands row or actions row) with
// no code — just toggles and a small form. Mirrors components/
// actions-section.js's structure (list + inline add/edit form), but
// every "run" here is dispatched by the main-process scheduler, not by
// a button click — this section only manages the configuration and
// surfaces last-run feedback via `automations:event`.
//
// Mounted from views/settings-view.js, right below the existing
// "Abrir ao iniciar o sistema" toggle — the `boot` trigger explicitly
// depends on that setting (see the inline notice below) so keeping
// them in the same view is intentional, not just a placement choice.

import { icon } from '../icons/icons.js'
import { createButton } from './button.js'
import { showToast } from './toast.js'

const TRIGGER_LABEL = {
  'app-launch': 'Ao iniciar o app',
  boot: 'Ao ligar o computador',
  schedule: 'Agendado'
}

// Same re-render-wholesale constraint as actions-section.js: tear down
// the previous subscription before creating a new one so views don't
// stack up `automations:event` listeners across remounts.
let unsubscribePrevious = null

function escapeHtml(value) {
  const div = document.createElement('div')
  div.textContent = value ?? ''
  return div.innerHTML
}

function createField({ label, hint }) {
  const wrap = document.createElement('div')
  wrap.className = 'field'
  const labelEl = document.createElement('label')
  labelEl.className = 'field__label'
  labelEl.textContent = label
  wrap.appendChild(labelEl)
  if (hint) {
    const hintEl = document.createElement('div')
    hintEl.className = 'field__hint'
    hintEl.textContent = hint
    wrap.appendChild(hintEl)
  }
  return wrap
}

function triggerSummary(automation) {
  if (automation.triggerType === 'app-launch') return TRIGGER_LABEL['app-launch']
  if (automation.triggerType === 'boot') return TRIGGER_LABEL.boot
  if (automation.scheduleKind === 'interval') return `A cada ${automation.intervalMinutes} min`
  if (automation.scheduleKind === 'daily') return `Diariamente às ${automation.dailyTime}`
  return TRIGGER_LABEL.schedule
}

function formatLastRun(iso) {
  if (!iso) return 'Nunca executado'
  try {
    const date = new Date(iso)
    return `Última execução: ${date.toLocaleString('pt-BR')}`
  } catch {
    return `Última execução: ${iso}`
  }
}

/**
 * @param {{ onLoginItemHint?: () => Promise<boolean> }} [options]
 *   `onLoginItemHint`, if provided, is called once to check whether
 *   open-at-login is currently enabled, so the `boot` dependency notice
 *   can render accurately without this section re-implementing that
 *   IPC call itself.
 * @returns {HTMLElement}
 */
export function createAutomationsSection() {
  if (unsubscribePrevious) {
    unsubscribePrevious()
    unsubscribePrevious = null
  }

  const card = document.createElement('div')
  card.className = 'card'

  const titleRow = document.createElement('div')
  titleRow.className = 'section-title-row'
  titleRow.innerHTML = `
    <div>
      <div class="section-title">Automações</div>
      <div class="section-hint">Dispare comandos e ações automaticamente, sem escrever código.</div>
    </div>
  `
  card.appendChild(titleRow)

  const intro = document.createElement('div')
  intro.className = 'flow-steps'
  intro.innerHTML = `
    <span class="flow-steps__step">${icon('clock')} Gatilho (quando)</span>
    <span class="flow-steps__arrow">→</span>
    <span class="flow-steps__step">${icon('bolt')} Ação (o quê)</span>
  `
  card.appendChild(intro)

  const noticeHost = document.createElement('div')
  card.appendChild(noticeHost)

  const formHost = document.createElement('div')
  card.appendChild(formHost)

  const listHost = document.createElement('div')
  listHost.style.marginTop = 'var(--space-4)'
  card.appendChild(listHost)

  let automations = []
  let targets = { commands: [], actions: [] }
  let loginItemEnabled = null

  async function refreshLoginItemNotice() {
    try {
      const { openAtLogin } = await window.api.app.getLoginItem()
      loginItemEnabled = openAtLogin
    } catch (err) {
      console.error('app:getLoginItem failed', err)
      loginItemEnabled = null
    }
    renderNotice()
  }

  function renderNotice() {
    noticeHost.replaceChildren()
    const hasBootAutomation = automations.some((a) => a.triggerType === 'boot')
    if (!hasBootAutomation || loginItemEnabled !== false) return

    const notice = document.createElement('div')
    notice.className = 'notice'

    const iconWrap = document.createElement('span')
    iconWrap.className = 'notice__icon'
    iconWrap.innerHTML = icon('alertTriangle')
    notice.appendChild(iconWrap)

    const body = document.createElement('div')
    body.className = 'notice__body'
    const text = document.createElement('div')
    text.className = 'notice__text'
    text.textContent =
      '"Ao ligar o computador" só funciona se o app abrir automaticamente no login — isso ainda não está ativado.'
    body.appendChild(text)

    const enableBtn = createButton({ label: 'Ativar abertura no login', variant: 'primary' })
    enableBtn.addEventListener('click', async () => {
      enableBtn.disabled = true
      try {
        const result = await window.api.app.setLoginItem(true)
        loginItemEnabled = result.openAtLogin
        renderNotice()
        showToast({ title: 'Abertura no login ativada', text: 'Automações "ao ligar o computador" agora podem disparar.', variant: 'info' })
      } catch (err) {
        console.error('app:setLoginItem failed', err)
        showToast({ title: 'Falha ao ativar abertura no login', text: err?.message, variant: 'warn' })
      } finally {
        enableBtn.disabled = false
      }
    })
    body.appendChild(enableBtn)

    notice.appendChild(body)
    noticeHost.appendChild(notice)
  }

  let unsubscribeEvents = null
  function wireEvents() {
    if (unsubscribeEvents) return
    unsubscribeEvents = window.api.automations.onEvent((payload) => {
      if (!payload || typeof payload.automationId !== 'number') return
      refresh()
    })
    unsubscribePrevious = unsubscribeEvents
  }

  async function refresh() {
    try {
      automations = await window.api.automations.list()
    } catch (err) {
      console.error('automations:list failed', err)
      automations = []
    }
    try {
      targets = await window.api.automations.listTargets()
    } catch (err) {
      console.error('automations:listTargets failed', err)
      targets = { commands: [], actions: [] }
    }
    wireEvents()
    renderNotice()
    renderList()
  }

  function renderList() {
    listHost.replaceChildren()

    if (automations.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'automations-empty'
      empty.innerHTML = `
        <span class="automations-empty__icon">${icon('bolt')}</span>
        <div class="automations-empty__title">Nenhuma automação ainda</div>
        <div class="automations-empty__hint">
          Como funciona: escolha um gatilho (ex: ao iniciar o app) e uma ação
          já cadastrada em algum projeto (um comando ou uma ação) — use o
          formulário abaixo para criar a primeira.
        </div>
      `
      listHost.appendChild(empty)
      return
    }

    for (const automation of automations) {
      listHost.appendChild(renderRow(automation))
    }
  }

  function targetLabel(automation) {
    const pool = automation.targetType === 'command' ? targets.commands : targets.actions
    const target = pool.find((t) => t.targetId === automation.targetId)
    if (!target) return '(alvo removido)'
    const scope = target.projectName ? `${target.projectName} · ` : automation.targetType === 'action' ? 'Global · ' : ''
    return `${scope}${target.label}`
  }

  function renderRow(automation) {
    const row = document.createElement('div')
    row.className = 'automation-row'
    row.dataset.automationId = String(automation.id)

    const toggleWrap = document.createElement('label')
    toggleWrap.className = 'switch'
    toggleWrap.style.marginTop = '2px'
    const toggleInput = document.createElement('input')
    toggleInput.type = 'checkbox'
    toggleInput.checked = automation.enabled
    toggleInput.setAttribute('aria-label', `Ativar automação ${automation.name}`)
    toggleWrap.appendChild(toggleInput)
    const toggleSlider = document.createElement('span')
    toggleSlider.className = 'switch__slider'
    toggleWrap.appendChild(toggleSlider)
    toggleInput.addEventListener('change', async () => {
      const desired = toggleInput.checked
      toggleInput.disabled = true
      try {
        await window.api.automations.setEnabled(automation.id, desired)
        await refresh()
        showToast({
          title: desired ? 'Automação ativada' : 'Automação desativada',
          text: automation.name,
          variant: 'info'
        })
      } catch (err) {
        console.error('automations:setEnabled failed', err)
        toggleInput.checked = !desired
        showToast({ title: 'Falha ao atualizar automação', text: err?.message, variant: 'warn' })
      } finally {
        toggleInput.disabled = false
      }
    })
    row.appendChild(toggleWrap)

    const main = document.createElement('div')
    main.className = 'automation-row__main'

    const title = document.createElement('div')
    title.className = 'automation-row__title'
    title.innerHTML = `
      <span>${escapeHtml(automation.name)}</span>
      <span class="automation-pill">${automation.triggerType === 'schedule' ? icon('clock') : icon('power')}${escapeHtml(triggerSummary(automation))}</span>
    `
    main.appendChild(title)

    const meta = document.createElement('div')
    meta.className = 'automation-row__meta'
    meta.textContent = `${targetLabel(automation)}  ·  ${formatLastRun(automation.lastRunAt)}`
    main.appendChild(meta)

    if (automation.triggerType === 'boot' && loginItemEnabled === false) {
      const hint = document.createElement('div')
      hint.className = 'automation-row__meta'
      hint.style.color = 'var(--color-danger)'
      hint.textContent = 'Não vai disparar no boot até "abrir ao iniciar o sistema" estar ativado.'
      main.appendChild(hint)
    }

    row.appendChild(main)

    const actionsRow = document.createElement('div')
    actionsRow.className = 'automation-row__actions'

    const runBtn = document.createElement('button')
    runBtn.type = 'button'
    runBtn.className = 'icon-btn'
    runBtn.innerHTML = icon('play')
    runBtn.setAttribute('aria-label', 'Testar agora')
    runBtn.title = 'Testar agora'
    runBtn.addEventListener('click', async () => {
      runBtn.disabled = true
      try {
        await window.api.automations.runNow(automation.id)
        await refresh()
        showToast({ title: 'Automação executada', text: automation.name, variant: 'info' })
      } catch (err) {
        console.error('automations:runNow failed', err)
        showToast({ title: 'Falha ao executar automação', text: err?.message, variant: 'warn' })
      } finally {
        runBtn.disabled = false
      }
    })
    actionsRow.appendChild(runBtn)

    const editBtn = document.createElement('button')
    editBtn.type = 'button'
    editBtn.className = 'icon-btn'
    editBtn.innerHTML = icon('pencil')
    editBtn.setAttribute('aria-label', 'Editar automação')
    editBtn.addEventListener('click', () => openEditForm(automation))
    actionsRow.appendChild(editBtn)

    const deleteBtn = document.createElement('button')
    deleteBtn.type = 'button'
    deleteBtn.className = 'icon-btn icon-btn--danger'
    deleteBtn.innerHTML = icon('trash')
    deleteBtn.setAttribute('aria-label', 'Excluir automação')
    deleteBtn.addEventListener('click', async () => {
      const confirmed = window.confirm(`Excluir a automação "${automation.name}"?`)
      if (!confirmed) return
      try {
        await window.api.automations.delete(automation.id)
        await refresh()
        showToast({ title: 'Automação excluída', text: automation.name, variant: 'info' })
      } catch (err) {
        console.error('automations:delete failed', err)
        showToast({ title: 'Falha ao excluir automação', text: err?.message, variant: 'warn' })
      }
    })
    actionsRow.appendChild(deleteBtn)

    row.appendChild(actionsRow)

    return row
  }

  // ---- add/edit form ----------------------------------------------

  function openEditForm(automation) {
    formHost.replaceChildren(renderForm({ mode: 'edit', initial: automation }))
    formHost.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }

  function buildTargetOptions(select, selectedType, selectedId) {
    select.replaceChildren()

    const commandGroup = document.createElement('optgroup')
    commandGroup.label = 'Comandos de projeto'
    for (const t of targets.commands) {
      const opt = document.createElement('option')
      opt.value = `command:${t.targetId}`
      opt.textContent = `${t.projectName} · ${t.label}`
      commandGroup.appendChild(opt)
    }
    if (commandGroup.children.length > 0) select.appendChild(commandGroup)

    const actionGroup = document.createElement('optgroup')
    actionGroup.label = 'Ações'
    for (const t of targets.actions) {
      const opt = document.createElement('option')
      opt.value = `action:${t.targetId}`
      opt.textContent = t.projectName ? `${t.projectName} · ${t.label}` : `Global · ${t.label}`
      actionGroup.appendChild(opt)
    }
    if (actionGroup.children.length > 0) select.appendChild(actionGroup)

    if (select.children.length === 0) {
      const opt = document.createElement('option')
      opt.value = ''
      opt.textContent = 'Nenhum comando ou ação cadastrado ainda'
      select.appendChild(opt)
      select.disabled = true
    } else {
      select.disabled = false
      const wanted = `${selectedType}:${selectedId}`
      if ([...select.querySelectorAll('option')].some((o) => o.value === wanted)) {
        select.value = wanted
      }
    }
  }

  function renderForm({ mode, initial } = { mode: 'create', initial: {} }) {
    const wrap = document.createElement('div')
    wrap.className = 'card manual-command-form'
    wrap.style.marginTop = 'var(--space-4)'
    wrap.style.background = 'var(--color-bg)'

    const heading = document.createElement('div')
    heading.className = 'section-title'
    heading.style.fontSize = 'var(--text-md)'
    heading.style.marginBottom = 'var(--space-3)'
    heading.textContent = mode === 'create' ? 'Adicionar automação' : `Editar "${initial.name}"`
    wrap.appendChild(heading)

    const fields = document.createElement('div')
    fields.style.display = 'flex'
    fields.style.flexDirection = 'column'
    fields.style.gap = 'var(--space-4)'

    const nameField = createField({ label: 'Nome' })
    const nameInput = document.createElement('input')
    nameInput.type = 'text'
    nameInput.className = 'field__input'
    nameInput.placeholder = 'Ex: Abrir servidor ao iniciar'
    nameInput.value = initial.name ?? ''
    nameField.appendChild(nameInput)
    fields.appendChild(nameField)

    const triggerField = createField({ label: 'Gatilho' })
    const triggerSelect = document.createElement('select')
    triggerSelect.className = 'field__select'
    for (const [value, label] of Object.entries(TRIGGER_LABEL)) {
      const opt = document.createElement('option')
      opt.value = value
      opt.textContent = label
      triggerSelect.appendChild(opt)
    }
    triggerSelect.value = initial.triggerType ?? 'app-launch'
    triggerField.appendChild(triggerSelect)

    const triggerLegend = document.createElement('div')
    triggerLegend.className = 'trigger-legend'
    triggerLegend.innerHTML = `
      <div class="trigger-legend__item"><strong>Ao iniciar o app</strong> dispara toda vez que você abre o app.</div>
      <div class="trigger-legend__item"><strong>Ao ligar o computador</strong> dispara no boot — depende de "Abrir ao iniciar o sistema" estar ativado em Ajustes, senão não roda.</div>
      <div class="trigger-legend__item"><strong>Agendado</strong> dispara em um intervalo (a cada N min) ou diariamente num horário fixo.</div>
    `
    triggerField.appendChild(triggerLegend)
    fields.appendChild(triggerField)

    // Boot dependency notice, shown live as soon as "boot" is selected.
    const bootNotice = document.createElement('div')
    bootNotice.className = 'notice'
    bootNotice.style.display = 'none'
    bootNotice.innerHTML = `
      <span class="notice__icon">${icon('alertTriangle')}</span>
      <div class="notice__body"><div class="notice__text">
        Essa automação só dispara de fato no boot se "abrir ao iniciar o sistema" estiver ativado em Ajustes.
      </div></div>
    `
    fields.appendChild(bootNotice)

    // Schedule sub-fields, shown only when triggerType === 'schedule'.
    const scheduleWrap = document.createElement('div')
    scheduleWrap.style.display = 'none'
    scheduleWrap.style.flexDirection = 'column'
    scheduleWrap.style.gap = 'var(--space-3)'

    const scheduleKindField = createField({ label: 'Tipo de agendamento' })
    const scheduleKindSelect = document.createElement('select')
    scheduleKindSelect.className = 'field__select'
    scheduleKindSelect.innerHTML = `
      <option value="interval">A cada N minutos</option>
      <option value="daily">Diariamente num horário</option>
    `
    scheduleKindSelect.value = initial.scheduleKind ?? 'interval'
    scheduleKindField.appendChild(scheduleKindSelect)
    scheduleWrap.appendChild(scheduleKindField)

    const intervalField = createField({ label: 'Intervalo (minutos)' })
    const intervalInput = document.createElement('input')
    intervalInput.type = 'number'
    intervalInput.min = '1'
    intervalInput.step = '1'
    intervalInput.className = 'field__input'
    intervalInput.placeholder = 'Ex: 30'
    intervalInput.value = initial.intervalMinutes ?? ''
    intervalField.appendChild(intervalInput)
    scheduleWrap.appendChild(intervalField)

    const dailyField = createField({ label: 'Horário (HH:MM)' })
    const dailyInput = document.createElement('input')
    dailyInput.type = 'time'
    dailyInput.className = 'field__input'
    dailyInput.value = initial.dailyTime ?? ''
    dailyField.appendChild(dailyInput)
    scheduleWrap.appendChild(dailyField)

    fields.appendChild(scheduleWrap)

    function updateVisibility() {
      const trig = triggerSelect.value
      bootNotice.style.display = trig === 'boot' && loginItemEnabled === false ? 'flex' : 'none'
      scheduleWrap.style.display = trig === 'schedule' ? 'flex' : 'none'
      if (trig === 'schedule') {
        const kind = scheduleKindSelect.value
        intervalField.style.display = kind === 'interval' ? 'flex' : 'none'
        dailyField.style.display = kind === 'daily' ? 'flex' : 'none'
      }
    }
    triggerSelect.addEventListener('change', updateVisibility)
    scheduleKindSelect.addEventListener('change', updateVisibility)
    updateVisibility()

    const targetField = createField({
      label: 'O que executar',
      hint: 'A ação da automação: um comando ou uma ação já cadastrados em um projeto. Crie um na aba do projeto antes, se a lista estiver vazia.'
    })
    const targetSelect = document.createElement('select')
    targetSelect.className = 'field__select'
    buildTargetOptions(targetSelect, initial.targetType ?? 'command', initial.targetId ?? 0)
    targetField.appendChild(targetSelect)
    fields.appendChild(targetField)

    const errorEl = document.createElement('div')
    errorEl.className = 'field__error'
    errorEl.style.display = 'none'
    fields.appendChild(errorEl)

    const footer = document.createElement('div')
    footer.className = 'modal-footer'
    footer.style.paddingTop = '0'

    if (mode === 'edit') {
      const cancelBtn = createButton({ label: 'Cancelar', variant: 'ghost' })
      cancelBtn.addEventListener('click', () => wrap.remove())
      footer.appendChild(cancelBtn)
    }

    const submitBtn = createButton({
      label: mode === 'create' ? 'Adicionar automação' : 'Salvar alterações',
      variant: 'primary'
    })
    footer.appendChild(submitBtn)
    fields.appendChild(footer)

    wrap.appendChild(fields)

    submitBtn.addEventListener('click', async () => {
      errorEl.style.display = 'none'

      const name = nameInput.value.trim()
      const triggerType = triggerSelect.value
      const targetValue = targetSelect.value

      if (!name) {
        errorEl.textContent = 'Informe um nome para a automação.'
        errorEl.style.display = 'block'
        return
      }
      if (!targetValue) {
        errorEl.textContent = 'Cadastre um comando ou uma ação antes de criar uma automação.'
        errorEl.style.display = 'block'
        return
      }

      const [targetType, targetIdStr] = targetValue.split(':')
      const targetId = Number(targetIdStr)

      const payload = { name, triggerType, targetType, targetId }

      if (triggerType === 'schedule') {
        const scheduleKind = scheduleKindSelect.value
        payload.scheduleKind = scheduleKind
        if (scheduleKind === 'interval') {
          const minutes = Number(intervalInput.value)
          if (!Number.isInteger(minutes) || minutes <= 0) {
            errorEl.textContent = 'Informe um intervalo em minutos (número inteiro positivo).'
            errorEl.style.display = 'block'
            return
          }
          payload.intervalMinutes = minutes
        } else {
          if (!dailyInput.value) {
            errorEl.textContent = 'Informe um horário diário.'
            errorEl.style.display = 'block'
            return
          }
          payload.dailyTime = dailyInput.value
        }
      }

      submitBtn.disabled = true
      try {
        if (mode === 'create') {
          await window.api.automations.create(payload)
          nameInput.value = ''
          triggerSelect.value = 'app-launch'
          intervalInput.value = ''
          dailyInput.value = ''
          updateVisibility()
          showToast({ title: 'Automação criada', text: name, variant: 'info' })
        } else {
          await window.api.automations.update(initial.id, payload)
          wrap.remove()
          showToast({ title: 'Automação atualizada', text: name, variant: 'info' })
        }
        await refresh()
      } catch (err) {
        console.error('automations:create/update failed', err)
        errorEl.textContent = err?.message || 'Falha ao salvar a automação.'
        errorEl.style.display = 'block'
        showToast({ title: 'Falha ao salvar automação', text: err?.message, variant: 'warn' })
      } finally {
        submitBtn.disabled = false
      }
    })

    return wrap
  }

  formHost.appendChild(renderForm({ mode: 'create', initial: {} }))

  refreshLoginItemNotice()
  refresh()

  return card
}
