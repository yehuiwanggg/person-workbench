import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 桌面端任务事件上报：把本机 DSH 会话的运行状态汇总成任务事件，按需推给控制面。
 * 任务与会话分开标识（当前 taskId = sessionId，一个会话对应一条任务快照），
 * 事件带桌面端生成的 eventId 与时间；服务端按 (workbenchId, eventId) 去重、按游标分发。
 */

export type TaskState =
  | 'pending'
  | 'queued'
  | 'running'
  | 'waiting_input'
  | 'waiting_approval'
  | 'paused'
  | 'failed'
  | 'completed'
  | 'cancelled'

export interface TaskSnapshot {
  state: TaskState
  title: string
  summary: string
  sessionId: string
  project: string
  /** 用于识别同一状态下的新进展（最后回复时间 / 更新时间）。 */
  stamp: number
  data: Record<string, unknown>
}

export interface TaskEventInput {
  eventId: string
  taskId: string
  sessionId: string
  project: string
  type: 'state'
  state: TaskState
  title: string
  summary: string
  data: Record<string, unknown>
  createdAt: string
}

const STATE_SUMMARY: Record<TaskState, string> = {
  pending: '等待执行',
  queued: '排队中',
  running: '正在执行',
  waiting_input: '等待回答',
  waiting_approval: '等待授权',
  paused: '已暂停',
  failed: '执行失败',
  completed: '已完成',
  cancelled: '已取消',
}

interface SessionLike {
  id?: unknown
  title?: unknown
  cwd?: unknown
  running?: unknown
  blank?: unknown
  lastReplyAt?: unknown
  updatedAt?: unknown
  model?: unknown
}

interface AttentionLike {
  kind?: unknown
  sessionId?: unknown
  status?: unknown
}

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * 从桥的会话列表与待处理事项推导任务快照：
 * 提问 > 授权 > 运行中 > 最近有回复（已完成）> 有活动但无回复（暂停）。
 * 空会话不上报。
 */
export function deriveTaskSnapshots(
  sessions: unknown,
  attentions: unknown,
): Map<string, TaskSnapshot> {
  const questionSessions = new Set<string>()
  const approvalSessions = new Set<string>()
  for (const item of Array.isArray(attentions) ? attentions as AttentionLike[] : []) {
    if (!item || item.status !== 'pending' || typeof item.sessionId !== 'string') continue
    if (item.kind === 'question') questionSessions.add(item.sessionId)
    else if (item.kind === 'approval') approvalSessions.add(item.sessionId)
  }
  const snapshots = new Map<string, TaskSnapshot>()
  for (const raw of Array.isArray(sessions) ? sessions as SessionLike[] : []) {
    if (!raw || typeof raw.id !== 'string' || raw.id === '' || raw.blank === true) continue
    const id = raw.id
    const lastReplyAt = finiteNumber(raw.lastReplyAt)
    const updatedAt = finiteNumber(raw.updatedAt)
    let state: TaskState
    if (questionSessions.has(id)) state = 'waiting_input'
    else if (approvalSessions.has(id)) state = 'waiting_approval'
    else if (raw.running === true) state = 'running'
    else if (lastReplyAt > 0) state = 'completed'
    else if (updatedAt > 0) state = 'paused'
    else continue
    const title = typeof raw.title === 'string' && raw.title.trim() !== '' ? raw.title.trim() : '未命名会话'
    // 一个会话可以有多轮任务：updatedAt 是桥给出的最后一次提问时间，
    // 用它拼 taskId，下一次提问会自然成为一条新任务，上一轮快照保留为历史。
    const taskId = updatedAt > 0 ? `${id}:${updatedAt}` : id
    snapshots.set(taskId, {
      state,
      title,
      summary: STATE_SUMMARY[state],
      sessionId: id,
      project: typeof raw.cwd === 'string' ? raw.cwd : '',
      stamp: Math.max(lastReplyAt, updatedAt),
      data: {
        promptAt: updatedAt > 0 ? updatedAt : null,
        lastReplyAt: lastReplyAt > 0 ? lastReplyAt : null,
        updatedAt: updatedAt > 0 ? updatedAt : null,
        model: raw.model ?? null,
      },
    })
  }
  return snapshots
}

