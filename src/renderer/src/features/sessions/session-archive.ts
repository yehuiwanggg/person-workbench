const ARCHIVE_KEY = 'person-workbench.session-archive.v1'

export type SessionArchive = Record<string, boolean>

export function readArchivedSessions(): SessionArchive {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(ARCHIVE_KEY) || '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: SessionArchive = {}
    for (const [id, value] of Object.entries(parsed)) {
      if (value === true) result[id] = true
    }
    return result
  } catch {
    return {}
  }
}

export function writeArchivedSessions(value: SessionArchive): void {
  try {
    localStorage.setItem(ARCHIVE_KEY, JSON.stringify(value))
  } catch {
    // 归档只是本机列表偏好；写失败不影响打开会话。
  }
}