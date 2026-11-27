/**
 * 判断一个监听端口是否可以算作「本次启动成功」。
 *
 * 背景：端口能连上只能说明有人在监听，不能说明是刚刚启动的子进程。
 * 如果启动前端口就已经被占用，旧实例会让探针立刻成功；若此时直接标 running，
 * 前端会先打开旧页面，随后新进程才报 EADDRINUSE。这里把判定收成纯函数，
 * 便于单独覆盖「预先占用 / 已释放 / 子进程已退出」这些边界。
 */
export function canClaimPort({
  initialPortOpen,
  portReleased,
  portHint,
  port,
  childAlive,
  status,
}) {
  if (!childAlive || status === 'exited' || status === 'stopped') return false
  // 启动前就被占用的同一个端口，必须先观察到释放，否则一律不认领。
  if (initialPortOpen && !portReleased && port === portHint) return false
  return true
}