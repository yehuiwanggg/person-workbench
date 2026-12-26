// 桥插件的最小内核：只碰 DSH 的公开服务，不复制会话/审批状态。
//
// 这一版刻意只做三件事：
//   1. 列出可见会话；
//   2. 读一条会话的 message-aligned 时间线；
//   3. 在 bridge 模式下接管审批，按单一归属状态机等待决定。
// 项目/工作区、发消息、权限切换、模型切换、消息里的图片留给下一刀，避免把
// 一个还没验证的协议一次写死。

import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { AttentionQueue } from './attention.js'
import { VERSION } from './version.js'
import {
  WorkbenchProxy,
  compactWorkbenchState,
  readWorkbenchLogs,
  readWorkbenchState,
  runWorkbenchAction,
} from './workbench-proxy.js'
import { ScheduleStore, computeNextRun } from './schedules.js'

const DEFAULT_TIMEOUT_MS = 15_000
const REQUEST_TIMEOUT_MS = 8_000
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
// 手机端直接把截图显示在回复下方：限制单张大小，避免一次时间线响应把中继打满。
const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_MARKDOWN_IMAGES_PER_MESSAGE = 12
const INLINE_IMAGE_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
])
const MARKDOWN_IMAGE_RE = /!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+["'][^"']*["'])?\s*\)/g
const MODES = new Set(['passthrough', 'bridge'])
const MAX_DIFF_LINES = 4_000

/** 文件对比可能很长：只保留前 4000 行 hunk 正文，并标记被截断。 */
function compactDiff(diff, maxLines = MAX_DIFF_LINES) {
  if (!diff || typeof diff !== 'object' || diff.kind !== 'text') return diff
  let remaining = maxLines
  let truncated = false
  const hunks = []
  for (const hunk of Array.isArray(diff.hunks) ? diff.hunks : []) {
    if (remaining <= 0) {
      truncated = true
      break
    }
    const lines = Array.isArray(hunk.lines) ? hunk.lines : []
    const kept = lines.slice(0, remaining)
    if (kept.length < lines.length) truncated = true
    remaining -= kept.length
    hunks.push({ ...hunk, lines: kept })
  }
  return { ...diff, hunks, ...(truncated ? { truncated: true } : {}) }
}
// 会话列表补 lastReplyAt 时的尾部事件窗口：一个 turn 的 user/assistant/tool 事件
// 远少于 20 条，够覆盖最近一轮且不会把整条时间线拖回来。
const REPLY_PROBE_MAX_MESSAGES = 20
const REPLY_PROBE_TIMEOUT_MS = 10_000
// 单次 listSessions 最多补算多少个会话，避免列表接口被打成几十次 events 往返。
const MAX_REPLY_PROBES = 40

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
  let hasFileLabel = false
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
      if (/(^|\n)\[文件\] /.test(block.text)) hasFileLabel = true
    } else if (block.type === 'image') {
      parts.push('[图片]')
    } else if (block.type === 'file') {
      // 文件消息通常带一段「[文件] 名称」文本；有这段时不再追加裸 [文件]，
      // 避免手机时间线在刷新后出现重复的附件行。
      if (!hasFileLabel) {
        const name = typeof block.name === 'string' && block.name.trim() !== ''
          ? `[文件] ${block.name.trim()}`
          : '[文件]'
        parts.push(name)
        hasFileLabel = true
      }
    }
  }
  return parts.join('\n')
}

/** 图片块数量（包含没有可渲染引用的占位图块，供旧占位文案使用）。 */
function imageCount(content) {
  if (!Array.isArray(content)) return 0
  return content.filter((block) => block && typeof block === 'object' && block.type === 'image').length
}

/** 归一化一张图片引用；attachmentId 缺失时直接跳过。 */
function imageRefsOf(content) {
  if (!Array.isArray(content)) return []
  const refs = []
  for (const block of content) {
    if (!block || typeof block !== 'object' || block.type !== 'image') continue
    const attachment = block.attachment && typeof block.attachment === 'object' ? block.attachment : null
    const attachmentId = attachment && typeof attachment.attachmentId === 'string' ? attachment.attachmentId : ''
    if (attachmentId === '') continue
    const ref = {
      attachmentId,
      mediaType: typeof attachment.mediaType === 'string' ? attachment.mediaType : 'image/png',
      // 读取时 DSH 会校验 bytes/宽高，丢字段会被判定为附件损坏（ATTACHMENT_CORRUPT）。
      ...(Number.isFinite(attachment.bytes) ? { bytes: attachment.bytes } : {}),
      ...(Number.isFinite(attachment.width) ? { width: attachment.width } : {}),
      ...(Number.isFinite(attachment.height) ? { height: attachment.height } : {}),
      ...(typeof attachment.name === 'string' && attachment.name !== '' ? { name: attachment.name } : {}),
    }
    imageRefCache.set(attachmentId, ref)
    refs.push(ref)
  }
  return refs
}

/** 时间线正文里的图片引用缓存：App 请求图片字节时按 attachmentId 找回完整引用。 */
const imageRefCache = new Map()

/** 目标是否位于 root 目录内部（不把 root 本身当文件，也不允许 .. 越界）。 */
function isWithinDirectory(root, candidate) {
  const rel = relative(root, candidate)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * 解析 Markdown 图片目标。仅接受会话工作区内的本地图片：
 * 绝对路径与相对路径都先归一化，再同时做词法边界、realpath 边界、文件大小和扩展名校验。
 * 返回 null 时不转换成图片引用，原文保留，避免把工作区外路径暴露给手机端。
 */
function resolveWorkspaceImageFile(rawPath, cwd) {
  let value = rawPath.trim()
  if (value === '') return null
  try {
    value = decodeURIComponent(value)
  } catch {
    // 保留原文再交给路径校验；非法转义最终会因为文件不存在而失败。
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) return null
  // URL / data / file 等非本地路径；Windows 盘符（C:/、C:\）除外。
  if (!/^[A-Za-z]:[\\/]/.test(value) && !value.startsWith('\\\\') && /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) {
    return null
  }
  const root = resolve(cwd)
  const candidate = isAbsolute(value) ? resolve(value) : resolve(root, value)
  if (!isWithinDirectory(root, candidate)) return null
  let realRoot
  let realPath
  let info
  try {
    realRoot = realpathSync(root)
    realPath = realpathSync(candidate)
    info = statSync(realPath)
  } catch {
    return null
  }
  if (!isWithinDirectory(realRoot, realPath) || !info.isFile() || info.size <= 0 || info.size > MAX_INLINE_IMAGE_BYTES) {
    return null
  }
  const mediaType = INLINE_IMAGE_TYPES.get(extname(realPath).toLowerCase())
  if (!mediaType) return null
  return { path: realPath, mediaType, name: basename(realPath) }
}

function registerWorkspaceImageRef(rawPath, sessionId, cwd) {
  const resolved = resolveWorkspaceImageFile(rawPath, cwd)
  if (resolved === null) return null
  const digest = createHash('sha256').update(`${sessionId}\u0000${resolved.path}`).digest('hex').slice(0, 24)
  const attachmentId = `file-${digest}`
  imageRefCache.set(attachmentId, {
    source: 'file',
    sessionId,
    cwd: resolve(cwd),
    path: resolved.path,
    mediaType: resolved.mediaType,
    name: resolved.name,
  })
  return { attachmentId, mediaType: resolved.mediaType, name: resolved.name }
}

/**
 * 把 assistant 正文里的工作区图片语法转成 imageRefs，并移除对应 Markdown 片段。
 * 代码围栏内的示例不处理；无法安全转换的路径原样保留，避免静默丢内容。
 */
function extractWorkspaceMarkdownImages(text, sessionId, cwd) {
  if (typeof text !== 'string' || !text.includes('![') || !sessionId || !cwd) return { text, refs: [] }
  const lines = text.split('\n')
  const refs = []
  const seen = new Set()
  let inFence = false
  let changed = false
  const cleaned = lines.map((line) => {
    const trimmed = line.trim()
    if (trimmed.startsWith('```')) {
      inFence = !inFence
      return line
    }
    if (inFence || !line.includes('![')) return line
    const pattern = new RegExp(MARKDOWN_IMAGE_RE.source, 'g')
    return line.replace(pattern, (match, anglePath, plainPath) => {
      if (refs.length >= MAX_MARKDOWN_IMAGES_PER_MESSAGE) return match
      const rawPath = String(anglePath ?? plainPath ?? '').trim()
      if (rawPath === '') return match
      const ref = registerWorkspaceImageRef(rawPath, sessionId, cwd)
      if (ref === null) return match
      if (!seen.has(ref.attachmentId)) {
        seen.add(ref.attachmentId)
        refs.push(ref)
      }
      changed = true
      return ''
    })
  })
  if (!changed) return { text, refs: [] }
  const stripped = cleaned.join('\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return { text: stripped, refs }
}

/** 工具结果/思考正文截断：手机上展开再长也没意义，还占内存和流量。 */
function truncateText(text, limit) {
  if (typeof text !== 'string') return ''
  return text.length > limit ? `${text.slice(0, limit)}\n…（已截断）` : text
}

/** 推理块可能带 `<signature>` 包裹；时间线只展示签名之外的可读正文。 */
function reasoningText(text) {
  if (typeof text !== 'string' || text.trim() === '') return ''
  let value = text.trim()
  if (value.startsWith('<')) {
    const close = value.indexOf('</signature>')
    if (close >= 0) value = value.slice(close + '</signature>'.length)
    const open = value.indexOf('<signature>')
    if (open >= 0) value = value.slice(0, open)
  }
  return value.trim()
}

function reasoningOf(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'reasoning') {
      const text = reasoningText(block.text)
      if (text !== '') parts.push(text)
    }
  }
  return parts.join('\n\n')
}

