// Card "Internet" da Visão geral — colocar o servidor no ar na
// internet com um interruptor, sem jargão: nada de túnel, provedor
// ou porta na cara da pessoa. Quem conversa com o motor é o Home
// Lab (main); aqui só estado em palavras, link grande e escolhas
// simples. Domínio próprio é discreto e só aí pede domínio+token,
// uma vez. Aplicação que já vem com túnel próprio: o card avisa e
// não duplica — usar o do Home Lab mesmo assim é escolha explícita.

import { createButton } from './button.js'
import { confirmAction } from './confirm-dialog.js'
import { showToast } from './toast.js'
import { icon } from '../icons/icons.js'

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

function formatTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}

export function createInternetCard({ project }) {
  const card = el('div', 'card internet-card')
  card.style.marginTop = 'var(--space-4)'

  const titleRow = el('div', 'section-title-row')
  const titleWrap = el('div')
  const title = el('div', 'section-title')
  title.innerHTML = `<span class="internet-card__icon">${icon('globe')}</span> Internet`
  const phrase = el('div', 'section-hint internet-card__phrase', 'Verificando…')
  titleWrap.append(title, phrase)
  const toggle = el('label', 'switch')
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.disabled = true
  input.setAttribute('aria-label', 'Colocar no ar na internet')
  const slider = el('span', 'switch__slider')
  toggle.append(input, slider)
  titleRow.append(titleWrap, toggle)
  card.appendChild(titleRow)

  const body = el('div', 'internet-card__body')
  card.appendChild(body)

  let state = null
  let busy = false
  let domainOpen = false
  let disposed = false

  async function act(fn, errorTitle) {
    if (busy) return
    busy = true
    render()
    try {
      state = await fn()
    } catch (err) {
      showToast({ title: errorTitle, text: err?.message || 'Tente novamente.', variant: 'warn' })
      await refresh().catch(() => {})
    } finally {
      busy = false
      render()
    }
  }

  async function refresh() {
    state = await window.api.internet.getState(project.id)
    render()
  }

  async function turnOn({ ignoreOwnTunnel = false } = {}) {
    if (state && !state.confirmed) {
      const ok = await confirmAction({
        title: 'Colocar no ar na internet?',
        message: 'Qualquer pessoa com o link acessa esse servidor. Você pode desligar quando quiser, no mesmo interruptor.',
        confirmLabel: 'Ligar',
        cancelLabel: 'Agora não'
      })
      if (!ok) { render(); return }
    }
    await act(
      () => window.api.internet.setEnabled(project.id, true, { confirmed: true, ignoreOwnTunnel }),
      'Não consegui ligar a internet'
    )
  }

  input.addEventListener('change', async () => {
    if (input.checked) await turnOn()
    else await act(() => window.api.internet.setEnabled(project.id, false), 'Não consegui desligar')
  })

  function render() {
    if (disposed) return
    if (!state) {
      phrase.textContent = 'Verificando…'
      input.disabled = true
      body.replaceChildren()
      return
    }
    phrase.textContent = state.phrase
    phrase.classList.toggle('internet-card__phrase--online', state.status === 'online')
    phrase.classList.toggle('internet-card__phrase--error', state.status === 'error')
    input.checked = state.enabled
    const ownBlocked = state.hasOwnTunnel && !state.enabled && !state.ignoreOwnTunnel
    input.disabled = busy || ownBlocked
    toggle.title = ownBlocked
      ? 'Esta aplicação já vem com túnel próprio'
      : state.enabled ? 'Desligar a internet deste projeto' : 'Colocar no ar na internet'

    const parts = []

    if (ownBlocked) {
      const note = el('p', 'internet-card__note',
        `Esta aplicação já vem com túnel próprio (${state.ownTunnelReason}). Ela mesma se coloca no ar — ligar aqui criaria um segundo link pro mesmo servidor.`)
      parts.push(note)
      const anyway = createButton({ label: 'Usar o do Home Lab mesmo assim', variant: 'ghost' })
      anyway.disabled = busy
      anyway.addEventListener('click', async () => {
        const ok = await confirmAction({
          title: 'Usar o link do Home Lab mesmo assim?',
          message: 'A aplicação já tem o túnel dela. Ligando aqui, ficam dois links pro mesmo servidor. Só faça isso se é o que você quer.',
          confirmLabel: 'Ligar mesmo assim',
          cancelLabel: 'Deixar como está'
        })
        if (ok) await turnOn({ ignoreOwnTunnel: true })
      })
      parts.push(anyway)
    }

    if (state.enabled && state.status === 'online' && state.url) {
      const urlRow = el('div', 'internet-card__url-row')
      const url = el('span', 'internet-card__url', state.url)
      url.title = state.url
      const copyBtn = createButton({ label: 'Copiar', variant: 'secondary' })
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(state.url)
          copyBtn.querySelector('span:last-child').textContent = '✓ Copiado'
          setTimeout(() => render(), 1800)
        } catch {
          showToast({ title: 'Não consegui copiar', text: 'Copia o link na mão, por favor.', variant: 'warn' })
        }
      })
      const openBtn = createButton({ label: 'Abrir', variant: 'ghost' })
      openBtn.addEventListener('click', () =>
        act(() => window.api.internet.openUrl(project.id), 'Não consegui abrir o link'))
      urlRow.append(url, copyBtn, openBtn)
      parts.push(urlRow)
      const since = formatTime(state.since)
      parts.push(el('p', 'internet-card__note',
        `${since ? `No ar desde ${since}. ` : ''}${state.mode === 'domain'
          ? 'Link do seu domínio.'
          : 'Link temporário: se o servidor religar, o link pode mudar.'}`))
      if (state.urlChanged) {
        parts.push(el('p', 'internet-card__note internet-card__note--warn',
          'O link mudou desde a última vez — usa o link novo acima.'))
      }
    } else if (state.enabled && state.status === 'waiting-server') {
      parts.push(el('p', 'internet-card__note',
        'Ligado. Assim que o servidor subir, o link aparece aqui.'))
    } else if (state.enabled && state.status === 'waiting-port') {
      parts.push(el('p', 'internet-card__note',
        'O servidor está no ar, mas ainda não achei a porta dele. Se ele acabou de subir, espera um pouco.'))
      parts.push(portForm())
    } else if (state.enabled && state.status === 'starting') {
      parts.push(el('p', 'internet-card__note', 'Colocando no ar…'))
    } else if (state.enabled && state.status === 'error') {
      parts.push(el('p', 'internet-card__note internet-card__note--warn',
        state.error || 'Não consegui colocar no ar agora.'))
      const retry = createButton({ label: 'Tentar de novo', variant: 'secondary', icon: icon('refreshCw') })
      retry.disabled = busy
      retry.addEventListener('click', () =>
        act(() => window.api.internet.retry(project.id), 'Não consegui tentar de novo'))
      parts.push(retry)
    } else if (!state.enabled && !ownBlocked) {
      parts.push(el('p', 'internet-card__note',
        'Só quem está nesta máquina acessa. Liga o interruptor pra ganhar um link e abrir de qualquer lugar.'))
    }

    if (!ownBlocked) parts.push(domainSection())
    body.replaceChildren(...parts)
  }

  function portForm() {
    const wrap = el('div', 'internet-card__inline-form')
    const label = el('label', 'internet-card__field-label', 'Sabe a porta do servidor?')
    const portInput = document.createElement('input')
    portInput.type = 'number'
    portInput.min = '1'
    portInput.max = '65535'
    portInput.placeholder = 'Ex.: 3000'
    portInput.className = 'internet-card__input'
    if (state.manualPort) portInput.value = String(state.manualPort)
    const save = createButton({ label: 'Usar esta porta', variant: 'secondary' })
    save.disabled = busy
    save.addEventListener('click', () =>
      act(() => window.api.internet.setPort(project.id, Number(portInput.value) || null),
        'Não consegui guardar a porta'))
    wrap.append(label, portInput, save)
    return wrap
  }

  function domainSection() {
    const wrap = el('div', 'internet-card__domain')
    if (state.mode === 'domain') {
      const line = el('p', 'internet-card__note',
        `Usando seu domínio${state.domain ? `: ${state.domain}` : ''}.`)
      const back = createButton({ label: 'Voltar pro link temporário', variant: 'ghost' })
      back.disabled = busy
      back.addEventListener('click', () =>
        act(() => window.api.internet.setMode(project.id, { mode: 'quick' }), 'Não consegui trocar'))
      const change = createButton({ label: domainOpen ? 'Fechar' : 'Trocar domínio/token', variant: 'ghost' })
      change.addEventListener('click', () => { domainOpen = !domainOpen; render() })
      wrap.append(line, back, change)
      if (domainOpen) wrap.appendChild(domainForm())
      return wrap
    }
    const open = createButton({
      label: domainOpen ? 'Fechar' : 'Usar meu domínio',
      variant: 'ghost'
    })
    open.addEventListener('click', () => { domainOpen = !domainOpen; render() })
    wrap.appendChild(open)
    if (domainOpen) wrap.appendChild(domainForm())
    return wrap
  }

  function domainForm() {
    const form = el('div', 'internet-card__domain-form')
    form.appendChild(el('p', 'internet-card__note',
      'Pra link fixo no seu domínio, informa o domínio e o token do túnel dele, uma vez só. ' +
      'O token fica guardado criptografado aqui no Home Lab e nunca aparece na tela de novo.'))
    const domainInput = document.createElement('input')
    domainInput.type = 'text'
    domainInput.placeholder = 'app.meudominio.com.br'
    domainInput.className = 'internet-card__input'
    domainInput.autocomplete = 'off'
    if (state.domain) domainInput.value = state.domain
    const tokenInput = document.createElement('input')
    tokenInput.type = 'password'
    tokenInput.placeholder = state.hasToken ? 'Token já guardado — deixa vazio pra manter' : 'Token do túnel'
    tokenInput.className = 'internet-card__input'
    tokenInput.autocomplete = 'off'
    const save = createButton({ label: 'Salvar e usar meu domínio', variant: 'primary' })
    save.disabled = busy
    save.addEventListener('click', async () => {
      const domain = domainInput.value.trim()
      const token = tokenInput.value.trim()
      tokenInput.value = ''
      domainOpen = false
      await act(
        () => window.api.internet.setMode(project.id, { mode: 'domain', domain, token: token || undefined }),
        'Não consegui salvar o domínio'
      )
    })
    form.append(domainInput, tokenInput, save)
    return form
  }

  const unsubscribe = window.api.internet.onEvent((payload) => {
    if (disposed || payload?.projectId !== project.id) return
    const wasOnline = state?.status === 'online'
    state = payload.state
    render()
    if (!wasOnline && state.status === 'online' && state.urlChanged) {
      showToast({ title: 'Link da internet mudou', text: state.url })
      window.api.internet.ackUrlChanged(project.id).catch(() => {})
    }
  })

  refresh().catch((err) => {
    phrase.textContent = 'Não consegui verificar a internet deste projeto.'
    console.error('internet:getState failed', err)
  })

  return {
    element: card,
    dispose: () => {
      disposed = true
      unsubscribe()
    }
  }
}
