import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createDefaultSettings,
  DEFAULT_STARTUP_SETTINGS,
  normalizeStartupSettings,
} from '../src/shared/settings'

test('开机自启默认关闭，旧配置缺省也按默认处理', () => {
  assert.deepEqual(createDefaultSettings().startup, DEFAULT_STARTUP_SETTINGS)
  assert.deepEqual(normalizeStartupSettings(undefined), DEFAULT_STARTUP_SETTINGS)
  assert.deepEqual(normalizeStartupSettings({}), DEFAULT_STARTUP_SETTINGS)
})

test('开机自启只接受布尔值，字符串和数字回落到关闭', () => {
  assert.equal(normalizeStartupSettings({ openAtLogin: true }).openAtLogin, true)
  assert.equal(normalizeStartupSettings({ openAtLogin: false }).openAtLogin, false)
  // 手改 settings.json 或 IPC 传入脏值时不能当成 true，否则会悄悄注册登录项。
  assert.equal(normalizeStartupSettings({ openAtLogin: 'true' }).openAtLogin, false)
  assert.equal(normalizeStartupSettings({ openAtLogin: 1 }).openAtLogin, false)
  assert.equal(normalizeStartupSettings(null).openAtLogin, false)
})

test('默认设置里的 startup 是独立副本，修改不回写常量', () => {
  const first = createDefaultSettings()
  first.startup.openAtLogin = true
  assert.equal(createDefaultSettings().startup.openAtLogin, false)
  assert.equal(DEFAULT_STARTUP_SETTINGS.openAtLogin, false)
})