/** 只把状态/标题/摘要/项目或进展时间发生变化的任务转成事件。 */
export function diffTaskEvents(
  previous: Map<string, TaskSnapshot>,
  next: Map<string, TaskSnapshot>,
  now = Date.now(),
  idFactory: () => string = randomUUID,
): TaskEventInput[] {
  const createdAt = new Date(now).toISOString()
  const events: TaskEventInput[] = []
  for (const [taskId, snapshot] of next) {
    const before = previous.get(taskId)
    if (
      before
      && before.state === snapshot.state
      && before.title === snapshot.title
      && before.summary === snapshot.summary
      && before.project === snapshot.project
      && before.stamp === snapshot.stamp
    ) {
      continue
    }
    events.push({
      eventId: idFactory(),
      taskId,
      sessionId: snapshot.sessionId,
      project: snapshot.project,
      type: 'state',
      state: snapshot.state,
      title: snapshot.title,
      summary: snapshot.summary,
      data: snapshot.data,
      createdAt,
    })
  }
  return events
}

interface BridgeControl {
  port: number
  token: string
}

/** 读取桥写出的 control.json（本机 0600 文件），只用于本机回环请求。 */
export function readBridgeControl(userDataDir: string): BridgeControl | null {
  try {
    const raw = JSON.parse(readFileSync(join(userDataDir, 'remote', 'control.json'), 'utf8')) as Partial<BridgeControl>
    if (!Number.isSafeInteger(raw.port) || (raw.port as number) <= 0) return null
    if (typeof raw.token !== 'string' || raw.token === '') return null
    return { port: raw.port as number, token: raw.token }
  } catch {
    return null
  }
}

async function bridgeGet(control: BridgeControl, pathname: string): Promise<unknown> {
  const response = await fetch(`http://127.0.0.1:${control.port}/remote-bridge${pathname}`, {
    headers: { authorization: `Bearer ${control.token}` },
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok) throw new Error(`bridge HTTP ${response.status}`)
  return response.json()
}

export interface TaskEventPublisherOptions {
  userDataDir: string
  credentials: () => { workbenchId: string; secret: string } | null
  publish: (workbenchId: string, secret: string, events: TaskEventInput[]) => Promise<unknown>
  onLog?: (message: string) => void
  intervalMs?: number
}

const MAX_EVENTS_PER_BATCH = 100

export class TaskEventPublisher {
  private timer: NodeJS.Timeout | null = null
  private polling = false
  private disposed = false
  private previous = new Map<string, TaskSnapshot>()
  private lastWorkbenchId = ''

  constructor(private readonly options: TaskEventPublisherOptions) {}

  start(): void {
    if (this.timer !== null) return
    const interval = Number.isSafeInteger(this.options.intervalMs) && (this.options.intervalMs as number) > 0
      ? this.options.intervalMs as number
      : 5_000
    this.timer = setInterval(() => void this.poll(), interval)
    this.timer.unref?.()
    void this.poll()
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.previous.clear()
    this.lastWorkbenchId = ''
  }

  dispose(): void {
    this.disposed = true
    this.stop()
  }

  async poll(): Promise<void> {
    if (this.polling || this.disposed) return
    const credentials = this.options.credentials()
    if (!credentials) {
      this.previous.clear()
      this.lastWorkbenchId = ''
      return
    }
    if (credentials.workbenchId !== this.lastWorkbenchId) {
      // 换工作台/重新注册后旧任务基线不再有效。
      this.previous.clear()
      this.lastWorkbenchId = credentials.workbenchId
    }
    this.polling = true
    try {
      const control = readBridgeControl(this.options.userDataDir)
      if (control === null) return
      const [sessions, attentions] = await Promise.all([
        bridgeGet(control, '/sessions'),
        bridgeGet(control, '/attentions'),
      ])
      const sessionItems = sessions && typeof sessions === 'object' && Array.isArray((sessions as { items?: unknown }).items)
        ? (sessions as { items: unknown[] }).items
        : []
      const attentionItems = attentions && typeof attentions === 'object' && Array.isArray((attentions as { items?: unknown }).items)
        ? (attentions as { items: unknown[] }).items
        : []
      const next = deriveTaskSnapshots(sessionItems, attentionItems)
      const events = diffTaskEvents(this.previous, next)
      // 超过单批上限时分批上报；全部成功后才推进基线，失败时下一轮重试，避免尾部事件被静默丢掉。
      for (let offset = 0; offset < events.length; offset += MAX_EVENTS_PER_BATCH) {
        const batch = events.slice(offset, offset + MAX_EVENTS_PER_BATCH)
        await this.options.publish(credentials.workbenchId, credentials.secret, batch)
        this.options.onLog?.(`任务事件已上报：${batch.length} 条`)
      }
      this.previous = next
    } catch {
      // 控制面/桥暂时不可用时保留上一帧，下一轮再试；不把错误刷进日志。
    } finally {
      this.polling = false
    }
  }
}
