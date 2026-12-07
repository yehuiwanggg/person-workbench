import assert from 'node:assert/strict'
import test from 'node:test'

import { runtimeVersionLabel } from '../src/renderer/src/features/dev-workbench/project-runtime'

test('运行时版本标签压缩 semver 范围', () => {
  assert.equal(runtimeVersionLabel('>=24.9.0 <25'), '≥24.9')
  assert.equal(runtimeVersionLabel('<=18.20.0'), '≤18.20')
  assert.equal(runtimeVersionLabel('^20.11.0'), '20.11.0')
})

test('运行时版本标签保留普通版本并去掉 v 前缀', () => {
  assert.equal(runtimeVersionLabel('17'), '17')
  assert.equal(runtimeVersionLabel('1.8'), '1.8')
  assert.equal(runtimeVersionLabel('v22.1.0'), '22.1.0')
})

test('运行时版本标签为空时返回空串，过长时截断', () => {
  assert.equal(runtimeVersionLabel(null), '')
  assert.equal(runtimeVersionLabel('  '), '')
  assert.equal(runtimeVersionLabel('lts/very-long-codename'), 'lts/very-lon…')
})