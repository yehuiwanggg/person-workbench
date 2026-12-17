import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  VIDEO_PROJECT_PATCH_KEYS,
  VIDEO_SHOT_PERSISTED_FIELDS,
  VIDEO_SHOT_RUNTIME_FIELDS,
  toPersistedShot,
  type VideoShot,
} from '../src/shared/video'

function sampleShot(): VideoShot {
  return {
    id: 's1',
    index: 1,
    title: '镜 1',
    prompt: 'p',
    negativePrompt: '',
    durationSec: 4,
    shotSize: '中景',
    cameraMove: '固定',
    narration: '旁白',
    subtitle: '字幕',
    provider: 'mock',
    model: 'mock-video',
    status: 'done',
    progress: 1,
    costEstimate: 0,
    seed: null,
    error: null,
    locked: false,
    assetFile: 'a.mp4',
    previewFile: 'a.png',
    assetKind: 'video',
    assetDurationSec: null,
    assetUrl: 'http://media/a',
    previewUrl: 'http://media/a.png',
    voiceFile: 'v.wav',
    voiceDurationSec: 3,
    voiceUrl: 'http://media/v.wav',
    voiceSpec: 'auto|0',
    taskId: null,
    createdAt: 1,
    updatedAt: 2,
  }
}

test('落盘视图清掉运行期字段，其它字段原样保留', () => {
  const input = sampleShot()
  const persisted = toPersistedShot(input)
  for (const field of VIDEO_SHOT_RUNTIME_FIELDS) assert.equal(persisted[field], null)
  // 上一轮漏抄的就是 voiceSpec 这类字段，这里逐个比对持久化清单。
  for (const field of Object.keys(VIDEO_SHOT_PERSISTED_FIELDS)) {
    assert.deepEqual(persisted[field as keyof VideoShot], input[field as keyof VideoShot], `${field} 被改动了`)
  }
  // 原对象不受影响
  assert.equal(input.assetUrl, 'http://media/a')
})

test('持久化清单 + 运行期清单覆盖 VideoShot 的全部字段', () => {
  const all = Object.keys(sampleShot()).sort()
  const covered = [
    ...Object.keys(VIDEO_SHOT_PERSISTED_FIELDS),
    ...VIDEO_SHOT_RUNTIME_FIELDS,
  ].sort()
  assert.deepEqual(covered, all)
})

test('项目补丁键表包含音色与语速（上一轮漏加导致改了不生效）', () => {
  assert.equal(VIDEO_PROJECT_PATCH_KEYS.voiceName, true)
  assert.equal(VIDEO_PROJECT_PATCH_KEYS.voiceRate, true)
})
