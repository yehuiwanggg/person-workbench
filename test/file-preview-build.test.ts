import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { buildFilePreview, type MediaRegistrar } from '../src/main/files/file-preview'
import { MAX_OFFICE_UNCOMPRESSED_BYTES } from '../src/shared/file-preview'

async function previewOf(dir: string, name: string, bytes: Buffer, registerMedia: MediaRegistrar) {
  const target = join(dir, name)
  await writeFile(target, bytes)
  const info = await stat(target)
  return buildFilePreview({
    target,
    name,
    size: info.size,
    mtimeMs: info.mtimeMs,
    registerMedia,
  })
}

const stubMedia: MediaRegistrar = (filePath, mime) =>
  `http://127.0.0.1:9/media/token/${encodeURIComponent(filePath.split(/[\\/]/).pop() ?? '')}?mime=${encodeURIComponent(mime)}`

test('CSV/TSV 返回表格类型与完整文本，保持只读', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pw-preview-csv-'))
  try {
    const csv = await previewOf(dir, 'data.csv', Buffer.from('a,b\n1,2\n', 'utf8'), stubMedia)
    assert.equal(csv.kind, 'csv')
    assert.equal(csv.mime, 'text/csv')
    assert.equal(csv.text, 'a,b\n1,2\n')
    assert.equal(csv.editable, false)
    const tsv = await previewOf(dir, 'data.tsv', Buffer.from('a\tb\n', 'utf8'), stubMedia)
    assert.equal(tsv.kind, 'csv')
    assert.equal(tsv.mime, 'text/tab-separated-values')
    // 名为 .csv 但内容不是文本时仍按内容嗅探，不硬套表格。
    const binary = await previewOf(dir, 'fake.csv', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), stubMedia)
    assert.equal(binary.kind, 'image')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('PDF/视频/音频走本地媒体地址，不内联 base64', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pw-preview-stream-'))
  try {
    const pdf = await previewOf(dir, 'doc.pdf', Buffer.from('%PDF-1.7\n%%EOF\n'), stubMedia)
    assert.equal(pdf.kind, 'pdf')
    assert.equal(pdf.mime, 'application/pdf')
    assert.match(pdf.url ?? '', /^http:\/\/127\.0\.0\.1:9\/media\/token\//)
    assert.equal(pdf.dataUrl, undefined)

    const mp4 = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftypisom'),
      Buffer.alloc(8),
    ])
    const video = await previewOf(dir, 'clip.mp4', mp4, stubMedia)
    assert.equal(video.kind, 'video')
    assert.equal(video.mime, 'video/mp4')
    assert.ok(video.url)

    const mp3 = await previewOf(dir, 'sound.mp3', Buffer.from('ID3\x04\x00\x00', 'latin1'), stubMedia)
    assert.equal(mp3.kind, 'audio')
    assert.equal(mp3.mime, 'audio/mpeg')
    assert.ok(mp3.url)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('媒体服务不可用时流式类型降级为十六进制并说明原因', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pw-preview-fallback-'))
  try {
    const pdf = await previewOf(dir, 'doc.pdf', Buffer.from('%PDF-1.7\n%%EOF\n'), () => null)
    assert.equal(pdf.kind, 'binary')
    assert.equal(pdf.mime, 'application/pdf')
    assert.ok(pdf.hexWindow)
    assert.match(pdf.reason ?? '', /默认程序/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('SVG 归到图片视图；超过 10MB 的图片改走媒体地址', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pw-preview-image-'))
  try {
    const svg = await previewOf(
      dir,
      'icon.svg',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8"/></svg>'),
      stubMedia,
    )
    assert.equal(svg.kind, 'image')
    assert.equal(svg.mime, 'image/svg+xml')
    assert.match(svg.dataUrl ?? '', /^data:image\/svg\+xml;base64,/)

    const pngHead = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const bigPng = Buffer.concat([pngHead, Buffer.alloc(11 * 1024 * 1024)])
    const big = await previewOf(dir, 'big.png', bigPng, stubMedia)
    assert.equal(big.kind, 'image')
    assert.equal(big.mime, 'image/png')
    assert.ok(big.url)
    assert.equal(big.dataUrl, undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('HTML/JSON/YAML 保持文本可编辑，并附带沙箱地址或结构化标记', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pw-preview-web-'))
  try {
    const html = await previewOf(dir, 'page.html', Buffer.from('<h1>Hello</h1>\n'), stubMedia)
    assert.equal(html.kind, 'text')
    assert.equal(html.mime, 'text/html')
    assert.equal(html.text, '<h1>Hello</h1>\n')
    assert.match(html.htmlUrl ?? '', /^http:\/\/127\.0\.0\.1:9\/media\/token\//)
    assert.equal(html.editable, true)

    // 媒体服务不可用时 HTML 仍可回到源码/十六进制查看。
    const htmlFallback = await previewOf(dir, 'page2.htm', Buffer.from('<p>x</p>'), () => null)
    assert.equal(htmlFallback.kind, 'text')
    assert.equal(htmlFallback.htmlUrl, undefined)
    assert.equal(htmlFallback.text, '<p>x</p>')

    const json = await previewOf(dir, 'data.json', Buffer.from('{"a":1}\n'), stubMedia)
    assert.equal(json.kind, 'text')
    assert.equal(json.structured, 'json')
    assert.equal(json.editable, true)

    const yml = await previewOf(dir, 'config.yml', Buffer.from('a: 1\n'), stubMedia)
    assert.equal(yml.kind, 'text')
    assert.equal(yml.structured, 'yaml')
    assert.equal(yml.editable, true)

    // 普通文本文件不带额外视图标记。
    const plain = await previewOf(dir, 'note.txt', Buffer.from('hi'), stubMedia)
    assert.equal(plain.kind, 'text')
    assert.equal(plain.structured, undefined)
    assert.equal(plain.htmlUrl, undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('DOCX/XLSX 通过本地媒体地址交给渲染层解析；旧版 Office 与超限文件降级', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pw-preview-office-'))
  try {
    const zipBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('dummy-zip-body')])
    const docx = await previewOf(dir, 'report.docx', zipBytes, stubMedia)
    assert.equal(docx.kind, 'docx')
    assert.match(docx.mime ?? '', /wordprocessingml/)
    assert.ok(docx.url)
    assert.equal(docx.editable, false)

    const xlsx = await previewOf(dir, 'book.xlsx', zipBytes, stubMedia)
    assert.equal(xlsx.kind, 'xlsx')
    assert.match(xlsx.mime ?? '', /spreadsheetml/)
    assert.ok(xlsx.url)

    const legacy = await previewOf(dir, 'old.doc', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), stubMedia)
    assert.equal(legacy.kind, 'binary')
    assert.match(legacy.reason ?? '', /Office/)

    // 内容是纯文本的 .doc/.xls 仍按文本预览，不能因为扩展名就强制降级成十六进制。
    const textDoc = await previewOf(dir, 'notes.doc', Buffer.from('plain text notes\n'), stubMedia)
    assert.equal(textDoc.kind, 'text')
    assert.equal(textDoc.editable, true)
    assert.equal(textDoc.text, 'plain text notes\n')

    // 名称是 .docx 但不是 ZIP 容器时仍按二进制处理，不硬套 Word 预览。
    const fake = await previewOf(dir, 'fake.docx', Buffer.from([0x50, 0x4b, 0x03, 0x05, 0x00, 0x00, 0x01]), stubMedia)
    assert.equal(fake.kind, 'binary')

    // 超过 50MB 上限：直接降级，不注册媒体地址。
    let registered = false
    const target = join(dir, 'huge.docx')
    await writeFile(target, zipBytes)
    const info = await stat(target)
    const huge = await buildFilePreview({
      target,
      name: 'huge.docx',
      size: 51 * 1024 * 1024,
      mtimeMs: info.mtimeMs,
      registerMedia: () => {
        registered = true
        return 'http://127.0.0.1:9/media/t/huge.docx'
      },
    })
    assert.equal(huge.kind, 'binary')
    assert.equal(registered, false)
    assert.match(huge.reason ?? '', /50MB/)
    assert.ok(huge.hexWindow)

    // 中央目录声明解压后 128MB+：在进入渲染层解析前就被降级。
    const cdEntries = [MAX_OFFICE_UNCOMPRESSED_BYTES + 1].map((uncompressed, index) => {
      const name = Buffer.from(`f${index}.xml`, 'utf8')
      const header = Buffer.alloc(46)
      header.writeUInt32LE(0x02014b50, 0)
      header.writeUInt32LE(uncompressed, 24)
      header.writeUInt16LE(name.length, 28)
      return Buffer.concat([header, name])
    })
    const cd = Buffer.concat(cdEntries)
    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50, 0)
    eocd.writeUInt16LE(1, 8)
    eocd.writeUInt16LE(1, 10)
    eocd.writeUInt32LE(cd.length, 12)
    eocd.writeUInt32LE(4, 16)
    const bomb = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), cd, eocd])
    const bombTarget = join(dir, 'bomb.docx')
    await writeFile(bombTarget, bomb)
    const bombInfo = await stat(bombTarget)
    let bombRegistered = false
    const bombPreview = await buildFilePreview({
      target: bombTarget,
      name: 'bomb.docx',
      size: bombInfo.size,
      mtimeMs: bombInfo.mtimeMs,
      registerMedia: () => {
        bombRegistered = true
        return 'http://127.0.0.1:9/media/t/bomb.docx'
      },
    })
    assert.equal(bombPreview.kind, 'binary')
    assert.equal(bombRegistered, false)
    assert.match(bombPreview.reason ?? '', /解压后体积或条目数超过限制/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
