// 多服务单服务启动：依赖模块有改动时先 install，再执行 spring-boot:run。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import { startService } from '../lib/workbench/services.js'
import { writeBuildStamp } from '../lib/maven-plan.js'

async function makeProject() {
  const root = await mkdtemp(join(tmpdir(), 'workbench-service-build-'))
  await mkdir(join(root, 'app'), { recursive: true })
  await mkdir(join(root, 'mod', 'src', 'main', 'java'), { recursive: true })
  await writeFile(join(root, 'pom.xml'), '<project><modules><module>app</module><module>mod</module></modules></project>')
  await writeFile(join(root, 'app', 'pom.xml'), '<project></project>')
  await writeFile(join(root, 'mod', 'pom.xml'), '<project></project>')
  await writeFile(join(root, 'mod', 'src', 'main', 'java', 'A.java'), 'class A {}')
  return root
}

function makeHost(root, options = {}) {
  const spawned = []
  const spawnOptions = []
  const handles = []
  const service = {
    key: 'app',
    name: 'app',
    command: 'mvn -pl app spring-boot:run',
    port: 0,
    ...(options.service || {}),
  }
  const host = {
    servers: new Map(),
    activity: [],
    project: () => ({ id: 'p1', path: root, shell: 'cmd' }),
    resolveProject: async () => {
      if (options.delay) await new Promise((resolve) => setTimeout(resolve, options.delay))
      return { detected: { services: [service] }, shell: 'cmd' }
    },
    envOf: () => ({}),
    async argvOf(command) {
      if (options.delay) await new Promise((resolve) => setTimeout(resolve, options.delay))
      return { argv: ['cmd', command] }
    },
    ctx: {
      get: (key) =>
        key === 'subprocess'
          ? {
              spawn: (options) => {
                spawned.push(options.argv[1])
                spawnOptions.push(options)
                const handle = {
                  pid: 123,
                  stdout: new EventEmitter(),
                  stderr: new EventEmitter(),
                  done: new Promise(() => {}),
                }
                handles.push(handle)
                return handle
              },
            }
          : null,
    },
    pushActivity() {},
    broadcastService() {},
  }
  return { host, spawned, spawnOptions, handles }
}

test('多服务启动时改动过的依赖模块先 install 再运行目标服务', async () => {
  const root = await makeProject()
  const { host, spawned } = makeHost(root)
  try {
    await startService.call(host, 'p1', 'app')
    assert.equal(spawned.length, 1)
    assert.match(spawned[0], /echo \[workbench\] build && mvn -pl mod -am -DskipTests install && echo \[workbench\] run && mvn -pl app spring-boot:run/)
    assert.equal(host.servers.get('p1::app').command, spawned[0])
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 20))
    await rm(root, { recursive: true, force: true })
  }
})

test('多服务启动时依赖模块未变化则不额外 install', async () => {
  const root = await makeProject()
  const { host, spawned } = makeHost(root)
  try {
    await writeBuildStamp(root, { mod: Date.now() + 60_000 })
    await startService.call(host, 'p1', 'app')
    assert.equal(spawned.length, 1)
    assert.equal(spawned[0], 'mvn -pl app spring-boot:run')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('嵌套模块路径启动时也会先 install 改动过的兄弟模块', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workbench-service-nested-'))
  const { host, spawned } = makeHost(root, {
    service: {
      key: 'ruoyi-modules/ruoyi-system',
      name: 'ruoyi-system',
      command: 'mvn -pl ruoyi-modules/ruoyi-system spring-boot:run',
    },
  })
  try {
    await mkdir(join(root, 'ruoyi-modules', 'ruoyi-system', 'src', 'main', 'java'), { recursive: true })
    await mkdir(join(root, 'common', 'src', 'main', 'java'), { recursive: true })
    await writeFile(join(root, 'pom.xml'), '<project><modules><module>ruoyi-modules</module><module>common</module></modules></project>')
    await writeFile(join(root, 'ruoyi-modules', 'pom.xml'), '<project><modules><module>ruoyi-system</module></modules></project>')
    await writeFile(join(root, 'ruoyi-modules', 'ruoyi-system', 'pom.xml'), '<project></project>')
    await writeFile(join(root, 'ruoyi-modules', 'ruoyi-system', 'src', 'main', 'java', 'A.java'), 'class A {}')
    await writeFile(join(root, 'common', 'pom.xml'), '<project></project>')
    await writeFile(join(root, 'common', 'src', 'main', 'java', 'B.java'), 'class B {}')
    await startService.call(host, 'p1', 'ruoyi-modules/ruoyi-system')
    assert.match(
      spawned[0],
      /echo \[workbench\] build && mvn -pl common -am -DskipTests install && echo \[workbench\] run && mvn -pl ruoyi-modules\/ruoyi-system spring-boot:run/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('并发重复启动同一个服务只 spawn 一次', async () => {
  const root = await makeProject()
  const { host, spawned } = makeHost(root, { delay: 20 })
  try {
    const [first, second] = await Promise.all([
      startService.call(host, 'p1', 'app'),
      startService.call(host, 'p1', 'app'),
    ])
    assert.equal(first, 'p1::app')
    assert.equal(second, 'p1::app')
    assert.equal(spawned.length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('启动服务时把请求里的环境变量传给子进程', async () => {
  const root = await makeProject()
  const { host, spawnOptions } = makeHost(root)
  try {
    await startService.call(host, 'p1', 'app', { MAVEN_OPTS: '-Dmaven.repo.local=D:/repo' })
    assert.equal(spawnOptions[0].env.MAVEN_OPTS, '-Dmaven.repo.local=D:/repo')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('项目正在构建时拒绝启动服务', async () => {
  const root = await makeProject()
  const { host, spawned } = makeHost(root)
  host.buildLocks = new Set([root])
  try {
    await assert.rejects(() => startService.call(host, 'p1', 'app'), /正在构建/)
    assert.equal(spawned.length, 0)
  } finally {
    host.buildLocks.clear()
    await rm(root, { recursive: true, force: true })
  }
})

test('没有端口配置的服务在出现启动日志后变为运行中', async () => {
  const root = await makeProject()
  const { host, handles } = makeHost(root)
  try {
    await startService.call(host, 'p1', 'app')
    handles[0].stdout.emit('data', 'Started ConsumerApplication in 1.2 seconds\n')
    const entry = host.servers.get('p1::app')
    const deadline = Date.now() + 5000
    while (entry.status !== 'running' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(entry.status, 'running')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
