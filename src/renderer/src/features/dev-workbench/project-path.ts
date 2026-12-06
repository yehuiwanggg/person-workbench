export function pathKey(value: string): string {
  // 统一分隔符再比较：localStorage / 复制粘贴可能带双反斜杠或正斜杠，
  // 直接按字符串比会生成两个同名 tab。
  return value
    .trim()
    .replace(/[\\/]+/g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase()
}

export function samePath(left?: string | null, right?: string | null): boolean {
  if (!left || !right) return false
  return pathKey(left) === pathKey(right)
}
