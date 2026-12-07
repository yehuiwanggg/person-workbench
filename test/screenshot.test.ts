import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clampRect,
  cropPixels,
  isClickGesture,
  isRepeatedClick,
  moveRect,
  placeToolbar,
  pointInRect,
  rectFromPoints,
  resizeRect,
  screenshotFileName,
} from '../src/shared/screenshot'

const bounds = { x: 0, y: 0, width: 1000, height: 800 }

test('rectFromPoints 支持反向拖拽并夹在屏幕内', () => {
  assert.deepEqual(rectFromPoints({ x: 300, y: 200 }, { x: 100, y: 50 }, bounds), {
    x: 100,
    y: 50,
    width: 200,
    height: 150,
  })
  assert.deepEqual(rectFromPoints({ x: 900, y: 700 }, { x: 1200, y: 900 }, bounds), {
    x: 900,
    y: 700,
    width: 100,
    height: 100,
  })
})

test('clampRect 处理完全在屏幕外的选区', () => {
  assert.deepEqual(clampRect({ x: 1200, y: -50, width: 100, height: 100 }, bounds), {
    x: 1000,
    y: 0,
    width: 0,
    height: 50,
  })
})

test('moveRect 保持尺寸并停在屏幕边缘', () => {
  assert.deepEqual(moveRect({ x: 100, y: 100, width: 200, height: 100 }, 50, -30, bounds), {
    x: 150,
    y: 70,
    width: 200,
    height: 100,
  })
  assert.deepEqual(moveRect({ x: 100, y: 100, width: 200, height: 100 }, 2000, 2000, bounds), {
    x: 800,
    y: 700,
    width: 200,
    height: 100,
  })
})

test('resizeRect 按方向缩放并保留最小尺寸', () => {
  const rect = { x: 100, y: 100, width: 200, height: 100 }
  assert.deepEqual(resizeRect(rect, 'se', 50, 20, bounds), {
    x: 100,
    y: 100,
    width: 250,
    height: 120,
  })
  assert.deepEqual(resizeRect(rect, 'nw', -50, -20, bounds), {
    x: 50,
    y: 80,
    width: 250,
    height: 120,
  })
  // 一直往内拖，宽高不会小于 8；左边界也不会越过右边界。
  assert.deepEqual(resizeRect(rect, 'w', 500, 0, bounds), {
    x: 292,
    y: 100,
    width: 8,
    height: 100,
  })
  assert.deepEqual(resizeRect(rect, 'n', 0, -200, bounds), {
    x: 100,
    y: 0,
    width: 200,
    height: 200,
  })
  // 贴边小选区拖左侧/上侧时，不能把坐标推到负值，也不能留下不足 8 DIP 的边。
  assert.deepEqual(resizeRect({ x: 0, y: 0, width: 3, height: 4 }, 'nw', 0, 0, bounds), {
    x: 0,
    y: 0,
    width: 8,
    height: 8,
  })
})

test('pointInRect 包含边界', () => {
  const rect = { x: 10, y: 10, width: 20, height: 20 }
  assert.equal(pointInRect({ x: 10, y: 10 }, rect), true)
  assert.equal(pointInRect({ x: 30, y: 30 }, rect), true)
  assert.equal(pointInRect({ x: 31, y: 30 }, rect), false)
})

test('isClickGesture 只把没有明显移动的按下抬起算点击', () => {
  assert.equal(isClickGesture({ x: 10, y: 10 }, { x: 12, y: 10 }), true)
  assert.equal(isClickGesture({ x: 10, y: 10 }, { x: 13, y: 10 }), false)
  // 标注笔画哪怕起止很近，只要超过阈值就不能触发双击复制。
  assert.equal(isClickGesture({ x: 10, y: 10 }, { x: 10, y: 14 }), false)
})

test('isRepeatedClick 要求已有选区并且两次单击位置、时间都接近', () => {
  const selection = { x: 100, y: 100, width: 200, height: 100 }
  const click = { at: 1000, x: 150, y: 150, selection }
  assert.equal(isRepeatedClick(click, { x: 152, y: 151 }, 1300), true)
  // 从无选区起双击只建立选区，不复制。
  assert.equal(isRepeatedClick({ ...click, selection: null }, { x: 150, y: 150 }, 1300), false)
  // 第二击落在旧选区外，不能复制。
  assert.equal(isRepeatedClick(click, { x: 400, y: 150 }, 1300), false)
  assert.equal(isRepeatedClick(click, { x: 150, y: 150 }, 1700), false)
  assert.equal(isRepeatedClick(click, { x: 160, y: 150 }, 1300), false)
  assert.equal(isRepeatedClick(null, { x: 150, y: 150 }, 1300), false)
})

test('cropPixels 按缩放比映射到物理像素并夹在图片内', () => {
  // 1920×1080 的界面截图生成 3000×1890：横向 1.5625、纵向 1.75，起止分别 floor/ceil。
  assert.deepEqual(
    cropPixels({ x: 100, y: 50, width: 200, height: 100 }, 3000, 1890, 1920, 1080),
    { sx: 156, sy: 87, sw: 313, sh: 176 },
  )
  // 选区贴到右下角，结束坐标不能超出图片尺寸，且至少裁出 1×1。
  const corner = cropPixels({ x: 1919, y: 1079, width: 1, height: 1 }, 1920, 1080, 1920, 1080)
  assert.deepEqual(corner, { sx: 1919, sy: 1079, sw: 1, sh: 1 })
  const tiny = cropPixels({ x: 1919.6, y: 1079.6, width: 1, height: 1 }, 1920, 1080, 1920, 1080)
  assert.equal(tiny.sw, 1)
  assert.equal(tiny.sh, 1)
})

test('placeToolbar 跟在选区下方，贴底翻到上方并夹在屏幕内', () => {
  const toolbar = { width: 300, height: 40 }
  assert.deepEqual(placeToolbar({ x: 100, y: 100, width: 200, height: 100 }, toolbar, bounds), {
    x: 50,
    y: 210,
  })
  // 选区贴底：下方放不下，翻到选区上方。
  assert.deepEqual(placeToolbar({ x: 700, y: 740, width: 200, height: 50 }, toolbar, bounds), {
    x: 650,
    y: 690,
  })
  // 贴左右边时工具条不能出屏。
  assert.equal(placeToolbar({ x: 900, y: 100, width: 90, height: 50 }, toolbar, bounds).x, 692)
  assert.equal(placeToolbar({ x: 5, y: 100, width: 50, height: 50 }, toolbar, bounds).x, 8)
})

test('screenshotFileName 使用本地时间并补零', () => {
  const date = new Date(2026, 10, 27, 9, 5, 3)
  assert.equal(screenshotFileName(date), '截图-20261127-090503.png')
})