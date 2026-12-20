import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  clearScopedSession,
  clearScopedSessionsUnder,
  ensureVideoWorkspace,
  forgetVideoProject,
  linkDesignProject,
  readDesignState,
  readMemorySession,
  readVideoState,
  scopedSessionFor,
  selectVideoProject,
  setScopedSession,
  upsertDesignProject,
  workbenchOwnerOfSession,
  writeDesignState,
  writeMemorySession,
  writeVideoState,
} from '../src/renderer/src/shell/workbench-projects'
import { listDevSessionBindings, pruneDevSessionsUnder } from '../src/renderer/src/features/dev-workbench/project-session'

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
  clear(): void {
    this.store.clear()
  }
}

const storage = new MemoryStorage()
;(globalThis as unknown as { localStorage: MemoryStorage }).localStorage = storage

const LEGACY_DEV = 'person-workbench.dev-sessions.v2'
const LEGACY_WB = 'person-workbench.workbench-sessions.v1'

test('旧开发映射里的设计目录原地迁移为独立设计项目并保留关联', () => {
  storage.clear()
  storage.setItem(LEGACY_DEV, JSON.stringify({
    'd:\\proj\\mall': 'session-dev',
    'd:\\proj\\mall\\design': 'session-design',
    'd:\\proj\\mall\\video\\projects\\launch': 'session-video',
    'd:\\proj\\mall\\video': 'session-legacy-video',
  }))
  const design = readDesignState()
  assert.equal(design.projects.length, 1)
  assert.equal(design.projects[0].root, 'd:\\proj\\mall\\design')
  assert.equal(design.projects[0].linkedDevRoot, 'd:\\proj\\mall')
  assert.equal(design.active, 'd:\\proj\\mall\\design')
  const video = readVideoState()
  assert.equal(video.projects.length, 2)
  assert.ok(video.workspaces.includes('d:\\proj\\mall\\video'))
  const launch = video.projects.find(item => item.root.endsWith('launch'))!
  assert.equal(launch.workspaceRoot, 'd:\\proj\\mall\\video')
  assert.equal(scopedSessionFor('video', launch.root), 'session-video')
})

test('设计项目可独立创建、改名、关联与解除关联，不触碰开发项目', () => {
  storage.clear()
  let state = readDesignState()
  state = upsertDesignProject(state, { root: 'D:\\Designs\\Hotel', name: '酒店原型' })
  writeDesignState(state)
  assert.equal(readDesignState().active, 'd:\\designs\\hotel')
  assert.equal(readDesignState().projects[0].linkedDevRoot, null)
  writeDesignState(linkDesignProject(readDesignState(), 'D:\\Designs\\Hotel', 'D:\\proj\\mall'))
  assert.equal(readDesignState().projects[0].linkedDevRoot, 'D:\\proj\\mall')
  writeDesignState(linkDesignProject(readDesignState(), 'D:\\Designs\\Hotel', null))
  assert.equal(readDesignState().projects[0].linkedDevRoot, null)
})

test('视频工作台拥有独立默认工作区和自己的项目列表', () => {
  storage.clear()
  let state = readVideoState()
  assert.equal(state.projects.length, 0)
  state = ensureVideoWorkspace(state, 'D:\\PersonWorkbench\\videos')
  writeVideoState(state)
  state = selectVideoProject(readVideoState(), {
    root: 'D:\\PersonWorkbench\\videos\\projects\\launch',
    workspaceRoot: 'D:\\PersonWorkbench\\videos',
    name: '发布短片',
  })
  writeVideoState(state)
  assert.equal(readVideoState().activeProject, 'd:\\personworkbench\\videos\\projects\\launch')
  assert.equal(readVideoState().workspaces[0], 'd:\\personworkbench\\videos')
  const afterDelete = forgetVideoProject(readVideoState(), 'D:\\PersonWorkbench\\videos\\projects\\launch')
  assert.equal(afterDelete.projects.length, 0)
  assert.equal(afterDelete.activeProject, null)
  assert.ok(afterDelete.workspaces.includes('d:\\personworkbench\\videos'))
})

test('会话绑定按工作台与项目隔离，同一目录也不会互相串用', () => {
  storage.clear()
  setScopedSession('design', 'D:\\p\\design', 'session-design')
  setScopedSession('video', 'D:\\p\\design', 'session-video')
  assert.equal(scopedSessionFor('design', 'd:/p/design/'), 'session-design')
  assert.equal(scopedSessionFor('video', 'D:\\p\\design'), 'session-video')
  assert.equal(scopedSessionFor('video', 'D:\\p\\other'), null)
  clearScopedSession('design', 'D:\\p\\design')
  assert.equal(scopedSessionFor('design', 'D:\\p\\design'), null)
  assert.equal(scopedSessionFor('video', 'D:\\p\\design'), 'session-video')
})

test('后台完成归属按会话真实绑定判断，不依赖当前可见页签', () => {
  storage.clear()
  setScopedSession('design', 'D:\\Designs\\A', 'session-a')
  setScopedSession('video', 'D:\\Videos\\B', 'session-b')
  writeMemorySession('session-memory')
  assert.equal(workbenchOwnerOfSession('session-a'), 'design')
  assert.equal(workbenchOwnerOfSession('session-b'), 'video')
  assert.equal(workbenchOwnerOfSession('session-memory'), 'memory')
  assert.equal(workbenchOwnerOfSession('unknown'), null)
  assert.equal(readMemorySession(), 'session-memory')
})

test('清理映射遵守目录边界，projects 不会误删 projects-old', () => {
  storage.clear()
  storage.setItem(LEGACY_DEV, JSON.stringify({
    'd:\\p\\video\\projects\\a': 'sa',
    'd:\\p\\video\\projects-old\\b': 'sb',
    'd:\\p\\video\\projects': 's-prefix',
  }))
  setScopedSession('video', 'D:\\p\\video\\projects\\a', 'scoped-a')
  setScopedSession('video', 'D:\\p\\video\\projects-old\\b', 'scoped-old')
  assert.equal(pruneDevSessionsUnder('D:\\p\\video\\projects', ['D:\\p\\video\\projects\\a']), 0)
  const bindings = listDevSessionBindings()
  assert.ok(bindings.some(([root]) => root.includes('projects-old')))
  const removed = clearScopedSessionsUnder('video', 'D:\\p\\video\\projects', ['D:\\p\\video\\projects\\a'])
  assert.equal(removed, 0)
  assert.equal(scopedSessionFor('video', 'D:\\p\\video\\projects-old\\b'), 'scoped-old')
  // 不在有效列表里的真实子目录会被清理。
  setScopedSession('video', 'D:\\p\\video\\projects\\gone', 'scoped-gone')
  assert.equal(clearScopedSessionsUnder('video', 'D:\\p\\video\\projects', ['D:\\p\\video\\projects\\a']), 1)
  assert.equal(scopedSessionFor('video', 'D:\\p\\video\\projects\\gone'), null)
})

test('旧版全局设计会话映射可被读取，新的设计项目优先用自己的绑定', () => {
  storage.clear()
  storage.setItem(LEGACY_WB, JSON.stringify({ design: 'legacy-design', memory: 'legacy-memory' }))
  storage.setItem(LEGACY_DEV, JSON.stringify({ 'd:\\p\\a': 'dev-a' }))
  assert.equal(scopedSessionFor('design', 'D:\\p\\a\\design'), 'legacy-design')
  assert.equal(readMemorySession(), 'legacy-memory')
  setScopedSession('design', 'D:\\p\\a\\design', 'new-design')
  assert.equal(scopedSessionFor('design', 'D:\\p\\a\\design'), 'new-design')
})
