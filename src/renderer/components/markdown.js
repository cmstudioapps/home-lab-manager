// Markdown seguro pras mensagens do Boby.
// Nada de innerHTML com texto do modelo: o parser gera uma árvore
// simples e o render monta nós DOM com textContent. HTML cru vira
// texto literal, link só http/https. Marcação incompleta (streaming)
// fica literal até fechar, sem sumir nem piscar.

const INLINE_RE =
  /(`+)([\s\S]*?)\1|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|~~([\s\S]+?)~~|\*([^*\n]+)\*|_([^_\n]+)_|(https?:\/\/[^\s<]+)/g

export function parseInline(text) {
  const nodes = []
  let last = 0
  for (const match of String(text).matchAll(INLINE_RE)) {
    if (match.index > last) nodes.push({ type: 'text', text: text.slice(last, match.index) })
    const [, ticks, code, linkText, linkUrl, boldA, boldB, strike, italicA, italicB, autolink] = match
    if (ticks) nodes.push({ type: 'code', text: code })
    else if (linkUrl) nodes.push({ type: 'link', href: linkUrl, children: parseInline(linkText) })
    else if (boldA ?? boldB) nodes.push({ type: 'strong', children: parseInline(boldA ?? boldB) })
    else if (strike) nodes.push({ type: 'strike', children: parseInline(strike) })
    else if (italicA ?? italicB) nodes.push({ type: 'em', children: parseInline(italicA ?? italicB) })
    else if (autolink) {
      const href = autolink.replace(/[.,;:!?)]+$/, '')
      nodes.push({ type: 'link', href, children: [{ type: 'text', text: href }] })
      const rest = autolink.slice(href.length)
      if (rest) nodes.push({ type: 'text', text: rest })
    }
    last = match.index + match[0].length
  }
  if (last < text.length) nodes.push({ type: 'text', text: text.slice(last) })
  return nodes
}

const isTableDivider = (line) => /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.includes('-')
const splitRow = (line) =>
  line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim())

export function parseMarkdown(source) {
  const lines = String(source ?? '').replace(/\r\n/g, '\n').split('\n')
  const blocks = []
  let paragraph = []
  const flushParagraph = () => {
    if (!paragraph.length) return
    blocks.push({ type: 'paragraph', lines: paragraph.map(parseInline) })
    paragraph = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fence = line.match(/^\s*```(\S*)\s*$/)
    if (fence) {
      flushParagraph()
      const code = []
      i++
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++])
      // Sem fechamento (streaming): o resto é código mesmo assim.
      blocks.push({ type: 'code', lang: fence[1] || '', text: code.join('\n') })
      continue
    }
    if (!line.trim()) { flushParagraph(); continue }
    const heading = line.match(/^(#{1,6})\s+(.*)$/)
    if (heading) {
      flushParagraph()
      blocks.push({ type: 'heading', level: heading[1].length, children: parseInline(heading[2].trim()) })
      continue
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flushParagraph()
      blocks.push({ type: 'hr' })
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      flushParagraph()
      const quoted = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) quoted.push(lines[i++].replace(/^\s*>\s?/, ''))
      i--
      blocks.push({ type: 'blockquote', blocks: parseMarkdown(quoted.join('\n')) })
      continue
    }
    const listItem = line.match(/^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/)
    if (listItem) {
      flushParagraph()
      const ordered = listItem[1] !== undefined
      const items = []
      while (i < lines.length) {
        const item = lines[i].match(/^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/)
        if (!item || (item[1] !== undefined) !== ordered) break
        items.push(parseInline(item[2]))
        i++
      }
      i--
      blocks.push({ type: ordered ? 'ol' : 'ul', items })
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      flushParagraph()
      const head = splitRow(line).map(parseInline)
      const rows = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(splitRow(lines[i++]).map(parseInline))
      i--
      blocks.push({ type: 'table', head, rows })
      continue
    }
    paragraph.push(line)
  }
  flushParagraph()
  return blocks
}

function buildInline(nodes) {
  const fragment = document.createDocumentFragment()
  for (const node of nodes) {
    if (node.type === 'text') fragment.append(node.text)
    else if (node.type === 'code') {
      const el = document.createElement('code')
      el.textContent = node.text
      fragment.append(el)
    } else if (node.type === 'link') {
      const el = document.createElement('a')
      el.href = node.href
      el.target = '_blank'
      el.rel = 'noopener noreferrer'
      el.append(buildInline(node.children))
      fragment.append(el)
    } else {
      const el = document.createElement(node.type === 'strong' ? 'strong' : node.type === 'em' ? 'em' : 's')
      el.append(buildInline(node.children))
      fragment.append(el)
    }
  }
  return fragment
}

function buildBlocks(blocks) {
  const fragment = document.createDocumentFragment()
  for (const block of blocks) {
    if (block.type === 'paragraph') {
      const p = document.createElement('p')
      block.lines.forEach((line, index) => {
        if (index) p.append(document.createElement('br'))
        p.append(buildInline(line))
      })
      fragment.append(p)
    } else if (block.type === 'heading') {
      const el = document.createElement(`h${Math.min(block.level + 2, 6)}`)
      el.append(buildInline(block.children))
      fragment.append(el)
    } else if (block.type === 'code') {
      const pre = document.createElement('pre')
      const code = document.createElement('code')
      if (block.lang) code.dataset.lang = block.lang
      code.textContent = block.text
      pre.append(code)
      fragment.append(pre)
    } else if (block.type === 'ul' || block.type === 'ol') {
      const list = document.createElement(block.type)
      for (const item of block.items) {
        const li = document.createElement('li')
        li.append(buildInline(item))
        list.append(li)
      }
      fragment.append(list)
    } else if (block.type === 'blockquote') {
      const quote = document.createElement('blockquote')
      quote.append(buildBlocks(block.blocks))
      fragment.append(quote)
    } else if (block.type === 'table') {
      const table = document.createElement('table')
      const thead = document.createElement('thead')
      const headRow = document.createElement('tr')
      for (const cell of block.head) {
        const th = document.createElement('th')
        th.append(buildInline(cell))
        headRow.append(th)
      }
      thead.append(headRow)
      const tbody = document.createElement('tbody')
      for (const row of block.rows) {
        const tr = document.createElement('tr')
        for (const cell of row) {
          const td = document.createElement('td')
          td.append(buildInline(cell))
          tr.append(td)
        }
        tbody.append(tr)
      }
      table.append(thead, tbody)
      fragment.append(table)
    } else if (block.type === 'hr') {
      fragment.append(document.createElement('hr'))
    }
  }
  return fragment
}

export function renderMarkdown(text) {
  return buildBlocks(parseMarkdown(text))
}
