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
import { createRunOriginLine } from './run-origin.js'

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

  // Banco designado: viaja por snapshot seguro (WAL) junto do código,
  // independente do checkbox de SQLite acima.
  const dbRow = document.createElement('div')
  dbRow.className = 'settings-row'
  const dbLabelWrap = document.createElement('div')
  dbLabelWrap.innerHTML = `
    <div class="settings-row__label">Banco de produção</div>
    <div class="settings-row__hint">
      Banco que acompanha cada versão aplicada (cópia segura, separada do
      arquivo que você edita). Volta junto ao voltar no tempo.
    </div>
  `
  const dbSelect = document.createElement('select')
  dbSelect.className = 'field__input deploy-db-select'
  dbSelect.disabled = true
  dbRow.append(dbLabelWrap, dbSelect)
  card.appendChild(dbRow)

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
        <div class="section-hint">Voltar no tempo restaura código e banco daquela versão. A versão atual também fica guardada, dá pra voltar pra frente.</div>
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

      if (!info.hasDeployment) {
        statusEl.textContent = info.productionMode
          ? 'Nada aplicado ainda. Clique em "Aplicar alterações" antes de iniciar o servidor.'
          : 'Nada aplicado ainda. Aplique as alterações para congelar a primeira versão.'
      } else if (pending.reason === 'extra-folders-changed') {
        statusEl.textContent = `No ar com a versão de ${formatDateTime(info.lastDeployedAt)}, mas as pastas extras mudaram desde o último aplicar. Clique em "Aplicar alterações" pra cópia voltar a ser réplica completa.`
      } else if (pending.reason === 'copy-filter-outdated') {
        statusEl.textContent = `No ar com a versão de ${formatDateTime(info.lastDeployedAt)}, mas essa cópia foi feita com um filtro antigo que podia tirar arquivos das dependências (node_modules) e JSON de configuração (.cm-tunnel.json). Clique em "Aplicar alterações" pra recopiar completa.`
      } else if (pending.pending) {
        statusEl.textContent = `No ar com a versão de ${formatDateTime(info.lastDeployedAt)} — há alterações na pasta ainda não aplicadas.`
      } else {
        statusEl.textContent = `No ar com a versão de ${formatDateTime(info.lastDeployedAt)}. Nenhuma alteração pendente.`
      }
      exportBtn.disabled = busy || !info.hasDeployment
      openBtn.disabled = busy || !info.hasDeployment
      // Botão só chama pra ação quando há o que aplicar: nunca aplicado
      // ou alteração pendente de verdade. Sem pendência ele vira estado.
      const canApply = !info.hasDeployment || pending.pending
      applyBtn.disabled = busy || !canApply
      applyBtn.classList.toggle('btn--primary', canApply)
      applyBtn.classList.toggle('btn--secondary', !canApply)
      applyBtn.querySelector('span:last-child').textContent = canApply
        ? (info.hasDeployment ? 'Aplicar alterações' : 'Aplicar primeira versão')
        : '✓ Tudo aplicado'

      renderExtras(info.extraFolders || [], info.excludedExtraFolders || [])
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
      showToast({ title: value ? 'Banco de produção definido' : 'Banco de produção removido', text: 'Vale a partir da próxima aplicação de alterações.' })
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
      if (entry.hasProductionDb) parts.push('banco de produção')
      if (entry.extraFolders?.length) parts.push(`pastas extras (${entry.extraFolders.map((e) => `../${e.name}`).join(', ')})`)
      hint.textContent = parts.join(' + ')
      texts.append(when, hint)
      const btn = createButton({ label: 'Voltar pra esta versão', variant: 'secondary', icon: icon('refreshCw') })
      btn.addEventListener('click', async () => {
        const ok = await confirmAction({
          title: 'Voltar no tempo?',
          message: `O projeto volta pra versão de ${formatDateTime(entry.deployedAt)} (código${entry.hasProductionDb ? ' e banco' : ''}). A versão atual fica guardada no histórico. Pare o servidor antes.`,
          confirmLabel: 'Voltar pra esta versão'
        })
        if (!ok || busy) return
        setBusy(true, 'Voltando…')
        try {
          await window.api.deploy.rollback(project.id, entry.id)
          showToast({ title: 'Voltou no tempo', text: `Agora vale a versão de ${formatDateTime(entry.deployedAt)}.` })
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
    setBusy(true, 'Aplicando…')
    try {
      await window.api.deploy.run(project.id)
      showToast({ title: 'Alterações aplicadas', text: 'A cópia congelada agora é a versão atual da pasta.' })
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
