import { useCallback, useEffect, useRef } from 'react'

export function useLogFollow(
  path: string | null,
  tab: string,
  view: string,
  visible: boolean,
  lines: readonly string[],
) {
  const logsRef = useRef<HTMLPreElement | null>(null)
  const following = useRef(true)

  const onLogsScroll = useCallback(() => {
    const el = logsRef.current
    if (el) following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
  }, [])

  useEffect(() => {
    following.current = true
  }, [path, tab, view, visible])

  useEffect(() => {
    const el = logsRef.current
    if (visible && el && following.current) el.scrollTop = el.scrollHeight
  }, [path, tab, view, visible, lines])

  return { logsRef, onLogsScroll }
}