// tool/result 事件只带 callId，不带 name；用调用事件记一下，手机端才能显示「完成 bash」。
const toolNamesByCallId = new Map()

function rememberToolName(callId, name) {
  if (callId === '' || name === '') return
  toolNamesByCallId.set(callId, name)
  if (toolNamesByCallId.size > 2000) {
    const oldest = toolNamesByCallId.keys().next().value
    if (typeof oldest === 'string') toolNamesByCallId.delete(oldest)
  }
}

function badRequest(message, code = 'bad_request') {
  const error = new Error(message)
  error.code = code
  return error
}

function normalizePromptContent(raw) {
  if (!Array.isArray(raw) || raw.length === 0) throw badRequest('content 必须是非空数组')
  const content = []
  for (const part of raw) {
    if (part === null || typeof part !== 'object') throw badRequest('content 每项必须是对象')
    if (part.type === 'text' && typeof part.text === 'string' && part.text !== '') {
      content.push({ type: 'text', text: part.text })
      continue
    }
    // 文件先走网关的 attachments 接口换成 receipt，prompt 里只携带 receiptId；
    // 绝不把 base64 留在这层，prompt 请求体必须保持轻量。
    if (part.type === 'file' && typeof part.receiptId === 'string' && part.receiptId !== '') {
      content.push({ type: 'file', receiptId: part.receiptId })
      continue
    }
    // 图片上传还没接，先明确拒绝，避免网关误以为已经支持。
    if (part.type === 'image') {
      throw badRequest('当前桥版本还不支持图片，请先发文字或文件', 'attachments_unsupported')
    }
    throw badRequest('content 只支持非空 text 或 file receipt')
  }
  if (content.length === 0) throw badRequest('content 至少有一段文字或文件')
  return content
}

// DSH 会把工作区说明、技能目录、Hindsight 提示和计时器作为 user/message 注入。
// 这些是宿主内务，不该出现在手机时间线里，否则用户会看到整屏英文说明。
function isHostInjectedUserText(text) {
  const value = text.trimStart()
  return (
    value.startsWith('<system-reminder>') ||
    value.startsWith('<hindsight_pages>') ||
    value.startsWith('<hindsight_page_refresh>') ||
    value.startsWith('【工作台运行提示】') ||
    value.startsWith('Time sampled while preparing turn')
  )
}

/** 子代理会话必须带 durable 父地址，普通会话直接用 sessionId。 */
function sessionAddress(sessionId, options = {}) {
  const parentSessionId = typeof options.parentSessionId === 'string' ? options.parentSessionId.trim() : ''
  if (parentSessionId === '') return { kind: 'session', sessionId }
  const mode = options.mode === 'one-shot' || options.mode === 'continuable' ? options.mode : 'unknown'
  return { kind: 'subagent', parentSessionId, childSessionId: sessionId, mode }
}

/**
 * 从 turn/end 的结束原因里提取需要给手机端看的异常。
 * 与桌面端 turn-error 节点口径一致：provider 错误、进程中断、退出登录导致的取消。
 * 用户主动停止、正常结束、max-tokens 等不在这里报错。
 */
function turnEndFailureOf(reason) {
  if (reason === null || typeof reason !== 'object') return null
  if (reason.kind === 'error') {
    const failure = reason.error && typeof reason.error === 'object' ? reason.error : {}
    return {
      message: typeof failure.message === 'string' ? failure.message : '',
      ...(typeof failure.code === 'string' && failure.code !== '' ? { code: failure.code } : {}),
    }
  }
  if (reason.kind === 'interrupted') return { message: '', code: 'INTERRUPTED' }
  if (
    reason.kind === 'aborted'
    && reason.reason
    && typeof reason.reason === 'object'
    && reason.reason.kind === 'hook'
    && reason.reason.reason === 'deepseek-account/signed-out'
  ) {
    return { message: '', code: 'ACCOUNT_SIGNED_OUT' }
  }
  return null
}

