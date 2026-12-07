/**
 * 卡片上只放短版本号：完整声明值（例如 `>=24.9.0 <25`）放在 title 里，
 * 避免长 semver 范围把 238px 的项目卡撑开。
 */
export function runtimeVersionLabel(value: string | null | undefined, maxLength = 12): string {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const cleaned = raw.replace(/^v(?=\d)/, '')
  const major = cleaned.match(/\d+(?:\.\d+)?/)?.[0] ?? ''
  if (major && cleaned.startsWith('>=')) return `≥${major}`
  if (major && cleaned.startsWith('<=')) return `≤${major}`
  const plain = cleaned.replace(/^[\^~]\s*/, '')
  if (plain.length <= maxLength) return plain
  return `${plain.slice(0, maxLength)}…`
}