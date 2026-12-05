import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createDefaultSettings,
  DEFAULT_CHAT_SETTINGS,
  DEFAULT_SHORTCUTS,
  keyEventToAccelerator,
  matchesAccelerator,
  normalizeAccelerator,
  normalizeChatSettings,
  shortcutScope,
  validateAccelerator,
} from '../src/shared/settings'

test('normalizeAccelerator 统一修饰键顺序和字母大小写', () => {
  assert.equal(normalizeAccelerator('alt+a'), 'Alt+A')
  assert.equal(normalizeAccelerator('shift+ctrl+alt+s'), 'Ctrl+Alt+Shift+S')
  assert.equal(normalizeAccelerator('control+,') , 'Ctrl+,')
  assert.equal(normalizeAccelerator('win+space'), 'Super+Space')
})

test('normalizeAccelerator 拒绝重复修饰键和多个主键', () => {
  assert.equal(normalizeAccelerator('Ctrl+Control+A'), null)
  assert.equal(normalizeAccelerator('Ctrl+A+B'), null)
  assert.equal(normalizeAccelerator('Ctrl+'), null)
  assert.equal(normalizeAccelerator('F25'), null)
})

test('快捷键校验区分全局与应用内范围', () => {
  // 全局截图键必须带 Ctrl/Alt/Super，否则会把普通按键从所有程序里抢走。
  assert.equal(validateAccelerator('Alt+A', 'screenshot'), 'Alt+A')
  assert.equal(validateAccelerator('Shift+A', 'screenshot'), null)
  assert.equal(validateAccelerator('A', 'screenshot'), null)
  assert.equal(validateAccelerator('Shift+A', 'openSettings'), 'Shift+A')
  assert.equal(validateAccelerator('A', 'openSettings'), null)
  assert.equal(shortcutScope('screenshot'), 'global')
  assert.equal(shortcutScope('openSettings'), 'local')
})

test('keyEventToAccelerator 忽略修饰键和导航键', () => {
  const base = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }
  assert.equal(keyEventToAccelerator({ ...base, key: 'Control' }), null)
  assert.equal(keyEventToAccelerator({ ...base, key: 'Escape' }), null)
  assert.equal(keyEventToAccelerator({ ...base, key: 'Enter' }), null)
  assert.equal(keyEventToAccelerator({ ...base, key: 'Delete' }), null)
  assert.equal(
    keyEventToAccelerator({ ...base, key: 'a', ctrlKey: true, altKey: true }),
    'Ctrl+Alt+A',
  )
})

test('matchesAccelerator 必须精确匹配修饰键', () => {
  const event = { key: 'a', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }
  assert.equal(matchesAccelerator(event, 'Ctrl+A'), true)
  assert.equal(matchesAccelerator(event, 'Ctrl+Shift+A'), false)
  assert.equal(matchesAccelerator(event, 'Ctrl+Alt+A'), false)
  assert.equal(matchesAccelerator({ ...event, key: 'Control' }, 'Ctrl+A'), false)
})

test('空格和方向键使用 KeyboardEvent 的名字也能匹配', () => {
  const base = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }
  assert.equal(keyEventToAccelerator({ ...base, key: ' ', ctrlKey: true }), 'Ctrl+Space')
  assert.equal(keyEventToAccelerator({ ...base, key: 'ArrowUp', altKey: true }), 'Alt+Up')
  assert.equal(matchesAccelerator({ ...base, key: ' ', ctrlKey: true }, 'Ctrl+Space'), true)
  assert.equal(matchesAccelerator({ ...base, key: 'ArrowUp', altKey: true }, 'Alt+Up'), true)
})

test('默认设置包含两个可用快捷键', () => {
  const state = createDefaultSettings()
  assert.deepEqual(state.shortcuts, DEFAULT_SHORTCUTS)
  assert.equal(state.status.screenshot.ok, true)
  assert.equal(state.status.openSettings.ok, true)
})

test('对话外观默认隐藏侧边栏，旧配置缺省也按默认处理', () => {
  assert.equal(createDefaultSettings().chat.hideSidebar, true)
  assert.deepEqual(normalizeChatSettings(undefined), DEFAULT_CHAT_SETTINGS)
  assert.deepEqual(normalizeChatSettings({}), DEFAULT_CHAT_SETTINGS)
  assert.equal(normalizeChatSettings({ hideSidebar: false }).hideSidebar, false)
  // 手改文件写出非布尔值时回落到默认，不让界面拿到 "false" 这种字符串。
  assert.equal(normalizeChatSettings({ hideSidebar: 'false' }).hideSidebar, true)
})