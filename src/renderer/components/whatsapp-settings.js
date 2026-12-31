// Ajustes > WhatsApp da Boby: conectar por QR, escolher como
// autorizar (PIN/rosto/código — quem escolhe é o usuário), pausar
// pra liberar RAM mantendo credenciais, ciclo de economia opcional
// (desligado por padrão) e números autorizados revogáveis.

import { showToast } from './toast.js'

const STATUS_TEXT = {
  desligado: 'Desligado',
  conectando: 'Conectando…',
  'aguardando-qr': 'Leia o QR Code com o celular (WhatsApp > Aparelhos conectados)',
  conectado: 'Conectado — a Boby responde no WhatsApp',
  pausado: 'Pausado por você — credenciais guardadas, religar não pede QR novo e a RAM foi liberada',
  'economia-esperando': 'Economia de RAM: desligado agora, religa sozinho na próxima janela pra ver mensagem nova',
  erro: 'Erro de conexão'
}

export function createWhatsappSettings() {
  const card = document.createElement('div')
  card.className = 'card'
  card.innerHTML = `
    <div class="settings-row">
      <div>
        <div class="settings-row__label">WhatsApp da Boby</div>
        <div class="settings-row__hint">Converse com a Boby e permita ações pelo WhatsApp. Qualquer número pode conversar: manda "ping" e prova quem é do jeito que você escolher abaixo. Não é uma integração oficial do WhatsApp — o número conectado pode ser bloqueado pelo WhatsApp.</div>
      </div>
      <span class="status-pill" id="wa-status">Verificando…</span>
    </div>
    <div class="settings-row" id="wa-qr-row" hidden>
      <div>
        <div class="settings-row__label">QR Code</div>
        <div class="settings-row__hint">No celular: WhatsApp > Configurações > Aparelhos conectados > Conectar aparelho.</div>
      </div>
      <img id="wa-qr" alt="QR Code pra conectar o WhatsApp" width="220" height="220" />
    </div>
    <div class="settings-row">
      <div>
        <div class="settings-row__label">Conexão</div>
        <div class="settings-row__hint" id="wa-conn-hint">Por padrão fica ligado o tempo todo depois de conectado. Pausar libera a memória e mantém as credenciais: religar não pede QR novo. Só desliga se você mandar ou ativar o ciclo de economia.</div>
      </div>
      <div style="display:flex;gap:var(--space-2);flex-wrap:wrap">
        <button type="button" class="btn btn--primary" id="wa-connect">Conectar WhatsApp</button>
        <button type="button" class="btn" id="wa-pause" hidden>Pausar (liberar RAM)</button>
        <button type="button" class="btn btn--primary" id="wa-resume" hidden>Religar</button>
        <button type="button" class="btn" id="wa-disconnect" hidden>Desconectar de vez</button>
      </div>
    </div>
    <div class="settings-row">
      <div>
        <div class="settings-row__label">Como autorizar número novo e ação sensível</div>
        <div class="settings-row__hint" id="wa-method-hint">Você escolhe: PIN, foto do rosto cadastrado no bloqueio facial, os dois, ou código de pareamento mostrado aqui.</div>
      </div>
      <select id="wa-method" aria-label="Método de autorização no WhatsApp">
        <option value="pin-ou-rosto">PIN ou rosto</option>
        <option value="pin">Só PIN</option>
        <option value="rosto">Só rosto</option>
        <option value="codigo">Código de pareamento</option>
      </select>
    </div>
    <div class="settings-row" id="wa-code-row" hidden>
      <div>
        <div class="settings-row__label">Código de pareamento</div>
        <div class="settings-row__hint">Quem mandar "ping" e depois este código fica autorizado. Troque se vazar.</div>
      </div>
      <div style="display:flex;gap:var(--space-2);align-items:center">
        <strong id="wa-code" style="font-size:1.2em;letter-spacing:2px"></strong>
        <button type="button" class="btn" id="wa-code-rotate">Trocar código</button>
      </div>
    </div>
    <div class="settings-row">
      <div>
        <div class="settings-row__label">Economia de memória (opcional)</div>
        <div class="settings-row__hint">Desligado por padrão: o WhatsApp fica ligado direto. Ligando, ele conecta por alguns minutos de tempos em tempos só pra ver mensagem nova e desliga pra liberar RAM. <strong>Fora da janela, a Boby demora pra responder</strong> — só na próxima janela. As credenciais ficam guardadas.</div>
      </div>
      <label class="switch"><input type="checkbox" id="wa-economy" aria-label="Economia de memória do WhatsApp" /><span class="switch__slider"></span></label>
    </div>
    <div class="settings-row" id="wa-economy-times" hidden>
      <div>
        <div class="settings-row__label">Janela de conexão</div>
        <div class="settings-row__hint">Conectar por X minutos a cada Y minutos.</div>
      </div>
      <div style="display:flex;gap:var(--space-2);align-items:center">
        <input type="number" id="wa-eco-on" min="1" max="60" style="width:64px" aria-label="Minutos conectado" /> min a cada
        <input type="number" id="wa-eco-every" min="2" max="1440" style="width:72px" aria-label="A cada quantos minutos" /> min
        <button type="button" class="btn" id="wa-eco-save">Salvar</button>
      </div>
    </div>
    <div class="settings-row">
      <div>
        <div class="settings-row__label">Números autorizados</div>
        <div class="settings-row__hint" id="wa-authorized">Nenhum ainda. Manda "ping" de um número pra autorizar.</div>
      </div>
      <div id="wa-authorized-list" style="display:flex;flex-direction:column;gap:var(--space-2)"></div>
    </div>
    <div class="settings-row">
      <div>
        <div class="settings-row__label">Biblioteca do WhatsApp</div>
        <div class="settings-row__hint" id="wa-lib-hint">Versão fixada: você não precisa atualizar toda hora. Só muda numa atualização do Home Lab, se quebrar ou por segurança.</div>
      </div>
      <button type="button" class="btn" id="wa-lib-check">Verificar atualização</button>
    </div>
  `

  const $ = (sel) => card.querySelector(sel)
  let state = null

  function render(next) {
    state = next
    $('#wa-status').textContent = STATUS_TEXT[next.status] ?? next.status
    $('#wa-qr-row').hidden = !(next.status === 'aguardando-qr' && next.qrDataUrl)
    if (next.qrDataUrl) $('#wa-qr').src = next.qrDataUrl
    const conectado = next.status === 'conectado'
    $('#wa-connect').hidden = conectado || next.status === 'aguardando-qr' || next.status === 'conectando' || next.status === 'pausado'
    $('#wa-pause').hidden = !conectado
    $('#wa-resume').hidden = next.status !== 'pausado'
    $('#wa-disconnect').hidden = !(conectado || next.status === 'pausado' || next.status === 'economia-esperando')
    $('#wa-method').value = next.method
    $('#wa-code-row').hidden = next.method !== 'codigo'
    $('#wa-code').textContent = next.pairCode ?? ''
    const faltas = []
    if ((next.method === 'pin' || next.method === 'pin-ou-rosto') && !next.hasPin) faltas.push('defina um PIN no bloqueio facial')
    if ((next.method === 'rosto' || next.method === 'pin-ou-rosto') && !next.hasFace) faltas.push('cadastre um rosto no bloqueio facial')
    $('#wa-method-hint').textContent = faltas.length
      ? `Pra esse método funcionar: ${faltas.join(' e ')}.`
      : 'Você escolhe: PIN, foto do rosto cadastrado no bloqueio facial, os dois, ou código de pareamento mostrado aqui.'
    $('#wa-economy').checked = next.economy.enabled
    $('#wa-economy-times').hidden = !next.economy.enabled
    $('#wa-eco-on').value = next.economy.onMinutes
    $('#wa-eco-every').value = next.economy.everyMinutes
    if (next.lastError) $('#wa-conn-hint').textContent = next.lastError
    const list = $('#wa-authorized-list')
    list.replaceChildren()
    $('#wa-authorized').textContent = next.authorized.length
      ? 'Estes números conversam com a Boby e permitem ações pelo zap.'
      : 'Nenhum ainda. Manda "ping" de um número pra autorizar.'
    for (const person of next.authorized) {
      const row = document.createElement('div')
      row.style.cssText = 'display:flex;gap:var(--space-2);align-items:center'
      const label = document.createElement('span')
      label.textContent = person.name ? `${person.name} (${person.numero})` : person.numero
      const revoke = document.createElement('button')
      revoke.type = 'button'
      revoke.className = 'btn'
      revoke.textContent = 'Revogar'
      revoke.addEventListener('click', async () => {
        render(await window.api.whatsapp.revoke(person.jid))
        showToast({ title: 'Número revogado', text: 'Ele não conversa mais com a Boby.', variant: 'info' })
      })
      row.append(label, revoke)
      list.appendChild(row)
    }
  }

  async function act(fn, toast) {
    try {
      render(await fn())
      if (toast) showToast(toast)
    } catch (err) {
      showToast({ title: 'Não consegui', text: err?.message || 'Tenta de novo.', variant: 'warn' })
    }
  }

  $('#wa-connect').addEventListener('click', () => act(() => window.api.whatsapp.connect()))
  $('#wa-pause').addEventListener('click', () => act(() => window.api.whatsapp.pause(),
    { title: 'WhatsApp pausado', text: 'RAM liberada, credenciais guardadas. Religar não pede QR novo.', variant: 'info' }))
  $('#wa-resume').addEventListener('click', () => act(() => window.api.whatsapp.resume()))
  $('#wa-disconnect').addEventListener('click', () => act(() => window.api.whatsapp.disconnect(),
    { title: 'WhatsApp desconectado', text: 'Sessão apagada. Pra voltar, conecta pelo QR Code.', variant: 'info' }))
  $('#wa-method').addEventListener('change', (e) => act(() => window.api.whatsapp.setMethod(e.target.value)))
  $('#wa-code-rotate').addEventListener('click', () => act(() => window.api.whatsapp.rotatePairCode()))
  $('#wa-economy').addEventListener('change', (e) => act(
    () => window.api.whatsapp.setEconomy({ enabled: e.target.checked }),
    e.target.checked
      ? { title: 'Economia ligada', text: 'Fora da janela de conexão, a Boby demora pra responder no WhatsApp.', variant: 'info' }
      : { title: 'Economia desligada', text: 'WhatsApp fica ligado o tempo todo.', variant: 'info' }))
  $('#wa-eco-save').addEventListener('click', () => act(() => window.api.whatsapp.setEconomy({
    enabled: true,
    onMinutes: Number($('#wa-eco-on').value),
    everyMinutes: Number($('#wa-eco-every').value)
  }), { title: 'Janela salva', text: 'Vale a partir da próxima janela.', variant: 'info' }))
  $('#wa-lib-check').addEventListener('click', async () => {
    const result = await window.api.whatsapp.checkLibraryUpdate().catch(() => null)
    if (result) $('#wa-lib-hint').textContent = result.message
  })

  window.api.whatsapp.getStatus().then(render).catch(() => { $('#wa-status').textContent = 'Indisponível' })
  window.api.whatsapp.onEvent(render)
  return card
}
