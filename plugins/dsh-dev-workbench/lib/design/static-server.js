import { createServer } from 'node:http'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  watch,
  writeFileSync,
} from 'node:fs'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'

/**
 * 设计稿预览单独开一个 127.0.0.1 随机端口。
 *
 * 不挂在 DSH 的 /dsh-dev-workbench 子路径下：设计稿里的 `/assets/x.js`、
 * `./tokens.css` 是相对/根路径，挂在子路径会打到 DSH 上；独立端口还能让
 * 普通 HTML 和未来的开发服务器用同一套 iframe 刷新逻辑。
 */
export const DESIGN_KINDS = ['web', 'app', 'tablet', 'poster', 'slides', 'email']

export const DESIGN_SIZES = {
  web: { width: 1280, height: 800 },
  app: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  poster: { width: 1080, height: 1350 },
  slides: { width: 1280, height: 720 },
  email: { width: 600, height: 960 },
}

const INTERNAL = '/__pw_design__'
const MAX_HTML_BYTES = 8 * 1024 * 1024
const MAX_META_BYTES = 16 * 1024
const DEBOUNCE_MS = 140
const IGNORED = /(^|[\\/])(\.git|node_modules|exports|refs|\.cache|\.next|\.turbo)([\\/]|$)/i

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon',
}

const PICKER_SCRIPT = String.raw`(function () {
  var enabled = false
  var overlay = null
  var box = null
  var tag = null
  var current = null

  function ensure() {
    if (overlay) return
    overlay = document.createElement('div')
    overlay.setAttribute('data-pw-design-picker', '')
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:none'
    box = document.createElement('div')
    box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #c8763f;background:rgba(200,118,63,.10);border-radius:3px;transition:all .06s linear'
    tag = document.createElement('div')
    tag.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;max-width:70vw;padding:3px 7px;border-radius:4px;background:#1f2321;color:#fff;font:11px/1.5 ui-monospace,Consolas,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:none'
    overlay.appendChild(box)
    overlay.appendChild(tag)
    document.documentElement.appendChild(overlay)
  }

  function pathOf(el) {
    if (!el || el === document.documentElement) return 'html'
    if (el === document.body) return 'body'
    var parts = []
    var node = el
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node.id) {
        parts.unshift('#' + CSS.escape(node.id))
        break
      }
      var name = node.tagName.toLowerCase()
      var parent = node.parentElement
      if (!parent) { parts.unshift(name); break }
      var index = 1
      for (var i = 0; i < parent.children.length; i += 1) {
        var child = parent.children[i]
        if (child === node) break
        if (child.tagName === node.tagName) index += 1
      }
      parts.unshift(name + ':nth-of-type(' + index + ')')
      node = parent
    }
    return parts.join(' > ')
  }

  function describe(el) {
    var rect = el.getBoundingClientRect()
    var style = getComputedStyle(el)
    var text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160)
    var classes = []
    for (var i = 0; i < el.classList.length && i < 8; i += 1) classes.push(el.classList[i])
    return {
      source: 'pw-design',
      type: 'select',
      selector: pathOf(el),
      tag: el.tagName.toLowerCase(),
      classes: classes,
      text: text,
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
      styles: {
        color: style.color,
        background: style.backgroundColor,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        padding: style.padding,
        borderRadius: style.borderRadius
      },
      html: String(el.outerHTML || '').slice(0, 800),
      path: location.pathname,
      title: document.title
    }
  }

  function paint(el) {
    if (!overlay || !box || !tag || el === current) return
    current = el
    var rect = el.getBoundingClientRect()
    box.style.display = 'block'
    box.style.left = rect.left + 'px'
    box.style.top = rect.top + 'px'
    box.style.width = rect.width + 'px'
    box.style.height = rect.height + 'px'
    tag.style.display = 'block'
    tag.style.left = Math.max(4, Math.min(window.innerWidth - 8, rect.left)) + 'px'
    tag.style.top = (rect.top > 28 ? rect.top - 24 : rect.bottom + 6) + 'px'
    tag.textContent = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + '  ' + (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 42)
  }

  function hide() {
    current = null
    if (box) box.style.display = 'none'
    if (tag) tag.style.display = 'none'
    if (overlay) overlay.style.display = enabled ? 'block' : 'none'
    document.documentElement.style.cursor = enabled ? 'crosshair' : ''
  }

  function onMove(event) {
    if (!enabled) return
    var el = document.elementFromPoint(event.clientX, event.clientY)
    if (!el || el === overlay || el === box || el === tag) return
    paint(el)
  }

  function onClick(event) {
    if (!enabled) return
    var el = document.elementFromPoint(event.clientX, event.clientY)
    if (!el || el === overlay || el === box || el === tag) return
    event.preventDefault()
    event.stopPropagation()
    var payload = describe(el)
    paint(el)
    try { window.parent.postMessage(payload, '*') } catch (_) {}
  }

  function onKey(event) {
    if (event.key !== 'Escape' || !enabled) return
    enabled = false
    hide()
    try { window.parent.postMessage({ source: 'pw-design', type: 'picker-state', enabled: false }, '*') } catch (_) {}
  }

  window.addEventListener('message', function (event) {
    var data = event.data || {}
    if (data.source !== 'pw-design-host' || data.type !== 'picker') return
    enabled = Boolean(data.enabled)
    ensure()
    if (enabled) {
      overlay.style.display = 'block'
      document.documentElement.style.cursor = 'crosshair'
    } else {
      hide()
    }
  })

  document.addEventListener('mousemove', onMove, true)
  document.addEventListener('click', onClick, true)
  document.addEventListener('keydown', onKey, true)
  ensure()
  try { window.parent.postMessage({ source: 'pw-design', type: 'ready' }, '*') } catch (_) {}
})();`

