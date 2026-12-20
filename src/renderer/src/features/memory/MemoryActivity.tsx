import { useEffect, useState } from 'react'
import { workbenchLabel, type MemoryOverview, type WorkbenchArea } from '../../../../shared/workbench'
import { dateText } from './memory-view'

const AREA_ORDER: WorkbenchArea[] = ['dev', 'design', 'video', 'memory', 'shell']
const ACTIVITY_PAGE = 10

export function MemoryActivity({ overview }: { overview: MemoryOverview }) {
  const { capabilities, activity } = overview
  const [activityPage, setActivityPage] = useState(0)
  const activityPageCount = Math.max(1, Math.ceil(activity.length / ACTIVITY_PAGE))
  const activeActivityPage = Math.min(activityPage, activityPageCount - 1)
  const visibleActivity = activity.slice(
    activeActivityPage * ACTIVITY_PAGE,
    (activeActivityPage + 1) * ACTIVITY_PAGE,
  )

  useEffect(() => {
    // 活动被清理或刷新后条目变少，当前页可能越过末页，往回夹一次。
    setActivityPage(page => Math.min(page, activityPageCount - 1))
  }, [activityPageCount])

  return (
    <>
      <section className="memory-section">
        <div className="memory-section-head">
          <h2 className="memory-section-title">能力清单</h2>
          <span className="memory-count">{capabilities.length}</span>
        </div>
        <div className="capability-groups">
          {AREA_ORDER.map((area) => {
            const items = capabilities.filter(item => item.workbench === area)
            if (!items.length) return null
            return (
              <div className="capability-group" key={area}>
                <div className="capability-group-title">
                  {area === 'shell' ? '应用' : workbenchLabel(area)}
                  <span>{items.length}</span>
                </div>
                <div className="capability-grid">
                  {items.map(item => (
                    <article className="capability-card" key={item.id}>
                      <div className="capability-top">
                        <span className="capability-name">{item.title}</span>
                        <span className={`memory-badge ${item.status === 'ready' ? 'is-ready' : 'is-planned'}`}>
                          {item.status === 'ready' ? '可用' : '规划中'}
                        </span>
                      </div>
                      <div className="capability-detail">{item.detail}</div>
                      <div className="capability-id">{item.id}</div>
                    </article>
                  ))}
                </div>
              </div>
            )
          })}
          {!capabilities.length ? <div className="memory-empty">暂无能力记录</div> : null}
        </div>
      </section>

      <section className="memory-section">
        <div className="memory-section-head">
          <h2 className="memory-section-title">最近活动</h2>
          <span className="memory-count">{activity.length}</span>
        </div>
        <div className="activity-list">
          {visibleActivity.map(item => (
            <div className="activity-row" key={item.id}>
              <time className="activity-time" dateTime={item.at}>{dateText(item.at)}</time>
              <span className={`activity-area area-${item.workbenchId}`}>
                {item.workbenchId === 'shell' ? '应用' : workbenchLabel(item.workbenchId)}
              </span>
              <div className="activity-main">
                <div className="activity-title">{item.title}</div>
                {item.detail ? <div className="activity-detail">{item.detail}</div> : null}
              </div>
            </div>
          ))}
          {!visibleActivity.length ? <div className="memory-empty">暂无活动</div> : null}
          {activity.length > ACTIVITY_PAGE ? (
            <div className="activity-pager">
              <button
                type="button"
                className="activity-page-button"
                onClick={() => setActivityPage(page => Math.max(0, page - 1))}
                disabled={activeActivityPage === 0}
              >
                上一页
              </button>
              <span className="activity-page-status">
                {activeActivityPage + 1} / {activityPageCount}
              </span>
              <button
                type="button"
                className="activity-page-button"
                onClick={() => setActivityPage(page => Math.min(activityPageCount - 1, page + 1))}
                disabled={activeActivityPage >= activityPageCount - 1}
              >
                下一页
              </button>
            </div>
          ) : null}
        </div>
      </section>
    </>
  )
}
