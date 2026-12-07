import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  REDIS_MAX_DATABASE,
  decodeRedisText,
  formatRedisTtl,
  isRedisKeyType,
  normalizeRedisDb,
  normalizeRedisPattern,
} from '../src/shared/redis'

test('TTL 文案区分永久、过期和秒/分/小时/天', () => {
  assert.equal(formatRedisTtl(-1), '永久')
  assert.equal(formatRedisTtl(-2), '已过期')
  assert.equal(formatRedisTtl(0), '0 秒')
  assert.equal(formatRedisTtl(59), '59 秒')
  assert.equal(formatRedisTtl(60), '1 分')
  assert.equal(formatRedisTtl(3600), '1 小时')
  assert.equal(formatRedisTtl(86_400), '1 天')
  assert.equal(formatRedisTtl(172_800), '2 天')
})

test('空搜索模式等于匹配全部键', () => {
  assert.equal(normalizeRedisPattern(undefined), '*')
  assert.equal(normalizeRedisPattern(null), '*')
  assert.equal(normalizeRedisPattern(''), '*')
  assert.equal(normalizeRedisPattern('   '), '*')
  assert.equal(normalizeRedisPattern(' user:* '), 'user:*')
})

test('搜索模式超长时报错，边界值放行', () => {
  assert.equal(normalizeRedisPattern('a'.repeat(200)), 'a'.repeat(200))
  assert.throws(() => normalizeRedisPattern('a'.repeat(201)), /最多 200 个字符/)
})

test('库号归一化为 0–15，非法值报错', () => {
  assert.equal(normalizeRedisDb(undefined), '0')
  assert.equal(normalizeRedisDb(''), '0')
  assert.equal(normalizeRedisDb('  '), '0')
  assert.equal(normalizeRedisDb(3), '3')
  assert.equal(normalizeRedisDb('0'), '0')
  assert.equal(normalizeRedisDb('03'), '3')
  assert.equal(normalizeRedisDb(String(REDIS_MAX_DATABASE)), String(REDIS_MAX_DATABASE))
  assert.throws(() => normalizeRedisDb('16'), /0–15/)
  assert.throws(() => normalizeRedisDb('-1'), /0–15/)
  assert.throws(() => normalizeRedisDb('abc'), /0–15/)
  assert.equal(normalizeRedisDb(undefined, '2'), '2')
})

test('可读字符串原样返回', () => {
  assert.deepEqual(decodeRedisText(Buffer.from('hello')), { text: 'hello', binary: false })
  assert.deepEqual(decodeRedisText(Buffer.from('hi 👋', 'utf8')), { text: 'hi 👋', binary: false })
  assert.deepEqual(decodeRedisText(Buffer.alloc(0)), { text: '', binary: false })
})

test('含 NUL 或非法 UTF-8 时改为十六进制预览', () => {
  assert.deepEqual(decodeRedisText(Buffer.from([0x68, 0x00, 0x69])), { text: '680069', binary: true })
  assert.deepEqual(decodeRedisText(Buffer.from([0xff, 0xfe])), { text: 'fffe', binary: true })
})

test('二进制预览最多 512 字节', () => {
  const result = decodeRedisText(Buffer.alloc(1024, 0))
  assert.equal(result.binary, true)
  assert.equal(result.text.length, 512 * 2)
})

test('只有六种集合类型算 Redis 键类型', () => {
  for (const type of ['string', 'list', 'set', 'zset', 'hash', 'stream']) {
    assert.equal(isRedisKeyType(type), true)
  }
  assert.equal(isRedisKeyType('none'), false)
  assert.equal(isRedisKeyType('module'), false)
})