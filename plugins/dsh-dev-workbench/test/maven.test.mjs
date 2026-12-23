// Maven clean/install：命令必须可预期，且只允许真正的 Maven 工程触发。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build, maven, mavenPlan } from '../lib/workbench/build.js'
import { runCommand } from '../lib/workbench/server.js'
import { handleServerRoute } from '../lib/routes/server.js'
import { normalizeProject } from '../lib/workbench/common.js'
import { readBuildStamp } from '../lib/maven-plan.js'

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-maven-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('maven clean 使用固定生命周期命令', () => {
  assert.deepEqual(mavenPlan('clean'), [{ phase: 'maven-clean', command: 'mvn clean' }])
})

test('maven install 跳过测试并安装到本地仓库', () => {
  assert.deepEqual(mavenPlan('install'), [
    { phase: 'maven-install', command: 'mvn -DskipTests install' },
  ])
})

test('mavenPlan 拒绝未知目标', () => {
  assert.throws(() => mavenPlan('package'), /clean 或 install/)
})

test('退役的部署、发布和部署回滚入口不再处理请求', async () => {
  for (const route of ['/deploy', '/publish', '/rollback']) {
    const handled = await handleServerRoute({ route, body: {}, res: {}, wb: {}, deps: {} })
    assert.equal(handled, false, route)
  }
})

test('旧项目部署配置被忽略，构建命令与项目路径仍可读取', () => {
  const project = normalizeProject({
    path: 'D:/work/sample',
    buildCommand: 'mvn -DskipTests package',
    deployCommand: 'legacy-deploy',
    jenkinsToken: 'obsolete-test-value',
    targets: [{ id: 'legacy', type: 'ssh-deploy' }],
  })
  assert.equal(project.path, 'D:/work/sample')
  assert.equal(project.buildCommand, 'mvn -DskipTests package')
  for (const key of ['deployCommand', 'jenkinsToken', 'targets']) {
    assert.equal(Object.hasOwn(project, key), false, key)
  }
})

test('runCommand 把 stdout/stderr 增量交给 onOutput', async () => {
  const stdout = new EventEmitter()
  const stderr = new EventEmitter()
  const wb = {
    ctx: {
      get: () => ({
        spawn: () => ({
          stdout,
          stderr,
          done: new Promise((resolve) => setTimeout(() => resolve({ exitCode: 0 }), 10)),
        }),
      }),
    },
  }
  const chunks = []
  const pending = runCommand.call(wb, ['mvn', 'clean'], 'D:\\proj', 'build', '', {
    onOutput: (text) => chunks.push(text),
  })
  stdout.emit('data', '[INFO] one\n')
  stderr.emit('data', '[ERROR] two\n')
  const result = await pending
  assert.deepEqual(chunks, ['[INFO] one\n', '[ERROR] two\n'])
  assert.match(result.output, /one/)
  assert.match(result.output, /two/)
})

test('runCommand 按 GBK 解码 Windows Maven 输出', async () => {
  const stdout = new EventEmitter()
  const stderr = new EventEmitter()
  const wb = {
    ctx: {
      get: () => ({
        spawn: () => ({
          stdout,
          stderr,
          done: new Promise((resolve) => setTimeout(() => resolve({ exitCode: 0 }), 10)),
        }),
      }),
    },
  }
  const pending = runCommand.call(wb, ['mvn', 'validate'], 'D:\\proj', 'build', '')
  // "YSHOP商城管理系统" 的 GBK 字节；Maven 在中文 Windows 上按这个编码写 stdout。
  stdout.emit('data', Buffer.concat([Buffer.from('YSHOP '), Buffer.from('c9ccb3c7b9dcc0edcfb5cdb3', 'hex')]))
  const result = await pending
  assert.match(result.output, /YSHOP 商城管理系统/)
})

test('build 结束前就能从 job.output 读到增量日志', async () => {
  const jobs = []
  const wb = {
    project: () => ({ id: 'p1', path: 'D:\\proj', name: 'demo' }),
    resolveProject: async () => ({}),
    performBuild: async (_project, _resolved, _env, options) => {
      options.onOutput('[INFO] compiling\n')
      return {
        command: 'mvn clean',
        phases: ['maven-clean'],
        code: 0,
        duration: 50,
        artifacts: [],
        snapshot: null,
        output: '[INFO] compiling\n',
        ok: true,
      }
    },
    jobs,
    broadcast: () => {},
    pushActivity: () => {},
    notifyIfEnabled: async () => {},
  }
  const job = await build.call(wb, 'p1', {}, { goal: 'clean' })
  while (job.status === 'running') await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(job.status, 'success')
  assert.match(job.output, /compiling/)
})

