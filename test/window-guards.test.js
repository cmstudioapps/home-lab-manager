import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isHttpUrl,
  isAllowedAppNavigation,
  isMediaPermissionAllowed
} from '../src/main/core/window-guards.js'

test('openExternal: só http/https sai pro navegador do sistema', () => {
  assert.equal(isHttpUrl('https://exemplo.com/x'), true)
  assert.equal(isHttpUrl('http://localhost:3000'), true)
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,oi', 'smb://x', '', null, 'não é url']) {
    assert.equal(isHttpUrl(url), false, String(url))
  }
})

const appFileUrl = 'file:///opt/home-lab/out/renderer/index.html'

test('will-navigate produção: só o index do app (hash de rota ok)', () => {
  assert.equal(isAllowedAppNavigation(appFileUrl, { appFileUrl }), true)
  assert.equal(isAllowedAppNavigation(`${appFileUrl}#/projects`, { appFileUrl }), true)
  for (const url of [
    'https://exemplo.com/',
    'file:///etc/passwd',
    'file:///opt/home-lab/out/renderer/outro.html',
    'javascript:alert(1)',
    'data:text/html,oi',
    ''
  ]) {
    assert.equal(isAllowedAppNavigation(url, { appFileUrl }), false, url)
  }
})

test('will-navigate dev: só a origem do dev server', () => {
  const devServerUrl = 'http://localhost:5173/'
  assert.equal(isAllowedAppNavigation('http://localhost:5173/#/monitor', { appFileUrl, devServerUrl }), true)
  assert.equal(isAllowedAppNavigation('http://localhost:9999/', { appFileUrl, devServerUrl }), false)
  assert.equal(isAllowedAppNavigation(appFileUrl, { appFileUrl, devServerUrl }), false)
})

test('permissão media: só janela do app, só vídeo, nunca áudio', () => {
  const base = { permission: 'media', isAppWindow: true }
  assert.equal(isMediaPermissionAllowed({ ...base, mediaTypes: ['video'] }), true)
  assert.equal(isMediaPermissionAllowed({ ...base, mediaType: 'video' }), true)
  assert.equal(isMediaPermissionAllowed({ ...base, mediaTypes: ['audio'] }), false)
  assert.equal(isMediaPermissionAllowed({ ...base, mediaTypes: ['video', 'audio'] }), false)
  assert.equal(isMediaPermissionAllowed({ ...base, mediaType: 'audio' }), false)
  assert.equal(isMediaPermissionAllowed({ ...base, mediaTypes: [] }), false)
  assert.equal(isMediaPermissionAllowed({ ...base }), false)
  assert.equal(isMediaPermissionAllowed({ permission: 'media', isAppWindow: false, mediaTypes: ['video'] }), false)
  assert.equal(isMediaPermissionAllowed({ permission: 'geolocation', isAppWindow: true, mediaTypes: ['video'] }), false)
  assert.equal(isMediaPermissionAllowed({ permission: 'notifications', isAppWindow: true }), false)
})
