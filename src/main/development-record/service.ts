import { ipcMain, type BrowserWindow } from 'electron'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { RecordEvent, RecordPlacement } from '../../shared/development-record'
import { requestWorkbench } from '../dev-workbench/dev-workbench-request'
import { DevelopmentRecordStore } from './store'

const replayRetryMs = [800, 2400, 6000]

class HostResponseError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

function sessionKey(id: string): string {
  return id.replace(/^session-/, '')
}

async function projectRoot(value: unknown): Promise<string> {
  if (typeof value !== 'string' || !isAbsolute(value)) throw new Error('请选择项目目录')
  const root = await realpath(value)
  if (!(await stat(root)).isDirectory()) throw new Error('请选择项目目录')
  return process.platform === 'win32' ? root.toLowerCase() : root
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
          // 会话暂时不存在或已删除时，保留独立记录，等重新连接或该会话的新事件。
          if (error instanceof HostResponseError && error.status >= 400 && error.status < 500 &&
            error.status !== 408 && error.status !== 429) {
            clearRetry(id)
          } else {
            retry(id)
          }
        }
      }
    } finally {
      running = false
      if (!closed) {
        const window = getWindow()
        if (window && !window.isDestroyed()) {
          for (const root of changed) window.webContents.send('development-record:changed', root)
        }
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
  ipcMain.handle('development-record:open', async (_event, root: unknown, placement: RecordPlacement, anchor?: string) => {
    if (!['main', 'branch', 'continue'].includes(placement)) throw new Error('未知的节点操作')
    if (opening) throw new Error('正在开启开发记录会话')
    opening = true
    try {
      const key = await projectRoot(root)
      archive().resolveAnchor(key, placement, anchor)
      const session = await host<{ sessionId: string; cwd: string }>('/session', { path: root })
      if (!session.sessionId || await projectRoot(session.cwd) !== key) throw new Error('DSH 会话目录与记录项目不一致')
      const id = sessionKey(session.sessionId)
      archive().bind(key, id, placement, anchor)
      queued.add(id)
      schedule()
      return session.sessionId
    } finally {
      opening = false
    }
  })

  return {
    event(sessionId: unknown): void {
      if (typeof sessionId !== 'string' || !store) return
      const id = sessionKey(sessionId)
      if (!store.binding(id)) return
      clearRetry(id)
      queued.add(id)
      schedule()
    },
    connected(): void {
      for (const id of archive().sessions()) {
        clearRetry(id)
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