function isIgnored(name) {
  return name.startsWith('.') || IGNORED.test(name)
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 只认本机端口，防止 DNS 重绑定后从别的 Host 读设计稿。 */
export function hostOk(host, port) {
  if (!host) return false
  const lower = String(host).toLowerCase()
  return (
    lower === `127.0.0.1:${port}` ||
    lower === `localhost:${port}` ||
    lower === `[::1]:${port}`
  )
}

/** 把 picker 注入到 HTML 末尾；没有 body 就直接追加。 */
export function injectPicker(html) {
  const script = `<script src="${INTERNAL}/picker.js"></script>`
  if (/<\/body\s*>/i.test(html)) return html.replace(/<\/body\s*>/i, `${script}</body>`)
  return `${html}${script}`
}

/**
 * 解析 HTML 里的设计元信息。
 * 模型按 design-studio 的约定写 <meta name="dsh-design" content="app 390x844">；
 * 没写就按 web 处理，保证手写的单页也能直接打开。
 */
export function parseDesignMeta(html) {
  const source = String(html || '')
  const meta = source.match(/<meta[^>]*name\s*=\s*["']dsh-design["'][^>]*>/i)
  const content = meta ? (meta[0].match(/content\s*=\s*["']([^"']*)["']/i)?.[1] ?? '') : ''
  const tokens = content.toLowerCase().split(/[\s,;:]+/).filter(Boolean)
  const kind = tokens.find((item) => DESIGN_KINDS.includes(item)) ?? 'web'
  const size = content.match(/(\d{2,4})\s*[x×]\s*(\d{2,4})/i)
  const fallback = DESIGN_SIZES[kind] ?? DESIGN_SIZES.web
  const title = source.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() ?? ''
  return {
    kind,
    width: size ? Number(size[1]) : fallback.width,
    height: size ? Number(size[2]) : fallback.height,
    title,
  }
}

/** 设计目录里的 HTML 屏，按 index.html 优先、其余按相对路径排序。 */
export function listDesignFiles(root) {
  const screens = []
  const walk = (dir, prefix, depth) => {
    let entries = []
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (isIgnored(entry.name)) continue
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 3) walk(abs, rel, depth + 1)
        continue
      }
      if (!/\.html?$/i.test(entry.name)) continue
      let stat
      try {
        stat = statSync(abs)
      } catch {
        continue
      }
      let head = ''
      try {
        head = readFileSync(abs, 'utf8').slice(0, MAX_META_BYTES)
      } catch {
        // 读不到内容时仍把文件列出来，预览会显示服务器错误。
      }
      screens.push({
        path: abs,
        rel,
        name: entry.name,
        ...parseDesignMeta(head),
        mtime: Math.round(stat.mtimeMs),
        size: stat.size,
      })
    }
  }
  walk(resolve(root), '', 0)
  screens.sort((a, b) => {
    if (a.rel === 'index.html') return -1
    if (b.rel === 'index.html') return 1
    return a.rel.localeCompare(b.rel)
  })
  return screens
}

