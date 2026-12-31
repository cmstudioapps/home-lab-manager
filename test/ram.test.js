import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { capOutputLine, pushOutputLines, scheduleOutputCleanup, OUTPUT_LINE_CAP } from '../src/main/core/output-buffer.js'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf-8')

test('linha gigante é cortada no buffer', () => {
  const line = capOutputLine('x'.repeat(OUTPUT_LINE_CAP + 5000))
  assert.ok(line.length < OUTPUT_LINE_CAP + 100)
  assert.match(line, /linha cortada/)
  assert.equal(capOutputLine('curta'), 'curta')
})

test('buffer respeita teto de linhas e de tamanho', () => {
  const buf = []
  for (let i = 0; i < 600; i++) pushOutputLines(buf, 'stdout', `linha ${i}\n`, 500)
  assert.equal(buf.length, 500)
  pushOutputLines(buf, 'stderr', 'y'.repeat(100000), 500)
  assert.ok(buf.at(-1).line.length < OUTPUT_LINE_CAP + 100)
})

test('limpeza devolve buffer de entry morta, não de entry rodando', async () => {
  const dead = { status: 'exited', outputBuffer: [{ line: 'a' }] }
  scheduleOutputCleanup(dead, () => true, 5)
  const alive = { status: 'running', outputBuffer: [{ line: 'b' }] }
  scheduleOutputCleanup(alive, () => true, 5)
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(dead.outputBuffer.length, 0)
  assert.equal(alive.outputBuffer.length, 1)
})

test('facelock libera modelos após uso, sem liberar no meio', () => {
  const s = read('src/main/modules/facelock/service.js')
  assert.match(s, /liberarModelos/)
  assert.match(s, /usosFaciais/)
  assert.match(s, /LIBERAR_MODELOS_MS/)
})

test('polling sob demanda: governor/internet sem timer à toa, sampler só árvore gerenciada', () => {
  const gov = read('src/main/modules/projmon/governor.js')
  assert.match(gov, /if \(!live\.enabled\) return \{ running: false/)
  const net = read('src/main/modules/internet/service.js')
  assert.match(net, /refreshReconcileTimer/)
  const sampler = read('src/main/modules/projmon/sampler.js')
  assert.match(sampler, /scanManagedProcStats/)
  assert.doesNotMatch(sampler, /scanAllProcStats/)
  assert.match(sampler, /pruneBookkeeping/)
})

test('pesados preguiçosos: node-pty, systeminformation, tools-llm, xterm', () => {
  assert.doesNotMatch(read('src/main/modules/terminal/manager.js'), /from 'node-pty'/)
  assert.doesNotMatch(read('src/main/modules/metrics/collector.js'), /from 'systeminformation'/)
  assert.doesNotMatch(read('src/main/modules/projmon/governor.js'), /from 'systeminformation'/)
  assert.doesNotMatch(read('src/main/modules/agent/harness.js'), /from 'tools-llm'/)
  const app = read('src/renderer/app.js')
  assert.doesNotMatch(app, /from '\.\/views\/terminal-view\.js'/)
  assert.doesNotMatch(app, /from '\.\/views\/monitor-view\.js'/)
  assert.match(app, /import\('\.\/views\/terminal-view\.js'\)/)
  assert.doesNotMatch(read('src/renderer/views/project-detail-view.js'), /from '\.\/terminal-view\.js'/)
})
