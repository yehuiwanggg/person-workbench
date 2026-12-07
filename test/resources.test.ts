import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildResourceUrl, resourceSessionKey } from '../src/shared/resources'
import { connectionTarget, runtimeLabel } from '../src/renderer/src/features/resources/resource-utils'
import type { ResourceConnectionSummary } from '../src/shared/resources'

test('数据库 URL 会编码用户名、密码和库名', () => {
  const url = buildResourceUrl('postgres', 'dev@corp', 'p@ss:word/1', 'db.local', 5432, '订单 库')
  assert.equal(url, 'postgres://dev%40corp:p%40ss%3Aword%2F1@db.local:5432/%E8%AE%A2%E5%8D%95%20%E5%BA%93')
})

test('无密码时不保留冒号', () => {
  assert.equal(
    buildResourceUrl('mysql', 'root', '', '127.0.0.1', 3306, 'app'),
    'mysql://root@127.0.0.1:3306/app',
  )
})

test('会话 key 区分连接和不同库', () => {
  assert.equal(resourceSessionKey('c1', null), 'c1\u0000')
  assert.equal(resourceSessionKey('c1', 'demo'), 'c1\u0000demo')
  assert.notEqual(resourceSessionKey('c1', 'demo'), resourceSessionKey('c2', 'demo'))
  assert.notEqual(resourceSessionKey('c1', 'demo'), resourceSessionKey('c1', 'demo2'))
})

test('侧栏目标对 SQLite 只显示文件名', () => {
  const connection: ResourceConnectionSummary = {
    id: '1',
    name: '本地库',
    kind: 'sqlite',
    file: 'C:\\data\\demo.db',
    host: null,
    port: null,
    database: null,
    username: null,
    hasPassword: false,
    updatedAt: 1,
  }
  assert.equal(connectionTarget(connection), 'demo.db')
  assert.equal(runtimeLabel(undefined), '未连接')
  assert.equal(runtimeLabel({ status: 'running', url: 'http://127.0.0.1:1', port: 1, error: null }), '已连接')
  assert.equal(runtimeLabel({ status: 'failed', url: null, port: null, error: 'x' }), '连接失败')
})