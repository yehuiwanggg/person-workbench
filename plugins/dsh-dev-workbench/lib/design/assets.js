import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'

const MAX_ASSETS = 120
const MAX_DEPTH = 3
const SKIP_DIRS = /(^|[\\/])(\.git|node_modules|exports|\.cache|\.next|\.turbo)([\\/]|$)/i

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.avif', '.ico'])
const FONT_EXTENSIONS = new Set(['.woff', '.woff2', '.ttf', '.otf'])

export const MAX_ASSET_BYTES = 8 * 1024 * 1024
const UPLOAD_DIR = 'assets'
const TRASH_DIR = '.trash'

function assetType(extension) {
  if (IMAGE_EXTENSIONS.has(extension)) return 'image'
  if (FONT_EXTENSIONS.has(extension)) return 'font'
  return null
}

/** 只保留文件名本身：上传接口不接受路径，避免把文件写到 assets/ 之外。 */
export function safeAssetName(name) {
  const base = basename(String(name || '').replace(/\\/g, '/'))
  const cleaned = base
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.-]+|[\s.]+$/g, '')
    .slice(0, 80)
  if (!cleaned) return ''
  const extension = extname(cleaned).toLowerCase()
  if (!assetType(extension)) return ''
  return cleaned
}

function uniquePath(dir, name) {
  const extension = extname(name)
  const stem = name.slice(0, name.length - extension.length)
  let candidate = join(dir, name)
  let index = 2
  while (existsSync(candidate) && index < 100) {
    candidate = join(dir, `${stem}-${index}${extension}`)
    index += 1
  }
  return candidate
}

function assetMeta(base, target, rel) {
  const stat = statSync(target)
  const extension = extname(target).toLowerCase()
  return {
    rel,
    name: basename(target),
    ext: extension.slice(1),
    type: assetType(extension) ?? 'image',
    size: stat.size,
    mtime: Math.round(stat.mtimeMs),
  }
}

/**
 * 保存上传的素材到 design/assets/。
 *
 * 传输走 base64（壳层经 IPC 代理，不额外开上传端口）；这里只接受图片/字体白名单，
 * 大小上限 8MB，文件名去掉路径、同名自动加 -2/-3，绝不覆盖已有素材。
 */
export function saveDesignAsset(root, name, data) {
  const safeName = safeAssetName(name)
  if (!safeName) throw new Error('只支持图片和字体文件')
  const raw = typeof data === 'string' ? data.replace(/^data:[^,]*,/, '') : ''
  if (!raw) throw new Error('缺少文件内容')
  let buffer
  try {
    buffer = Buffer.from(raw, 'base64')
  } catch {
    throw new Error('文件内容不是合法 base64')
  }
  if (!buffer.length) throw new Error('文件内容为空')
  if (buffer.length > MAX_ASSET_BYTES) throw new Error('单个素材不能超过 8MB')
  const dir = join(resolve(root), UPLOAD_DIR)
  mkdirSync(dir, { recursive: true })
  const target = uniquePath(dir, safeName)
  // wx：并发上传同名文件时让后一个失败重试，而不是静默覆盖。
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const next = attempt === 0 ? target : uniquePath(dir, safeName)
    try {
      writeFileSync(next, buffer, { flag: 'wx' })
      const rel = `${UPLOAD_DIR}/${basename(next)}`
      return assetMeta(resolve(root), next, rel)
    } catch (error) {
      if (error && error.code === 'EEXIST') continue
      throw error
    }
  }
  throw new Error('同名素材太多，请改名后再传')
}

/**
 * 删除素材：移到 design/.trash/，不做永久删除。
 *
 * 设计目录里的图片可能被多个 HTML 引用；直接 unlink 无法撤销，
 * 移到 .trash 既不显示在素材列表里，又能在资源管理器里找回。
 */
export function trashDesignAsset(root, rel) {
  const raw = typeof rel === 'string' ? rel.trim().replace(/\\/g, '/') : ''
  if (!raw || raw.startsWith('/') || /^[a-z]+:/i.test(raw)) throw new Error('素材路径不合法')
  const base = resolve(root)
  let realBase
  try {
    realBase = realpathSync(base)
  } catch {
    throw new Error('设计目录不存在')
  }
  const parts = []
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue
    if (part === '..' || part.startsWith('.')) throw new Error('素材路径不合法')
    parts.push(part)
  }
  const normalized = parts.join('/')
  if (!normalized) throw new Error('素材路径不合法')
  let realTarget
  try {
    realTarget = realpathSync(resolve(realBase, normalized))
  } catch {
    throw new Error('素材不存在')
  }
  if (!isInside(realBase, realTarget)) throw new Error('素材不在设计目录里')
  const extension = extname(realTarget).toLowerCase()
  if (!assetType(extension)) throw new Error('不是素材文件')
  const trashDir = join(realBase, TRASH_DIR)
  mkdirSync(trashDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const target = uniquePath(trashDir, `${stamp}-${basename(realTarget)}`)
  renameSync(realTarget, target)
  return { rel: normalized, trashed: `${TRASH_DIR}/${basename(target)}` }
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