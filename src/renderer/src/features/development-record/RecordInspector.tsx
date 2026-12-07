import { useEffect, useState } from 'react'
import type { DevelopmentNode } from '../../../../shared/development-record'
import type { CodeFlowItem } from '../../../../shared/dev-workbench'
import {
  clipText,
  formatRecordTime,
  summarizeTools,
  type RecordTurn
} from './record-events'

interface RecordInspectorProps {
  node: DevelopmentNode | null
  parentTitle: string
  turns: RecordTurn[]
  liveEdits: CodeFlowItem[]
  online: boolean
  opening: 'continue' | 'branch' | null
  deleting: boolean
  copied: boolean
  onOpen: (placement: 'continue' | 'branch') => void
  onCopy: () => void
  onDelete: () => void
}

function StateDot({ state }: { state: string }): JSX.Element {
  const tone = state === '进行中' ? 'running' : /失败|取消/.test(state) ? 'failed' : 'idle'
  return <span className={`rec-state-dot ${tone}`} aria-hidden="true" />
}

function TurnCard({ turn }: { turn: RecordTurn }): JSX.Element {
  const tools = summarizeTools(turn.tools)
  return (
    <article className={`rec-turn${turn.running ? ' is-running' : ''}`}>
      <header className="rec-turn-head">
        <time>{formatRecordTime(turn.at)}</time>
        <span className="rec-turn-state">
          <StateDot state={turn.running ? '进行中' : turn.end || '完成'} />
          {turn.running ? '进行中' : turn.end || '已记录'}
        </span>
      </header>
      <p className="rec-turn-prompt" title={turn.prompt}>
        {turn.prompt ? clipText(turn.prompt, 240) : '无指令记录'}
      </p>
      {tools ? <p className="rec-turn-meta">{tools}</p> : null}
      {turn.files.length > 0 ? (
        <p className="rec-turn-meta rec-turn-files">{clipText(turn.files[turn.files.length - 1], 180)}</p>
      ) : null}
      {turn.results.length > 0 ? (
        <p className="rec-turn-result" title={turn.results[turn.results.length - 1]}>
          {clipText(turn.results[turn.results.length - 1], 360)}
        </p>
      ) : null}
    </article>
  )
}

function LiveEdits({ items, running }: { items: CodeFlowItem[]; running: boolean }): JSX.Element | null {
  if (items.length === 0) return null
  const latest = items.slice(-6).reverse()
  return (
    <section className="rec-live-edits">
      <header className="rec-live-head">
        <h4>
          <span className={`rec-live-pulse${running ? ' is-on' : ''}`} aria-hidden="true" />
          编辑流
        </h4>
        <span>{items.length} 处</span>
      </header>
      {latest.map((item) => (
        <details
          key={item.id}
          className="rec-live-edit"
          open={item.status === 'writing'}
        >
          <summary>
            <span className="rec-live-file" title={item.display || item.path}>{item.name}</span>
            <span className="rec-live-diff">
              <b>+{item.added}</b>
              <i>−{item.deleted}</i>
            </span>
            <span className={`rec-live-state is-${item.status}`}>
              {item.status === 'writing' ? '写入中' : item.status === 'failed' ? '失败' : '已写入'}
            </span>
          </summary>
          {item.rows.length === 0 ? (
            <p className="rec-live-empty">没有可显示的行</p>
          ) : (
            <div className="rec-live-code">
              {item.rows.slice(0, 10).map((row, index) => (
                <div key={index} className={`rec-live-line is-${row.t}`}>
                  <span aria-hidden="true">{row.t === 'add' ? '+' : row.t === 'del' ? '−' : ' '}</span>
                  <code>{row.text || ' '}</code>
                </div>
              ))}
            </div>
          )}
          {item.truncated || item.masked ? (
            <p className="rec-live-empty">{item.masked ? '内容已脱敏' : '仅显示变化附近的行'}</p>
          ) : null}
        </details>
      ))}
    </section>
  )
}

export function RecordInspector({
  node,
  parentTitle,
  turns,
  liveEdits,
  online,
  opening,
  deleting,
  copied,
  onOpen,
  onCopy,
  onDelete
}: RecordInspectorProps): JSX.Element {
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    setConfirming(false)
  }, [node?.id])

  if (!node) {
    return (
      <aside className="rec-inspector" aria-label="节点详情">
        <div className="rec-inspector-empty">未选择节点</div>
      </aside>
    )
  }

  const busy = !online || Boolean(opening) || deleting

  return (
    <aside className="rec-inspector" aria-label="节点详情">
      <header className="rec-inspector-head">
        <div className="rec-inspector-kicker">开发节点</div>
        <h3 title={node.title}>{node.title || '等待首条指令'}</h3>
        <div className="rec-inspector-facts">
          <span><StateDot state={node.state} />{node.state || '等待指令'}</span>
          <span>{formatRecordTime(node.lastAt || node.at)}</span>
          <span>{node.sessionCount > 0 ? `${node.sessionCount} 个会话` : '未开始'}</span>
        </div>
      </header>

      <div className="rec-inspector-actions">
        <button
          type="button"
          className="rec-action-primary"
          disabled={busy}
          onClick={() => onOpen('continue')}
        >
          {opening === 'continue' ? '正在开启…' : '继续开发'}
        </button>
        <button
          type="button"
          className="rec-action-secondary"
          disabled={busy}
          onClick={() => onOpen('branch')}
        >
          {opening === 'branch' ? '正在开启…' : '新建分支'}
        </button>
      </div>

      {confirming ? (
        <div className="rec-delete-confirm">
          <p>删除后无法恢复，子节点会接回上一级。</p>
          <div>
            <button type="button" className="rec-action-danger" disabled={deleting} onClick={onDelete}>
              {deleting ? '正在删除…' : '确认删除'}
            </button>
            <button type="button" className="rec-action-quiet" onClick={() => setConfirming(false)}>取消</button>
          </div>
        </div>
      ) : (
        <button type="button" className="rec-action-quiet rec-delete-trigger" onClick={() => setConfirming(true)}>
          删除记录
        </button>
      )}

      <section className="rec-inspector-meta">
        <div>
          <span>来源</span>
          <strong>{parentTitle || '主线起点'}</strong>
        </div>
        <button type="button" className="rec-action-link" onClick={onCopy}>
          {copied ? '已复制' : '复制续接上下文'}
        </button>
      </section>

      <LiveEdits items={liveEdits} running={node.state === '进行中'} />

      <section className="rec-turns">
        <header className="rec-turns-head">
          <h4>过程</h4>
          <span>{turns.length > 8 ? `共 ${turns.length} 轮 · 最近 8 轮` : `${turns.length} 轮`}</span>
        </header>
        {turns.length === 0 ? (
          <p className="rec-turns-empty">还没有执行记录</p>
        ) : (
          turns.slice(-8).reverse().map((turn) => <TurnCard key={turn.id} turn={turn} />)
        )}
      </section>
    </aside>
  )
}