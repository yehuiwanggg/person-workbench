/**
 * 主进程里被降级处理的异常也要留下证据。
 *
 * 这些路径通常有兜底（活动文件损坏就从空列表开始、配置损坏就回默认），
 * 但如果完全不记录，用户只能看到“功能没生效”，无法判断是磁盘、权限还是数据损坏。
 * 只写 scope 和错误本身，不把调用参数或凭据带进日志。
 */
export function logMainError(scope: string, error: unknown): void {
  const detail = error instanceof Error ? error.stack || error.message : String(error)
  console.error(`[person-workbench] ${scope}: ${detail}`)
}