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
  var lastEl = null
  var textMode = false
  var editing = null
  var beforeEdit = ''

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
    lastEl = el
    paint(el)
    try { window.parent.postMessage(payload, '*') } catch (_) {}
  }

  // 改字：点到的文字元素就地 contenteditable，改完把整页 HTML 交回宿主保存。
  // 交整页而不是局部片段：设计稿是纯静态 HTML，整页序列化不会像 DOM 补丁那样留下不一致。
  // 序列化用克隆节点：picker 注入的 <script>、覆盖层和光标 style 都不能写进设计稿，
  // 也不能为了序列化去动正在用的这些节点（多次保存会叠加）。
  function pageHtml() {
    var clone = document.documentElement.cloneNode(true)
    var drop = clone.querySelectorAll('script[src="/__pw_design__/picker.js"], [data-pw-design-picker]')
    for (var i = 0; i < drop.length; i += 1) drop[i].remove()
    clone.style.cursor = ''
    if (!clone.getAttribute('style')) clone.removeAttribute('style')
    return '<!doctype html>\n' + clone.outerHTML
  }

  function postText(type, extra) {
    var payload = { source: 'pw-design', type: type, path: location.pathname, html: pageHtml() }
    if (extra) for (var k in extra) payload[k] = extra[k]
    try { window.parent.postMessage(payload, '*') } catch (_) {}
  }

  function startEdit(el) {
    editing = el
    beforeEdit = el.outerHTML
    el.setAttribute('contenteditable', 'true')
    el.style.outline = '2px dashed #c8763f'
    el.focus()
    try {
      var range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
      var sel = window.getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
    } catch (_) {}
  }

  function finishEdit(cancel) {
    if (!editing) return
    var el = editing
    editing = null
    el.removeAttribute('contenteditable')
    el.style.outline = ''
    // 只加了编辑描边、原本没有 inline style 的元素，别留下一个空 style=""
    if (!el.getAttribute('style')) el.removeAttribute('style')
    if (cancel) {
      el.outerHTML = beforeEdit
      try { window.parent.postMessage({ source: 'pw-design', type: 'text-cancel' }, '*') } catch (_) {}
      return
    }
    postText('text-commit', { reason: 'text' })
  }

  function onTextClick(event) {
    if (!textMode || enabled) return
    var target = event.target
    if (editing && target && editing.contains(target)) return
    if (!target || target.nodeType !== 1 || target === document.documentElement || target === document.body) return
    // 只接管「有可见文字」的元素，纯容器让浏览器按默认行为处理。
    var text = (target.innerText || '').trim()
    if (!text) return
    event.preventDefault()
    event.stopPropagation()
    if (editing) finishEdit(false)
    startEdit(target)
  }

  function onTextKey(event) {
    if (!editing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      finishEdit(true)
      return
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      finishEdit(false)
    }
  }

  document.addEventListener('focusout', function (event) {
    if (!editing || event.target !== editing) return
    // 点击别处会先 blur：延到下一拍，避免和 Esc 取消互相打架。
    window.setTimeout(function () { if (editing) finishEdit(false) }, 0)
  }, true)

  // 对齐：宿主对「最近一次选中」的元素改 textAlign / 块居中，然后按改字同一条链路保存。
  // 保存会让 iframe 重载，lastEl 就失效了；所以优先按选择器重新找元素，连续对齐才不会断。
  function applyAlign(mode, selector) {
    var el = null
    if (selector) {
      try { el = document.querySelector(selector) } catch (_) {}
    }
    if (!el && lastEl && lastEl.isConnected) el = lastEl
    if (!el) { postText('align-missing'); return }
    if (mode === 'left') el.style.textAlign = 'left'
    else if (mode === 'center') el.style.textAlign = 'center'
    else if (mode === 'right') el.style.textAlign = 'right'
    else if (mode === 'block') {
      el.style.marginLeft = 'auto'
      el.style.marginRight = 'auto'
      el.style.display = 'block'
      el.style.width = 'fit-content'
    }
    postText('text-commit', { reason: 'align', mode: mode })
  }

  function onKey(event) {
    if (event.key !== 'Escape' || !enabled) return
    enabled = false
    hide()
    try { window.parent.postMessage({ source: 'pw-design', type: 'picker-state', enabled: false }, '*') } catch (_) {}
  }

  // 演示：点页面里跳到别的屏的按钮时，不在 iframe 里直接跳，交给父页面换一屏（带过场）。
  var demo = false
  var LINK_SEL = 'a[href], [data-href], [data-to], [onclick]'
  var LINK_JS = /location(?:\.href)?\s*=\s*(?:"([^"]+)"|'([^']+)')|location\.(?:assign|replace)\(\s*(?:"([^"]+)"|'([^']+)')/

  function linkPath(el) {
    var raw = el.getAttribute('href') || el.getAttribute('data-href') || el.getAttribute('data-to') || ''
    if (!raw && el.hasAttribute('onclick')) {
      var hit = LINK_JS.exec(el.getAttribute('onclick') || '')
      if (hit) raw = hit[1] || hit[2] || hit[3] || hit[4] || ''
    }
    raw = String(raw || '').trim()
    if (!raw || raw.charAt(0) === '#' || /^(javascript|mailto|tel|sms|data):/i.test(raw)) return ''
    var url
    try { url = new URL(raw, location.href) } catch (_) { return '' }
    if (url.origin !== location.origin || url.pathname === location.pathname) return ''
    try { return decodeURIComponent(url.pathname) } catch (_) { return url.pathname }
  }

  function onDemoClick(event) {
    if (!demo || enabled) return
    var el = event.target && event.target.closest ? event.target.closest(LINK_SEL) : null
    if (!el) return
    var path = linkPath(el)
    if (!path) return
    event.preventDefault()
    event.stopPropagation()
    try { window.parent.postMessage({ source: 'pw-design', type: 'nav', path: path }, '*') } catch (_) {}
  }

  /**
   * 把页面里所有「会跳到别的屏」的按钮位置报给父页面：画布连线从真实按钮出发，
   * 而不是只从卡片边缘拉一条概览线。位置用视口坐标（未缩放），父页面按卡片缩放换算。
   */
  function linkBoxes() {
    var nodes = document.querySelectorAll(LINK_SEL)
    var out = []
    for (var i = 0; i < nodes.length && out.length < 60; i++) {
      var el = nodes[i]
      var path = linkPath(el)
      if (!path) continue
      var rect = el.getBoundingClientRect()
      if (rect.width < 2 || rect.height < 2) continue
      out.push({
        path: path,
        x: Math.round(rect.left * 10) / 10,
        y: Math.round(rect.top * 10) / 10,
        width: Math.round(rect.width * 10) / 10,
        height: Math.round(rect.height * 10) / 10,
      })
    }
    return out
  }

  function sendLinks() {
    try { window.parent.postMessage({ source: 'pw-design', type: 'links', links: linkBoxes() }, '*') } catch (_) {}
  }

  var linkTimer = 0
  function scheduleLinks() {
    if (linkTimer) return
    linkTimer = window.setTimeout(function () { linkTimer = 0; sendLinks() }, 160)
  }
  window.addEventListener('load', function () {
    sendLinks()
    // 字体/图片落位后按钮还会挪一点，再补报一次。
    window.setTimeout(sendLinks, 600)
  })
  window.addEventListener('resize', scheduleLinks)

  window.addEventListener('message', function (event) {
    var data = event.data || {}
    if (data.source !== 'pw-design-host') return
    if (data.type === 'demo') {
      demo = Boolean(data.enabled)
      document.documentElement.style.cursor = demo && !enabled ? 'pointer' : ''
      return
    }
    if (data.type === 'text') {
      textMode = Boolean(data.enabled)
      if (!textMode) finishEdit(false)
      document.documentElement.style.cursor = textMode && !enabled ? 'text' : (demo && !enabled ? 'pointer' : '')
      return
    }
    if (data.type === 'align') {
      applyAlign(String(data.mode || ''), String(data.selector || ''))
      return
    }
    if (data.type !== 'picker') return
    enabled = Boolean(data.enabled)
    ensure()
    if (enabled) {
      overlay.style.display = 'block'
      document.documentElement.style.cursor = 'crosshair'
    } else {
      hide()
      document.documentElement.style.cursor = demo ? 'pointer' : ''
    }
  })

  document.addEventListener('mousemove', onMove, true)
  // 改字要先于选择元素接管点击，避免两种模式同时开着时点不到编辑。
  document.addEventListener('click', onTextClick, true)
  document.addEventListener('keydown', onTextKey, true)
  document.addEventListener('click', onClick, true)
  document.addEventListener('click', onDemoClick, true)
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

