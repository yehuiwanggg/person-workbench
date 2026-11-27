import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clampChatWidth,
  clampDevSideWidth,
  clampLayout,
  clampPublishRatio,
  maxDevSideWidth,
  parseLayout,
  DEFAULT_LAYOUT,
} from '../src/shared/layout'

test('parseLayout: empty or malformed falls back to defaults', () => {
  assert.deepEqual(parseLayout(null), DEFAULT_LAYOUT)
  assert.deepEqual(parseLayout('not json'), DEFAULT_LAYOUT)
  assert.deepEqual(parseLayout('{"version":2,"chatWidth":900}'), DEFAULT_LAYOUT)
})

test('parseLayout: keeps finite versioned values and fills missing slots', () => {
  assert.deepEqual(parseLayout('{"version":1,"chatWidth":500,"devSideWidth":280}'), {
    version: 1,
    chatWidth: 500,
    devSideWidth: 280,
    publishRatio: 0.5,
  })
})

test('clampChatWidth: leaves the center pane at least 600px wide', () => {
  assert.equal(clampChatWidth(900, 300, 1440), 530)
  assert.equal(clampChatWidth(1200, 300, 1920), 1010)
  assert.equal(clampChatWidth(200, 300, 1440), 340)
})

test('dev side width: bounded by the center minimum and the hard cap', () => {
  assert.equal(maxDevSideWidth(1440, 420), 410)
  assert.equal(clampDevSideWidth(500, 1440, 420), 410)
  assert.equal(clampDevSideWidth(100, 1440, 420), 220)
  assert.equal(clampDevSideWidth(500, 1920, 420), 420)
})

test('publish ratio is clamped to the visible range', () => {
  assert.equal(clampPublishRatio(-1), 0.12)
  assert.equal(clampPublishRatio(0.5), 0.5)
  assert.equal(clampPublishRatio(2), 0.85)
})

test('clampLayout adjusts both widths and the vertical ratio together', () => {
  assert.deepEqual(clampLayout({ version: 1, chatWidth: 900, devSideWidth: 300, publishRatio: 2 }, 1440), {
    version: 1,
    chatWidth: 530,
    devSideWidth: 300,
    publishRatio: 0.85,
  })
})