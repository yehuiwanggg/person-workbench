import { nativeImage, type NativeImage } from 'electron'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

const cache = new Map<string, string | null>()
const IMAGE_EXT = /\.(png|jpe?g|ico)$/i
const MAX_ICON_BYTES = 2 * 1024 * 1024

/**
 * 按文件内容解码，而不是按扩展名。
 * 实际项目里有把 JPEG 直接命名成 favicon.ico 的（jipei-web），
 * createFromPath 会按 .ico 解析失败；读成 buffer 再交给 Chromium 嗅探格式即可。
 */
function decodeIconBuffer(buffer: Buffer): NativeImage | null {
  const image = nativeImage.createFromBuffer(buffer)
  if (!image.isEmpty()) return image
  return null
}

function inside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function readIconHrefs(root: string): string[] {
  const htmlFiles = [join(root, 'index.html'), join(root, 'public', 'index.html')]
  const hrefs: string[] = []
  for (const html of htmlFiles) {
    if (!existsSync(html)) continue
    let source = ''
    try {
      source = readFileSync(html, 'utf8')
    } catch {
      continue
    }
    for (const tag of source.match(/<link\b[^>]*>/gi) ?? []) {
      if (!/\brel\s*=\s*["'][^"']*\bicon\b/i.test(tag)) continue
      const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]
      if (!href) continue
      const clean = href.split(/[?#]/, 1)[0]
      if (!clean || /^(?:https?:)?\/\//i.test(clean) || /^data:/i.test(clean)) continue
      // Vite/Next 的 /brand.png 实际在 public/brand.png；先查 public 再回退根目录。
      const targets = clean.startsWith('/')
        ? [join(root, 'public', clean.slice(1)), join(root, clean.slice(1))]
        : [resolve(dirname(html), clean)]
      for (const target of targets) {
        if (inside(root, target)) hrefs.push(target)
      }
    }
  }
  return hrefs
}

function candidateFiles(root: string): string[] {
  return [
    ...readIconHrefs(root),
    join(root, 'public', 'favicon.png'),
    join(root, 'public', 'favicon.ico'),
    join(root, 'public', 'favicon.jpg'),
    join(root, 'favicon.png'),
    join(root, 'favicon.ico'),
    join(root, 'favicon.jpg'),
    join(root, 'build', 'icon-64.png'),
    join(root, 'build', 'icon.png'),
  ]
}

/**
 * 只读取项目根目录内的图标；返回 64px PNG data URL。
 * 渲染层不能直接读任意路径，所以由主进程做边界校验和缩放。
 */
export function projectIcon(path: string): string | null {
  let root: string
  try {
    root = resolve(path)
    if (!statSync(root).isDirectory()) return null
  } catch {
    return null
  }
  if (cache.has(root)) return cache.get(root) ?? null

  const seen = new Set<string>()
  for (const file of candidateFiles(root)) {
    if (seen.has(file) || !IMAGE_EXT.test(file)) continue
    seen.add(file)
    try {
      const stat = statSync(file)
      if (!stat.isFile() || stat.size > MAX_ICON_BYTES) continue
      const image = decodeIconBuffer(readFileSync(file))
      if (!image) continue
      const data = image.resize({ width: 64, height: 64, quality: 'best' }).toDataURL()
      if (data.startsWith('data:image/')) {
        cache.set(root, data)
        return data
      }
    } catch {
      // 损坏或格式不支持时继续试下一个候选，不影响卡片渲染。
    }
  }
  cache.set(root, null)
  return null
}