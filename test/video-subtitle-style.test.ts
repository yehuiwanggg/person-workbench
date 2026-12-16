import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_SUBTITLE_STYLE, subtitleForceStyle } from '../src/main/video/render/ffmpeg'

test('默认样式和早期硬编码的一致', () => {
  assert.equal(
    subtitleForceStyle(),
    'FontName=Microsoft YaHei,FontSize=18,Outline=1,Shadow=0,MarginV=24,Alignment=2',
  )
  assert.equal(subtitleForceStyle({}), subtitleForceStyle(DEFAULT_SUBTITLE_STYLE))
})

test('字号/边距/描边都能改', () => {
  assert.equal(
    subtitleForceStyle({ fontSize: 28, marginV: 60, outline: false }),
    'FontName=Microsoft YaHei,FontSize=28,Outline=0,Shadow=0,MarginV=60,Alignment=2',
  )
})

test('越界值被夹回安全范围（避免 FFmpeg 报参数错）', () => {
  assert.match(subtitleForceStyle({ fontSize: 999 }), /FontSize=48,/)
  assert.match(subtitleForceStyle({ fontSize: 0 }), /FontSize=8,/)
  assert.match(subtitleForceStyle({ marginV: -20 }), /MarginV=0,/)
  assert.match(subtitleForceStyle({ marginV: 999 }), /MarginV=200,/)
  // 小数会被取整
  assert.match(subtitleForceStyle({ fontSize: 22.6 }), /FontSize=23,/)
})
