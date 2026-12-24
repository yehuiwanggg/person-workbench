// Workbench events methods: split from index.js, installed onto Workbench.prototype.
import { randomUUID } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import { clip, str, TEXT_PREVIEW } from '../shared.js'
import {
  MEMORY_CONTEXT_MAX_ITEMS,
  MEMORY_CONTEXT_MAX_ROOTS,
  MEMORY_INJECT_FOLLOWUP_MAX_CHARS,
  MEMORY_INJECT_FOLLOWUP_MAX_ITEMS,
  MEMORY_INJECT_MAX_CHARS,
  MEMORY_INJECT_MAX_ITEMS,
  MEMORY_INJECT_TRACE_MAX,
  MEMORY_KIND_LABELS,
  MEMORY_SEMANTIC_MIN_ITEMS,
  expandMemoryQuery,
  formatMemoryContextWithUsed,
  memoryMessageText,
  memoryPathInside,
  memoryPathKey,
  memoryTextKey,
  selectMemoryContext,
} from '../memory-api.js'
import { describePayload, eventTime, userMessageText, previewArgs, safeJson, ACTIVITY_RING } from './common.js'
import { resolveWorkbenchContext } from './registry.js'

function normalizeMemorySnapshotItems(raw) {
    return (Array.isArray(raw) ? raw : [])
      .slice(0, MEMORY_CONTEXT_MAX_ITEMS)
      .filter(item => item && typeof item === 'object')
      .filter(item => Object.hasOwn(MEMORY_KIND_LABELS, item.kind))
      .filter(item => (item.status ?? 'active') === 'active' && item.rating !== 1)
      .map(item => ({
        id: clip(String(item.id || ''), 80),
        kind: item.kind,
        text: clip(String(item.text || ''), 8000),
        topic: item.topic ? clip(String(item.topic), 40) : null,
        status: 'active',
        rating: Number.isInteger(item.rating) && item.rating >= 1 && item.rating <= 5 ? item.rating : null,
        weight: Number.isFinite(item.weight) ? Math.max(0, Math.min(100, item.weight)) : 50,
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
        validUntil: typeof item.validUntil === 'string' ? item.validUntil : null,
      }))
  }

export function pushActivity(item) {
    // 不同种类的信息量本来就不一样：用户原话可能很长，思考是整段推演，工具只是一行参数。
    // 上限必须和 activityForEvent 里保持一致，否则同一个事件实时看 800 字、回放看 1200 字。
    const detailLimit = item.kind === 'user' ? 8000 : item.kind === 'thinking' ? 1200 : TEXT_PREVIEW
    const entry = {
      seq: ++this.activitySeq,
      // 事件自带时间的用事件时间：历史回放与实时流看到的是同一个时刻。
      // 子 agent / 编排这类没有事件时间的，才退回接收时间。
      at: Number(item.at) || Date.now(),
      kind: item.kind || 'note',
      title: clip(item.title || '', 200),
      detail: clip(item.detail || '', detailLimit),
      sessionId: item.sessionId || '',
      projectId: item.projectId || '',
      // 宿主会话事件的序号：客户端拿它把「历史回放」和「实时流」里的同一条对上。
      // 只按文本去重会在用户复述同一句话时误删。
      srcSeq: Number(item.srcSeq) || 0,
      files: Array.isArray(item.files) ? item.files.slice(0, 200) : undefined,
    }
    this.activity.push(entry)
    if (this.activity.length > ACTIVITY_RING) this.activity.splice(0, this.activity.length - ACTIVITY_RING)
    this.broadcast({ type: 'activity', item: entry })
    return entry
  }

export function readActivity(after) {
    const seq = Number(after)
    if (!Number.isFinite(seq) || seq <= 0) return this.activity.slice(-120)
    return this.activity.filter((item) => item.seq > seq)
  }

  /**
   * 接收 Electron 主进程推来的项目记忆快照。
   *
   * 插件运行在 DSH 引擎进程里，不能直接读工作台 userData；快照只保留当前
   * 项目 active 条目的最小字段，注入时再按 cwd 匹配，避免跨项目串记忆。
   */
