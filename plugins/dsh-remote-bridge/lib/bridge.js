// 桥插件的最小内核：只碰 DSH 的公开服务，不复制会话/审批状态。
//
// 这一版刻意只做三件事：
//   1. 列出可见会话；
//   2. 读一条会话的 message-aligned 时间线；
//   3. 在 bridge 模式下接管审批，按单一归属状态机等待决定。
// 项目/工作区、发消息、权限切换、模型切换、消息里的图片留给下一刀，避免把
// 一个还没验证的协议一次写死。

import { AttentionQueue } from './attention.js'

const DEFAULT_TIMEOUT_MS = 15_000
const REQUEST_TIMEOUT_MS = 8_000
const MODES = new Set(['passthrough', 'bridge'])

function answerError(message, code = 'invalid_answer') {
  const error = new Error(message)
  error.code = code
  return error
}

function normalizeQuestions(raw) {
  if (!Array.isArray(raw)) return []
  const questions = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const question = typeof item.question === 'string' ? item.question : ''
    if (id === '' || question === '') continue
    const options = Array.isArray(item.options)
      ? item.options
        .filter((option) => option && typeof option.label === 'string' && option.label !== '')
        .map((option) => ({
          label: option.label,
          ...(typeof option.description === 'string' && option.description !== ''
            ? { description: option.description }
            : {}),
        }))
      : []
    questions.push({
      id,
      question,
      ...(typeof item.detail === 'string' && item.detail !== '' ? { detail: item.detail } : {}),
      ...(typeof item.header === 'string' && item.header !== '' ? { header: item.header } : {}),
      options,
      multiSelect: item.multiSelect === true,
      // intent 是对象（plan-review / approval），不是字符串；丢掉它前端就
      // 没法把审批型提问渲染成“批准/拒绝”，所以按原样保留。
      ...(item.intent && typeof item.intent === 'object' ? { intent: item.intent } : {}),
    })
  }
  return questions
}

/**
 * 按 DSH AskUserQuestionAnswer 的形状校验。这里不信任设备传来的字符串：
 * 选项必须来自问题本身，单选不能塞多项，每个问题恰好回答一次。像“其他”
 * 这样的自由输入允许 selected 为空、custom 非空。
 */
export function validateAnswers(questions, rawAnswers) {
  if (!Array.isArray(rawAnswers)) throw answerError('answers 必须是数组')
  if (questions.length === 0) throw answerError('这条提问没有可回答的问题', 'no_questions')
  const byId = new Map(questions.map((item) => [item.id, item]))
  const seen = new Set()
  const answers = []
  for (const raw of rawAnswers) {
    if (raw === null || typeof raw !== 'object') throw answerError('每项 answer 必须是对象')
    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    if (id === '' || !byId.has(id)) throw answerError(`未知的问题 id：${id || '(空)'}`)
    if (seen.has(id)) throw answerError(`问题重复回答：${id}`)
    seen.add(id)
    const question = byId.get(id)
    const selected = Array.isArray(raw.selected)
      ? raw.selected.filter((value) => typeof value === 'string' && value !== '')
      : []
    if (selected.length !== (Array.isArray(raw.selected) ? raw.selected.length : 0)) {
      throw answerError(`问题 ${id} 的 selected 必须是非空字符串数组`)
    }
    const custom = typeof raw.custom === 'string' ? raw.custom.trim() : ''
    if (selected.length === 0 && custom === '') throw answerError(`问题 ${id} 没有回答`)
    if (!question.multiSelect && selected.length > 1) throw answerError(`问题 ${id} 是单选`)
    if (question.options.length > 0) {
      const labels = new Set(question.options.map((option) => option.label))
      for (const label of selected) {
        if (!labels.has(label)) throw answerError(`问题 ${id} 选了不存在的选项：${label}`)
      }
    }
    answers.push({
      id,
      selected,
      ...(custom !== '' ? { custom } : {}),
    })
  }
  if (seen.size !== questions.length) {
    const missing = questions.filter((item) => !seen.has(item.id)).map((item) => item.id)
    throw answerError(`还有问题没有回答：${missing.join(', ')}`)
  }
  return { answers }
}

function requestSignal(ms = REQUEST_TIMEOUT_MS) {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('request timeout')), ms)
  if (typeof timer.unref === 'function') timer.unref()
  return controller.signal
}

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block.type === 'image') parts.push('[图片]')
  }
  return parts.join('\n')
}

