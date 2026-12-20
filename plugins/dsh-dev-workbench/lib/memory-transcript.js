import { createHash } from 'node:crypto'

const HIDDEN = '[已隐藏]'

// 在发给提炼模型之前处理所有输入，包括旧记忆、偏好和引用。含占位符的片段不可作为证据。
export function privateText(value) {
  return (typeof value === 'string' ? value : '')
    .replace(/-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|$)/gi, HIDDEN)
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{8,}|\b(?:Bearer|Basic)\s+[\w./+=-]+/gi, HIDDEN)
    .replace(/(?:\b[\w-]{0,64}(?:api[_-]?key|secret|token|passwd|password|authorization|cookie)\b|密码|密钥|口令|令牌)["']?\s*(?:[:=：]|为|是)\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;，；。]+)/gi, HIDDEN)
    .replace(/\b[\w+.-]{1,16}:\/\/[^/\s]+:[^/\s]+@[^\s]+|[\w.+-]{1,64}@[\w.-]+\.[a-z]{2,}|\b1[3-9]\d{9}\b/gi, HIDDEN)
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:[a-z]:[\\/]Users[\\/]|\/(?:home|Users)\/)[^\s\\/]+/gi, HIDDEN)
    .trim()
}

export function isPrivate(value) {
  return value.includes(HIDDEN) || privateText(value) !== value.trim()
}

const TRANSIENT = /^(?:ok|yes|thanks?|hi|hello|你好|收到|继续(?:吧|执行)?|好的?|可以|谢谢|明白|嗯+|确认|开始吧|知道了|再试一次|刷新|重试|下一步|执行|去做吧|(?:npm|pnpm|yarn|git|mvn|gradle|node|npx|cd|ls|dir)\s+[^\n]+)[。！!？?，,.\s]*$/i

export function isTransient(text) {
  return TRANSIENT.test(text.trim())
    || /^(?:当前|现在|本次|今天)?(?:[a-z]盘|磁盘|内存|cpu)(?:目前|当前|现在)?(?:空闲|剩余|剩|使用|占用|可用|还有)\s*\d/i.test(text)
}

function realMessage(message) {
  const { role, source } = message ?? {}
  if (role !== 'user' && role !== 'assistant') return false
  if (source && source.kind !== (role === 'user' ? 'user' : 'model')) return false
  return Array.isArray(message.content) && message.content.some(block => block?.type === 'text' && block.text)
}

function textOf(message, injected) {
  return privateText(message.content
    .filter(block => block?.type === 'text' && typeof block.text === 'string' && !injected(block.text))
    .map(block => block.text.trim()).join('\n'))
}

// 自动任务也会生成 assistant 消息。只把真实用户发起的轮次纳入提炼。
function conversation(projected, injected) {
  let humanTurn = false
  return projected.filter(message => {
    if (message?.role === 'user' && ['schedule', 'agent-message', 'goal', 'session-auto-resume'].includes(message.source?.kind)) {
      humanTurn = false
    }
    if (!realMessage(message)) return false
    if (message.role === 'user') {
      if (!message.content.some(block => block?.type === 'text' && typeof block.text === 'string' && block.text.trim() && !injected(block.text))) return false
      humanTurn = true
    }
    return humanTurn
  })
}

export function manualTranscript(session, injected, limit) {
  let projected
  try { projected = session.deriveMessages() } catch { projected = [] }
  const rows = []
  for (const message of Array.isArray(projected) ? projected : []) {
    if (!realMessage(message)) continue
    const text = textOf(message, injected)
    if (text) rows.push(`${message.role === 'user' ? '用户' : '助手'}：${text}`)
  }
  const joined = rows.join('\n\n')
  if (joined.length <= limit) return { text: joined, messages: rows.length, truncated: false }
  const cut = '\n\n[中间省略]\n\n'
  const head = Math.min(Math.floor(limit / 3), rows.slice(0, 4).join('\n\n').length)
  return {
    text: joined.slice(0, head) + cut + joined.slice(-(limit - head - cut.length)),
    messages: rows.length, truncated: true,
  }
}

// DSH 可能重排或压缩历史。优先按稳定消息 id 定位，旧投影没有 id 才对正文取摘要。
function anchor(sessionId, message) {
  const key = message.id || JSON.stringify(message.content.filter(block => block?.type === 'text'))
  return createHash('sha256').update(`${sessionId}\0${message.role}\0${key}`).digest('hex').slice(0, 24)
}

export function incrementalTranscript(session, sessionId, cursor, injected, limit, traces) {
  const projected = session.deriveMessages()
  if (!Array.isArray(projected)) throw new Error('会话消息不可用')
  const messages = conversation(projected, injected)
  const previous = /^v1\.(\d+)\.([a-f0-9]{24})\.(\d+)\.(\d+)$/.exec(cursor)
  let index = 0
  let offset = 0
  if (previous) {
    const position = Number(previous[1]) - 1
    const match = message => message && anchor(sessionId, message) === previous[2]
    const found = match(messages[position]) ? position : messages.findLastIndex(match)
    // 压缩前的游标已经丢失时仅恢复最近一轮，避免全量重放和重复计分。
    if (found >= 0) offset = Number(previous[4])
    index = found >= 0 ? found + (offset ? 0 : 1) : Math.max(0, messages.findLastIndex(message => message.role === 'user'))
  }
  const rows = []
  let remaining = limit
  for (; index < messages.length; index++) {
    const message = messages[index]
    const text = textOf(message, injected).slice(offset)
    if (!text || isTransient(text)) {
      offset = 0
      continue
    }
    if (text.length > remaining && rows.length) break
    // 超长单条消息也要推进游标，下一批接着读取未处理的正文。
    if (text.length > limit) {
      const end = /[\uD800-\uDBFF]/.test(text[limit - 1]) ? limit - 1 : limit
      rows.push({ role: message.role, text: text.slice(0, end) })
      offset += end
      break
    }
    offset = 0
    rows.push({ role: message.role, text })
    remaining -= text.length + 32
  }
  const hasMore = index < messages.length
  const recent = (Array.isArray(traces) ? traces : []).filter(trace =>
    typeof trace?.sessionId === 'string' && trace.sessionId.replace(/^session-/, '') === sessionId.replace(/^session-/, '') && Array.isArray(trace.ids),
  ).slice(-20)
  const lastAt = Number(previous?.[3] || 0)
  const at = Math.max(lastAt, ...recent.map(trace => Number.isSafeInteger(trace.at) ? trace.at : 0))
  const injectedIds = new Set(recent.filter(trace => trace.at > lastAt || (!trace.at && !previous)).flatMap(trace => trace.ids))
  const count = offset ? index + 1 : index
  const next = count ? `v1.${count}.${anchor(sessionId, messages[count - 1])}.${at}.${offset}` : cursor
  return { rows, cursor: next, hasMore, injectedIds, recentIds: new Set(recent.flatMap(trace => trace.ids)) }
}