export function setMemoryContext(body) {
    const items = normalizeMemorySnapshotItems(body?.items)
    if (body?.scope === 'global') {
      this.globalMemoryContext = { root: null, items, at: Date.now() }
      return items.length
    }
    const root = typeof body?.root === 'string' ? body.root.trim() : ''
    if (!root || !isAbsolute(root)) return 0
    const key = memoryPathKey(root)
    if (!key) return 0
    // 重新 set 到 Map 尾部，超限时淘汰最久没同步的根。
    this.memoryContexts.delete(key)
    this.memoryContexts.set(key, { root: resolve(root), items, at: Date.now() })
    while (this.memoryContexts.size > MEMORY_CONTEXT_MAX_ROOTS) {
      this.memoryContexts.delete(this.memoryContexts.keys().next().value)
    }
    return items.length
  }

export function memoryContextFor(agent) {
    const cwd = agent?.session?.header?.cwd
    if (!cwd) return null
    let best = null
    for (const context of this.memoryContexts.values()) {
      if (!memoryPathInside(cwd, context.root)) continue
      if (!best || context.root.length > best.root.length) best = context
    }
    return best
  }

/** 注入时把当前项目的记忆与全局记忆合并；同一段文本项目优先，避免重复占用上下文。 */
export function memoryItemsFor(agent) {
    const project = this.memoryContextFor(agent)
    const global = this.globalMemoryContext
    const items = []
    const seen = new Set()
    for (const item of [...(project?.items || []), ...(global?.items || [])]) {
      const key = memoryTextKey(item?.text)
      if (key && seen.has(key)) continue
      if (key) seen.add(key)
      items.push(item)
    }
    return { project, global, items }
  }

  /** 记忆页搜索：只读内存快照，返回 id 让主进程映射完整条目。 */
export async function searchMemory(root, query, scope = 'project') {
    const text = String(query || '').trim()
    if (!text) return []
    const key = memoryPathKey(root)
    const contextForScope = () => scope === 'global' ? this.globalMemoryContext : this.memoryContexts.get(key)
    if (!contextForScope()?.items.length) return []
    const extraTerms = await expandMemoryQuery(this.ctx, text)
    // 扩词期间可能收到新评分或归档快照，不能继续用查询开始时的旧条目。
    return selectMemoryContext(contextForScope(), text, Date.now(), extraTerms, { relatedOnly: true })
  }

export function memoryInjectionState(key) {
    let state = this.memoryInjectionStates.get(key)
    if (!state) {
      state = { injectedIds: new Set(), injectedTexts: new Set() }
      this.memoryInjectionStates.set(key, state)
      // 会话很多时只保留最近 100 个；旧会话再次进入会重新注入一次，不影响正确性。
      while (this.memoryInjectionStates.size > 100) {
        this.memoryInjectionStates.delete(this.memoryInjectionStates.keys().next().value)
      }
    }
    return state
  }

export function recordMemoryInjection(sessionId, mode, items, chars, project) {
    const at = Date.now()
    this.memoryInjectionTraces.push({
      sessionId: sessionId || project?.root || 'global',
      mode,
      ids: items.map(item => item.id).filter(Boolean),
      chars,
      at,
    })
    if (this.memoryInjectionTraces.length > MEMORY_INJECT_TRACE_MAX) {
      this.memoryInjectionTraces.splice(0, this.memoryInjectionTraces.length - MEMORY_INJECT_TRACE_MAX)
    }
    // 按原对象区分范围，避免不同存储的相同 id 串账。只汇报实际拼入上下文的条目。
    const projectIds = [], globalIds = []
    for (const item of items) {
      if (!item.id) continue
      const ids = project?.items.includes(item) ? projectIds : globalIds
      ids.push(item.id)
    }
    this.broadcast({ type: 'memory-injection', sessionId, root: project?.root ?? null, projectIds, globalIds, at })
  }

  /**
   * 只在这一轮的第一步注入一次；工具续跑不重复塞同一段记忆。
   * 首轮给稳定约束（最多 5 条/1500 字）；同一会话后续轮只补当前问题相关、
   * 尚未注入过的增量（最多 3 条/800 字），避免规则每轮重复占窗口。
   * 返回新的 pre-step 决策，不修改宿主传入的数组。
   */
