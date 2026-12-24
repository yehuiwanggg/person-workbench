/**
 * Office(ZIP) 预览的安全闸：只读 EOCD 与中央目录，不整份读文件、不解压，
 * 在交给 docx-preview / read-excel-file 之前判断条目数和解压后体积是否超限。
 * 结构解析不了时返回 ok（交给下游库按损坏文件处理），避免误伤普通无效文件。
 */
import { MAX_OFFICE_UNCOMPRESSED_BYTES } from '../../shared/file-preview'
import { readSlice } from './text-preview'

export const MAX_OFFICE_ENTRIES = 4096
const MAX_CENTRAL_DIRECTORY_BYTES = 8 * 1024 * 1024
const CENTRAL_SIGNATURE = 0x02014b50
const EOCD_MIN_BYTES = 22

export type ZipGuardResult = { ok: true } | { ok: false; reason: string }

const TOO_LARGE = 'Office 文件解压后体积或条目数超过限制（128MB / 4096 项），可用默认程序打开'
const MALFORMED = 'Office 文件结构异常，可用默认程序打开'

interface ZipLimits {
  maxEntries?: number
  maxUncompressedBytes?: number
}

function findEocd(tail: Buffer): number {
  // EOCD 固定 22 字节 + 最多 65535 字节注释；从后往前找，命中最后一条记录。
  for (let offset = tail.length - EOCD_MIN_BYTES; offset >= 0; offset -= 1) {
    if (
      tail[offset] === 0x50
      && tail[offset + 1] === 0x4b
      && tail[offset + 2] === 0x05
      && tail[offset + 3] === 0x06
    ) {
      const commentLength = tail.readUInt16LE(offset + 20)
      if (offset + EOCD_MIN_BYTES + commentLength <= tail.length) return offset
    }
  }
  return -1
}

/**
 * 检查 ZIP 中央目录。只支持普通 ZIP；ZIP64（字段溢出为 0xFFFF/0xFFFFFFFF）直接拒绝，
 * 因为这里用 32 位字段就足以判断常规预览的 128MB / 4096 项上限。
 */
export async function inspectZipFile(
  target: string,
  size: number,
  limits: ZipLimits = {},
): Promise<ZipGuardResult> {
  const maxEntries = limits.maxEntries ?? MAX_OFFICE_ENTRIES
  const maxUncompressed = limits.maxUncompressedBytes ?? MAX_OFFICE_UNCOMPRESSED_BYTES
  const tailLength = Math.min(size, EOCD_MIN_BYTES + 0xffff)
  if (tailLength < EOCD_MIN_BYTES) return { ok: true }
  const tailStart = Math.max(0, size - tailLength)
  let tail: Buffer
  try {
    tail = await readSlice(target, tailStart, tailLength, size)
  } catch {
    return { ok: true }
  }
  const eocdAt = findEocd(tail)
  if (eocdAt < 0) return { ok: true }
  const diskNumber = tail.readUInt16LE(eocdAt + 4)
  const cdDisk = tail.readUInt16LE(eocdAt + 6)
  const diskEntries = tail.readUInt16LE(eocdAt + 8)
  const totalEntries = tail.readUInt16LE(eocdAt + 10)
  const cdSize = tail.readUInt32LE(eocdAt + 12)
  const cdOffset = tail.readUInt32LE(eocdAt + 16)
  if (
    diskNumber !== 0
    || cdDisk !== 0
    || diskEntries === 0xffff
    || totalEntries === 0xffff
    || cdSize === 0xffffffff
    || cdOffset === 0xffffffff
  ) {
    return { ok: false, reason: TOO_LARGE }
  }
  if (totalEntries > maxEntries || totalEntries !== diskEntries) {
    return { ok: false, reason: TOO_LARGE }
  }
  if (totalEntries === 0) return { ok: true }
  if (cdSize === 0 || cdSize > MAX_CENTRAL_DIRECTORY_BYTES || cdOffset + cdSize > size) {
    return { ok: false, reason: MALFORMED }
  }
  let directory: Buffer
  try {
    directory = await readSlice(target, cdOffset, cdSize, size)
  } catch {
    return { ok: true }
  }
  let cursor = 0
  let totalUncompressed = 0
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > directory.length || directory.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
      return { ok: false, reason: MALFORMED }
    }
    const compressed = directory.readUInt32LE(cursor + 20)
    const uncompressed = directory.readUInt32LE(cursor + 24)
    if (compressed === 0xffffffff || uncompressed === 0xffffffff) return { ok: false, reason: TOO_LARGE }
    const nameLength = directory.readUInt16LE(cursor + 28)
    const extraLength = directory.readUInt16LE(cursor + 30)
    const commentLength = directory.readUInt16LE(cursor + 32)
    totalUncompressed += uncompressed
    if (totalUncompressed > maxUncompressed) return { ok: false, reason: TOO_LARGE }
    cursor += 46 + nameLength + extraLength + commentLength
    if (cursor > directory.length) return { ok: false, reason: MALFORMED }
  }
  return { ok: true }
}
