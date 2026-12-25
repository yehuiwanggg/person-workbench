import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

/** 构建产物相对路径；三个都存在且都比源码新才算可跳过构建。 */
export const BUILD_OUTPUTS = ['out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html']

/** 影响 electron-vite 产物的根目录文件；package-lock / node_modules 锁文件变化也会触发重建。 */
const ROOT_SOURCES = [
  'electron.vite.config.ts',
  'package.json',
  'package-lock.json',
  'tsconfig.node.json',
  'tsconfig.web.json',
  'node_modules/.package-lock.json',
]

const BUILD_IN_PROGRESS = 'out/.build-in-progress'

function collectFiles(root, dir, output) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      collectFiles(root, full, output)
    } else if (entry.isFile()) {
      output.push(full)
    }
  }
}

/**
 * 判断 out/ 是否仍与当前源码一致。只看源码/配置/依赖锁文件的 mtime，不读内容，
 * 正常启动只需扫描约 300 个文件，耗时在几十毫秒内。返回的 reason 用于启动日志。
 */
export function inspectBuildFreshness(root) {
  const sourceFiles = []
  for (const rel of ROOT_SOURCES) {
    const full = join(root, rel)
    if (existsSync(full)) sourceFiles.push(full)
  }
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.startsWith('.env')) sourceFiles.push(join(root, entry.name))
    }
  } catch {
    // 根目录读不到时交给缺产物分支处理。
  }
  collectFiles(root, join(root, 'src'), sourceFiles)

  let newestSource = null
  for (const file of sourceFiles) {
    try {
      const info = statSync(file)
      if (!newestSource || info.mtimeMs > newestSource.mtimeMs) {
        newestSource = { path: relative(root, file), mtimeMs: info.mtimeMs }
      }
    } catch {
      // 扫描过程中文件被删除/替换时忽略这一项。
    }
  }

  const marker = join(root, BUILD_IN_PROGRESS)
  if (existsSync(marker)) {
    return { fresh: false, reason: '上次构建未完成', newestSource, oldestOutput: null }
  }

  let oldestOutput = null
  for (const rel of BUILD_OUTPUTS) {
    const full = join(root, rel)
    try {
      const info = statSync(full)
      if (!oldestOutput || info.mtimeMs < oldestOutput.mtimeMs) {
        oldestOutput = { path: rel, mtimeMs: info.mtimeMs }
      }
    } catch {
      return { fresh: false, reason: `缺少构建产物 ${rel}`, newestSource, oldestOutput: null }
    }
  }

  if (newestSource && oldestOutput && newestSource.mtimeMs > oldestOutput.mtimeMs) {
    return {
      fresh: false,
      reason: `源码 ${newestSource.path} 比构建产物新`,
      newestSource,
      oldestOutput,
    }
  }
  return { fresh: true, reason: '', newestSource, oldestOutput }
}

export const BUILD_IN_PROGRESS_PATH = BUILD_IN_PROGRESS
