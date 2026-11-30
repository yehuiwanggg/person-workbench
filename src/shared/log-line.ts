/**
 * 运行日志的按行着色。
 *
 * 日志在插件入口已经被 stripAnsi 处理成纯文本，这里只做保守的关键词分类：
 * 宁可少标，也不要把正常输出染红。堆栈行（at ...、Caused by:）单独识别，
 * 避免只有第一行异常是红色、后面的调用栈保持灰色。
 */
export type LogTone = 'error' | 'warn' | 'success'

const STACK_LINE = /^\s*(?:at\s+\S|\.\.\.\s+\d+\s+more\b)/i
const ERROR_LINE =
  /\b(?:ERROR|FATAL|SEVERE)\b|\b\w*(?:Exception|Error)\b|Caused by:|\bERR_[A-Z0-9_]+\b|\b(?:Failed|Failure)\b|错误|异常|失败/i
const WARN_LINE = /\bWARN(?:ING)?\b|警告/i
const SUCCESS_LINE =
  /BUILD SUCCESS|Compiled successfully|ready in \d|Listening on\b|Started .+ in [\d.]+ seconds|successfully (?:started|compiled|built)|端口 \d+ 已就绪/i

export function logLineTone(line: string): LogTone | null {
  const text = line.trim()
  if (!text) return null
  if (STACK_LINE.test(line) || ERROR_LINE.test(text)) return 'error'
  if (WARN_LINE.test(text)) return 'warn'
  if (SUCCESS_LINE.test(text)) return 'success'
  return null
}