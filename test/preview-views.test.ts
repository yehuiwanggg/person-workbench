import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FilePreviewResult, FilePreviewKind } from '../src/shared/file-preview'
import {
  defaultViewFor,
  previewViewOptions,
  resolveView,
  viewAvailable,
} from '../src/renderer/src/features/dev-workbench/files/preview-views'

function previewOf(kind: FilePreviewKind): FilePreviewResult {
  return { path: `D:/demo/${kind}.bin`, name: `${kind}.bin`, size: 10, kind }
}

test('每种预览类型有默认视图，不可用时回退', () => {
  assert.equal(defaultViewFor(previewOf('text')), 'text')
  assert.equal(defaultViewFor(previewOf('csv')), 'table')
  assert.equal(defaultViewFor(previewOf('image')), 'image')
  assert.equal(defaultViewFor(previewOf('pdf')), 'pdf')
  assert.equal(defaultViewFor(previewOf('video')), 'media')
  assert.equal(defaultViewFor(previewOf('audio')), 'media')
  assert.equal(defaultViewFor(previewOf('binary')), 'hex')
  assert.equal(viewAvailable('image', previewOf('pdf')), false)
  assert.equal(viewAvailable('text', previewOf('csv')), true)
  assert.equal(viewAvailable('table', previewOf('text')), false)
  // 十六进制所有类型都能看，作为兜底。
  assert.equal(viewAvailable('hex', previewOf('pdf')), true)
  assert.equal(viewAvailable('hex', null), false)
})

test('视图按钮：CSV 提供表格/文本/十六进制，音视频提供对应播放视图', () => {
  assert.deepEqual(previewViewOptions(previewOf('csv')).map((item) => item.view), ['table', 'text', 'hex'])
  assert.deepEqual(previewViewOptions(previewOf('video')).map((item) => item.view), ['media', 'hex'])
  assert.deepEqual(previewViewOptions(previewOf('audio')).map((item) => item.label), ['音频', '十六进制'])
  assert.deepEqual(previewViewOptions(previewOf('pdf')).map((item) => item.view), ['pdf', 'hex'])
  assert.deepEqual(previewViewOptions(previewOf('binary')).map((item) => item.view), ['hex'])
  assert.deepEqual(previewViewOptions(previewOf('text')).map((item) => item.view), ['text', 'hex'])
})

test('HTML/JSON/YAML/DOCX/XLSX 的默认视图与可用性', () => {
  const html = { ...previewOf('text'), path: 'D:/demo/page.html', htmlUrl: 'http://127.0.0.1:9/media/t/page.html' }
  assert.equal(defaultViewFor(html), 'html')
  assert.equal(viewAvailable('html', html), true)
  assert.equal(viewAvailable('tree', html), false)
  assert.deepEqual(previewViewOptions(html).map((item) => item.view), ['html', 'text', 'hex'])

  const json = { ...previewOf('text'), path: 'D:/demo/data.json', structured: 'json' as const }
  assert.equal(defaultViewFor(json), 'tree')
  assert.equal(viewAvailable('tree', json), true)
  assert.equal(viewAvailable('html', json), false)
  assert.deepEqual(previewViewOptions(json).map((item) => item.view), ['tree', 'text', 'hex'])

  const docx = previewOf('docx')
  const xlsx = previewOf('xlsx')
  assert.equal(defaultViewFor(docx), 'docx')
  assert.equal(defaultViewFor(xlsx), 'xlsx')
  assert.equal(viewAvailable('docx', docx), true)
  assert.equal(viewAvailable('xlsx', docx), false)
  assert.deepEqual(previewViewOptions(docx).map((item) => item.view), ['docx', 'hex'])
  assert.deepEqual(previewViewOptions(xlsx).map((item) => item.view), ['xlsx', 'hex'])
  // 换文件后旧视图不适用时回退到新文件默认视图。
  assert.equal(resolveView('tree', docx), 'docx')
  assert.equal(resolveView('tree', json), 'tree')
  assert.equal(resolveView('tree', null), 'tree')
})
