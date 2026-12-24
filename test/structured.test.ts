import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseStructured } from '../src/renderer/src/features/dev-workbench/files/structured'

test('JSON/YAML 结构化解析：成功返回数据，失败给出首行原因', () => {
  const json = parseStructured('{"name":"demo","count":2,"ok":true}', 'json')
  assert.equal(json.ok, true)
  if (json.ok) assert.deepEqual(json.value, { name: 'demo', count: 2, ok: true })

  const yaml = parseStructured('name: demo\nlist:\n  - 1\n  - 2\n', 'yaml')
  assert.equal(yaml.ok, true)
  if (yaml.ok) assert.deepEqual(yaml.value, { name: 'demo', list: [1, 2] })

  const badJson = parseStructured('{bad json', 'json')
  assert.equal(badJson.ok, false)
  if (!badJson.ok) assert.ok(badJson.error.length > 0)

  const badYaml = parseStructured('list: [1, 2', 'yaml')
  assert.equal(badYaml.ok, false)
  if (!badYaml.ok) assert.ok(badYaml.error.length > 0)
})
