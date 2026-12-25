import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { BUILD_IN_PROGRESS_PATH, BUILD_OUTPUTS, inspectBuildFreshness } from '../scripts/build-freshness.mjs'

async function setTime(root, rel, iso) {
  const date = new Date(iso)
  await utimes(join(root, rel), date, date)
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'pw-build-freshness-'))
  await mkdir(join(root, 'src', 'renderer'), { recursive: true })
  await mkdir(join(root, 'docs'), { recursive: true })
  await writeFile(join(root, 'src', 'renderer', 'app.ts'), 'export {}\n')
  await writeFile(join(root, 'package.json'), '{}\n')
  await writeFile(join(root, 'docs', 'guide.md'), '# docs\n')
  for (const output of BUILD_OUTPUTS) {
    await mkdir(dirname(join(root, output)), { recursive: true })
    await writeFile(join(root, output), 'built\n')
    await setTime(root, output, '2026-01-02T00:00:00.000Z')
  }
  await setTime(root, 'src/renderer/app.ts', '2026-01-01T00:00:00.000Z')
  await setTime(root, 'package.json', '2026-01-01T00:00:00.000Z')
  return root
}

test('构建新鲜度：产物齐且比源码新时跳过构建', async () => {
  const root = await setup()
  try {
    // 文档等不参与构建的文件更新不应触发重建。
    await setTime(root, 'docs/guide.md', '2026-01-03T00:00:00.000Z')
    const result = inspectBuildFreshness(root)
    assert.equal(result.fresh, true, result.reason)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('构建新鲜度：源码、环境配置更新或产物缺失/构建中断时都需要重建', async () => {
  const root = await setup()
  try {
    await setTime(root, 'src/renderer/app.ts', '2026-01-03T00:00:00.000Z')
    const sourceNewer = inspectBuildFreshness(root)
    assert.equal(sourceNewer.fresh, false)
    assert.match(sourceNewer.reason, /app\.ts/)

    await setTime(root, 'src/renderer/app.ts', '2026-01-01T00:00:00.000Z')
    await writeFile(join(root, '.env.production'), 'VITE_DEMO=1\n')
    await setTime(root, '.env.production', '2026-01-03T00:00:00.000Z')
    assert.equal(inspectBuildFreshness(root).fresh, false)
    await unlink(join(root, '.env.production'))

    await writeFile(join(root, BUILD_IN_PROGRESS_PATH), 'interrupted')
    const interrupted = inspectBuildFreshness(root)
    assert.equal(interrupted.fresh, false)
    assert.match(interrupted.reason, /上次构建未完成/)
    await unlink(join(root, BUILD_IN_PROGRESS_PATH))

    await unlink(join(root, 'out', 'renderer', 'index.html'))
    const missing = inspectBuildFreshness(root)
    assert.equal(missing.fresh, false)
    assert.match(missing.reason, /out\/renderer\/index\.html/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
