import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf-8')

test('calibração igual à página de scan do ClasseID', () => {
  const s = read('src/main/modules/facelock/service.js')
  assert.match(s, /largura < 0\.32 \|\| altura < 0\.55/)
  assert.match(s, /\(centroX - 0\.5\) \/ 0\.14/)
  assert.match(s, /\(centroY - 0\.5\) \/ 0\.26/)
  assert.match(s, /estimarIdade\(frame, \{ includeDescriptor: false \}\)/)
})

test('erro de motor não vira "imagem ilegível": log + motivo próprio', () => {
  const s = read('src/main/modules/facelock/service.js')
  assert.match(s, /modelo-indisponivel/)
  assert.match(s, /console\.error\(`\[facelock\]/)
  assert.match(s, /classificarErroFacial/)
  // nada de catch vazio escondendo a causa
  assert.doesNotMatch(s, /catch \{\s*return \{ ok: false, reason: 'invalid-image'/)
})

test('feedback ao vivo no cadastro: poll de posição, captura só alinhado', () => {
  const settings = read('src/renderer/components/face-lock-settings.js')
  assert.match(settings, /checkPosition/)
  assert.match(settings, /setInterval\(checkPositionOnce, 900\)/)
  assert.match(settings, /!faceAligned/)
  assert.match(settings, /enroll-position/)
  const handlers = read('src/main/modules/facelock/handlers.js')
  assert.match(handlers, /facelock:checkPosition/)
  const preload = read('src/preload/index.js')
  assert.match(preload, /checkPosition/)
})

test('oval com tamanho fixo 3/4, flex não estica', () => {
  const css = read('src/renderer/styles/facelock.css')
  assert.match(css, /\.face-camera \{[^}]*width: 220px;[^}]*height: 293px;[^}]*flex: none;/s)
})

test('binário tfjs garantido no postinstall e obrigatório no dist', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.match(pkg.scripts.postinstall, /ensure-tfjs-binding/)
  assert.match(pkg.scripts.dist, /ensure-tfjs-binding\.mjs --obrigatorio/)
  const script = read('scripts/ensure-tfjs-binding.mjs')
  assert.match(script, /tfjs_binding\.node/)
})
