import test from 'node:test'
import assert from 'node:assert/strict'
import {
  extensionOf,
  imageMimeFor,
  syntaxLanguageFor,
} from '../src/shared/file-preview'
import { decodeTextFile, encodeTextFile, textBufferVersion } from '../src/main/files/text-file'

test('扩展名只用于语法和 MIME，不再决定能否预览', () => {
  assert.equal(extensionOf('Dockerfile'), '')
  assert.equal(extensionOf('.gitignore'), '')
  assert.equal(extensionOf('a.test.ts'), '.ts')
  assert.equal(imageMimeFor('cover.PNG'), 'image/png')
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
  const bytes = Buffer.from('a\nb\n')
  const decoded = decodeTextFile(bytes)
  assert.equal(decoded.lineEnding, 'lf')
  assert.deepEqual(encodeTextFile(decoded.text, decoded), bytes)
  assert.notEqual(textBufferVersion(bytes), textBufferVersion(Buffer.from('a\nb')))
})

test('无效 UTF-8 解码后标记为不可编辑', () => {
  const decoded = decodeTextFile(Buffer.from([0x61, 0xff, 0x62]))
  assert.equal(decoded.editable, false)
  assert.match(decoded.text, /a\uFFFDb/)
})