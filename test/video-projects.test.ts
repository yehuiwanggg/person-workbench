import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  videoProjectDisplayName,
  videoProjectIdOf,
  videoProjectSlug,
  videoProjectsDir,
  videoDirOf,
} from '../src/shared/video'

test('多项目目录拼在 video/ 下', () => {
  assert.equal(videoProjectsDir('D:\\proj\\demo\\video'), 'D:\\proj\\demo\\video\\projects')
  assert.equal(videoProjectsDir('D:/proj/demo/video/'), 'D:/proj/demo/video/projects')
})

test('从目录反推 projects/<id>', () => {
  assert.equal(videoProjectIdOf('D:\\proj\\demo\\video\\projects\\促销片'), '促销片')
  assert.equal(videoProjectIdOf('D:/proj/demo/video/projects/brand-clip'), 'brand-clip')
  // 旧布局和别处的目录都不是多项目
  assert.equal(videoProjectIdOf('D:\\proj\\demo\\video'), null)
  assert.equal(videoProjectIdOf('D:\\proj\\demo\\design'), null)
})

test('展示名：单项目用仓库名，多项目用 slug 还原', () => {
  assert.equal(videoProjectDisplayName('D:\\proj\\demo-app\\video'), 'demo-app')
  assert.equal(videoProjectDisplayName('D:\\proj\\demo-app\\video\\projects\\promo-2026'), 'promo 2026')
  assert.equal(videoProjectDisplayName(''), '未命名项目')
})

test('项目名转目录名：去掉非法字符并限长', () => {
  assert.equal(videoProjectSlug('新品发布 / 2026'), '新品发布-2026')
  assert.equal(videoProjectSlug('   '), 'video')
  assert.ok(videoProjectSlug('长'.repeat(100)).length <= 48)
})

test('videoDirOf 与 videoProjectsDir 组合出片子目录', () => {
  const repo = 'D:\\proj\\demo'
  const workspace = videoDirOf(repo)
  assert.equal(`${videoProjectsDir(workspace)}\\宣传片`, 'D:\\proj\\demo\\video\\projects\\宣传片')
})
