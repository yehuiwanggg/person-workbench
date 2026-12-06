import assert from 'node:assert/strict'
import test from 'node:test'
import type { DevJob } from '../src/shared/dev-workbench'
import { selectBuildJobs } from '../src/renderer/src/features/dev-workbench/useBuildLogs'

test('build and Maven logs stay scoped to the active project', () => {
  const jobs: DevJob[] = [
    { id: 'a-clean', path: 'D:/workspace/a', kind: 'build', goal: 'clean', status: 'running' },
    { id: 'b-build', path: 'D:/workspace/b', kind: 'build', status: 'running' },
    { id: 'c-run', path: 'D:/workspace/c', kind: 'run', status: 'running' },
  ]
  const next = selectBuildJobs(jobs, 'd:\\workspace\\B', 'a-clean')
  assert.equal(next.mavenJob, undefined)
  assert.equal(next.buildJob?.id, 'b-build')
  assert.equal(next.runningJob?.id, 'b-build')
  assert.equal(selectBuildJobs(jobs, 'D:/workspace/c', 'a-clean').runningJob, undefined)
})

test('the selected Maven job takes precedence only within its project', () => {
  const jobs: DevJob[] = [
    { id: 'install', path: 'D:/workspace/a', kind: 'build', goal: 'install' },
    { id: 'clean', path: 'D:/workspace/a', kind: 'build', goal: 'clean' },
  ]
  assert.equal(selectBuildJobs(jobs, 'D:/workspace/a', 'clean').mavenJob?.id, 'clean')
  assert.equal(selectBuildJobs(jobs, 'D:/workspace/a', 'evicted').mavenJob?.id, 'install')
  assert.equal(selectBuildJobs(jobs, null, 'clean').mavenJob, undefined)
})
