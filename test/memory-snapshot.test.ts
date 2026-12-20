import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { snapshotMemoryItems } from '../src/main/workbench/memory-snapshot'
import type { MemoryLearning, ProjectMemoryItem } from '../src/shared/workbench'

const now = Date.parse('2026-12-18T08:00:00Z')
const at = new Date(now).toISOString()

function memory(id: string, weight = 50, rating: MemoryLearning['rating'] = null): ProjectMemoryItem {
  return {
    id, kind: 'note', text: id, topic: null, status: 'active', provenance: 'inferred',
    evidence: [], revisions: [], validUntil: null, supersedes: null, confirmedByUser: false,
    createdAt: at, updatedAt: at,
    learning: {
      rating, weight, ratedAt: null, injectionCount: 0, effectiveUseCount: 0, correctionCount: 0,
      lastInjectedAt: null, lastUsedAt: null, archivedAt: null, protected: false, observedAt: at,
      sourceProjectId: 'private',
    },
  }
}

test('记忆快照优先保留高权重，排除一星、已过期和归档条目，不外发学习记录', () => {
  const items: ProjectMemoryItem[] = [
    { ...memory('archived', 100), status: 'archived' },
    { ...memory('expired', 99), validUntil: at },
    memory('rejected', 98, 1), memory('lower', 30, 2), memory('higher', 80, 5),
    { ...memory('legacy'), learning: undefined },
  ]
  const rows = snapshotMemoryItems(items, now)
  assert.deepEqual(rows.map(row => [row.id, row.weight, row.rating]), [
    ['higher', 80, 5], ['legacy', 50, null], ['lower', 30, 2],
  ])
  assert.ok(!JSON.stringify(rows).includes('private'))
  assert.deepEqual(snapshotMemoryItems(items, now, 1), rows.slice(0, 1))
  assert.deepEqual(snapshotMemoryItems(items, now, 0), [])
})

test('500 条摘要与实际外壳总计不超过 256 KiB，保留短文本和完整 Unicode 码点', () => {
  const items = Array.from({ length: 500 }, (_, i) => ({
    ...memory(randomUUID()), topic: '标签'.repeat(20),
    text: i === 499 ? '最后的短记忆' : `第${i}条` + '记忆📝"\\\n\u0001'.repeat(500),
  }))
  for (const root of [null, 'D:\\' + '项目📁\\'.repeat(300)]) {
    const rows = snapshotMemoryItems(items, now, undefined, root)
    const body = root ? { root, items: rows } : { scope: 'global', items: rows }
    assert.ok(Buffer.byteLength(JSON.stringify(body)) <= 256 * 1024)
    assert.equal(rows.length, 500)
    assert.equal(rows.at(-1)?.text, '最后的短记忆')
    for (const [i, row] of rows.slice(0, -1).entries()) {
      assert.ok(row.text.startsWith(`第${i}条`))
      assert.ok(row.text.endsWith('…'))
      assert.equal(Buffer.from(row.text).toString('utf8'), row.text)
    }
  }
})
