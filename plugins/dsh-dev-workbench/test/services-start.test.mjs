// 多服务单服务启动：依赖模块有改动时先 install，再执行 spring-boot:run。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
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

function makeHost(root) {
  const spawned = []
  const service = {
    key: 'app',
    name: 'app',
    command: 'mvn -pl app spring-boot:run',
    port: 0,
  }
  const host = {
    servers: new Map(),
    activity: [],
    project: () => ({ id: 'p1', path: root, shell: 'cmd' }),
    resolveProject: async () => ({ detected: { services: [service] }, shell: 'cmd' }),
    envOf: () => ({}),
    async argvOf(command) {
      return { argv: ['cmd', command] }
    },
    ctx: {
      get: (key) =>
        key === 'subprocess'
          ? {
              spawn: (options) => {
                spawned.push(options.argv[1])
                return {
                  pid: 123,
                  stdout: { on() {} },
                  stderr: { on() {} },
                  done: new Promise(() => {}),
                }
              },
            }
          : null,
    },
    pushActivity() {},
    broadcastService() {},
  }
  return { host, spawned }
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
