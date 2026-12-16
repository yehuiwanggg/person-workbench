import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildSrt, srtTimestamp, subtitleCues, subtitleTextOf } from '../src/shared/subtitles'

const shot = (durationSec: number, subtitle = '', narration = '', title = '镜头') =>
  ({ durationSec, subtitle, narration, title })

test('字幕文本按 字幕 → 旁白 兜底并压成单行，不拿标题兜底', () => {
  assert.equal(subtitleTextOf(shot(2, '第一行\n第二行')), '第一行 第二行')
  assert.equal(subtitleTextOf(shot(2, '', '旁白内容')), '旁白内容')
  assert.equal(subtitleTextOf(shot(2, '', '', '标题不当字幕')), '')
  assert.equal(subtitleTextOf(shot(2, '   ', ' ', '')), '')
})

test('过长的字幕截断到一行上限', () => {
  const text = subtitleTextOf(shot(2, '甲'.repeat(200)))
  assert.equal(text.length, 60)
  assert.ok(text.endsWith('…'))
})

test('SRT 时间戳按 HH:MM:SS,mmm 补零', () => {
  assert.equal(srtTimestamp(0), '00:00:00,000')
  assert.equal(srtTimestamp(1234), '00:00:01,234')
  assert.equal(srtTimestamp(3_661_001), '01:01:01,001')
  assert.equal(srtTimestamp(-5), '00:00:00,000')
})

test('字幕条按镜头顺序累加时长，空文本的镜头只推进时间轴', () => {
  const cues = subtitleCues([
    shot(2, '开场'),
    shot(3, ''),           // 没有字幕，但占 3 秒
    shot(4, '结尾'),
  ])
  assert.deepEqual(cues, [
    { index: 1, startMs: 0, endMs: 2000, text: '开场' },
    { index: 2, startMs: 5000, endMs: 9000, text: '结尾' },
  ])
})

test('buildSrt 输出标准 SRT 块，没有字幕时返回空串', () => {
  const srt = buildSrt([shot(2, '开场'), shot(2, '第二镜')])
  assert.equal(
    srt,
    '1\n00:00:00,000 --> 00:00:02,000\n开场\n\n2\n00:00:02,000 --> 00:00:04,000\n第二镜\n',
  )
  assert.equal(buildSrt([shot(2, '', '', '')]), '')
})
