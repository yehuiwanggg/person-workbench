import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  emptySettings,
  dshTempEnvironment,
  environmentLabel,
  inspectProjectFiles,
  parsePomXml,
  resolveEnvironment,
  toolchainId,
} from '../src/shared/environment'
import type { EnvironmentSettings, Toolchain } from '../src/shared/environment'

test('DSH 临时目录仅覆盖子进程，清除 Windows 大小写重复项', () => {
  const source = Object.freeze({ Temp: 'old', TMP: 'old', tmpdir: 'old', Path: 'tools' })
  const dir = 'D:\\DevData\\person-workbench\\data\\engine-temp'
  assert.deepEqual(dshTempEnvironment(source, dir), { Path: 'tools', TEMP: dir, TMP: dir, TMPDIR: dir })
  assert.equal(source.Temp, 'old')
})

const jdk17: Toolchain = {
  id: toolchainId('jdk', 'C:\\Java\\17'),
  kind: 'jdk',
  version: '17.0.19',
  path: 'C:\\Java\\17',
  source: 'system',
}
const jdk21: Toolchain = {
  id: toolchainId('jdk', 'C:\\Java\\21'),
  kind: 'jdk',
  version: '21.0.4',
  path: 'C:\\Java\\21',
  source: 'system',
}
const maven: Toolchain = {
  id: toolchainId('maven', 'C:\\Maven'),
  kind: 'maven',
  version: '3.9.9',
  path: 'C:\\Maven',
  source: 'system',
}

function settingsWith(overrides: Partial<EnvironmentSettings> = {}): EnvironmentSettings {
  return {
    ...emptySettings(),
    environments: [
      {
        id: 'env-default',
        name: '默认环境',
        jdkId: jdk17.id,
        mavenId: maven.id,
        repoPath: null,
      },
    ],
    defaultEnvironmentId: 'env-default',
    ...overrides,
  }
}

test('parses Spring Boot and Java version from pom.xml', () => {
  const xml = `<?xml version="1.0"?>
    <project>
      <parent>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-parent</artifactId>
        <version>3.3.4</version>
      </parent>
      <properties><java.version>17</java.version></properties>
    </project>`
  const inspection = parsePomXml(xml, true)
  assert.equal(inspection.kind, 'maven')
  assert.equal(inspection.javaVersion, '17')
  assert.equal(inspection.springBoot, true)
  assert.equal(inspection.springBootVersion, '3.3.4')
  assert.equal(inspection.wrapper, 'maven')
})

test('detects node projects without a Java requirement', () => {
  const inspection = inspectProjectFiles({ packageJson: '{"scripts":{"dev":"node app.js"}}' })
  assert.equal(inspection.kind, 'node')
  assert.equal(inspection.javaVersion, null)
})

test('resolves the default environment and blocks a Maven project without a repo', () => {
  const inspection = parsePomXml('<project><java.version>17</java.version></project>')
  const resolved = resolveEnvironment(settingsWith(), [jdk17, maven], inspection, 'C:\\work\\app', {
    basePath: 'C:\\Windows',
    platform: 'win32',
  })
  assert.equal(resolved.source, 'default')
  assert.equal(resolved.jdk?.version, '17.0.19')
  assert.equal(resolved.vars.JAVA_HOME, 'C:\\Java\\17')
  assert.equal(resolved.vars.MAVEN_HOME, 'C:\\Maven')
  assert.match(resolved.vars.PATH, /C:\\Java\\17\\bin;C:\\Maven\\bin;C:\\Windows/)
  assert.ok(resolved.blocking)
})

test('injects the configured local repository as a Maven property', () => {
  const inspection = parsePomXml('<project><java.version>17</java.version></project>')
  const resolved = resolveEnvironment(
    settingsWith({
      environments: [
        {
          id: 'env-default',
          name: '默认环境',
          jdkId: jdk17.id,
          mavenId: maven.id,
          repoPath: 'D:\\maven-repository',
        },
      ],
    }),
    [jdk17, maven],
    inspection,
    'C:\\work\\app',
    { basePath: 'C:\\Windows', platform: 'win32' },
  )
  assert.equal(resolved.repoPath, 'D:\\maven-repository')
  assert.equal(resolved.blocking, null)
  assert.match(resolved.vars.MAVEN_OPTS, /-Dmaven\.repo\.local=D:\/maven-repository/)
})

test('project JDK overrides the default and reports a version mismatch', () => {
  const settings = settingsWith({
    projects: {
      'c:\\work\\app': {
        overrides: { jdkId: jdk21.id },
      },
    },
  })
  const inspection = parsePomXml('<project><java.version>17</java.version></project>')
  const resolved = resolveEnvironment(settings, [jdk17, jdk21, maven], inspection, 'C:\\work\\app')
  assert.equal(resolved.source, 'project')
  assert.equal(resolved.jdk?.version, '21.0.4')
  assert.ok(resolved.warnings.some((item) => item.includes('Java 17')))
  assert.equal(environmentLabel(resolved).includes('JDK 21.0.4'), true)
})

test('a project bound to a non-default environment uses it', () => {
  const settings = settingsWith({
    environments: [
      {
        id: 'env-default',
        name: '默认环境',
        jdkId: jdk17.id,
        mavenId: maven.id,
      },
      {
        id: 'env-java21',
        name: 'Java 21',
        jdkId: jdk21.id,
        mavenId: maven.id,
      },
    ],
    projects: {
      'c:\\work\\app': { environmentId: 'env-java21' },
    },
  })
  const inspection = parsePomXml('<project><java.version>21</java.version></project>')
  const resolved = resolveEnvironment(settings, [jdk17, jdk21, maven], inspection, 'C:\\work\\app')
  assert.equal(resolved.source, 'environment')
  assert.equal(resolved.environmentId, 'env-java21')
  assert.equal(resolved.jdk?.version, '21.0.4')
  assert.equal(resolved.warnings.length, 0)
})

test('falls back to the default environment when a project binding is gone', () => {
  const settings = settingsWith({
    projects: {
      'c:\\work\\app': { environmentId: 'env-deleted' },
    },
  })
  const inspection = parsePomXml('<project><java.version>17</java.version></project>')
  const resolved = resolveEnvironment(settings, [jdk17, maven], inspection, 'C:\\work\\app')
  assert.equal(resolved.source, 'default')
  assert.equal(resolved.environmentId, 'env-default')
  assert.equal(resolved.jdk?.version, '17.0.19')
  assert.ok(resolved.warnings.some((item) => item.includes('绑定的环境不存在')))
})

test('missing toolchain references surface a warning instead of crashing', () => {
  const settings = settingsWith()
  const inspection = parsePomXml('<project><java.version>17</java.version></project>')
  const resolved = resolveEnvironment(settings, [maven], inspection, 'C:\\work\\app')
  assert.equal(resolved.jdk, null)
  assert.ok(resolved.warnings.some((item) => item.includes('JDK')))
})