test('构建抛出异常时保留异常详情，不被收尾日志覆盖', async () => {
  const jobs = []
  const wb = {
    project: () => ({ id: 'p1', path: 'D:\\proj', name: 'demo' }),
    resolveProject: async () => ({}),
    performBuild: async (_project, _resolved, _env, options) => {
      options.onOutput('[INFO] compiling\n')
      throw new Error('mvn exited 1')
    },
    jobs,
    broadcast: () => {},
    pushActivity: () => {},
    notifyIfEnabled: async () => {},
  }
  const job = await build.call(wb, 'p1', {}, { goal: 'clean' })
  while (job.status === 'running') await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(job.status, 'failure')
  assert.match(job.output, /compiling/)
  assert.match(job.output, /mvn exited 1/)
})

test('同一项目已有构建时拒绝并发，结束后释放锁', async () => {
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const wb = {
    project: () => ({ id: 'p1', path: 'D:\\proj', name: 'demo' }),
    resolveProject: () => gate,
    performBuild: async () => ({
      command: 'mvn clean',
      phases: ['maven-clean'],
      code: 0,
      duration: 10,
      artifacts: [],
      snapshot: null,
      output: '',
      ok: true,
    }),
    jobs: [],
    buildLocks: new Set(),
    broadcast: () => {},
    pushActivity: () => {},
    notifyIfEnabled: async () => {},
  }
  const first = build.call(wb, 'p1', {}, { goal: 'clean' })
  await assert.rejects(() => build.call(wb, 'p1', {}, { goal: 'install' }), /已有构建任务/)
  release({})
  const job = await first
  while (job.status === 'running') await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(job.status, 'success')
  assert.equal(wb.buildLocks.size, 0)
  const again = await build.call(wb, 'p1', {}, { goal: 'clean' })
  while (again.status === 'running') await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(again.status, 'success')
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

test('有服务运行或启动中时拒绝 Maven 构建并释放锁', async () => {
  const wb = {
    project: () => ({ id: 'p1', path: 'D:\\proj', name: 'demo' }),
    resolveProject: async () => ({ detected: { framework: 'spring' } }),
    performBuild: async () => {
      throw new Error('不应该执行构建')
    },
    jobs: [],
    buildLocks: new Set(),
    hasActiveServiceRuns: () => true,
    broadcast: () => {},
    pushActivity: () => {},
    notifyIfEnabled: async () => {},
  }
  await assert.rejects(() => build.call(wb, 'p1', {}, { goal: 'clean' }), /正在运行或启动/)
  assert.equal(wb.buildLocks.size, 0)
  assert.equal(wb.jobs.length, 0)
})

test('Maven install 成功后刷新构建基线并记录仓库', async (t) => {
  const dir = await tempDir(t)
  await writeFile(join(dir, 'pom.xml'), '<project><modules><module>mod</module></modules></project>')
  await mkdir(join(dir, 'mod', 'src', 'main', 'java'), { recursive: true })
  await writeFile(join(dir, 'mod', 'pom.xml'), '<project/>')
  await writeFile(join(dir, 'mod', 'src', 'main', 'java', 'A.java'), 'class A {}')
  const wb = {
    project: () => ({ id: 'p1', path: dir, name: 'demo' }),
    resolveProject: async () => ({}),
    performBuild: async () => ({
      command: 'mvn -DskipTests install',
      phases: ['maven-install'],
      code: 0,
      duration: 10,
      artifacts: [],
      snapshot: null,
      output: '',
      ok: true,
    }),
    jobs: [],
    buildLocks: new Set(),
    broadcast: () => {},
    pushActivity: () => {},
    notifyIfEnabled: async () => {},
  }
  const job = await build.call(wb, 'p1', { MAVEN_OPTS: '-Dmaven.repo.local=D:/repo' }, { goal: 'install' })
  while (job.status === 'running') await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(job.status, 'success')
  const stamp = await readBuildStamp(dir, { repo: 'D:/repo' })
  assert.ok(stamp && stamp.mod > 0)
})