function normalizeEvent(event) {
  if (event === null || typeof event !== 'object') return null
  const type = typeof event.type === 'string' ? event.type : 'unknown'
  const data = event.data && typeof event.data === 'object' ? event.data : {}
  const base = { seq: event.seq, time: event.time, type }
  if (type === 'user/message' || type === 'assistant/message') {
    // DSH 的 user/message 事件把内容放在 data.content；assistant/message 事件是
    // {turn,step,message,stream}，正文在 data.message.content。曾经统一读 data.content，
    // 导致手机上所有助手回复都是空白，这里按事件类型取对应字段。
    const content = type === 'assistant/message' ? data.message?.content : data.content
    const text = textOf(content)
    const imageRefs = imageRefsOf(content)
    if (type === 'user/message') {
      // 只有 source.kind === 'user' 才是真人在输入框里发的话。DSH 会把项目记忆、
      // 时间上下文、技能目录、后台任务结果等都以 user/message 注入，桌面端按
      // source 区分显示；桥如果不区分，手机端会把这些内容画成用户气泡，而且
      // 它们还会把「思考/工具」切到错误的一轮里。
      const sourceKind = data.source && typeof data.source === 'object' ? data.source.kind : 'user'
      if (sourceKind !== 'user') return null
      if (isHostInjectedUserText(text)) return null
    }
    const reasoning = type === 'assistant/message' ? reasoningOf(content) : ''
    return {
      ...base,
      kind: type === 'user/message' ? 'user' : 'assistant',
      text,
      images: imageCount(content),
      ...(imageRefs.length > 0 ? { imageRefs } : {}),
      ...(reasoning !== '' ? { reasoning } : {}),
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
  if (type === 'turn/start') {
    return {
      ...base,
      kind: 'status',
      text: '开始处理',
      ...(typeof data.turn === 'number' ? { turn: data.turn } : {}),
    }
  }
  if (type === 'turn/end') {
    const failure = turnEndFailureOf(data.reason)
    if (failure !== null) {
      return {
        ...base,
        kind: 'error',
        status: 'error',
        text: failure.message,
        ...(failure.code !== undefined ? { code: failure.code } : {}),
        ...(typeof data.turn === 'number' ? { turn: data.turn } : {}),
      }
    }
    return {
      ...base,
      kind: 'status',
      text: '本轮结束',
      ...(typeof data.turn === 'number' ? { turn: data.turn } : {}),
    }
  }
  if (type === 'llm/retry') {
    const failure = data.failure && typeof data.failure === 'object' ? data.failure : {}
    const code = typeof failure.code === 'string' && failure.code !== '' ? failure.code : ''
    return {
      ...base,
      kind: 'retry',
      status: 'retry',
      text: typeof failure.message === 'string' ? failure.message : '',
      ...(code !== '' ? { code } : {}),
      ...(typeof data.retry === 'number' ? { retry: data.retry } : {}),
      ...(typeof data.maxRetries === 'number' ? { maxRetries: data.maxRetries } : {}),
      ...(typeof data.turn === 'number' ? { turn: data.turn } : {}),
    }
  }
  if (type === 'tool/call') {
    const callId = String(data.callId ?? '')
    const name = String(data.name || data.toolName || 'tool')
    rememberToolName(callId, name)
    const args = typeof data.arguments === 'string'
      ? data.arguments
      : data.arguments === undefined || data.arguments === null
        ? ''
        : JSON.stringify(data.arguments)
    return {
      ...base,
      kind: 'tool',
      status: 'running',
      text: `调用 ${name}`,
      toolName: name,
      ...(callId !== '' ? { callId } : {}),
      ...(args !== '' ? { arguments: args } : {}),
      ...(typeof data.turn === 'number' ? { turn: data.turn } : {}),
    }
  }
  if (type === 'tool/result') {
    const message = data.message && typeof data.message === 'object' ? data.message : {}
    const callId = String(message.toolCallId ?? data.callId ?? '')
    const name = toolNamesByCallId.get(callId) || String(data.name || data.toolName || 'tool')
    const failed = message.isError === true || (data.error !== undefined && data.error !== null && data.error !== false)
    const content = Array.isArray(message.content) ? message.content : []
    const imageRefs = imageRefsOf(content)
    // 结果正文给 App 的步骤卡展开用；过长截断，避免时间线变大。
    const result = truncateText(textOf(content), 4_000)
    return {
      ...base,
      kind: 'tool',
      status: failed ? 'error' : 'ok',
      text: `${failed ? '失败' : '完成'} ${name}`,
      toolName: name,
      ...(callId !== '' ? { callId } : {}),
      ...(result !== '' ? { result } : {}),
      images: imageCount(content),
      ...(imageRefs.length > 0 ? { imageRefs } : {}),
      ...(typeof data.turn === 'number' ? { turn: data.turn } : {}),
    }
  }
  if (type === 'workspace/changes') {
    return {
      ...base,
      kind: 'changes',
      text: '文件改动',
      ...(typeof data.turn === 'number' ? { turn: data.turn } : {}),
    }
  }
  if (type === 'tool/start' || type === 'tool/end') {
    const name = String(data.toolName || data.name || 'tool')
    const callId = String(data.callId ?? '')
    if (type === 'tool/start') rememberToolName(callId, name)
    return {
      ...base,
      kind: 'tool',
      status: type === 'tool/start' ? 'running' : 'ok',
      text: `${type === 'tool/start' ? '调用' : '完成'} ${name}`,
      toolName: name,
      ...(callId !== '' ? { callId } : {}),
    }
  }
  // 权限/沙箱策略、上下文注入这类宿主内务事件对手机时间线没有阅读价值；
  // 返回 null 让路由层直接过滤，避免界面上出现一排空白行。
  return null
}

function modelSelectionOf(values) {
  const state = values?.modelSelection
  if (state === null || typeof state !== 'object') return null
  // DSH 的 wire view 是 {lastUsed,next}；取 next 优先，才能在切模型后立刻回显。
  const selection = state.next ?? state.lastUsed
  if (selection === null || typeof selection !== 'object') return null
  if (typeof selection.provider !== 'string' || typeof selection.model !== 'string') return null
  return {
    provider: selection.provider,
    model: selection.model,
    ...(typeof selection.reasoningEffort === 'string' ? { reasoningEffort: selection.reasoningEffort } : {}),
  }
}

/** DSH 的权限投影把当前预置折成 currentValue；没有覆盖时是 null。 */
function permissionOf(values) {
  const state = values?.permissions
  if (state === null || typeof state !== 'object') return null
  const value = state.currentValue
  return typeof value === 'string' && value !== '' ? value : null
}

/**
 * 从会话尾部事件里取「最后一轮 AI 回复完成时间」。
 *
 * DSH 的 updatedAt 是 lastPromptAt（用户最后发话的时间），不是回复完成时间，
 * 手机端要按回复完成时间排序/显示“X 分钟前”，只能读事件：
 *   - turn/end 是本轮结束的权威信号，取最新一条；
 *   - 进程中断/老会话可能没有 turn/end，退回最新一条 assistant/message；
 *   - 两者都没有就返回 null，调用方不设字段，避免给出假时间。
 */
function lastReplyTimeOf(records) {
  let turnEnd = null
  let assistant = null
  for (const record of Array.isArray(records) ? records : []) {
    const event = record?.event
    if (event === null || typeof event !== 'object') continue
    if (typeof event.time !== 'number' || !Number.isFinite(event.time)) continue
    if (event.type === 'turn/end') {
      if (turnEnd === null || event.time > turnEnd) turnEnd = event.time
    } else if (event.type === 'assistant/message') {
      if (assistant === null || event.time > assistant) assistant = event.time
    }
  }
  return turnEnd === null ? assistant : turnEnd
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
    model: modelSelectionOf(values),
    permission: permissionOf(values),
  }
}

export class RemoteBridge {
  constructor(ctx, config = {}) {
    this.ctx = ctx
    this.config = config && typeof config === 'object' ? config : {}
    // 子任务卡片计时缓存：childSessionId → { startedAt, checkedAt }。
    // listDescendants 不返回 createdAt，只能从子会话事件里取本轮 turn/start。
    this.taskStarts = new Map()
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
    this.controlToken = ''
    this.disposers = []
    // timed 提问超时后会转成 DSH 的 continued 问题；保留 agent 和问题原文，
    // 供之后补答。这里只存内存，DSH 重启后由前端重新拉 projection。
    this.continuedQuestions = new Map()
    // 会话列表用的 lastReplyAt 缓存：sessionId -> { promptAt, running, lastReplyAt }。
    // promptAt 记的是算这个值时的 updatedAt，用来判断缓存是否还对得上当前这一轮。
    this.replyTimes = new Map()
    // 会话工作区缓存：assistant 正文里的本地图片只能从会话 cwd 内读取。
    this.sessionCwds = new Map()
    this.sessionCwdPending = new Map()
    // 设备页：本机开发工作台的 HTTP 端口由插件入口注入，通过回环代理访问。
    this.webServerPort = 0
    this.workbenchProxy = new WorkbenchProxy(() => this.webServerPort)
    // 定时任务：由插件入口在拿到 remoteDir 后初始化持久化文件。
    this.scheduleStore = null
    this.scheduleTimer = null
    this.scheduleBusy = false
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
    this.stopSchedules()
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
      version: VERSION,
      mode: this.mode,
      attentionTimeoutMs: this.attentions.timeoutMs,
      pendingAttentions: this.attentions.pendingCount(),
      listenError: this.listenError ?? null,
      authRequired: Boolean(this.controlToken),
      services: {
        sessionController: this.#hasService('sessionController', 'list'),
        prompt: this.#hasService('sessionController', 'prompt'),
        cancel: this.#hasService('sessionController', 'cancel'),
        follow: this.#hasService('sessionController', 'follow'),
        modelCatalog: this.#hasService('modelController', 'catalog'),
        selectModel: this.#hasService('sessionController', 'selectModel'),
        permissionPresets: this.#hasService('permissionPresets', 'catalog'),
        approval: this.#hasService('approval', 'request'),
        userQuestions: this.#hasService('userQuestions', 'answer'),
        workspaceRegistry: this.#hasService('workspaceRegistry', 'list'),
        archiveSession: this.#hasService('workspaceRegistry', 'archiveSession'),
        fileUploads: this.#hasService('fileUploads', 'upload'),
        tasks: this.#hasService('subagents', 'listDescendants'),
        todos: this.#hasService('sessionController', 'projections'),
        goal: this.#hasService('sessionController', 'projections'),
        commands: this.#hasService('commands', 'execute'),
      },
      pid: process.pid,
    }
  }

  async listSessions() {
    const controller = this.#service('sessionController', 'list')
    const result = await controller.list({}, requestSignal())
    const archived = this.#archivedSessionIds()
    const views = (Array.isArray(result?.items) ? result.items : [])
      // 子智能体会话不进主列表：它们只出现在父会话头部的子智能体入口里。
      .filter((item) => !(typeof item?.parentSessionId === 'string' && item.parentSessionId !== ''))
      .map(sessionView)
      .filter((item) => !archived.has(item.id))
    await this.#fillReplyTimes(views)
    return views
  }

  /** 设备页：本机开发工作台的运行状态（项目、服务、最近构建任务）。 */
  async getWorkbenchState() {
    return readWorkbenchState(this.workbenchProxy)
  }

  /** 设备页：启动/停止/构建/重启，仅接受工作台项目 id。 */
  async workbenchAction(body) {
    return runWorkbenchAction(this.workbenchProxy, body)
  }

  /** 设备页：某个项目的服务日志增量。 */
  async getWorkbenchLogs(query) {
    return readWorkbenchLogs(this.workbenchProxy, query)
  }

  /* ---------------- 定时任务 ---------------- */

  initSchedules(filePath) {
    if (this.scheduleStore !== null) return
    this.scheduleStore = new ScheduleStore(filePath)
    if (this.scheduleTimer === null) {
      this.scheduleTimer = setInterval(() => void this.runDueSchedules(), 30_000)
      this.scheduleTimer.unref?.()
    }
    void this.runDueSchedules()
  }

  stopSchedules() {
    if (this.scheduleTimer !== null) {
      clearInterval(this.scheduleTimer)
      this.scheduleTimer = null
    }
  }

  listSchedules() {
    return this.scheduleStore === null ? [] : this.scheduleStore.list()
  }

  createSchedule(input) {
    if (this.scheduleStore === null) throw badRequest('定时任务存储不可用', 'schedules_unavailable')
    return this.scheduleStore.add(input)
  }

  async runScheduledPrompt(item) {
    const controller = this.#service('sessionController', 'prompt')
    await controller.prompt({
      requestId: randomUUID(),
      sessionId: item.sessionId,
      mode: 'queue',
      content: [{ type: 'text', text: item.prompt }],
    }, requestSignal(30_000))
  }

  async updateSchedule(id, input = {}) {
    if (this.scheduleStore === null) throw badRequest('定时任务存储不可用', 'schedules_unavailable')
    const item = this.scheduleStore.get(id)
    if (item === null) throw badRequest('定时任务不存在', 'not_found')
    const action = String(input.action || '')
    if (action === 'pause') return this.scheduleStore.update(id, { enabled: false })
    if (action === 'resume') {
      const nextRunAt = item.kind === 'once' ? item.runAt : computeNextRun(item, Date.now())
      if (nextRunAt === null) throw badRequest('无法计算下次执行时间', 'bad_request')
      return this.scheduleStore.update(id, { enabled: true, nextRunAt })
    }
    if (action === 'run') {
      try {
        await this.runScheduledPrompt(item)
        return this.scheduleStore.update(id, { lastRunAt: Date.now(), lastStatus: 'ok', lastError: '' })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.scheduleStore.update(id, { lastRunAt: Date.now(), lastStatus: 'error', lastError: message })
        throw badRequest(message || '执行定时任务失败', 'schedule_run_failed')
      }
    }
    throw badRequest('action 必须是 pause / resume / run', 'bad_request')
  }

  deleteSchedule(id) {
    if (this.scheduleStore === null) throw badRequest('定时任务存储不可用', 'schedules_unavailable')
    if (!this.scheduleStore.remove(id)) throw badRequest('定时任务不存在', 'not_found')
    return { deleted: true }
  }

  async runDueSchedules() {
    if (this.scheduleStore === null || this.scheduleBusy) return
    const due = this.scheduleStore.due()
    if (due.length === 0) return
    this.scheduleBusy = true
    try {
      for (const item of due) {
        const now = Date.now()
        try {
          await this.runScheduledPrompt(item)
          this.scheduleStore.markRun(item.id, { now, status: 'ok' })
        } catch (error) {
          this.scheduleStore.markRun(item.id, {
            now,
            status: 'error',
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
    } finally {
      this.scheduleBusy = false
    }
  }

  /* ---------------- 语音输入 ---------------- */

  #speechError(message, code, statusCode = 400) {
    const error = badRequest(message, code)
    error.statusCode = statusCode
    return error
  }

  async #convertToWav(audio) {
    const ffmpeg = typeof process.env.PERSON_WORKBENCH_FFMPEG === 'string' && process.env.PERSON_WORKBENCH_FFMPEG !== ''
      ? process.env.PERSON_WORKBENCH_FFMPEG
      : 'ffmpeg'
    return new Promise((resolve, reject) => {
      const child = spawn(ffmpeg, [
        '-hide_banner', '-loglevel', 'error',
        '-i', 'pipe:0',
        '-ar', '16000', '-ac', '1',
        '-f', 'wav', 'pipe:1',
      ], { stdio: ['pipe', 'pipe', 'pipe'] })
      const chunks = []
      const errors = []
      let size = 0
      let settled = false
      const finish = (error, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(value)
      }
      const timer = setTimeout(() => {
        try { child.kill() } catch { /* ignore */ }
        finish(this.#speechError('音频转换超时', 'speech_timeout', 504))
      }, 20_000)
      timer.unref?.()
      child.stdout.on('data', (chunk) => {
        size += chunk.length
        if (size > 20 * 1024 * 1024) {
          try { child.kill() } catch { /* ignore */ }
          finish(this.#speechError('转换后的音频过大', 'audio_too_large'))
          return
        }
        chunks.push(chunk)
      })
      child.stderr.on('data', (chunk) => {
        if (errors.length < 8) errors.push(chunk)
      })
      child.on('error', () => {
        finish(this.#speechError('需要安装 FFmpeg 才能转换录音格式', 'ffmpeg_unavailable', 503))
      })
      child.on('close', (code) => {
        if (code === 0 && chunks.length > 0) {
          finish(null, Buffer.concat(chunks))
          return
        }
        const detail = Buffer.concat(errors).toString('utf8').trim().split('\n').pop() || ''
        finish(this.#speechError(detail ? `录音转换失败：${detail}` : '录音转换失败', 'speech_convert_failed', 502))
      })
      child.stdin.on('error', () => { /* 进程提前退出时忽略写入错误，由 close/error 处理 */ })
      child.stdin.end(audio)
    })
  }

  /**
   * 语音转文字：把手机录音（aac/mp3/wav）转成 16k 单声道 WAV 后交给 DSH 的 speechToText 服务。
   * 桌面端未启用语音识别或缺少 FFmpeg 时给出明确错误，不静默退回。
   */
  async transcribeSpeech(input = {}) {
    if (!this.#hasService('speechToText', 'transcribe') || !this.#hasService('speechToText', 'resolve')) {
      throw this.#speechError('桌面端没有启用语音识别', 'speech_unavailable', 503)
    }
    const audioBase64 = typeof input.audio === 'string' ? input.audio : ''
    if (audioBase64 === '') throw this.#speechError('缺少音频数据')
    let audio
    try {
      audio = Buffer.from(audioBase64, 'base64')
    } catch {
      throw this.#speechError('音频数据不合法')
    }
    if (audio.length === 0) throw this.#speechError('音频为空')
    if (audio.length > 8 * 1024 * 1024) throw this.#speechError('录音过长，请缩短后再试')
    const format = String(input.format || 'wav').toLowerCase()
    const wav = format === 'wav' ? audio : await this.#convertToWav(audio)
    const service = this.#service('speechToText', 'transcribe')
    try {
      const spec = service.resolve({
        audio: new Uint8Array(wav),
        ...(typeof input.language === 'string' && input.language !== '' ? { language: input.language } : {}),
      })
      const result = await service.transcribe(spec, requestSignal(120_000))
      return {
        text: typeof result?.text === 'string' ? result.text : '',
        audioSeconds: Number(result?.audioSeconds) || 0,
        inferenceSeconds: Number(result?.inferenceSeconds) || 0,
      }
    } catch (error) {
      throw this.#speechError(error instanceof Error ? error.message : '语音识别失败', 'speech_failed', 502)
    }
  }

  /**
   * 给会话列表补 lastReplyAt（最后一轮 AI 回复完成时间，epoch ms）。
   *
   * 为什么不放在 sessionView 里：读会话尾部事件是异步 IO，而且是按条缓存才有
   * 意义的。缓存策略（按 sessionId 存 { promptAt, running, lastReplyAt }）：
   *   - 运行中：不读事件（事件还在写，此刻算出来的不是“完成”时间），沿用缓存
   *     里的 lastReplyAt，并把缓存标记为 running=true，等跑完下一次强制重算；
   *   - 不在运行，且缓存存在、promptAt === updatedAt、上次不是运行中：直接用缓存，
   *     不读事件。updatedAt 就是 lastPromptAt，没变化说明还是同一轮；
   *   - 其余情况读一次尾部事件；单条失败只影响这一个会话，下次再试。
   * 单次最多补算 MAX_REPLY_PROBES 个会话，超出的沿用缓存/不设字段，避免会话
   * 很多时把一个列表请求拖成几十次 events 往返。
   */
  async #fillReplyTimes(views) {
    // 缓存只保留当前列表里还在的会话，归档/删除的会话不会一直占着内存。
    const live = new Set(views.map((view) => view.id))
    for (const id of this.replyTimes.keys()) {
      if (!live.has(id)) this.replyTimes.delete(id)
    }
    const events = this.#eventsService()
    const limit = this.#replyProbeLimit()
    let probes = 0
    for (const view of views) {
      const cached = this.replyTimes.get(view.id)
      if (view.running === true) {
        this.replyTimes.set(view.id, { ...(cached ?? { promptAt: view.updatedAt }), running: true })
        this.#applyCachedReplyTime(view, cached)
        continue
      }
      const cacheValid = cached !== undefined && cached.promptAt === view.updatedAt && cached.running !== true
      if (cacheValid) {
        // 不算 running 的旧值：写回一次把 running 归一成 false，语义更明确。
        this.replyTimes.set(view.id, { ...cached, running: false })
        this.#applyCachedReplyTime(view, cached)
        continue
      }
      if (events === null || probes >= limit) {
        // 没有 events 服务（裁剪版 DSH）或超出本次补算上限：沿用缓存里可能过期的
        // 值，不设也不报错。缓存保持原样，下次还在预算内时再补算。
        this.#applyCachedReplyTime(view, cached)
        continue
      }
      probes += 1
      try {
        const page = await events.events(
          { address: { kind: 'session', sessionId: view.id }, maxMessages: REPLY_PROBE_MAX_MESSAGES },
          requestSignal(REPLY_PROBE_TIMEOUT_MS),
        )
        const lastReplyAt = lastReplyTimeOf(page?.records)
        this.replyTimes.set(view.id, {
          promptAt: view.updatedAt,
          running: false,
          ...(lastReplyAt === null ? {} : { lastReplyAt }),
        })
        if (lastReplyAt !== null) view.lastReplyAt = lastReplyAt
      } catch {
        // 单条会话读失败不能让整个列表失败：清缓存等下次重试，本次不设字段。
        this.replyTimes.delete(view.id)
      }
    }
  }

  #applyCachedReplyTime(view, cached) {
    if (typeof cached?.lastReplyAt === 'number') view.lastReplyAt = cached.lastReplyAt
  }

  #replyProbeLimit() {
    const configured = this.config.maxReplyProbes
    return Number.isSafeInteger(configured) && configured >= 0 ? configured : MAX_REPLY_PROBES
  }

  /** events 是可选服务：老版本/裁剪版 DSH 没有它时，会话列表照常返回。 */
  #eventsService() {
    try {
      const controller = typeof this.ctx.get === 'function' ? this.ctx.get('sessionController') : null
      return controller && typeof controller.events === 'function' ? controller : null
    } catch {
      return null
    }
  }

  /** DSH 没有物理删除会话的公开接口；手机端“删除聊天”对应工作区归档，聊天记录仍保留。 */
  async archiveSession(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    const registry = this.#service('workspaceRegistry', 'archiveSession')
    await registry.archiveSession(sessionId, { stopActivity: true })
    return { sessionId, archived: this.#archivedSessionIds().has(sessionId) }
  }

  /** 重命名会话：DSH 会把新标题钉住，不再跟随自动标题。 */
  async renameSession(sessionId, title) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    const text = typeof title === 'string' ? title.trim() : ''
    if (text === '') throw badRequest('标题不能为空')
    if (text.length > 80) throw badRequest('标题不能超过 80 个字符')
    const controller = this.#service('sessionController', 'rename')
    const result = await controller.rename({ sessionId, title: text })
    return { sessionId, title: result.title, seq: result.seq }
  }

  async uploadAttachment(sessionId, file) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    const data = typeof file?.data === 'string' ? file.data : ''
    if (data === '') throw badRequest('缺少文件内容')
    const size = Buffer.from(data, 'base64').length
    if (size === 0) throw badRequest('文件内容为空')
    if (size > MAX_ATTACHMENT_BYTES) throw badRequest('文件超过 20 MB 上限', 'payload_too_large')
    const name = typeof file?.name === 'string' && file.name.trim() !== '' ? file.name.trim() : undefined
    // 图片走 DSH 的 image 上传：校验/归一化后成为持久图片，prompt 里仍按 file receipt 引用，
    // 宿主会把它还原成 image part；普通文件继续走通用 upload。
    const mediaType = typeof file?.mediaType === 'string' ? file.mediaType.trim().toLowerCase() : ''
    if (mediaType.startsWith('image/')) {
      const uploads = this.#service('fileUploads', 'uploadImageStream')
      const bytes = Buffer.from(data, 'base64')
      const value = await uploads.uploadImageStream({
        sessionId,
        data: (async function* () { yield bytes })(),
        mediaType,
        ...(name === undefined ? {} : { name }),
        signal: requestSignal(120_000),
      })
      if (!value || typeof value.receiptId !== 'string' || value.receiptId === '') {
        throw new Error('图片上传没有返回 receiptId')
      }
      return { sessionId, receiptId: value.receiptId }
    }
    const controller = this.#service('sessionController', 'resolveAgent')
    const found = await controller.resolveAgent(sessionId)
    if (!found || 'error' in found || !found.agent) {
      throw badRequest(`会话不存在或不可用：${sessionId}`, 'not_found')
    }
    const uploads = this.#service('fileUploads', 'upload')
    const value = await uploads.upload(
      found.agent,
      { data, ...(name === undefined ? {} : { name }) },
      requestSignal(120_000),
    )
    if (!value || typeof value.receiptId !== 'string' || value.receiptId === '') {
      throw new Error('文件上传没有返回 receiptId')
    }
    return { sessionId, receiptId: value.receiptId }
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

  /** 读取会话工作区；只在 assistant 正文含本地图片语法时才查一次并缓存。 */
  async #sessionCwd(sessionId) {
    if (this.sessionCwds.has(sessionId)) return this.sessionCwds.get(sessionId)
    if (this.sessionCwdPending.has(sessionId)) return this.sessionCwdPending.get(sessionId)
    const pending = (async () => {
      try {
        const controller = this.#service('sessionController', 'list')
        const result = await controller.list({}, requestSignal())
        const items = Array.isArray(result?.items) ? result.items : []
        const found = items.find((item) => String(item?.sessionId ?? '') === sessionId)
        const cwd = typeof found?.cwd === 'string' ? found.cwd : ''
        if (cwd !== '') this.sessionCwds.set(sessionId, cwd)
        return cwd
      } catch {
        return ''
      }
    })()
    this.sessionCwdPending.set(sessionId, pending)
    try {
      return await pending
    } finally {
      this.sessionCwdPending.delete(sessionId)
    }
  }

  /** 把 assistant 正文里的工作区本地图片转为手机端可渲染的 imageRefs。 */
  async #attachMarkdownImages(sessionId, items) {
    const needsImages = items.some((item) => (
      item !== null
      && item !== undefined
      && item.kind === 'assistant'
      && typeof item.text === 'string'
      && item.text.includes('![')
    ))
    if (!needsImages) return items
    const cwd = await this.#sessionCwd(sessionId)
    if (cwd === '') return items
    return items.map((item) => {
      if (item === null || item === undefined || item.kind !== 'assistant' || typeof item.text !== 'string' || !item.text.includes('![')) return item
      const extracted = extractWorkspaceMarkdownImages(item.text, sessionId, cwd)
      if (extracted.refs.length === 0) return item
      return {
        ...item,
        text: extracted.text,
        imageRefs: [...(item.imageRefs ?? []), ...extracted.refs],
      }
    })
  }

  async readTimeline(sessionId, options = {}) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw new Error('sessionId 不能为空')
    const controller = this.#service('sessionController', 'events')
    const maxMessages = Number.isSafeInteger(options.maxMessages)
      ? Math.max(1, Math.min(100, options.maxMessages))
      : 30
    const request = {
      address: sessionAddress(sessionId, options),
      maxMessages,
    }
    if (Number.isSafeInteger(options.beforeSeq) && options.beforeSeq >= 0) request.beforeSeq = options.beforeSeq
    if (Number.isSafeInteger(options.throughSeq) && options.throughSeq >= 0) request.throughSeq = options.throughSeq
    const page = await controller.events(request, requestSignal())
    const records = Array.isArray(page?.records) ? page.records : []
    const normalized = records
      .map((record) => normalizeEvent(record?.event))
      .filter((item) => item !== null)
    const items = await this.#attachMarkdownImages(sessionId, normalized)
    return {
      sessionId,
      cursor: typeof page?.cursor === 'number' ? page.cursor : null,
      hasMore: page?.hasMore === true,
      items,
    }
  }

  async getSessionTodos(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    const controller = this.#service('sessionController', 'projections')
    const value = await controller.projections({ sessionId }, requestSignal())
    const raw = value && value.values && Array.isArray(value.values.todos) ? value.values.todos : []
    const todos = raw
      .filter((item) => item && typeof item.content === 'string' && item.content.trim() !== '')
      .map((item) => ({
        content: item.content.trim(),
        status: item.status === 'completed'
          ? 'completed'
          : item.status === 'in_progress'
            ? 'in_progress'
            : 'pending',
      }))
    return { sessionId, todos }
  }

  /**
   * 会话当前目标（DSH goal 投影）。手机端只读展示「进行中的目标」，
   * 设置/暂停/清除一律走 /goal 命令，桥不另造一套目标协议。
   */
  async getSessionGoal(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    const controller = this.#service('sessionController', 'projections')
    const value = await controller.projections({ sessionId }, requestSignal())
    const projection = value && value.values ? value.values.goal : null
    const snapshot = projection && projection.goal
    if (!snapshot || typeof snapshot.objective !== 'string' || snapshot.objective.trim() === '') {
      return { sessionId, goal: null }
    }
    return {
      sessionId,
      goal: {
        objective: snapshot.objective.trim(),
        phase: typeof snapshot.phase === 'string' ? snapshot.phase : '',
        roundsStarted: Number.isSafeInteger(projection.roundsStarted) ? projection.roundsStarted : 0,
        ...(Number.isSafeInteger(snapshot.maxGoalRounds) ? { maxGoalRounds: snapshot.maxGoalRounds } : {}),
        ...(snapshot.blockedReason && typeof snapshot.blockedReason === 'object'
          ? { blockedReason: String(snapshot.blockedReason.message ?? snapshot.blockedReason.code ?? '') }
          : {}),
        ...(Number.isFinite(projection.updatedAt) ? { updatedAt: projection.updatedAt } : {}),
      },
    }
  }

  /** 会话可用的斜杠命令（DSH commands 注册表），给手机端做 /plan、/goal 提示。 */
  async listSessionCommands(sessionId) {
    const agent = await this.#agentFor(sessionId)
    const commands = this.#service('commands', 'list')
    const items = commands
      .list(agent)
      .filter((item) => item && typeof item.name === 'string' && item.name !== '')
      .map((item) => ({
        name: item.name,
        description: typeof item.description === 'string' ? item.description : '',
        ...(item.input && typeof item.input.hint === 'string' && item.input.hint ? { hint: item.input.hint } : {}),
      }))
    return { sessionId, commands: items }
  }

  /**
   * 执行一条斜杠命令（/plan、/goal ...）。命令不经过模型，走 DSH 自己的解析。
   * 只接受以 / 开头的文本，避免把普通消息误当成命令执行。
   */
  async executeSessionCommand(sessionId, line) {
    const text = typeof line === 'string' ? line.trim() : ''
    if (!text.startsWith('/')) throw badRequest('命令必须以 / 开头')
    const agent = await this.#agentFor(sessionId)
    const commands = this.#service('commands', 'execute')
    const execution = await commands.execute(agent, text, [], requestSignal(60_000))
    return {
      sessionId,
      accepted: Boolean(execution),
      commandId: execution && typeof execution.commandId === 'string' ? execution.commandId : null,
    }
  }

  /** 取一个会话的 live agent；会被会话服务标记为不可用时按 not_found 处理。 */
  async #agentFor(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    const controller = this.#service('sessionController', 'resolveAgent')
    const found = await controller.resolveAgent(sessionId)
    if (!found || 'error' in found || !found.agent) {
      throw badRequest(`会话不存在或不可用：${sessionId}`, 'not_found')
    }
    return found.agent
  }

  /**
   * 头部子智能体入口的数据源：父会话的直接子代理目录 + 每个子会话的计时投影。
   * 状态口径：active → 运行中；lastTurnCompleted true → 已完成；false → 失败；
   * 两者都没有（没跑完一轮就没了）→ 已取消。
   */
  async listSubagents(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    const controller = this.#service('sessionController', 'projections')
    const parent = await controller.projections({ sessionId }, requestSignal())
    const catalog = parent && parent.values && Array.isArray(parent.values.subagentCatalog)
      ? parent.values.subagentCatalog
      : []
    const now = Date.now()
    const children = []
    for (const entry of catalog) {
      if (!entry || typeof entry.id !== 'string' || entry.id === '') continue
      let timing = null
      try {
        const value = await controller.projections({ sessionId: entry.id }, requestSignal(5_000))
        timing = value && value.values ? value.values.subagentTiming : null
      } catch {
        // 单个子会话投影读不到不影响整个列表。
      }
      const active = timing && timing.active && Number.isFinite(timing.active.since) && timing.active.since > 0
      let status = 'cancelled'
      if (active) status = 'running'
      else if (timing && timing.lastTurnCompleted === true) status = 'completed'
      else if (timing && timing.lastTurnCompleted === false) status = 'failed'
      const durationMs = active
        ? Math.max(0, now - timing.active.since)
        : (typeof timing?.settledMs === 'number' && timing.settledMs > 0 ? timing.settledMs : 0)
      children.push({
        id: entry.id,
        label: typeof entry.label === 'string' ? entry.label : '',
        name: typeof entry.name === 'string' ? entry.name : '',
        mode: entry.mode === 'continuable' || entry.mode === 'one-shot' ? entry.mode : 'unknown',
        createdAt: Number.isFinite(entry.createdAt) ? entry.createdAt : 0,
        status,
        durationMs,
      })
    }
    children.sort((left, right) => left.createdAt - right.createdAt)
    return { sessionId, children }
  }

  /** 校验子智能体确实是这个父会话的直接子代理，避免跨会话地址越权。 */
  async #assertChildOf(parentSessionId, childSessionId) {
    if (typeof parentSessionId !== 'string' || parentSessionId.trim() === '') throw badRequest('父会话 id 不能为空')
    if (typeof childSessionId !== 'string' || childSessionId.trim() === '') throw badRequest('子智能体会话 id 不能为空')
    const subagents = this.#service('subagents', 'listDescendants')
    const entries = await subagents.listDescendants(parentSessionId, requestSignal(5_000))
    const found = (Array.isArray(entries) ? entries : [])
      .find((entry) => entry?.kind === 'child' && entry.id === childSessionId)
    if (!found) throw badRequest('这个子智能体不属于当前会话', 'not_found')
    return found
  }

  /** 继续对话：只有 continuable 子智能体可以接收人工消息。 */
  async promptSubagent(parentSessionId, childSessionId, input = {}) {
    const entry = await this.#assertChildOf(parentSessionId, childSessionId)
    if (entry.mode !== 'continuable') throw badRequest('这个子智能体不支持继续对话', 'not_resumable')
    const text = typeof input.text === 'string' ? input.text.trim() : ''
    if (text === '') throw badRequest('消息不能为空', 'bad_request')
    const service = this.#service('subagents', 'prompt')
    try {
      const receipt = await service.prompt({
        requestId: randomUUID(),
        childSessionId,
        delivery: input.delivery === 'steer' ? 'steer' : 'queue',
        content: [{ type: 'text', text }],
      }, requestSignal(15_000))
      return { accepted: true, messageId: receipt?.messageId ?? null }
    } catch (error) {
      throw badRequest(error instanceof Error ? error.message : '子智能体暂时无法继续', 'not_resumable')
    }
  }

  /** 中断子智能体：不取消父会话。 */
  async interruptSubagent(parentSessionId, childSessionId) {
    await this.#assertChildOf(parentSessionId, childSessionId)
    const service = this.#service('subagents', 'interruptByUser')
    const receipt = service.interruptByUser(childSessionId)
    return { accepted: receipt?.accepted !== false }
  }

  /** 按 attachmentId 读出图片字节（base64）：引用来自时间线归一化时的缓存。 */
  async readSessionImage(sessionId, attachmentId) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    if (typeof attachmentId !== 'string' || attachmentId.trim() === '') throw badRequest('attachmentId 不能为空')
    const ref = imageRefCache.get(attachmentId)
    if (!ref) throw badRequest('图片引用不存在或时间线尚未加载', 'image_not_cached')
    if (ref.source === 'file') {
      if (ref.sessionId !== sessionId) throw badRequest('图片引用不属于当前会话', 'image_not_cached')
      let realRoot
      let realPath
      let info
      try {
        realRoot = realpathSync(resolve(ref.cwd))
        realPath = realpathSync(ref.path)
        info = statSync(realPath)
      } catch {
        throw badRequest('图片文件不存在或已被移动', 'image_not_found')
      }
      const mediaType = INLINE_IMAGE_TYPES.get(extname(realPath).toLowerCase())
      if (!mediaType || !isWithinDirectory(realRoot, realPath) || !info.isFile() || info.size <= 0 || info.size > MAX_INLINE_IMAGE_BYTES) {
        throw badRequest('图片文件不可用', 'image_not_found')
      }
      return {
        sessionId,
        attachmentId,
        mediaType,
        data: readFileSync(realPath).toString('base64'),
      }
    }
    const store = this.#service('attachments', 'readImage')
    const stored = await store.readImage(ref, requestSignal(30_000))
    const bytes = stored?.data
    if (!bytes || typeof bytes.length !== 'number') throw new Error('读取图片失败')
    return {
      sessionId,
      attachmentId,
      mediaType: ref.mediaType,
      data: Buffer.from(bytes).toString('base64'),
    }
  }

  /** 一轮结束后的文件改动清单：DSH 把摘要留在 Host，按 event seq 取。 */
  async getSessionChanges(sessionId, seq) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    if (!Number.isSafeInteger(seq) || seq < 0) throw badRequest('seq 必须是非负整数')
    const service = this.#service('workspaceChanges', 'summary')
    const summary = service.summary(sessionId, seq)
    if (!summary) throw badRequest('这一轮的改动记录已不可用', 'not_found')
    return {
      sessionId,
      seq,
      turn: summary.turn,
      cwd: summary.cwd,
      total: summary.total,
      added: summary.added,
      deleted: summary.deleted,
      files: (Array.isArray(summary.files) ? summary.files : []).slice(0, 200).map((file) => ({
        path: file.path,
        display: file.display,
        added: file.added,
        deleted: file.deleted,
        ...(file.binary === true ? { binary: true } : {}),
        ...(file.oversized === true ? { oversized: true } : {}),
      })),
    }
  }

  /** 某一轮某个改动文件的前后对比（只读验收用）：DSH 的 workspaceChanges 按需计算。 */
  async getSessionChangesDiff(sessionId, seq, index) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    if (!Number.isSafeInteger(seq) || seq < 0) throw badRequest('seq 必须是非负整数')
    if (!Number.isSafeInteger(index) || index < 0) throw badRequest('index 必须是非负整数')
    const service = this.#service('workspaceChanges', 'diff')
    const diff = await service.diff(sessionId, seq, index, requestSignal())
    if (!diff) throw badRequest('这一轮的文件对比已不可用', 'not_found')
    return compactDiff(diff)
  }

  async getSessionState(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    const controller = this.#service('sessionController', 'state')
    const state = await controller.state({ sessionId }, requestSignal())
    return {
      sessionId,
      cursor: typeof state?.cursor === 'number' ? state.cursor : 0,
      active: state?.active === true,
      running: state?.running === true,
      queue: Array.isArray(state?.queue)
        ? state.queue.map((item) => ({
          id: String(item?.id ?? ''),
          placement: String(item?.placement ?? 'queued'),
          content: Array.isArray(item?.content) ? item.content : [],
          ...(item?.rpcId ? { rpcId: String(item.rpcId) } : {}),
        }))
        : [],
      pendingInput: Array.isArray(state?.pendingInput) ? state.pendingInput.map(String) : [],
    }
  }

  /**
   * 会话底部任务卡片的数据源：当前会话直接发起的子代理任务。
   * 只返回还在运行的任务（结束的卡片应该消失），状态以子代理目录与会话摘要为准。
   */
  /**
   * 子任务本轮的实际开始时间：listDescendants 不返回 createdAt，
   * 只能从子会话最近事件里找最后一次 turn/start；缓存 8 秒，避免每次轮询都读日志。
   */
  async taskStartTime(controller, childId) {
    const now = Date.now()
    const cached = this.taskStarts.get(childId)
    if (cached && now - cached.checkedAt < 8_000) return cached.startedAt
    let startedAt = 0
    try {
      const page = await controller.events({
        address: { kind: 'session', sessionId: childId },
        maxMessages: 100,
      }, requestSignal())
      const records = Array.isArray(page?.records) ? page.records : []
      for (const record of records) {
        if (record?.type !== 'turn/start') continue
        const time = Number(record.time)
        if (Number.isFinite(time) && time > 0) {
          startedAt = time < 1_000_000_000_000 ? time * 1000 : time
        }
      }
    } catch {
      startedAt = 0
    }
    this.taskStarts.set(childId, { startedAt, checkedAt: now })
    return startedAt
  }

  async listTasks(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    const controller = this.#service('sessionController', 'list')
    const archived = this.#archivedSessionIds()
    const page = await controller.list({}, requestSignal())
    const summaries = []
    for (const item of Array.isArray(page?.items) ? page.items : []) {
      if (item && typeof item.sessionId === 'string') summaries.push(item)
    }
    const byId = new Map(summaries.map((item) => [item.sessionId, item]))
    let entries = null
    try {
      const subagents = this.#service('subagents', 'listDescendants')
      entries = await subagents.listDescendants(sessionId, requestSignal())
    } catch {
      // 老版本 DSH 或没装 subagents 服务时，退回会话摘要：父会话下仍在运行的子会话。
      entries = null
    }
    const tasks = []
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (entry?.kind !== 'child' || entry.depth !== 1) continue
        const id = String(entry.id ?? '')
        if (id === '' || archived.has(id)) continue
        const summary = byId.get(id)
        const running = entry.activity === 'running' || summary?.running === true
        if (!running) continue
        const values = summary?.projections?.values && typeof summary.projections.values === 'object'
          ? summary.projections.values
          : {}
        tasks.push({
          id,
          title: typeof entry.label === 'string' && entry.label !== ''
            ? entry.label
            : typeof entry.name === 'string' && entry.name !== ''
              ? entry.name
              : typeof values.title === 'string' && values.title !== ''
                ? values.title
                : '子任务',
          label: typeof entry.label === 'string' ? entry.label : '',
          name: typeof entry.name === 'string' ? entry.name : '',
          running,
          createdAt: await this.taskStartTime(controller, id),
          updatedAt: typeof summary?.updatedAt === 'number' ? summary.updatedAt : 0,
        })
      }
    } else {
      for (const summary of summaries) {
        if (summary.parentSessionId !== sessionId || summary.running !== true) continue
        if (archived.has(summary.sessionId)) continue
        const values = summary?.projections?.values && typeof summary.projections.values === 'object'
          ? summary.projections.values
          : {}
        tasks.push({
          id: summary.sessionId,
          title: typeof values.title === 'string' && values.title !== '' ? values.title : '子任务',
          label: '',
          name: '',
          running: true,
          createdAt: await this.taskStartTime(controller, summary.sessionId),
          updatedAt: typeof summary.updatedAt === 'number' ? summary.updatedAt : 0,
        })
      }
    }
    // 缓存只留还在跑的任务，避免 DSH 长跑后 Map 一直长。
    const runningIds = new Set(tasks.map((task) => task.id))
    for (const key of this.taskStarts.keys()) {
      if (!runningIds.has(key)) this.taskStarts.delete(key)
    }
    tasks.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || (b.createdAt || 0) - (a.createdAt || 0))
    return { sessionId, tasks }
  }
  async updateQueue(sessionId, itemId, input = {}) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    if (typeof itemId !== 'string' || itemId.trim() === '') throw badRequest('itemId 不能为空')
    const action = input.action
    const controller = this.#service('sessionController', 'updateQueue')
    let request
    if (action === 'edit') {
      const text = typeof input.text === 'string' ? input.text.trim() : ''
      if (text === '') throw badRequest('编辑内容不能为空')
      request = { kind: 'edit', content: [{ type: 'text', text }] }
    } else if (action === 'remove' || action === 'steer') {
      request = { kind: action }
    } else {
      throw badRequest('action 必须是 edit / remove / steer')
    }
    await controller.updateQueue({ sessionId, itemId, action: request }, requestSignal())
    return { accepted: true, action }
  }

  async promptSession(sessionId, options = {}) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    const content = normalizePromptContent(options.content)
    const mode = options.mode === 'steer' ? 'steer' : 'queue'
    const requestId = typeof options.requestId === 'string' && options.requestId !== '' ? options.requestId : randomUUID()
    const controller = this.#service('sessionController', 'prompt')
    await controller.prompt({ requestId, sessionId, mode, content }, requestSignal(30_000))
    return { accepted: true, requestId, mode }
  }

  async cancelSession(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    const controller = this.#service('sessionController', 'cancel')
    await controller.cancel({ sessionId })
    return { accepted: true }
  }

  /**
   * 停止语义 B：先中断该会话所有仍在跑的子代理，再取消父轮。
   * 子代理被中断后卡片保留（waiting/已暂停），用户说「继续」时由模型自己唤醒。
   */
  async stopSession(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    const controller = this.#service('sessionController', 'cancel')
    const interrupted = []
    if (this.#hasService('subagents', 'interruptByUser') && this.#hasService('subagents', 'listDescendants')) {
      const subagents = this.#service('subagents', 'listDescendants')
      try {
        const entries = await subagents.listDescendants(sessionId, requestSignal(5_000))
        for (const entry of Array.isArray(entries) ? entries : []) {
          // 只处理直接子代理且仍在运行；已结束的子会话不重复中断。
          if (entry?.kind !== 'child' || entry.depth !== 1) continue
          if (entry.activity !== 'running') continue
          const receipt = subagents.interruptByUser(entry.id)
          interrupted.push({ childSessionId: entry.id, accepted: receipt?.accepted !== false })
        }
      } catch {
        // 列不出子代理时仍然停父轮，不能因为枚举失败卡住停止。
      }
    }
    await controller.cancel({ sessionId })
    return { accepted: true, interrupted: interrupted.length, children: interrupted }
  }

  async modelCatalog() {
    const controller = this.#service('modelController', 'catalog')
    const catalog = await controller.catalog()
    return {
      default: catalog?.default ?? null,
      routableProviders: Array.isArray(catalog?.routableProviders) ? catalog.routableProviders : [],
      groups: Array.isArray(catalog?.groups)
        ? catalog.groups.map((group) => ({
          id: String(group?.id ?? ''),
          name: typeof group?.name === 'string' ? group.name : String(group?.id ?? ''),
          models: Array.isArray(group?.models)
            ? group.models.map((model) => ({
              id: String(model?.id ?? ''),
              name: typeof model?.name === 'string' ? model.name : String(model?.id ?? ''),
              ...(model?.reasoning && typeof model.reasoning === 'object' ? { reasoning: model.reasoning } : {}),
            }))
            : [],
        }))
        : [],
      failures: Array.isArray(catalog?.failures) ? catalog.failures : [],
    }
  }

  /** 权限预置目录：名字和描述来自 DSH 部署配置，手机端只负责展示和选择。 */
  async permissionCatalog() {
    const service = this.#permissionService()
    const catalog = await service.catalog()
    const options = (Array.isArray(catalog?.options) ? catalog.options : [])
      .map((option) => ({
        value: String(option?.value ?? ''),
        name: typeof option?.name === 'string' && option.name !== '' ? option.name : String(option?.value ?? ''),
        ...(typeof option?.description === 'string' && option.description !== ''
          ? { description: option.description }
          : {}),
      }))
      .filter((option) => option.value !== '')
    return {
      options,
      defaultPreset: typeof catalog?.defaultPreset === 'string' ? catalog.defaultPreset : null,
    }
  }

  /**
   * 切换会话权限。DSH 把权限写成会话内事件（permission/preset 加沙箱/审批两个
   * knob），必须拿到真实 Session 才能写；写完后桌面端读到的就是同一份状态。
   */
  async setSessionPermission(sessionId, preset) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    if (typeof preset !== 'string' || preset.trim() === '') throw badRequest('preset 不能为空')
    const service = this.#permissionService()
    const names = Array.isArray(service.names) ? service.names.map(String) : []
    if (!names.includes(preset)) {
      // 手机上很可能点到一个桌面端已撤下的旧选项，明确拒绝而不是静默回退。
      throw badRequest(`当前工作台没有这个权限选项：${preset}`, 'unknown_preset')
    }
    const controller = this.#service('sessionController', 'resolveAgent')
    const found = await controller.resolveAgent(sessionId)
    // resolveAgent 返回 { agent } 或 { error }；会话被删/未加载时不能继续写事件。
    if (!found || 'error' in found || !found.agent) {
      throw badRequest(`会话不存在或不可用：${sessionId}`, 'not_found')
    }
    service.set(found.agent.session, preset)
    return { sessionId, current: String(service.current(found.agent.session)) }
  }

  /** 切换会话模型，写进会话的模型投影；原因文本交给下一次调模型时生效。 */
  async selectSessionModel(sessionId, selection = {}) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    const provider = typeof selection.provider === 'string' ? selection.provider.trim() : ''
    const model = typeof selection.model === 'string' ? selection.model.trim() : ''
    if (provider === '' || model === '') throw badRequest('provider 和 model 不能为空')
    const request = { sessionId, provider, model }
    if (typeof selection.reasoningEffort === 'string' && selection.reasoningEffort !== '') {
      request.reasoningEffort = selection.reasoningEffort
    }
    const controller = this.#service('sessionController', 'selectModel')
    const result = await controller.selectModel(request, requestSignal())
    return { sessionId, selected: result?.selected ?? { provider, model } }
  }

  /**
   * 把 DSH 的 follow 流转成网关可消费的稳定帧。快照仍保留时间线 item 形状，
   * 事件帧只转发 UI 能理解的消息/审批/工具；
   * assistant-stream 是进程内增量，网关只透传不持久化。
   */
  async *followSession(sessionId, options = {}, signal) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw badRequest('sessionId 不能为空')
    const controller = this.#service('sessionController', 'follow')
    const maxMessages = Number.isSafeInteger(options.maxMessages)
      ? Math.max(1, Math.min(100, options.maxMessages))
      : 30
    const stream = controller.follow(
      {
        address: sessionAddress(sessionId, options),
        maxMessages,
        activate: options.activate !== false,
      },
      signal,
    )
    for await (const frame of stream) {
      if (frame?.type === 'snapshot') {
        const normalized = (Array.isArray(frame.records) ? frame.records : [])
          .map((record) => normalizeEvent(record?.event))
          .filter((item) => item !== null)
        yield {
          type: 'snapshot',
          sessionId,
          cursor: typeof frame.cursor === 'number' ? frame.cursor : 0,
          hasMore: frame.hasMore === true,
          items: await this.#attachMarkdownImages(sessionId, normalized),
        }
        continue
      }
      if (frame?.type === 'event') {
        const normalized = normalizeEvent(frame.event)
        if (normalized === null) continue
        const [item] = await this.#attachMarkdownImages(sessionId, [normalized])
        if (item !== undefined) yield { type: 'event', sessionId, item }
        continue
      }
      if (frame?.type === 'assistant-stream') {
        yield { type: 'assistant-stream', sessionId, frame: frame.frame }
      }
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
      // 手机接管后用户可能正停在别的会话，15 秒太短；默认给 2 分钟找入口。
      // 显式配置的 attentionTimeoutMs 仍然优先（测试用它验证超时语义）。
      timeoutMs: Number.isSafeInteger(this.config.approvalTimeoutMs) && this.config.approvalTimeoutMs > 0
        ? this.config.approvalTimeoutMs
        : Number.isSafeInteger(this.config.attentionTimeoutMs) && this.config.attentionTimeoutMs > 0
          ? this.config.attentionTimeoutMs
          : 120_000,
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

  #permissionService() {
    const service = typeof this.ctx.get === 'function' ? this.ctx.get('permissionPresets') : null
    if (!service || typeof service.catalog !== 'function' || typeof service.set !== 'function') {
      throw new Error('permissionPresets 不可用，这个工作台没装权限预置插件')
    }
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

  #archivedSessionIds() {
    try {
      const registry = typeof this.ctx.get === 'function' ? this.ctx.get('workspaceRegistry') : null
      const ids = registry?.archivedSessionIds
      if (ids instanceof Set) return new Set(Array.from(ids, String))
      if (Array.isArray(ids)) return new Set(ids.map(String))
    } catch {
      // 老版本 DSH 没有 workspaceRegistry 时不影响会话列表。
    }
    return new Set()
  }
}

export { normalizeEvent, sessionView, textOf }
