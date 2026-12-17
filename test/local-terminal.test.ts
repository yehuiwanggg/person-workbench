import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  LocalTerminalService,
  type SpawnPty,
} from '../src/main/terminal/local-terminal'

class FakePty {
  cols = 100
  rows = 24
  written: string[] = []
  resized: Array<[number, number]> = []
  killed = 0
  private onDataListener: ((data: string) => void) | null = null
  private onExitListener: ((event: { exitCode: number; signal?: number }) => void) | null = null

  onData(listener: (data: string) => void): void {
    this.onDataListener = listener
  }

  onExit(listener: (event: { exitCode: number; signal?: number }) => void): void {
    this.onExitListener = listener
  }

  write(data: string): void {
    this.written.push(data)
  }

  resize(cols: number, rows: number): void {
    this.resized.push([cols, rows])
  }

  kill(): void {
    this.killed += 1
  }

  emitData(data: string): void {
    this.onDataListener?.(data)
  }

  exit(code: number): void {
    this.onExitListener?.({ exitCode: code })
  }
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'pw-terminal-'))
  const events: Array<{ channel: string; payload: unknown }> = []
  const spawns: Array<{ command: string; args: string[]; options: Record<string, unknown> }> = []
  const ptys: FakePty[] = []
  const spawn = ((command: string, args: string[], options: Record<string, unknown>) => {
    const fake = new FakePty()
    ptys.push(fake)
    spawns.push({ command, args, options })
    return fake
  }) as unknown as SpawnPty
  const service = new LocalTerminalService((event) => events.push(event), spawn)
  return { root, events, spawns, ptys, service }
}

test('terminal sessions spawn in the requested directory and forward io', () => {
  const { root, events, spawns, ptys, service } = setup()
  // 服务把目录统一成真实路径：Windows 临时目录可能是 8.3 短名（RUNNER~1），
  // GitHub runner 上 realpath 会展开成长名，断言必须按展开后的路径比。
  const resolvedRoot = realpathSync.native(root)
  try {
    const session = service.create({ path: root, cols: 9999, rows: 1 })
    assert.equal(session.path, resolvedRoot)
    assert.match(session.id, /^[0-9a-f-]{36}$/)
    assert.equal(spawns.length, 1)
    assert.equal(spawns[0].options.cwd, resolvedRoot)
    assert.equal(spawns[0].options.cols, 400)
    assert.equal(spawns[0].options.rows, 5)
    assert.equal((spawns[0].options.env as Record<string, string>).ELECTRON_RUN_AS_NODE, undefined)
    assert.equal((spawns[0].options.env as Record<string, string>).NODE_OPTIONS, undefined)
    assert.equal((spawns[0].options.env as Record<string, string>).TERM, 'xterm-256color')

    service.write(session.id, 'pwd\r')
    assert.deepEqual(ptys[0].written, ['pwd\r'])
    service.resize(session.id, 200, 60)
    assert.deepEqual(ptys[0].resized, [[200, 60]])

    ptys[0].emitData('D:\\demo\r\n')
    assert.deepEqual(events.at(-1), {
      channel: 'terminal:data',
      payload: { id: session.id, data: 'D:\\demo\r\n' },
    })
  } finally {
    service.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('terminal close is idempotent and stops forwarding data', () => {
  const { root, events, ptys, service } = setup()
  try {
    const session = service.create({ path: root, cols: 100, rows: 24 })
    service.close(session.id)
    service.close(session.id)
    assert.equal(ptys[0].killed, 1)
    ptys[0].emitData('late data')
    assert.equal(events.length, 0)
  } finally {
    service.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('terminal rejects missing and non-directory paths', () => {
  const { root, service } = setup()
  const file = join(root, 'a.txt')
  writeFileSync(file, 'x')
  try {
    assert.throws(() => service.create({ path: '', cols: 100, rows: 24 }), /终端目录不能为空/)
    assert.throws(
      () => service.create({ path: join(root, 'missing'), cols: 100, rows: 24 }),
      /终端目录不存在/,
    )
    assert.throws(() => service.create({ path: file, cols: 100, rows: 24 }), /终端只能在工作目录中打开/)
  } finally {
    service.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})