export function injectMemoryContext({ agent, messages, step }, decision, extraTerms = []) {
    if (step !== 1 || !decision || decision.kind !== 'enter' || !decision.messages.length) return decision
    const merged = this.memoryItemsFor(agent)
    if (!merged.items.length) return decision
    const context = { ...merged.global, ...merged.project, items: merged.items }
    const sessionId = String(agent?.session?.id || agent?.session?.header?.id || '')
    const state = this.memoryInjectionState(
      sessionId || (context.root ? `root:${context.root}` : 'global'),
    )
    const initial = state.injectedIds.size === 0
    const lastUser = [...messages].reverse().find(message => message?.role === 'user')
    const selected = selectMemoryContext(context, memoryMessageText(lastUser), Date.now(), extraTerms, {
      excludeIds: state.injectedIds,
      excludeTexts: state.injectedTexts,
      limit: initial ? MEMORY_INJECT_MAX_ITEMS : MEMORY_INJECT_FOLLOWUP_MAX_ITEMS,
      relatedOnly: !initial,
    })
    const formatted = formatMemoryContextWithUsed(
      selected,
      initial ? MEMORY_INJECT_MAX_CHARS : MEMORY_INJECT_FOLLOWUP_MAX_CHARS,
    )
    const text = formatted.text
    if (!text) return decision
    // 只有真正写进 text 的条目才算注入过；selected 里被预算截掉的
    // 不能记，否则后续轮会漏补、trace 也会把没给模型看的内容记成已注入。
    for (const item of formatted.usedItems) {
      if (item.id) state.injectedIds.add(item.id)
      const key = memoryTextKey(item.text)
      if (key) state.injectedTexts.add(key)
    }
    this.recordMemoryInjection(
      sessionId,
      initial ? 'initial' : 'followup',
      formatted.usedItems,
      text.length,
      merged.project,
    )

    // 这里不依赖 @deepseek-ai/dsh-llm 的 createUserMessage：插件包没有声明
    // 依赖，独立安装时不一定能解析到宿主包。字段与 UserMessage 对齐即可。
    const message = {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'project-memory', form: 'context' },
    }
    const lastClaimedIndex = decision.messages.findLastIndex(message => messages.includes(message))
    const at = lastClaimedIndex >= 0 ? lastClaimedIndex + 1 : decision.messages.length
    return { ...decision, messages: decision.messages.toSpliced(at, 0, message) }
  }

  /**
   * 运行提示：告诉模型启动/运行/预览项目要走工作台的「启动」能力，而不是自己在后台
   * 起进程。为什么需要：DSH 会话里的模型习惯自己 `npm run dev` / `java -jar` 拉起进程，
   * 这些进程脱离工作台的端口探活、日志、预览与停止管理，用户在工作台上既看不到也停不掉，
   * 造成「明明起来了工作台却显示没运行」的错觉。
   *
   * 门禁：只在当前项目已推过快照（即本项目确实在 person-workbench 里打开、由工作台管理）
   * 时注入；普通 DSH 会话（无快照）不打扰。每个项目根只注入一次，避免每轮重复占窗口；
   * 用按根去重的一次性标记，避免同一项目反复进入会话时重复注入。
   *
   * 用词刻意「软化」：模型遇到真需要看报错/跑一次性命令时仍可用 shell，只是不要用它来
   * 长期占用端口地启动服务；否则会和排障经验冲突。
   */
  export function injectLaunchHint({ agent, step }, decision) {
    if (step !== 1 || !decision || decision.kind !== 'enter' || !decision.messages.length) return decision
    // 只对工作台管理的项目注入：memoryContextFor 用 cwd 最长前缀匹配已推快照的根。
    const context = this.memoryContextFor(agent)
    if (!context) return decision
    // 按项目根一次性标记；集中放 Map 并限制大小，避免进程长期运行后无限增长。
    if (this.launchHintedRoots.has(context.root)) return decision
    this.launchHintedRoots.set(context.root, Date.now())
    while (this.launchHintedRoots.size > 100) {
      this.launchHintedRoots.delete(this.launchHintedRoots.keys().next().value)
    }

    // 字段与 UserMessage 对齐（不引宿主包；见 injectMemoryContext 的说明）。
    const text = [
      '【工作台运行提示】当前项目由 person-workbench 的「开发工作台」管理。',
      '启动/运行/预览项目请使用工作台「启动」按钮（或它背后的 /server action=start），由工作台管理进程的端口探活、日志与停止；',
      '不要自己在后台用 npm run dev / pnpm dev / java -jar / python 等命令常驻拉起项目——那样进程不受工作台管理，面板看不到、也停不掉。',
      '需要看真实报错时，仍可用 shell 短时跑一次性命令（如安装依赖、单元测试），但常驻服务交给工作台启动。',
    ].join('\n')
    const message = {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'workbench-launch-hint', form: 'context' },
    }
    const lastClaimedIndex = decision.messages.findLastIndex(message => decision.messages.includes(message))
    const at = lastClaimedIndex >= 0 ? lastClaimedIndex + 1 : decision.messages.length
    return { ...decision, messages: decision.messages.toSpliced(at, 0, message) }
  }

  /**
   * 注入前先做一次语义扩展：查询和记忆字面不一致时（“装包命令” vs
   * “项目用 pnpm，不要 npm install”）也能召回。记忆少于阈值时不调用模型，
   * 保持小项目零额外延迟；模型失败/超时直接走原来的字面注入。
   */
