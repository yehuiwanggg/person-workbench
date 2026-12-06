import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolve } from 'node:path'
import { isPathInside, parentDirectory, validateEntryName } from '../src/main/files/file-path'

test('validates ordinary file and folder names', () => {
  assert.equal(validateEntryName('App.tsx'), 'App.tsx')
  assert.equal(validateEntryName('  notes.md  '), 'notes.md')
  assert.equal(validateEntryName('中文目录'), '中文目录')
})

test('rejects names that cannot be a single Windows entry', () => {
  assert.throws(() => validateEntryName(''))
  assert.throws(() => validateEntryName('.'))
  assert.throws(() => validateEntryName('..'))
  assert.throws(() => validateEntryName('a/b'))
  assert.throws(() => validateEntryName('a\\b'))
  assert.throws(() => validateEntryName('CON'))
  assert.throws(() => validateEntryName('com1.txt'))
  assert.throws(() => validateEntryName('trailing.'))
  assert.throws(() => validateEntryName('.git'))
})

test('keeps targets inside the selected root', () => {
  const root = resolve('root-test')
  assert.equal(isPathInside(root, root), true)
  assert.equal(isPathInside(root, resolve(root, 'src', 'App.tsx')), true)
  assert.equal(isPathInside(root, resolve('root-test2')), false)
  assert.equal(isPathInside(root, resolve(root, '..', 'outside.txt')), false)
})

test('returns the parent directory for tree prompts', () => {
  assert.equal(parentDirectory(resolve('root', 'src', 'App.tsx')), resolve('root', 'src'))
  assert.equal(parentDirectory(resolve('root')), resolve('.'))
})