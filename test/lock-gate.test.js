import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CHANNELS_ALLOWED_WHILE_LOCKED,
  channelAllowedWhileLocked,
  assertChannelAllowed
} from '../src/main/ipc/lock-gate.js'

test('travado: só getStatus, verify e unlockWithPin passam', () => {
  assert.deepEqual(
    [...CHANNELS_ALLOWED_WHILE_LOCKED].sort(),
    ['facelock:getStatus', 'facelock:unlockWithPin', 'facelock:verify']
  )
  for (const channel of CHANNELS_ALLOWED_WHILE_LOCKED) {
    assert.equal(channelAllowedWhileLocked(channel), true)
    assert.doesNotThrow(() => assertChannelAllowed(channel, true))
  }
})

test('travado: qualquer outro canal é barrado, inclusive o resto do facelock', () => {
  const blocked = [
    'facelock:setEnabled',
    'facelock:setPin',
    'facelock:enroll',
    'facelock:removePerson',
    'facelock:lockNow',
    'facelock:setIdleMinutes',
    'terminal:create',
    'processes:start',
    'projects:list',
    'sqlite:exec',
    'agent:send',
    'monitors:create',
    'theme:get'
  ]
  for (const channel of blocked) {
    assert.equal(channelAllowedWhileLocked(channel), false, channel)
    assert.throws(() => assertChannelAllowed(channel, true), /travado/, channel)
  }
})

test('destravado: tudo passa', () => {
  for (const channel of ['terminal:create', 'facelock:setPin', 'projects:list']) {
    assert.doesNotThrow(() => assertChannelAllowed(channel, false))
  }
})
