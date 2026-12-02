import { readdirSync, realpathSync, statSync } from 'node:fs'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'

const MAX_ASSETS = 120
const MAX_DEPTH = 3
const SKIP_DIRS = /(^|[\\/])(\.git|node_modules|exports|\.cache|\.next|\.turbo)([\\/]|$)/i

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.avif', '.ico'])
const FONT_EXTENSIONS = new Set(['.woff', '.woff2', '.ttf', '.otf'])

function assetType(extension) {
  if (IMAGE_EXTENSIONS.has(extension)) return 'image'
  if (FONT_EXTENSIONS.has(extension)) return 'font'
  return null
}

function isInside(base, target) {
  const rel = relative(base, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * 列出设计目录里的图片和字体素材。
 *
 * 只读扫描，不创建目录、不复制文件：design/assets/ 是权威，画布只负责展示。
 * 跳过隐藏文件、依赖目录、导出目录和符号链接，避免把仓库外的东西列进来。
 */
export function listDesignAssets(root) {
  const base = resolve(root)
  let realBase
  try {
    realBase = realpathSync(base)
  } catch {
    return []
  }

  const assets = []
  const seen = new Set()

  const walk = (dir, prefix, depth) => {
    if (assets.length >= MAX_ASSETS) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (assets.length >= MAX_ASSETS) return
      if (entry.name.startsWith('.') || SKIP_DIRS.test(entry.name) || entry.isSymbolicLink()) continue
      const abs = join(dir, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (depth >= MAX_DEPTH) continue
        let realDir
        try {
          realDir = realpathSync(abs)
        } catch {
          continue
        }
        if (!isInside(realBase, realDir)) continue
        walk(abs, rel, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      const extension = extname(entry.name).toLowerCase()
      const type = assetType(extension)
      if (!type || seen.has(rel)) continue
      let stat
      let realFile
      try {
        stat = statSync(abs)
        realFile = realpathSync(abs)
      } catch {
        continue
      }
      if (!stat.isFile() || !isInside(realBase, realFile)) continue
      seen.add(rel)
      assets.push({
        rel,
        name: entry.name,
        ext: extension.slice(1),
        type,
        size: stat.size,
        mtime: Math.round(stat.mtimeMs),
      })
    }
  }

  walk(realBase, '', 0)
  assets.sort((left, right) => {
    if (left.type !== right.type) return left.type === 'image' ? -1 : 1
    return left.rel.localeCompare(right.rel)
  })
  return assets
}