import { useCallback, useEffect, useRef, useState } from 'react'
import type { HexWindowResult } from '../../../../../shared/file-preview'

const PAGE_BYTES = 4096

interface Page {
  offset: number
  bytes: Uint8Array
}

interface HexPreviewProps {
  root: string | null
  path: string
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function hex(value: number): string {
  return value.toString(16).padStart(2, '0')
}

// 二进制文件只读十六进制；分页读取，避免为了看前几行把整文件读进渲染层。
export function HexPreview({ root, path }: HexPreviewProps): JSX.Element {
  const [pages, setPages] = useState<Page[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestRef = useRef(0)

  const load = useCallback(
    async (offset: number): Promise<void> => {
      if (!root) return
      const seq = ++requestRef.current
      setLoading(true)
      setError(null)
      try {
        const result: HexWindowResult = await window.personWorkbench.files.readHexWindow(
          root,
          path,
          offset,
          PAGE_BYTES,
        )
        if (seq !== requestRef.current) return
        const bytes = decodeBase64(result.dataBase64)
        setTotal(result.total)
        setPages((current) =>
          current.some((page) => page.offset === result.offset)
            ? current
            : [...current, { offset: result.offset, bytes }],
        )
      } catch (cause) {
        if (seq === requestRef.current) setError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        if (seq === requestRef.current) setLoading(false)
      }
    },
    [root, path],
  )

  useEffect(() => {
    requestRef.current += 1
    setPages([])
    setTotal(0)
    setError(null)
    if (root) void load(0)
  }, [root, path, load])

  const nextOffset = pages.length ? pages[pages.length - 1].offset + pages[pages.length - 1].bytes.length : 0
  const hasMore = nextOffset < total

  return (
    <div className="dev-hex">
      <div className="dev-hex-head">
        <span className="dev-muted">
          {total} 字节 · 十六进制只读
        </span>
        <span className="dev-spacer" />
        {hasMore ? (
          <button type="button" onClick={() => void load(nextOffset)} disabled={loading}>
            {loading ? '加载中…' : '加载更多'}
          </button>
        ) : null}
      </div>
      {error ? <div className="dev-file-empty">{error}</div> : null}
      {pages.map((page) => (
        <div className="dev-hex-page" key={page.offset}>
          {Array.from({ length: Math.ceil(page.bytes.length / 16) }, (_, row) => {
            const start = row * 16
            const slice = page.bytes.subarray(start, start + 16)
            const hexPart = Array.from(slice, hex).join(' ')
            const asciiPart = Array.from(slice, (byte) =>
              byte >= 0x20 && byte < 0x7f ? String.fromCharCode(byte) : '.',
            ).join('')
            return (
              <div className="dev-hex-row" key={`${page.offset}:${start}`}>
                <span className="dev-hex-offset">{(page.offset + start).toString(16).padStart(8, '0')}</span>
                <span className="dev-hex-bytes">{hexPart.padEnd(47, ' ')}</span>
                <span className="dev-hex-ascii">{asciiPart}</span>
              </div>
            )
          })}
        </div>
      ))}
      {!pages.length && loading ? <div className="dev-file-empty">读取文件…</div> : null}
    </div>
  )
}