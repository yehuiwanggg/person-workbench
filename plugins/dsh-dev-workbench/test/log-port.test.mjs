import test from 'node:test'
import assert from 'node:assert/strict'
import { loggedPortOf } from '../lib/log-port.js'

test('reads vite style banners with an explicit host', () => {
  assert.deepEqual(loggedPortOf('  Local:   http://127.0.0.1:5173/'), { host: '127.0.0.1', port: 5173 })
  assert.deepEqual(loggedPortOf('  ➜  Local:   http://localhost:3000/'), { host: 'localhost', port: 3000 })
  assert.deepEqual(loggedPortOf('  Local:   http://[::1]:5174/'), { host: '::1', port: 5174 })
  // 0.0.0.0 是监听地址，不是能直接访问的地址，统一折成回环。
  assert.deepEqual(loggedPortOf('web server listening on 0.0.0.0:8080'), { host: '127.0.0.1', port: 8080 })
})

test('reads spring boot style banners that only print a port', () => {
  assert.deepEqual(
    loggedPortOf("2026-12-04T13:41:02.511+08:00  INFO 14832 --- [main] o.s.b.w.embedded.tomcat.TomcatWebServer  : Tomcat started on port 17888 (http) with context path ''"),
    { host: '127.0.0.1', port: 17888 },
  )
  assert.deepEqual(loggedPortOf('Netty started on port 8081'), { host: '127.0.0.1', port: 8081 })
  assert.deepEqual(loggedPortOf('Undertow started on port 9000 (http)'), { host: '127.0.0.1', port: 9000 })
})

test('ignores lines that merely mention a port', () => {
  // 定时任务/接口日志里会带端口，但不是“我在监听”，不能据此认领。
  assert.equal(loggedPortOf('[PLUS]结束请求 -> URL[/ai/voice/speech],耗时[3037]毫秒'), null)
  assert.equal(loggedPortOf('server.port = 17888'), null)
  // java 的 JDBC 地址里有 ://127.0.0.1:3306，不能把数据库端口服务端口。
  assert.equal(loggedPortOf('jdbc:mysql://127.0.0.1:3306/ruoyi?useUnicode=true'), null)
  assert.equal(loggedPortOf('connecting to 127.0.0.1:17888'), null)
  assert.equal(loggedPortOf(''), null)
  assert.equal(loggedPortOf(null), null)
})

test('rejects out of range ports from a banner', () => {
  assert.equal(loggedPortOf('http://127.0.0.1:99999/'), null)
  assert.equal(loggedPortOf('Tomcat started on port 0'), null)
})