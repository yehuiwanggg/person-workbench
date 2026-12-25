import assert from 'node:assert/strict'
import test from 'node:test'
import { applyProjectOrder, moveProjectOrder, sanitizeProjectOrder } from '../src/renderer/src/features/dev-workbench/project-order'

function items(paths: string[]) {
  return paths.map((path) => ({ path }))
}

test('项目顺序叠加：已保存的排前面，未记录的新项目保持原顺序', () => {
  const list = items(['D:\\p\\a', 'D:\\p\\b', 'D:\\p\\c', 'D:\\p\\d'])
  const ordered = applyProjectOrder(list, ['d:/p/c', 'D:\\p\\A'])
  assert.deepEqual(ordered.map((item) => item.path), ['D:\\p\\c', 'D:\\p\\a', 'D:\\p\\b', 'D:\\p\\d'])
  assert.deepEqual(list.map((item) => item.path), ['D:\\p\\a', 'D:\\p\\b', 'D:\\p\\c', 'D:\\p\\d'])
  assert.deepEqual(applyProjectOrder(list, []).map((item) => item.path), ['D:\\p\\a', 'D:\\p\\b', 'D:\\p\\c', 'D:\\p\\d'])
})

test('拖动排序：把项目移动到目标下标并返回完整顺序', () => {
  const visible = ['D:\\p\\a', 'D:\\p\\b', 'D:\\p\\c']
  const known = ['D:\\p\\a', 'D:\\p\\b', 'D:\\p\\c', 'D:\\p\\d']
  assert.deepEqual(
    moveProjectOrder(['D:\\p\\c', 'D:\\p\\a', 'D:\\p\\stale'], visible, 'D:\\p\\a', 2, known),
    ['D:\\p\\b', 'D:\\p\\c', 'D:\\p\\a', 'D:\\p\\d'],
  )
  assert.deepEqual(
    moveProjectOrder([], visible, 'd:/p/c', 0, known),
    ['D:\\p\\c', 'D:\\p\\a', 'D:\\p\\b', 'D:\\p\\d'],
  )
  // 已经在目标位置、来源不存在、或目标越界夹到首尾时不返回无效结果。
  assert.equal(moveProjectOrder([], visible, 'D:\\p\\a', 0, known), null)
  assert.equal(moveProjectOrder([], visible, 'D:\\p\\missing', 0, known), null)
  assert.deepEqual(
    moveProjectOrder([], visible, 'D:\\p\\a', 99, known),
    ['D:\\p\\b', 'D:\\p\\c', 'D:\\p\\a', 'D:\\p\\d'],
  )
})

test('顺序存储清洗：过滤非字符串、空值和路径大小写重复项', () => {
  assert.deepEqual(
    sanitizeProjectOrder(['D:\\p\\a', 'd:/p/A', '', 123, null, 'D:\\p\\b', 'D:\\p\\a']),
    ['D:\\p\\a', 'D:\\p\\b'],
  )
  assert.deepEqual(sanitizeProjectOrder({ not: 'array' }), [])
  assert.deepEqual(sanitizeProjectOrder(null), [])
})
