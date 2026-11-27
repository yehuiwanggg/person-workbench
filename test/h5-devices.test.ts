import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_H5_DEVICE_ID,
  H5_DEVICES,
  findH5Device,
  h5DeviceLabel,
  isLoopbackUrl,
  toPhoneUrl,
} from '../src/shared/h5-devices'

test('finds a device by id and falls back to the default', () => {
  assert.equal(findH5Device('pixel-8').name, 'Pixel 8')
  assert.equal(findH5Device('missing').id, DEFAULT_H5_DEVICE_ID)
  assert.equal(findH5Device(null).id, DEFAULT_H5_DEVICE_ID)
})

test('keeps logical sizes and DPR for every preset', () => {
  for (const device of H5_DEVICES) {
    assert.ok(device.width > 0 && device.height > 0)
    assert.ok(device.dpr >= 1)
    assert.ok(device.safeArea.top >= 0 && device.safeArea.bottom >= 0)
  }
  assert.match(h5DeviceLabel(H5_DEVICES[0]), /393×852 · DPR 3/)
})

test('detects loopback preview urls', () => {
  assert.equal(isLoopbackUrl('http://127.0.0.1:5173/'), true)
  assert.equal(isLoopbackUrl('http://localhost:5173/app'), true)
  assert.equal(isLoopbackUrl('http://0.0.0.0:5173'), true)
  assert.equal(isLoopbackUrl('http://192.168.1.8:5173'), false)
  assert.equal(isLoopbackUrl('not a url'), false)
})

test('replaces a loopback host with the LAN address and keeps port/path', () => {
  assert.equal(
    toPhoneUrl('http://127.0.0.1:5173/app?x=1', '192.168.1.8'),
    'http://192.168.1.8:5173/app?x=1',
  )
  assert.equal(
    toPhoneUrl('http://localhost:5173/', '10.0.0.5'),
    'http://10.0.0.5:5173/',
  )
})

test('leaves a non-loopback url and null LAN address untouched', () => {
  assert.equal(
    toPhoneUrl('http://192.168.1.8:5173/app', '10.0.0.5'),
    'http://192.168.1.8:5173/app',
  )
  assert.equal(toPhoneUrl('http://127.0.0.1:5173/', null), 'http://127.0.0.1:5173/')
  assert.equal(toPhoneUrl('bad url', '192.168.1.8'), 'bad url')
})