/** 从 tokens.css / 各 CSS 里抽设计变量，供画布侧边栏展示。 */
export function readDesignVariables(root) {
  const base = resolve(root)
  const candidates = []
  const walk = (dir, prefix, depth) => {
    let entries = []
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (isIgnored(entry.name)) continue
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 2) walk(abs, rel, depth + 1)
        continue
      }
      if (!entry.name.toLowerCase().endsWith('.css')) continue
      try {
        if (statSync(abs).size <= 256 * 1024) candidates.push({ abs, rel })
      } catch {
        // 忽略刚被删掉的文件。
      }
    }
  }
  walk(base, '', 0)
  candidates.sort((a, b) => {
    if (a.rel === 'tokens.css') return -1
    if (b.rel === 'tokens.css') return 1
    return a.rel.localeCompare(b.rel)
  })

  const seen = new Set()
  const variables = []
  for (const file of candidates.slice(0, 8)) {
    let text = ''
    try {
      text = readFileSync(file.abs, 'utf8')
    } catch {
      continue
    }
    const pattern = /--([A-Za-z0-9_-]+)\s*:\s*([^;{}]+);/g
    let match
    while ((match = pattern.exec(text)) && variables.length < 120) {
      const name = `--${match[1]}`
      if (seen.has(name)) continue
      const value = match[2].trim()
      if (!value) continue
      seen.add(name)
      variables.push({ name, value, file: file.rel })
    }
  }
  return variables
}

const STARTER_TOKENS = `:root {
  --bg: #fbfaf7;
  --surface: #ffffff;
  --text: #1f2321;
  --muted: #6b7670;
  --line: #e3e7e4;
  --brand: #2f5d50;
  --accent: #c8763f;
  --radius: 12px;
  --space: 16px;
}
`

