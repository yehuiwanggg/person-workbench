import { copyFile, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

export async function copyArtifact(source, target) {
  const info = await lstat(source)
  if (info.isFile()) {
    await copyFile(source, target)
    return { files: 1, bytes: (await lstat(target)).size }
  }
  if (!info.isDirectory()) throw new Error('不支持的产物类型')
  await mkdir(target, { recursive: true })
  const counts = { files: 0, bytes: 0 }
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (!entry.isFile() && !entry.isDirectory()) continue
    const child = await copyArtifact(join(source, entry.name), join(target, entry.name))
    counts.files += child.files
    counts.bytes += child.bytes
  }
  return counts
}

const restoring = new Set()

export async function restoreArtifacts(project, snapshot, dirs, allowedNames) {
  const root = await realpath(project)
  const key = process.platform === 'win32' ? root.toLowerCase() : root
  if (restoring.has(key)) throw new Error('项目正在回滚')
  restoring.add(key)
  let staging
  let keepBackup = false
  const changes = []
  try {
    staging = await mkdtemp(join(root, '.workbench-restore-'))
    for (const item of dirs) {
      const rel = item.rel || item.name
      const target = resolve(root, rel)
      const parts = relative(root, target).split(sep)
      if (parts.length > 2 || parts.includes('..') || !allowedNames.includes(basename(target)) ||
          relative(root, target) !== rel || await realpath(dirname(target)) !== dirname(target)) {
        throw new Error('快照产物路径无效')
      }
      const prepared = join(staging, 'new-' + changes.length)
      const counts = await copyArtifact(join(snapshot, rel), prepared)
      if (item.verified && (counts.files !== item.files || counts.bytes !== item.bytes)) {
        throw new Error('快照文件数量或大小与清单不符')
      }
      changes.push({ target, prepared, backup: join(staging, 'old-' + changes.length) })
    }
    // 包含子产物的父目录已经完整暂存，只需切换一次。
    const roots = changes.filter(change => !changes.some(other =>
      other !== change && change.target.startsWith(other.target + sep)))
    for (const change of roots) {
      try {
        await rename(change.target, change.backup)
        change.backedUp = true
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      await rename(change.prepared, change.target)
      change.installed = true
    }
  } catch (error) {
    for (const change of changes.reverse()) {
      try {
        if (change.installed) await rename(change.target, change.prepared)
        if (change.backedUp) await rename(change.backup, change.target)
      } catch {
        keepBackup = true
      }
    }
    if (keepBackup) throw new Error('恢复中断，原产物备份保存在 ' + staging, { cause: error })
    throw error
  } finally {
    try {
      if (staging && !keepBackup) await rm(staging, { recursive: true, force: true })
    } finally {
      restoring.delete(key)
    }
  }
}
