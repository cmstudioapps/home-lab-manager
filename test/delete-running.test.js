import { test } from 'node:test'
import assert from 'node:assert/strict'
import { userData } from './helpers/stubs.mjs'

const { getDb } = await import('../src/main/core/db.js')
const processes = await import('../src/main/modules/processes/manager.js')
const runner = await import('../src/main/modules/actions/runner.js')
const { buildProjectsHandlers } = await import('../src/main/modules/projects/handlers.js')
const { buildActionsHandlers } = await import('../src/main/modules/actions/handlers.js')

const projects = buildProjectsHandlers()
const actions = buildActionsHandlers()
const db = getDb()
const args = JSON.stringify(['-e', 'setInterval(() => {}, 1000)'])
db.prepare("INSERT INTO projects (id, name, directory) VALUES (1, 'p', ?)").run(userData)
db.prepare("INSERT INTO project_commands (id, project_id, label, source, command, args) VALUES (1, 1, 'c', 'manual', ?, ?)").run(process.execPath, args)
db.prepare("INSERT INTO actions (id, project_id, name, command, args) VALUES (1, 1, 'a', ?, ?)").run(process.execPath, args)
test.after(() => Promise.all([processes.stopAll(), runner.stopAll()]))

test('servidor no ar: excluir comando ou projeto é recusado; parado, comando sai', async () => {
  processes.start(1)
  await assert.rejects(projects['commands:delete'](null, 1), /Pare antes/)
  await assert.rejects(projects['projects:delete'](null, 1), /Pare antes/)
  await processes.stop(1)
  assert.deepEqual(await projects['commands:delete'](null, 1), { id: 1 })
})

test('ação rodando: excluir ação ou projeto é recusado; parada, projeto sai', async () => {
  runner.run(1)
  await assert.rejects(actions['actions:delete'](null, 1), /Pare antes/)
  await assert.rejects(projects['projects:delete'](null, 1), /Pare antes/)
  await runner.stop(1)
  assert.deepEqual(await projects['projects:delete'](null, 1), { id: 1 })
})
