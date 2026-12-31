// Aba "Arquivos da Boby": só os scripts que ELA criou, na pasta
// dela, fora do projeto. Não é viewer do código do projeto — a
// tela deixa isso óbvio pra quem não é técnico: lista à esquerda,
// código à direita, e o aviso de onde esses arquivos vivem.
import { renderHighlightedCode } from './js-highlight.js'
import { confirmAction } from './confirm-dialog.js'
import { showToast } from './toast.js'

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

function tamanhoHumano(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`
}

function quando(ms) {
  const diff = Date.now() - ms
  const min = Math.floor(diff / 60000)
  if (min < 1) return 'agora há pouco'
  if (min < 60) return `há ${min} min`
  const h = Math.floor(min / 60)
  if (h < 24) return `há ${h} h`
  const d = Math.floor(h / 24)
  if (d < 30) return `há ${d} dia${d > 1 ? 's' : ''}`
  return new Date(ms).toLocaleDateString('pt-BR')
}

export function createBobyFilesTab({ project }) {
  const root = el('div', 'boby-files')

  // Cabeçalho: o que é, onde fica, e que não mistura com o projeto.
  const head = el('div', 'boby-files__head')
  const headText = el('div')
  const titleRow = el('div', 'boby-files__title-row')
  titleRow.append(
    el('div', 'section-title', 'Arquivos da Boby'),
    el('span', 'boby-files__badge', 'fora da pasta do projeto')
  )
  const hint = el('div', 'section-hint',
    'Scripts que a Boby criou pra este projeto. Eles ficam guardados numa pasta só dela, separados dos seus arquivos — nada aqui entra no projeto nem no deploy.')
  headText.append(titleRow, hint)
  const refresh = el('button', 'btn btn--secondary', 'Atualizar')
  refresh.type = 'button'
  head.append(headText, refresh)

  const body = el('div', 'boby-files__body')
  root.append(head, body)
  let selected = null

  function estadoVazio(temporario) {
    const box = el('div', 'boby-files__empty')
    box.append(
      el('div', 'boby-files__empty-icon', '{ }'),
      el('strong', null, temporario ? 'Nenhum arquivo guardado' : 'A Boby ainda não criou nenhum arquivo'),
      el('p', null, temporario
        ? 'Os arquivos temporários estão ligados nos Ajustes: cada script some logo depois de rodar. Desligue lá se quiser que eles fiquem guardados aqui.'
        : 'Quando você pedir pra Boby criar um script no chat, ele aparece aqui pra você ver o código.'),
      el('p', 'boby-files__empty-hint', 'Exemplo: peça no chat “cria um script pra conferir se o servidor responde”.')
    )
    return box
  }

  function estadoErro(mensagem) {
    const box = el('div', 'boby-files__empty boby-files__empty--erro')
    const retry = el('button', 'btn btn--secondary', 'Tentar de novo')
    retry.type = 'button'
    retry.addEventListener('click', load)
    box.append(el('strong', null, 'Não consegui carregar'), el('p', null, mensagem), retry)
    return box
  }

  async function load() {
    body.replaceChildren(el('p', 'boby-files__loading', 'Carregando os arquivos da Boby…'))
    try {
      const { arquivos, temporario } = await window.api.agent.listBobyFiles(project.id)
      body.replaceChildren()
      if (temporario && arquivos.length) {
        body.appendChild(el('p', 'boby-files__note',
          '⏱ Arquivos temporários ligados: script novo some logo depois de rodar.'))
      }
      if (!arquivos.length) {
        body.appendChild(estadoVazio(temporario))
        return
      }

      const layout = el('div', 'boby-files__layout')
      const listWrap = el('div', 'boby-files__list-wrap')
      listWrap.appendChild(el('div', 'boby-files__list-label',
        `${arquivos.length} arquivo${arquivos.length > 1 ? 's' : ''} dela — clique pra ver o código`))
      const list = el('div', 'boby-files__list')
      for (const a of arquivos) {
        const btn = el('button', 'boby-files__item' + (a.nome === selected ? ' is-active' : ''))
        btn.type = 'button'
        btn.dataset.nome = a.nome
        const main = el('span', 'boby-files__item-main')
        main.append(
          el('span', 'boby-files__item-icon', 'JS'),
          el('span', 'boby-files__item-name', a.nome)
        )
        const meta = el('span', 'boby-files__item-meta', `${tamanhoHumano(a.tamanho)} · ${quando(a.modificadoEm)}`)
        btn.append(main, meta, el('span', 'boby-files__item-chevron', '›'))
        btn.addEventListener('click', () => open(a.nome))
        list.appendChild(btn)
      }
      listWrap.appendChild(list)

      const viewer = el('div', 'boby-files__viewer')
      viewer.appendChild(el('div', 'boby-files__placeholder',
        '👈 Escolha um arquivo da lista pra ver o código dele aqui.'))
      layout.append(listWrap, viewer)
      body.appendChild(layout)

      const inicial = arquivos.some((a) => a.nome === selected) ? selected : arquivos[0].nome
      open(inicial)
    } catch (err) {
      body.replaceChildren(estadoErro(err?.message || 'Algo deu errado ao listar.'))
    }
  }

  async function open(nome) {
    selected = nome
    body.querySelectorAll('.boby-files__item').forEach((item) => {
      item.classList.toggle('is-active', item.dataset.nome === nome)
    })
    const viewer = body.querySelector('.boby-files__viewer')
    if (!viewer) return load()
    viewer.replaceChildren(el('p', 'boby-files__loading', `Abrindo ${nome}…`))
    try {
      const f = await window.api.agent.readBobyFile(project.id, nome)
      const linhas = f.codigo ? f.codigo.split('\n').length : 0
      const bar = el('div', 'boby-files__bar')
      const info = el('div', 'boby-files__bar-info')
      info.append(
        el('strong', null, f.nome),
        el('span', 'boby-files__bar-meta',
          `${linhas} linha${linhas === 1 ? '' : 's'} · ${tamanhoHumano(f.tamanho)} · só leitura, arquivo dela fora do projeto`)
      )
      const copy = el('button', 'btn btn--secondary', 'Copiar código')
      copy.type = 'button'
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(f.codigo)
          copy.textContent = '✓ Copiado'
          showToast({ title: 'Código copiado', variant: 'info' })
          setTimeout(() => { copy.textContent = 'Copiar código' }, 2000)
        } catch {
          showToast({ title: 'Não consegui copiar', variant: 'warn' })
        }
      })
      const del = el('button', 'btn btn--secondary boby-files__delete', 'Apagar')
      del.type = 'button'
      del.addEventListener('click', async () => {
        if (!await confirmAction({
          title: 'Apagar arquivo da Boby',
          message: `Apagar ${f.nome}? Sai só o arquivo dela, guardado fora do projeto. Nada do seu projeto é tocado.`,
          confirmLabel: 'Apagar',
          danger: true
        })) return
        await window.api.agent.deleteBobyFile(project.id, f.nome)
        selected = null
        showToast({ title: 'Arquivo da Boby apagado', variant: 'info' })
        load()
      })
      bar.append(info, copy, del)
      viewer.replaceChildren(bar, renderHighlightedCode(f.codigo))
    } catch (err) {
      viewer.replaceChildren(estadoErro(err?.message || 'Não consegui abrir esse arquivo.'))
    }
  }

  refresh.addEventListener('click', load)
  load()
  return { element: root }
}
