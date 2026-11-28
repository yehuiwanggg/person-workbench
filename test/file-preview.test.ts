import test from 'node:test'
import assert from 'node:assert/strict'
import {
  extensionOf,
  imageMimeFor,
  isTextPreviewName,
  MAX_IMAGE_PREVIEW_BYTES,
  MAX_TEXT_PREVIEW_BYTES,
  previewKindFor,
} from '../src/shared/file-preview'

test('文件预览按扩展名区分文本和图片', () => {
  assert.equal(previewKindFor('Main.java', 1024), 'text')
  assert.equal(previewKindFor('README.md', 1024), 'text')
  assert.equal(previewKindFor('cover.PNG', 1024), 'image')
  assert.equal(previewKindFor('vector.svg', 1024), 'image')
  assert.equal(previewKindFor('archive.zip', 1024), 'unsupported')
  assert.equal(extensionOf('Dockerfile'), '')
  assert.equal(extensionOf('.gitignore'), '')
  assert.equal(extensionOf('a.test.ts'), '.ts')
})

test('无扩展名常见项目文件按文本处理', () => {
  assert.equal(isTextPreviewName('Dockerfile'), true)
  assert.equal(isTextPreviewName('Makefile'), true)
  assert.equal(isTextPreviewName('.gitignore'), true)
  assert.equal(isTextPreviewName('LICENSE'), true)
})

test('超过大小限制时不再预览', () => {
  assert.equal(previewKindFor('big.log', MAX_TEXT_PREVIEW_BYTES + 1), 'too-large')
  assert.equal(previewKindFor('big.png', MAX_IMAGE_PREVIEW_BYTES + 1), 'too-large')
  assert.equal(previewKindFor('big.png', MAX_IMAGE_PREVIEW_BYTES), 'image')
})

test('图片 MIME 与扩展名对应', () => {
  assert.equal(imageMimeFor('a.jpg'), 'image/jpeg')
  assert.equal(imageMimeFor('a.webp'), 'image/webp')
  assert.equal(imageMimeFor('a.txt'), null)
})