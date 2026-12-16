import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildConcatArgs } from '../src/main/video/render/ffmpeg'

const options = { width: 1280, height: 720, fps: 30, crf: 20, preset: 'veryfast' }

function filterOf(args: string[]): string {
  const index = args.indexOf('-filter_complex')
  assert.ok(index >= 0, '应该带 -filter_complex')
  return args[index + 1]
}

test('给了镜头时长就裁/补到该时长', () => {
  const filter = filterOf(buildConcatArgs(['a.mp4', 'b.mp4'], 'out.mp4', {
    ...options,
    durationsSec: [3.8, 7.6],
  }))
  // 第 1 镜：tpad 补足 + trim 截到 3.8
  assert.match(filter, /\[0:v\][^;]*tpad=stop_mode=clone:stop_duration=3\.800,trim=0:3\.800/)
  assert.match(filter, /\[1:v\][^;]*tpad=stop_mode=clone:stop_duration=7\.600,trim=0:7\.600/)
})

test('没给时长时保持素材原长（老行为不变）', () => {
  const filter = filterOf(buildConcatArgs(['a.mp4'], 'out.mp4', options))
  assert.doesNotMatch(filter, /tpad/)
  assert.match(filter, /setpts=PTS-STARTPTS/)
})

test('时长数组比输入短时会回落到原长，不会拼出 trim=0:0', () => {
  const filter = filterOf(buildConcatArgs(['a.mp4', 'b.mp4'], 'out.mp4', {
    ...options,
    durationsSec: [5],
  }))
  assert.match(filter, /\[0:v\][^;]*trim=0:5\.000/)
  assert.doesNotMatch(filter, /\[1:v\][^;]*trim/)
})
