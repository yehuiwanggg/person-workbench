import assert from 'node:assert/strict'
import test from 'node:test'
import { pickLanAddress, type LanInterface } from '../src/shared/network'

const nic = (address: string, family: string, internal = false): LanInterface => ({
  name: 'test',
  address,
  family,
  internal,
})

test('prefers 192.168 addresses for phone access', () => {
  assert.equal(pickLanAddress([nic('10.0.0.5', 'IPv4'), nic('192.168.1.8', 'IPv4')]), '192.168.1.8')
})

test('skips loopback and non-ipv4 addresses', () => {
  assert.equal(
    pickLanAddress([nic('127.0.0.1', 'IPv4'), nic('::1', 'IPv6'), nic('10.1.2.3', 'IPv4')]),
    '10.1.2.3',
  )
})

test('returns null when there is no usable address', () => {
  assert.equal(pickLanAddress([]), null)
  assert.equal(pickLanAddress([nic('127.0.0.1', 'IPv4')]), null)
})

test('accepts numeric family values from older Node versions', () => {
  assert.equal(pickLanAddress([nic('192.168.0.12', '4')]), '192.168.0.12')
})