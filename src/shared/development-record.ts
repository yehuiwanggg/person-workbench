export type RecordPlacement = 'main' | 'branch' | 'continue'
export type RecordEventKind = 'prompt' | 'start' | 'result' | 'tool' | 'files' | 'end'

export interface RecordEvent {
  sessionId: string
  sequence: number
  at: number
  kind: RecordEventKind
  text: string
}

export interface DevelopmentNode {
  id: string
  parentId: string | null
  placement: 'main' | 'branch'
  title: string
  at: number
  state: string
}

export interface DevelopmentRecordApi {
  list: (root: string, before?: number) => Promise<{
    nodes: DevelopmentNode[]
    cursor: number | null
  }>
  detail: (root: string, node: string) => Promise<RecordEvent[]>
  open: (root: string, placement: RecordPlacement, anchor?: string) => Promise<string>
  onChanged: (listener: (root: string) => void) => () => void
}
