import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { DevelopmentNode, RecordEvent, RecordPlacement } from '../../shared/development-record'

interface Binding {
  sessionId: string
  nodeId: string
  root: string
  cursor: number
}

export interface RecordContextData {
  title: string
  parentTitle: string
  at: number
  state: string
  sessionCount: number
  prompts: string[]
  results: string[]
  files: string
}

export class DevelopmentRecordStore {
  private readonly db: DatabaseSync

  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS development_nodes (
        ordinal INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, root TEXT NOT NULL, parentId TEXT,
        placement TEXT NOT NULL, title TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL,
        overrideState TEXT, overrideAt INTEGER
      );
      CREATE INDEX IF NOT EXISTS development_nodes_root ON development_nodes(root, ordinal);
      CREATE TABLE IF NOT EXISTS development_bindings (
        sessionId TEXT PRIMARY KEY, nodeId TEXT NOT NULL, root TEXT NOT NULL, cursor INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS development_events (
        ordinal INTEGER PRIMARY KEY, sessionId TEXT NOT NULL, sequence INTEGER NOT NULL,
        nodeId TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
        UNIQUE(sessionId, sequence)
      );
      CREATE INDEX IF NOT EXISTS development_events_node ON development_events(nodeId, ordinal);
      CREATE INDEX IF NOT EXISTS development_events_node_time ON development_events(nodeId, at, ordinal);
      CREATE INDEX IF NOT EXISTS development_events_lifecycle
        ON development_events(sessionId, sequence DESC) WHERE kind IN ('start', 'end');
      CREATE INDEX IF NOT EXISTS development_bindings_node ON development_bindings(nodeId);
    `)
    // 旧库补列，避免升级后读不到 overrideState/overrideAt。
    const columns = this.db.prepare('PRAGMA table_info(development_nodes)').all() as { name: string }[]
    if (!columns.some((column) => column.name === 'overrideState')) {
      this.db.exec('ALTER TABLE development_nodes ADD COLUMN overrideState TEXT')
    }
    if (!columns.some((column) => column.name === 'overrideAt')) {
      this.db.exec('ALTER TABLE development_nodes ADD COLUMN overrideAt INTEGER')
    }
    // 事件里同时保留了 sessionId 和 nodeId。绑定表若因旧版清理逻辑丢失，
    // 可以从事件重建，否则节点会变成没有会话、状态永远停在“等待指令”的孤儿。
    this.db.exec(`
      INSERT OR IGNORE INTO development_bindings(sessionId, nodeId, root, cursor)
      SELECT event.sessionId, event.nodeId, node.root, MAX(event.sequence)
      FROM development_events event JOIN development_nodes node ON node.id = event.nodeId
      GROUP BY event.sessionId, event.nodeId
    `)
  }

  close(): void {
    this.db.close()
  }

  list(root: string, before = Number.MAX_SAFE_INTEGER): { nodes: DevelopmentNode[]; cursor: number | null } {
    // 每个会话先取自己最后一条生命周期事件。只要有会话在执行，节点就仍在执行。
    const rows = this.db.prepare(`
      SELECT node.ordinal, node.id, node.parentId, node.placement, node.title, node.at,
        COALESCE((
          SELECT CASE
            WHEN event.kind = 'start' AND node.overrideState IS NOT NULL AND node.overrideAt >= event.at
              THEN node.overrideState
            WHEN event.kind = 'start' THEN '进行中'
            ELSE event.text
          END
          FROM development_bindings binding
          JOIN development_events event ON event.ordinal = (
            SELECT ordinal FROM development_events
            WHERE sessionId = binding.sessionId AND kind IN ('start', 'end')
            ORDER BY sequence DESC LIMIT 1
          )
          WHERE binding.nodeId = node.id
          ORDER BY (event.kind = 'start') DESC, event.at DESC, event.ordinal DESC
          LIMIT 1
        ), node.state) AS state,
        (SELECT COUNT(DISTINCT binding.sessionId) FROM development_bindings binding
          WHERE binding.nodeId = node.id) AS sessionCount,
        COALESCE((SELECT MAX(event.at) FROM development_events event WHERE event.nodeId = node.id), node.at) AS lastAt
      FROM development_nodes node
      WHERE node.root = ? AND node.ordinal < ? ORDER BY node.ordinal DESC LIMIT 61
    `).all(root, before) as unknown as (Omit<DevelopmentNode, 'sessionIds'> & { ordinal: number })[]
    const cursor = rows.length > 60 ? rows[59].ordinal : null
    // 编辑流事件只带 sessionId，必须把节点绑定的会话一起返回，渲染层才能按节点过滤。
    const page = rows.slice(0, 60)
    const bindings = page.length > 0
      ? this.db.prepare(`
          SELECT nodeId, sessionId FROM development_bindings
          WHERE nodeId IN (${page.map(() => '?').join(',')}) ORDER BY sessionId
        `).all(...page.map((row) => row.id)) as { nodeId: string; sessionId: string }[]
      : []
    const sessionsByNode = new Map<string, string[]>()
    for (const binding of bindings) {
      const list = sessionsByNode.get(binding.nodeId) ?? []
      list.push(binding.sessionId)
      sessionsByNode.set(binding.nodeId, list)
    }
    return {
      nodes: page.reverse().map(({ ordinal: _ordinal, ...node }) => ({
        ...node,
        sessionIds: sessionsByNode.get(node.id) ?? []
      })),
      cursor,
    }
  }

  detail(root: string, id: string): RecordEvent[] {
    return (this.db.prepare(`
      SELECT e.sessionId, e.sequence, e.at, e.kind, e.text
      FROM development_events e JOIN development_nodes n ON n.id = e.nodeId
      WHERE n.root = ? AND n.id = ? ORDER BY e.at DESC, e.ordinal DESC LIMIT 100
    `).all(root, id) as unknown as RecordEvent[]).reverse()
  }

  resolveAnchor(root: string, placement: RecordPlacement, anchor?: string): string | null {
    if (placement === 'main') {
      const tail = this.db.prepare(`
        SELECT id FROM development_nodes WHERE root = ? AND placement = 'main' ORDER BY ordinal DESC LIMIT 1
      `).get(root)
      return (tail?.id as string | undefined) ?? null
    }
    if (!anchor || !this.db.prepare('SELECT 1 FROM development_nodes WHERE root = ? AND id = ?').get(root, anchor)) {
      throw new Error('请选择当前项目的开发记录节点')
    }
    return anchor
  }

  bind(root: string, sessionId: string, placement: RecordPlacement, anchor?: string, at = Date.now()): void {
    const parentId = this.resolveAnchor(root, placement, anchor)
    const nodeId = placement === 'continue' && parentId ? parentId : randomUUID()
    // at 由调用方传入：自动补录历史会话时要用会话创建时间，否则节点会全部堆在导入当天。
    const createdAt = Number.isFinite(at) ? at : Date.now()
    this.db.exec('BEGIN')
    try {
      if (placement !== 'continue') {
        this.db.prepare(`
          INSERT INTO development_nodes (id, root, parentId, placement, title, at, state)
          VALUES (?, ?, ?, ?, '', ?, '等待指令')
        `).run(nodeId, root, parentId, placement, createdAt)
      }
      this.db.prepare('INSERT INTO development_bindings VALUES (?, ?, ?, -1)').run(sessionId, nodeId, root)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  binding(sessionId: string): Binding | undefined {
    return this.db.prepare('SELECT * FROM development_bindings WHERE sessionId = ?').get(sessionId) as Binding | undefined
  }

  sessions(): string[] {
    return this.db.prepare('SELECT sessionId FROM development_bindings').all().map((row) => String(row.sessionId))
  }

  hasNodes(root: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM development_nodes WHERE root = ? LIMIT 1').get(root))
  }

  /**
   * 会话已不存在时：这个会话自己一条事件都没有，就撤掉空绑定；只要它留下过
   * 事件就保留绑定 —— 绑定是节点状态和会话数的来源，删了会让时间线退回
   * “等待指令/未开始”。重试由 service 的 retry 清理负责，不靠删绑定。
   */
  discardEmpty(sessionId: string): string | null {
    const binding = this.binding(sessionId)
    if (!binding) return null
    const own = this.db.prepare('SELECT COUNT(*) AS total FROM development_events WHERE sessionId = ? AND nodeId = ?')
      .get(sessionId, binding.nodeId) as { total: number }
    if (own.total > 0) return null
    const events = this.db.prepare('SELECT COUNT(*) AS total FROM development_events WHERE nodeId = ?')
      .get(binding.nodeId) as { total: number }
    const others = this.db.prepare('SELECT COUNT(*) AS total FROM development_bindings WHERE nodeId = ? AND sessionId <> ?')
      .get(binding.nodeId, sessionId) as { total: number }
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM development_bindings WHERE sessionId = ?').run(sessionId)
      // 只有节点既没有事件、也没有别的会话在用时，才把节点一起删掉。
      if (events.total === 0 && others.total === 0) {
        this.db.prepare('DELETE FROM development_nodes WHERE id = ?').run(binding.nodeId)
      }
      this.db.exec('COMMIT')
      return binding.root
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * DSH 的“会话已空闲”广播只代表当前没有回合在跑，但用户中止、进程退出等
   * 情况可能没有 turn/end。这里给节点记一个覆盖状态：只要最后一条生命周期
   * 事件还是 start，就把「进行中」改成「已停止」，避免状态永远悬挂。
   * 覆盖只影响展示；下一次 append 到真实事件时会被清掉。
   */
  markIdle(sessionId: string, text = '已停止'): string | null {
    const binding = this.binding(sessionId)
    if (!binding) return null
    const last = this.db.prepare(`
      SELECT kind FROM development_events
      WHERE sessionId = ? AND kind IN ('start', 'end') ORDER BY sequence DESC LIMIT 1
    `).get(sessionId) as { kind: string } | undefined
    if (last?.kind !== 'start') return null
    this.db.prepare('UPDATE development_nodes SET overrideState = ?, overrideAt = ? WHERE id = ?')
      .run(text, Date.now(), binding.nodeId)
    return binding.root
  }

  /**
   * 删除节点时不能留下悬空的子节点：直接子节点改挂到被删节点的父节点上。
   * 只会删掉本节点的会话绑定与事件，别的项目/会话不受影响。
   */
  removeNode(root: string, id: string): boolean {
    const node = this.db.prepare('SELECT parentId FROM development_nodes WHERE root = ? AND id = ?').get(root, id) as
      { parentId: string | null } | undefined
    if (!node) return false
    this.db.exec('BEGIN')
    try {
      this.db.prepare('UPDATE development_nodes SET parentId = ? WHERE root = ? AND parentId IS ?')
        .run(node.parentId, root, id)
      this.db.prepare('DELETE FROM development_events WHERE nodeId = ?').run(id)
      this.db.prepare('DELETE FROM development_bindings WHERE nodeId = ?').run(id)
      this.db.prepare('DELETE FROM development_nodes WHERE root = ? AND id = ?').run(root, id)
      this.db.exec('COMMIT')
      return true
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * 给「从节点开启会话」准备最少量上下文：目标、上级节点、最近指令/结果/文件。
   * 只读本机记录，不触发模型，也不把完整历史塞进新会话。
   */
  context(root: string, id: string, limit = 200): RecordContextData | null {
    const node = this.db.prepare(`
      SELECT node.id, node.title, node.at, node.state, node.parentId,
        (SELECT parent.title FROM development_nodes parent WHERE parent.id = node.parentId) AS parentTitle,
        (SELECT COUNT(DISTINCT binding.sessionId) FROM development_bindings binding
          WHERE binding.nodeId = node.id) AS sessionCount
      FROM development_nodes node WHERE node.root = ? AND node.id = ?
    `).get(root, id) as {
      id: string
      title: string
      at: number
      state: string
      parentId: string | null
      parentTitle: string | null
      sessionCount: number
    } | undefined
    if (!node) return null
    const events = (this.db.prepare(`
      SELECT e.kind, e.text FROM development_events e
      WHERE e.nodeId = ? ORDER BY e.at DESC, e.ordinal DESC LIMIT ?
    `).all(id, Math.min(Math.max(limit, 20), 500)) as unknown as { kind: string; text: string }[]).reverse()
    const take = (kind: string): string[] => events
      .filter((entry) => entry.kind === kind && entry.text.trim())
      .map((entry) => entry.text.trim())
    const prompts = take('prompt')
    const results = take('result')
    const files = take('files').slice(-1)[0] ?? ''
    // 新建的分支节点还没有自己的指令：用父节点的最近进展作背景，否则新会话会拿到空上下文。
    if (!prompts.length && !results.length && node.parentId) {
      const parent = this.context(root, node.parentId, limit)
      if (parent) {
        return {
          ...parent,
          title: node.title,
          parentTitle: parent.title,
          at: node.at,
          state: node.state,
          sessionCount: node.sessionCount,
        }
      }
    }
    return {
      title: node.title,
      parentTitle: node.parentTitle ?? '',
      at: node.at,
      state: node.state,
      sessionCount: node.sessionCount,
      prompts: prompts.slice(-6),
      results: results.slice(-2),
      files,
    }
  }

  append(sessionId: string, entries: RecordEvent[], cursor: number): string | null {
    const binding = this.binding(sessionId)
    if (!binding || !Number.isSafeInteger(cursor) || cursor <= binding.cursor) return null
    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO development_events (sessionId, sequence, nodeId, at, kind, text)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    this.db.exec('BEGIN')
    try {
      let changed = false
      for (const { sequence, at, kind, text } of entries) {
        if (!Number.isSafeInteger(sequence) || sequence <= binding.cursor || sequence > cursor ||
          !Number.isFinite(at) || typeof text !== 'string') continue
        if (!insert.run(sessionId, sequence, binding.nodeId, at, kind, text).changes) continue
        changed = true
        if (kind === 'prompt') {
          // 节点时间代表「这个任务从什么时候开始」，不能被后来补录的旧会话改写。
          this.db.prepare('UPDATE development_nodes SET title = ? WHERE id = ? AND title = \'\'')
            .run(text.replace(/\s+/g, ' ').slice(0, 96), binding.nodeId)
        }
      }
      if (changed) {
        // 收到真实事件后以事件为准，清掉「已停止」的临时覆盖。
        this.db.prepare('UPDATE development_nodes SET overrideState = NULL, overrideAt = NULL WHERE id = ?')
          .run(binding.nodeId)
      }
      this.db.prepare('UPDATE development_bindings SET cursor = ? WHERE sessionId = ?').run(cursor, sessionId)
      this.db.exec('COMMIT')
      return changed ? binding.root : null
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
}
