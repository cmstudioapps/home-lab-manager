// Aba "Produção" — deploy/modo produção de um projeto.
//
// O servidor roda de uma cópia congelada (snapshot) da pasta, tirada
// quando o usuário clica "Aplicar alterações". Mexer na pasta original
// não afeta o que está no ar até aplicar de novo. Versões anteriores
// ficam no histórico e dá pra voltar no tempo (rollback).
// Backend: src/main/modules/deploy/{service,handlers}.js via api.deploy.*.

import { createButton } from './button.js'
import { confirmAction } from './confirm-dialog.js'
import { showToast } from './toast.js'
import { icon } from '../icons/icons.js'
import { createRunOriginLine, fraseStatusProducao, createFolderBadge } from './run-origin.js'

function formatDateTime(iso) {
  if (!iso) return 'data desconhecida'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('pt-BR')
}

function relativeTo(directory, filePath) {
  if (!filePath) return ''
  return filePath.startsWith(directory) ? filePath.slice(directory.length).replace(/^[/\\]/, '') : filePath
}

function switchRow({ label, hint, onChange }) {
  const row = document.createElement('div')
  row.className = 'settings-row'
  const labelWrap = document.createElement('div')
  const labelEl = document.createElement('div')
  labelEl.className = 'settings-row__label'
  labelEl.textContent = label
  const hintEl = document.createElement('div')
  hintEl.className = 'settings-row__hint'
  hintEl.textContent = hint
  labelWrap.append(labelEl, hintEl)
  const toggle = document.createElement('label')
  toggle.className = 'switch'
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.disabled = true
  input.setAttribute('aria-label', label)
  const slider = document.createElement('span')
  slider.className = 'switch__slider'
  toggle.append(input, slider)
  row.append(labelWrap, toggle)
  input.addEventListener('change', async () => {
    const desired = input.checked
    input.disabled = true
    try {
      input.checked = await onChange(desired)
    } catch (err) {
      input.checked = !desired
      showToast({ title: 'Não foi possível alterar essa opção', text: err?.message || 'Tente novamente.', variant: 'warn' })
    } finally {
      input.disabled = false
    }
  })
  return { row, input }
}

function checkRow({ label, hint, onChange }) {
  const row = document.createElement('label')
  row.className = 'deploy-check-row'
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.disabled = true
  const texts = document.createElement('span')
  const labelEl = document.createElement('span')
  labelEl.className = 'settings-row__label'
  labelEl.textContent = label
  const hintEl = document.createElement('span')
  hintEl.className = 'settings-row__hint'
  hintEl.textContent = hint
  texts.append(labelEl, hintEl)
  row.append(input, texts)
  input.addEventListener('change', async () => {
    const desired = input.checked
    input.disabled = true
    try {
      input.checked = await onChange(desired)
    } catch (err) {
      input.checked = !desired
      showToast({ title: 'Não foi possível alterar essa opção', text: err?.message || 'Tente novamente.', variant: 'warn' })
    } finally {
      input.disabled = false
    }
  })
  return { row, input }
}

/**
 * @param {{ project: object, loadDataFileTree: () => Promise<object> }} options
 * @returns {{ element: HTMLElement, dispose: () => void }}
 */
