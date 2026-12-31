import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { classificarCwdAcao, resolverCwdAcao } from '../src/main/modules/actions/origin.js'

const base = {
  projectDirectory: '/home/caio/Documentos/classeid/serverCenter',
  snapshotDir: '/home/caio/.config/home-lab-manager/deployments/6/current',
  productionMode: true,
  hasDeployment: true
}

test('cwd padrão (vazio ou pasta original gravada) segue a origem', () => {
  assert.equal(classificarCwdAcao({ cwd: null, projectDirectory: base.projectDirectory }), 'vigente')
  assert.equal(
    classificarCwdAcao({ cwd: base.projectDirectory, projectDirectory: base.projectDirectory }),
    'vigente'
  )
  assert.equal(
    classificarCwdAcao({ cwd: base.projectDirectory + '/sub', projectDirectory: base.projectDirectory }),
    'vigente'
  )
  assert.equal(
    classificarCwdAcao({ cwd: '/home/caio/backup', projectDirectory: base.projectDirectory }),
    'customizado'
  )
  // pasta irmã com prefixo parecido não é dentro do projeto
  assert.equal(
    classificarCwdAcao({ cwd: base.projectDirectory + '-copia', projectDirectory: base.projectDirectory }),
    'customizado'
  )
})

test('rodando em produção: ação roda na cópia isolada', () => {
  const r = resolverCwdAcao({ ...base, cwd: base.projectDirectory, running: true })
  assert.equal(r.tipo, 'isolada')
  assert.equal(r.cwd, base.snapshotDir)
})

test('rodando na original: ação roda nela', () => {
  const r = resolverCwdAcao({ ...base, cwd: null, running: true, productionMode: false })
  assert.equal(r.tipo, 'original')
  assert.equal(r.cwd, base.projectDirectory)
})

test('parado com cópia: pergunta; escolha decide; subpasta acompanha', () => {
  assert.equal(resolverCwdAcao({ ...base, cwd: null, running: false }).precisaEscolher, true)
  const iso = resolverCwdAcao({ ...base, cwd: base.projectDirectory + '/scripts', running: false, escolha: 'isolada' })
  assert.equal(iso.cwd, base.snapshotDir + '/scripts')
  const orig = resolverCwdAcao({ ...base, cwd: null, running: false, escolha: 'original' })
  assert.equal(orig.cwd, base.projectDirectory)
})

test('automação parada segue o modo produção, sem perguntar', () => {
  const r = resolverCwdAcao({ ...base, cwd: null, running: false, escolha: 'automatico' })
  assert.equal(r.tipo, 'isolada')
  const dev = resolverCwdAcao({ ...base, cwd: null, running: false, escolha: 'automatico', productionMode: false })
  assert.equal(dev.tipo, 'original')
})

test('sem cópia: original; cwd customizado fora da árvore é fixo', () => {
  const sem = resolverCwdAcao({ ...base, cwd: null, running: false, hasDeployment: false, snapshotDir: null })
  assert.equal(sem.cwd, base.projectDirectory)
  const fixo = resolverCwdAcao({ ...base, cwd: '/home/caio/backup', running: true })
  assert.equal(fixo.tipo, 'customizado')
  assert.equal(fixo.cwd, '/home/caio/backup')
})

test('fiação: runner, automação, UI e abrir pasta usam a origem vigente', () => {
  const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8')
  assert.match(read('src/main/modules/actions/runner.js'), /resolverCwdAcao/)
  assert.match(read('src/main/modules/automations/scheduler.js'), /'automatico'/)
  assert.match(read('src/renderer/components/actions-section.js'), /decidirPastaTerminal\(origemInfo, origemRunning, origemStatuses\)/)
  assert.match(read('src/renderer/views/project-detail-view.js'), /escolherPastaDoProjeto\(project\)/)
  assert.match(read('src/renderer/views/projects-view.js'), /escolherPastaDoProjeto\(project\)/)
  assert.match(read('src/main/modules/processes/manager.js'), /cwd: cwd \|\| null/)
  assert.match(read('src/main/modules/agent/tools.js'), /ondeEfetivo/)
})
