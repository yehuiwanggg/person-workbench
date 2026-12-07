import { nativeImage, type NativeImage } from 'electron'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  extractIcoFrame,
  safeSvgDataUrl,
  sniffIconFormat,
  type IconFormat,
} from './project-icon-format'

const cache = new Map<string, { data: string | null; at: number }>()
// 卡片会定期重扫；图标缓存也跟着过期，文件替换后不必重启应用。
const ICON_CACHE_TTL_MS = 15_000
const MAX_ICON_BYTES = 2 * 1024 * 1024
const TARGET_ICON_SIZE = 64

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
      // Vite/Next 的 /brand.png 实际在 public/brand.png；uni-app 的
      // /static/favicon.svg 则放在 src/static 下，所以两种都查。
      const targets = clean.startsWith('/')
        ? [join(root, 'public', clean.slice(1)), join(root, clean.slice(1)), join(root, 'src', clean.slice(1))]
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
    // uni-app 的 App 图标通常放在 manifest 的 app-icons 里，1024 这张最完整；
    // 优先于 Web favicon，避免卡片上出现项目模板自带的占位图标。
    join(root, 'src', 'static', 'app-icons', '1024x1024.png'),
    ...readIconHrefs(root),
    join(root, 'public', 'favicon.svg'),
    join(root, 'public', 'favicon.webp'),
    join(root, 'public', 'favicon.png'),
    join(root, 'public', 'favicon.ico'),
    join(root, 'public', 'favicon.jpg'),
    join(root, 'public', 'apple-touch-icon.png'),
    join(root, 'public', 'icon.svg'),
    join(root, 'favicon.svg'),
    join(root, 'favicon.webp'),
    join(root, 'favicon.png'),
    join(root, 'favicon.ico'),
    join(root, 'favicon.jpg'),
    join(root, 'icon.svg'),
    join(root, 'build', 'icon-64.png'),
    join(root, 'build', 'icon.png'),
    // uni-app/uni-app x 把静态资源放在 src/static，Web 端 /static 也映射到这里。
    join(root, 'src', 'static', 'favicon.svg'),
    join(root, 'src', 'static', 'favicon.webp'),
    join(root, 'src', 'static', 'favicon.png'),
    join(root, 'src', 'static', 'favicon.ico'),
    join(root, 'src', 'static', 'favicon.jpg'),
    join(root, 'src', 'static', 'apple-touch-icon.png'),
    join(root, 'src', 'static', 'icon.svg'),
  ]
}

function rasterDataUrl(image: NativeImage): string {
  const { width, height } = image.getSize()
  const max = Math.max(width, height)
  // 小图标保持原尺寸，避免把 16px 的 favicon 放大成糊图；大图只缩不放。
  if (!max || max <= TARGET_ICON_SIZE) return image.toDataURL()
  const scale = TARGET_ICON_SIZE / max
  return image
    .resize({
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      quality: 'best',
    })
    .toDataURL()
}

function originalDataUrl(format: IconFormat, buffer: Buffer): string | null {
  const mime =
    format === 'webp'
      ? 'image/webp'
      : format === 'gif'
        ? 'image/gif'
        : format === 'bmp'
          ? 'image/bmp'
          : format === 'ico'
            ? 'image/x-icon'
            : null
  if (!mime) return null
  return `data:${mime};base64,${buffer.toString('base64')}`
}

/**
 * 只读取项目根目录内的图标；返回给渲染层直接使用的 data URL。
 * 渲染层不能直接读任意路径，所以由主进程做边界校验、格式识别和缩放。
 */
export function projectIcon(path: string): string | null {
  let root: string
  try {
    root = resolve(path)
    if (!statSync(root).isDirectory()) return null
  } catch {
    return null
  }
  const cached = cache.get(root)
  if (cached && Date.now() - cached.at < ICON_CACHE_TTL_MS) return cached.data

  const remember = (data: string): string => {
    cache.set(root, { data, at: Date.now() })
    return data
  }

  const seen = new Set<string>()
  for (const file of candidateFiles(root)) {
    if (seen.has(file)) continue
    seen.add(file)
    try {
      const stat = statSync(file)
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_ICON_BYTES) continue
      const buffer = readFileSync(file)
      const format = sniffIconFormat(buffer)
      if (format === 'unknown') continue

      if (format === 'svg') {
        const data = safeSvgDataUrl(buffer)
        if (data) return remember(data)
        continue
      }

      // ICO 先抽最接近 64px 的帧；直接交给 Chromium 时它可能固定取第一帧
      // （常见是 16px），在卡片上会明显发糊。
      if (format === 'ico') {
        const frame = extractIcoFrame(buffer, TARGET_ICON_SIZE)
        if (frame) {
          if (frame.png) return remember(`data:image/png;base64,${frame.buffer.toString('base64')}`)
          const frameDataUrl = originalDataUrl('ico', frame.buffer)
          if (frameDataUrl) return remember(frameDataUrl)
        }
      }

      const image = decodeIconBuffer(buffer)
      if (image) return remember(rasterDataUrl(image))

      // Chromium 的 nativeImage 不保证支持所有 WebP/GIF/ICO 编码；
      // 只要内容确实是图片，交给 <img> 自己解码也能显示。
      const original = originalDataUrl(format, buffer)
      if (original) return remember(original)
    } catch {
      // 损坏或格式不支持时继续试下一个候选，不影响卡片渲染。
    }
  }
  cache.set(root, { data: null, at: Date.now() })
  return null
}