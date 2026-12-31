// O bloqueio facial depende do binário nativo do tfjs-node
// (tfjs_binding.node, N-API). O `electron-builder install-app-deps`
// do postinstall tenta rebuildar dependências nativas e pode deixar
// a pasta lib/napi-v8 vazia — o app empacotava sem o binário e o
// cadastro de rosto falhava com "não consegui ler a imagem", sem
// dizer que o motor nem carregou (print do Caio, 2026-12-31).
//
// Este script garante o binário: se faltar, roda o instalador do
// próprio tfjs-node (baixa o pré-compilado). No `dist` ele é
// obrigatório — sem binário, o build para com erro claro em vez de
// gerar um .deb com facelock quebrado.

import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const tfjsDir = path.join(root, 'node_modules', '@tensorflow', 'tfjs-node')
const binding = path.join(tfjsDir, 'lib', 'napi-v8', 'tfjs_binding.node')
const obrigatorio = process.argv.includes('--obrigatorio')

if (existsSync(binding)) {
  console.log('[facelock] tfjs_binding.node presente.')
  process.exit(0)
}

console.log('[facelock] tfjs_binding.node ausente — baixando o pré-compilado do tfjs-node…')
const binDir = path.join(root, 'node_modules', '.bin')
const resultado = spawnSync(process.execPath, [path.join(tfjsDir, 'scripts', 'install.js')], {
  cwd: tfjsDir,
  stdio: 'inherit',
  env: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}` }
})

if (existsSync(binding)) {
  console.log('[facelock] tfjs_binding.node restaurado.')
  process.exit(0)
}

const msg = '[facelock] tfjs_binding.node continua ausente: o bloqueio facial NÃO vai funcionar neste pacote.'
if (obrigatorio) {
  console.error(`${msg} Build interrompido — confira a rede e rode npm install de novo.`)
  process.exit(1)
}
console.warn(`${msg} (postinstall: seguindo; o dist vai barrar.)`)
process.exit(resultado.status === 0 ? 0 : 0)
