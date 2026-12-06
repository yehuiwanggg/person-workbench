import assert from 'node:assert/strict'
import test from 'node:test'
import type { DevTreeEntry } from '../src/shared/dev-workbench'
import { mergeTreeEntries, replaceTreeDir, sameTreePath } from '../src/shared/tree-merge'

const file = (path: string): DevTreeEntry => ({ name: path.split(/[\\/]/).pop()!, path, dir: false })
const dir = (path: string, children: DevTreeEntry[] = [], more = false): DevTreeEntry => ({
  name: path.split(/[\\/]/).pop()!,
  path,
  dir: true,
  children,
  more,
})
/** 模拟重新读盘：同样是 x.txt，但对象是新的。 */
const reread = (path: string): DevTreeEntry => file(path)

test('替换子目录时只改叶子，未变化的兄弟节点保持原引用', () => {
  const x = file('D:\\p\\a\\x.txt')
  const b = dir('D:\\p\\b', [file('D:\\p\\b\\y.txt')])
  const [next] = replaceTreeDir([dir('D:\\p\\a', [x]), b], 'D:\\p', 'D:\\p\\a', [
    reread('D:\\p\\a\\x.txt'),
    file('D:\\p\\a\\测试.txt'),
  ])
  assert.equal(next[1], b, '未变化的兄弟目录必须是同一个对象')
  assert.equal(next[0].children?.length, 2)
  assert.equal(next[0].children?.[0], x, '未变化的文件行保持原引用')
  assert.equal(next[0].children?.[1].name, '测试.txt')
})

test('磁盘内容没变化时整棵树引用不变', () => {
  const x = file('D:\\p\\a\\x.txt')
  const tree = [dir('D:\\p\\a', [x])]
  const [next] = replaceTreeDir(tree, 'D:\\p', 'D:\\p\\a', [reread('D:\\p\\a\\x.txt')])
  assert.equal(next[0], tree[0])
})

test('根目录变化替换最外层的兄弟节点', () => {
  const tree = [dir('D:\\p\\a', []), file('D:\\p\\README.md')]
  const [next] = replaceTreeDir(tree, 'D:\\p', 'D:\\p', [dir('D:\\p\\a', []), file('D:\\p\\测试.txt')])
  assert.equal(next.length, 2)
  assert.equal(next[1].name, '测试.txt')
})

test('根目录内容无变化时保留列表引用并报告无变化', () => {
  const tree = [file('D:\\p\\README.md')]
  const [next, changed] = replaceTreeDir(tree, 'D:\\p', 'D:\\p', [reread('D:\\p\\README.md')])
  assert.equal(next, tree)
  assert.equal(changed, false)
})

test('路径比较忽略分隔符、大小写和尾斜杠', () => {
  assert.equal(sameTreePath('D:\\P\\dy\\', 'd:/p/DY'), true)
  assert.equal(sameTreePath('D:\\p\\dy', 'D:\\p\\dy2'), false)
})

test('合并不认识的节点时按新顺序排列，并保留已知节点的引用', () => {
  const keep = file('D:\\p\\a.txt')
  const merged = mergeTreeEntries([keep], [file('D:\\p\\0.txt'), keep])
  assert.deepEqual(merged.map((entry) => entry.name), ['0.txt', 'a.txt'])
  assert.equal(merged[1], keep)
})

test('depth=1 刷新不带 children 时保留已加载的孙辈', () => {
  const leaf = file('D:\\p\\dy\\测试.txt')
  const tree = [dir('D:\\p\\dy', [leaf])]
  // 目录监听只重读 dy 这一层，返回的条目没有 children 字段。
  const shallow: DevTreeEntry = { name: 'dy', path: 'D:\\p\\dy', dir: true }
  const merged = mergeTreeEntries(tree, [shallow])
  assert.equal(merged[0], tree[0], '目录本身和子项都应保持原引用')
  assert.equal(merged[0].children?.[0], leaf)
})
