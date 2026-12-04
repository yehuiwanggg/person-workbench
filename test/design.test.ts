import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DESIGN_KIND_SIZES,
  bytesToBase64,
  clampZoom,
  designArrow,
  designBowPath,
  designElbowPath,
  designRoundedPath,
  designStraightArrow,
  snapToNearest,
  designDirOf,
  designExportFileName,
  fitCamera,
  formatBytes,
  isLoopbackDesignUrl,
  projectRootOfDesign,
  resolveDesignNav,
  sameDesignRoot,
  zoomCamera,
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

test('starts a link from the real button when its position is known', () => {
  const source = { x: 0, y: 0, width: 400, height: 300 }
  const target = { x: 520, y: 0, width: 400, height: 300 }

  // 按钮在左卡片右下：线从按钮出发，落到目标屏左边缘的同一高度。
  const fromButton = designArrow(source, target, 0, { x: 320, y: 240 })
  assert.deepEqual(fromButton.start, { x: 320, y: 240 })
  assert.deepEqual(fromButton.end, { x: 520, y: 240 })
  assert.equal(fromButton.direction, 1)
  assert.match(fromButton.d, /^M320 240C/)

  // 按钮比目标屏更靠上：从按钮向上入屏，不再走左右。
  const upward = designArrow(source, { x: 0, y: -420, width: 400, height: 300 }, 0, { x: 120, y: 60 })
  assert.equal(upward.direction, -1)
  assert.deepEqual(upward.start, { x: 120, y: 60 })
  assert.deepEqual(upward.end, { x: 120, y: -120 })

  // 按钮靠近卡片边缘时落点仍被限制在目标屏内部。
  const clamped = designArrow(source, { x: 520, y: 0, width: 400, height: 20 }, 0, { x: 380, y: 2 })
  assert.equal(clamped.end.y, 8)
})

