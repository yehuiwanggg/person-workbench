// 多服务「全部启动」的失败与取消行为：不启动后续服务、收掉已启动的服务、留下活动记录。
// 这层用假 host 驱动真实 startAllServices，不 spawn 进程。
import test from 'node:test'
import assert from 'node:assert/strict'
import { startAllServices, stopAllServices } from '../lib/workbench/services.js'
import { stopAll } from '../lib/workbench/server.js'

function makeHost() {
  const host = {
    servers: new Map(),
    activity: [],
    started: [],
    stopped: [],
    project(id) {
      return { id, path: 'D:/demo', detected: null }
    },
    async resolveProject() {
      return {
        detected: {
          services: [
            { key: 'svc-a', name: 'svc-a', port: 4101 },
            { key: 'svc-b', name: 'svc-b', port: 4102 },
          ],
          infra: [],
        },
      }
    },
    async startService(id, key) {
      host.started.push(key)
      const runId = `${id}::${key}`
      host.servers.set(runId, {
        serviceKey: key,
        serviceName: key,
        status: 'starting',
        logs: [],
        port: 0,
        startedAt: Date.now(),
      })
      // 启动即退出：模拟依赖缺失时的快速失败。
      setTimeout(() => {
        const entry = host.servers.get(runId)
        if (entry) entry.status = 'exited'
      }, 20)
      return runId
    },
    async stopServer(id) {
      host.stopped.push(id)
      host.servers.delete(id)
      return true
    },
    pushActivity(event) {
      host.activity.push(event)
    },
    broadcast() {},
    broadcastService() {},
    serverState() {
      return {}
    },
  }
  host.startAllServices = startAllServices
  host.stopAllServices = stopAllServices
  return host
}

test('startAll 遇到服务退出时快速失败，保留失败记录供排查', async () => {
  const host = makeHost()
  host.startAllServices('p1')
  await new Promise((resolve) => setTimeout(resolve, 1800))
  assert.deepEqual(host.started, ['svc-a'], '不应继续启动后面的服务')
  assert.deepEqual(host.stopped, [], '失败的服务本身要保留，供面板查看已退出和日志')
  assert.equal(host.servers.get('p1::svc-a')?.status, 'exited')
  assert.equal(host.activity.length, 1)
  assert.equal(host.activity[0].title, '多服务启动中断')
  assert.match(host.activity[0].detail, /svc-a 启动失败/)
})

test('stopAll 取消后台串行启动', async () => {
  const host = makeHost()
  host.startAllServices('p2')
  // 第一个服务还在 starting，等待期最长 180s；这里模拟用户点停止全部。
  await host.stopAllServices('p2')
  await new Promise((resolve) => setTimeout(resolve, 900))
  assert.ok(host.started.length <= 1, '取消后最多只允许已发起的那一个服务')
  assert.ok(!host.started.includes('svc-b'), '取消后不再启动下一个服务')
  assert.equal(host.activity.length, 0, '用户主动停止不应记成启动失败')
})

test('应用退出时的 stopAll 会先取消后台的全部启动', async () => {
  const host = makeHost()
  const op = { cancelled: false }
  host.serviceOps = new Map([['p3', op]])
  host.servers.set('p3::svc-a', {
    serviceKey: 'svc-a',
    serviceName: 'svc-a',
    status: 'starting',
    logs: [],
    port: 0,
  })
  await stopAll.call(host)
  assert.equal(op.cancelled, true)
  assert.deepEqual(host.stopped, ['p3::svc-a'])
})