function imageCount(content) {
  if (!Array.isArray(content)) return 0
  return content.filter((block) => block && typeof block === 'object' && block.type === 'image').length
}

function normalizeEvent(event) {
  if (event === null || typeof event !== 'object') return null
  const type = typeof event.type === 'string' ? event.type : 'unknown'
  const data = event.data && typeof event.data === 'object' ? event.data : {}
  const base = { seq: event.seq, time: event.time, type }
  if (type === 'user/message' || type === 'assistant/message') {
    return {
      ...base,
      kind: type === 'user/message' ? 'user' : 'assistant',
      text: textOf(data.content),
      images: imageCount(data.content),
    }
  }
  if (type === 'approval/asked') {
    return {
      ...base,
      kind: 'approval',
      status: 'pending',
      text: data.toolName ? `需要确认：${data.toolName}` : '需要确认',
    }
  }
  if (type === 'approval/decided') {
    return {
      ...base,
      kind: 'approval',
      status: String(data.outcome || 'settled'),
      text: `审批结果：${String(data.outcome || '已处理')}`,
    }
  }
  if (type === 'turn/start') return { ...base, kind: 'status', text: '开始处理' }
  if (type === 'turn/end') return { ...base, kind: 'status', text: '本轮结束' }
  if (type === 'tool/start' || type === 'tool/end') {
    const name = String(data.toolName || data.name || 'tool')
    return { ...base, kind: 'tool', text: `${type === 'tool/start' ? '调用' : '完成'} ${name}` }
  }
  // 权限/沙箱策略、上下文注入这类宿主内务事件对手机时间线没有阅读价值；
  // 返回 null 让路由层直接过滤，避免界面上出现一排空白行。
  return null
}

function sessionView(item) {
  const values = item?.projections?.values && typeof item.projections.values === 'object'
    ? item.projections.values
    : {}
  return {
    id: String(item?.sessionId ?? ''),
    title: typeof values.title === 'string' ? values.title : '',
    cwd: typeof item?.cwd === 'string' ? item.cwd : '',
    running: item?.running === true,
    blank: item?.blank === true,
    agentAvailable: item?.agentAvailable === true,
    updatedAt: typeof item?.updatedAt === 'number' ? item.updatedAt : 0,
    parentSessionId: item?.parentSessionId ? String(item.parentSessionId) : undefined,
  }
}

export class RemoteBridge {
  constructor(ctx, config = {}) {
    this.ctx = ctx
    this.config = config && typeof config === 'object' ? config : {}
    this.attentions = new AttentionQueue({
      timeoutMs: Number.isSafeInteger(this.config.attentionTimeoutMs) && this.config.attentionTimeoutMs > 0
        ? this.config.attentionTimeoutMs
        : DEFAULT_TIMEOUT_MS,
      // 生产默认 unref，不靠审批计时器撑住进程；测试传 false 才能等到超时。
      unref: this.config.unref !== false,
    })
    // 默认不接管：插件装进已有工作台时，桌面 DSH 的审批必须和以前完全一样。
    // 只有在 bridge 模式（调试接口或后续网关显式设置）才进入单归属等待。
    this.mode = MODES.has(this.config.mode) ? this.config.mode : 'passthrough'
    this.started = false
    this.disposers = []
    // timed 提问超时后会转成 DSH 的 continued 问题；保留 agent 和问题原文，
    // 供之后补答。这里只存内存，DSH 重启后由前端重新拉 projection。
    this.continuedQuestions = new Map()
  }