test('draws straight links between facing edges', () => {
  const source = { x: 0, y: 0, width: 400, height: 300 }
  // 横排：从源屏右边缘中点直着连到目标屏左边缘中点，不走曲线。
  const right = designStraightArrow(source, { x: 520, y: 0, width: 400, height: 300 })
  assert.deepEqual(right.start, { x: 400, y: 150 })
  assert.deepEqual(right.end, { x: 520, y: 150 })
  assert.equal(right.direction, 1)
  assert.equal(right.d, 'M400 150L520 150')

  // 知道按钮位置时从按钮出发，落点仍限制在目标屏内部。
  const fromButton = designStraightArrow(source, { x: 520, y: 0, width: 400, height: 300 }, 0, { x: 320, y: 240 })
  assert.deepEqual(fromButton.start, { x: 320, y: 240 })
  assert.deepEqual(fromButton.end, { x: 520, y: 240 })

  // 竖排走上下，offset 让同一目标的入线横向错开。
  const below = designStraightArrow(source, { x: 0, y: 400, width: 400, height: 300 }, 14)
  assert.equal(below.direction, 1)
  assert.deepEqual(below.start, { x: 214, y: 300 })
  assert.deepEqual(below.end, { x: 214, y: 400 })

  const above = designStraightArrow(source, { x: 0, y: -420, width: 400, height: 300 })
  assert.equal(above.direction, -1)
  assert.deepEqual(above.start, { x: 200, y: 0 })
  assert.deepEqual(above.end, { x: 200, y: -120 })

  // 很矮的目标屏也不能把落点推到卡片外面。
  const clamped = designStraightArrow(source, { x: 520, y: 0, width: 400, height: 20 }, 0, { x: 380, y: 2 })
  assert.equal(clamped.end.y, 10)
})
test('routes elbows through the corridor and snaps to the nearest lane', () => {
  // 走廊走线：先横向到走廊，再竖向到目标高度，最后横向进目标边。
  assert.equal(
    designElbowPath({ x: 10, y: 20 }, { x: 120, y: 90 }, 'x', 50),
    'M10 20H50V90H120',
  )
  // 起点已经在走廊上：省掉第一段，不要出现零长度线段。
  assert.equal(designElbowPath({ x: 50, y: 20 }, { x: 120, y: 90 }, 'x', 50), 'M50 20V90H120')
  // 两端同高：一条横线就够。
  assert.equal(designElbowPath({ x: 10, y: 20 }, { x: 120, y: 20 }, 'x', 50), 'M10 20H120')
  // 竖走廊版本。
  assert.equal(designElbowPath({ x: 10, y: 20 }, { x: 120, y: 90 }, 'y', 60), 'M10 20V60H120V90')

  assert.equal(snapToNearest([100, 200, 300], 210), 200)
  assert.equal(snapToNearest([100, 300], 180), 100)
  assert.equal(snapToNearest([], 180), null)
})
test('rounds corridor corners instead of drawing hard elbows', () => {
  // 两段折线：拐角前后各留 40px，拐点本身作为二次贝塞尔的控制点。
  assert.equal(
    designRoundedPath([[0, 0], [100, 0], [100, 100]], 40),
    'M0 0L60 0Q100 0 100 40L100 100',
  )
  // 短段不会被圆角吃穿：长度 20 的段只切 10。
  assert.equal(
    designRoundedPath([[0, 0], [20, 0], [20, 100]], 40),
    'M0 0L10 0Q20 0 20 10L20 100',
  )
  // 相邻重复点要先合并，否则圆角方向算不出、路径会出现 NaN。
  assert.equal(designRoundedPath([[0, 0], [0, 0], [0, 80]], 40), 'M0 0L0 80')
  assert.equal(designRoundedPath([[0, 0]], 40), 'M0 0')
  assert.equal(designRoundedPath([], 40), '')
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
test('encodes upload bytes as base64 across chunk boundaries', () => {
  assert.equal(bytesToBase64(new Uint8Array([])), '')
  assert.equal(bytesToBase64(new Uint8Array([0x89, 0x50, 0x4e])), 'iVBO')
  assert.equal(bytesToBase64(new Uint8Array([0x61, 0x62])), 'YWI=')
  assert.equal(bytesToBase64(new Uint8Array([0x61])), 'YQ==')
  const big = new Uint8Array(70_001).fill(7)
  const encoded = bytesToBase64(big)
  assert.equal(encoded, Buffer.from(big).toString('base64'))
  assert.equal(encoded.endsWith('='), true)
})


test('clamps canvas zoom and keeps the point under the cursor fixed', () => {
  assert.equal(clampZoom(1), 1)
  assert.equal(clampZoom(0), 0.2)
  assert.equal(clampZoom(99), 3)
  assert.equal(clampZoom(Number.NaN), 1)

  const cam = { x: 0, y: 0, z: 1 }
  const next = zoomCamera(cam, 2, 100, 60)
  assert.equal(next.z, 2)
  // 光标下的世界坐标 (100, 60) 缩放后仍在同一屏幕位置：100 = x + 100 * 2。
  assert.equal(next.x + 100 * next.z, 100)
  assert.equal(next.y + 60 * next.z, 60)
  // 已经到上限时不动，避免滚轮继续放大后坐标漂移。
  assert.deepEqual(zoomCamera({ x: 0, y: 0, z: 3 }, 2, 50, 50), { x: 0, y: 0, z: 3 })
})

test('fits content into the viewport and centers it', () => {
  const fit = fitCamera({ x: 0, y: 0, width: 1000, height: 500 }, { width: 500, height: 400 }, 0)
  assert.equal(fit.z, 0.5)
  assert.equal(fit.x, 0)
  assert.equal(fit.y, 75)

  // 内容本身比视口小：不放大到超过 1:1 太多；100% 以上只在必要时才用。
  const small = fitCamera({ x: 20, y: 10, width: 100, height: 50 }, { width: 500, height: 400 }, 24)
  assert.equal(small.z, 3)
  assert.equal(small.x, (500 - 100 * 3) / 2 - 20 * 3)
  assert.equal(small.y, Math.round((400 - 50 * 3) / 2 - 10 * 3))
})

test('bows short links between neighbouring screens', () => {
  // 横向连线：上下各鼓 10px，控制点在 1/3 与 2/3 处。
  assert.equal(
    designBowPath([0, 100], [300, 100], -10),
    'M0 100C100 90 200 90 300 100',
  )
  // 纵向连线改为左右偏移，鼓的方向垂直于连线。
  assert.equal(
    designBowPath([50, 0], [50, 200], 10),
    'M50 0C60 66.7 60 133.3 50 200',
  )
  // 起点终点重合时不画弧，避免出现 NaN。
  assert.equal(designBowPath([10, 10], [10, 10], 8), 'M10 10')
})
