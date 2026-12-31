import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseArgsJson, parseEnvJson } from '../src/main/core/json-fields.js'

test('parseArgsJson: válido passa, corrompido vira []', () => {
  assert.deepEqual(parseArgsJson('["run","dev"]'), ['run', 'dev'])
  assert.deepEqual(parseArgsJson('nao-e-json'), [])
  assert.deepEqual(parseArgsJson('{"a":1}'), [])
  assert.deepEqual(parseArgsJson(null), [])
  assert.deepEqual(parseArgsJson(undefined), [])
  assert.deepEqual(parseArgsJson('["ok", 42, null, "fim"]'), ['ok', 'fim'])
})

test('parseEnvJson: válido passa, corrompido vira {}', () => {
  assert.deepEqual(parseEnvJson('{"PORT":"3000"}'), { PORT: '3000' })
  assert.deepEqual(parseEnvJson('{quebrado'), {})
  assert.deepEqual(parseEnvJson('["a"]'), {})
  assert.deepEqual(parseEnvJson(null), {})
  assert.deepEqual(parseEnvJson('{"A":"1","B":2}'), { A: '1' })
})
