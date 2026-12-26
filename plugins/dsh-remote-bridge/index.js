import { RemoteBridge } from './lib/bridge.js'
import { BridgeControlFile } from './lib/control-file.js'
import { handleRequest, PREFIX } from './lib/router.js'
import { join } from 'node:path'

export const name = 'dsh-remote-bridge'

export function apply(ctx, config = {}) {
  const bridge = new RemoteBridge(ctx, config)
  const remoteDir = typeof config.remoteDir === 'string' && config.remoteDir !== ''
    ? config.remoteDir
    : (typeof process.env.PERSON_WORKBENCH_REMOTE_DIR === 'string' ? process.env.PERSON_WORKBENCH_REMOTE_DIR : '')
  const controlFile = remoteDir === '' ? null : new BridgeControlFile(remoteDir)
  if (controlFile !== null) bridge.controlToken = controlFile.token
  // 定时任务与桥控制文件同目录，随 DSH profile 持久化。
  if (remoteDir !== '') bridge.initSchedules(join(remoteDir, 'schedules.json'))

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
      // DSH 0.3 起 webServer 路由默认要求登录 cookie；手机网关只带桥的
      // control.json Bearer token，不持有 DSH cookie。路由自身仍强制校验
      // Host 与 Bearer token（见 lib/router.js），因此这里显式声明匿名路由。
      auth: 'anonymous',
      handler: (req, res) => handleRequest(req, res, bridge),
    })
    inner.effect(() => disposer, 'remote-bridge: http routes')

    if (controlFile !== null) {
      inner.effect(() => {
        const port = typeof webServer.port === 'number' ? webServer.port : 0
        if (port > 0) {
          // 设备页通过同一个 DSH webServer 的本机回环访问开发工作台路由。
          bridge.webServerPort = port
          controlFile.write(port)
        }
        return () => controlFile.dispose()
      }, 'remote-bridge: control file')
    }
  })

  return bridge
}

export { RemoteBridge }
