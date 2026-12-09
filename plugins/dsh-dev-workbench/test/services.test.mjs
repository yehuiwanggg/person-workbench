import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { detectSpringServices, infraKindOf, parseCompose, serviceGroupOf, yamlScalars } from '../lib/services.js'

async function writeFileAt(root, rel, text) {
  const full = join(root, rel)
  await mkdir(join(full, '..'), { recursive: true })
  await writeFile(full, text, 'utf8')
}

async function ruoyiFixture() {
  const root = await mkdtemp(join(tmpdir(), 'pw-services-'))
  await writeFileAt(
    root,
    'pom.xml',
    '<project><packaging>pom</packaging><modules><module>ruoyi-auth</module><module>ruoyi-gateway</module><module>ruoyi-modules</module></modules></project>',
  )
  await writeFileAt(root, 'ruoyi-auth/pom.xml', '<project><artifactId>ruoyi-auth</artifactId><build><plugins><plugin><artifactId>spring-boot-maven-plugin</artifactId></plugin></plugins></build></project>')
  await writeFileAt(
    root,
    'ruoyi-auth/src/main/resources/bootstrap.yml',
    ['server:', '  port: 9200', 'spring:', '  application:', '    name: ruoyi-auth', '  cloud:', '    nacos:', '      discovery:', '        server-addr: 127.0.0.1:8848'].join('\n'),
  )
  await writeFileAt(root, 'ruoyi-gateway/pom.xml', '<project><artifactId>ruoyi-gateway</artifactId><build><plugins><plugin><artifactId>spring-boot-maven-plugin</artifactId></plugin></plugins></build></project>')
  await writeFileAt(
    root,
    'ruoyi-gateway/src/main/resources/application.yml',
    ['server:', '  port: 8080', 'spring:', '  application:', '    name: ruoyi-gateway'].join('\n'),
  )
  await writeFileAt(root, 'ruoyi-modules/pom.xml', '<project><packaging>pom</packaging><modules><module>ruoyi-system</module></modules></project>')
  // system 模块故意不写端口，用 compose 的容器端口兜底
  await writeFileAt(root, 'ruoyi-modules/ruoyi-system/pom.xml', '<project><artifactId>ruoyi-system</artifactId><build><plugins><plugin><artifactId>spring-boot-maven-plugin</artifactId></plugin></plugins></build></project>')
  await writeFileAt(root, 'ruoyi-modules/ruoyi-system/src/main/resources/bootstrap.yml', ['spring:', '  application:', '    name: ruoyi-system'].join('\n'))
  await writeFileAt(
    root,
    'docker/docker-compose.yml',
    [
      'version: "3"',
      'services:',
      '  ruoyi-nacos:',
      '    container_name: ruoyi-nacos',
      '    image: nacos/nacos-server',
      '    ports:',
      '      - "8848:8848"',
      '      - "9848:9848"',
      '    depends_on:',
      '      - ruoyi-mysql',
      '  ruoyi-mysql:',
      '    image: mysql:5.7',
      '    ports:',
      '      - "3306:3306"',
      '  ruoyi-redis:',
      '    image: redis:6.2.12',
      '    ports:',
      '      - "6379:6379"',
      '  ruoyi-modules-system:',
      '    image: ruoyi/ruoyi-modules-system',
      '    ports:',
      '      - "9201:9201"',
      '  ruoyi-gateway:',
      '    image: ruoyi/ruoyi-gateway',
      '    ports:',
      '      - "8080:8080"',
    ].join('\n'),
  )
  return root
}

test('yamlScalars reads nested scalar paths and ignores lists/comments', () => {
  const scalars = yamlScalars(['server:', '  port: 9200', 'spring:', '  application:', '    name: ruoyi-auth', 'tips:', '  - a', '  - b', '# comment'].join('\n'))
  assert.equal(scalars.get('server.port'), '9200')
  assert.equal(scalars.get('spring.application.name'), 'ruoyi-auth')
  assert.equal(scalars.has('tips'), false)
})

test('parseCompose extracts images, host ports and depends_on', () => {
  const parsed = parseCompose(['services:', '  db:', '    image: mysql:5.7', '    ports:', '      - "3306:3306"', '    depends_on:', '      - cache', '  cache:', '    image: redis'].join('\n'))
  const db = parsed.services.find((item) => item.key === 'db')
  assert.equal(db.image, 'mysql:5.7')
  assert.deepEqual(db.ports, [3306])
  assert.deepEqual(db.dependsOn, ['cache'])
  assert.equal(infraKindOf(db.image), 'mysql')
  assert.equal(infraKindOf('ruoyi/ruoyi-gateway'), '')
})

test('detectSpringServices finds nested boot modules and compose infra', async () => {
  const root = await ruoyiFixture()
  try {
    const pom = '<project><packaging>pom</packaging><modules><module>ruoyi-auth</module><module>ruoyi-gateway</module><module>ruoyi-modules</module></modules></project>'
    const { services, infra, composeFile } = await detectSpringServices(root, pom)
    assert.equal(composeFile, 'docker/docker-compose.yml')
    assert.deepEqual(
      services.map((item) => [item.key, item.port, item.group]),
      [
        ['ruoyi-auth', 9200, '认证'],
        ['ruoyi-modules/ruoyi-system', 9201, '业务'],
        ['ruoyi-gateway', 8080, '网关'],
      ],
    )
    // 端口在 compose 里兜底认领
    assert.equal(services.find((item) => item.name === 'ruoyi-system').port, 9201)
    assert.equal(services.find((item) => item.key === 'ruoyi-gateway').command, 'mvn -pl ruoyi-gateway spring-boot:run')
    assert.deepEqual(
      infra.map((item) => [item.name, item.kind, item.port]),
      [
        ['ruoyi-nacos', 'nacos', 8848],
        ['ruoyi-mysql', 'mysql', 3306],
        ['ruoyi-redis', 'redis', 6379],
      ],
    )
    assert.deepEqual(infra.find((item) => item.kind === 'nacos').dependsOn, ['ruoyi-mysql'])
    assert.equal(serviceGroupOf('ruoyi-visual/ruoyi-monitor'), '监控')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('detectSpringServices returns nothing for a non-aggregator pom', async () => {
  const result = await detectSpringServices('/tmp/does-not-matter', '<project/>')
  assert.deepEqual(result.services, [])
  assert.deepEqual(result.infra, [])
})