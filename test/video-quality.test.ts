import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findAssetIssues, parseMediaReport } from '../src/main/video/render/quality'

const NORMAL_STDERR = `ffmpeg version 7.0
Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'shot-1.mp4':
  Duration: 00:00:04.00, start: 0.000000, bitrate: 512 kb/s
    Stream #0:0: Video: h264, yuv420p, 1280x720, 30 fps
    Stream #0:1: Audio: aac, 44100 Hz, mono, fltp
[blackdetect @ 0x1] black_start:0 black_end:0.5 black_duration:0.5
[volumedetect @ 0x2] mean_volume: -18.3 dB
[volumedetect @ 0x2] max_volume: -3.0 dB
`

test('解析时长、黑场、音量', () => {
  const report = parseMediaReport(NORMAL_STDERR)
  assert.equal(report.durationSec, 4)
  assert.equal(report.blackSec, 0.5)
  assert.ok(report.meanVolumeDb !== null && Math.abs(report.meanVolumeDb + 18.3) < 0.01)
  assert.equal(report.hasAudio, true)
})

test('没有音轨 / 读不到音量时是 null', () => {
  const report = parseMediaReport(`Input #0\n  Duration: 00:00:03.20, start: 0\n    Stream #0:0: Video: h264\n`)
  assert.equal(report.durationSec, 3.2)
  assert.equal(report.meanVolumeDb, null)
  assert.equal(report.hasAudio, false)
})

test('-inf 音量认成负无穷', () => {
  const report = parseMediaReport(`Stream #0:1: Audio: pcm_s16le\nmean_volume: -inf dB\n`)
  assert.equal(report.meanVolumeDb, Number.NEGATIVE_INFINITY)
})

test('正常素材不报问题', () => {
  const issues = findAssetIssues(parseMediaReport(NORMAL_STDERR), 4)
  assert.deepEqual(issues, [])
})

test('整段黑帧会被标成 blank', () => {
  const stderr = NORMAL_STDERR.replace('black_start:0 black_end:0.5', 'black_start:0 black_end:4')
  const issues = findAssetIssues(parseMediaReport(stderr), 4)
  assert.ok(issues.some((issue) => issue.kind === 'blank'))
})

test('时长偏差超过 0.4s 会报 duration', () => {
  const issues = findAssetIssues(parseMediaReport(NORMAL_STDERR), 8)
  assert.ok(issues.some((issue) => issue.kind === 'duration'))
})

test('音量低于 -60 dB 报 silent', () => {
  const stderr = NORMAL_STDERR.replace('mean_volume: -18.3 dB', 'mean_volume: -72.0 dB')
  const issues = findAssetIssues(parseMediaReport(stderr), 4)
  assert.ok(issues.some((issue) => issue.kind === 'silent'))
})