/**
 * 屏与屏之间的跳转：从 HTML 里认出 <a href>、data-href / data-to、
 * onclick="location.href='…'"，把目标归一成设计目录里的相对路径。
 *
 * 为什么在服务端解析而不是等 iframe 报：画布要先把连线画出来，iframe 可能还在加载、
 * 或者因为设备缩放拿不到真实坐标；解析源码不依赖页面是否渲染完，也更省事。
 * 只保留目标确实存在于设计目录的链接，避免把外链、锚点、接口地址画成连线。
 */
export function parseDesignLinks(root) {
  const base = resolve(root)
  const files = listDesignFiles(base)
  const known = new Set(files.map((file) => file.rel))
  const links = []
  const seen = new Set()
  const TAG_RE = /<([a-z][\w-]*)\b([^>]*)>/gi
  const ATTR_RE = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  const ONCLICK_RE = /location(?:\.href)?\s*=\s*(?:"([^"]+)"|'([^']+)')|location\.(?:assign|replace)\(\s*(?:"([^"]+)"|'([^']+)')/
  for (const file of files) {
    let source = ''
    try {
      if (file.size > 512 * 1024) continue
      source = readFileSync(file.path, 'utf8')
    } catch {
      continue
    }
    let tag
    while ((tag = TAG_RE.exec(source))) {
      const attrs = tag[2] || ''
      let raw = ''
      let attr
      ATTR_RE.lastIndex = 0
      while ((attr = ATTR_RE.exec(attrs))) {
        const name = attr[1].toLowerCase()
        const value = attr[2] ?? attr[3] ?? ''
        if (name === 'href' || name === 'data-href' || name === 'data-to') {
          raw = value
          break
        }
        if (name === 'onclick' && !raw) {
          const hit = ONCLICK_RE.exec(value)
          if (hit) raw = hit[1] || hit[2] || hit[3] || hit[4] || ''
        }
      }
      if (!raw) continue
      const to = normalizeDesignLink(file.rel, raw)
      if (!to || to === file.rel || !known.has(to)) continue
      const key = `${file.rel}>${to}`
      if (seen.has(key)) continue
      seen.add(key)
      links.push({ from: file.rel, to })
    }
  }
  links.sort((a, b) => (a.from === b.from ? a.to.localeCompare(b.to) : a.from.localeCompare(b.from)))
  return links
}

