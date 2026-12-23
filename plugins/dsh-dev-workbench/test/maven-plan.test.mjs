import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  collectModules,
  mavenRepoOf,
  moduleNeedsInstall,
  parseModules,
  planSpringInstall,
  readBuildStamp,
  refreshBuildStamp,
  runModuleOf,
  writeBuildStamp,
} from '../lib/maven-plan.js'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pw-maven-plan-'))
  return root
}

async function writeModule(root, name, files) {
  for (const [rel, text] of Object.entries(files)) {
    const full = join(root, name, rel)
    await mkdir(join(full, '..'), { recursive: true })
    await writeFile(full, text, 'utf8')
  }
}

async function age(path, ms) {
  const at = new Date(Date.now() - ms)
  await utimes(path, at, at)
}

test('parses module names from an aggregator pom', () => {
  const pom = '<project><modules><module>ruoyi-admin</module><module>ruoyi-common</module></modules></project>'
  assert.deepEqual(parseModules(pom), ['ruoyi-admin', 'ruoyi-common'])
  assert.deepEqual(parseModules(''), [])
})

test('reads the run module out of a spring-boot:run command', () => {
  assert.equal(runModuleOf('mvn -pl ruoyi-admin spring-boot:run'), 'ruoyi-admin')
  assert.equal(runModuleOf('mvn -pl a,b spring-boot:run'), 'a,b')
  assert.equal(runModuleOf('mvn -pl ruoyi-modules/ruoyi-system spring-boot:run'), 'ruoyi-modules/ruoyi-system')
  assert.equal(runModuleOf('mvn -pl org.example:ruoyi-auth spring-boot:run'), 'org.example:ruoyi-auth')
  assert.equal(runModuleOf('mvn spring-boot:run'), '')
})

