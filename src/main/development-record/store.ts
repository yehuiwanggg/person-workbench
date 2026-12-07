import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { DevelopmentNode, RecordEvent, RecordPlacement } from '../../shared/development-record'

interface Binding {
  sessionId: string
  nodeId: string
  root: string
  cursor: number
}

export class DevelopmentRecordStore {
  private readonly db: DatabaseSync

  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS development_nodes (
        ordinal INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, root TEXT NOT NULL, parentId TEXT,
        placement TEXT NOT NULL, title TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL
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
  }

  close(): void {
    this.db.close()
  }

  list(root: string, before = Number.MAX_SAFE_INTEGER): { nodes: DevelopmentNode[]; cursor: number | null } {
    // 每个会话先取自己最后一条生命周期事件。只要有会话在执行，节点就仍在执行。
    const rows = this.db.prepare(`
      SELECT node.ordinal, node.id, node.parentId, node.placement, node.title, node.at,
        COALESCE((
          SELECT CASE WHEN event.kind = 'start' THEN '进行中' ELSE event.text END
          FROM development_bindings binding
          JOIN development_events event ON event.ordinal = (
            SELECT ordinal FROM development_events
            WHERE sessionId = binding.sessionId AND kind IN ('start', 'end')
            ORDER BY sequence DESC LIMIT 1
          )
          WHERE binding.nodeId = node.id
          ORDER BY (event.kind = 'start') DESC, event.at DESC, event.ordinal DESC
          LIMIT 1
        ), node.state) AS state
      FROM development_nodes node
      WHERE node.root = ? AND node.ordinal < ? ORDER BY node.ordinal DESC LIMIT 61
    `).all(root, before) as unknown as (DevelopmentNode & { ordinal: number })[]
    const cursor = rows.length > 60 ? rows[59].ordinal : null
    return {
      nodes: rows.slice(0, 60).reverse().map(({ ordinal: _ordinal, ...node }) => node),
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

  bind(root: string, sessionId: string, placement: RecordPlacement, anchor?: string): void {
    const parentId = this.resolveAnchor(root, placement, anchor)
    const nodeId = placement === 'continue' && parentId ? parentId : randomUUID()
    this.db.exec('BEGIN')
    try {
      if (placement !== 'continue') {
        this.db.prepare(`
          INSERT INTO development_nodes (id, root, parentId, placement, title, at, state)
          VALUES (?, ?, ?, ?, '', ?, '等待指令')
        `).run(nodeId, root, parentId, placement, Date.now())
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
          this.db.prepare('UPDATE development_nodes SET title = ?, at = ? WHERE id = ? AND title = \'\'')
            .run(text.replace(/\s+/g, ' ').slice(0, 96), at, binding.nodeId)
        }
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
