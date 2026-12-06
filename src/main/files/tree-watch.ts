import { watch, type FSWatcher } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path'

export interface TreeChange {
  root: string
  /** 受影响的目录（规范化绝对路径），渲染层据此只重读这些目录。 */
  dirs: string[]
  at: number
}

/** 只依赖 WebContents 的一小部分，测试里可以用假对象。 */
interface TreeSender {
  send(channel: string, payload: TreeChange): void
  once(event: 'destroyed', listener: () => void): void
  removeListener(event: 'destroyed', listener: () => void): void
  isDestroyed(): boolean
}

/**
 * 文件树的“实时”来源。
 *
 * 之前树只在打开项目、手动刷新、工作台内增删改之后才重新读盘：
 * 外部编辑器保存文件、DSH 在聊天里写文件，界面都不会变，用户看到的
 * 就不是磁盘现状。这里在壳里监听当前根目录，只把“哪个目录变了”发给
 * 渲染层，由它按目录增量更新，避免整棵树替换导致闪烁、丢选中。
 */

/** 和插件 SKIP_DIRS 对齐的噪音目录：监听它们既无意义又很贵。 */
const IGNORED_DIRS = new Set([
  'node_modules',
  'vendor',
  'venv',
  '.venv',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.output',
  '.svelte-kit',
  '__pycache__',
  '.git',
])

/**
 * 产物目录：文件树里是可见的（用户要看到 target 下的 jar），所以目录自身
 * 新建/更新时要通知；但构建过程中目录里成千上万次文件变动不追，否则每次
 * mvn install 都会把渲染层刷爆。
 */
const ARTIFACT_DIRS = new Set(['target', 'dist', 'build', 'out', 'obj', 'bin', 'coverage'])
/** 编辑器保存时的临时文件同样不关心。 */
const IGNORED_SUFFIXES = ['.tmp', '.swp', '.swx', '.crswap', '~']
const DEBOUNCE_MS = 180

function isIgnoredName(name: string): boolean {
  const lower = name.toLowerCase()
  return lower === '.git' || IGNORED_SUFFIXES.some((suffix) => lower.endsWith(suffix))
}

/** 相对根目录的任意一段命中忽略名单，整条事件都不要。 */
function isIgnoredPath(root: string, changed: string): boolean {
  const parts = relative(root, changed).toLowerCase().split(/[\\/]/).filter(Boolean)
  if (parts.some((part) => IGNORED_DIRS.has(part))) return true
  // 产物目录（target/dist…）在树里可见：目录自身和它的直接子项（jar、dist 包）
  // 都要刷新，否则打完包看不到 jar、删掉后树里还留着。更深层的 class/静态文件
  // 变动忽略，避免构建时整棵树跟着刷。
  const artifact = parts.findIndex((part) => ARTIFACT_DIRS.has(part))
  return artifact !== -1 && artifact < parts.length - 2
}

export class WorkbenchTreeWatcher {
  private watcher: FSWatcher | null = null
  private root: string | null = null
  private timer: NodeJS.Timeout | null = null
  private pending = new Set<string>()
  private pendingAt = 0
  private readonly senders = new Set<TreeSender>()
  private readonly onDestroyed = new Map<TreeSender, () => void>()

  constructor(private readonly onError?: (error: Error) => void) {}

  add(sender: TreeSender): void {
    if (this.senders.has(sender)) return
    this.senders.add(sender)
    const handler = (): void => this.remove(sender)
    this.onDestroyed.set(sender, handler)
    sender.once('destroyed', handler)
  }

  remove(sender: TreeSender): void {
    if (!this.senders.delete(sender)) return
    const handler = this.onDestroyed.get(sender)
    this.onDestroyed.delete(sender)
    if (handler && !sender.isDestroyed()) sender.removeListener('destroyed', handler)
    if (this.senders.size === 0) this.stop()
  }

  /** 换根目录或重新挂载（渲染层刷新后）都走这里：同一根目录只换监听器，不重建。 */
  watch(root: string | null): void {
    const next = root && isAbsolute(root) ? resolve(root) : null
    if (next === this.root) return
    this.stop()
    this.root = next
    if (!next) return
    try {
      const watcher = watch(next, { recursive: true, persistent: false }, (event, filename) => {
        if (watcher !== this.watcher) return
        const at = Date.now()
        if (!filename) {
          this.queue(next, at)
          return
        }
        const changed = resolve(next, filename)
        const relation = relative(next, changed)
        if (isAbsolute(relation) || relation.split(/[\\/]/)[0] === '..') return
        if (isIgnoredName(basename(filename)) || isIgnoredPath(next, changed)) return
        if (event === 'rename') {
          this.queue(relation ? dirname(changed) : next, at)
          return
        }
        // 文件内容变动不会改变目录列表。Windows 也会报告目录自身变化。
        void lstat(changed).then((info) => {
          if (info.isDirectory() && this.watcher === watcher) this.queue(changed, at)
        }).catch(() => undefined)
      })
      watcher.on('error', (error) => {
        if (watcher !== this.watcher) return
        this.onError?.(error instanceof Error ? error : new Error(String(error)))
      })
      this.watcher = watcher
    } catch (error) {
      this.onError?.(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private queue(dir: string, at: number): void {
    this.pending.add(dir)
    this.pendingAt = Math.max(this.pendingAt, at)
    if (this.timer) return
    // 防抖：一次保存会连续触发多张事件，合并成一批只通知一次。
    this.timer = setTimeout(() => {
      this.timer = null
      const root = this.root
      const dirs = [...this.pending]
      const at = this.pendingAt
      this.pending.clear()
      this.pendingAt = 0
      if (!root || !dirs.length) return
      const payload: TreeChange = { root, dirs, at }
      for (const sender of this.senders) {
        if (sender.isDestroyed()) this.remove(sender)
        else sender.send('devwb:tree-changed', payload)
      }
    }, DEBOUNCE_MS)
    if (typeof this.timer.unref === 'function') this.timer.unref()
  }

  private stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.pending.clear()
    this.pendingAt = 0
    this.watcher?.close()
    this.watcher = null
    this.root = null
  }

  dispose(): void {
    this.stop()
    this.senders.clear()
  }
}