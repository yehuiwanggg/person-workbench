// 会话中心渐进加载接口：/sessions/light 返回轻量全量元数据，
// /sessions/titles 分批补标题，/sessions/summaries 只为当前页补摘要。
import { baseName, isPathWithin } from '../shared.js'
import { sendError, sendJson } from '../http.js'
import { SessionListCache } from '../session-list-cache.js'

const TITLE_BATCH_LIMIT = 200
const SUMMARY_BATCH_LIMIT = 80

// 测试或旧调用方没注入缓存时只放内存，避免碰到真实用户目录。
const memoryCache = new SessionListCache({ file: null })

function cacheOf(deps) {
  return deps && deps.sessionCache instanceof SessionListCache ? deps.sessionCache : memoryCache
}

function parseRoots(url, name) {
  const raw = url.searchParams.get(name) || ''
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string' && item) : []
  } catch {
    return []
  }
}

function parseScope(url) {
  return {
    memoryPath: url.searchParams.get('memoryPath') || '',
    designRoots: parseRoots(url, 'designRoots'),
    videoRoots: parseRoots(url, 'videoRoots'),
    devRoots: parseRoots(url, 'devRoots'),
  }
}

function registryOf(ctx) {
  try {
    const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : null
    const archivedSet = registry && registry.archivedSessionIds instanceof Set
      ? registry.archivedSessionIds
      : new Set(Array.isArray(registry && registry.archivedSessionIds) ? registry.archivedSessionIds : [])
    const archiveAvailable = Boolean(
      registry && typeof registry.archiveSession === 'function' && typeof registry.unarchiveSession === 'function',
    )
    return { archivedSet, archiveAvailable }
  } catch {
    return { archivedSet: new Set(), archiveAvailable: false }
  }
}

function sessionQueryOf(ctx) {
  try {
    return typeof ctx.get === 'function' ? ctx.get('sessionQuery') : null
  } catch {
    return null
  }
}

function classify(cwd, scope) {
  if (scope.designRoots.some((root) => isPathWithin(root, cwd))) return 'design'
  if (scope.videoRoots.some((root) => isPathWithin(root, cwd))) return 'video'
  if (scope.memoryPath && isPathWithin(scope.memoryPath, cwd)) return 'memory'
  const normalized = String(cwd).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  if (/(^|\/)workbenches\/design$/.test(normalized)) return 'design'
  if (/(^|\/)workbenches\/memory$/.test(normalized)) return 'memory'
  if (/(^|\/)video(\/projects\/[^/]+)?$/.test(normalized)) return 'video'
  return 'dev'
}

function projectNameOf(workbench, cwd) {
  if (workbench === 'memory') return '记忆'
  if (workbench === 'design') return baseName(cwd) || '设计'
  if (workbench === 'video') return baseName(cwd) || '视频'
  return baseName(cwd) || cwd
}

function topLevelRows(records) {
  return (Array.isArray(records) ? records : [])
    .filter((record) => record && record.header && typeof record.header.id === 'string')
    .filter((record) => record.header.origin !== 'subagent' && !record.header.parentSession)
    .filter((record) => typeof record.header.cwd === 'string' && record.header.cwd.trim())
}

function uniqueIds(value, limit) {
  if (!Array.isArray(value)) return null
  const seen = new Set()
  const ids = []
  for (const item of value) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue
    seen.add(item)
    ids.push(item)
    if (ids.length >= limit) break
  }
  return ids
}

function cleanSummaryOf(deps) {
  return typeof deps?.cleanSummary === 'function'
    ? deps.cleanSummary
    : (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200)
}

function eventTextOf(deps) {
  return typeof deps?.eventText === 'function'
    ? deps.eventText
    : (event) => {
      const data = event && event.data
      if (!data || typeof data !== 'object') return ''
      if (typeof data.text === 'string') return data.text
      if (typeof data.message === 'string') return data.message
      return ''
    }
}

async function handleLight({ url, res, ctx, deps }) {
  const query = sessionQueryOf(ctx)
  if (!query || typeof query.listSessions !== 'function') {
    return sendError(res, 503, '会话查询服务不可用')
  }
  const cache = cacheOf(deps)
  await cache.ensureLoaded()
  let records = []
  try {
    records = await query.listSessions()
  } catch (failure) {
    return sendError(res, 500, `读取会话失败：${failure instanceof Error ? failure.message : String(failure)}`)
  }
  const scope = parseScope(url)
  const { archivedSet, archiveAvailable } = registryOf(ctx)
  const rows = topLevelRows(records).map((record) => {
    const id = record.header.id
    const cwd = String(record.header.cwd)
    const workbench = classify(cwd, scope)
    const cachedTitle = cache.titleOf(id)
    const cachedSummary = cache.summaryOf(id)
    const createdAt = Number(record.header.createdAt) || 0
    const updatedAt = cachedTitle && cachedTitle.updatedAt > 0 ? cachedTitle.updatedAt : createdAt
    const live = record.live === true
    return {
      id,
      cwd,
      workbench,
      projectName: projectNameOf(workbench, cwd),
      createdAt,
      title: cachedTitle ? cachedTitle.title : '',
      updatedAt,
      summary: cachedSummary ? cachedSummary.summary : '',
      live,
      archived: archivedSet.has(id),
      // 活跃会话的标题/摘要可能随时变化，每次打开都重新读（在内存里，不读盘）。
      titlePending: !cachedTitle || live,
      summaryPending: !cachedSummary || live,
    }
  })
  rows.sort((left, right) => right.updatedAt - left.updatedAt)
  return sendJson(res, 200, { ok: true, sessions: rows, total: rows.length, archiveAvailable })
}

