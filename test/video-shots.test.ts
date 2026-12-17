import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shotsToReassign, type VideoShot } from '../src/shared/video'

function shot(patch: Partial<VideoShot> = {}): VideoShot {
  return {
    id: `shot-${Math.random().toString(16).slice(2, 8)}`,
    index: 1,
    title: '镜头',
    prompt: '',
    negativePrompt: '',
    durationSec: 3,
    shotSize: '',
    cameraMove: '',
    narration: '',
    subtitle: '',
    provider: 'wanxiang',
    model: 'wan3.0-video',
    status: 'idle',
    progress: 0,
    costEstimate: 0,
    seed: null,
    error: null,
    locked: false,
    assetFile: null,
    previewFile: null,
    assetKind: null,
    assetDurationSec: null,
    assetUrl: null,
    previewUrl: null,
    voiceFile: null,
    voiceDurationSec: 0,
    voiceUrl: null,
    taskId: null,
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  }
}

test('切画面模型时，空闲/已出片/失败的分镜都会跟着换', () => {
  const shots = [
    shot({ status: 'idle' }),
    shot({ status: 'done' }),
    shot({ status: 'error' }),
  ]
  const targets = shotsToReassign(shots, 'mock', 'mock')
  assert.equal(targets.length, 3)
})

test('锁定的分镜和正在跑的分镜不跟着换', () => {
  const shots = [
    shot({ status: 'idle', locked: true }),
    shot({ status: 'queued' }),
    shot({ status: 'running' }),
    shot({ status: 'idle' }),
  ]
  const targets = shotsToReassign(shots, 'mock', 'mock')
  assert.deepEqual(targets.map((item) => item.status), ['idle'])
})

test('已经指向目标 Provider 和模型的分镜不重复改', () => {
  const shots = [
    shot({ provider: 'mock', model: 'mock' }),
    shot({ provider: 'mock', model: 'mock' }),
  ]
  assert.equal(shotsToReassign(shots, 'mock', 'mock').length, 0)
})

test('同一 Provider 换了模型也要改', () => {
  const shots = [shot({ provider: 'comfyui', model: 'old.safetensors' })]
  const targets = shotsToReassign(shots, 'comfyui', 'new.safetensors')
  assert.equal(targets.length, 1)
  assert.equal(targets[0].model, 'old.safetensors')
})
