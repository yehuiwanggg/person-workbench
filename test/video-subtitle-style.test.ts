import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_SUBTITLE_STYLE, subtitleForceStyle, subtitleStyleOf } from '../src/shared/subtitle-style'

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

test('位置与对齐映射到 ASS 的 Alignment', () => {
  // 1–3 贴底左/中/右，7–9 贴顶左/中/右
  assert.match(subtitleForceStyle({ position: 'bottom', align: 'left' }), /Alignment=1$/)
  assert.match(subtitleForceStyle({ position: 'bottom', align: 'center' }), /Alignment=2$/)
  assert.match(subtitleForceStyle({ position: 'bottom', align: 'right' }), /Alignment=3$/)
  assert.match(subtitleForceStyle({ position: 'top', align: 'left' }), /Alignment=7$/)
  assert.match(subtitleForceStyle({ position: 'top', align: 'center' }), /Alignment=8$/)
  assert.match(subtitleForceStyle({ position: 'top', align: 'right' }), /Alignment=9$/)
  // 不传位置/对齐时保持原来的底部居中
  assert.match(subtitleForceStyle({}), /Alignment=2$/)
})

test('subtitleStyleOf 把项目设置原样搬过来（漏字段会编译报错）', () => {
  const style = subtitleStyleOf({
    subtitleFontSize: 26,
    subtitleMargin: 48,
    subtitleOutline: false,
    subtitlePosition: 'top',
    subtitleAlign: 'right',
  })
  assert.deepEqual(style, {
    fontSize: 26,
    marginV: 48,
    outline: false,
    position: 'top',
    align: 'right',
  })
  // 搬过来以后拼串和直接传对象完全等价
  assert.equal(subtitleForceStyle(style), subtitleForceStyle({ fontSize: 26, marginV: 48, outline: false, position: 'top', align: 'right' }))
})
