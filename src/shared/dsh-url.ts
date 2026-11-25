const ANSI_PATTERN = /\u001b\[[0-9;]*m/g

export function stripAnsi(input: string): string {
  return input.replace(ANSI_PATTERN, '')
}

/**
 * DSH 启动后会把带 token 的本机地址打印到 stdout。
 * 解析时只认回环地址，避免把日志里别处的链接误当成引擎地址。
 */
export function parseDshUrl(input: string): string | null {
  const clean = stripAnsi(input)
  const match = clean.match(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/?\?token=[^\s"'<>]+/)
  if (!match) return null
  return match[0].replace(/[),.;]+$/, '')
}