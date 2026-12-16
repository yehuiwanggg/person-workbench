import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planPipeline, type PipelinePlanShot } from '../src/shared/pipeline'

function shot(overrides: Partial<PipelinePlanShot> = {}): PipelinePlanShot {
  return {
    id: 's1',
    index: 1,
    status: 'done',
    locked: false,
    assetFile: 'a.mp4',
    voiceFile: 'v.wav',
    subtitle: '旁白',
    durationSec: 4,
    voiceDurationSec: 3,
    ...overrides,
  }
}

test('全部齐活时什么都不做', () => {
  const plan = planPipeline({ shots: [shot(), shot({ index: 2, id: 's2' })], hasMusic: true, hasSubtitleText: true })
  assert.deepEqual(plan.images, [])
  assert.deepEqual(plan.voice, [])
  assert.equal(plan.music, false)
  assert.deepEqual(plan.overflow, [])
  assert.match(plan.notes.join('；'), /画面都齐了，跳过生成/)
})

test('只补 idle / error 的镜头，done 的不重生成', () => {
  const plan = planPipeline({
    shots: [
      shot({ index: 1, status: 'done' }),
      shot({ index: 2, id: 's2', status: 'idle', assetFile: null, voiceFile: null }),
      shot({ index: 3, id: 's3', status: 'error', assetFile: null }),
    ],
    hasMusic: false,
    hasSubtitleText: true,
  })
  assert.deepEqual(plan.images, [2, 3])
  assert.equal(plan.music, true)
  assert.match(plan.notes.join('；'), /先生成 2 镜画面/)
})

test('锁定镜头不动；但锁定又没有素材的仍要生成', () => {
  const plan = planPipeline({
    shots: [
      shot({ index: 1, locked: true, status: 'done' }),
      shot({ index: 2, id: 's2', locked: true, status: 'idle', assetFile: null, voiceFile: null }),
    ],
    hasMusic: true,
    hasSubtitleText: true,
  })
  assert.deepEqual(plan.images, [2])
  assert.deepEqual(plan.locked, [1, 2])
  assert.match(plan.notes.join('；'), /2 镜已锁定/)
})

test('有旁白没配音的 done 镜头要补配音', () => {
  const plan = planPipeline({
    shots: [
      shot({ index: 1, voiceFile: null }),
      shot({ index: 2, id: 's2', voiceFile: 'v2.wav' }),
      shot({ index: 3, id: 's3', voiceFile: null, subtitle: '   ' }),
    ],
    hasMusic: true,
    hasSubtitleText: true,
  })
  assert.deepEqual(plan.voice, [1])
  assert.match(plan.notes.join('；'), /1 镜需要配音/)
})

test('还没生成画面的镜头也算待配音', () => {
  const plan = planPipeline({
    shots: [shot({ index: 1, status: 'idle', assetFile: null, voiceFile: null })],
    hasMusic: false,
    hasSubtitleText: true,
  })
  assert.deepEqual(plan.voice, [1])
  assert.deepEqual(plan.images, [1])
})

test('旁白超出镜头时长时进 overflow，并在提示里说明', () => {
  const plan = planPipeline({
    shots: [shot({ index: 1, durationSec: 4, voiceDurationSec: 8.2 })],
    hasMusic: true,
    hasSubtitleText: true,
  })
  assert.deepEqual(plan.overflow, [1])
  assert.match(plan.notes.join('；'), /1 镜旁白超出时长/)
})

test('没有任何字幕文本时不整理字幕', () => {
  const plan = planPipeline({
    shots: [shot({ subtitle: '' })],
    hasMusic: true,
    hasSubtitleText: false,
  })
  assert.equal(plan.subtitles, false)
})
