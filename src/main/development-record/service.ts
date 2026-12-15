import { ipcMain, type BrowserWindow } from 'electron'
import { realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import type { RecordEvent, RecordPlacement, RecordSessionInfo } from '../../shared/development-record'
import { requestWorkbench } from '../dev-workbench/dev-workbench-request'
import { DevelopmentRecordStore, type RecordContextData } from './store'

const replayRetryMs = [800, 2400, 6000]
const maxBaselineSessions = 30

class HostResponseError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

function sessionKey(id: string): string {
  return id.replace(/^session-/, '')
}

/**
 * 项目根的大小写/斜杠必须和 projectRoot() 的 realpath 结果一致，否则自动采集
 * 会把同一个项目记成两张表。Windows 下统一小写并转反斜杠。
 */
function pathKey(value: string): string {
  let key = value.trim()
  if (process.platform === 'win32') key = key.replace(/\//g, '\\').toLowerCase()
  if (key.length > 1) key = key.replace(/[\\/]+$/, '')
  return key
}

async function projectRoot(value: unknown): Promise<string> {
  if (typeof value !== 'string' || !isAbsolute(value)) throw new Error('请选择项目目录')
  const root = await realpath(value)
  if (!(await stat(root)).isDirectory()) throw new Error('请选择项目目录')
  return process.platform === 'win32' ? root.toLowerCase() : root
}

function clip(value: string, max: number): string {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/**
 * 续接上下文：只给新会话最少但足够接手的证据。宁可少，也不要把整段历史
 * 塞进窗口——模型需要的是目标、最近指令和未完成状态，不是完整流水账。
 */
function contextText(root: string, data: RecordContextData, projectName?: string): string {
  // projectRoot() 在 Windows 会把路径转小写，展示名要优先用渲染层传来的原始目录名。
  const project = projectName || basename(root) || root
  const when = new Date(data.at).toLocaleString('zh-CN', { hour12: false })
  const lines = [
    '【开发记录续接】你正在接手这个项目里一个已经记录过的开发任务，请沿着它的目标继续，不要另起任务。',
    `项目：${project}`,
    `当前节点：${data.title || '等待首条指令'}（创建于 ${when}）`,
  ]
  if (data.parentTitle) lines.push(`上级节点：${data.parentTitle}`)
  if (data.prompts.length) {
    lines.push('最近指令：')
    for (const prompt of data.prompts) lines.push(`- ${clip(prompt, 500)}`)
  }
  if (data.results.length) {
    lines.push('最近结果：')
    for (const result of data.results) lines.push(`- ${clip(result, 900)}`)
  }
  if (data.files) lines.push(`最近文件变更：${clip(data.files, 600)}`)
  lines.push(`当前状态：${data.state}`)
  if (!['已结束', '执行失败', '已取消'].includes(data.state)) {
    lines.push('未完成事项：按最近一条指令继续完成，并用实际运行或测试结果验证。')
  }
  return lines.join('\n').slice(0, 6000)
}

export function registerDevelopmentRecord(
  file: string,
  getPort: () => number | null,
  getWindow: () => BrowserWindow | null,
) {
  let store: DevelopmentRecordStore | undefined
  const archive = (): DevelopmentRecordStore => store ??= new DevelopmentRecordStore(file)
  const queued = new Set<string>()
  const retries = new Map<string, { attempt: number; timer?: ReturnType<typeof setTimeout> }>()
  /** 工作台里打开过的项目根；只有这些根下的会话才允许自动建档。 */
  const knownRoots = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let closed = false
  let opening = false

  async function host<T>(route: string, body?: object): Promise<T> {
    const port = getPort()
    if (!port) throw new Error('DSH 还没启动')
    const response = await requestWorkbench(`http://127.0.0.1:${port}/dsh-dev-workbench${route}`, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    }, !body)
    const data = JSON.parse(response.text) as T & { error?: string }
    if (!response.ok) throw new HostResponseError(response.status, data.error || `DSH 返回 HTTP ${response.status}`)
    return data
  }

  function notify(root: string): void {
    const window = getWindow()
    if (window && !window.isDestroyed()) window.webContents.send('development-record:changed', root)
  }

  function clearRetry(id: string): void {
    clearTimeout(retries.get(id)?.timer)
    retries.delete(id)
  }

  function retry(id: string): void {
    const attempt = retries.get(id)?.attempt ?? 0
    if (closed || attempt >= replayRetryMs.length) return
    const timer = setTimeout(() => {
      retries.set(id, { attempt: attempt + 1 })
      queued.add(id)
      schedule()
    }, replayRetryMs[attempt])
    retries.set(id, { attempt: attempt + 1, timer })
  }

  async function flush(): Promise<void> {
    if (closed || running) return
    running = true
    const changed = new Set<string>()
    try {
      const batch = [...queued]
      queued.clear()
      for (const id of batch) {
        if (closed) break
        const binding = store?.binding(id)
        if (!binding) continue
        const query = new URLSearchParams({ sessionId: id, after: String(binding.cursor) })
        try {
          const page = await host<{ events: RecordEvent[]; cursor: number; more: boolean }>(
            `/development-record/events?${query}`,
          )
          if (closed) break
          const root = archive().append(id, page.events, page.cursor)
          clearRetry(id)
          if (root) changed.add(root)
          if (page.more && page.cursor > binding.cursor) queued.add(id)
        } catch (error) {
          // 404 有两种情况：真的已删除，或 DSH 重启后会话变成冷会话（日志还在磁盘）。
          // 先尝试从持久化日志补一次，补不到内容才撤掉空节点，避免把历史记录误删。
          if (error instanceof HostResponseError && error.status === 404) {
            try {
              const history = await host<{ events: RecordEvent[]; cursor: number; more: boolean }>(
                `/development-record/history?${query}`,
              )
              const root = archive().append(id, history.events, history.cursor)
              clearRetry(id)
              if (root) changed.add(root)
              if (!root) {
                const discarded = archive().discardEmpty(id)
                if (discarded) changed.add(discarded)
              } else if (history.more) {
                queued.add(id)
              }
            } catch {
              clearRetry(id)
              const root = archive().discardEmpty(id)
              if (root) changed.add(root)
            }
          } else if (error instanceof HostResponseError && error.status >= 400 && error.status < 500 &&
            error.status !== 408 && error.status !== 429) {
            // 会话暂时不存在或已删除时，保留独立记录，等重新连接或该会话的新事件。
            clearRetry(id)
            const root = archive().discardEmpty(id)
            if (root) changed.add(root)
          } else {
            retry(id)
          }
        }
      }
    } finally {
      running = false
      if (!closed) {
        for (const root of changed) notify(root)
        if (queued.size) schedule()
      }
    }
  }

  function schedule(): void {
    if (closed || running || timer) return
    timer = setTimeout(() => {
      timer = undefined
      void flush()
    }, 150)
  }

  ipcMain.handle('development-record:list', async (_event, root: unknown, before: unknown) =>
    archive().list(await projectRoot(root), typeof before === 'number' && Number.isSafeInteger(before) ? before : undefined))
  ipcMain.handle('development-record:detail', async (_event, root: unknown, id: unknown) =>
    typeof id === 'string' ? archive().detail(await projectRoot(root), id) : [])
  ipcMain.handle('development-record:set-roots', async (_event, roots: unknown) => {
    if (!Array.isArray(roots)) return
    for (const item of roots) {
      if (typeof item !== 'string' || !item.trim()) continue
      knownRoots.add(pathKey(item))
    }
    while (knownRoots.size > 200) {
      const oldest = knownRoots.values().next().value
      if (typeof oldest === 'string') knownRoots.delete(oldest)
    }
  })
  ipcMain.handle('development-record:sync', async (_event, root: unknown, limit: unknown) => {
    const key = await projectRoot(root)
    knownRoots.add(key)
    // 只在项目还没有任何记录时补基线；已有记录后新会话由事件自动接入，
    // 再补历史会打乱「主线按时间向下」的语义。
    if (archive().hasNodes(key)) return { scanned: 0, imported: 0 }
    const count = typeof limit === 'number' && Number.isFinite(limit)
      ? Math.min(Math.max(Math.floor(limit), 1), maxBaselineSessions)
      : 12
    const query = new URLSearchParams({ root: key, limit: String(count) })
    const data = await host<{ sessions: RecordSessionInfo[] }>(`/development-record/sessions?${query}`)
    const sessions = (Array.isArray(data.sessions) ? data.sessions : [])
      .filter((session) => session && typeof session.id === 'string' && session.title.trim() &&
        session.title !== '未命名会话')
      .sort((left, right) => (left.createdAt || 0) - (right.createdAt || 0))
      .slice(-count)
    let imported = 0
    for (const session of sessions) {
      const id = sessionKey(session.id)
      if (archive().binding(id)) continue
      archive().bind(key, id, 'main', undefined, session.createdAt || Date.now())
      queued.add(id)
      imported += 1
    }
    if (imported) {
      notify(key)
      schedule()
    }
    return { scanned: Array.isArray(data.sessions) ? data.sessions.length : 0, imported }
  })
  ipcMain.handle('development-record:remove', async (_event, root: unknown, id: unknown) =>
    typeof id === 'string' ? archive().removeNode(await projectRoot(root), id) : false)
  ipcMain.handle('development-record:open', async (_event, root: unknown, placement: RecordPlacement, anchor?: string) => {
    if (!['main', 'branch', 'continue'].includes(placement)) throw new Error('未知的节点操作')
    if (opening) throw new Error('正在开启开发记录会话')
    opening = true
    try {
      const key = await projectRoot(root)
      knownRoots.add(key)
      archive().resolveAnchor(key, placement, anchor)
      // 每个开发记录节点要绑定独立的 DSH 会话（development_bindings.sessionId 是主键），
      // 不能被 /session 的“复用最近会话”逻辑合并到已有会话。
      const session = await host<{ sessionId: string; cwd: string }>('/session', { path: root, reuse: false })
      if (!session.sessionId || await projectRoot(session.cwd) !== key) throw new Error('DSH 会话目录与记录项目不一致')
      const id = sessionKey(session.sessionId)
      archive().bind(key, id, placement, anchor)
      // 先登记续接上下文，再返回 sessionId；渲染层切换过去后用户的第一条消息
      // 会在 pre-step 里收到它。注入失败不阻断开会话。
      const node = archive().binding(id)?.nodeId
      const data = node ? archive().context(key, node) : null
      if (data) {
        try {
          await host('/development-record/context', { sessionId: id, text: contextText(key, data, basename(String(root))) })
        } catch {
          // 记录本身已建好，上下文只是增强。
        }
      }
      queued.add(id)
      schedule()
      return session.sessionId
    } finally {
      opening = false
    }
  })

  return {
    /**
     * 宿主事件只带会话 id 和根目录。已绑定会话排队补事件；未绑定的普通项目会话
     * 在项目根已登记时自动挂到主线尾部——这是「正常开发也会被记录」的入口。
     */
    event(payload: unknown): void {
      const info = typeof payload === 'string' ? { sessionId: payload } : payload
      if (!info || typeof info !== 'object') return
      const sessionId = (info as { sessionId?: unknown }).sessionId
      if (typeof sessionId !== 'string' || !sessionId) return
      const id = sessionKey(sessionId)
      const binding = archive().binding(id)
      if (binding) {
        clearRetry(id)
        queued.add(id)
        schedule()
        return
      }
      const root = (info as { root?: unknown }).root
      const subagent = (info as { subagent?: unknown }).subagent === true
      if (subagent || typeof root !== 'string' || !root) return
      const key = pathKey(root)
      if (!knownRoots.has(key)) return
      archive().bind(key, id, 'main')
      notify(key)
      queued.add(id)
      schedule()
    },
    /** 会话停止但没等到 turn/end 时兜底收尾，避免节点永远显示「进行中」。 */
    idle(sessionId: string): void {
      if (!sessionId) return
      const root = archive().markIdle(sessionKey(sessionId))
      if (root) notify(root)
    },
    connected(): void {
      for (const id of archive().sessions()) {
        clearRetry(id)
        // 上次进程退出/崩溃可能停在 turn/start 没有 turn/end：先标成
        // 「上次会话中断」，等宿主补发真实事件后会清掉覆盖状态。
        archive().markIdle(id, '上次会话中断')
        queued.add(id)
      }
      if (queued.size) schedule()
    },
    close(): void {
      closed = true
      clearTimeout(timer)
      for (const id of retries.keys()) clearRetry(id)
      store?.close()
    },
  }
}