async function handleTitles({ body, res, ctx, deps }) {
  const ids = uniqueIds(body && body.ids, TITLE_BATCH_LIMIT)
  if (!ids) return sendError(res, 400, 'ids 必须是会话 id 数组')
  if (ids.length === 0) return sendJson(res, 200, { ok: true, titles: [] })
  const query = sessionQueryOf(ctx)
  if (!query || typeof query.readTitleSnapshots !== 'function') {
    return sendError(res, 503, '会话查询服务不可用')
  }
  const cache = cacheOf(deps)
  await cache.ensureLoaded()
  let snapshots = []
  try {
    snapshots = await query.readTitleSnapshots(ids)
  } catch (failure) {
    return sendError(res, 500, `读取会话标题失败：${failure instanceof Error ? failure.message : String(failure)}`)
  }
  const byId = new Map(ids.map((id) => [id, null]))
  for (const item of Array.isArray(snapshots) ? snapshots : []) {
    if (!item || typeof item.sessionId !== 'string') continue
    if (!byId.has(item.sessionId)) continue
    if (item.status === 'fulfilled') {
      const value = item.value || {}
      const titleSnapshot = value.title && typeof value.title.title === 'string' ? value.title : null
      const updatedAt = titleSnapshot && Number.isFinite(titleSnapshot.updatedAt)
        ? titleSnapshot.updatedAt
        : Number(value.session && value.session.createdAt) || 0
      byId.set(item.sessionId, {
        id: item.sessionId,
        title: titleSnapshot ? titleSnapshot.title : '',
        updatedAt,
        loaded: true,
      })
    } else {
      byId.set(item.sessionId, { id: item.sessionId, title: '', updatedAt: 0, loaded: false })
    }
  }
  const titles = []
  const toCache = []
  for (const id of ids) {
    const found = byId.get(id)
    if (found) {
      titles.push({ id: found.id, title: found.title, updatedAt: found.updatedAt, missing: !found.loaded })
      if (found.loaded) toCache.push({ id: found.id, title: found.title, updatedAt: found.updatedAt })
    } else {
      // 会话在两次请求间被删除或变成子代理：回调里标记结束，前端不再等它。
      titles.push({ id, title: '', updatedAt: 0, missing: true })
    }
  }
  await cache.setTitles(toCache)
  return sendJson(res, 200, { ok: true, titles })
}

async function handleSummaries({ body, res, ctx, deps }) {
  const ids = uniqueIds(body && body.ids, SUMMARY_BATCH_LIMIT)
  if (!ids) return sendError(res, 400, 'ids 必须是会话 id 数组')
  if (ids.length === 0) return sendJson(res, 200, { ok: true, summaries: [] })
  const query = sessionQueryOf(ctx)
  if (!query || typeof query.readSurface !== 'function') {
    return sendError(res, 503, '会话查询服务不可用')
  }
  const cache = cacheOf(deps)
  await cache.ensureLoaded()
  const cleanSummary = cleanSummaryOf(deps)
  const eventText = eventTextOf(deps)
  const summaries = []
  const toCache = []
  let cursor = 0
  const results = new Array(ids.length).fill(null)
  const workers = Array.from({ length: Math.min(4, ids.length) }, async () => {
    while (cursor < ids.length) {
      const index = cursor
      cursor += 1
      const id = ids[index]
      try {
        const surface = await query.readSurface(id)
        const events = Array.isArray(surface && surface.events) ? surface.events : []
        let summary = ''
        let updatedAt = 0
        for (let eventIndex = events.length - 1; eventIndex >= 0; eventIndex -= 1) {
          const text = cleanSummary(eventText(events[eventIndex]))
          if (text) {
            summary = text
            if (Number.isFinite(events[eventIndex].time)) updatedAt = events[eventIndex].time
            break
          }
        }
        results[index] = { id, summary, updatedAt, missing: false }
        toCache.push({ id, summary, updatedAt })
      } catch {
        // 单条摘要失败不影响整页；前端会结束加载态并保留已有摘要。
        results[index] = { id, summary: '', updatedAt: 0, missing: true }
      }
    }
  })
  await Promise.all(workers)
  for (const item of results) summaries.push(item)
  await cache.setSummaries(toCache)
  return sendJson(res, 200, { ok: true, summaries })
}

export async function handleSessionCenterRoute({ method, route, url, body, res, ctx, deps }) {
  if (method === 'GET' && route === '/sessions/light') {
    await handleLight({ url, res, ctx, deps })
    return true
  }
  if (method === 'POST' && route === '/sessions/titles') {
    await handleTitles({ body, res, ctx, deps })
    return true
  }
  if (method === 'POST' && route === '/sessions/summaries') {
    await handleSummaries({ body, res, ctx, deps })
    return true
  }
  return false
}