function starterHtml(kind) {
  const size = DESIGN_SIZES[kind] ?? DESIGN_SIZES.web
  const app = kind === 'app'
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="dsh-design" content="${kind} ${size.width}x${size.height}">
  <title>${app ? '新界面' : '新页面'}</title>
  <link rel="stylesheet" href="./tokens.css">
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--bg); color: var(--text); font-family: -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif; }
    main { width: min(${app ? '100%' : '920px'}, 100%); margin: 0 auto; padding: ${app ? '28px 20px' : '64px 32px'}; }
    h1 { margin: 0 0 10px; font-size: ${app ? '26px' : '40px'}; line-height: 1.2; }
    p { margin: 0 0 24px; color: var(--muted); line-height: 1.7; }
    .card { padding: 24px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); }
    .action { display: inline-flex; align-items: center; height: 38px; padding: 0 18px; border-radius: 8px; background: var(--brand); color: #fff; font-size: 14px; text-decoration: none; }
  </style>
</head>
<body>
  <main>
    <h1>${app ? '新界面' : '新页面'}</h1>
    <p>这是设计稿的第一屏，直接在右侧让 DSH 改内容与布局。</p>
    <div class="card">
      <div class="action">主操作</div>
    </div>
  </main>
</body>
</html>
`
}

/** 新建一屏；只做最小起始稿，内容由 DSH 继续写。 */
export function createDesignScreen(root, kind = 'web') {
  const base = resolve(root)
  mkdirSync(base, { recursive: true })
  const tokens = join(base, 'tokens.css')
  if (!existsSync(tokens)) writeFileSync(tokens, STARTER_TOKENS, 'utf8')
  let index = 1
  while (existsSync(join(base, `screen-${index}.html`))) index += 1
  const rel = `screen-${index}.html`
  writeFileSync(join(base, rel), starterHtml(DESIGN_KINDS.includes(kind) ? kind : 'web'), 'utf8')
  return rel
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.statusCode = status
  res.setHeader('content-type', type)
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.end(text)
}

function sendErrorPage(res, status, message) {
  sendText(
    res,
    status,
    `<!doctype html><meta charset="utf-8"><title>预览失败</title><body style="font:13px/1.7 ui-monospace,Consolas,monospace;padding:24px;color:#1f2321"><strong>${status}</strong><p>${escapeHtml(message)}</p></body>`,
    'text/html; charset=utf-8',
  )
}

/** 解析路径并用 realpath 再校验一次，防止 `..` 或符号链接越出设计目录。 */
function resolveInside(root, pathname) {
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (!decoded || decoded.includes('\0')) return null
  const base = resolve(root)
  let realBase
  try {
    realBase = realpathSync(base)
  } catch {
    return null
  }
  const target = resolve(base, decoded.replace(/^\/+/, ''))
  const rel = relative(realBase, target)
  if (rel.startsWith('..') || isAbsolute(rel)) return null
  try {
    const real = realpathSync(target)
    const realRel = relative(realBase, real)
    if (realRel.startsWith('..') || isAbsolute(realRel)) return null
    return real
  } catch {
    return null
  }
}

export class DesignServer {
  constructor({ root, onChange, log } = {}) {
    this.root = resolve(root)
    this.onChange = onChange
    this.log = log ?? (() => {})
    this.server = null
    this.watcher = null
    this.port = 0
    this.origin = ''
    this.timer = null
    this.pending = new Set()
    this.closed = false
  }

  async open() {
    mkdirSync(this.root, { recursive: true })
    this.server = createServer((req, res) => {
      try {
        this.handle(req, res)
      } catch (error) {
        this.log?.(`design server: ${error instanceof Error ? error.message : String(error)}`)
        if (!res.headersSent) sendErrorPage(res, 500, '预览服务器内部错误')
        else res.destroy()
      }
    })
    await new Promise((resolvePromise, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => resolvePromise())
    })
    const address = this.server.address()
    this.port = typeof address === 'object' && address ? address.port : 0
    this.origin = `http://127.0.0.1:${this.port}`
    this.startWatch()
    return { root: this.root, origin: this.origin, port: this.port }
  }

  info() {
    return { root: this.root, origin: this.origin, port: this.port }
  }

  handle(req, res) {
    if (!hostOk(req.headers.host, this.port)) {
      sendText(res, 403, 'forbidden')
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET, HEAD')
      sendText(res, 405, 'method not allowed')
      return
    }
    const url = new URL(req.url ?? '/', this.origin || 'http://127.0.0.1')
    let pathname
    try {
      pathname = decodeURIComponent(url.pathname)
    } catch {
      sendErrorPage(res, 400, '路径编码不合法')
      return
    }
    if (pathname === `${INTERNAL}/picker.js`) {
      sendText(res, 200, PICKER_SCRIPT, 'text/javascript; charset=utf-8')
      return
    }
    if (pathname.startsWith(`${INTERNAL}/`)) {
      sendErrorPage(res, 404, '未找到预览资源')
      return
    }
    this.serveFile(pathname, req, res)
  }

  serveFile(pathname, req, res) {
    const target = resolveInside(this.root, pathname === '/' ? '/index.html' : pathname)
    if (!target) {
      sendErrorPage(res, 404, '未找到设计文件')
      return
    }
    let stat
    try {
      stat = statSync(target)
    } catch {
      sendErrorPage(res, 404, '未找到设计文件')
      return
    }
    const file = stat.isDirectory() ? join(target, 'index.html') : target
    let finalStat
    try {
      finalStat = statSync(file)
    } catch {
      sendErrorPage(res, 404, '目录里没有 index.html')
      return
    }
    if (!finalStat.isFile()) {
      sendErrorPage(res, 404, '不是文件')
      return
    }
    const type = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream'
    res.setHeader('content-type', type)
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-content-type-options', 'nosniff')
    if (req.method === 'HEAD') {
      res.setHeader('content-length', String(finalStat.size))
      res.end()
      return
    }
    const html = /\.html?$/i.test(file)
    if (html && finalStat.size <= MAX_HTML_BYTES) {
      let text = ''
      try {
        text = readFileSync(file, 'utf8')
      } catch {
        sendErrorPage(res, 500, '读取设计文件失败')
        return
      }
      const body = injectPicker(text)
      res.setHeader('content-length', String(Buffer.byteLength(body)))
      res.end(body)
      return
    }
    res.setHeader('content-length', String(finalStat.size))
    createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res)
  }

  startWatch() {
    try {
      this.watcher = watch(this.root, { recursive: true }, (_event, filename) => {
        if (!filename) return
        const rel = String(filename).replace(/\\/g, '/')
        if (isIgnored(rel)) return
        this.pending.add(rel)
        if (this.timer) clearTimeout(this.timer)
        this.timer = setTimeout(() => {
          this.timer = null
          const files = [...this.pending]
          this.pending.clear()
          try {
            this.onChange?.(files)
          } catch (error) {
            this.log?.(`design watch: ${error instanceof Error ? error.message : String(error)}`)
          }
        }, DEBOUNCE_MS)
      })
      this.watcher.on?.('error', () => {
        // 目录被删或网络盘断开时不再重试；下次打开会重新建 watcher。
      })
    } catch {
      // 文件监听失败不影响静态预览。
    }
  }

  close() {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    try {
      this.watcher?.close()
    } catch {
      // 已经关闭。
    }
    this.watcher = null
    const server = this.server
    this.server = null
    if (server) {
      try {
        server.close()
      } catch {
        // 已经关闭。
      }
    }
  }
}