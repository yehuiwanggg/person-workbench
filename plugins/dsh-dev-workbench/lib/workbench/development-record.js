import { eventTime, userMessageText } from './common.js'

function safeText(text) {
  return text
    .replace(/-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|$)/g, '[私钥已隐藏]')
    .replace(/\b(bearer\s+)[\w./+=-]+/gi, '$1[已隐藏]')
    .replace(/\b((?:[\w-]*API[_-]?KEY|[\w-]*TOKEN|[\w-]*SECRET|[\w-]*PASSWORD)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[已隐藏]')
    .slice(0, 8000)
}

// 只投影可公开回看的动作。工具参数、工具输出和推理内容不进入档案。
export function projectRecordEvent(wb, sessionId, event) {
  if (!Number.isSafeInteger(event?.seq) || event.seq < 0) return null
  const entry = (kind, text = '') => ({
    sessionId, sequence: event.seq, at: eventTime(event) || Date.now(), kind, text,
  })
  const data = event.data ?? {}
  switch (event.type) {
    case 'user/message': {
      const origin = data.message?.source?.kind ?? data.source?.kind
      if (origin && origin !== 'user') return null
      const text = userMessageText(data).trim()
      return text ? entry('prompt', safeText(text)) : null
    }
    case 'turn/start':
      return entry('start')
    case 'turn/end': {
      const reason = data.reason?.kind
      return entry('end', reason === 'completed' ? '已结束' : reason === 'error' ? '执行失败'
        : reason === 'cancel' || reason === 'cancelled' ? '已取消' : '结果未确认')
    }
    case 'assistant/message': {
      const blocks = data.message?.content
      if (!Array.isArray(blocks)) return null
      const text = blocks.filter((block) => block?.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text).join('\n').trim()
      return text ? entry('result', safeText(text)) : null
    }
    case 'tool/call':
      return typeof data.name === 'string' ? entry('tool', data.name.slice(0, 160)) : null
    case 'workspace/changes': {
      const summary = wb.ctx.get('workspaceChanges')?.summary?.(sessionId, event.seq)
      const total = summary?.total ?? summary?.files?.length
      return Number.isInteger(total) && total > 0 ? entry('files', `${total} 个文件有改动`) : null
    }
    default:
      return null
  }
}
