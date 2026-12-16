import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  VIDEO_PUBLISH_PLATFORMS,
  buildPublishManifest,
  isVideoPublishPlatformId,
  publishPlatformOf,
} from '../src/shared/publish'

const douyin = publishPlatformOf('douyin')

test('平台预设齐全且字段自洽', () => {
  assert.ok(VIDEO_PUBLISH_PLATFORMS.length >= 4)
  const ids = new Set(VIDEO_PUBLISH_PLATFORMS.map((platform) => platform.id))
  assert.equal(ids.size, VIDEO_PUBLISH_PLATFORMS.length, '平台 id 不能重复')
  for (const platform of VIDEO_PUBLISH_PLATFORMS) {
    assert.ok(platform.label.length > 0)
    assert.ok(platform.titleMax > 0, `${platform.id} 缺标题上限`)
    assert.ok(platform.notes.length > 0, `${platform.id} 缺注意事项`)
  }
})

test('平台 id 校验', () => {
  assert.equal(isVideoPublishPlatformId('douyin'), true)
  assert.equal(isVideoPublishPlatformId('bilibili'), true)
  assert.equal(isVideoPublishPlatformId('weibo'), false)
  assert.equal(isVideoPublishPlatformId(null), false)
})

test('规格都对上时不报警告', () => {
  const manifest = buildPublishManifest({
    platform: douyin,
    title: '山野咖啡 45 秒',
    file: 'a.mp4',
    durationSec: 30,
    resolution: '1080x1920',
    aspect: '9:16',
    files: ['a.mp4', 'a.srt', 'a_cover.jpg', '发布说明.md'],
    subtitles: 'a.srt',
    cover: 'a_cover.jpg',
  })
  assert.match(manifest, /# 发布包 · 抖音/)
  assert.match(manifest, /✅ 画幅、时长、标题都符合抖音的规格/)
  assert.doesNotMatch(manifest, /⚠️/)
})

test('画幅/时长/标题越界各给一条警告', () => {
  const manifest = buildPublishManifest({
    platform: douyin,
    title: '很'.repeat(80),
    file: 'a.mp4',
    durationSec: 600,
    resolution: '1920x1080',
    aspect: '16:9',
    files: ['a.mp4'],
    subtitles: null,
    cover: null,
  })
  const warnings = manifest.split(/\r?\n/).filter((line) => line.startsWith('- ⚠️ '))
  assert.equal(warnings.length, 3, warnings.join(' | '))
  assert.match(manifest, /画幅是 16:9/)
  assert.match(manifest, /超过 抖音 建议的 180s/)
  assert.match(manifest, /超过 抖音 的 55 字上限/)
  // 标题候选要截断
  assert.match(manifest, /…/)
})

test('没有字幕/封面时不写对应行', () => {
  const manifest = buildPublishManifest({
    platform: douyin,
    title: '标题',
    file: 'a.mp4',
    durationSec: 10,
    resolution: '1080x1920',
    aspect: '9:16',
    files: ['a.mp4'],
    subtitles: null,
    cover: null,
  })
  assert.doesNotMatch(manifest, /- 字幕：/)
  assert.doesNotMatch(manifest, /- 封面：/)
})

test('调用方补充的警告（成片过期等）排在规格警告前面', () => {
  const manifest = buildPublishManifest({
    platform: douyin,
    title: '标题',
    file: 'a.mp4',
    durationSec: 10,
    resolution: '1080x1920',
    aspect: '9:16',
    files: ['a.mp4'],
    subtitles: null,
    cover: null,
    extraWarnings: ['导出之后分镜有改动，成片可能已经过期'],
  })
  const warnings = manifest.split(/\r?\n/).filter((line) => line.startsWith('- ⚠️ '))
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /成片可能已经过期/)
  // 有补充警告时不再输出「全部符合规格」
  assert.doesNotMatch(manifest, /✅/)
})
