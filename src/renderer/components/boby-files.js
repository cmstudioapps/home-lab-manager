// Aba "Arquivos da Boby": só os scripts que ELA criou (pasta dela,
// fora do projeto). Não é viewer do código do projeto.
import { renderHighlightedCode } from './js-highlight.js'
import { confirmAction } from './confirm-dialog.js'
import { showToast } from './toast.js'

export function createBobyFilesTab({ project }) {
  const root = document.createElement('div')
  root.className = 'boby-files'
  const head = document.createElement('div')
  const title = document.createElement('div'); title.className = 'section-title'; title.textContent = 'Arquivos da Boby'
  const hint = document.createElement('div'); hint.className = 'section-hint'
  hint.textContent = 'Scripts que a Boby criou pra este projeto, guardados fora da pasta do projeto. Clique pra ver o código.'
  const refresh = document.createElement('button'); refresh.type = 'button'; refresh.className = 'btn btn--secondary'; refresh.textContent = 'Atualizar'
  head.append(title, hint, refresh)
  const body = document.createElement('div')
  root.append(head, body)
  let selected = null

  async function load() {
    body.replaceChildren()
    const loading = document.createElement('p'); loading.textContent = 'Carregando…'; body.appendChild(loading)
    try {
      const { arquivos, temporario } = await window.api.agent.listBobyFiles(project.id)
      body.replaceChildren()
      if (temporario) {
        const note = document.createElement('p'); note.className = 'boby-files__note'
        note.textContent = 'Arquivos temporários ligados: script some logo depois de rodar.'
        body.appendChild(note)
      }
      if (!arquivos.length) {
        const empty = document.createElement('p'); empty.className = 'boby-files__empty'
        empty.textContent = temporario
          ? 'Nenhum arquivo guardado. Com temporários ligados, eles somem depois de rodar.'
          : 'A Boby ainda não criou nenhum arquivo neste projeto.'
        body.appendChild(empty); return
      }
      const list = document.createElement('div'); list.className = 'boby-files__list'
      for (const a of arquivos) {
        const btn = document.createElement('button'); btn.type = 'button'
        btn.className = 'boby-files__item' + (a.nome === selected ? ' is-active' : '')
        btn.textContent = `${a.nome} · ${a.tamanho} B · ${new Date(a.modificadoEm).toLocaleString('pt-BR')}`
        btn.addEventListener('click', () => open(a.nome))
        list.appendChild(btn)
      }
      body.appendChild(list)
      const viewer = document.createElement('div'); viewer.className = 'boby-files__viewer'
      body.appendChild(viewer)
      if (selected && arquivos.some((a) => a.nome === selected)) open(selected, viewer)
    } catch (err) {
      body.replaceChildren()
      const e = document.createElement('p'); e.textContent = err?.message || 'Não consegui listar.'; body.appendChild(e)
    }
  }

  async function open(nome, viewerEl) {
    selected = nome
    const viewer = viewerEl || body.querySelector('.boby-files__viewer')
    if (!viewer) return load()
    viewer.replaceChildren()
    try {
      const f = await window.api.agent.readBobyFile(project.id, nome)
      const bar = document.createElement('div'); bar.className = 'boby-files__bar'
      const name = document.createElement('strong'); name.textContent = f.nome
      const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'btn btn--secondary'; copy.textContent = 'Copiar código'
      copy.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(f.codigo); showToast({ title: 'Código copiado', variant: 'info' }) }
        catch { showToast({ title: 'Não consegui copiar', variant: 'warn' }) }
      })
      const del = document.createElement('button'); del.type = 'button'; del.className = 'btn btn--secondary'; del.textContent = 'Apagar'
      del.addEventListener('click', async () => {
        if (!await confirmAction({ title: 'Apagar arquivo da Boby', message: `Apagar ${f.nome}? Só sai o arquivo dela, nada do projeto.`, confirmLabel: 'Apagar', danger: true })) return
        await window.api.agent.deleteBobyFile(project.id, f.nome)
        selected = null; showToast({ title: 'Arquivo apagado', variant: 'info' }); load()
      })
      bar.append(name, copy, del)
      viewer.append(bar, renderHighlightedCode(f.codigo))
      body.querySelectorAll('.boby-files__item').forEach((el) => el.classList.toggle('is-active', el.textContent.startsWith(nome)))
    } catch (err) {
      const e = document.createElement('p'); e.textContent = err?.message || 'Não consegui abrir.'; viewer.appendChild(e)
    }
  }

  refresh.addEventListener('click', load)
  load()
  return { element: root }
}
