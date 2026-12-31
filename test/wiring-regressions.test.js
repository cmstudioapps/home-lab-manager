import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// Guardas de regressão da fiação que não dá pra exercitar em Node puro
// (handlers importam Electron; sections precisam de DOM completo).
// Cada assert trava exatamente o defeito que foi corrigido: se alguém
// reintroduzir a forma quebrada, o teste cai.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(path.join(root, rel), 'utf8')

test('url-monitor: handlers recebem (_event, payload), não o event como payload', () => {
  const src = read('src/main/modules/url-monitor/handlers.js')
  for (const channel of ['monitors:create', 'monitors:setEnabled', 'monitors:delete', 'monitors:checkNow']) {
    assert.match(src, new RegExp(`"${channel}": \\(_event,`), channel)
  }
})

test('preload monitors: passa pelo invoke() que desembrulha o envelope', () => {
  const src = read('src/preload/index.js')
  const block = src.slice(src.indexOf('monitors: {'), src.indexOf('window: {'))
  assert.match(block, /invoke\('monitors:list'\)/)
  assert.match(block, /invoke\('monitors:create', input\)/)
  assert.doesNotMatch(block, /ipcRenderer\.invoke/)
})

test('actions-section: create recebe um objeto com projectId dentro', () => {
  const src = read('src/renderer/components/actions-section.js')
  assert.match(src, /const payload = \{ projectId,/)
  assert.match(src, /window\.api\.actions\.create\(payload\)/)
  assert.doesNotMatch(src, /actions\.create\(projectId,/)
})

test('commands-section: form manual único, com onSaved/onCancel ligados', () => {
  const src = read('src/renderer/components/commands-section.js')
  assert.match(src, /onSaved: async \(\) => \{/)
  assert.match(src, /onCancel: \(\) => showManualForm/)
  assert.match(src, /manualDisclosure\.body\.replaceChildren\(formEl\)/)
  // editar não empilha form novo embaixo do anterior
  assert.doesNotMatch(src, /manualDisclosure\.body\.appendChild\(editForm\)/)
})

test('automations-section: form de criar só depois dos alvos carregarem', () => {
  const src = read('src/renderer/components/automations-section.js')
  assert.match(src, /if \(!formRendered\) \{/)
  // nada de renderizar o form na montagem, com targets ainda vazio
  assert.doesNotMatch(src, /formHost\.appendChild\(renderForm/)
})

test('router: gate do facelock roda antes do handler', () => {
  const src = read('src/main/ipc/router.js')
  const gateAt = src.indexOf('assertChannelAllowed(channel, isLocked())')
  const handlerAt = src.indexOf('await handler(event, ...args)')
  assert.ok(gateAt !== -1 && handlerAt !== -1 && gateAt < handlerAt)
})

test('janela: window-open negado + openExternal só http/https, will-navigate só app', () => {
  const src = read('src/main/index.js')
  assert.match(src, /setWindowOpenHandler/)
  assert.match(src, /if \(isHttpUrl\(url\)\) shell\.openExternal\(url\)/)
  assert.match(src, /return \{ action: 'deny' \}/)
  assert.match(src, /on\('will-navigate'/)
  assert.match(src, /isAllowedAppNavigation\(url,/)
})

test('permissão media: request e check passam pela mesma guarda', () => {
  const src = read('src/main/index.js')
  assert.match(src, /setPermissionRequestHandler/)
  assert.match(src, /setPermissionCheckHandler/)
  assert.equal(src.match(/isMediaPermissionAllowed\(\{/g)?.length, 2)
})

test('XSS monitor-view: nome do processo via textContent, não innerHTML', () => {
  const src = read('src/renderer/views/monitor-view.js')
  assert.doesNotMatch(src, /\$\{p\.name/)
  assert.doesNotMatch(src, /\$\{p\.pid/)
  assert.match(src, /td\.textContent = String\(cell\.text\)/)
})

test('XSS sqlite-view: nome da tabela via textContent, não innerHTML', () => {
  const src = read('src/renderer/views/sqlite-view.js')
  assert.doesNotMatch(src, /\$\{t\.name\}/)
  assert.doesNotMatch(src, /\$\{activeTable\}<\/span>/)
  assert.match(src, /itemName\.textContent = t\.name/)
  assert.match(src, /headingName\.textContent = activeTable/)
})
