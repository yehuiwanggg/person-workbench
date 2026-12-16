import { createReadStream, existsSync, statSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import { basename, resolve } from 'node:path'

/**
 * 成片分享服务：让手机在同一个局域网里直接看成片。
 *
 * 和媒体服务（127.0.0.1）不同，这个服务要监听 0.0.0.0 才能被手机访问，所以：
 * - 只提供显式登记过的文件，不做目录浏览；
 * - 路径里带随机 token，链接泄漏也只是某一条成片；
 * - 默认关闭，用户点「分享」才启动，可随时停止。
 */

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.srt': 'text/plain; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
}

/** 取一个局域网 IPv4；没有就退回 127.0.0.1（只能本机看）。 */
export function lanAddress(): string {
  const groups = networkInterfaces()
  const candidates: string[] = []
  for (const list of Object.values(groups)) {
    for (const item of list ?? []) {
      if (item.family !== 'IPv4' || item.internal) continue
      candidates.push(item.address)
    }
  }
  // 常见家用/办公网段优先，避免选到虚拟网卡。
  const preferred = candidates.find((ip) => /^192\.168\./.test(ip))
    ?? candidates.find((ip) => /^10\./.test(ip))
    ?? candidates.find((ip) => /^172\.(1[6-9]|2\d|3[01])\./.test(ip))
  return preferred ?? candidates[0] ?? '127.0.0.1'
}

