import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, isAbsolute, relative, resolve } from 'node:path'

/** 允许在预览里直接编辑的源文件类型；二进制、图片、字体一律拒绝。 */
const SOURCE_EXTENSIONS = new Set([
  '.html', '.htm', '.css', '.js', '.mjs', '.ts', '.json', '.md', '.txt', '.svg', '.csv',
])

export const MAX_SOURCE_BYTES = 512 * 1024

/** 源码内容版本。用内容哈希而不是 mtime：外部编辑器“保存但内容没变”不应触发冲突。 */
export function sourceVersion(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, 16)
}

function isInside(base, target) {
  const rel = relative(base, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * 归一化设计源文件的相对路径。
 *
 * 只接受设计目录内的相对路径：拒绝绝对路径、`..`、隐藏目录和不在白名单里的扩展名。
 * 预览里的编辑器只用来改设计稿，不当作通用文件管理器。
 */
export function normalizeSourceRel(rel) {
  const raw = typeof rel === 'string' ? rel.trim().replace(/\\/g, '/') : ''
  if (!raw || raw.includes('\0') || raw.startsWith('/') || /^[a-z]+:/i.test(raw)) return ''
  const parts = []
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') return ''
    if (part.startsWith('.')) return ''
    parts.push(part)
  }
  const normalized = parts.join('/')
  if (!normalized) return ''
  const ext = extname(normalized).toLowerCase()
  if (!SOURCE_EXTENSIONS.has(ext)) return ''
  return normalized
}

function insideRoot(root, rel) {
  const base = resolve(root)
  let realBase
  try {
    realBase = realpathSync(base)
  } catch {
    return null
  }
  const target = resolve(realBase, rel)
  if (!isInside(realBase, target)) return null
  // 目标已存在时连真实路径一起查；不存在（新建）时查父目录，防止父目录是符号链接。
  try {
    const real = realpathSync(target)
    return isInside(realBase, real) ? real : null
  } catch {
    let parent
    try {
      parent = realpathSync(dirname(target))
    } catch {
      return null
    }
    return isInside(realBase, parent) ? target : null
  }
}

/** 读设计源文件；超过 512KB 或不是白名单类型直接报错，避免把大文件塞进编辑器。 */
export function readDesignSource(root, rel) {
  const normalized = normalizeSourceRel(rel)
  if (!normalized) throw new Error('只能编辑设计目录里的文本文件')
  const target = insideRoot(root, normalized)
  if (!target) throw new Error('文件不在设计目录里')
  const stat = statSync(target)
  if (!stat.isFile()) throw new Error('不是文件')
  if (stat.size > MAX_SOURCE_BYTES) throw new Error('文件超过 512KB，请用外部编辑器打开')
  const text = readFileSync(target, 'utf8')
  return { rel: normalized, path: target, size: stat.size, text, version: sourceVersion(text) }
}

/**
 * 保存设计源文件；限制大小，缺父目录时在设计目录内递归创建。
 *
 * 新文件没有 realpath 可查，所以先按字符串确认目标在根内，创建父目录后再对父目录做
 * realpath 复核：父目录若是指向根外的符号链接，这一步会拒绝写入。
 */
export function saveDesignSource(root, rel, text, expectedVersion = '') {
  const normalized = normalizeSourceRel(rel)
  if (!normalized) throw new Error('只能编辑设计目录里的文本文件')
  if (typeof text !== 'string') throw new Error('缺少文件内容')
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes > MAX_SOURCE_BYTES) throw new Error('文件超过 512KB，未保存')
  let realBase
  try {
    realBase = realpathSync(resolve(root))
  } catch {
    throw new Error('设计目录不存在')
  }
  const target = resolve(realBase, normalized)
  if (!isInside(realBase, target)) throw new Error('文件不在设计目录里')
  // 编辑器打开后文件可能被外部编辑器/另一个窗口改过。读取时带内容版本，
  // 保存时先比对：不一致就拒绝覆盖，避免用户辛苦写的修改被旧页面静默盖掉。
  if (expectedVersion) {
    let current
    try {
      const stat = statSync(target)
      if (!stat.isFile()) throw new Error('不是文件')
      if (stat.size > MAX_SOURCE_BYTES) throw new Error('文件超过 512KB')
      current = readFileSync(target, 'utf8')
    } catch {
      throw new Error('文件已被删除或不可读，请重新打开后再保存')
    }
    if (sourceVersion(current) !== expectedVersion) {
      throw new Error('文件已被外部修改，请重新打开后再保存')
    }
  }
  mkdirSync(dirname(target), { recursive: true })
  const realParent = realpathSync(dirname(target))
  if (!isInside(realBase, realParent)) throw new Error('文件不在设计目录里')
  const finalPath = resolve(realParent, normalized.split('/').pop())
  writeFileSync(finalPath, text, 'utf8')
  return { rel: normalized, path: finalPath, size: bytes, version: sourceVersion(text) }
}