export async function injectMemoryContextSemantic(payload, decision) {
    const { agent, messages, step } = payload
    if (step !== 1 || !decision || decision.kind !== 'enter' || !decision.messages.length) return decision
    const merged = this.memoryItemsFor(agent)
    if (!merged.items.length || merged.items.length < MEMORY_SEMANTIC_MIN_ITEMS) {
      return this.injectMemoryContext(payload, decision)
    }
    const lastUser = [...messages].reverse().find(message => message?.role === 'user')
    const query = memoryMessageText(lastUser)
    if (query.length < 4) return this.injectMemoryContext(payload, decision)
    const extraTerms = await expandMemoryQuery(this.ctx, query)
    return this.injectMemoryContext(payload, decision, extraTerms)
  }

  /**
   * 从开发记录节点开启的会话：主进程在创建会话后把「节点目标 + 最近进展 + 未完成事项」
   * 预置到 recordContexts，这里在首轮注入一次。
   *
   * 为什么放在 pre-step 而不是直接改 user/message：用户还没输入第一条消息，
   * 预置内容只能作为上下文消息进入模型，不能伪装成用户的指令；同时只注入一次，
   * 后续轮不再重复占用窗口。异常一律原样返回 decision，不影响正常对话。
   */
export function injectRecordContext({ agent, step }, decision) {
    if (step !== 1 || !decision || decision.kind !== 'enter' || !decision.messages.length) return decision
    const sessionId = String(agent?.session?.id || agent?.session?.header?.id || '').replace(/^session-/, '')
    if (!sessionId || !this.recordContexts) return decision
    const entry = this.recordContexts.get(sessionId)
    if (!entry) return decision
    // 无论是否过期都只尝试一次，避免下一轮又命中。
    this.recordContexts.delete(sessionId)
    if (Date.now() - entry.at > 30 * 60 * 1000) return decision
    const message = {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: entry.text }],
      source: { kind: 'development-record', form: 'context' },
    }
    const lastClaimedIndex = decision.messages.findLastIndex(message => decision.messages.includes(message))
    const at = lastClaimedIndex >= 0 ? lastClaimedIndex + 1 : decision.messages.length
    return { ...decision, messages: decision.messages.toSpliced(at, 0, message) }
  }

  /** 主进程在打开节点会话后调用；只保留最近 60 条，旧的自然淘汰。 */
export function setRecordContext(sessionId, text) {
    const id = String(sessionId || '').replace(/^session-/, '')
    const value = typeof text === 'string' ? text.trim() : ''
    if (!id || !value) return false
    if (!this.recordContexts) this.recordContexts = new Map()
    this.recordContexts.delete(id)
    this.recordContexts.set(id, { text: value.slice(0, 6000), at: Date.now() })
    while (this.recordContexts.size > 60) {
      this.recordContexts.delete(this.recordContexts.keys().next().value)
    }
    return true
  }

