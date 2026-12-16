import assert from 'node:assert/strict'
import { test } from 'node:test'
import { VIDEO_MUSIC_MOODS, isVideoMusicMood } from '../src/shared/video'

test('配乐情绪档位：三档、有中文名和说明', () => {
  assert.equal(VIDEO_MUSIC_MOODS.length, 3)
  assert.deepEqual(VIDEO_MUSIC_MOODS.map((mood) => mood.id), ['calm', 'warm', 'upbeat'])
  for (const mood of VIDEO_MUSIC_MOODS) {
    assert.ok(mood.label.length > 0, `${mood.id} 缺标签`)
    assert.ok(mood.hint.length > 0, `${mood.id} 缺说明`)
  }
})

test('情绪校验器只认这三个值', () => {
  assert.equal(isVideoMusicMood('calm'), true)
  assert.equal(isVideoMusicMood('warm'), true)
  assert.equal(isVideoMusicMood('upbeat'), true)
  assert.equal(isVideoMusicMood('epic'), false)
  assert.equal(isVideoMusicMood(null), false)
  assert.equal(isVideoMusicMood(1), false)
})
