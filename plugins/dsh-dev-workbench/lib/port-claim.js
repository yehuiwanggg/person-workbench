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
/**
 * 启动前端口就已经在监听、且一直没释放时，是否按「外部进程已在运行」处理。
 *
 * 背景：用户常常先在别处（IDEA / 上一次工作台会话）把后端跑起来，再回来点「启动」。
 * 旧逻辑只接受「先观察到端口释放、再由本次进程接管」，于是一直等下去，界面永久停在
 * 「启动中」——而那个端口其实正在正常服务。等够一小段时间（默认 10 秒）后，如果端口
 * 仍然可连、本次子进程也还活着，就如实标成「运行中（外部进程）」：不是本次启动的进程，
 * 但服务确实可用。子进程随后若报 EADDRINUSE 退出，状态会照常翻成「已退出」。
 */
export function shouldAdoptExternalPort({
  initialPortOpen,
  portReleased,
  reachable,
  childAlive,
  waitedMs,
  graceMs = 10_000,
}) {
  if (!initialPortOpen || portReleased || !reachable || !childAlive) return false
  return waitedMs >= graceMs
}
