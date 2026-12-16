import assert from 'node:assert/strict'
import { test } from 'node:test'
import { moveShotOrder } from '../src/shared/video'

const ids = ['a', 'b', 'c']

test('上移/下移相邻一位', () => {
  assert.deepEqual(moveShotOrder(ids, 'b', 'up'), ['b', 'a', 'c'])
  assert.deepEqual(moveShotOrder(ids, 'b', 'down'), ['a', 'c', 'b'])
})

test('已在头/尾时顺序不变，调用方据此跳过写操作', () => {
  assert.deepEqual(moveShotOrder(ids, 'a', 'up'), ['a', 'b', 'c'])
  assert.deepEqual(moveShotOrder(ids, 'c', 'down'), ['a', 'b', 'c'])
})

test('未知 id 不做任何改动', () => {
  assert.deepEqual(moveShotOrder(ids, 'zzz', 'up'), ['a', 'b', 'c'])
})

test('不改动传入数组本身', () => {
  const source = ['a', 'b', 'c']
  moveShotOrder(source, 'a', 'down')
  assert.deepEqual(source, ['a', 'b', 'c'])
})
