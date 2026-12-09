/** 控制面地址规范化：独立成模块，便于单测且不引入 Electron 依赖。 */

export function normalizeServerUrl(raw: string): string {
  const value = raw.trim()
  if (!value) throw new Error('请填写控制面地址')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('控制面地址格式不正确')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('控制面地址只支持 http / https')
  }
  url.hash = ''
  url.search = ''
  return url.toString().replace(/\/$/, '')
}
