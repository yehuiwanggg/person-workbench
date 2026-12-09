import { RemoteBridge } from './lib/bridge.js'
import { handleRequest, PREFIX } from './lib/router.js'

export const name = 'dsh-remote-bridge'

export function apply(ctx, config = {}) {
  const bridge = new RemoteBridge(ctx, config)

  // 审批监听必须随插件生命周期卸载；否则宿主退出时还会留下一个等待中的审批。
  ctx.effect(() => {
    bridge.start()
    return () => bridge.dispose()
  }, 'remote-bridge: approval listener')

  // webServer 是可选依赖：桌面工作台没有它时，桥内核仍然可以被加载和观察。
  ctx.inject(['webServer'], (inner) => {
    const webServer = inner.webServer
    if (!webServer || typeof webServer.register !== 'function') return
    const disposer = webServer.register({
      kind: 'prefix',
      path: PREFIX,
      handler: (req, res) => handleRequest(req, res, bridge),
    })
    inner.effect(() => disposer, 'remote-bridge: http routes')
  })

  return bridge
}

export { RemoteBridge }