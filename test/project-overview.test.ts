import assert from 'node:assert/strict'
import test from 'node:test'
import type { DevRunnable } from '../src/shared/dev-workbench'
import { isMavenTarget } from '../src/shared/dev-workbench'

function target(patch: Partial<DevRunnable>): DevRunnable {
  return {
    path: 'D:\\demo',
    name: 'demo',
    kind: 'node',
    framework: '',
    devCommand: 'npm run dev',
    buildCommand: '',
    testCommand: '',
    port: 0,
    runnable: true,
    ...patch,
  } as DevRunnable
}

test('project cards recognise Maven projects from framework or command', () => {
  assert.equal(isMavenTarget(target({ framework: 'maven' })), true)
  assert.equal(
    isMavenTarget(target({ buildCommand: 'mvn -pl app spring-boot:run' })),
    true,
  )
  assert.equal(
    isMavenTarget(target({ buildCommand: 'cd app && mvnw.cmd -q clean' })),
    true,
  )
  assert.equal(isMavenTarget(target({ framework: 'vite', buildCommand: 'npm run build' })), false)
  assert.equal(isMavenTarget(null), false)
})