  start() {
    if (this.started) return
    this.started = true
    try {
      // 根级 prepend 监听：比 Agent scope 上的普通监听更早命中。M0 已实测：
      // 普通监听先跑会把审批流给桌面，prepend 才能拿到第一决定权。
      const stopApproval = this.ctx.on('approval/request', (request, next) => this.#onApproval(request, next), {
        prepend: true,
      })
      if (typeof stopApproval === 'function') this.disposers.push(stopApproval)
      // 提问和审批是两个独立 waterfall；缺一个就会出现“手机能批不能答”。
      const stopQuestion = this.ctx.on('user-questions/request', (request, next) => this.#onQuestion(request, next), {
        prepend: true,
      })
      if (typeof stopQuestion === 'function') this.disposers.push(stopQuestion)
    } catch (error) {
      this.disposers.push(() => {})
      this.listenError = error instanceof Error ? error.message : String(error)
    }
  }

  dispose() {
    for (const stop of this.disposers.splice(0)) {
      try {
        stop()
      } catch {
        // 卸载阶段不再抛，避免掩盖真正的关闭错误。
      }
    }
    // 审批可以 resolve 成 cancelled；提问的等待必须 reject，否则 waterfall
    // 会把一个字符串当成 AskUserQuestionAnswer 交回去。
    for (const item of this.attentions.list()) {
      if (item.kind === 'question') this.attentions.abort(item.id, new Error('bridge disposed'))
    }
    this.attentions.dispose()
    this.continuedQuestions.clear()
  }

  setMode(mode) {
    if (!MODES.has(mode)) throw new Error('mode 必须是 passthrough 或 bridge')
    this.mode = mode
    return this.mode
  }

  health() {
    return {
      ok: true,
      plugin: 'dsh-remote-bridge',
      version: '0.1.0',
      mode: this.mode,
      attentionTimeoutMs: this.attentions.timeoutMs,
      pendingAttentions: this.attentions.pendingCount(),
      listenError: this.listenError ?? null,
      services: {
        sessionController: this.#hasService('sessionController', 'list'),
        approval: this.#hasService('approval', 'request'),
        userQuestions: this.#hasService('userQuestions', 'answer'),
        workspaceRegistry: this.#hasService('workspaceRegistry', 'list'),
      },
      pid: process.pid,
    }
  }

  async listSessions() {
    const controller = this.#service('sessionController', 'list')
    const result = await controller.list({}, requestSignal())
    return (Array.isArray(result?.items) ? result.items : []).map(sessionView)
  }

  async createSession(options = {}) {
    const controller = this.#service('sessionController', 'create')
    const request = {}
    if (typeof options.workspaceId === 'string' && options.workspaceId !== '') {
      request.workspaceId = options.workspaceId
    }
    const result = await controller.create(request, requestSignal())
    const created = sessionView(result)
    if (created.cwd === '' && result?.sessionId) {
      // create() 的返回值只保证 sessionId；补一次 list 让调用方拿到 cwd/标题等
      // 摘要，避免手机端建完会话立刻显示一条空记录。
      const page = await controller.list({}, requestSignal())
      const found = (Array.isArray(page?.items) ? page.items : []).find((item) => item.sessionId === result.sessionId)
      if (found) return sessionView(found)
    }
    return created
  }

  async readTimeline(sessionId, options = {}) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw new Error('sessionId 不能为空')
    const controller = this.#service('sessionController', 'events')
    const maxMessages = Number.isSafeInteger(options.maxMessages)
      ? Math.max(1, Math.min(100, options.maxMessages))
      : 30
    const request = {
      address: { kind: 'session', sessionId },
      maxMessages,
    }
    if (Number.isSafeInteger(options.beforeSeq) && options.beforeSeq >= 0) request.beforeSeq = options.beforeSeq
    if (Number.isSafeInteger(options.throughSeq) && options.throughSeq >= 0) request.throughSeq = options.throughSeq
    const page = await controller.events(request, requestSignal())
    const records = Array.isArray(page?.records) ? page.records : []
    const items = records
      .map((record) => normalizeEvent(record?.event))
      .filter((item) => item !== null)
    return {
      sessionId,
      cursor: typeof page?.cursor === 'number' ? page.cursor : null,
      hasMore: page?.hasMore === true,
      items,
    }
  }

  /** 回答一条仍在等待的提问。 */
  answerAttention(attentionId, rawAnswers, by) {
    const item = this.attentions.get(attentionId)
    if (item === null) return { ok: false, code: 'not_found' }
    if (item.kind !== 'question') return { ok: false, code: 'wrong_kind' }
    let answer
    try {
      answer = validateAnswers(item.questions, rawAnswers)
    } catch (error) {
      return { ok: false, code: error?.code || 'invalid_answer', message: error instanceof Error ? error.message : String(error) }
    }
    const result = this.attentions.answer(attentionId, answer, by)
    if (result.ok && item.callId) this.continuedQuestions.delete(String(item.callId))
    return result
  }

  /** timed 提问超时后，DSH 会把它挂到 agent 的 continued 列表，这里补答。 */
  async answerContinued(callId, rawAnswers) {
    const id = typeof callId === 'string' ? callId : ''
    const record = this.continuedQuestions.get(id)
    if (record === undefined) return { ok: false, code: 'not_continued', message: '这条提问不在可补答状态' }
    let answer
    try {
      answer = validateAnswers(record.questions, rawAnswers)
    } catch (error) {
      return { ok: false, code: error?.code || 'invalid_answer', message: error instanceof Error ? error.message : String(error) }
    }
    try {
      // UserQuestionService.answer 返回 boolean；false 表示问题已经不在 continued 里。
      const accepted = await this.#service('userQuestions', 'answer').answer(record.agent, record.callId, answer)
      if (accepted !== true) return { ok: false, code: 'not_continued', message: 'DSH 已不接受这次补答' }
      this.continuedQuestions.delete(id)
      return { ok: true, accepted: true }
    } catch (error) {
      return { ok: false, code: 'answer_failed', message: error instanceof Error ? error.message : String(error) }
    }
  }

  listContinued() {
    return Array.from(this.continuedQuestions.values()).map((record) => ({
      callId: record.callId,
      sessionId: record.sessionId,
      questions: record.questions,
      createdAt: record.createdAt,
    }))
  }

  async #onQuestion(request, next) {
    if (this.mode !== 'bridge') return next()
    if (request?.signal?.aborted) throw request.signal.reason ?? new Error('question aborted')
    const questions = normalizeQuestions(request?.questions)
    if (questions.length === 0) throw new Error('user-questions/request 没有可回答的问题')
    const sessionId = request?.agent?.session?.id ? String(request.agent.session.id) : ''
    const callId = request?.wait?.callId ? String(request.wait.callId) : ''
    const timed = request?.wait?.timed === true
    const record = {
      agent: request?.agent,
      callId,
      questions,
      sessionId,
      timed,
      createdAt: Date.now(),
    }
    // 只有 timed 问题在超时后会进入 continued，值得保留 agent；普通问题一旦
    // 被取消就不可补答，不留引用。
    if (timed && callId !== '') this.continuedQuestions.set(callId, record)
    const attention = this.attentions.create({
      kind: 'question',
      sessionId,
      callId,
      title: '需要回答',
      detail: questions.map((item) => item.question).join('\n'),
      questions,
      owner: 'bridge',
      // 提问的超时由 DSH 的 timed wait 控制；桥层再套 15 秒会把正常的长问题
      // 提前取消，所以这里不启用本地计时器。
      timeoutMs: 0,
    })
    const onAbort = () => {
      this.attentions.abort(attention.id, request?.signal?.reason ?? new Error('question aborted'))
      if (!timed) this.continuedQuestions.delete(callId)
    }
    request?.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const answer = await attention.promise
      this.continuedQuestions.delete(callId)
      return answer
    } catch (error) {
      // timed 超时保留 record 供补答；其他取消（例如连接断开）没有
      // continued 语义，删掉避免给前端一个永远答不上的入口。
      if (!timed) this.continuedQuestions.delete(callId)
      throw error
    } finally {
      request?.signal?.removeEventListener('abort', onAbort)
    }
  }

  async #onApproval(request, next) {
    if (this.mode !== 'bridge') return next()
    if (request?.signal?.aborted) return 'cancelled'
    const attention = this.attentions.create({
      kind: 'approval',
      sessionId: request?.agent?.session?.id ? String(request.agent.session.id) : '',
      toolName: request?.toolName ? String(request.toolName) : '',
      callId: request?.callId,
      detail: request?.reason ? String(request.reason) : '',
      owner: 'bridge',
    })
    const onAbort = () => {
      this.attentions.cancel(attention.id, 'cancelled')
    }
    request?.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      return await attention.promise
    } finally {
      request?.signal?.removeEventListener('abort', onAbort)
    }
  }

  #service(name, method) {
    const service = typeof this.ctx.get === 'function' ? this.ctx.get(name) : null
    if (!service || typeof service[method] !== 'function') throw new Error(`${name}.${method} 不可用`)
    return service
  }

  #hasService(name, method) {
    try {
      const service = typeof this.ctx.get === 'function' ? this.ctx.get(name) : null
      return Boolean(service && typeof service[method] === 'function')
    } catch {
      return false
    }
  }
}

export { normalizeEvent, sessionView, textOf }