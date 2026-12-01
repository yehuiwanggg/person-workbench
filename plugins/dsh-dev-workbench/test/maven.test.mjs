// Maven clean/install：命令必须可预期，且只允许真正的 Maven 工程触发。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { maven, mavenPlan } from '../lib/workbench/build.js'
import { handleServerRoute } from '../lib/routes/server.js'

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-maven-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('maven clean 使用固定生命周期命令', () => {
  assert.deepEqual(mavenPlan('clean'), [{ phase: 'maven-clean', command: 'mvn -q clean' }])
})

test('maven install 跳过测试并安装到本地仓库', () => {
  assert.deepEqual(mavenPlan('install'), [
    { phase: 'maven-install', command: 'mvn -q -DskipTests install' },
  ])
})

test('mavenPlan 拒绝未知目标', () => {
  assert.throws(() => mavenPlan('package'), /clean 或 install/)
})

test('maven 只对有 pom.xml 的目录执行，并转交 build job', async (t) => {
  const dir = await tempDir(t)
  await writeFile(join(dir, 'pom.xml'), '<project />')
  const calls = []
  const wb = {
    project: (id) => (id === 'p1' ? { id, path: dir } : null),
    build: async (...args) => {
      calls.push(args)
      return { id: 'job-1', kind: 'build', goal: 'install' }
    },
  }
  const result = await maven.call(wb, 'p1', 'install', { JAVA_HOME: 'C:\\jdk' })
  assert.equal(result.goal, 'install')
  assert.deepEqual(calls, [['p1', { JAVA_HOME: 'C:\\jdk' }, { goal: 'install' }]])
})

test('maven 拒绝没有 pom.xml 的目录', async (t) => {
  const dir = await tempDir(t)
  const wb = {
    project: (id) => (id === 'p1' ? { id, path: dir } : null),
    build: async () => {
      throw new Error('不应该执行 build')
    },
  }
  await assert.rejects(() => maven.call(wb, 'p1', 'clean'), /没有找到 pom.xml/)
})

test('/maven 校验目标并把 job 返回给前端', async () => {
  const calls = []
  const wb = {
    project: () => ({ id: 'p1' }),
    ensureProject: async () => ({ id: 'p1' }),
    maven: async (...args) => {
      calls.push(args)
      return { id: 'job-1', kind: 'build', goal: 'clean' }
    },
  }
  const res = {
    status: 0,
    body: '',
    writeHead(status) {
      this.status = status
    },
    end(body) {
      this.body = String(body)
    },
  }
  const handled = await handleServerRoute({
    route: '/maven',
    body: { path: 'D:\\proj', goal: 'clean', env: { JAVA_HOME: 'C:\\jdk' } },
    res,
    wb,
    deps: { sanitizeEnv: (env) => ({ ...env }), listArtifactSnapshots: async () => [] },
  })
  assert.equal(handled, true)
  assert.equal(res.status, 202)
  assert.deepEqual(calls, [['p1', 'clean', { JAVA_HOME: 'C:\\jdk' }]])
  assert.equal(JSON.parse(res.body).job.goal, 'clean')
})

test('/maven 拒绝非法目标', async () => {
  const res = {
    status: 0,
    body: '',
    writeHead(status) {
      this.status = status
    },
    end(body) {
      this.body = String(body)
    },
  }
  const handled = await handleServerRoute({
    route: '/maven',
    body: { path: 'D:\\proj', goal: 'package' },
    res,
    wb: {
      project: () => ({ id: 'p1' }),
      ensureProject: async () => ({ id: 'p1' }),
      maven: async () => {
        throw new Error('不应该执行')
      },
    },
    deps: { sanitizeEnv: (env) => env, listArtifactSnapshots: async () => [] },
  })
  assert.equal(handled, true)
  assert.equal(res.status, 400)
  assert.match(JSON.parse(res.body).error, /clean 或 install/)
})