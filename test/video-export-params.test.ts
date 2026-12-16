import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exportArtifactNames, exportQualityProfile, isVideoExportQuality, parseResolution } from '../src/shared/video'

test('分辨率按项目设置生效，解析失败退回画幅默认值', () => {
  assert.deepEqual(parseResolution('1920x1080', '16:9'), { width: 1920, height: 1080 })
  assert.deepEqual(parseResolution(' 1080 x 1920 ', '9:16'), { width: 1080, height: 1920 })
  assert.deepEqual(parseResolution('1080×1920', '9:16'), { width: 1080, height: 1920 })
  // 缺省/坏值都退回画幅默认尺寸
  assert.deepEqual(parseResolution('', '9:16'), { width: 720, height: 1280 })
  assert.deepEqual(parseResolution('abc', '16:9'), { width: 1280, height: 720 })
  assert.deepEqual(parseResolution(1080, '1:1'), { width: 720, height: 720 })
})

test('分辨率超出范围时回退，奇数宽高会取偶数', () => {
  assert.deepEqual(parseResolution('100x100', '16:9'), { width: 1280, height: 720 })
  assert.deepEqual(parseResolution('8000x8000', '16:9'), { width: 1280, height: 720 })
  assert.deepEqual(parseResolution('1921x1081', '16:9'), { width: 1922, height: 1082 })
})

test('画质档位给出对应的编码参数，未知值按默认档', () => {
  assert.deepEqual(exportQualityProfile('high'), { crf: 18, preset: 'medium', audioKbps: 192 })
  assert.deepEqual(exportQualityProfile('small'), { crf: 26, preset: 'veryfast', audioKbps: 96 })
  assert.deepEqual(exportQualityProfile('balanced'), { crf: 20, preset: 'veryfast', audioKbps: 128 })
  assert.equal(isVideoExportQuality('high'), true)
  assert.equal(isVideoExportQuality('ultra'), false)
})

test('成片、字幕、封面共用同一个时间戳前缀', () => {
  const names = exportArtifactNames('我的片子', new Date(2026, 11, 16, 9, 5, 3))
  assert.equal(names.video, '我的片子_20261216-090503.mp4')
  // 早期版本里 sidecar 只带项目名，同一项目导出两次会互相覆盖。
  assert.equal(names.subtitles, '我的片子_20261216-090503.srt')
  assert.equal(names.cover, '我的片子_20261216-090503_cover.jpg')
})
