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
import { confirmAction } from './confirm-dialog.js'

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
  // O form de criar só entra depois que os alvos carregam: renderizado
  // na montagem, o select "O que fazer" nascia vazio (targets ainda
  // era []) e nunca era refeito. Depois da primeira renderização,
  // refresh() não mexe no form — não apaga o que a pessoa digitou.
  let formRendered = false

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
    if (!formRendered) {
      formRendered = true
      formHost.replaceChildren(renderForm({ mode: 'create', initial: {} }))
    }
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
      const confirmed = await confirmAction({
        title: 'Excluir automação',
        message: `Excluir a automação "${automation.name}"?`,
        confirmLabel: 'Excluir',
        danger: true
      })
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
    if (!select) {
      return [
        ...targets.commands.map((t) => ({ value: `command:${t.targetId}`, label: `${t.projectName} · ${t.label}` })),
        ...targets.actions.map((t) => ({ value: `action:${t.targetId}`, label: t.projectName ? `${t.projectName} · ${t.label}` : `Global · ${t.label}` }))
      ]
    }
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

  function renderForm({ mode, initial }) {
    const editing = mode === "edit" ? initial : null
    const wrap = document.createElement("div")
    const form = document.createElement("form")
    form.className = "actions-form"; form.noValidate = true
    const whenField = createField({ label: "Quando", hint: "Quando isso deve rodar sozinho." })
    const whenSelect = document.createElement("select"); whenSelect.className = "field__input"
    for (const [value, label] of [["app-launch","Quando eu abrir o app"],["boot","Quando o computador ligar"],["interval","A cada X minutos"],["daily","Todo dia em um horário"]]) { const o=document.createElement("option"); o.value=value; o.textContent=label; whenSelect.appendChild(o) }
    whenSelect.value = editing ? (editing.triggerType === "schedule" ? editing.scheduleKind : editing.triggerType) : "app-launch"
    whenField.appendChild(whenSelect)
    const bootNote = document.createElement("p"); bootNote.className = "text-muted"
    bootNote.textContent = "Para rodar quando o computador ligar, o app precisa estar configurado para abrir junto com o sistema."
    const intervalField = createField({ label: "A cada quantos minutos?" })
    const intervalInput = document.createElement("input"); intervalInput.className="field__input"; intervalInput.type="number"; intervalInput.min="1"; intervalInput.value = editing && editing.intervalMinutes ? editing.intervalMinutes : 30
    intervalField.appendChild(intervalInput)
    const dailyField = createField({ label: "Todo dia às" })
    const dailyInput = document.createElement("input"); dailyInput.className="field__input"; dailyInput.type="time"; dailyInput.value = editing && editing.dailyTime ? editing.dailyTime : "08:00"
    dailyField.appendChild(dailyInput)
    function syncWhen() { bootNote.hidden = whenSelect.value !== "boot"; intervalField.hidden = whenSelect.value !== "interval"; dailyField.hidden = whenSelect.value !== "daily" }
    whenSelect.addEventListener("change", syncWhen)
    const whatField = createField({ label: "O que fazer" })
    const targetSelect = document.createElement("select"); targetSelect.className = "field__input"
    const ph = document.createElement("option"); ph.value=""; ph.textContent="Escolha um comando ou botão…"; targetSelect.appendChild(ph)
    for (const opt of buildTargetOptions()) { const o=document.createElement("option"); o.value=opt.value; o.textContent=opt.label; targetSelect.appendChild(o) }
    const newOpt = document.createElement("option"); newOpt.value="__new_command__"; newOpt.textContent="+ Novo comando…"; targetSelect.appendChild(newOpt)
    if (editing) targetSelect.value = editing.targetType + ":" + editing.targetId
    whatField.appendChild(targetSelect)
    const newBox = document.createElement("div"); newBox.hidden = true
    const projectField = createField({ label: "Projeto do novo comando" })
    const projectSelect = document.createElement("select"); projectSelect.className="field__input"; projectField.appendChild(projectSelect)
    const cmdField = createField({ label: "Comando", hint: "Um comando direto, ex.: npm start" })
    const cmdInput = document.createElement("input"); cmdInput.className="field__input field__input--mono"; cmdInput.placeholder="npm start"; cmdField.appendChild(cmdInput)
    const cwdField = createField({ label: "Onde executar", hint: "Pasta do projeto segue a origem (produção = cópia isolada). Fora do projeto é pasta fixa." })
    const cwdInput = document.createElement("input"); cwdInput.className="field__input field__input--mono"; cwdField.appendChild(cwdInput)
    newBox.append(projectField, cmdField, cwdField)
    let projects = []
    window.api.projects.list().then((list)=>{ projects=Array.isArray(list)?list:[]; for (const pr of projects){ const o=document.createElement("option"); o.value=pr.id; o.textContent=pr.name; projectSelect.appendChild(o)} if (projects[0]){ cwdInput.value=projects[0].directory||""; cwdInput.placeholder=cwdInput.value } }).catch(()=>{})
    projectSelect.addEventListener("change",()=>{ const pr=projects.find((x)=>String(x.id)===projectSelect.value); if (pr) cwdInput.value=pr.directory||"" })
    targetSelect.addEventListener("change",()=>{ newBox.hidden = targetSelect.value !== "__new_command__" })
    const error = document.createElement("p"); error.className="form-error"; error.hidden=true
  const showError = (message) => { error.textContent = message; error.hidden = false }
    const row = document.createElement("div"); row.className="actions-form__actions"
    const submit = createButton({ label: editing ? "Salvar automação" : "Criar automação", variant:"primary", type:"submit" })
    const cancel = createButton({ label:"Cancelar", variant:"ghost" })
    cancel.addEventListener("click",()=>{ formHost.replaceChildren(renderForm({ mode:"create", initial:null })) })
    row.append(submit, cancel)
    form.append(whenField, bootNote, intervalField, dailyField, whatField, newBox, error, row)
    syncWhen()
    form.addEventListener("submit", async (event)=>{
      event.preventDefault()
      const when = whenSelect.value
      if (when==="interval" && (!Number(intervalInput.value) || Number(intervalInput.value)<1)) { error.textContent="Informe um intervalo válido em minutos (pelo menos 1)."; error.hidden=false; return }
      if (when==="daily" && !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(dailyInput.value)) { error.textContent="Informe um horário válido, ex.: 08:00."; error.hidden=false; return }
      if (!targetSelect.value) { error.textContent="Escolha o que fazer: um comando, um botão ou + Novo comando…"; error.hidden=false; return }
      error.hidden=true; submit.disabled=true
      try {
        let targetType; let targetId; let targetLabel = targetSelect.selectedOptions[0] ? targetSelect.selectedOptions[0].textContent : ""
        if (targetSelect.value==="__new_command__") {
          const commandLine=cmdInput.value.trim(); const cwd=cwdInput.value.trim()
          if (!commandLine) throw new Error("Informe o comando, ex.: npm start")
          if (!cwd) throw new Error("Informe onde executar: a pasta em que o comando roda.")
          if (!projectSelect.value) throw new Error("Cadastre um projeto antes de criar um comando novo aqui.")
          await window.api.commands.addManual(Number(projectSelect.value), { commandLine, cwd })
          const cmds = await window.api.commands.list(Number(projectSelect.value))
          const created = (Array.isArray(cmds)?cmds:[]).filter((c)=>c.label===commandLine).pop()
          if (!created) throw new Error("Comando criado, mas não consegui selecioná-lo. Recarregue e escolha na lista.")
          targetType="command"; targetId=created.id; targetLabel=commandLine
        } else { const parts=targetSelect.value.split(":"); targetType=parts[0]; targetId=Number(parts[1]) }
        const whenLabel = when==="app-launch" ? "quando abrir o app" : when==="boot" ? "quando o computador ligar" : when==="interval" ? "a cada "+intervalInput.value+" min" : "todo dia às "+dailyInput.value
        const derived = targetLabel.replace(/^(Comando|Botão): /,"") + " — " + whenLabel
        const payload = { name: editing && editing.name && !editing.name.includes(" — ") ? editing.name : derived, triggerType: when==="interval"||when==="daily" ? "schedule" : when, scheduleKind: when==="interval"||when==="daily" ? when : null, intervalMinutes: when==="interval" ? Number(intervalInput.value) : null, dailyTime: when==="daily" ? dailyInput.value : null, targetType, targetId }
        if (editing) await window.api.automations.update(editing.id, payload); else await window.api.automations.create(payload)
      showToast({ title: "Automação criada", text: payload.name })
        await refresh(); formHost.replaceChildren(renderForm({ mode:"create", initial:null }))
      } catch (err) {
        const raw = String(err?.message ?? err).replace(/^Error invoking remote method [^:]+: Error: /, "")
        showError(raw.includes("is not a function") ? "Não foi possível salvar: função interna indisponível nesta versão do app. Atualize o app e tente de novo." : raw)
      } finally { submit.disabled=false }
    })
    wrap.appendChild(form); return wrap
  }

  // Form de criar entra no primeiro refresh(), já com os alvos —
  // ver formRendered acima.
  refreshLoginItemNotice()
  refresh()

  return card
}