// 会话事件不是广播在应用根 ctx 上：dsh-session 用「会话仓库自己的 ctx + 会话作用域载体」
  // 派发 'session/event'，只在同一作用域链（或未打标签的监听者）上才会被投递。
  // 实测在本插件根 ctx 上注册监听能注册成功但收不到任何事件，所以优先挂到 sessions 服务的 ctx 上。
  export function storeEventCtx() {
    const ctx = this.ctx
    this.hostListen.target = 'root'
    try {
      const store = ctx.get && ctx.get('sessions')
      if (store && store.ctx && typeof store.ctx.on === 'function') {
        this.hostListen.target = 'store'
        return store.ctx
      }
    } catch {
      /* 取不到服务时退回根 ctx，至少不影响其它监听 */
    }
    return ctx
  }

  export function subscribeHostEvents() {
    const ctx = this.ctx
    const listen = (name, handler, target = ctx) => {
      try {
        const stop = target.on(name, handler)
        if (typeof stop === 'function') this.disposers.push(stop)
        this.hostListen.failed = this.hostListen.failed.filter((item) => item !== name)
        this.hostListen.ok += 1
      } catch (error) {
        // 事件名属于宿主可选契约：这个版本没有就跳过，不影响其它功能。
        this.hostListen.failed.push(name)
        if (name === 'session/event') this.hostListen.error = String(error && error.message ? error.message : error)
      }
    }

    listen('session/event', (session, event) => {
      try {
        // 会话内容变化后标题/摘要缓存立即失效，避免冷会话复用旧摘要。
        const rawId = session && typeof session === 'object'
          ? String(session.id || (session.header && session.header.id) || '')
          : String(session || '')
        const bare = rawId.replace(/^session-/, '')
        if (bare) {
          this.sessionCache?.invalidate(rawId)
          this.sessionCache?.invalidate(bare)
          this.sessionCache?.invalidate(`session-${bare}`)
        }
        this.ingestSessionEvent(session, event)
      } catch {
        /* 活动流是旁路功能，解析失败不能影响会话本身 */
      }
    }, this.storeEventCtx())

    // 项目记忆注入点：官方 agent-instructions 也用同一 waterfall。
    // 失败时原样返回决策，记忆不能阻断正常对话。
    listen('agent/pre-step', async (payload, next) => {
      const decision = await next()
      try {
        return await this.injectMemoryContextSemantic(payload, decision)
      } catch {
        return decision
      }
    })

    // 开发记录续接：只在从节点开启的会话首轮命中一次，排在记忆之后、运行提示之前。
    listen('agent/pre-step', async (payload, next) => {
      const decision = await next()
      try {
        return this.injectRecordContext(payload, decision)
      } catch {
        return decision
      }
    })

    // 运行提示注入点：复用同一 waterfall，但排在记忆之后、且仅在工作台管理的项目里生效。
    // 默认开启，可在配置里用 launchHint:false 关闭（例如想完全交还给模型自己启动时）。
    // 失败时同样原样返回决策，提示不能阻断对话。
    listen('agent/pre-step', async (payload, next) => {
      const decision = await next()
      if (this.launchHintEnabled === false) return decision
      try {
        return this.injectLaunchHint(payload, decision)
      } catch {
        return decision
      }
    })

    listen('subagent/start', (info) => {
      const label = describePayload(info, ['label', 'description', 'name', 'task']) || '子 agent'
      this.pushActivity({ kind: 'subagent', title: `子 agent 启动：${clip(label, 120)}`, detail: describePayload(info, ['prompt', 'provider']) })
    })
    listen('subagent/end', (info) => {
      const label = describePayload(info, ['label', 'name']) || '子 agent'
      const reason = describePayload(info, ['stopReason', 'reason'])
      this.pushActivity({ kind: 'subagent', title: `子 agent 结束：${clip(label, 120)}`, detail: reason })
    })

    for (const name of ['workflow/start', 'workflow/phase', 'workflow/end']) {
      listen(name, (payload) => {
        this.pushActivity({
          kind: 'workflow',
          title: `编排事件：${name}`,
          detail: describePayload(payload, ['title', 'name', 'message', 'label', 'phase']) || clip(safeJson(payload), 300),
        })
      })
    }

    listen('api-session/status', (sessionId, running) => {
      const cwd = this.findSession(sessionId)?.header?.cwd
      this.broadcast({ type: 'session', sessionId: String(sessionId || ''), running: Boolean(running), cwd })
    })
  }

  /**
   * 把一条会话事件映射成过程流条目。
   *
   * 实时采集与历史回放共用这一份映射：activity 只活在宿主内存里，重开旧会话时
   * 要能从 session.snapshotEvents() 还原出同样的形状，两边各写一套迟早会漂。
   * 返回 null 表示这条事件不该进过程流。
   */
