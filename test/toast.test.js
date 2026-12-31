import { test, before } from 'node:test'
import assert from 'node:assert/strict'

// DOM mínimo pra exercitar o toast de verdade em Node: elementos com
// classList/append/textContent e o escapeHtml dele (textContent ->
// innerHTML escapado, como no navegador).
class FakeElement {
  constructor(tag) {
    this.tagName = tag
    this.children = []
    this.className = ''
    this._textContent = ''
    this._innerHTML = null
    this.classList = {
      _set: new Set(),
      add: (c) => this.classList._set.add(c),
      remove: (c) => this.classList._set.delete(c),
      contains: (c) => this.classList._set.has(c)
    }
  }
  set textContent(value) {
    this._textContent = String(value ?? '')
    this._innerHTML = null
  }
  get textContent() {
    return this._textContent
  }
  set innerHTML(value) {
    this._innerHTML = String(value)
  }
  get innerHTML() {
    if (this._innerHTML !== null) return this._innerHTML
    return this._textContent
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
  }
  appendChild(child) {
    this.children.push(child)
    return child
  }
  append(...children) {
    this.children.push(...children)
  }
  setAttribute() {}
  addEventListener() {}
  remove() {
    this.removed = true
  }
  contains(el) {
    return this.children.includes(el)
  }
}

let showToast
let body

before(async () => {
  body = new FakeElement('body')
  globalThis.document = {
    body,
    createElement: (tag) => new FakeElement(tag)
  }
  globalThis.window = { matchMedia: () => ({ matches: true }) }
  globalThis.requestAnimationFrame = (fn) => fn()
  ;({ showToast } = await import('../src/renderer/components/toast.js'))
})

function lastToast() {
  const host = body.children[body.children.length - 1]
  return host.children[host.children.length - 1]
}

test('forma curta showToast(texto, "success") mostra o texto', () => {
  const { dismiss } = showToast('Botão criado.', 'success')
  const el = lastToast()
  assert.match(el.innerHTML, /Botão criado\./)
  assert.match(el.className, /toast--info/)
  dismiss()
})

test('forma curta com "warn" mantém o visual de aviso', () => {
  const { dismiss } = showToast('Algo falhou.', 'warn')
  const el = lastToast()
  assert.match(el.innerHTML, /Algo falhou\./)
  assert.match(el.className, /toast--warn/)
  dismiss()
})

test('forma objeto continua funcionando', () => {
  const { dismiss } = showToast({ title: 'Título', text: 'Detalhe', variant: 'warn' })
  const el = lastToast()
  assert.match(el.innerHTML, /Título/)
  assert.match(el.innerHTML, /Detalhe/)
  assert.match(el.className, /toast--warn/)
  dismiss()
})

test('título com HTML é escapado, não vira markup', () => {
  const { dismiss } = showToast('<img src=x onerror=alert(1)>', 'success')
  const el = lastToast()
  assert.doesNotMatch(el.innerHTML, /<img/)
  assert.match(el.innerHTML, /&lt;img/)
  dismiss()
})
