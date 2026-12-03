import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DESIGN_KIND_SIZES,
  designArrow,
  designDirOf,
  designExportFileName,
  formatBytes,
  isLoopbackDesignUrl,
  projectRootOfDesign,
  resolveDesignNav,
  sameDesignRoot,
} from '../src/shared/design'
import type { DesignFile } from '../src/shared/design'

test('puts the design directory under the project root', () => {
  assert.equal(designDirOf('D:\\project\\foo'), 'D:\\project\\foo\\design')
  assert.equal(designDirOf('D:\\project\\foo\\'), 'D:\\project\\foo\\design')
  assert.equal(designDirOf('/home/me/foo'), '/home/me/foo/design')
  assert.equal(designDirOf('   '), '')
})

test('recovers the project root from a design directory', () => {
  assert.equal(projectRootOfDesign('D:\\project\\foo\\design'), 'D:\\project\\foo')
  assert.equal(projectRootOfDesign('D:\\project\\foo\\design\\'), 'D:\\project\\foo')
  assert.equal(projectRootOfDesign('/home/me/foo/design'), '/home/me/foo')
  assert.equal(projectRootOfDesign(''), '')
})

test('compares design roots across slash styles and case', () => {
  assert.equal(sameDesignRoot('D:\\Project\\Foo\\design', 'd:/project/foo/design'), true)
  assert.equal(sameDesignRoot('D:\\project\\foo\\design', 'D:\\project\\bar\\design'), false)
  assert.equal(sameDesignRoot(null, null), true)
  assert.equal(sameDesignRoot(null, 'D:\\project\\foo\\design'), false)
})

test('keeps stable viewport sizes for every design kind', () => {
  assert.deepEqual(DESIGN_KIND_SIZES.app, { width: 390, height: 844 })
  assert.deepEqual(DESIGN_KIND_SIZES.web, { width: 1280, height: 800 })
  assert.equal(DESIGN_KIND_SIZES.poster.width, 1080)
  assert.equal(DESIGN_KIND_SIZES.slides.height, 720)
})

test('formats design asset sizes for the sidebar', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(900), '900 B')
  assert.equal(formatBytes(2048), '2.0 KB')
  assert.equal(formatBytes(40 * 1024), '40 KB')
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB')
  assert.equal(formatBytes(-1), '—')
})

test('builds a single safe export file name with a timestamp', () => {
  const at = new Date(2026, 11, 3, 9, 8, 7).getTime()
  assert.equal(designExportFileName('screen-1.html', at), 'screen-1-20261203-090807.png')
  assert.equal(designExportFileName('a/b/login.html', at), 'login-20261203-090807.png')
  // 非法字符和目录分隔符都要被清掉，导出只能落在 exports/ 这一层。
  assert.equal(designExportFileName('../..\\evil:name?.html', at), 'evil-name-20261203-090807.png')
  assert.equal(designExportFileName('   ', at), 'design-20261203-090807.png')
  assert.equal(
    designExportFileName('x'.repeat(120) + '.html', at).length,
    'x'.repeat(60).length + '-20261203-090807.png'.length,
  )
})

test('only accepts loopback design preview urls for export', () => {
  assert.equal(isLoopbackDesignUrl('http://127.0.0.1:58035/screen-1.html'), true)
  assert.equal(isLoopbackDesignUrl('http://localhost:58035/screen-1.html'), true)
  assert.equal(isLoopbackDesignUrl('http://[::1]:58035/screen-1.html'), true)
  assert.equal(isLoopbackDesignUrl('https://127.0.0.1:58035/screen-1.html'), false)
  assert.equal(isLoopbackDesignUrl('http://127.0.0.1.evil.example/screen-1.html'), false)
  assert.equal(isLoopbackDesignUrl('file:///D:/project/design/screen-1.html'), false)
  assert.equal(isLoopbackDesignUrl('not a url'), false)
})

test('draws screen links out of the side facing the target screen', () => {
  const source = { x: 0, y: 0, width: 400, height: 300 }
  const right = designArrow(source, { x: 520, y: 0, width: 400, height: 300 })
  // 目标在右侧：从源屏右边缘中点出发，落到目标屏左边缘中点。
  assert.deepEqual(right.start, { x: 400, y: 150 })
  assert.deepEqual(right.end, { x: 520, y: 150 })
  assert.equal(right.direction, 1)
  assert.match(right.d, /^M400 150C/)

  const left = designArrow(source, { x: -520, y: 0, width: 400, height: 300 }, 14)
  assert.equal(left.direction, -1)
  assert.deepEqual(left.start, { x: 0, y: 164 })
  assert.deepEqual(left.end, { x: -120, y: 164 })

  // 卡片很矮时上下错开的落点也不能跑出卡片。
  const tiny = designArrow({ x: 0, y: 0, width: 400, height: 20 }, { x: 520, y: 0, width: 400, height: 20 }, 40)
  assert.equal(tiny.start.y, 12)
  assert.equal(tiny.end.y, 12)

  // 竖排的屏走上下，否则连线会横穿整块画布。
  const below = designArrow(source, { x: 0, y: 400, width: 400, height: 300 })
  assert.equal(below.direction, 1)
  assert.deepEqual(below.start, { x: 200, y: 300 })
  assert.deepEqual(below.end, { x: 200, y: 400 })
  assert.match(below.d, /^M200 300C/)

  const above = designArrow(source, { x: 0, y: -420, width: 400, height: 300 }, 14)
  assert.equal(above.direction, -1)
  assert.deepEqual(above.start, { x: 214, y: 0 })
  assert.deepEqual(above.end, { x: 214, y: -120 })
})

test('resolves demo jumps to a screen inside the design directory', () => {
  const files = [
    { rel: 'index.html' },
    { rel: 'login.html' },
    { rel: 'pages/detail.html' },
  ] as DesignFile[]
  assert.equal(resolveDesignNav('/login.html', files), 'login.html')
  assert.equal(resolveDesignNav('/pages/detail.html?from=home', files), 'pages/detail.html')
  assert.equal(resolveDesignNav('/pages/detail.html#top', files), 'pages/detail.html')
  assert.equal(resolveDesignNav('/missing.html', files), '')
  assert.equal(resolveDesignNav('', files), '')
})