export function createDeploySection({ project, loadDataFileTree }) {
  const wrap = document.createElement('div')
  let disposed = false
  let busy = false
  let lastInfo = null

  const card = document.createElement('div')
  card.className = 'card'
  const titleRow = document.createElement('div')
  titleRow.className = 'section-title-row'
  titleRow.innerHTML = `
    <div>
      <div class="section-title">Produção</div>
      <div class="section-hint">
        Com o modo produção ligado, o servidor roda de uma cópia congelada
        do projeto. A cópia isolada é uma réplica perfeita da original —
        pastas irmãs, config, .env, node_modules intacto; a única
        diferença é que ela é protegida de alteração surpresa: mexer na
        pasta original não muda nada no ar, só entra ao clicar em
        "Aplicar alterações". Exceção: JSON/SQLite de dados ficam fora
        por padrão, salvo marcar abaixo.
      </div>
    </div>
  `
  card.appendChild(titleRow)

  const originHost = document.createElement('div')
  card.appendChild(originHost)

  const statusEl = document.createElement('div')
  statusEl.className = 'deploy-status'
  statusEl.textContent = 'Carregando…'
  card.appendChild(statusEl)

  const production = switchRow({
    label: 'Modo produção',
    hint: 'Ligado: os comandos rodam da cópia congelada. Desligado: rodam direto da pasta original.',
    onChange: async (enabled) => {
      const info = await window.api.deploy.setProductionMode(project.id, enabled)
      project.productionMode = info.productionMode
      project.lastDeployedAt = info.lastDeployedAt
      showToast({
        title: enabled ? 'Modo produção ligado' : 'Modo produção desligado',
        text: enabled
          ? 'Aplique as alterações antes de iniciar o servidor.'
          : 'Os comandos voltam a rodar direto da pasta original.'
      })
      refresh()
      return info.productionMode
    }
  })
  card.appendChild(production.row)

  const actionsRow = document.createElement('div')
  actionsRow.className = 'deploy-actions'
  const applyBtn = createButton({ label: 'Verificando alterações…', variant: 'secondary', icon: icon('rocket') })
  applyBtn.disabled = true
  const exportBtn = createButton({ label: 'Baixar cópia isolada', variant: 'secondary', icon: icon('download') })
  const openBtn = createButton({ label: 'Abrir cópia isolada', variant: 'secondary', icon: icon('folder') })
  actionsRow.append(applyBtn, exportBtn, openBtn)
  card.appendChild(actionsRow)

  const includeJson = checkRow({
    label: 'Trazer arquivos JSON no deploy',
    hint: 'Desmarcado: JSON de dados do projeto fica fora da cópia. JSON de configuração (.cm-tunnel.json, package.json, tsconfig.json…) e o node_modules sempre vão intactos.',
    onChange: async (enabled) => { const v = (await window.api.deploy.setIncludeJson(project.id, enabled)).deployIncludeJson; refresh(); return v }
  })
  const includeSqlite = checkRow({
    label: 'Trazer banco SQLite no deploy',
    hint: 'Desmarcado: bancos .db/.sqlite ficam fora da cópia, exceto o banco de produção abaixo.',
    onChange: async (enabled) => { const v = (await window.api.deploy.setIncludeSqlite(project.id, enabled)).deployIncludeSqlite; refresh(); return v }
  })
  card.append(includeJson.row, includeSqlite.row)

  // Arquivos de dados ignorados: JSON/SQLite que ficam fora da cópia
  // pra não afetar produção. Ao aplicar, a pessoa pode ACEITAR os
  // que quiser — um a um ou todos de uma vez (Caio, 2027-01-01; o
  // caso foi versao.json ignorado quebrando produção sem o arquivo).
  // Padrão: nenhum selecionado, ignorado continua ignorado. Aceitar
  // copia o da pasta original POR CIMA do de produção, com backup
  // automático do arquivo de produção antes.
  const ignoredHost = document.createElement('div')
  ignoredHost.className = 'deploy-ignored'
  card.appendChild(ignoredHost)
  const selectedIgnored = new Set()
  let lastIgnored = []
  let lastCanApply = false

  function formatSize(bytes) {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`
  }

  function refreshApplyButton() {
    const canApply = lastCanApply || selectedIgnored.size > 0
    applyBtn.disabled = busy || !canApply
    applyBtn.classList.toggle('btn--primary', canApply)
    applyBtn.classList.toggle('btn--secondary', !canApply)
    applyBtn.querySelector('span:last-child').textContent = canApply
      ? (lastInfo?.hasDeployment ? 'Aplicar alterações' : 'Aplicar primeira versão')
      : '✓ Tudo aplicado'
  }

  function renderIgnored(files, snapshotDir) {
    lastIgnored = files || []
    for (const id of [...selectedIgnored]) {
      if (!lastIgnored.some((f) => f.id === id)) selectedIgnored.delete(id)
    }
    ignoredHost.replaceChildren()
    if (lastIgnored.length === 0) return

    const head = document.createElement('div')
    head.className = 'settings-row'
    const headTexts = document.createElement('div')
    const headLabel = document.createElement('div')
    headLabel.className = 'settings-row__label'
    headLabel.textContent = 'Arquivos de dados ignorados no aplicar'
    const headHint = document.createElement('div')
    headHint.className = 'settings-row__hint'
    headHint.textContent =
      'Estes JSON/SQLite de dados ficam fora da cópia isolada pra não afetar produção. ' +
      'Se algum precisa ir (ex.: versao.json), marque pra aceitar ao aplicar: o arquivo da pasta original ' +
      'entra por cima do de produção, com backup automático do arquivo de produção antes. ' +
      'Não marcado continua ignorado. JSON de configuração e .env já viajam e não aparecem aqui.'
    headTexts.append(headLabel, headHint)
    head.append(headTexts, createFolderBadge({ tipo: 'isolada', caminho: snapshotDir }))
    ignoredHost.appendChild(head)

    const allRow = document.createElement('label')
    allRow.className = 'deploy-check-row deploy-ignored__all'
    const allInput = document.createElement('input')
    allInput.type = 'checkbox'
    allInput.checked = selectedIgnored.size === lastIgnored.length
    allInput.indeterminate = selectedIgnored.size > 0 && selectedIgnored.size < lastIgnored.length
    const allTexts = document.createElement('span')
    const allLabel = document.createElement('span')
    allLabel.className = 'settings-row__label'
    allLabel.textContent = `Aceitar todos (${lastIgnored.length})`
    const allHint = document.createElement('span')
    allHint.className = 'settings-row__hint'
    allHint.textContent = 'Marca todos de uma vez, do jeito que estão na pasta original.'
    allTexts.append(allLabel, allHint)
    allRow.append(allInput, allTexts)
    allInput.addEventListener('change', () => {
      selectedIgnored.clear()
      if (allInput.checked) for (const f of lastIgnored) selectedIgnored.add(f.id)
      renderIgnored(lastIgnored, snapshotDir)
      refreshApplyButton()
    })
    ignoredHost.appendChild(allRow)

    const stateText = {
      novo: 'ainda não existe em produção — aceitar leva o da pasta original',
      diferente: '⚠ diferente do de produção — aceitar sobrescreve o de produção (backup antes)',
      igual: 'igual ao de produção'
    }
    for (const file of lastIgnored) {
      const row = document.createElement('label')
      row.className = 'deploy-check-row deploy-ignored__row'
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.checked = selectedIgnored.has(file.id)
      const texts = document.createElement('span')
      const labelEl = document.createElement('span')
      labelEl.className = 'settings-row__label'
      labelEl.textContent = file.id
      const hintEl = document.createElement('span')
      hintEl.className = 'settings-row__hint'
      hintEl.textContent = `${file.kind === 'json' ? 'JSON de dados' : 'Banco SQLite'} · ${formatSize(file.size)} · ${stateText[file.productionState] || file.productionState}`
      texts.append(labelEl, hintEl)
      row.append(input, texts)
      input.addEventListener('change', () => {
        if (input.checked) selectedIgnored.add(file.id)
        else selectedIgnored.delete(file.id)
        renderIgnored(lastIgnored, snapshotDir)
        refreshApplyButton()
      })
      ignoredHost.appendChild(row)
    }
  }

  // Banco designado: viaja por snapshot seguro (WAL) junto do código,
  // independente do checkbox de SQLite acima.
  const dbRow = document.createElement('div')
  dbRow.className = 'settings-row'
  const dbLabelWrap = document.createElement('div')
  dbLabelWrap.innerHTML = `
    <div class="settings-row__label">Banco de produção</div>
    <div class="settings-row__hint">
      O arquivo escolhido aqui é só a semente: na primeira aplicação ele
      é copiado pra cópia isolada e, a partir daí, quem vale é o banco
      de produção, onde o servidor no ar grava. Aplicar alterações
      atualiza o código e PRESERVA os dados de produção — nunca recopia
      o arquivo da pasta original por cima.
    </div>
  `
  const dbSelect = document.createElement('select')
  dbSelect.className = 'field__input deploy-db-select'
  dbSelect.disabled = true
  dbRow.append(dbLabelWrap, dbSelect)
  card.appendChild(dbRow)
  // Estado explícito do banco + o único caminho de substituição:
  // botão próprio, com confirmação mostrando o que se perde.
  const dbStatusEl = document.createElement('div')
  dbStatusEl.className = 'settings-row__hint deploy-db-status'
  card.appendChild(dbStatusEl)
  const replaceDbBtn = createButton({
    label: 'Substituir banco de produção pelo da pasta original…',
    variant: 'secondary'
  })
  replaceDbBtn.classList.add('deploy-db-replace')
  replaceDbBtn.hidden = true
  card.appendChild(replaceDbBtn)

  // Pastas extras: irmã referenciada no código (../siteweb) entra
  // SOZINHA como irmã da cópia — réplica perfeita não pede clique.
  // Aqui só mostra que vai junto; excluir é opt-out, e adicionar à
  // mão continua possível pra pasta não referenciada.
  const extrasRow = document.createElement('div')
  extrasRow.className = 'settings-row'
  const extrasLabelWrap = document.createElement('div')
  extrasLabelWrap.innerHTML = `
    <div class="settings-row__label">Pastas extras</div>
    <div class="settings-row__hint">
      Pasta irmã referenciada no código (ex.: páginas em ../siteweb)
      entra automaticamente a cada aplicar, como irmã da cópia isolada.
      Adicionar à mão só pra pasta que o código não referencia.
    </div>
  `
  const addExtraBtn = createButton({ label: 'Adicionar pasta manualmente', variant: 'secondary', icon: icon('folder') })
  extrasRow.append(extrasLabelWrap, addExtraBtn)
  card.appendChild(extrasRow)
  const extrasHost = document.createElement('div')
  card.appendChild(extrasHost)
  wrap.appendChild(card)

  const historyCard = document.createElement('div')
  historyCard.className = 'card'
  historyCard.innerHTML = `
    <div class="section-title-row">
      <div>
        <div class="section-title">Versões anteriores</div>
        <div class="section-hint">Voltar no tempo restaura só o código e preserva o banco de produção atual. Voltar o banco junto só se você aceitar na opção separada. A versão atual também fica guardada, dá pra voltar pra frente.</div>
      </div>
    </div>
  `
  const historyHost = document.createElement('div')
  historyHost.innerHTML = '<div class="db-tree-empty">Carregando…</div>'
  historyCard.appendChild(historyHost)
  wrap.appendChild(historyCard)

  function setBusy(value, label) {
    busy = value
    applyBtn.disabled = value
    exportBtn.disabled = value
    if (label) applyBtn.querySelector('span:last-child').textContent = label
  }

  async function refresh() {
    try {
      const [info, pending, history] = await Promise.all([
        window.api.deploy.getInfo(project.id),
        window.api.deploy.hasPendingChanges(project.id),
        window.api.deploy.listHistory(project.id)
      ])
      if (disposed) return
      // Rodando ou parado muda a frase ("rodando da cópia" x "ao
      // iniciar, roda da cópia") — busca o estado real dos comandos.
      let running = false
      try {
        const [cmds, statuses] = await Promise.all([
          window.api.commands.list(project.id),
          window.api.processes.listStatuses()
        ])
        const ids = new Set(cmds.map((c) => c.id))
        running = statuses.some((s) => ids.has(s.commandId) && (s.status === 'running' || s.status === 'starting'))
      } catch { /* sem estado: frase de parado */ }
      if (disposed) return
      originHost.replaceChildren(createRunOriginLine(info, running))
      production.input.checked = info.productionMode
      production.input.disabled = false
      includeJson.input.checked = info.deployIncludeJson
      includeJson.input.disabled = false
      includeSqlite.input.checked = info.deployIncludeSqlite
      includeSqlite.input.disabled = false

      // Frase pelo estado real (rodando/parado × produção on/off ×
      // pendência) — nunca "no ar" com o servidor parado.
      statusEl.textContent = fraseStatusProducao(info, pending, running, formatDateTime)
      exportBtn.disabled = busy || !info.hasDeployment
      openBtn.disabled = busy || !info.hasDeployment
      // Botão só chama pra ação quando há o que aplicar: nunca aplicado
      // ou alteração pendente de verdade. Sem pendência ele vira estado.
      lastCanApply = !info.hasDeployment || pending.pending
      lastInfo = info
      renderIgnored(info.ignoredDataFiles || [], info.snapshotDir)
      refreshApplyButton()
      renderExtras(info.extraFolders || [], info.excludedExtraFolders || [])
      renderDbStatus(info)
      await refreshDbSelect(info.productionDbSourcePath)
      renderHistory(history)
    } catch (err) {
      if (disposed) return
      statusEl.textContent = `Não foi possível carregar a produção: ${err?.message || err}`
    }
  }

  function renderExtras(extras, excluded) {
    extrasHost.replaceChildren()
    if (extras.length === 0 && excluded.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'settings-row__hint'
      empty.textContent = 'Nenhuma pasta irmã referenciada no código. Se o servidor usa uma que o código não referencia, adicione manualmente.'
      extrasHost.appendChild(empty)
    }
    for (const extra of extras) {
      const automatica = extra.origin === 'automatica'
      const row = document.createElement('div')
      row.className = 'deploy-history-row'
      const texts = document.createElement('div')
      const nameEl = document.createElement('div')
      nameEl.className = 'settings-row__label'
      nameEl.textContent = `../${extra.name} — vai junto`
      const hint = document.createElement('div')
      hint.className = 'settings-row__hint'
      hint.textContent = automatica
        ? `Detectada no código, entra automaticamente. ${extra.sourcePath}`
        : `Adicionada manualmente. ${extra.sourcePath}`
      texts.append(nameEl, hint)
      const btn = createButton({ label: automatica ? 'Excluir da cópia' : 'Remover', variant: 'secondary' })
      btn.addEventListener('click', async () => {
        try {
          await window.api.deploy.removeExtraFolder(project.id, extra.name)
          showToast({
            title: automatica ? 'Pasta excluída da cópia' : 'Pasta extra removida',
            text: `../${extra.name} sai da cópia no próximo aplicar.`
          })
        } catch (err) {
          showToast({ title: 'Não foi possível excluir', text: err?.message || 'Tente novamente.', variant: 'warn' })
        } finally {
          refresh()
        }
      })
      row.append(texts, btn)
      extrasHost.appendChild(row)
    }
    for (const extra of excluded) {
      const row = document.createElement('div')
      row.className = 'deploy-history-row'
      const texts = document.createElement('div')
      const nameEl = document.createElement('div')
      nameEl.className = 'settings-row__label'
      nameEl.textContent = `../${extra.name} — excluída`
      const hint = document.createElement('div')
      hint.className = 'settings-row__hint'
      hint.textContent = 'O código referencia, mas você excluiu: não vai na cópia isolada.'
      texts.append(nameEl, hint)
      const btn = createButton({ label: 'Incluir de novo', variant: 'secondary' })
      btn.addEventListener('click', async () => {
        try {
          await window.api.deploy.includeExtraFolder(project.id, extra.name)
          showToast({ title: 'Pasta incluída de novo', text: `../${extra.name} volta a entrar automaticamente no próximo aplicar.` })
        } catch (err) {
          showToast({ title: 'Não foi possível incluir', text: err?.message || 'Tente novamente.', variant: 'warn' })
        } finally {
          refresh()
        }
      })
      row.append(texts, btn)
      extrasHost.appendChild(row)
    }
  }

  addExtraBtn.addEventListener('click', async () => {
    try {
      const result = await window.api.deploy.addExtraFolder(project.id)
      if (!result.canceled) showToast({ title: 'Pasta extra adicionada', text: 'Ela entra no próximo aplicar.' })
    } catch (err) {
      showToast({ title: 'Não foi possível adicionar', text: err?.message || 'Tente novamente.', variant: 'warn' })
    } finally {
      refresh()
    }
  })

  function renderDbStatus(info) {
    const db = info.productionDb || {}
    const designated = db.designatedRelativePath
    const deployed = db.deployedRelativePath
    replaceDbBtn.hidden = !(db.hasProductionCopy && (designated || deployed))
    replaceDbBtn.disabled = busy
    replaceDbBtn.querySelector('span:last-child').textContent = designated
      ? 'Substituir banco de produção pelo da pasta original…'
      : 'Apagar cópia de produção preservada…'
    if (!designated && !db.hasProductionCopy) {
      dbStatusEl.textContent = 'Nenhum banco de produção definido. Bancos SQLite ficam fora da cópia, salvo marcar "Trazer banco SQLite no deploy" acima.'
    } else if (designated && !db.hasProductionCopy) {
      dbStatusEl.textContent = `Banco de produção: ${designated}. Na próxima aplicação ele é copiado da pasta original pra cópia isolada (semente). Depois disso, aplicar preserva os dados gravados em produção.`
    } else if (db.designationChanged) {
      dbStatusEl.textContent = `⚠ O seletor mudou: produção grava em ${deployed}, mas o escolhido agora é ${designated}. Aplicar vai pedir confirmação antes de trocar o banco de produção — dado gravado em produção não é trocado sem você confirmar, e um backup é feito antes.`
    } else if (!designated && db.hasProductionCopy) {
      dbStatusEl.textContent = `Nenhum banco designado, mas existe uma cópia de produção preservada (${deployed}) e ela continua na cópia isolada a cada aplicar. Limpar o seletor não apaga dado de produção.`
    } else {
      dbStatusEl.textContent = `Banco de produção ativo: ${deployed || designated} (na cópia isolada). Aplicar alterações mantém esses dados; o arquivo da pasta original não volta por cima.`
    }
  }

  // Única substituição possível: confirmação explícita mostrando o
  // que se perde, backup feito pelo backend antes de trocar.
  async function confirmReplaceDb() {
    const db = lastInfo?.productionDb || {}
    const designated = db.designatedRelativePath
    const deployed = db.deployedRelativePath
    const ok = await confirmAction({
      title: designated ? 'Substituir o banco de produção?' : 'Apagar a cópia de produção?',
      message: designated
        ? `Isso troca o banco de produção (${deployed || designated}, com tudo que o servidor no ar gravou) pelo arquivo da pasta original (${designated}).\n\nO que foi gravado só em produção sai do banco vigente. Antes de trocar, um backup do banco de produção atual é guardado automaticamente.\n\nO servidor precisa estar parado.`
        : `Isso apaga a cópia de produção preservada (${deployed}), com tudo que o servidor no ar gravou.\n\nAntes de apagar, um backup dela é guardado automaticamente.\n\nO servidor precisa estar parado.`,
      confirmLabel: designated ? 'Substituir banco de produção' : 'Apagar cópia de produção',
      danger: true
    })
    return ok
  }

  replaceDbBtn.addEventListener('click', async () => {
    if (busy) return
    if (!(await confirmReplaceDb())) return
    setBusy(true, 'Aplicando…')
    try {
      const result = await window.api.deploy.run(project.id, { replaceProductionDb: true })
      showToast({
        title: result.productionDbAction === 'remove' ? 'Cópia de produção apagada' : 'Banco de produção substituído',
        text: result.productionDbBackup
          ? `Backup do banco anterior guardado: ${result.productionDbBackup}`
          : 'Backup do banco anterior guardado automaticamente.'
      })
    } catch (err) {
      showToast({ title: 'Não foi possível substituir', text: err?.message || 'Tente novamente.', variant: 'warn' })
    } finally {
      setBusy(false)
      refresh()
    }
  })

  async function refreshDbSelect(selectedPath) {
    let paths = []
    try {
      const tree = await loadDataFileTree()
      const collect = (node) => {
        if (!node) return
        if (node.type === 'file' && node.kind === 'sqlite') paths.push(node.path)
        for (const child of node.children || []) collect(child)
      }
      collect(tree)
    } catch { /* sem lista: mantém só a opção atual */ }
    if (selectedPath && !paths.includes(selectedPath)) paths.push(selectedPath)
    dbSelect.replaceChildren()
    const none = document.createElement('option')
    none.value = ''
    none.textContent = 'Nenhum'
    dbSelect.appendChild(none)
    for (const p of paths) {
      const opt = document.createElement('option')
      opt.value = p
      opt.textContent = relativeTo(project.directory, p)
      dbSelect.appendChild(opt)
    }
    dbSelect.value = selectedPath || ''
    dbSelect.disabled = false
  }

  dbSelect.addEventListener('change', async () => {
    const value = dbSelect.value || null
    dbSelect.disabled = true
    try {
      await window.api.deploy.setProductionDbSource(project.id, value)
      showToast({
        title: value ? 'Banco de produção definido' : 'Banco de produção removido do seletor',
        text: value
          ? 'Se já existe dado gravado em produção, aplicar pede confirmação antes de trocar o banco — nada é substituído sem você confirmar.'
          : 'A cópia de produção existente continua preservada; limpar o seletor não apaga dado.'
      })
    } catch (err) {
      showToast({ title: 'Não foi possível definir o banco', text: err?.message || 'Tente novamente.', variant: 'warn' })
    } finally {
      refresh()
    }
  })

  function renderHistory(history) {
    historyHost.replaceChildren()
    if (!history || history.length === 0) {
      historyHost.innerHTML = '<div class="db-tree-empty">Nenhuma versão anterior ainda. Aplique alterações de novo e a versão atual fica guardada aqui.</div>'
      return
    }
    for (const entry of history) {
      const row = document.createElement('div')
      row.className = 'deploy-history-row'
      const texts = document.createElement('div')
      const when = document.createElement('div')
      when.className = 'settings-row__label'
      when.textContent = `Versão de ${formatDateTime(entry.deployedAt)}`
      const hint = document.createElement('div')
      hint.className = 'settings-row__hint'
      const parts = ['Código']
      if (entry.hasProductionDb) parts.push('banco daquela versão (só volta se você aceitar)')
      if (entry.extraFolders?.length) parts.push(`pastas extras (${entry.extraFolders.map((e) => `../${e.name}`).join(', ')})`)
      hint.textContent = parts.join(' + ')
      texts.append(when, hint)
      const btn = createButton({ label: 'Voltar pra esta versão', variant: 'secondary', icon: icon('refreshCw') })
      btn.addEventListener('click', async () => {
        // Padrão: rollback SÓ do código, banco de produção atual
        // preservado. Voltar o banco junto é opção separada, com
        // aviso de que dado gravado depois daquela versão sai da
        // produção ativa — nunca é o padrão nem o Enter.
        const temBanco = Boolean(entry.hasProductionDb || lastInfo?.productionDb?.hasProductionCopy)
        const choice = await confirmAction({
          title: 'Voltar no tempo?',
          message: temBanco
            ? `O código volta pra versão de ${formatDateTime(entry.deployedAt)}.\n\nPor padrão o banco de produção ATUAL é preservado — nenhum dado gravado em produção se perde.\n\nSó se você escolher "Voltar código e banco" o banco também volta pra aquela época, e o que foi gravado depois dela sai da produção ativa (a versão atual fica guardada no histórico, dá pra voltar pra frente).\n\nPare o servidor antes.`
            : `O projeto volta pra versão de ${formatDateTime(entry.deployedAt)}. A versão atual fica guardada no histórico. Pare o servidor antes.`,
          confirmLabel: temBanco ? 'Voltar só o código (banco preservado)' : 'Voltar pra esta versão',
          extraLabel: temBanco ? 'Voltar código e banco' : null,
          extraDanger: true
        })
        if (!choice || busy) return
        const restoreDb = choice === 'extra'
        setBusy(true, 'Voltando…')
        try {
          await window.api.deploy.rollback(project.id, entry.id, { restoreProductionDb: restoreDb })
          showToast({
            title: 'Voltou no tempo',
            text: restoreDb
              ? `Código e banco da versão de ${formatDateTime(entry.deployedAt)} valem agora.`
              : `Código da versão de ${formatDateTime(entry.deployedAt)} vale agora; banco de produção atual preservado.`
          })
        } catch (err) {
          showToast({ title: 'Não foi possível voltar', text: err?.message || 'Tente novamente.', variant: 'warn' })
        } finally {
          setBusy(false)
          refresh()
        }
      })
      row.append(texts, btn)
      historyHost.appendChild(row)
    }
  }

  applyBtn.addEventListener('click', async () => {
    if (busy) return
    // Seletor trocou de arquivo com dado em produção: aplicar vira
    // substituição de banco, então confirma mostrando a perda antes.
    const needsDbConfirm = Boolean(lastInfo?.productionDb?.designationChanged)
    if (needsDbConfirm && !(await confirmReplaceDb())) return
    // Aceitar arquivo ignorado sobrescreve o de produção: confirma
    // nomeando os que vão por cima (backup automático antes).
    const accepted = lastIgnored.filter((f) => selectedIgnored.has(f.id))
    const overwriting = accepted.filter((f) => f.productionState === 'diferente')
    if (overwriting.length > 0) {
      const ok = await confirmAction({
        title: 'Aceitar arquivos por cima dos de produção?',
        message:
          `Estes arquivos da pasta original vão sobrescrever os que estão em produção:\n\n` +
          `${overwriting.map((f) => `• ${f.id}`).join('\n')}\n\n` +
          'Antes de sobrescrever, um backup de cada arquivo de produção é guardado automaticamente. ' +
          'Os não marcados continuam ignorados.\n\nO servidor precisa estar parado.',
        confirmLabel: 'Aplicar e aceitar',
        danger: true
      })
      if (!ok) return
    }
    setBusy(true, 'Aplicando…')
    try {
      const result = await window.api.deploy.run(project.id, {
        ...(needsDbConfirm ? { replaceProductionDb: true } : {}),
        ...(accepted.length > 0 ? { acceptedDataFiles: accepted.map((f) => f.id) } : {})
      })
      selectedIgnored.clear()
      showToast({
        title: 'Alterações aplicadas',
        text: result.acceptedDataFiles?.length
          ? `Aceitos na cópia isolada: ${result.acceptedDataFiles.join(', ')}.` +
            (result.acceptedDataBackup ? ' Backup do que estava em produção guardado automaticamente.' : '')
          : result.productionDbAction === 'preserve'
            ? 'Código atualizado e dados do banco de produção preservados.'
            : result.productionDbAction === 'replace'
              ? `Banco de produção substituído com backup guardado${result.productionDbBackup ? `: ${result.productionDbBackup}` : ''}.`
              : 'A cópia congelada agora é a versão atual da pasta.'
      })
    } catch (err) {
      showToast({ title: 'Não foi possível aplicar', text: err?.message || 'Tente novamente.', variant: 'warn' })
    } finally {
      setBusy(false)
      refresh()
    }
  })

  openBtn.addEventListener('click', async () => {
    try {
      await window.api.deploy.openSnapshot(project.id)
    } catch (err) {
      showToast({ title: 'Não foi possível abrir a cópia', text: err?.message || 'Tente novamente.', variant: 'warn' })
    }
  })

  exportBtn.addEventListener('click', async () => {
    if (busy) return
    setBusy(true)
    try {
      const result = await window.api.deploy.exportFolder(project.id, project.name)
      if (!result.canceled) showToast({ title: 'Cópia isolada baixada', text: result.destDir })
    } catch (err) {
      showToast({ title: 'Não foi possível baixar a cópia', text: err?.message || 'Tente novamente.', variant: 'warn' })
    } finally {
      setBusy(false)
      refresh()
    }
  })

  refresh()
  return { element: wrap, dispose: () => { disposed = true } }
}
