import test from 'node:test'
import assert from 'node:assert/strict'
import {
  extensionOf,
  imageMimeFor,
  isTextPreviewName,
  MAX_IMAGE_PREVIEW_BYTES,
  MAX_TEXT_PREVIEW_BYTES,
  previewKindFor,
  syntaxLanguageFor,
} from '../src/shared/file-preview'
import { decodeTextFile, encodeTextFile, textBufferVersion } from '../src/main/text-file'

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

test('env 家族与点文件按文本预览，已知二进制仍拒绝', () => {
  assert.equal(previewKindFor('.env', 100), 'text')
  assert.equal(previewKindFor('.env.development', 100), 'text')
  assert.equal(previewKindFor('.env.production.local', 100), 'text')
  assert.equal(previewKindFor('env.example', 100), 'text')
  assert.equal(previewKindFor('dockerignore', 100), 'text')
  assert.equal(previewKindFor('.dockerignore', 100), 'text')
  // 未登记扩展名先按文本试读，主进程再用 NUL 判断是否真的是二进制。
  assert.equal(previewKindFor('notes.xyz', 100), 'text')
  assert.equal(previewKindFor('font.woff2', 100), 'unsupported')
  assert.equal(previewKindFor('archive.zip', 100), 'unsupported')
  assert.equal(previewKindFor('app.exe', 100), 'unsupported')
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

test('代码预览按文件名选择语法，未知文本回退纯文本', () => {
  assert.equal(syntaxLanguageFor('Main.java'), 'java')
  assert.equal(syntaxLanguageFor('App.tsx'), 'typescript')
  assert.equal(syntaxLanguageFor('index.mjs'), 'javascript')
  assert.equal(syntaxLanguageFor('Dockerfile'), 'dockerfile')
  assert.equal(syntaxLanguageFor('deploy.ps1'), 'powershell')
  assert.equal(syntaxLanguageFor('README.md'), 'markdown')
  assert.equal(syntaxLanguageFor('notes.txt'), null)
  assert.equal(syntaxLanguageFor('data.csv'), null)
})

test('文本保留 CRLF 与 BOM，可往返编码', () => {
  const bom = Buffer.from([0xef, 0xbb, 0xbf])
  const bytes = Buffer.concat([bom, Buffer.from('第一行\r\n第二行\r\n')])
  const decoded = decodeTextFile(bytes)
  assert.equal(decoded.text, '第一行\n第二行\n')
  assert.equal(decoded.lineEnding, 'crlf')
  assert.equal(decoded.bom, true)
  assert.equal(decoded.editable, true)
  assert.deepEqual(encodeTextFile(decoded.text, decoded), bytes)
})

test('LF 文本写回仍是 LF，字节版本随内容变化', () => {
  const bytes = Buffer.from('one\ntwo\n')
  const decoded = decodeTextFile(bytes)
  assert.equal(decoded.lineEnding, 'lf')
  assert.equal(decoded.bom, false)
  assert.deepEqual(encodeTextFile(decoded.text, decoded), bytes)
  const version = textBufferVersion(bytes)
  assert.match(version, /^[0-9a-f]{64}$/)
  assert.equal(version, textBufferVersion(Buffer.from(bytes)))
  assert.notEqual(version, textBufferVersion(Buffer.from('one\nthree\n')))
})

test('无效 UTF-8 标记为不可编辑，仍能解码出文本', () => {
  const decoded = decodeTextFile(Buffer.from([0x61, 0xff, 0x62]))
  assert.equal(decoded.editable, false)
  assert.match(decoded.text, /^a\uFFFDb$/)
})