// 本机工作台终端：只承载“在项目目录里开一个真实 shell”，
// 不接管启动/构建进程，也不读项目配置。渲染层只拿会话 id 和输出流。

export interface LocalTerminalCreateInput {
  path: string
  cols: number
  rows: number
}

export interface LocalTerminalSession {
  id: string
  path: string
}

export interface LocalTerminalData {
  id: string
  data: string
}

export interface LocalTerminalExit {
  id: string
  exitCode: number
  signal?: number
}

export interface LocalTerminalApi {
  create: (input: LocalTerminalCreateInput) => Promise<LocalTerminalSession>
  write: (id: string, data: string) => void
  resize: (id: string, cols: number, rows: number) => void
  close: (id: string) => void
  onData: (callback: (event: LocalTerminalData) => void) => () => void
  onExit: (callback: (event: LocalTerminalExit) => void) => () => void
}