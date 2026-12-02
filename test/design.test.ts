import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DESIGN_KIND_SIZES,
  designDirOf,
  formatBytes,
  projectRootOfDesign,
  sameDesignRoot,
} from '../src/shared/design'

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