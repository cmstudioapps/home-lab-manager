import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, symlinkSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { planPackageJsonEdit, applyPackageJsonEdit, diffTexto } from '../src/main/modules/agent/package-json-edit.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const PKG = '{\n  "name": "app",\n  "scripts": {\n    "start": "node server.js"\n  }\n}\n'

function projeto() {
  const dir = mkdtempSync(path.join(tmpdir(), 'boby-pkg-'))
  writeFileSync(path.join(dir, 'package.json'), PKG)
  return { dir, backupDir: path.join(dir, '..', `backups-${path.basename(dir)}`) }
}

test('plano: troca, insere e apaga por linha, resto intacto', () => {
  const { novoConteudo, diff } = planPackageJsonEdit(PKG, [
    { linha: 4, novoTexto: '    "start": "node index.js",' },
    { inserirApos: 4, novoTexto: '    "dev": "node --watch index.js"' }
  ])
  assert.match(novoConteudo, /"start": "node index\.js",/)
  assert.match(novoConteudo, /"dev": "node --watch index\.js"/)
  assert.equal(JSON.parse(novoConteudo).scripts.dev, 'node --watch index.js')
  assert.equal(diff.length, 2)
  assert.match(diffTexto(diff), /- +"start": "node server\.js"/)
  const apagado = planPackageJsonEdit(novoConteudo, [{ linha: 4, novoTexto: '    "start": "node index.js"' }, { linha: 5, novoTexto: null }])
  assert.doesNotMatch(apagado.novoConteudo, /"dev"/)
})

test('plano recusa: arquivo inteiro, JSON inválido, linha errada/duplicada', () => {
  assert.throws(() => planPackageJsonEdit(PKG, [{ linha: 1, novoTexto: '{\n"name":"x"\n}' }]), /UMA linha só/)
  assert.throws(() => planPackageJsonEdit(PKG, [{ linha: 2, novoTexto: '  "name": app,' }]), /não é JSON válido/)
  assert.throws(() => planPackageJsonEdit(PKG, [{ linha: 99, novoTexto: 'x' }]), /não existe/)
  assert.throws(() => planPackageJsonEdit(PKG, [
    { linha: 2, novoTexto: '  "name": "b",' },
    { linha: 2, novoTexto: '  "name": "c",' }
  ]), /duas vezes/)
  assert.throws(() => planPackageJsonEdit('{quebrado', [{ linha: 1, novoTexto: '{}' }]), /atual não é JSON válido/)
  assert.throws(() => planPackageJsonEdit(PKG, []), /Faltou a lista/)
  assert.throws(
    () => planPackageJsonEdit(PKG, Array.from({ length: 21 }, (_, i) => ({ inserirApos: 0, novoTexto: `${i}` }))),
    /no máximo 20/
  )
})

test('aplicar: negou na tela = não escreve nem faz backup', async () => {
  const { dir, backupDir } = projeto()
  const r = await applyPackageJsonEdit({
    rootDir: dir,
    edicoes: [{ linha: 2, novoTexto: '  "name": "outro",' }],
    confirm: async () => false,
    backupDir
  })
  assert.equal(r.aplicado, false)
  assert.equal(readFileSync(path.join(dir, 'package.json'), 'utf8'), PKG)
  assert.equal(existsSync(backupDir), false)
})

test('aplicar: aprovado grava, backup tem o anterior, sem temporário sobrando', async () => {
  const { dir, backupDir } = projeto()
  let diffVisto = null
  const r = await applyPackageJsonEdit({
    rootDir: dir,
    edicoes: [{ linha: 4, novoTexto: '    "start": "node index.js"' }],
    confirm: async (diff) => { diffVisto = diff; return true },
    backupDir
  })
  assert.equal(r.aplicado, true)
  assert.equal(diffVisto[0].antes, '    "start": "node server.js"')
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts.start, 'node index.js')
  assert.equal(readFileSync(r.backupPath, 'utf8'), PKG)
  assert.deepEqual(readdirSync(dir), ['package.json'])
})

test('aplicar: symlink pra fora e mudança durante a confirmação abortam', async () => {
  const { dir, backupDir } = projeto()
  const fora = path.join(dir, '..', `fora-${path.basename(dir)}.json`)
  writeFileSync(fora, PKG)
  const { unlinkSync } = await import('node:fs')
  unlinkSync(path.join(dir, 'package.json'))
  symlinkSync(fora, path.join(dir, 'package.json'))
  await assert.rejects(
    applyPackageJsonEdit({ rootDir: dir, edicoes: [{ linha: 2, novoTexto: '  "name": "x",' }], confirm: async () => true, backupDir }),
    /link pra outro arquivo/
  )
  assert.equal(readFileSync(fora, 'utf8'), PKG)

  const p2 = projeto()
  await assert.rejects(
    applyPackageJsonEdit({
      rootDir: p2.dir,
      edicoes: [{ linha: 2, novoTexto: '  "name": "x",' }],
      confirm: async () => { writeFileSync(path.join(p2.dir, 'package.json'), PKG.replace('"app"', '"mexido"')); return true },
      backupDir: p2.backupDir
    }),
    /mudou enquanto você decidia/
  )
  assert.match(readFileSync(path.join(p2.dir, 'package.json'), 'utf8'), /"mexido"/)
})

test('fiação: tool com selo+diff, fora do autônomo, manual e prompt atualizados', () => {
  const tools = readFileSync(path.join(root, 'src/main/modules/agent/tools.js'), 'utf8')
  assert.match(tools, /editar_package_json\(params, info\)/)
  assert.match(tools, /pasta: pastaInfo\(project, isolada \? 'isolada' : 'original'\),\s*\n\s*diff/)
  assert.match(tools, /ACTION_TOOLS = new Set\(SENSITIVE_TOOLS\)/)
  const gate = readFileSync(path.join(root, 'src/main/modules/agent/permission-gate.js'), 'utf8')
  assert.match(gate, /'editar_package_json'/)
  const service = readFileSync(path.join(root, 'src/main/modules/agent/service.js'), 'utf8')
  assert.match(service, /backupDir: path\.join\(app\.getPath\('userData'\), 'boby-backups'/)
  assert.match(service, /com UMA exceção: editar o package\.json por linha/)
  const panel = readFileSync(path.join(root, 'src/renderer/components/agent-panel.js'), 'utf8')
  assert.match(panel, /agent-confirm__diff-line--out/)
  const manual = readFileSync(path.join(root, 'manual/boby.md'), 'utf8')
  assert.match(manual, /única escrita é editar o package\.json por linha/)
  assert.doesNotMatch(manual, /mas nunca altera arquivo/)
})
