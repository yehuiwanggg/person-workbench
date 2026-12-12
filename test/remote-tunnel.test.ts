import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveTunnelConfig } from '../src/main/remote-tunnel/agent'

test('resolveTunnelConfig 复用已保存 SSH 服务器的主机/端口/用户名', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tunnel-config-'))
  writeFileSync(
    join(dir, 'ssh-servers.json'),
    JSON.stringify({
      version: 1,
      servers: [{ host: '1.2.3.4', port: 2222, username: 'ops', keyPath: '' }],
    }),
  )
  const config = resolveTunnelConfig({
    serverUrl: 'http://1.2.3.4:8790',
    gatewayPort: 8791,
    userDataDir: dir,
    env: {} as NodeJS.ProcessEnv,
  })
  assert.ok(config)
  assert.equal(config.host, '1.2.3.4')
  assert.equal(config.port, 2222)
  assert.equal(config.user, 'ops')
  assert.equal(config.localPort, 8791)
  assert.equal(config.remotePort, 8791)
})

test('resolveTunnelConfig 支持环境变量覆盖，地址无效时返回 null', () => {
  const config = resolveTunnelConfig({
    serverUrl: 'http://1.2.3.4:8790',
    gatewayPort: 9000,
    userDataDir: tmpdir(),
    env: {
      PERSON_WORKBENCH_TUNNEL_HOST: '5.6.7.8',
      PERSON_WORKBENCH_TUNNEL_USER: 'deploy',
      PERSON_WORKBENCH_TUNNEL_PORT: '2200',
      PERSON_WORKBENCH_TUNNEL_REMOTE_PORT: '9791',
    } as NodeJS.ProcessEnv,
  })
  assert.ok(config)
  assert.equal(config.host, '5.6.7.8')
  assert.equal(config.user, 'deploy')
  assert.equal(config.port, 2200)
  assert.equal(config.localPort, 9000)
  assert.equal(config.remotePort, 9791)

  assert.equal(
    resolveTunnelConfig({
      serverUrl: '不是地址',
      gatewayPort: 8791,
      userDataDir: tmpdir(),
      env: {} as NodeJS.ProcessEnv,
    }),
    null,
  )
})