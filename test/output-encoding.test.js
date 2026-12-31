import { test } from 'node:test'
import assert from 'node:assert/strict'
import { userData } from './helpers/stubs.mjs'

const { getDb } = await import('../src/main/core/db.js')
const processes = await import('../src/main/modules/processes/manager.js')
const actions = await import('../src/main/modules/actions/runner.js')

// Divide os bytes do "ç" entre duas escritas.
const script = `
  const b = Buffer.from('ação\\n')
  for (const out of [process.stdout, process.stderr]) {
    out.write(b.subarray(0, 2))
    setTimeout(() => out.write(b.subarray(2)), 150)
  }
`
const db = getDb()
const args = JSON.stringify(['-e', script])
db.prepare("INSERT INTO projects (id, name, directory) VALUES (1, 'p', ?)").run(userData)
db.prepare("INSERT INTO project_commands (id, project_id, label, source, command, args) VALUES (1, 1, 'c', 'manual', ?, ?)").run(process.execPath, args)
db.prepare("INSERT INTO actions (id, name, command, args) VALUES (1, 'a', ?, ?)").run(process.execPath, args)

for (const [name, module, run] of [['servidor', processes, processes.start], ['ação rápida', actions, actions.run]]) {
  test(`${name}: acento partido entre dois blocos chega inteiro`, async () => {
    const output = { stdout: '', stderr: '' }
    let off
    const ended = new Promise((resolve) => {
      off = module.onEvent((e) => {
        if (e.type === 'output') output[e.stream] += e.chunk
        if (output.stdout.endsWith('\n') && output.stderr.endsWith('\n')) resolve()
      })
    })
    run(1)
    await ended
    off()
    await module.stopAll()
    assert.deepEqual(output, { stdout: 'ação\n', stderr: 'ação\n' })
  })
}
