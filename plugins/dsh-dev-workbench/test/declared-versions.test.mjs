import test from 'node:test'
import assert from 'node:assert/strict'

import { javaVersionOf, nodeVersionOf } from '../lib/detect.js'

test('Node 版本优先取 package.json engines.node', () => {
  assert.equal(nodeVersionOf({ engines: { node: '>=24.9.0 <25' } }, 'v20.11.0'), '>=24.9.0 <25')
})

test('Node 版本回退 .nvmrc / .node-version，并去掉 v 前缀', () => {
  assert.equal(nodeVersionOf({}, 'v20.11.0\n', ''), '20.11.0')
  assert.equal(nodeVersionOf(null, '# comment\n22.1.0', ''), '22.1.0')
  assert.equal(nodeVersionOf({}, '', '18'), '18')
})

test('Java 版本读取 pom 属性并解析 ${java.version}', () => {
  const pom = `
    <project>
      <properties><java.version>17</java.version></properties>
      <build><plugins><plugin>
        <artifactId>maven-compiler-plugin</artifactId>
        <configuration><release>\${java.version}</release></configuration>
      </plugin></plugins></build>
    </project>
  `
  assert.equal(javaVersionOf(pom), '17')
})

test('Java 版本读取 maven.compiler.release', () => {
  const pom = '<project><properties><maven.compiler.release>21</maven.compiler.release></properties></project>'
  assert.equal(javaVersionOf(pom), '21')
})

test('Java 版本读取 Gradle sourceCompatibility / jvmToolchain', () => {
  assert.equal(javaVersionOf('', "sourceCompatibility = JavaVersion.VERSION_17"), '17')
  assert.equal(javaVersionOf('', "java { toolchain { languageVersion = JavaLanguageVersion.of(21) } }"), '21')
})

test('没有声明时返回空串，不用本机版本猜', () => {
  assert.equal(javaVersionOf('', ''), '')
  assert.equal(nodeVersionOf({}), '')
})