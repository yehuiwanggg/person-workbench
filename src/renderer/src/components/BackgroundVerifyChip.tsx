import { useEffect, useRef, useState, type JSX } from 'react'
import type { PreviewBackgroundRun } from '../../../shared/preview'
import { requestBackgroundOpen } from '../features/preview/background-open'

const MAX_LIST = 5

function timeText(at: number): string {
  if (!at) return ''
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function statusLabel(status: PreviewBackgroundRun['status']): string {
  if (status === 'running') return '运行中'
  if (status === 'failed') return '失败'
  return '已结束'
}

/**
 * 顶栏的「后台验证」状态条。
 *
 * 后台验证没有可见页面，用户需要一个地方知道模型正在跑什么、结果如何，
 * 并且能手动打开看最终画面或随时停掉。这里只展示主进程推送的运行列表，
 * 不订阅任何页面内容，也不影响用户当前正在看的项目。
 */
export function BackgroundVerifyChip(): JSX.Element | null {
  const [runs, setRuns] = useState<PreviewBackgroundRun[]>([])
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let mounted = true
    const api = window.personWorkbench?.preview
    if (!api?.backgrounds) return
    void api
      .backgrounds()
      .then((list) => {
        if (mounted) setRuns(list)
      })
      .catch(() => undefined)
    const off = api.onBackgrounds((next) => setRuns(next))
    return () => {
      mounted = false
      off()
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])

  useEffect(() => {
    if (!runs.length) setOpen(false)
  }, [runs.length])

  if (!runs.length) return null

  const running = runs.filter((run) => run.status === 'running')
  const latest = runs[runs.length - 1]
  const failed = latest?.status === 'failed'
  const label = running.length ? `验证中 ${running.length}` : failed ? '验证失败' : '最近验证'
  const shown = runs.slice().reverse().slice(0, MAX_LIST)

  const openVisible = (run: PreviewBackgroundRun): void => {
    requestBackgroundOpen({ path: run.path, url: run.url })
    setOpen(false)
  }

  return (
    <div className="verify-chip-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`verify-chip${running.length ? ' is-running' : ' is-idle'}${failed && !running.length ? ' is-failed' : ''}`}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="后台预览验证"
      >
        <span className="verify-dot" />
        {label}
      </button>
      {open ? (
        <div className="verify-pop" role="dialog" aria-label="后台验证">
          <div className="verify-pop-head">后台验证</div>
          {shown.map((run) => (
            <div className="verify-run" key={run.id}>
              <div className="verify-run-main">
                <div className="verify-run-url" title={run.url}>
                  {run.url}
                </div>
                <div className="verify-run-meta">
                  <span className={`verify-state is-${run.status}`}>{statusLabel(run.status)}</span>
                  <span>
                    {run.lastAction || '打开'}
                    {run.lastActionAt ? ` · ${timeText(run.lastActionAt)}` : ''}
                  </span>
                </div>
                {run.error ? <div className="verify-run-error">{run.error}</div> : null}
              </div>
              <div className="verify-run-actions">
                <button type="button" className="verify-link" onClick={() => openVisible(run)}>
                  打开
                </button>
                {run.status === 'running' ? (
                  <button
                    type="button"
                    className="verify-link is-danger"
                    onClick={() => {
                      void window.personWorkbench.preview.closeBackground(run.id).catch(() => undefined)
                    }}
                  >
                    停止
                  </button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}