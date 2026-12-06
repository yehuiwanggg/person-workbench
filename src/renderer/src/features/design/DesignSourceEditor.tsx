import { useEffect, useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from 'react'
import { formatBytes } from '../../../../shared/design'

interface DesignSourceEditorProps {
  rel: string
  text: string
  saving: boolean
  onChange: (value: string) => void
  onSave: () => void
  onClose: () => void
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

/** 源码编辑器：在画布里直接改 HTML/CSS，保存后设计服务器推变更、画布自动刷新。 */
export function DesignSourceEditor(props: DesignSourceEditorProps): ReactElement {
  const { rel, text, saving, onChange, onSave, onClose } = props
  const areaRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    areaRef.current?.focus()
  }, [])

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      onSave()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    // 编辑器里 Tab 用来插入缩进，而不是把焦点移走。
    if (event.key === 'Tab') {
      event.preventDefault()
      const area = event.currentTarget
      const start = area.selectionStart
      const end = area.selectionEnd
      const next = `${text.slice(0, start)}  ${text.slice(end)}`
      onChange(next)
      window.requestAnimationFrame(() => {
        area.selectionStart = start + 2
        area.selectionEnd = start + 2
      })
    }
  }

  return (
    <div className="design-editor-mask" role="dialog" aria-modal="true" aria-label={`编辑 ${rel}`}>
      <div className="design-editor">
        <header className="design-editor-head">
          <strong>{rel}</strong>
          <small>{formatBytes(byteLength(text))}</small>
          <span className="design-editor-actions">
            <button type="button" onClick={onClose} disabled={saving}>关闭</button>
            <button type="button" className="primary" onClick={onSave} disabled={saving}>
              {saving ? '保存中…' : '保存'}
            </button>
          </span>
        </header>
        <textarea
          ref={areaRef}
          className="design-editor-text"
          value={text}
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
        />
      </div>
    </div>
  )
}
