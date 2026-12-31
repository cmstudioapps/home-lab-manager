// Painel de chat do agente, à esquerda dentro do projeto.
// Conversa com o Boby via main (a chave nunca chega aqui),
// mostra streaming, "usando ferramenta X" e o cartão de confirmação
// antes de qualquer comando arbitrário rodar.

import { showToast } from './toast.js'
import { renderMarkdown } from './markdown.js'
import { createFolderBadge } from './run-origin.js'

function stripMarkers(text) {
  return String(text ?? '')
    .replace(/\[\[!?[a-zA-Z_][\w-]*(?::[^\]]*)?\]\]/g, '')
    .replace(/\[\[!?[a-zA-Z_][\w-]*(?::[^\]]*)?$/, '') // marcador ainda chegando no stream
}

export function createAgentPanel({ project, onCollapse, onExpandChange, expanded = false }) {
  const root = document.createElement('aside')
  root.className = 'agent-panel'
  root.innerHTML = `
    <div class="agent-panel__header">
      <div>
        <div class="agent-panel__title">Boby</div>
        <div class="agent-panel__subtitle">opera o servidor; não edita arquivos</div>
      </div>
      <div class="agent-panel__header-actions">
        <button type="button" class="agent-panel__icon-btn" data-action="sound" title="Som ao receber mensagem do Boby">Som</button>
        <button type="button" class="agent-panel__icon-btn" data-action="clear" title="Limpar conversa">Limpar</button>
        <button type="button" class="agent-panel__icon-btn" data-action="expand" title="Chat em tela cheia">Expandir</button>
        <button type="button" class="agent-panel__icon-btn" data-action="collapse" title="Fechar o Boby">×</button>
      </div>
    </div>
    <label class="agent-panel__autonomous" title="Ligado, o Boby observa o projeto e avisa aqui quando algo muda. Ele não executa nada nesse modo.">
      <input type="checkbox" data-action="autonomous" />
      <span>Modo autônomo — só observa e avisa, não executa nada</span>
    </label>
    <div class="agent-panel__messages"></div>
    <div class="agent-panel__status" hidden></div>
    <div class="agent-panel__composer">
      <textarea class="agent-panel__input" rows="2" placeholder="Pergunta ou pede: “inicia o servidor”, “tá no modo isolado?”, “quanto de RAM tá usando?”"></textarea>
      <button type="button" class="btn btn--primary agent-panel__send">Enviar</button>
    </div>
  `

  const messagesEl = root.querySelector('.agent-panel__messages')
  const statusEl = root.querySelector('.agent-panel__status')
  const inputEl = root.querySelector('.agent-panel__input')
  const sendBtn = root.querySelector('.agent-panel__send')

  let busy = false
  let soundEnabled = true
  function beep() {
    if (!soundEnabled) return
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)()
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = 880
      gain.gain.setValueAtTime(0.04, ctx.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35)
      osc.connect(gain).connect(ctx.destination)
      osc.start()
      osc.stop(ctx.currentTime + 0.35)
    } catch { /* sem áudio, sem problema */ }
  }
  let streamingEl = null
  let streamingText = ''
  let streamRenderTimer = null
  let lastStreamRender = 0

  // Um render a cada ~80ms, só no balão em streaming: token a token
  // remontando/scrollando é o que fazia o balão piscar sem parar.
  function renderStreaming() {
    streamRenderTimer = null
    lastStreamRender = Date.now()
    const visible = stripMarkers(streamingText)
    if (!visible.trim()) return
    if (!streamingEl) streamingEl = addMessage('assistant', '')
    setMessageContent(streamingEl, 'assistant', visible)
    scrollDown()
  }
  function scheduleStreamingRender() {
    if (streamRenderTimer) return
    const wait = Math.max(0, 80 - (Date.now() - lastStreamRender))
    streamRenderTimer = setTimeout(renderStreaming, wait)
  }
  function cancelStreamingRender() {
    if (streamRenderTimer) clearTimeout(streamRenderTimer)
    streamRenderTimer = null
  }

  function scrollDown(force = false) {
    const nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 140
    if (force || nearBottom) messagesEl.scrollTop = messagesEl.scrollHeight
  }

  function setMessageContent(el, role, text) {
    if (role === 'assistant') el.replaceChildren(renderMarkdown(text))
    else el.textContent = text
  }

  function addMessage(role, text) {
    const el = document.createElement('div')
    el.className = `agent-msg agent-msg--${role}`
    setMessageContent(el, role, text)
    messagesEl.appendChild(el)
    scrollDown(role === 'user')
    return el
  }

  function addCompactedNote() {
    const el = document.createElement('div')
    el.className = 'agent-compacted-note'
    el.textContent = '— conversa antiga compactada num resumo —'
    messagesEl.appendChild(el)
    scrollDown()
  }

  function setStatus(text) {
    statusEl.hidden = !text
    statusEl.textContent = text || ''
  }

  function setBusy(value) {
    busy = value
    sendBtn.textContent = value ? 'Cancelar' : 'Enviar'
    inputEl.disabled = value
    if (!value) {
      setStatus('')
      cancelStreamingRender()
      streamingEl = null
      streamingText = ''
    }
  }

  function addConfirmCard(requestId, { comando, titulo, pasta, origem, diff, senha }) {
    const card = document.createElement('div')
    // Borda na cor da pasta de destino: vermelho produção (isolada), azul desenvolvimento (original).
    card.className = `agent-confirm${pasta ? ` agent-confirm--${pasta.tipo === 'isolada' ? 'isolated' : 'original'}` : ''}`
    const title = document.createElement('div')
    title.className = 'agent-confirm__title'
    title.textContent = titulo || 'O Boby quer rodar este comando:'
    // Selo de onde a ação age — aplicar mostra origem → destino.
    let folderRow = null
    if (pasta) {
      folderRow = document.createElement('div')
      folderRow.className = 'agent-confirm__folder'
      if (origem) {
        const arrow = document.createElement('span')
        arrow.className = 'agent-confirm__arrow'
        arrow.textContent = '→'
        folderRow.append(createFolderBadge(origem), arrow)
      }
      folderRow.append(createFolderBadge(pasta))
    }
    const code = document.createElement('code')
    code.className = 'agent-confirm__code'
    code.textContent = comando
    // Diff linha a linha (edição do package.json): vermelho sai,
    // verde entra — a pessoa aprova vendo exatamente o que muda.
    let diffEl = null
    if (Array.isArray(diff) && diff.length) {
      diffEl = document.createElement('div')
      diffEl.className = 'agent-confirm__diff'
      for (const d of diff) {
        if (d.antes != null) {
          const row = document.createElement('div')
          row.className = 'agent-confirm__diff-line agent-confirm__diff-line--out'
          row.textContent = `- ${d.antes}`
          diffEl.appendChild(row)
        }
        if (d.depois != null) {
          const row = document.createElement('div')
          row.className = 'agent-confirm__diff-line agent-confirm__diff-line--in'
          row.textContent = `+ ${d.depois}`
          diffEl.appendChild(row)
        }
      }
    }
    // Card seguro: ação sensível pode exigir PIN/senha (quem pede
    // é o app, nunca o agente). Campo mascarado, nunca salvo nem
    // mostrado de novo; vai só pro main conferir/usar na ação e
    // é limpo da tela ao decidir.
    let senhaWrap = null
    let senhaInput = null
    let senhaErro = null
    if (senha) {
      senhaWrap = document.createElement('label')
      senhaWrap.className = 'agent-confirm__senha'
      const rotulo = document.createElement('span')
      rotulo.textContent = senha.rotulo || 'Digite sua senha pra confirmar'
      senhaInput = document.createElement('input')
      senhaInput.type = 'password'
      senhaInput.autocomplete = 'off'
      senhaInput.placeholder = senha.tipo === 'pin' ? 'PIN' : 'Senha'
      senhaErro = document.createElement('span')
      senhaErro.className = 'agent-confirm__senha-erro'
      senhaWrap.append(rotulo, senhaInput, senhaErro)
    }
    const actions = document.createElement('div')
    actions.className = 'agent-confirm__actions'
    const deny = document.createElement('button')
    deny.type = 'button'
    deny.className = 'btn btn--secondary'
    deny.textContent = 'Não rodar'
    const allow = document.createElement('button')
    allow.type = 'button'
    allow.className = 'btn btn--primary'
    allow.textContent = 'Permitir'
    // Ao decidir, o cartão vira registro fechado NA HORA: botões somem
    // (antes só desabilitavam e o cartão continuava com cara de modal
    // aberto esperando clique). Fica título + selo + comando, apagado.
    let decided = false
    const closeCard = (label, className) => {
      if (decided) return false
      decided = true
      actions.remove()
      if (senhaWrap) senhaWrap.remove() // campo de senha some do registro
      card.classList.add('agent-confirm--decided', className)
      title.textContent = label
      return true
    }
    const answer = async (approved) => {
      if (decided) return
      const digitada = senhaInput ? senhaInput.value : undefined
      if (approved && senhaInput && !digitada) {
        senhaErro.textContent = 'Digite pra confirmar.'
        senhaInput.focus()
        return
      }
      // Main confere o PIN; errado mantém o cartão aberto.
      const result = await window.api.agent.confirmResponse(requestId, approved, digitada).catch(() => null)
      if (senhaInput) senhaInput.value = ''
      if (approved && result && result.ok === false) {
        senhaErro.textContent = result.erro || 'Não conferiu. Tenta de novo.'
        senhaInput.focus()
        return
      }
      if (!closeCard(
        approved ? '✓ Você permitiu:' : '✕ Você negou:',
        approved ? 'agent-confirm--approved' : 'agent-confirm--denied'
      )) return
      setStatus('Pensando…')
    }
    // O main desiste da confirmação em 120s (resolve como negado);
    // sem isso o cartão ficava eternamente com botões clicáveis à toa.
    setTimeout(() => {
      if (closeCard('✕ Expirou sem resposta — não rodei:', 'agent-confirm--denied')) setStatus('')
    }, 120000)
    deny.addEventListener('click', () => answer(false))
    allow.addEventListener('click', () => answer(true))
    if (senhaInput) {
      allow.disabled = true
      senhaInput.addEventListener('input', () => { allow.disabled = !senhaInput.value; senhaErro.textContent = '' })
      senhaInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && senhaInput.value) answer(true) })
    }
    actions.append(deny, allow)
    card.append(title, ...(folderRow ? [folderRow] : []), code, ...(diffEl ? [diffEl] : []), ...(senhaWrap ? [senhaWrap] : []), actions)
    messagesEl.appendChild(card)
    scrollDown()
  }

  const unsubscribe = window.api.agent.onEvent((payload) => {
    if (!payload || payload.projectId !== project.id) return
    if (payload.type === 'delta') {
      streamingText += payload.text
      scheduleStreamingRender()
    } else if (payload.type === 'status') {
      setStatus(payload.state === 'tools' ? 'Usando ferramentas…' : 'Pensando…')
      if (payload.state === 'tools') {
        // O texto antes da ferramenta fica na tela como mensagem;
        // remover o balão aqui fazia ele piscar e sumir a cada rodada.
        cancelStreamingRender()
        if (streamingEl && stripMarkers(streamingText).trim()) {
          setMessageContent(streamingEl, 'assistant', stripMarkers(streamingText))
        } else if (streamingEl) {
          streamingEl.remove()
        }
        streamingEl = null
        streamingText = ''
      }
    } else if (payload.type === 'tool') {
      setStatus(`Usando ferramenta: ${payload.tool}…`)
    } else if (payload.type === 'confirm') {
      setStatus('Esperando sua confirmação…')
      addConfirmCard(payload.requestId, payload)
    } else if (payload.type === 'autonomous') {
      addMessage('assistant', payload.text)
      beep()
    } else if (payload.type === 'done') {
      beep()
      cancelStreamingRender()
      const finalText = payload.text?.trim() ? payload.text : '(sem resposta)'
      if (streamingEl) {
        setMessageContent(streamingEl, 'assistant', finalText)
        scrollDown()
      } else addMessage('assistant', finalText)
      streamingEl = null
      streamingText = ''
    } else if (payload.type === 'compacted') {
      addCompactedNote()
    } else if (payload.type === 'error') {
      addMessage('error', payload.message)
    }
  })

  async function send() {
    if (busy) {
      window.api.agent.cancel(project.id).catch(() => {})
      return
    }
    const text = inputEl.value.trim()
    if (!text) return
    inputEl.value = ''
    addMessage('user', text)
    setBusy(true)
    setStatus('Pensando…')
    try {
      await window.api.agent.send(project.id, text)
    } catch (err) {
      // O erro já veio pelo evento; aqui só garante que não some.
      if (!messagesEl.lastElementChild?.classList.contains('agent-msg--error')) {
        addMessage('error', err?.message || 'Algo deu errado.')
      }
    } finally {
      setBusy(false)
      inputEl.focus()
    }
  }

  sendBtn.addEventListener('click', send)
  inputEl.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
    }
  })
  root.querySelector('[data-action="sound"]').addEventListener('click', async (event) => {
    soundEnabled = !soundEnabled
    event.currentTarget.textContent = soundEnabled ? 'Som: ligado' : 'Som: desligado'
    window.api.agent.setSound(soundEnabled).catch(() => {})
    if (soundEnabled) beep()
  })
  root.querySelector('[data-action="autonomous"]').addEventListener('change', async (event) => {
    const enabled = event.currentTarget.checked
    try {
      await window.api.agent.setAutonomous(project.id, enabled)
      addMessage('assistant', enabled
        ? 'Modo autônomo do Boby ligado: fico observando estado, logs, RAM/CPU e pendências, e aviso aqui quando algo mudar. Não executo nada nesse modo.'
        : 'Modo autônomo do Boby desligado.')
    } catch (err) {
      event.currentTarget.checked = !enabled
      showToast({ title: 'Não consegui mudar o modo autônomo', text: err?.message || 'Tenta de novo.', variant: 'warn' })
    }
  })
  // Tela cheia: só troca classe no layout (quem chama), o painel é o
  // mesmo elemento — conversa e stream não se perdem.
  let isExpanded = false
  const expandBtn = root.querySelector('[data-action="expand"]')
  function setExpanded(value) {
    isExpanded = Boolean(value)
    root.classList.toggle('agent-panel--full', isExpanded)
    expandBtn.textContent = isExpanded ? 'Voltar' : 'Expandir'
    expandBtn.title = isExpanded ? 'Voltar pro painel à direita' : 'Chat em tela cheia'
    scrollDown()
  }
  expandBtn.addEventListener('click', () => {
    setExpanded(!isExpanded)
    onExpandChange?.(isExpanded)
    inputEl.focus()
  })
  if (expanded) setExpanded(true)
  root.querySelector('[data-action="collapse"]').addEventListener('click', () => onCollapse?.())
  root.querySelector('[data-action="clear"]').addEventListener('click', async () => {
    if (busy) return
    try {
      await window.api.agent.clearHistory(project.id)
      messagesEl.replaceChildren()
      showToast({ title: 'Conversa limpa', text: 'Histórico deste projeto apagado.', variant: 'info' })
    } catch (err) {
      showToast({ title: 'Não consegui limpar', text: err?.message || 'Tenta de novo.', variant: 'warn' })
    }
  })

  ;(async () => {
    try {
      const [settings, history, autonomous] = await Promise.all([
        window.api.agent.getSettings(),
        window.api.agent.history(project.id),
        window.api.agent.getAutonomous(project.id).catch(() => ({ autonomous: false }))
      ])
      soundEnabled = settings.soundEnabled !== false
      root.querySelector('.agent-panel__subtitle').textContent =
        `${settings.providerLabel} · ${settings.model} · opera o servidor; não edita arquivos`
      root.querySelector('[data-action="sound"]').textContent = soundEnabled ? 'Som: ligado' : 'Som: desligado'
      root.querySelector('[data-action="autonomous"]').checked = autonomous.autonomous
      if (!settings.hasApiKey) {
        addMessage('error', `Falta a chave da ${settings.providerLabel}. Coloca em Ajustes > Boby pra conversar comigo.`)
      }
      if (history.summary) addCompactedNote()
      for (const msg of history.messages) addMessage(msg.role, msg.content)
      if (settings.hasApiKey && history.messages.length === 0 && !history.summary) {
        addMessage('assistant', `Oi, eu sou o Boby. Eu cuido do servidor do ${project.name}: inicio, paro, vejo modo isolado, RAM/CPU/rede, leio arquivos e consulto o banco (só leitura). O que precisa?`)
      }
    } catch (err) {
      addMessage('error', err?.message || 'Não consegui carregar a conversa.')
    }
  })()

  return {
    element: root,
    dispose: unsubscribe,
    focus: () => inputEl.focus(),
    setExpanded,
    isExpanded: () => isExpanded
  }
}
