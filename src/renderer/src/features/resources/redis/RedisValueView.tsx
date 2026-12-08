import { useState } from 'react'
import type { RedisKeyValue } from '../../../../../shared/redis'
import { formatRedisTtl } from '../../../../../shared/redis'

interface RedisValueViewProps {
  value: RedisKeyValue | null
  loading: boolean
  error: string | null
  /** 传了才显示删除入口；确认框和调用由上层负责。 */
  onDelete?: (key: string) => Promise<boolean>
}

/** 字节数按量级换单位；MEMORY USAGE 为 null 时不显示。 */
function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

/**
 * 展示层把控制字符转成 \xNN：Java 序列化之类的值里夹着 NUL，
 * 直接渲染会是一排方框，看不清内容也分不清长度。
 * 用逐字符遍历而不是正则，避免 ESLint 的 no-control-regex。
 */
function readable(text: string): string {
  let output = ''
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    const isControl = (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127
    output += isControl ? `\\x${code.toString(16).padStart(2, '0')}` : char
  }
  return output
}

/**
 * 一个键的只读视图。只按 type 渲染对应字段，空字段不占位：
 * Redis 的每个键只有一种类型，用不到的分支保持空白即可。
 */
export function RedisValueView({
  value,
  loading,
  error,
  onDelete,
}: RedisValueViewProps): JSX.Element {
  const [deleting, setDeleting] = useState(false)

  const remove = async (): Promise<void> => {
    if (!value || !onDelete || deleting) return
    setDeleting(true)
    try {
      await onDelete(value.key)
    } finally {
      setDeleting(false)
    }
  }

  if (error) {
    return (
      <div className="rd-value">
        <p className="rd-error">{error}</p>
      </div>
    )
  }
  if (loading) {
    return (
      <div className="rd-value">
        <p className="rd-note">正在读取键值…</p>
      </div>
    )
  }
  if (!value) {
    return (
      <div className="rd-value">
        <p className="rd-empty">在上方列表里选一个键查看内容</p>
      </div>
    )
  }

  const shown =
    value.type === 'hash'
      ? value.fields.length
      : value.type === 'zset'
        ? value.entries.length
        : value.type === 'stream'
          ? value.streams.length
          : value.items.length

  return (
    <div className="rd-value">
      <div className="rd-value-head">
        <code>{value.key}</code>
        <span className="rd-badge">{value.type}</span>
        <span className="rd-meta">TTL {formatRedisTtl(value.ttl)}</span>
        {value.type !== 'string' ? (
          <span className="rd-meta">{value.total} 项</span>
        ) : null}
        {value.size !== null ? <span className="rd-meta">{formatBytes(value.size)}</span> : null}
        {onDelete ? (
          <button
            type="button"
            className="rd-delete"
            onClick={() => void remove()}
            disabled={deleting}
          >
            {deleting ? '删除中…' : '删除'}
          </button>
        ) : null}
      </div>

      {value.truncated ? (
        <p className="rd-note">
          数据较大，仅显示前 {shown} 项（共 {value.total} 项）。
        </p>
      ) : null}

      {value.type === 'string' ? (
        <>
          {value.binary ? <p className="rd-note">二进制数据，以十六进制预览。</p> : null}
          <pre className="rd-pre">{readable(value.text ?? '')}</pre>
        </>
      ) : null}

      {value.type === 'list' || value.type === 'set' ? (
        <ol className="rd-items">
          {value.items.map((item, index) => (
            <li key={`${index}-${item}`} className="rd-item">
              <span className="rd-index">{index + 1}</span>
              <span>{readable(item)}</span>
            </li>
          ))}
        </ol>
      ) : null}

      {value.type === 'hash' ? (
        <table className="rd-table">
          <thead>
            <tr>
              <th>字段</th>
              <th>值</th>
            </tr>
          </thead>
          <tbody>
            {value.fields.map((field) => (
              <tr key={field.field}>
                <td className="rd-key-cell">{readable(field.field)}</td>
                <td>{readable(field.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      {value.type === 'zset' ? (
        <table className="rd-table">
          <thead>
            <tr>
              <th>成员</th>
              <th>分数</th>
            </tr>
          </thead>
          <tbody>
            {value.entries.map((entry) => (
              <tr key={entry.member}>
                <td>{readable(entry.member)}</td>
                <td className="rd-score">{readable(entry.score)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      {value.type === 'stream' ? (
        <div className="rd-streams">
          {value.streams.map((entry) => (
            <div key={entry.id} className="rd-stream">
              <code className="rd-stream-id">{entry.id}</code>
              <dl>
                {entry.fields.map((field) => (
                  <div key={field.field} className="rd-stream-field">
                    <dt>{readable(field.field)}</dt>
                    <dd>{readable(field.value)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}