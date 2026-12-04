import { readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { spawn as spawnProcess } from 'node:child_process'

/** 这些目录永远不是「子项目」：要么是产物，要么是依赖，要么是别的工具的工作目录。 */
export const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'obj',
  'bin',
  'coverage',
  'target',
  'vendor',
  'venv',
  '.venv',
  '.next',
  '.nuxt',
  '.output',
  '.svelte-kit',
  '.turbo',
  '.cache',
  '__pycache__',
])

/**
 * 产物目录：文件树里要显示（打完包用户要能看到 jar / dist），
 * 但搜索、项目识别、发布扫描仍然跳过——那些场景里产物只是噪音。
 */
export const TREE_ARTIFACT_DIRS = new Set(['target', 'dist', 'build', 'out', 'obj', 'bin', 'coverage'])

/** 目录树的过滤名单：只藏依赖、缓存和别家工具的工作目录。 */
export const TREE_SKIP_DIRS = new Set(
  [...SKIP_DIRS].filter((name) => !TREE_ARTIFACT_DIRS.has(name)),
)

/**
 * 起一个用完就走的短命令（比如 taskkill），不等它、不接管输出。
 * 用 node:child_process 直连，不经过宿主的 subprocess 服务：
 * 这里要的不是被托管的进程，而是一次性副作用。
 */
export function spawnOnce(argv) {
  try {
    const child = spawnProcess(argv[0], argv.slice(1), { stdio: 'ignore', windowsHide: true })
    child.on('error', () => {})
    if (typeof child.unref === 'function') child.unref()
    return child
  } catch {
    return null
  }
}

export function str(value, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

/**
 * 终端颜色码：vite / npm 都会输出，既干扰端口识别，也会让面板里的日志变成乱码。
 * 拆插件时这段必须和 appendLog 一起搬走，否则第一条日志就会抛
 * ReferenceError 并杀死整个 DSH 宿主。
 */
const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]/g

export function stripAnsi(text) {
  return String(text == null ? '' : text).replace(ANSI_PATTERN, '')
}

/**
 * 有上限的并发映射：保留输入顺序，最多同时跑 limit 个任务。
 *
 * 项目探测会同时读盘、检查包管理器、找端口；不限并发会在根目录很大时
 * 把磁盘和进程表一起打满，所以这里用一个固定的工作槽位，而不是 Promise.all。
 */
export async function mapLimit(items, limit, fn) {
  const list = Array.isArray(items) ? items : []
  const result = new Array(list.length)
  const width = Math.max(1, Math.min(Math.floor(limit) || 1, list.length))
  let next = 0
  const worker = async () => {
    while (true) {
      const index = next
      next += 1
      if (index >= list.length) return
      result[index] = await fn(list[index], index)
    }
  }
  await Promise.all(Array.from({ length: width }, () => worker()))
  return result
}

export function baseName(target) {
  const text = String(target || '').replace(/[\\/]+$/, '')
  const cut = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
  return cut < 0 ? text : text.slice(cut + 1)
}

export function samePath(left, right) {
  const a = String(left || '').replace(/[\\/]+$/, '')
  const b = String(right || '').replace(/[\\/]+$/, '')
  if (!a || !b) return false
  // Windows 路径大小写不敏感：D:\Foo 与 d:\foo 是同一个文件夹，不能重复入列。
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** 判断 target 是否等于 base 或位于 base 下面；用于把会话 cwd 归到项目/固定工作台。 */
export function isPathWithin(base, target) {
  if (!base || !target) return false
  const rel = relative(resolve(base), resolve(target))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export async function readJsonSafe(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

// HBuilderX 的 manifest.json 允许 /* */ 和 // 注释，JSON.parse 会直接失败。
// 这里只去掉注释和尾逗号再解析，足够判断 mp-weixin 是否存在，不引入 JSONC 依赖。
export async function readJsonLoose(file) {
  try {
    const text = (await readFile(file, 'utf8'))
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/,\s*([}\]])/g, '$1')
    return JSON.parse(text)
  } catch {
    return null
  }
}

export async function exists(target) {
  return Boolean(await stat(target).catch(() => null))
}

/** 读文本文件，读不到就当空串：探测任何一步失败都不该让「打开文件夹」失败。 */
export async function readTextSafe(file) {
  return readFile(file, 'utf8').catch(() => '')
}

/**
 * 读仓库信息：往上找到最近的 .git（目录或 worktree/submodule 的指针文件），
 * 再从 config 里取 origin 的 url、从 HEAD 里取分支名。
 * 只读这几个文本文件，不调用 git —— 探测必须快，而且不能让工作台因为 git 不可用而挂掉。
 */
export async function gitInfo(dir) {
  const empty = { isRepo: false, root: '', remote: '', remoteName: 'origin', branch: '' }
  if (!dir) return empty
  let current = dir
  for (let depth = 0; depth < 8; depth += 1) {
    const gitPath = join(current, '.git')
    const info = await stat(gitPath).catch(() => null)
    if (info) {
      let configPath = join(gitPath, 'config')
      let headPath = join(gitPath, 'HEAD')
      if (info.isFile()) {
        // 子模块 / worktree 的 .git 是一行 "gitdir: <path>" 指针，真正的库在别处。
        const pointer = str(await readFile(gitPath, 'utf8').catch(() => '')).trim()
        const match = /^gitdir:\s*(.+)$/m.exec(pointer)
        if (match) {
          const real = isAbsolute(match[1].trim()) ? match[1].trim() : join(current, match[1].trim())
          configPath = join(real, 'config')
          headPath = join(real, 'HEAD')
        }
      }
      const config = await readFile(configPath, 'utf8').catch(() => '')
      const head = str(await readFile(headPath, 'utf8').catch(() => '')).trim()
      let remoteName = ''
      let remote = ''
      const section = /\[remote "([^"]+)"\]([\s\S]*?)(?=\n\[|$)/g
      let match
      while ((match = section.exec(config))) {
        const url = /url\s*=\s*(.+)/.exec(match[2])
        if (match[1] === 'origin' || !remoteName) {
          remoteName = match[1]
          remote = url ? url[1].trim() : ''
        }
        if (match[1] === 'origin') break
      }
      const branchMatch = /^ref:\s*refs\/heads\/(.+)$/m.exec(head)
      return {
        isRepo: true,
        root: current,
        remote,
        remoteName: remoteName || 'origin',
        branch: branchMatch ? branchMatch[1].trim() : head ? head.slice(0, 8) : '',
      }
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return empty
}
/** 文本预览/日志摘要的默认截断长度。 */
export const TEXT_PREVIEW = 800

/** 截断长文本并保留省略号；null/undefined 当空串处理。 */
export function clip(text, limit = TEXT_PREVIEW) {
  const value = String(text == null ? '' : text)
  return value.length > limit ? value.slice(0, limit) + '…' : value
}
