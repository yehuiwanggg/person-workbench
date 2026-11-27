import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addDevtoolsDependency,
  hasDevtoolsDependency,
  isReloadableFile,
} from '../src/shared/hot-reload'

const POM = `<?xml version="1.0"?>
<project>
  <dependencies>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
  </dependencies>
</project>`

test('detects spring-boot-devtools dependency', () => {
  assert.equal(hasDevtoolsDependency(POM), false)
  assert.equal(
    hasDevtoolsDependency('<dependency><artifactId>spring-boot-devtools</artifactId></dependency>'),
    true,
  )
})

test('adds devtools before the closing dependencies tag', () => {
  const next = addDevtoolsDependency(POM)
  assert.equal(hasDevtoolsDependency(next), true)
  assert.match(next, /<scope>runtime<\/scope>/)
  assert.match(next, /<optional>true<\/optional>/)
  assert.equal(next.match(/<artifactId>spring-boot-devtools<\/artifactId>/g)?.length, 1)
})

test('adding devtools twice is idempotent', () => {
  const once = addDevtoolsDependency(POM)
  assert.equal(addDevtoolsDependency(once), once)
})

test('wraps dependencies when the pom has none', () => {
  const next = addDevtoolsDependency('<project><build/></project>')
  assert.match(next, /<dependencies>/)
  assert.equal(hasDevtoolsDependency(next), true)
})

test('rejects poms without a place to insert dependencies', () => {
  assert.throws(() => addDevtoolsDependency('<not-a-pom/>'))
})

test('only triggers on source and resource files', () => {
  assert.equal(isReloadableFile('src/main/java/com/acme/App.java'), true)
  assert.equal(isReloadableFile('src\\main\\resources\\application.yml'), true)
  assert.equal(isReloadableFile('src/main/resources/templates/index.html'), true)
  assert.equal(isReloadableFile('target/classes/App.class'), false)
  assert.equal(isReloadableFile('node_modules/pkg/index.js'), false)
  assert.equal(isReloadableFile('.git/index'), false)
  assert.equal(isReloadableFile('README'), false)
})

test('ignores build output even when the extension is allowed', () => {
  assert.equal(isReloadableFile('target/classes/application.properties'), false)
  assert.equal(isReloadableFile('.idea/workspace.xml'), false)
})