// 独立的本机网关。它不占用 DSH webServer 的端口，App 只需要一个固定地址
// （默认 127.0.0.1:8791）就能联调；桥的端口/token 由 control.json 动态发现。
import { createServer } from 'node:http'
import { BridgeControlReader } from './lib/control-reader.js'
import { BridgeUpstream } from './lib/upstream.js'
import { handleRequest } from './lib/router.js'

export const name = 'dsh-remote-gateway'
const DEFAULT_PORT = 8791

function resolvePort(config) {
  const fromEnv = Number(process.env.PERSON_WORKBENCH_GATEWAY_PORT)
  if (Number.isSafeInteger(fromEnv) && fromEnv > 0 && fromEnv < 65_536) return fromEnv
  if (Number.isSafeInteger(config.port) && config.port > 0 && config.port < 65_536) return config.port
  return DEFAULT_PORT
}

export function apply(ctx, config = {}) {
  const remoteDir = typeof config.remoteDir === 'string' && config.remoteDir !== ''
    ? config.remoteDir
    : (typeof process.env.PERSON_WORKBENCH_REMOTE_DIR === 'string' ? process.env.PERSON_WORKBENCH_REMOTE_DIR : '')
  const reader = new BridgeControlReader(remoteDir, config)
  const upstream = new BridgeUpstream(reader, config)
  const port = resolvePort(config)
  const state = { port, listening: false, error: null }
  const server = createServer((req, res) => {
    void handleRequest(req, res, upstream)
  })
  server.on('error', (error) => {
    state.error = error instanceof Error ? error.message : String(error)
    console.warn(`[remote-gateway] 监听 ${port} 失败：${state.error}`)
  })

  ctx.effect(() => {
    server.listen(port, '127.0.0.1', () => {
      state.listening = true
      state.error = null
    })
    return () => {
      state.listening = false
      server.close()
    }
  }, 'remote-gateway: http server')

  return { upstream, reader, state }
}

export { BridgeUpstream, BridgeControlReader }