export function activityForEvent(sessionId, event, keepChanges) {
    if (!event || typeof event !== 'object' || !event.type) return null
    const data = event.data && typeof event.data === 'object' ? event.data : {}
    const srcSeq = Number(event.seq) || 0
    const at = eventTime(event)

    if (event.type === 'tool/call') {
      const name = str(data.name) || 'tool'
      const args = str(data.arguments)
      return {
        kind: 'tool',
        sessionId,
        srcSeq,
        at,
        title: name,
        detail: previewArgs(args),
        // 工具调用不挂 files：以前只读工具（read_image/read）也被算成改动，
        // 现在只认宿主的 workspace/changes 汇总，工具行只展示调用本身。
      }
    }

    if (event.type === 'user/message') {
      // 用户消息也放进过程流：工作台切走时也能看到「这句话是让做什么的」。
      // 原始事件和 /user-messages 共用同一个提取函数，历史补录与实时采集不会出现两种形状。
      const detail = clip(userMessageText(data), 8000)
      if (!detail) return null
      return { kind: 'user', sessionId, srcSeq, at, title: '你', detail }
    }

    if (event.type === 'assistant/message') {
      // 回复正文属于对话视图；过程流只留推理，不然几千字的回答会把工具和改动挤出视口。
      const message = data.message && typeof data.message === 'object' ? data.message : {}
      const blocks = Array.isArray(message.content) ? message.content : []
      const reasoning = blocks
        .filter((block) => block && block.type === 'reasoning')
        .map((block) => str(block.text))
        .join('\n')
        .trim()
      if (!reasoning) return null
      return { kind: 'thinking', sessionId, srcSeq, at, title: '思考', detail: clip(reasoning, 1200) }
    }

    if (event.type === 'tool/result') {
      const error = data.error && typeof data.error === 'object' ? data.error : null
      if (!error) return null
      return {
        kind: 'error',
        sessionId,
        srcSeq,
        at,
        title: str(error.name) || '工具失败',
        detail: str(error.reason) || str(error.code),
      }
    }

    if (event.type === 'workspace/changes') {
      const changes = this.ctx.get('workspaceChanges')
      const summary =
        changes && typeof changes.summary === 'function' ? changes.summary(sessionId, event.seq) : undefined
      const allFiles = summary && Array.isArray(summary.files) ? summary.files : []
      if (!allFiles.length) return null
      if (keepChanges) {
        // 留存一份「这次改动快照」：/diag 要能说清哪些改动还拿得到逐行差异。
        // 历史回放不重放它：旧快照会把最近 50 个名额挤掉，而旧会话的差异照样能按 seq 去宿主取。
        const key = `${sessionId}:${event.seq}`
        this.changeSets.set(key, { sessionId, seq: event.seq, files: allFiles.map((file) => file.display || file.path) })
        // 只留最近 50 个快照，避免长时间开发把内存吃满。
        if (this.changeSets.size > 50) {
          const oldest = this.changeSets.keys().next().value
          if (oldest !== undefined) this.changeSets.delete(oldest)
        }
      }
      // 卡片要能展开完整列表；宿主已按自己的上限截过，这里只防极端情况撑爆活动流。
      const files = allFiles.slice(0, 200)
      return {
        kind: 'files',
        sessionId,
        srcSeq,
        // /diff 按事件 seq 取差异，和活动流的展示序号不是一回事。
        seq: event.seq,
        at,
        title: `${summary.total || allFiles.length} 个文件有改动`,
        detail: allFiles
          .map((file) => `${file.display || file.path}  +${file.added || 0}/-${file.deleted || 0}`)
          .join('\n'),
        files: files.map((file, index) => ({
          // index 就是它在 summary.files 里的位置，/diff 用它定位。
          index,
          path: file.path || file.display || '',
          display: file.display || file.path || '',
          added: file.added || 0,
          deleted: file.deleted || 0,
        })),
        total: summary.total || allFiles.length,
        added: summary.added || 0,
        deleted: summary.deleted || 0,
        turn: summary.turn,
      }
    }

    return null
  }

  /**
   * 历史回放：会话日志是持久的，activity ring 不是。
   * 从后往前扫到够 limit 条就停，长会话不必每次全量解析。
   */