test('a module with no sources never needs installing', async () => {
  const root = await fixture()
  try {
    await writeModule(root, 'parent-only', { 'pom.xml': '<project/>' })
    assert.equal(await moduleNeedsInstall(join(root, 'parent-only')), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('sources without compiled classes need installing', async () => {
  const root = await fixture()
  try {
    await writeModule(root, 'common', { 'src/main/java/A.java': 'class A {}' })
    assert.equal(await moduleNeedsInstall(join(root, 'common')), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('sources older than classes skip installing; newer ones trigger it', async () => {
  const root = await fixture()
  try {
    const module = join(root, 'system')
    await writeModule(root, 'system', { 'src/main/java/A.java': 'class A {}', 'target/classes/A.class': 'x' })
    await age(join(module, 'target', 'classes', 'A.class'), 60_000)
    await age(join(module, 'src', 'main', 'java', 'A.java'), 10_000)
    // 类文件比源码还老：说明源码改过，要重装
    assert.equal(await moduleNeedsInstall(module), true)

    await age(join(module, 'src', 'main', 'java', 'A.java'), 120_000)
    await age(join(module, 'target', 'classes', 'A.class'), 10_000)
    assert.equal(await moduleNeedsInstall(module), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('plans an install only for changed sibling modules, never the run module', async () => {
  const root = await fixture()
  try {
    await writeFile(join(root, 'pom.xml'), '<modules><module>app</module><module>common</module><module>system</module></modules>', 'utf8')
    // app 自己改过：spring-boot:run 会编译它，不用 install
    await writeModule(root, 'app', { 'src/main/java/App.java': 'class App {}' })
    await age(join(root, 'app', 'src', 'main', 'java', 'App.java'), 1000)
    await writeModule(root, 'common', { 'src/main/java/C.java': 'class C {}' })
    await writeModule(root, 'system', { 'src/main/java/S.java': 'class S {}', 'target/classes/S.class': 'x' })
    await age(join(root, 'system', 'target', 'classes', 'S.class'), 60_000)

    const plan = await planSpringInstall({ root, command: 'mvn -pl app spring-boot:run', modules: ['app', 'common', 'system'], stamp: { app: Date.now() + 60_000, common: 0, system: 0 } })
    assert.equal(plan.needed, true)
    assert.deepEqual(plan.changed, ['common', 'system'])
    assert.equal(plan.command, 'mvn -pl common,system -am -DskipTests install')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('skips the build entirely when nothing changed', async () => {
  const root = await fixture()
  try {
    await writeModule(root, 'app', { 'src/main/java/App.java': 'class App {}' })
    await writeModule(root, 'common', { 'src/main/java/C.java': 'class C {}', 'target/classes/C.class': 'x' })
    await age(join(root, 'common', 'src', 'main', 'java', 'C.java'), 60_000)
    const plan = await planSpringInstall({ root, command: 'mvn -pl app spring-boot:run', modules: ['app', 'common'], stamp: { app: Date.now() + 60_000, common: Date.now() + 60_000 } })
    assert.equal(plan.needed, false)
    assert.equal(plan.command, '')
    assert.deepEqual(plan.changed, [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('expands nested aggregator modules into real module paths', async () => {
  const root = await fixture()
  try {
    await writeModule(root, 'common', { 'pom.xml': '<modules><module>core</module><module>web</module></modules>' })
    await writeModule(root, 'common/core', { 'pom.xml': '<project/>' })
    await writeModule(root, 'common/web', { 'pom.xml': '<project/>' })
    const modules = await collectModules(root, ['common'])
    assert.deepEqual(modules, ['common/core', 'common/web'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a stamp from the last successful start suppresses false changes after checkout', async () => {
  const root = await fixture()
  try {
    await writeModule(root, 'app', { 'pom.xml': '<project/>' })
    await writeModule(root, 'common', { 'src/main/java/C.java': 'class C {}' })
    // 模拟 git 检出：源码 mtime 是现在，但上次成功启动已经把「现在」记成基线
    const first = await planSpringInstall({ root, command: 'mvn -pl app spring-boot:run', modules: ['app', 'common'] })
    assert.equal(first.needed, true)
    await writeBuildStamp(root, first.stamp)
    const stamp = await readBuildStamp(root)
    assert.ok(stamp && stamp.common > 0)

    const second = await planSpringInstall({ root, command: 'mvn -pl app spring-boot:run', modules: ['app', 'common'], stamp })
    assert.equal(second.needed, false)

    // 改动之后再启动就要重装这个模块
    await writeModule(root, 'common', { 'src/main/java/C.java': 'class C { int id; }' })
    const third = await planSpringInstall({ root, command: 'mvn -pl app spring-boot:run', modules: ['app', 'common'], stamp })
    assert.equal(third.needed, true)
    assert.deepEqual(third.changed, ['common'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
test('the first start installs every sibling module before running', async () => {
  const root = await fixture()
  try {
    await writeModule(root, 'app', { 'src/main/java/App.java': 'class App {}' })
    await writeModule(root, 'common', { 'src/main/java/C.java': 'class C {}', 'target/classes/C.class': 'x' })
    // 本地仓库可能是空的（新克隆/换过 repository），此时 target/classes 存在也不能跳过 install
    const plan = await planSpringInstall({ root, command: 'mvn -pl app spring-boot:run', modules: ['app', 'common'] })
    assert.equal(plan.needed, true)
    assert.deepEqual(plan.changed, ['common'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('module pom changes also trigger install', async () => {
  const root = await fixture()
  try {
    await writeModule(root, 'common', { 'pom.xml': '<project/>', 'src/main/java/C.java': 'class C {}' })
    await writeModule(root, 'app', { 'pom.xml': '<project/>', 'src/main/java/App.java': 'class App {}' })
    const first = await planSpringInstall({ root, command: 'mvn -pl app spring-boot:run', modules: ['app', 'common'] })
    const stamp = { ...first.stamp }
    // 只改动 common 的 pom：源码时间没变，但依赖/版本变化也需要重新安装。
    await writeFile(join(root, 'common', 'pom.xml'), '<project><!-- changed --></project>', 'utf8')
    await utimes(join(root, 'common', 'pom.xml'), new Date(Date.now() + 2000), new Date(Date.now() + 2000))
    const second = await planSpringInstall({
      root,
      command: 'mvn -pl app spring-boot:run',
      modules: ['app', 'common'],
      stamp,
    })
    assert.equal(second.needed, true)
    assert.deepEqual(second.changed, ['common'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('mavenRepoOf reads local repository from MAVEN_OPTS', () => {
  assert.equal(mavenRepoOf({ MAVEN_OPTS: '-Dmaven.repo.local=D:/m2/repo' }), 'D:/m2/repo')
  assert.equal(mavenRepoOf({ MAVEN_OPTS: '-Dmaven.repo.local="D:/my repo"' }), 'D:/my repo')
  assert.equal(mavenRepoOf({}), '')
})

test('build stamp is invalidated when the local Maven repository changes', async () => {
  const root = await fixture()
  try {
    await writeModule(root, 'mod', { 'pom.xml': '<project/>', 'src/main/java/A.java': 'class A {}' })
    await writeBuildStamp(root, { mod: Date.now() + 60_000 }, { repo: 'D:/repo-a' })
    assert.ok(await readBuildStamp(root, { repo: 'D:/repo-a' }))
    assert.equal(await readBuildStamp(root, { repo: 'D:/repo-b' }), null)
    assert.ok(await readBuildStamp(root))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('refreshBuildStamp records all source modules after a manual install', async () => {
  const root = await fixture()
  try {
    await writeFile(join(root, 'pom.xml'), '<project><modules><module>app</module><module>common</module></modules></project>')
    await writeModule(root, 'app', { 'pom.xml': '<project/>', 'src/main/java/App.java': 'class App {}' })
    await writeModule(root, 'common', { 'pom.xml': '<project/>', 'src/main/java/C.java': 'class C {}' })
    const stamp = await refreshBuildStamp(root, { repo: 'D:/repo' })
    assert.ok(stamp.app > 0)
    assert.ok(stamp.common > 0)
    const saved = await readBuildStamp(root, { repo: 'D:/repo' })
    assert.deepEqual(saved, stamp)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
