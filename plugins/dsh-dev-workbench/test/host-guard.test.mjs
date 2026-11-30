// Host 白名单：本机回环地址放行，外部域名一律 403。
//
// 背景：DNS rebinding 的攻击页把自己的域名解析到 127.0.0.1，socket 仍然是本机，
// 只靠 isLoopback 拦不住；能区分请求原本发给谁的就只剩 Host 头。这里用真实
// http server 跑插件注册的 handler，避免只测一个被手工构造的 req 对象。
import { createServer, request } from 'node:http'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

const failures = []
const check = (label, condition, detail) => {
  if (condition) console.log('  ok   ' + label)
  else {
    console.log('  FAIL ' + label + (detail ? ' → ' + detail : ''))
    failures.push(label)
  }
}

// 让 index.js 把状态写到临时目录，别碰真实 DSH_HOME。
const testHome = join(tmpdir(), `pw-host-guard-${process.pid}`)
process.env.DSH_HOME = testHome

// ---- 打桩宿主 ctx：只需要 webServer.register 拿住 handler ----
let routeHandler = null
const effects = []

const ctx = {
  effect(fn, name) {
    effects.push({ fn, name })
    try {
      fn()
    } catch (error) {
      console.log('effect 抛错：', name, String(error && error.message))
    }
    return () => {}
  },
  on() {
    return () => {}
  },
  inject(_deps, cb) {
    try {
      cb({
        webServer: {
          register(definition) {
            routeHandler = definition && definition.handler
            return () => {}
          },
        },
        effect(fn) {
          effects.push({ fn, name: 'inner' })
          try {
            fn()
          } catch { /* 测试桩忽略 */ }
          return () => {}
        },
      })
    } catch (error) {
      console.log('inject 抛错：', String(error && error.message))
    }
  },
  locale: { getLocale: () => 'zh', register: () => {} },
  slots: { inject: (_name, cb) => cb(), register: () => () => {} },
  get() {
    return undefined
  },
}

apply(ctx, {})
await new Promise((resolve) => setTimeout(resolve, 300))
check('注册了路由处理函数', typeof routeHandler === 'function')

const server = createServer((req, res) => {
  Promise.resolve(routeHandler(req, res)).catch((error) => {
    if (!res.headersSent) res.writeHead(500)
    res.end(String(error && error.message))
  })
})
await new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(0, '127.0.0.1', resolve)
})
const port = server.address().port

/** host 传 null 表示完全不带 Host 头（http.request 默认会自动补）。 */
function call(host) {
  return new Promise((resolve, reject) => {
    const options = {
      host: '127.0.0.1',
      port,
      path: '/dsh-dev-workbench/state',
      method: 'GET',
      setHost: host !== null,
      headers: host === null ? {} : { host },
    }
    const req = request(options, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        body += chunk
      })
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

const allowed = [
  `127.0.0.1:${port}`,
  `localhost:${port}`,
  `LOCALHOST:${port}`,
  `[::1]:${port}`,
]
for (const host of allowed) {
  const result = await call(host)
  check(`放行 ${host}`, result.status === 200, String(result.status) + ' ' + result.body.slice(0, 80))
}

const rejected = [
  [`evil.example:${port}`, '外部域名'],
  [`127.0.0.1.evil.example:${port}`, '仿冒回环前缀'],
  [`127.0.0.1:1`, '端口不一致'],
]
for (const [host, label] of rejected) {
  const result = await call(host)
  check(`拒绝 ${label}（${host}）`, result.status === 403, String(result.status))
}

const noHost = await call(null)
// HTTP/1.1 缺 Host 时 Node 自己就回 400；HTTP/1.0 会进到 handler 由白名单回 403。
check('拒绝缺少 Host', noHost.status === 400 || noHost.status === 403, String(noHost.status))

// 显式远程模式保留原行为：跳过 Host 检查。
process.env.DSH_DEV_WORKBENCH_ALLOW_REMOTE = '1'
const remote = await call(`evil.example:${port}`)
check('ALLOW_REMOTE=1 时跳过 Host 检查', remote.status === 200, String(remote.status))
delete process.env.DSH_DEV_WORKBENCH_ALLOW_REMOTE

await new Promise((resolve) => server.close(resolve))
await rm(testHome, { recursive: true, force: true })

console.log(failures.length ? `\n结果：${failures.length} 项失败` : '\n结果：全部通过')
// Workbench 的 setInterval 会让进程一直活着，测完直接退出。
process.exit(failures.length ? 1 : 0)
