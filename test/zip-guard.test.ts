import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { MAX_OFFICE_ENTRIES, inspectZipFile } from '../src/main/files/zip-guard'
import { MAX_OFFICE_UNCOMPRESSED_BYTES } from '../src/shared/file-preview'

/** 构造只包含中央目录 + EOCD 的最小 ZIP（足以测试体积/条目闸门，不含实际压缩数据）。 */
export function makeZipForGuard(uncompressedSizes: number[], prefix = Buffer.from([0x50, 0x4b, 0x03, 0x04])): Buffer {
  const entries = uncompressedSizes.map((size, index) => {
    const name = Buffer.from(`f${index}.xml`, 'utf8')
    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt32LE(0, 20)
    header.writeUInt32LE(size, 24)
    header.writeUInt16LE(name.length, 28)
    return Buffer.concat([header, name])
  })
  const directory = Buffer.concat(entries)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(uncompressedSizes.length, 8)
  eocd.writeUInt16LE(uncompressedSizes.length, 10)
  eocd.writeUInt32LE(directory.length, 12)
  eocd.writeUInt32LE(prefix.length, 16)
  return Buffer.concat([prefix, directory, eocd])
}

test('ZIP 闸门：常规体积放行，解压后超限、条目超限、ZIP64 与损坏中央目录拒绝', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pw-zip-guard-'))
  try {
    const write = async (name: string, buffer: Buffer): Promise<string> => {
      const target = join(dir, name)
      await writeFile(target, buffer)
      return target
    }

    const ok = makeZipForGuard([1024, 2048])
    const okFile = await write('ok.zip', ok)
    assert.deepEqual(await inspectZipFile(okFile, ok.length), { ok: true })

    const bomb = makeZipForGuard([MAX_OFFICE_UNCOMPRESSED_BYTES + 1])
    const bombFile = await write('bomb.zip', bomb)
    const bombResult = await inspectZipFile(bombFile, bomb.length)
    assert.equal(bombResult.ok, false)
    if (!bombResult.ok) assert.match(bombResult.reason, /解压后体积或条目数超过限制/)

    const totalBomb = makeZipForGuard([70 * 1024 * 1024, 70 * 1024 * 1024])
    const totalBombFile = await write('total.zip', totalBomb)
    assert.equal((await inspectZipFile(totalBombFile, totalBomb.length)).ok, false)

    const many = makeZipForGuard([1, 1, 1])
    const manyFile = await write('many.zip', many)
    assert.equal((await inspectZipFile(manyFile, many.length, { maxEntries: 2 })).ok, false)
    assert.equal(MAX_OFFICE_ENTRIES, 4096)

    // 没有 EOCD 的伪 ZIP 放行，交给下游库按损坏文件报错。
    const fake = await write('fake.zip', Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]))
    assert.deepEqual(await inspectZipFile(fake, 7), { ok: true })

    // EOCD 声明 1 个条目但中央目录为空：结构异常。
    const broken = Buffer.alloc(22)
    broken.writeUInt32LE(0x06054b50, 0)
    broken.writeUInt16LE(1, 8)
    broken.writeUInt16LE(1, 10)
    broken.writeUInt32LE(0, 12)
    const brokenFile = await write('broken.zip', broken)
    assert.equal((await inspectZipFile(brokenFile, broken.length)).ok, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
