/**
 * 提交时间列的展示文本：今天只给时分，今年给「月-日 时:分」，跨年给完整日期。
 * 输入是 git 的 `%aI`（ISO 8601）；老版本插件给的是相对时间，解析不了就原样返回。
 */
export interface CommitTimeText {
  /** 列里显示的紧凑文本。 */
  text: string
  /** 悬停提示用的完整本地时间。 */
  full: string
}

function pad(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

export function commitTimeText(value: string, now: Date = new Date()): CommitTimeText {
  const time = Date.parse(value)
  if (Number.isNaN(time)) return { text: value, full: value }
  const date = new Date(time)
  const ymd = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const text =
    ymd === today ? hm : date.getFullYear() === now.getFullYear() ? `${ymd.slice(5)} ${hm}` : ymd
  return { text, full: `${ymd} ${hm}` }
}