export function timelineFromSession(session, limit) {
    const sessionId = session && session.id ? String(session.id) : ''
    let events = []
    try {
      events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
    } catch {
      events = []
    }
    const items = []
    for (let index = events.length - 1; index >= 0 && items.length < limit; index -= 1) {
      const item = this.activityForEvent(sessionId, events[index], false)
      if (item) items.push(item)
    }
    return items.reverse()
  }

  /** 会话 id 在宿主里可能带 / 不带 `session-` 前缀，两个写法都试。 */
export function findSession(requested) {
    const sessions = this.ctx.get?.('sessions')
    if (!sessions || typeof sessions.get !== 'function') return null
    const bare = String(requested || '').replace(/^session-/, '')
    return sessions.get(requested) || sessions.get(`session-${bare}`) || sessions.get(bare) || null
  }

/** 会话最初的工作区根：sessionRoots 里可能按带/不带前缀两种 key 存。 */
export function sessionRootFor(session, sessionId) {
    const bare = String(sessionId || '').replace(/^session-/, '')
    for (const key of [sessionId, bare, `session-${bare}`]) {
      if (!key) continue
      const root = this.sessionRoots.get(key)
      if (typeof root === 'string' && root) return root
    }
    const direct = session?.cwd || session?.session?.header?.cwd || session?.header?.cwd
    return typeof direct === 'string' ? direct : ''
  }

export function ingestSessionEvent(session, event) {
    if (!event || typeof event !== 'object' || !event.type) return
    // 同一事件可能同时从根 ctx 与会话仓库 ctx 各投递一次（订阅做了兜底），按 会话+seq 去重，
    // 否则过程流会重影、编辑流会重复出卡。
    const sessionId = session && session.id ? String(session.id) : ''
    const seqKey = `${sessionId}:${Number(event.seq) || 0}`
    if (!this.seenEvents) this.seenEvents = new Set()
    if (this.seenEvents.has(seqKey)) return
    if (this.seenEvents.size > 4000) this.seenEvents.clear()
    this.seenEvents.add(seqKey)

    if (sessionId && /^(user\/message|assistant\/message|turn\/start|turn\/end|tool\/call|workspace\/changes)$/.test(event.type)) {
      // 带上根目录与 subagent 标记：主进程只有知道会话属于哪个已登记项目，
      // 才能把普通项目会话自动挂到开发记录主线；子 agent 不进记录。
      const subagent = Boolean(session && (
        session.origin === 'subagent' ||
        session.parentSession ||
        session.header?.origin === 'subagent' ||
        session.header?.parentSession
      ))
      this.broadcast({
        type: 'development-record',
        sessionId,
        root: this.sessionRootFor(session, sessionId),
        subagent,
      })
    }

    this.eventTypes.set(event.type, (this.eventTypes.get(event.type) || 0) + 1)
    if (sessionId) this.activeSessionId = sessionId

    // 代码编辑流和活动流并行采集：活动流是给人看过程，编辑流是给面板看具体改了哪几行。
    this.ingestCodeEdit(session, event)

    const item = this.activityForEvent(sessionId, event, true)
    if (item) {
      if (event.type === 'user/message') {
        // 同一条消息可能被宿主重复推一次；只和最近几条比，既去重又不误伤用户复述同一句话。
        const duplicate = this.activity
          .slice(-6)
          .some((prev) => prev && prev.kind === 'user' && prev.sessionId === sessionId && prev.detail === item.detail)
        if (!duplicate) this.pushActivity(item)
        if (!duplicate) this.maybeDesignFromUserMessage(session, item.detail)
      } else {
        this.pushActivity(item)
      }
    }

    // 会话「正在跑」的状态：turn/start 开始一轮，turn/end 结束一轮。
    // 发布块的 Git 按钮（提交/推送/拉取）是把指令交给 AI、AI 真正干活要走一整轮，
    // 所以按钮的「进行中」必须挂在这条会话状态上——只在 sendToAgent 返回时清掉会
    // 让按钮在 AI 还在跑时提前恢复可点，用户就会以为没反应、重复点（见 M-009 反馈）。
    if (event.type === 'turn/start') {
      this.broadcast({ type: 'session', sessionId, running: true, cwd: session?.header?.cwd })
    } else if (event.type === 'turn/end') {
      // 失败/取消也算结束：reason.kind 可能是 completed/error/cancel，一律回到空闲。
      this.broadcast({ type: 'session', sessionId, running: false, cwd: session?.header?.cwd })
    }
  }

  /**
   * 关键词兜底：模型没调 design_open 时，用户明确说“设计一版/画个界面/出个原型”
   * 也把设计画布打开。只认较具体的短语，单独一个“设计”不触发，避免把
   * “设计模式/重新设计接口”这类开发讨论也切走；30 秒内同一会话最多一次。
   */
  export function maybeDesignFromUserMessage(session, text) {
    const message = String(text || '').trim()
    if (!message || message.length > 2000) return
    if (!/(设计工作台|设计稿|设计一下|设计一版|出一版设计|画一下|画个界面|UI\s*设计|界面设计|原型图|落地页|海报)/i.test(message)) return
    if (typeof this.broadcastDesignOpen !== 'function') return
    const sessionId = session && session.id ? String(session.id) : ''
    const root =
      (session && typeof session.cwd === 'string' && session.cwd) ||
      (this.sessionRoots instanceof Map ? this.sessionRoots.get(sessionId) : '') ||
      ''
    if (!root) return
    // 只有设计会话里的设计讨论才自动打开画布；开发会话中的设计关键词交给模型显式
    // 调用 design_open（并先确认归属），避免用最近开发根目录建项目或抢走前台。
    const context = resolveWorkbenchContext(root, this.workbenchRegistry)
    if (!context || context.workbench !== 'design') return
    if (!(this.designSignals instanceof Map)) this.designSignals = new Map()
    const now = Date.now()
    const last = this.designSignals.get(sessionId) || 0
    if (now - last < 30000) return
    this.designSignals.set(sessionId, now)
    void this.broadcastDesignOpen(root, 'keyword').catch(() => undefined)
  }

  // ------------------------------------------------------------ SSE