function serveFile(req: IncomingMessage, res: ServerResponse, filePath: string, download: boolean): void {
  if (!existsSync(filePath)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
    return
  }
  const info = statSync(filePath)
  if (!info.isFile()) {
    res.writeHead(404)
    res.end()
    return
  }
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase()
  const headers: Record<string, string | number> = {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
  }
  if (download) {
    // 文件名基本都是中文：filename 只放 ASCII 兜底，真正的名字走 RFC 5987 的
    // filename*，否则部分浏览器会存成「%E5%AE%8C%E6%95%B4-%E7%94%B2.mp4」。
    const name = basename(filePath)
    const ascii = name.replace(/[^\x20-\x7e]+/g, '_').replace(/["\\]/g, '_')
    headers['content-disposition'] = `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
  }
  const range = req.headers.range
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (!match) {
      res.writeHead(416, { ...headers, 'content-range': `bytes */${info.size}` })
      res.end()
      return
    }
    let start = match[1] ? Number(match[1]) : 0
    let end = match[2] ? Number(match[2]) : info.size - 1
    if (!match[1] && match[2]) {
      const suffix = Number(match[2])
      start = Math.max(0, info.size - suffix)
      end = info.size - 1
    }
    if (start > end || start >= info.size) {
      res.writeHead(416, { ...headers, 'content-range': `bytes */${info.size}` })
      res.end()
      return
    }
    end = Math.min(end, info.size - 1)
    res.writeHead(206, {
      ...headers,
      'content-range': `bytes ${start}-${end}/${info.size}`,
      'content-length': end - start + 1,
    })
    if (req.method === 'HEAD') { res.end(); return }
    createReadStream(filePath, { start, end }).pipe(res)
    return
  }
  res.writeHead(200, { ...headers, 'content-length': info.size })
  if (req.method === 'HEAD') { res.end(); return }
  createReadStream(filePath).pipe(res)
}

export interface ShareEntry {
  name: string
  path: string
}

/** 分享页要展示的信息；手机扫码打开的就是这一页。 */
export interface SharePageMeta {
  title: string
  file: string
  subtitles: string | null
  cover: string | null
  size: number
  modifiedAt: number
}

/** 一次分享可以带多条成片；手机上先进列表页，再点进去看。 */
export interface ShareIndexMeta {
  title: string
  /** 桌面端点的那一条，列表里高亮。 */
  highlight: string | null
  items: SharePageMeta[]
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/**
 * 手机分享页：竖屏优先的极简播放页。
 *
 * 不用任何外部资源（字体/脚本/CDN）：手机连的是局域网，外网可能根本不通。
 * 播放器用原生 `<video>`，有字幕就挂 `<track>`，有封面就当 poster。
 */
function sharePageHtml(meta: SharePageMeta, urls: { video: string; subtitles: string | null; cover: string | null; download: string }): string {
  const title = escapeHtml(meta.title)
  const file = escapeHtml(meta.file)
  const when = new Date(meta.modifiedAt).toLocaleString('zh-CN', { hour12: false })
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title}</title>
<style>${SHARE_CSS}</style>
</head>
<body>
  <h1>${title}</h1>
  <div class="meta">${file} · ${formatSize(meta.size)} · ${escapeHtml(when)}</div>
  <video controls playsinline preload="metadata"${urls.cover ? ` poster="${escapeHtml(urls.cover)}"` : ''}>
    <source src="${escapeHtml(urls.video)}" type="video/mp4">
    ${urls.subtitles ? `<track kind="subtitles" srclang="zh" label="中文字幕" src="${escapeHtml(urls.subtitles)}" default>` : ''}
    你的浏览器不支持 video 标签，可以点下面的按钮下载。
  </video>
  <div class="actions">
    <a class="button" href="${escapeHtml(urls.download)}">下载成片</a>
    ${urls.subtitles ? `<a class="button ghost" href="${escapeHtml(urls.subtitles)}">下载字幕</a>` : ''}
  </div>
  <p class="hint">链接只在电脑上的分享开启期间有效；手机需要和电脑连同一个局域网。</p>
</body>
</html>`
}

const SHARE_CSS = `
  :root { color-scheme: dark light; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 16px 14px 28px;
    font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: #0f1115; color: #e8eaed;
    min-height: 100vh;
  }
  h1 { font-size: 17px; font-weight: 650; margin: 0 0 4px; word-break: break-all; }
  .meta { font-size: 12px; color: #9aa0a6; margin-bottom: 14px; word-break: break-all; }
  .hint { margin-top: 18px; font-size: 12px; color: #6b7280; }
  video { width: 100%; border-radius: 12px; background: #000; display: block; }
  .actions { display: flex; gap: 10px; margin-top: 16px; }
  a.button {
    flex: 1; text-align: center; text-decoration: none;
    padding: 12px 10px; border-radius: 10px; font-weight: 600; font-size: 14px;
    background: #2f5d50; color: #fff;
  }
  a.button.ghost { background: transparent; color: #9aa0a6; border: 1px solid #2a2e35; }
  ul.films { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
  ul.films li a {
    display: flex; gap: 12px; align-items: center; text-decoration: none; color: inherit;
    background: #171a20; border: 1px solid #22262e; border-radius: 12px; padding: 10px;
  }
  ul.films li.current a { border-color: #2f5d50; box-shadow: 0 0 0 1px #2f5d50 inset; }
  ul.films .thumb {
    width: 108px; height: 61px; flex: none; border-radius: 8px; overflow: hidden;
    background: #000; display: flex; align-items: center; justify-content: center;
    color: #6b7280; font-size: 11px;
  }
  ul.films .thumb img { width: 100%; height: 100%; object-fit: cover; }
  ul.films .film-body { min-width: 0; }
  ul.films .film-name { font-size: 13px; font-weight: 600; word-break: break-all; }
  ul.films .film-meta { font-size: 11px; color: #9aa0a6; margin-top: 2px; }
  .badge {
    display: inline-block; margin-left: 6px; padding: 0 6px; border-radius: 999px;
    font-size: 10px; line-height: 16px; background: #2f5d50; color: #fff; vertical-align: 1px;
  }
`

/** 手机上的成片列表：一次分享可以把整个导出目录都给出去。 */
function shareIndexHtml(index: ShareIndexMeta, links: { watch: (file: string) => string; cover: (cover: string) => string }): string {
  const rows = index.items.map((item) => {
    const current = index.highlight === item.file
    const when = new Date(item.modifiedAt).toLocaleString('zh-CN', { hour12: false })
    const thumb = item.cover
      ? `<img src="${escapeHtml(links.cover(item.cover))}" alt="">`
      : '无封面'
    return `<li${current ? ' class="current"' : ''}><a href="${escapeHtml(links.watch(item.file))}">
  <span class="thumb">${thumb}</span>
  <span class="film-body">
    <span class="film-name">${escapeHtml(item.file.replace(/\.mp4$/i, ''))}${current ? '<span class="badge">刚导出</span>' : ''}</span>
    <span class="film-meta">${formatSize(item.size)} · ${escapeHtml(when)}${item.subtitles ? ' · 有字幕' : ''}</span>
  </span>
</a></li>`
  }).join('\n')
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escapeHtml(index.title)}</title>
<style>${SHARE_CSS}</style>
</head>
<body>
  <h1>${escapeHtml(index.title)}</h1>
  <div class="meta">共 ${index.items.length} 条成片，点一条开始播放</div>
  <ul class="films">
${rows}
  </ul>
  <p class="hint">链接只在电脑上的分享开启期间有效；手机需要和电脑连同一个局域网。</p>
</body>
</html>`
}

export class VideoShareServer {
  private server: Server | null = null
  private port = 0
  private token = ''
  private files = new Map<string, string>()
  private ip = ''
  private index: ShareIndexMeta | null = null

  /** 启动（或更新）分享：只对外提供这批文件。 */
  async start(entries: ShareEntry[], index: ShareIndexMeta | null = null): Promise<{ ip: string; port: number; token: string }> {
    this.files = new Map(entries.map((entry) => [entry.name, resolve(entry.path)]))
    this.index = index
    if (this.server && this.port) {
      return { ip: this.ip, port: this.port, token: this.token }
    }
    this.token = randomBytes(9).toString('hex')
    const server = createServer((req, res) => {
      try {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405)
          res.end()
          return
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        // /s/<token>/          手机列表页
        // /s/<token>/w/<文件>  单条成片的播放页
        // /s/<token>/<文件名>  文件本身（支持 Range 与 ?download=1）
        const match = /^\/s\/([a-f0-9]+)\/(.*)$/.exec(url.pathname)
        if (!match || match[1] !== this.token) {
          res.writeHead(404)
          res.end()
          return
        }
        const name = decodeURIComponent(match[2])
        if (!name) {
          if (!this.index) {
            res.writeHead(404)
            res.end()
            return
          }
          const page = shareIndexHtml(this.index, {
            watch: (file) => this.watchUrlOf(file),
            cover: (cover) => this.urlOf(cover),
          })
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
          if (req.method === 'HEAD') res.end()
          else res.end(page)
          return
        }
        if (name.startsWith('w/')) {
          const file = decodeURIComponent(name.slice(2))
          const item = this.index?.items.find((entry) => entry.file === file)
          if (!item) {
            res.writeHead(404)
            res.end()
            return
          }
          const page = sharePageHtml(item, {
            video: this.urlOf(item.file),
            subtitles: item.subtitles ? this.urlOf(item.subtitles) : null,
            cover: item.cover ? this.urlOf(item.cover) : null,
            download: this.urlOf(item.file, '?download=1'),
          })
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
          if (req.method === 'HEAD') res.end()
          else res.end(page)
          return
        }
        const filePath = this.files.get(name)
        if (!filePath) {
          res.writeHead(404)
          res.end()
          return
        }
        serveFile(req, res, filePath, url.searchParams.get('download') === '1')
      } catch {
        res.writeHead(500)
        res.end()
      }
    })
    await new Promise<void>((resolveStart, rejectStart) => {
      server.once('error', rejectStart)
      server.listen(0, '0.0.0.0', () => resolveStart())
    })
    const address = server.address()
    if (!address || typeof address === 'string') {
      server.close()
      throw new Error('成片分享服务启动失败')
    }
    this.server = server
    this.port = address.port
    this.ip = lanAddress()
    return { ip: this.ip, port: this.port, token: this.token }
  }

  /** 某条成片（及其字幕/封面）的分享地址。 */
  urlOf(name: string, extra = ''): string {
    if (!this.port) return ''
    return `http://${this.ip}:${this.port}/s/${this.token}/${encodeURIComponent(name)}${extra}`
  }

  /** 手机播放页地址（二维码扫的就是它）。 */
  get pageUrl(): string {
    if (!this.port) return ''
    return `http://${this.ip}:${this.port}/s/${this.token}/`
  }

  /** 单条成片的播放页地址。 */
  watchUrlOf(file: string): string {
    if (!this.port) return ''
    return `http://${this.ip}:${this.port}/s/${this.token}/w/${encodeURIComponent(file)}`
  }

  get active(): boolean {
    return Boolean(this.server && this.port)
  }

  get names(): string[] {
    return [...this.files.keys()]
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    this.port = 0
    this.files.clear()
    this.index = null
    if (!server) return
    await new Promise<void>((done) => server.close(() => done()))
  }
}
