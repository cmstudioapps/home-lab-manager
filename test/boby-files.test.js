import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, symlinkSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { listarScriptsDetalhado, lerScriptNode } from '../src/main/modules/agent/node-script.js'
import { tokenizeJs } from '../src/renderer/components/js-highlight.js'

test('highlight tokeniza sem virar HTML', () => {
  const toks = tokenizeJs("const x = '<script>alert(1)</script>' // oi\nreturn 42")
  assert.equal(toks.map(t => t.text).join(''), "const x = '<script>alert(1)</script>' // oi\nreturn 42")
  assert.ok(toks.some(t => t.type === 'keyword' && t.text === 'const'))
  assert.ok(toks.some(t => t.type === 'string' && t.text.includes('<script>')))
  assert.ok(toks.some(t => t.type === 'comment'))
  assert.ok(toks.some(t => t.type === 'number' && t.text === '42'))
  const src = readFileSync(new URL('../src/renderer/components/js-highlight.js', import.meta.url), 'utf8')
  assert.ok(!src.includes('.innerHTML'))
})

test('lista e lê só arquivos dela; symlink recusado', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'boby-files-'))
  writeFileSync(path.join(dir, 'a.js'), 'console.log(1)')
  writeFileSync(path.join(dir, 'nota.txt'), 'x')
  assert.deepEqual((await listarScriptsDetalhado({ scriptsDir: dir })).map(a => a.nome), ['a.js'])
  assert.equal((await lerScriptNode({ scriptsDir: dir, nome: 'a.js' })).codigo, 'console.log(1)')
  symlinkSync('/etc/passwd', path.join(dir, 'link.js'))
  await assert.rejects(() => lerScriptNode({ scriptsDir: dir, nome: 'link.js' }))
  await assert.rejects(() => lerScriptNode({ scriptsDir: dir, nome: '../a.js' }))
})

test('aba dedicada ligada ponta a ponta', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
  assert.ok(read('src/renderer/views/project-detail-view.js').includes("label: 'Arquivos da Boby'"))
  assert.ok(read('src/preload/index.js').includes('listBobyFiles'))
  assert.ok(read('src/main/modules/agent/handlers.js').includes('agent:readBobyFile'))
  const tab = read('src/renderer/components/boby-files.js')
  assert.ok(tab.includes('Copiar código') && tab.includes('confirmAction') && tab.includes('renderHighlightedCode'))
})
