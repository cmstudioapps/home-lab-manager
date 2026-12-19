// "Internet" card inside a project — plain language only.
// No jargon on screen: the user reads "Colocar no ar na internet",
// "Seu servidor está no ar neste endereço", errors with reason + what
// to do. Technical terms live only inside "Detalhes técnicos".
// Configuration is individual per project; first time is a guided
// setup with simple questions, after that it is one click, forever.

import { createButton } from './button.js'
import { createModal } from './modal.js'
import { showToast } from './toast.js'

function esc(value) {
  const div = document.createElement('div')
  div.textContent = value ?? ''
  return div.innerHTML
}

export function createTunnelSection({ project }) {
  const card = document.createElement('div')
  card.className = 'card'
  let state = null
  let busy = false

  function sentence() {
    if (!state) return 'Carregando…'
    if (state.status === 'online') return `Seu servidor está no ar neste endereço: ${state.url}`
    if (state.status === 'starting') return 'Colocando no ar…'
    if (state.status === 'error') return state.error || 'Não consegui colocar no ar. Tente de novo.'
    if (!state.configured) return 'Este projeto ainda não está na internet. Coloque no ar e qualquer pessoa com o endereço consegue entrar.'
    return state.mode === 'domain'
      ? `Fora do ar na internet. Quando colocar no ar, o endereço será ${state.domain}.`
      : 'Fora do ar na internet. O endereço temporário aparece aqui quando estiver no ar — ele muda quando você tirar do ar.'
  }

  function render() {
    card.replaceChildren()
    const titleRow = document.createElement('div')
    titleRow.className = 'section-title-row'
    titleRow.innerHTML = `<div><div class="section-title">Internet</div>
      <div class="section-hint">${esc(sentence())}</div></div>`
    card.appendChild(titleRow)

    const row = document.createElement('div')
    row.style.display = 'flex'
    row.style.gap = 'var(--space-2)'
    row.style.flexWrap = 'wrap'
    row.style.marginTop = 'var(--space-3)'

    if (state?.status === 'online' || state?.status === 'starting') {
      const stopBtn = createButton({ label: 'Tirar da internet', variant: 'secondary', disabled: busy })
      stopBtn.addEventListener('click', async () => {
        busy = true; render()
        try { state = await window.api.tunnel.stop(project.id) }
        catch (err) { showToast({ title: 'Não consegui tirar da internet', text: err.message, variant: 'warn' }) }
        busy = false; render()
      })
      row.appendChild(stopBtn)
      if (state.url) {
        const copyBtn = createButton({ label: 'Copiar endereço', variant: 'ghost' })
        copyBtn.addEventListener('click', async () => {
          await navigator.clipboard.writeText(state.url)
          showToast({ title: 'Endereço copiado', text: state.url })
        })
        row.appendChild(copyBtn)
      }
    } else {
      const startBtn = createButton({
        label: state?.configured ? 'Colocar no ar na internet' : 'Colocar no ar na internet…',
        variant: 'primary',
        disabled: busy || !state
      })
      startBtn.addEventListener('click', onStartClick)
      row.appendChild(startBtn)
    }

    if (state?.configured) {
      const settingsBtn = createButton({ label: 'Ajustes', variant: 'ghost', disabled: busy })
      settingsBtn.addEventListener('click', () => openSetup())
      row.appendChild(settingsBtn)
    }
    card.appendChild(row)

    if (state?.status === 'online') {
      const note = document.createElement('div')
      note.className = 'section-hint'
      note.style.marginTop = 'var(--space-2)'
      note.textContent = state.mode === 'domain'
        ? 'Tirar da internet não desliga o servidor: ele continua rodando neste computador.'
        : 'Este endereço é temporário: muda quando você tirar do ar. Tirar da internet não desliga o servidor.'
      card.appendChild(note)
    }

    const details = document.createElement('details')
    details.style.marginTop = 'var(--space-3)'
    const summary = document.createElement('summary')
    summary.textContent = 'Detalhes técnicos'
    summary.className = 'section-hint'
    summary.style.cursor = 'pointer'
    details.appendChild(summary)
    const pre = document.createElement('pre')
    pre.style.whiteSpace = 'pre-wrap'
    pre.style.fontSize = 'var(--text-xs)'
    pre.textContent = (state?.logs?.length ? state.logs.join('\n') : 'Nenhum registro ainda.')
    details.appendChild(pre)
    card.appendChild(details)
  }

  async function refresh() {
    try { state = await window.api.tunnel.getState(project.id) }
    catch (err) { state = { status: 'error', error: err.message, configured: false, logs: [] } }
    render()
  }

  async function doStart() {
    busy = true; render()
    try {
      state = await window.api.tunnel.start(project.id)
      if (state.status === 'error') showToast({ title: 'Não consegui colocar no ar', text: state.error, variant: 'warn' })
    } catch (err) {
      showToast({ title: 'Não consegui colocar no ar', text: err.message, variant: 'warn' })
      await refresh()
    }
    busy = false; render()
  }

  async function onStartClick() {
    if (!state.configured) { openSetup(true); return }
    if (!state.serverListening) {
      const body = document.createElement('div')
      body.innerHTML = '<p>O servidor deste projeto está desligado. Ligar o servidor e colocar no ar?</p>'
      const actions = document.createElement('div')
      actions.style.display = 'flex'; actions.style.gap = 'var(--space-2)'; actions.style.marginTop = 'var(--space-3)'
      const modal = createModal({ title: 'Ligar tudo?', onClose: () => {}, children: [body, actions] })
      const cancel = createButton({ label: 'Agora não', variant: 'ghost' })
      cancel.addEventListener('click', () => modal.close())
      const confirm = createButton({ label: 'Ligar e colocar no ar', variant: 'primary' })
      confirm.addEventListener('click', async () => {
        modal.close()
        try {
          const commands = await window.api.commands.list(project.id)
          const cmd = commands.find((c) => c.enabled !== 0) || commands[0]
          if (!cmd) {
            showToast({ title: 'Nenhum comando pra ligar', text: 'Cadastre o comando do servidor na aba Comandos e tente de novo.', variant: 'warn' })
            return
          }
          await window.api.processes.start(cmd.id)
        } catch (err) {
          showToast({ title: 'Não consegui ligar o servidor', text: err.message, variant: 'warn' })
          return
        }
        await doStart()
      })
      actions.append(cancel, confirm)
      document.body.appendChild(modal.element)
      return
    }
    await doStart()
  }

  function openSetup(startAfter = false) {
    const body = document.createElement('div')
    body.innerHTML = `
      <p><strong>Você quer um endereço temporário ou o seu próprio endereço?</strong></p>
      <label style="display:block;margin:8px 0"><input type="radio" name="tunnel-mode" value="quick"> Endereço temporário — pronto na hora, muda quando tirar do ar</label>
      <label style="display:block;margin:8px 0"><input type="radio" name="tunnel-mode" value="domain"> Meu próprio endereço — fica sempre o mesmo</label>
      <div id="tunnel-domain-wrap" style="display:none;margin:8px 0">
        <label>Qual endereço você quer?<br>
        <input id="tunnel-domain" type="text" placeholder="api.meusite.com.br" style="width:100%;margin-top:4px"></label>
        <p class="section-hint">O endereço precisa já estar ligado à sua conta, e a chave de acesso fica no arquivo .env da pasta do projeto (linha CLOUDFLARE_TOKEN=...). Ela nunca aparece aqui na tela.</p>
      </div>
      <label style="display:block;margin:8px 0"><input id="tunnel-auto" type="checkbox"> Colocar no ar junto ao ligar o servidor</label>
      <label style="display:block;margin:8px 0"><input id="tunnel-fallback" type="checkbox"> Mostrar página de "volto já" quando estiver fora do ar (endereço próprio)</label>
      <p class="form-error" id="tunnel-error"></p>`
    const actions = document.createElement('div')
    actions.style.display = 'flex'; actions.style.gap = 'var(--space-2)'; actions.style.marginTop = 'var(--space-3)'
    const modal = createModal({ title: 'Colocar no ar na internet', onClose: () => {}, children: [body, actions] })

    const modeInputs = body.querySelectorAll('input[name="tunnel-mode"]')
    const domainWrap = body.querySelector('#tunnel-domain-wrap')
    const domainInput = body.querySelector('#tunnel-domain')
    const initialMode = state?.mode || 'quick'
    for (const input of modeInputs) {
      input.checked = input.value === initialMode
      input.addEventListener('change', () => {
        domainWrap.style.display = body.querySelector('input[name="tunnel-mode"]:checked').value === 'domain' ? 'block' : 'none'
      })
    }
    domainWrap.style.display = initialMode === 'domain' ? 'block' : 'none'
    domainInput.value = state?.domain || ''
    body.querySelector('#tunnel-auto').checked = Boolean(state?.autoStart)
    body.querySelector('#tunnel-fallback').checked = Boolean(state?.fallback)

    const cancel = createButton({ label: 'Cancelar', variant: 'ghost' })
    cancel.addEventListener('click', () => modal.close())
    const save = createButton({ label: startAfter ? 'Salvar e colocar no ar' : 'Salvar', variant: 'primary' })
    save.addEventListener('click', async () => {
      try {
        state = await window.api.tunnel.configure(project.id, {
          mode: body.querySelector('input[name="tunnel-mode"]:checked').value,
          domain: domainInput.value,
          autoStart: body.querySelector('#tunnel-auto').checked,
          fallback: body.querySelector('#tunnel-fallback').checked
        })
        modal.close()
        render()
        if (startAfter) await onStartClick()
      } catch (err) {
        body.querySelector('#tunnel-error').textContent = err.message
      }
    })
    actions.append(cancel, save)
    document.body.appendChild(modal.element)
  }

  const unsubscribe = window.api.tunnel.onEvent((payload) => {
    if (payload?.projectId === project.id && payload.state) {
      state = payload.state
      render()
    }
  })

  render()
  void refresh()
  return { element: card, dispose: () => unsubscribe() }
}
