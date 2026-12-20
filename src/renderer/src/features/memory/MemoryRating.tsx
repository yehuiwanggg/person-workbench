import { useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import type { ProjectMemoryItem } from '../../../../shared/workbench'
import { useMemory } from './useMemoryActions'

const labels = ['不认可，移入归档', '不太认可', '一般', '认可', '非常认可']

export function MemoryRating({ item }: { item: ProjectMemoryItem }) {
  const { rate, busy } = useMemory()
  const saved = item.learning?.rating ?? null
  const [preview, setPreview] = useState<number | null>(null)
  const [focus, setFocus] = useState<number | null>(null)
  const [pending, setPending] = useState<number | null | undefined>()
  const group = useRef<HTMLDivElement>(null)
  const disabled = busy.has(item.id)
  const value = pending === undefined ? saved : pending
  const highlighted = preview ?? value ?? 0

  async function choose(score: number | null) {
    if (disabled || pending !== undefined) return
    const next = score === saved ? null : score
    setPreview(null)
    setPending(next)
    await rate(item.id, next)
    setPending(undefined)
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>, score: number) {
    const target: Record<string, number> = {
      ArrowLeft: Math.max(1, score - 1), ArrowRight: Math.min(5, score + 1),
      ArrowDown: Math.max(1, score - 1), ArrowUp: Math.min(5, score + 1), Home: 1, End: 5,
    }
    if (event.key === 'Escape') {
      setPreview(null)
      group.current?.querySelectorAll('button')[(saved ?? 1) - 1]?.focus()
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      if (saved) void choose(null)
    } else if (target[event.key]) {
      setPreview(target[event.key])
      group.current?.querySelectorAll('button')[target[event.key] - 1]?.focus()
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <div className="memory-rating" role="group" ref={group} aria-busy={disabled}
      aria-label={`记忆评分，${value ? `${value} 星` : '未评分'}，方向键选择，回车确认，再按取消`}
      onMouseLeave={() => setPreview(null)} onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) { setPreview(null); setFocus(null) }
      }}>
      {labels.map((label, index) => {
        const score = index + 1
        const title = score === saved ? `已评 ${score} 星，再次点击取消评分` : `${score} 星 · ${label}`
        return (
          <button key={score} type="button" aria-label={title} title={disabled ? '正在保存…' : title}
            aria-disabled={disabled} aria-pressed={score === value} tabIndex={score === (focus ?? value ?? 1) ? 0 : -1}
            onFocus={() => setFocus(score)}
            className={highlighted >= score ? 'is-filled' : ''}
            onMouseEnter={() => { if (!disabled) setPreview(score) }}
            onKeyDown={event => navigate(event, score)} onClick={() => void choose(score)}>
            <svg viewBox="0 0 24 24" aria-hidden="true" width="18" height="18" stroke="currentColor"
              strokeWidth="1.65" strokeLinejoin="round" fill={highlighted >= score ? 'currentColor' : 'none'}>
              <path d="m12 2 3.1 6.4 7.1 1-5.1 5 1.2 7.1-6.3-3.4-6.3 3.4 1.2-7.1-5.1-5 7.1-1Z" />
            </svg>
          </button>
        )
      })}
    </div>
  )
}
