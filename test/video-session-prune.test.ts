import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pruneDevSessionsUnder } from '../src/renderer/src/features/dev-workbench/project-session'

// pruneDevSessionsUnder 依赖 localStorage；这里用最小实现跑真实的键处理逻辑。
// project-session 只在函数内部访问 localStorage，模块加载时不会碰到它。
class MemoryStorage {
  private store = new Map<string, string>()
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value)
  }
  removeItem(key: string): void {
    this.store.delete(key)
  }
}

const storage = new MemoryStorage()
;(globalThis as unknown as { localStorage: MemoryStorage }).localStorage = storage

const KEY = 'person-workbench.dev-sessions.v2'
const WS = 'D:\\proj\\demo\\video'
const PREFIX = `${WS}\\projects`

function seed(bindings: Record<string, string>): void {
  storage.setItem(KEY, JSON.stringify(bindings))
}

function read(): Record<string, string> {
  return JSON.parse(storage.getItem(KEY) ?? '{}') as Record<string, string>
}

test('删掉不存在的项目映射，保留仍然有效的', () => {
  seed({
    'd:\\proj\\demo\\video\\projects\\a': 'session-a',
    'd:\\proj\\demo\\video\\projects\\gone': 'session-gone',
    'd:\\proj\\demo\\video': 'session-legacy',
  })
  const removed = pruneDevSessionsUnder(PREFIX, [`${PREFIX}\\a`])
  assert.equal(removed, 1)
  const left = read()
  assert.ok(left['d:\\proj\\demo\\video\\projects\\a'])
  assert.equal(left['d:\\proj\\demo\\video\\projects\\gone'], undefined)
  // 前缀之外（旧布局工作区本身）不能动
  assert.equal(left['d:\\proj\\demo\\video'], 'session-legacy')
})

test('都有效时一个也不删', () => {
  seed({ 'd:\\proj\\demo\\video\\projects\\a': 'session-a' })
  assert.equal(pruneDevSessionsUnder(PREFIX, [`${PREFIX}\\a`]), 0)
  assert.equal(Object.keys(read()).length, 1)
})

test('前缀目录本身的映射不算多项目记录，不动', () => {
  seed({ 'd:\\proj\\demo\\video\\projects': 'session-x' })
  assert.equal(pruneDevSessionsUnder(PREFIX, []), 0)
  assert.equal(read()['d:\\proj\\demo\\video\\projects'], 'session-x')
})