/** 跳转地址 → 设计目录内的相对路径；外链、锚点、协议地址和越界路径都返回空。 */
export function normalizeDesignLink(fromRel, raw) {
  let value = String(raw || '').trim()
  if (!value || value.startsWith('#') || value.startsWith('//')) return ''
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return ''
  value = value.split('#')[0].split('?')[0].trim()
  if (!value) return ''
  const fromDir = fromRel.includes('/') ? fromRel.slice(0, fromRel.lastIndexOf('/')) : ''
  const joined = value.startsWith('/') ? value.slice(1) : fromDir ? `${fromDir}/${value}` : value
  const parts = []
  for (const part of joined.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return ''
      parts.pop()
      continue
    }
    parts.push(part)
  }
  if (!parts.length) return ''
  let rel = parts.join('/')
  if (rel.endsWith('/')) rel += 'index.html'
  return rel
}

/** 从 tokens.css / 各 CSS 里抽设计变量，供画布侧边栏展示。 */
export function readDesignVariables(root) {  const base = resolve(root)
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

/** 手机上没有 viewport 会按电脑宽度缩小显示，补一条；不覆盖设计稿自己写的。 */
export function injectViewport(html) {
  if (/<meta[^>]+name\s*=\s*["']?viewport/i.test(html)) return html
  const meta = '<meta name="viewport" content="width=device-width, initial-scale=1">'
  const head = html.search(/<head[^>]*>/i)
  if (head >= 0) return html.replace(/<head[^>]*>/i, (match) => `${match}${meta}`)
  return `${meta}${html}`
}

/**
 * 把设计目录里的文件写进响应。
 *
 * 画布（127.0.0.1）和手机分享（局域网）共用同一套路径校验：
 * 先 resolveInside 防 `..`/符号链接越界，再按扩展名给 MIME；
 * HTML 是否注入 picker / viewport 由调用方决定——画布要点选，手机不需要浮层。
 */
export function serveDesignFile(root, req, res, options = {}) {
  const { picker = false, viewport = false } = options
  let pathname = options.pathname
  if (typeof pathname !== 'string') {
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname)
    } catch {
      sendErrorPage(res, 400, '路径编码不合法')
      return
    }
  }
  const target = resolveInside(root, pathname === '/' ? '/index.html' : pathname)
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
    if (viewport) text = injectViewport(text)
    if (picker) text = injectPicker(text)
    res.setHeader('content-length', String(Buffer.byteLength(text)))
    res.end(text)
    return
  }
  res.setHeader('content-length', String(finalStat.size))
  createReadStream(file)
    .on('error', () => res.destroy())
    .pipe(res)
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
    // 画布这一侧要注入 picker（点选元素），手机分享那边走 serveDesignFile 不注入。
    serveDesignFile(this.root, req, res, { pathname, picker: true })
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