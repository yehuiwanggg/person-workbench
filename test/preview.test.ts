import assert from 'node:assert/strict'
import test from 'node:test'
import {
  PREVIEW_DESKTOP_HEIGHT,
  PREVIEW_DESKTOP_WIDTH,
  previewEmulation,
  previewLayout,
} from '../src/shared/preview'
import { findH5Device } from '../src/shared/h5-devices'

const workArea = { width: 1920, height: 1040 }
const phone = findH5Device('iphone-15')
const tablet = findH5Device('ipad-mini')

test('桌面预览用默认尺寸，并受工作区上限约束', () => {
  const layout = previewLayout(null, workArea)
  assert.equal(layout.width, PREVIEW_DESKTOP_WIDTH)
  assert.equal(layout.height, PREVIEW_DESKTOP_HEIGHT)
  assert.equal(layout.scale, 1)

  const small = previewLayout(null, { width: 1200, height: 700 })
  assert.equal(small.width, 1136)
  assert.equal(small.height, 636)
})

test('手机设备保持逻辑宽高比，不因窗口变小改视口', () => {
  const layout = previewLayout(phone, workArea)
  assert.equal(layout.scale, 1)
  assert.equal(layout.width, phone.width)
  assert.equal(layout.height, phone.height)
})

test('高度不够时整体缩放，而不是改设备逻辑视口', () => {
  const layout = previewLayout(tablet, { width: 1440, height: 900 })
  assert.ok(layout.scale < 1)
  assert.ok(layout.scale > 0.7)
  assert.equal(layout.width, Math.round(tablet.width * layout.scale))
  assert.equal(layout.height, Math.round(tablet.height * layout.scale))
})

test('设备模拟参数保留 viewSize 与 DPR，只把 scale 交给显示层', () => {
  const emulation = previewEmulation(phone, 0.75)
  assert.equal(emulation.viewSize.width, phone.width)
  assert.equal(emulation.viewSize.height, phone.height)
  assert.equal(emulation.screenSize.width, phone.width)
  assert.equal(emulation.deviceScaleFactor, phone.dpr)
  assert.equal(emulation.scale, 0.75)
  assert.equal(emulation.screenPosition, 'mobile')
})