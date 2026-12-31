import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// Guardas do lote deploy+processos que não dá pra exercitar em Node
// puro (Electron/DOM). O comportamento puro (filtro, isInside, JSON)
// tem teste de verdade em deploy-filter/json-fields.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(path.join(root, rel), 'utf8')

test('deploy: fingerprint calculado ANTES da cópia', () => {
  const src = read('src/main/modules/deploy/service.js')
  const deploy = src.slice(src.indexOf('async function deployLocked'))
  const fpAt = deploy.indexOf('await combinedFingerprint(directory, settings)')
  const cpAt = deploy.indexOf('await fs.cp(directory, tmpDir')
  assert.ok(fpAt !== -1 && cpAt !== -1 && fpAt < cpAt)
})

test('deploy: cleanup _tmp em finally e lock por projeto em deploy/rollback', () => {
  const src = read('src/main/modules/deploy/service.js')
  assert.match(src, /\} finally \{\n\s+await fs\.rm\(tmpDir/)
  assert.match(src, /export function deploy\(projectId, deps, options = \{\}\) \{\n\s+return withProjectDeployLock/)
  assert.match(src, /export function rollback\(projectId, snapshotId, deps, options = \{\}\) \{\n\s+return withProjectDeployLock/)
})

test('deploy: meta.id validado em archive/prune/listHistory', () => {
  const src = read('src/main/modules/deploy/service.js')
  assert.match(src, /if \(!isValidSnapshotId\(entry\.name\)\) continue/)
  assert.match(src, /if \(!isValidSnapshotId\(meta\.id\)\) continue/)
  assert.match(src, /if \(!isValidSnapshotId\(meta\.id\) \|\| meta\.id === avoidId\) meta\.id = newSnapshotId\(\)/)
})

test('deploy: settings no meta e troca de banco designado gera pendência', () => {
  const src = read('src/main/modules/deploy/service.js')
  assert.match(src, /deploySettings: \{/)
  assert.match(src, /reason: 'deploy-settings-changed'/)
  assert.match(src, /deployedSettings\.productionDbRelativePath !== currentDbRel/)
})

test('processos: spawn error/close sem exit finaliza (manager e runner)', () => {
  for (const rel of ['src/main/modules/processes/manager.js', 'src/main/modules/actions/runner.js']) {
    const src = read(rel)
    assert.match(src, /if \(!child\.pid\) finalize\(null, null, err\)/, rel)
    assert.match(src, /child\.on\('close', \(code, signal\) => finalize\(code, signal\)\)/, rel)
    assert.match(src, /child\.once\('close', finish\)/, rel)
  }
})

test('processos: watchdog timer com try/catch', () => {
  const src = read('src/main/modules/processes/manager.js')
  const timer = src.slice(src.indexOf('w.timer = setTimeout'))
  assert.match(timer, /try \{\n\s+start\(commandId, \{ fromWatchdog: true \}\)\n\s+\} catch/)
})

test('governor: amostra stale não age e tick não reentra', () => {
  const src = read('src/main/modules/projmon/governor.js')
  assert.match(src, /STALE_SAMPLE_MS/)
  assert.match(src, /Date\.now\(\) - sampleAt > STALE_SAMPLE_MS/)
  assert.match(src, /if \(evaluating\) return/)
  const sampler = read('src/main/modules/projmon/sampler.js')
  assert.match(sampler, /latestByProject\.clear\(\)/)
  assert.match(sampler, /pruneStaleLatest\(new Set\(perProject\.keys\(\)\)\)/)
})

test('automations: intervalMinutes teto 43200 e timer sem overflow', () => {
  const service = read('src/main/modules/automations/service.js')
  assert.match(service, /MAX_INTERVAL_MINUTES = 43200/)
  const scheduler = read('src/main/modules/automations/scheduler.js')
  assert.match(scheduler, /MAX_TIMER_MS = 2147483647/)
  assert.doesNotMatch(scheduler, /setInterval\(\(\) => \{\n\s+dispatch\(automation, 'schedule'\)/)
})

test('monitor: sair da tela para o coletor de métricas', () => {
  const src = read('src/renderer/views/monitor-view.js')
  assert.match(src, /disposed = true/)
  assert.match(src, /window\.api\.metrics\.stop\(\)/)
})

test('governor modal: fechar sem responder nega', () => {
  const src = read('src/renderer/governor-controller.js')
  assert.match(src, /governorRespond\(request\.requestId, false\)/)
  assert.match(src, /modal\.markSettled/)
})

test('args/env: nenhum JSON.parse cru nas colunas', () => {
  for (const rel of [
    'src/main/modules/projects/commands-service.js',
    'src/main/modules/actions/service.js',
    'src/main/modules/automations/service.js'
  ]) {
    assert.doesNotMatch(read(rel), /JSON\.parse\((row|current)\.(args|env)\)/, rel)
  }
})
