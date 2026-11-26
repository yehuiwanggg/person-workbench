/**
 * 判断壳传给 Host 代理的路由是否安全。
 *
 * 代理会把路由拼在固定的 `/dsh-dev-workbench` 前缀后面，所以 pathname 里出现
 * `..`（含反复编码）就会借 URL 归一化逃出前缀。query 里允许出现 Windows 路径，
 * 但只能作为参数值，不参与 URL 归一化，因此只检查 `?` 前的部分。
 */
export function isSafeHostRoute(route: string): boolean {
  if (!route.startsWith('/') || route.includes('://')) return false
  const pathname = route.split('?')[0]
  if (pathname.includes('\\')) return false

  let decoded = pathname
  for (let round = 0; round < 3; round += 1) {
    let next: string
    try {
      next = decodeURIComponent(decoded)
    } catch {
      // 非法编码不放到 Host 层再猜；直接拒绝。
      return false
    }
    if (next === decoded) break
    decoded = next
  }
  if (decoded.includes('\\')) return false
  return !decoded.split(/[\\/]/).some((segment) => segment === '..')
}