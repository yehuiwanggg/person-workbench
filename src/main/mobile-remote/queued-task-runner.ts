import { readBridgeControl } from './task-publisher'

export interface ClaimedQueuedTask {
  id: string
  sessionId: string
  prompt: string
  title: string
  expiresAt: string
}

export interface QueuedTaskRunnerOptions {
  userDataDir: string
  credentials: () => { workbenchId: string; secret: string } | null
  claim: (workbenchId: string, secret: string) => Promise<{ task: ClaimedQueuedTask | null }>
  complete: (
    workbenchId: string,
    secret: string,
    taskId: string,
    result: { ok: boolean; error?: string },
  ) => Promise<unknown>
  onLog?: (message: string) => void
  intervalMs?: number
}

const MAX_TASKS_PER_POLL = 5

/**
 * 桌面端离线任务执行器：每 5 秒向控制面领取自己工作台的排队任务，
 * 通过本机桥把提示词按 queue 模式发进目标会话，并把结果回传控制面。
 * requestId = 任务 id：执行成功但回传失败时，任务重新领取也不会重复发送。
 */
export class QueuedTaskRunner {
  private timer: NodeJS.Timeout | null = null
  private polling = false
  private disposed = false

  constructor(private readonly options: QueuedTaskRunnerOptions) {}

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
  }

  dispose(): void {
    this.disposed = true
    this.stop()
  }

  async poll(): Promise<void> {
    if (this.polling || this.disposed) return
    const credentials = this.options.credentials()
    if (!credentials) return
    this.polling = true
    try {
      for (let index = 0; index < MAX_TASKS_PER_POLL; index += 1) {
        let claimed: { task: ClaimedQueuedTask | null }
        try {
          claimed = await this.options.claim(credentials.workbenchId, credentials.secret)
        } catch {
          break
        }
        const task = claimed?.task ?? null
        if (!task) break
        let runError: Error | null = null
        try {
          await this.runTask(task)
        } catch (error) {
          runError = error instanceof Error ? error : new Error(String(error))
        }
        if (runError === null) {
          // prompt 已被受理但结果回传失败时，绝不能把已执行的任务报成 failed；
          // 保留 claimed 等下一轮/重新领取后再回传，requestId 幂等保证不重复执行。
          try {
            await this.options.complete(credentials.workbenchId, credentials.secret, task.id, { ok: true })
            this.options.onLog?.(`离线任务已执行：${task.id}`)
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            this.options.onLog?.(`离线任务已执行但回传失败：${task.id} ${message}`)
          }
        } else {
          const message = runError.message
          await this.options
            .complete(credentials.workbenchId, credentials.secret, task.id, { ok: false, error: message.slice(0, 500) })
            .catch(() => {})
          this.options.onLog?.(`离线任务失败：${task.id} ${message}`)
        }
      }
    } finally {
      this.polling = false
    }
  }

  private async runTask(task: ClaimedQueuedTask): Promise<void> {
    const control = readBridgeControl(this.options.userDataDir)
    if (control === null) throw new Error('本机桥尚未就绪')
    const response = await fetch(
      `http://127.0.0.1:${control.port}/remote-bridge/sessions/${encodeURIComponent(task.sessionId)}/prompt`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${control.token}`,
          'idempotency-key': task.id,
        },
        body: JSON.stringify({
          content: [{ type: 'text', text: task.prompt }],
          mode: 'queue',
          requestId: task.id,
        }),
        signal: AbortSignal.timeout(35_000),
      },
    )
    if (!response.ok) {
      let message = `桥返回 HTTP ${response.status}`
      try {
        const body = await response.json() as { error?: { message?: string } | string }
        if (typeof body?.error === 'string') message = body.error
        else if (typeof body?.error?.message === 'string') message = body.error.message
      } catch {
        // 保留 HTTP 状态码错误
      }
      throw new Error(message)
    }
  }
}
