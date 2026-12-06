import assert from 'node:assert/strict'
import test from 'node:test'
import type { WorkbenchSessionSummary } from '../src/shared/session-center'
import {
  buildSessionPages,
  buildSessionTree,
  defaultSelection,
  filterSessions,
  groupSessionsByProject,
  selectionSessions,
} from '../src/renderer/src/features/sessions/session-center-model'

function session(
  id: string,
  cwd: string,
  updatedAt: number,
  extra: Partial<WorkbenchSessionSummary> = {},
): WorkbenchSessionSummary {
  return {
    id,
    title: `会话 ${id}`,
    cwd,
    projectName: cwd ? cwd.split(/[\\/]/).pop()! : '',
    workbench: 'dev',
    updatedAt,
    summary: `摘要 ${id}`,
    live: false,
    ...extra,
  }
}

test('按归档与关键词过滤会话', () => {
  const list = [
    session('a', 'D:\\p\\alpha', 1),
    session('b', 'D:\\p\\beta', 2),
    session('c', 'D:\\p\\alpha', 3, { title: '数据库迁移' }),
  ]
  assert.deepEqual(
    filterSessions(list, { query: '', archived: { a: true }, showArchived: false }).map((item) => item.id),
    ['b', 'c'],
  )
  assert.deepEqual(
    filterSessions(list, { query: '数据库', archived: { a: true }, showArchived: true }).map((item) => item.id),
    ['c'],
  )
})

test('开发会话按项目分组，当前项目排最前', () => {
  const groups = groupSessionsByProject(
    [
      session('a', 'D:\\p\\alpha', 10),
      session('b', 'D:\\p\\beta', 30),
      session('c', 'D:\\p\\alpha', 20),
      session('d', '', 5),
    ],
    'D:/p/alpha/',
  )
  assert.deepEqual(groups.map((group) => group.label), ['alpha', 'beta', '未关联项目'])
  assert.equal(groups[0].sessions.length, 2)
  assert.equal(groups[0].path, 'D:\\p\\alpha')
})

test('树节点按工作台汇总并带开发项目', () => {
  const nodes = buildSessionTree(
    [
      session('a', 'D:\\p\\alpha', 10),
      session('b', 'D:\\p\\beta', 20),
      session('c', 'D:\\design', 30, { workbench: 'design' }),
    ],
    null,
  )
  const dev = nodes.find((node) => node.id === 'dev')!
  const design = nodes.find((node) => node.id === 'design')!
  assert.equal(dev.count, 2)
  assert.equal(dev.groups.length, 2)
  assert.equal(design.count, 1)
  assert.equal(design.groups.length, 0)
})

test('选择工作台全部、单项目、未关联项目与设计页', () => {
  const list = [
    session('a', 'D:\\p\\alpha', 1),
    session('b', 'D:\\p\\beta', 2),
    session('c', '', 3),
    session('d', 'D:\\design', 4, { workbench: 'design' }),
  ]
  const ids = (selection: { workbench: 'dev' | 'design' | 'memory'; cwd: string | null }): string[] =>
    selectionSessions(list, selection).map((item) => item.id)
  assert.deepEqual(ids({ workbench: 'dev', cwd: null }), ['a', 'b', 'c'])
  assert.deepEqual(ids({ workbench: 'dev', cwd: 'D:\\p\\alpha' }), ['a'])
  assert.deepEqual(ids({ workbench: 'dev', cwd: '' }), ['c'])
  assert.deepEqual(ids({ workbench: 'design', cwd: null }), ['d'])
})

test('开发全部平铺分页，页内按项目重新分组', () => {
  const list = [
    ...Array.from({ length: 12 }, (_, index) => session(`a${index}`, 'D:\\p\\alpha', 100 - index)),
    session('b0', 'D:\\p\\beta', 90),
    session('b1', 'D:\\p\\beta', 89),
    session('c0', 'D:\\p\\gamma', 80),
  ]
  const allPages = buildSessionPages(list, { workbench: 'dev', cwd: null }, null)
  assert.equal(allPages.length, 2)
  assert.deepEqual(allPages[0].map((group) => group.label), ['alpha'])
  assert.equal(allPages[0][0].sessions.length, 10)
  assert.equal(allPages[0][0].total, 12)
  assert.deepEqual(
    allPages[1].map((group) => [group.label, group.sessions.length, group.total]),
    [
      ['alpha', 2, 12],
      ['beta', 2, 2],
      ['gamma', 1, 1],
    ],
  )

  const projectPages = buildSessionPages(list, { workbench: 'dev', cwd: 'D:\\p\\alpha' }, null)
  assert.equal(projectPages.length, 2)
  assert.equal(projectPages[0][0].sessions.length, 10)
  assert.equal(projectPages[1][0].sessions.length, 2)
})

test('默认选中当前工作台与当前项目', () => {
  assert.deepEqual(defaultSelection('dev', 'D:\\p\\alpha'), {
    workbench: 'dev',
    cwd: 'D:\\p\\alpha',
  })
  assert.deepEqual(defaultSelection('design', 'D:\\p\\alpha'), {
    workbench: 'design',
    cwd: null,
  })
})