// 审批/提问的单一归属状态机。
//
// 为什么单独成模块：手机和桌面同时在线时，最容易写出的实现是两边都弹窗，
// 谁先点谁生效，另一边的卡片再也不会被清理。这里把“一条待决事项只能有一个
// owner、只能结算一次”做成纯内存状态机，路由和 DSH 监听者只调用它，不自己
// 维护计时器或 Promise。后续接网关时，设备切换 owner 也只改这里。

const DECISION_OUTCOMES = Object.freeze({
  allow: 'allowed-once',
  reject: 'rejected',
  cancel: 'cancelled',
})

const OWNERS = new Set(['bridge', 'phone', 'desktop'])
const TERMINAL = new Set(['decided', 'answered', 'expired', 'cancelled'])

let sequence = 0

function nextId() {
  sequence += 1
  return `att-${Date.now().toString(36)}-${sequence.toString(36)}`
}

function asText(value) {
  return typeof value === 'string' ? value : ''
}

export class AttentionQueue {
  constructor(options = {}) {
    this.timeoutMs = Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : 15_000
    // 生产环境不靠这个计时器撑住事件循环；测试里关掉 unref，方便等待超时。
    this.unref = options.unref !== false
    this.now = typeof options.now === 'function' ? options.now : Date.now
    this.maxSettled = Number.isSafeInteger(options.maxSettled) && options.maxSettled > 0
      ? options.maxSettled
      : 50
    this.idFactory = typeof options.idFactory === 'function' ? options.idFactory : nextId
    this.items = new Map()
  }

  /**
   * 创建一条待决事项并开始计时。返回的 promise 只会在 decide / cancel /
   * 超时三者之一结算，调用方不需要再自己 race 计时器。
   */
  create(input = {}) {
    const timeoutMs = input.timeoutMs === 0
      ? 0
      : Number.isSafeInteger(input.timeoutMs) && input.timeoutMs > 0
        ? input.timeoutMs
        : this.timeoutMs
    const id = asText(input.id) || this.idFactory()
    if (this.items.has(id)) throw new Error(`attention id 已存在：${id}`)
    const owner = OWNERS.has(input.owner) ? input.owner : 'bridge'
    let resolve
    let reject
    const promise = new Promise((done, fail) => {
      resolve = done
      reject = fail
    })
    const createdAt = this.now()
    const item = {
      id,
      kind: asText(input.kind) || 'approval',
      sessionId: asText(input.sessionId),
      toolName: asText(input.toolName),
      callId: input.callId,
      title: asText(input.title) || (input.toolName ? `需要确认：${input.toolName}` : '需要确认'),
      detail: asText(input.detail),
      questions: Array.isArray(input.questions) ? input.questions : [],
      answer: null,
      options: Array.isArray(input.options) && input.options.length > 0
        ? input.options
        : [
            { id: 'allow', label: '允许一次' },
            { id: 'reject', label: '拒绝' },
          ],
      owner,
      status: 'pending',
      outcome: null,
      decidedBy: null,
      createdAt,
      expiresAt: timeoutMs > 0 ? createdAt + timeoutMs : null,
      settledAt: null,
      timeoutError: input.timeoutError ?? null,
      resolve,
      reject,
      timer: null,
    }
    if (timeoutMs > 0) {
      item.timer = setTimeout(() => {
        // 超时是 fail-closed：没人明确允许，就不能当成允许。
        if (item.timeoutError) {
          this.#reject(item, 'expired', 'unavailable', 'timeout', item.timeoutError)
        } else {
          this.#settle(item, 'expired', 'unavailable', 'timeout')
        }
      }, timeoutMs)
      if (this.unref && typeof item.timer.unref === 'function') item.timer.unref()
    }
    this.items.set(id, item)
    return { id, promise }
  }

  get(id) {
    return this.items.get(id) ?? null
  }

