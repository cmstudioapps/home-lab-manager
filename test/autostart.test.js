import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { userData } from './helpers/stubs.mjs'

const { getOpenAtLogin, setOpenAtLogin } = await import('../src/main/core/autostart.js')

const skip = process.platform !== 'linux' && 'arquivo .desktop é só no Linux'
process.env.XDG_CONFIG_HOME = userData
const file = path.join(userData, 'autostart', 'home-lab-manager.desktop')
const execLine = () => readFileSync(file, 'utf8').split('\n').find((l) => l.startsWith('Exec='))

test('Exec leva aspas: o .deb instala em pasta com espaço', { skip }, () => {
  process.execPath = '/opt/Home Lab Manager/home-lab-manager'
  assert.equal(setOpenAtLogin(true), true)
  assert.equal(execLine(), 'Exec="/opt/Home Lab Manager/home-lab-manager"')
  assert.equal(setOpenAtLogin(false), false)
})

test('caracteres reservados do Exec são escapados', { skip }, () => {
  process.execPath = '/opt/a$b%c/app'
  assert.equal(setOpenAtLogin(true), true)
  assert.equal(execLine(), 'Exec="/opt/a\\\\$b%%c/app"')
})

test('entrada antiga sem aspas aparece desligada e ligar conserta', { skip }, () => {
  process.execPath = '/opt/Home Lab Manager/home-lab-manager'
  writeFileSync(file, '[Desktop Entry]\nExec=/opt/Home Lab Manager/home-lab-manager\n')
  assert.equal(getOpenAtLogin(), false)
  assert.equal(setOpenAtLogin(true), true)
})
