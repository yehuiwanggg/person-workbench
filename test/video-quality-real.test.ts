import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findAssetIssues, parseMediaReport } from '../src/main/video/render/quality'

// 下面两段是从真实 ffmpeg 输出里摘出来的关键行（lavfi 造的纯黑+静音片段、
// 彩条+正弦波片段），用来确认解析逻辑对真实 stderr 也成立，而不只是对着手写假数据。
const BLACK_STDERR = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'black.mp4':
  Duration: 00:00:02.04, start: 0.000000, bitrate: 19 kb/s
    Stream #0:1(und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, mono, fltp, 1 kb/s (default)
[blackdetect @ 0000017b0ddf30c0] black_start:0 black_end:1.96 black_duration:1.96
[Parsed_volumedetect_0 @ 0000017b0d9f9600] mean_volume: -91.0 dB
[Parsed_volumedetect_0 @ 0000017b0d9f9600] max_volume: -91.0 dB
`

const NORMAL_STDERR = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'normal.mp4':
  Duration: 00:00:02.02, start: 0.000000, bitrate: 122 kb/s
    Stream #0:1(und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, mono, fltp, 73 kb/s (default)
[Parsed_volumedetect_0 @ 0000018e023e5180] mean_volume: -21.1 dB
`

test('真实黑场素材：识别为黑场 + 静音', () => {
  const report = parseMediaReport(BLACK_STDERR)
  assert.ok(report.durationSec !== null && Math.abs(report.durationSec - 2.04) < 0.05)
  assert.ok(report.blackSec > 1.5, `blackSec=${report.blackSec}`)
  assert.equal(report.hasAudio, true)
  const kinds = findAssetIssues(report, 2).map((issue) => issue.kind)
  assert.ok(kinds.includes('blank'), `kinds=${kinds.join(',')}`)
  assert.ok(kinds.includes('silent'), `kinds=${kinds.join(',')}`)
})

test('真实正常素材：不报问题', () => {
  const report = parseMediaReport(NORMAL_STDERR)
  assert.ok(report.durationSec !== null && Math.abs(report.durationSec - 2.02) < 0.05)
  assert.equal(report.blackSec, 0)
  assert.ok(report.meanVolumeDb !== null && report.meanVolumeDb > -60)
  assert.deepEqual(findAssetIssues(report, 2), [])
})
