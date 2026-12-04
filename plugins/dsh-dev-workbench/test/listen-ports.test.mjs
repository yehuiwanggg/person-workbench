import test from 'node:test'
import assert from 'node:assert/strict'
import { parseListeningPorts } from '../lib/listen-ports.js'

const SAMPLE = [
  '',
  '活动连接',
  '',
  '  协议  本地地址          外部地址        状态           PID',
  '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1024',
  '  TCP    0.0.0.0:8080           0.0.0.0:0              LISTENING       9736',
  '  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       4242',
  '  TCP    [::]:17888             [::]:0                 LISTENING       5555',
  '  TCP    192.168.0.111:52344    110.242.68.66:443      ESTABLISHED     8832',
  '  TCP    127.0.0.1:63401        127.0.0.1:63402        TIME_WAIT       0',
].join('\r\n')

test('keeps only listening ports', () => {
  const ports = parseListeningPorts(SAMPLE)
  assert.deepEqual(Array.from(ports).sort((a, b) => a - b), [135, 5173, 8080, 17888])
})

test('handles ipv6 brackets and ignores malformed lines', () => {
  const ports = parseListeningPorts('  TCP    [::1]:4193    [::]:0    LISTENING    12\nnonsense LISTENING\n  TCP    0.0.0.0:nope  0.0.0.0:0 LISTENING 1')
  assert.deepEqual(Array.from(ports), [4193])
})

test('empty input yields an empty set', () => {
  assert.equal(parseListeningPorts('').size, 0)
  assert.equal(parseListeningPorts(undefined).size, 0)
})