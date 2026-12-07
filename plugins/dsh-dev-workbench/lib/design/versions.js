import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const MAX_VERSIONS = 40
const MAX_FILES = 240
const MAX_FILE_BYTES = 2 * 1024 * 1024
const IGNORED = /(^|[\\/])(\.git|node_modules|exports|refs|\.cache|\.next|\.turbo)([\\/]|$)/i

function rootKey(root) {
  return resolve(root).toLowerCase().replace(/[\\/]+$/, '')
}

function readTree(root) {
  const base = resolve(root)
  const files = new Map()
  let count = 0
  const walk = (dir, prefix, depth) => {
    if (count >= MAX_FILES) return
    let entries = []
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (count >= MAX_FILES) return
      if (entry.name.startsWith('.') || IGNORED.test(entry.name)) continue
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 4) walk(abs, rel, depth + 1)
        continue
      }
      let stat
      try {
        stat = statSync(abs)
      } catch {
        continue
      }
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue
      try {
        files.set(rel, readFileSync(abs))
        count += 1
      } catch {
        // 版本快照是辅助能力，单个文件读失败不影响其他文件。
      }
    }
  }
  walk(base, '', 0)
  return files
}

function ensureStore(store) {
  return store instanceof Map ? store : new Map()
}

/**
 * 每轮对话前后各存一版只对设计目录里的文本/图片做内存快照。
 * 设计稿通常几十 KB，40 版足够回看；不落盘是因为这是“本次编辑过程”的撤销，
 * 不是需要跨机器同步的资产。
 */
export function captureVersion(store, root, label = '') {
  const map = ensureStore(store)
  const files = readTree(root)
  if (!files.size) return null
  const key = rootKey(root)
  const list = map.get(key) ?? []
  let seq = list.length + 1
  const id = `${Date.now().toString(36)}-${seq}`
  const version = {
    id,
    at: Date.now(),
    label: String(label || '').trim().slice(0, 60) || `版本 ${list.length + 1}`,
    files,
  }
  list.push(version)
  if (list.length > MAX_VERSIONS) list.splice(0, list.length - MAX_VERSIONS)
  map.set(key, list)
  return { id: version.id, at: version.at, label: version.label, count: version.files.size }
}

export function listVersions(store, root) {
  const map = ensureStore(store)
  const list = map.get(rootKey(root)) ?? []
  return list
    .slice()
    .reverse()
    .map((version) => ({
      id: version.id,
      at: version.at,
      label: version.label,
      count: version.files.size,
    }))
}

export function restoreVersion(store, root, id) {
  const map = ensureStore(store)
  const list = map.get(rootKey(root)) ?? []
  const version = list.find((item) => item.id === id)
  if (!version) throw new Error('版本不存在或已被清理')
  // 恢复前先留一版，避免“回看旧版”变成不可逆操作。
  // 注意：captureVersion 可能把最旧版本淘汰掉，所以必须先找到目标版本并
  // 持有它的对象；这里再快照，目标对象仍在内存里，不会因列表淘汰而丢失。
  captureVersion(map, root, '恢复前')
  const base = resolve(root)
  let count = 0
  const failed = []
  for (const [rel, buffer] of version.files) {
    // 快照只在本进程内产生；仍再校验一次，避免异常 rel 写出设计目录。
    const target = resolve(base, rel)
    const check = relative(base, target)
    if (check.startsWith('..') || resolve(base) === target) {
      failed.push({ rel, reason: '路径不在设计目录里' })
      continue
    }
    try {
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, buffer)
      count += 1
    } catch (error) {
      // 单个文件失败时保留其他已恢复文件，但要把失败原因带回界面，
      // 不能只报“已恢复”让用户以为整版都回去了。
      failed.push({ rel, reason: error instanceof Error ? error.message : String(error) })
    }
  }
  return { id: version.id, label: version.label, count, total: version.files.size, failed }
}