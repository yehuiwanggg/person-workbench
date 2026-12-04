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
        // 导航/顶栏/底栏里的入口算「页面级」跳转，画布上画深色；内容里的按钮算「功能级」，画浅色。
        inNav: Boolean(el.closest('nav, header, [role="navigation"], .nav, .navbar, .topbar, .appbar, .tabbar, .sidebar, .menu, .targets, .wtabs, .scene')),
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

  // 光标落在屏上时滚轮事件进的是 iframe 自己的文档，父页面收不到；
  // Ctrl/⌘ + 滚轮要缩放整块画布，所以在这里拦下来转发给宿主换算成画布坐标。
  window.addEventListener('wheel', function (event) {
    if (!event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    try {
      window.parent.postMessage({
        source: 'pw-design',
        type: 'zoom',
        deltaY: event.deltaY,
        x: event.clientX,
        y: event.clientY,
        w: window.innerWidth,
        h: window.innerHeight,
      }, '*')
    } catch (_) {}
  }, { passive: false })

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
  /* 现代设计基底：颜色、字体、间距、圆角、阴影全部收敛成一套 token。
     调色板取自 --pw-* 系列，所以切换设计主题时新设计稿会跟着变；
     想固定成自己的品牌色，把下面几行换成具体色值即可，主题就不会再覆盖。 */
  --bg: var(--pw-bg, #fbfaf7);
  --surface: var(--pw-elev, #ffffff);
  --surface-2: color-mix(in srgb, var(--pw-elev, #ffffff) 92%, var(--pw-text, #1b1f1d) 8%);
  --text: var(--pw-text, #1b1f1d);
  --text-2: color-mix(in srgb, var(--pw-text, #1b1f1d) 80%, var(--pw-elev, #ffffff));
  --muted: var(--pw-muted, #66716b);
  --faint: color-mix(in srgb, var(--pw-muted, #66716b) 62%, var(--pw-elev, #ffffff));
  --line: var(--pw-line, #e4e8e4);
  --line-strong: color-mix(in srgb, var(--pw-line, #e4e8e4) 72%, var(--pw-text, #1b1f1d) 28%);
  --brand: var(--pw-brand, #2f5d50);
  --brand-soft: color-mix(in srgb, var(--pw-brand, #2f5d50) 12%, var(--pw-elev, #ffffff));
  --brand-ink: var(--pw-ink, #ffffff);
  --accent: var(--pw-accent, #c8763f);
  --font-sans: var(--pw-font, "Inter", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", "Segoe UI", system-ui, -apple-system, sans-serif);
  --font-mono: var(--pw-mono, ui-monospace, "SF Mono", "JetBrains Mono", Consolas, monospace);
  --radius-sm: 8px;
  --radius: 14px;
  --radius-lg: 22px;
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 24px;
  --space-6: 32px;
  --space-7: 48px;
  --space-8: 64px;
  --shadow-1: 0 1px 2px rgba(20, 25, 22, 0.05);
  --shadow-2: 0 2px 6px rgba(20, 25, 22, 0.06), 0 18px 40px -18px rgba(20, 25, 22, 0.22);
}
`

/** 设计基底主题：只影响没有自定义样式的元素，作者自己的 CSS 仍然优先。 */
export const DESIGN_THEMES = ['minimal', 'tech', 'warm']

const MODERN_BASE_CSS = `
:root,
:root[data-pw-theme="minimal"] {
  --pw-bg: #fbfaf7; --pw-elev: #ffffff; --pw-text: #1b1f1d; --pw-muted: #66716b;
  --pw-line: #e4e8e4; --pw-brand: #2f5d50; --pw-ink: #ffffff; --pw-accent: #c8763f;
  --pw-font: "Inter", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", "Segoe UI", system-ui, -apple-system, sans-serif;
  --pw-mono: ui-monospace, "SF Mono", "JetBrains Mono", Consolas, monospace;
}
:root[data-pw-theme="tech"] {
  --pw-bg: #0f1418; --pw-elev: #161d23; --pw-text: #e8eef2; --pw-muted: #93a3ae;
  --pw-line: #26323b; --pw-brand: #3ddc97; --pw-ink: #06231a; --pw-accent: #4ea8ff;
  --pw-font: "Inter", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif;
  --pw-mono: ui-monospace, "SF Mono", "JetBrains Mono", Consolas, monospace;
}
:root[data-pw-theme="warm"] {
  --pw-bg: #fdf7ef; --pw-elev: #fffdf9; --pw-text: #2a211b; --pw-muted: #7b6a5d;
  --pw-line: #efe2d4; --pw-brand: #b4552d; --pw-ink: #ffffff; --pw-accent: #2f6f5e;
  --pw-font: "Inter", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif;
  --pw-mono: ui-monospace, "SF Mono", "JetBrains Mono", Consolas, monospace;
}
html { -webkit-text-size-adjust: 100%; text-rendering: optimizeLegibility; }
body {
  margin: 0;
  font-family: var(--pw-font);
  font-size: 15px;
  line-height: 1.65;
  color: var(--pw-text);
  background: var(--pw-bg);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}
:where(h1, h2, h3, h4) { margin: 0 0 .5em; line-height: 1.2; letter-spacing: -.015em; font-weight: 650; color: inherit; }
:where(h1) { font-size: clamp(28px, 3.2vw, 40px); }
:where(h2) { font-size: 24px; }
:where(h3) { font-size: 19px; }
:where(h4) { font-size: 16px; }
:where(p) { margin: 0 0 1em; color: var(--pw-muted); }
:where(a) { color: var(--pw-brand); text-decoration: none; }
:where(a:hover) { text-decoration: underline; }
:where(button, input, select, textarea) { font: inherit; color: inherit; }
:where(button) { cursor: pointer; }
:where(img, svg, video) { max-width: 100%; height: auto; }
::selection { background: color-mix(in srgb, var(--pw-brand) 24%, transparent); }
`

/**
 * 把现代设计基底注入到设计稿里，放在作者样式之前。
 *
 * 用 :where() 降低选择器权重、并且插在 <head> 的最前面，
 * 这样作者自己写的 body/字体/按钮样式仍然优先；没有写样式的裸 HTML 也能直接看起来是现代版式，
 * 不会出现「一打开像 2008 年的网页」。
 */
export function injectDesignBase(html, theme = 'minimal') {
  const chosen = DESIGN_THEMES.includes(theme) ? theme : 'minimal'
  const style = `<style data-pw-base>${MODERN_BASE_CSS}</style>`
  let out = String(html)
  out = out.replace(/<html\b([^>]*)>/i, (_match, attrs) => `<html${attrs} data-pw-theme="${chosen}">`)
  const head = out.search(/<head[^>]*>/i)
  if (head >= 0) return out.replace(/<head[^>]*>/i, (match) => `${match}${style}`)
  return `${style}${out}`
}

const THEME_FILE = '.design-theme'

export function readDesignTheme(root) {
  try {
    const raw = readFileSync(join(resolve(root), THEME_FILE), 'utf8').trim()
    return DESIGN_THEMES.includes(raw) ? raw : 'minimal'
  } catch {
    return 'minimal'
  }
}

export function writeDesignTheme(root, theme) {
  const base = resolve(root)
  const chosen = DESIGN_THEMES.includes(String(theme)) ? String(theme) : 'minimal'
  mkdirSync(base, { recursive: true })
  writeFileSync(join(base, THEME_FILE), `${chosen}\n`, 'utf8')
  return chosen
}

function starterHtml(kind) {
  const size = DESIGN_SIZES[kind] ?? DESIGN_SIZES.web
  const app = kind === 'app'
  const body = app
    ? `    <header class="appbar">
      <span class="avatar">P</span>
      <div><b>下午好，Alex</b><small>今天有 3 项待办</small></div>
      <button class="icon-btn" aria-label="通知">◎</button>
    </header>
    <main class="app-main">
      <div class="search">搜索任务、项目或成员</div>
      <section class="app-hero">
        <span class="kicker">本周进度</span>
        <strong>72%</strong>
        <p>还有 6 个任务待完成，预计周五收尾。</p>
        <div class="bar"><i style="width:72%"></i></div>
      </section>
      <section class="stack">
        <article class="row"><span class="dot"></span><div><b>品牌视觉升级</b><small>设计 · 今天 18:00</small></div><em>进行中</em></article>
        <article class="row"><span class="dot is-warm"></span><div><b>首页数据看板</b><small>开发 · 明天</small></div><em>待开始</em></article>
        <article class="row"><span class="dot is-cool"></span><div><b>用户访谈整理</b><small>研究 · 周四</small></div><em>进行中</em></article>
      </section>
    </main>
    <nav class="tabbar"><span class="is-on">今天</span><span>项目</span><span>日历</span><span>我的</span></nav>`
    : `    <nav class="nav">
      <span class="brand">NORTHWIND</span>
      <span class="nav-links"><a href="#">产品</a><a href="#">方案</a><a href="#">价格</a><a href="#">文档</a></span>
      <span class="nav-actions"><a class="btn ghost" href="#">登录</a><a class="btn" href="#">免费开始</a></span>
    </nav>
    <main class="page-main">
      <section class="hero">
        <div class="hero-copy">
          <span class="kicker">新一代协作平台</span>
          <h1>把想法变成<br>可交付的产品</h1>
          <p class="lead">从原型到上线，团队在同一块画布上协作。实时同步、清晰权限、自动交付，不用再在十个工具之间来回切换。</p>
          <div class="cta-row"><a class="btn" href="#">开始使用</a><a class="btn ghost" href="#">观看演示</a></div>
          <div class="trust"><span>已有 12,000+ 团队在用</span><span class="avatars"><i></i><i></i><i></i></span></div>
        </div>
        <div class="hero-visual" aria-hidden="true">
          <div class="pane pane-back"></div>
          <div class="pane pane-mid">
            <span class="pane-label">迭代进度</span>
            <div class="mini-bars"><i style="height:38%"></i><i style="height:64%"></i><i style="height:48%"></i><i style="height:82%"></i><i style="height:70%"></i><i style="height:94%"></i></div>
          </div>
          <div class="pane pane-front">
            <div class="pane-row"><span class="chip">上线检查</span><em>12 / 12</em></div>
            <div class="pane-line"><i style="width:92%"></i></div>
            <div class="pane-line is-soft"><i style="width:64%"></i></div>
            <div class="pane-foot"><span class="dot"></span>今天 16:20 自动发布</div>
          </div>
          <div class="float-card float-a"><b>+38%</b><span>交付提速</span></div>
        </div>
      </section>
      <section class="stats">
        <div><b>12k+</b><span>活跃团队</span></div>
        <div><b>4.9</b><span>满意度</span></div>
        <div><b>3.2×</b><span>交付提速</span></div>
        <div><b>99.9%</b><span>服务可用</span></div>
      </section>
      <section class="cards">
        <article class="card"><span class="card-icon">◲</span><h3>同一块画布</h3><p>设计、开发、评审在一个实时空间里同步推进，意见落在具体元素上。</p></article>
        <article class="card"><span class="card-icon">⌁</span><h3>一键上线</h3><p>通过检查自动发布，回滚只需一次点击，环境与版本始终对得上。</p></article>
        <article class="card"><span class="card-icon">◷</span><h3>数据看板</h3><p>关键指标实时可见，从访问到转化一条链路看清，决策不再靠猜。</p></article>
      </section>
    </main>`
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
    html, body { overflow-x: hidden; }
    body { margin: 0; background: var(--bg); color: var(--text); font-family: var(--font-sans); -webkit-font-smoothing: antialiased; }
    a { color: inherit; text-decoration: none; }
    .nav { position: sticky; top: 0; z-index: 10; display: flex; align-items: center; gap: 32px; padding: 18px 40px; border-bottom: 1px solid var(--line); background: color-mix(in srgb, var(--bg) 82%, transparent); backdrop-filter: blur(14px); }
    .brand { font-weight: 700; letter-spacing: .14em; font-size: 12.5px; color: var(--brand); }
    .nav-links { display: flex; gap: 24px; color: var(--muted); font-size: 13.5px; }
    .nav-links a:hover { color: var(--text); }
    .nav-actions { display: flex; gap: 10px; margin-left: auto; }
    .page-main { width: min(1160px, 100%); margin: 0 auto; padding: 0 40px 72px; }
    .hero { display: grid; grid-template-columns: minmax(0, 1.02fr) minmax(0, 0.98fr); align-items: center; gap: 56px; padding: 76px 0 56px; }
    .kicker { display: inline-flex; align-items: center; gap: 8px; padding: 5px 12px; border: 1px solid color-mix(in srgb, var(--brand) 22%, var(--line)); border-radius: 999px; color: var(--brand); background: var(--brand-soft); font-size: 11.5px; font-weight: 600; letter-spacing: .04em; }
    h1 { margin: 20px 0 18px; font-size: clamp(38px, 4.2vw, 56px); line-height: 1.08; letter-spacing: -.04em; }
    .lead { margin: 0; max-width: 46ch; color: var(--muted); font-size: 16px; line-height: 1.75; }
    .cta-row { display: flex; gap: 12px; margin: 30px 0 26px; }
    .btn { display: inline-flex; align-items: center; justify-content: center; height: 44px; padding: 0 22px; border-radius: 11px; background: var(--brand); color: var(--brand-ink); font-size: 14px; font-weight: 600; box-shadow: 0 1px 2px rgba(20,25,22,.1), 0 10px 24px -12px color-mix(in srgb, var(--brand) 60%, transparent); transition: transform .16s ease, box-shadow .16s ease; }
    .btn:hover { transform: translateY(-1px); box-shadow: 0 2px 4px rgba(20,25,22,.12), 0 16px 30px -12px color-mix(in srgb, var(--brand) 65%, transparent); }
    .btn.ghost { background: var(--surface); color: var(--text); border: 1px solid var(--line-strong); box-shadow: none; }
    .trust { display: flex; align-items: center; gap: 12px; color: var(--faint); font-size: 12.5px; }
    .avatars { display: inline-flex; }
    .avatars i { width: 22px; height: 22px; margin-left: -6px; border: 2px solid var(--bg); border-radius: 50%; background: linear-gradient(140deg, #8fb3a5, var(--brand)); }
    .avatars i:nth-child(2) { background: linear-gradient(140deg, #e0b18f, var(--accent)); }
    .avatars i:nth-child(3) { background: linear-gradient(140deg, #9fa8b8, #4c5d70); }
    .hero-visual { position: relative; height: 420px; }
    .pane { position: absolute; border-radius: 18px; background: var(--surface); border: 1px solid var(--line); box-shadow: 0 2px 6px rgba(20,25,22,.06), 0 30px 60px -30px rgba(20,25,22,.35); }
    .pane-back { inset: 54px 18px auto 26px; height: 260px; background: linear-gradient(150deg, color-mix(in srgb, var(--brand) 24%, var(--surface)), color-mix(in srgb, var(--brand) 8%, var(--surface))); transform: rotate(-4deg); }
    .pane-mid { right: 0; top: 10px; width: 216px; padding: 16px 18px; transform: rotate(3deg); }
    .pane-label { display: block; color: var(--muted); font-size: 11.5px; letter-spacing: .04em; }
    .mini-bars { display: flex; align-items: flex-end; gap: 7px; height: 86px; margin-top: 12px; }
    .mini-bars i { flex: 1; border-radius: 4px 4px 2px 2px; background: linear-gradient(180deg, color-mix(in srgb, var(--brand) 78%, #fff), var(--brand)); }
    .pane-front { left: 6px; bottom: 34px; width: 320px; padding: 20px; }
    .pane-row { display: flex; align-items: center; gap: 10px; }
    .pane-row em { margin-left: auto; font-style: normal; font-size: 12px; color: var(--muted); }
    .chip { display: inline-flex; padding: 3px 9px; border-radius: 999px; background: var(--brand-soft); color: var(--brand); font-size: 11px; font-weight: 600; }
    .pane-line { height: 9px; margin: 14px 0 0; border-radius: 999px; background: var(--surface-2); overflow: hidden; }
    .pane-line i { display: block; height: 100%; border-radius: 999px; background: var(--brand); }
    .pane-line.is-soft i { background: color-mix(in srgb, var(--brand) 45%, #fff); }
    .pane-foot { display: flex; align-items: center; gap: 8px; margin-top: 18px; color: var(--muted); font-size: 11.5px; }
    .float-card { position: absolute; display: grid; gap: 2px; padding: 12px 16px; border-radius: 14px; background: var(--surface); border: 1px solid var(--line); box-shadow: 0 12px 30px -14px rgba(20,25,22,.4); }
    .float-card b { font-size: 18px; letter-spacing: -.02em; }
    .float-card span { color: var(--muted); font-size: 11px; }
    .float-a { right: 6px; bottom: 62px; }
    .stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; padding: 26px 0 44px; border-top: 1px solid var(--line); }
    .stats div { padding: 6px 4px; }
    .stats b { display: block; font-size: clamp(22px, 2.4vw, 30px); letter-spacing: -.03em; }
    .stats span { color: var(--muted); font-size: 12.5px; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(258px, 1fr)); gap: 16px; }
    .card { padding: 26px; border: 1px solid var(--line); border-radius: var(--radius-lg); background: var(--surface); box-shadow: var(--shadow-1); transition: transform .18s ease, box-shadow .18s ease; }
    .card:hover { transform: translateY(-2px); box-shadow: var(--shadow-2); }
    .card-icon { display: grid; place-items: center; width: 38px; height: 38px; border-radius: 12px; background: var(--brand-soft); color: var(--brand); font-size: 18px; }
    .card h3 { margin: 16px 0 8px; font-size: 17px; letter-spacing: -.01em; }
    .card p { margin: 0; color: var(--muted); font-size: 13.5px; line-height: 1.72; }
    .appbar { display: flex; align-items: center; gap: 12px; padding: 18px 20px 12px; }
    .appbar b { display: block; font-size: 15px; }
    .appbar small { color: var(--muted); font-size: 11.5px; }
    .avatar { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 13px; background: linear-gradient(150deg, color-mix(in srgb, var(--brand) 80%, #fff), var(--brand)); color: var(--brand-ink); font-weight: 700; }
    .icon-btn { margin-left: auto; width: 36px; height: 36px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); color: var(--muted); font-size: 14px; }
    .app-main { padding: 4px 20px 84px; }
    .search { height: 42px; display: flex; align-items: center; padding: 0 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); color: var(--faint); font-size: 13px; }
    .app-hero { margin: 16px 0; padding: 22px; border-radius: var(--radius-lg); background: linear-gradient(145deg, color-mix(in srgb, var(--brand) 92%, #fff), var(--brand) 62%, color-mix(in srgb, var(--brand) 70%, #103)); color: var(--brand-ink); box-shadow: 0 18px 40px -22px color-mix(in srgb, var(--brand) 80%, transparent); }
    .app-hero .kicker { border: 0; background: rgba(255,255,255,.18); color: inherit; }
    .app-hero strong { display: block; margin: 14px 0 4px; font-size: 42px; letter-spacing: -.03em; }
    .app-hero p { margin: 0; color: inherit; opacity: .82; font-size: 12.5px; }
    .bar { height: 6px; margin-top: 16px; border-radius: 999px; background: rgba(255,255,255,.24); overflow: hidden; }
    .bar i { display: block; height: 100%; border-radius: 999px; background: #fff; }
    .stack { display: flex; flex-direction: column; gap: 10px; }
    .row { display: flex; align-items: center; gap: 12px; padding: 15px 16px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); }
    .row b { display: block; font-size: 13.5px; }
    .row small { color: var(--muted); font-size: 11.5px; }
    .row em { margin-left: auto; font-style: normal; font-size: 11px; color: var(--brand); }
    .dot { flex: 0 0 auto; width: 9px; height: 9px; border-radius: 50%; background: var(--brand); }
    .dot.is-warm { background: var(--accent); }
    .dot.is-cool { background: #4c7a8f; }
    .tabbar { position: sticky; bottom: 0; display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; padding: 10px 12px 22px; border-top: 1px solid var(--line); background: color-mix(in srgb, var(--bg) 88%, transparent); backdrop-filter: blur(12px); text-align: center; color: var(--faint); font-size: 11.5px; }
    .tabbar .is-on { color: var(--brand); font-weight: 600; }
    @media (max-width: 900px) {
      .hero { grid-template-columns: minmax(0, 1fr); gap: 28px; padding-top: 44px; }
      .hero-visual { height: 320px; }
      .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
  </style>
</head>
<body>
${body}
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
  // base 默认开：任何设计稿都先铺一层现代基底，作者自己的 CSS 仍然优先。
  const { picker = false, viewport = false, base = true, theme } = options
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
    if (base) text = injectDesignBase(text, theme ?? readDesignTheme(root))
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