  list() {
    return Array.from(this.items.values()).map((item) => this.#view(item))
  }

  pendingCount() {
    let count = 0
    for (const item of this.items.values()) if (item.status === 'pending') count += 1
    return count
  }

  /**
   * 只允许当前 owner 结算，且只允许一次。返回结构化结果，路由据此给 404/409，
   * 不用把内部状态暴露给调用方。
   */
  decide(id, decision, by) {
    const item = this.items.get(id)
    if (item === undefined) return { ok: false, code: 'not_found' }
    if (item.status !== 'pending') return { ok: false, code: 'settled', attention: this.#view(item) }
    // 审批和提问共用一张表，但决定动作不能混用：给提问发 allow 不会得到答案，
    // 只会制造一条“已决定但没有 answers”的坏状态。
    if (item.kind !== 'approval') return { ok: false, code: 'wrong_kind', attention: this.#view(item) }
    if (by !== undefined && by !== item.owner) {
      return { ok: false, code: 'not_owner', attention: this.#view(item) }
    }
    const outcome = DECISION_OUTCOMES[decision]
    if (outcome === undefined) return { ok: false, code: 'bad_decision' }
    this.#settle(item, decision === 'cancel' ? 'cancelled' : 'decided', outcome, by ?? item.owner)
    return { ok: true, attention: this.#view(item) }
  }

  /**
   * 回答一条提问。answers 的结构由 bridge 层按 DSH 的 AskUserQuestionAnswer
   * 校验；这里只保证“同一归属、只结算一次”，避免重复答复产生两条消息。
   */
  answer(id, answer, by) {
    const item = this.items.get(id)
    if (item === undefined) return { ok: false, code: 'not_found' }
    if (item.status !== 'pending') return { ok: false, code: 'settled', attention: this.#view(item) }
    if (item.kind !== 'question') return { ok: false, code: 'wrong_kind', attention: this.#view(item) }
    if (by !== undefined && by !== item.owner) {
      return { ok: false, code: 'not_owner', attention: this.#view(item) }
    }
    item.answer = answer
    this.#settle(item, 'answered', 'answered', by ?? item.owner, answer)
    return { ok: true, attention: this.#view(item) }
  }

  /**
   * 手机没响应时把同一事项转给桌面，或反向转回。只改 owner，不产生第二次
   * 结算；旧 owner 之后的决定会因 not_owner 被拒绝，不会出现双弹窗双生效。
   */
  transfer(id, to) {
    const item = this.items.get(id)
    if (item === undefined) return { ok: false, code: 'not_found' }
    if (item.status !== 'pending') return { ok: false, code: 'settled', attention: this.#view(item) }
    if (!OWNERS.has(to)) return { ok: false, code: 'bad_owner' }
    if (item.owner === to) return { ok: true, attention: this.#view(item) }
    item.owner = to
    item.transferredAt = this.now()
    return { ok: true, attention: this.#view(item) }
  }

  cancel(id, reason = 'cancelled') {
    const item = this.items.get(id)
    if (item === undefined) return false
    return this.#settle(item, 'cancelled', reason === 'unavailable' ? 'unavailable' : 'cancelled', 'cancel')
  }

  /**
   * 外部信号取消（例如 DSH 提问超时、连接断开）。和 cancel 的区别是必须把
   * 原因 reject 回等待中的 waterfall：提问的 timed 路径要靠这个原因识别
   * ASK_TIMED_OUT，不能悄悄 resolve 成一个字符串。
   */
  abort(id, reason) {
    const item = this.items.get(id)
    if (item === undefined) return false
    if (item.status !== 'pending') return false
    return this.#reject(item, 'cancelled', 'cancelled', 'abort', reason instanceof Error ? reason : new Error(String(reason ?? 'aborted')))
  }

  cancelAll(reason = 'cancelled') {
    let count = 0
    for (const item of this.items.values()) {
      if (item.status !== 'pending') continue
      if (this.#settle(item, 'cancelled', reason === 'unavailable' ? 'unavailable' : 'cancelled', 'cancel')) count += 1
    }
    return count
  }

  /** 插件卸载/宿主退出时调用，避免留下永远不结算的 await。 */
  dispose() {
    this.cancelAll('cancelled')
    for (const item of this.items.values()) {
      if (item.timer) clearTimeout(item.timer)
      item.timer = null
    }
    this.items.clear()
  }

  #settle(item, status, outcome, by, value) {
    if (!TERMINAL.has(status) || item.status !== 'pending') return false
    this.#finish(item, status, outcome, by)
    item.resolve(value === undefined ? outcome : value)
    return true
  }

  #reject(item, status, outcome, by, error) {
    if (!TERMINAL.has(status) || item.status !== 'pending') return false
    this.#finish(item, status, outcome, by)
    item.reject(error)
    return true
  }

  #finish(item, status, outcome, by) {
    item.status = status
    item.outcome = outcome
    item.decidedBy = by ?? null
    item.settledAt = this.now()
    if (item.timer) clearTimeout(item.timer)
    item.timer = null
    this.#prune()
  }

  #prune() {
    const settled = Array.from(this.items.values())
      .filter((item) => item.status !== 'pending')
      .sort((a, b) => (a.settledAt ?? 0) - (b.settledAt ?? 0))
    const overflow = settled.length - this.maxSettled
    for (let index = 0; index < overflow; index += 1) {
      this.items.delete(settled[index].id)
    }
  }

  #view(item) {
    return {
      id: item.id,
      kind: item.kind,
      sessionId: item.sessionId,
      toolName: item.toolName,
      callId: item.callId,
      title: item.title,
      detail: item.detail,
      questions: item.questions,
      answer: item.answer,
      options: item.options,
      owner: item.owner,
      status: item.status,
      outcome: item.outcome,
      decidedBy: item.decidedBy,
      createdAt: item.createdAt,
      expiresAt: item.expiresAt,
      settledAt: item.settledAt,
      remainingMs: item.status === 'pending' && item.expiresAt !== null
        ? Math.max(0, item.expiresAt - this.now())
        : 0,
    }
  }
}

export { DECISION_OUTCOMES, OWNERS }