export function addStream(res) {
    this.streams.add(res)
    this.ensureKeepalive()
    // 首帧带一份完整状态（含探测结果）。探测要读盘，所以这里是异步的：
    // 先挂上连接再补推送，慢一点也不会把 SSE 握手卡住。
    void this.snapshot()
      .then((state) => {
        try {
          res.write(`data: ${JSON.stringify({ type: 'hello', state })}\n\n`)
        } catch {
          this.streams.delete(res)
        }
      })
      .catch(() => {
        this.streams.delete(res)
      })
  }

export function removeStream(res) {
    this.streams.delete(res)
  }

export function ensureKeepalive() {
    if (this.keepalive) return
    // 心跳让中间层不会把长连接当成空闲连接掐掉；25 秒远小于任何常见代理超时。
    this.keepalive = setInterval(() => {
      for (const res of this.streams) {
        try {
          res.write(': ping\n\n')
        } catch {
          this.streams.delete(res)
        }
      }
      if (this.streams.size === 0 && this.keepalive) {
        clearInterval(this.keepalive)
        this.keepalive = null
      }
    }, 25000)
  }

export function broadcast(payload) {
    if (this.streams.size === 0) return
    const frame = `data: ${JSON.stringify(payload)}\n\n`
    for (const res of this.streams) {
      try {
        res.write(frame)
      } catch {
        this.streams.delete(res)
      }
    }
  }

  /**
   * 完整状态：持久字段 + 每个工作区的实时探测结果。
   *
   * 探测结果不落盘：文件夹里的 package.json、git 分支随时会变，
   * 存下来只会让界面显示上一次的事实。每次都现读，慢一点但永远是真的。
   */

export const eventsMethods = { pushActivity, readActivity, setMemoryContext, memoryContextFor, memoryItemsFor, searchMemory, memoryInjectionState, recordMemoryInjection, injectMemoryContext, injectMemoryContextSemantic, injectLaunchHint, injectRecordContext, setRecordContext, subscribeHostEvents, storeEventCtx, activityForEvent, timelineFromSession, findSession, sessionRootFor, ingestSessionEvent, maybeDesignFromUserMessage, addStream, removeStream, ensureKeepalive, broadcast }
