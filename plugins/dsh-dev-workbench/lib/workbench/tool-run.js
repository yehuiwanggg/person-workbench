// 模型侧的工作台运行入口。
//
// 为什么要这个工具：进程必须由工作台 spawn，用户才能在工作台里看到日志、预览，
// 并在想停的时候一键停掉（stopServer 只能杀自己起的 pid 树）。模型如果用 shell
// 自己在后台常驻启动，进程就不受工作台管理，面板显示未运行、也停不掉。
// 所以这里把「启动/停止/查看状态」收敛成工具，命令仍要过 run-command 白名单。
import { stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { str } from '../shared.js'

const ACTIONS = ['start', 'stop', 'status']
const TAIL_LINES = 30
const SETTLE_TIMEOUT_MS = 12_000

function tailText(wb, id) {
  const lines = wb.readLogs(id, 0)?.lines ?? []
  return lines
    .slice(-TAIL_LINES)
    .map((line) => (line && typeof line.text === 'string' ? line.text : ''))
    .filter(Boolean)
    .join('\n')
}

async function sessionCwd(ctx, exec) {
  const session = exec?.agent?.session
  const workingDirectory = ctx.get('workingDirectory')
  if (workingDirectory) {
    try {
      if (exec?.agent && typeof workingDirectory.ensure === 'function') {
        const ensured = await workingDirectory.ensure(exec.agent, exec.signal)
        if (typeof ensured === 'string' && ensured) return ensured
      }
    } catch {
      // 目录被删/权限变化时退到会话记录，工具本身不应因此不可用。
    }
    try {
      if (session && typeof workingDirectory.get === 'function') {
        const current = workingDirectory.get(session)
        if (typeof current === 'string' && current) return current
      }
    } catch {
      // 同上。
    }
  }
  return session?.cwd || session?.header?.cwd || process.cwd()
}

// 启动是异步的：spawn 完状态还是 starting，端口探活/进程退出都在后台推进。
// 工具里等一小会儿，把「起来了」还是「已经退出」直接告诉模型，省一次往返。
async function waitSettled(wb, id) {
  const deadline = Date.now() + SETTLE_TIMEOUT_MS
  while (Date.now() < deadline) {
    const state = wb.serverState(id)
    if (state.status !== 'starting' && state.status !== 'installing') return state
    await new Promise((done) => setTimeout(done, 400))
  }
  return wb.serverState(id)
}

function resultOf(text, state) {
  return {
    text,
    status: state.status,
    url: state.url || '',
    port: state.port || 0,
    pid: state.pid || 0,
    command: state.command || '',
  }
}

/**
 * 注册 workbench_run：让 DSH 把常驻服务交给工作台启动/停止。
 *
 * 启动命令可以留空走探测，也可以显式给（多模块仓库探测常常不对）；
 * 显式命令必须过白名单，且显式命令不再自动补 install/build——顺序由调用方负责。
 */
export function registerRunTool(ctx, wb) {
  const tools = ctx.tools
  if (!tools || typeof tools.register !== 'function') return () => {}

  return tools.register({
    name: 'workbench_run',
    description:
      '通过 Person Workbench 启动/停止本地开发服务。启动后进程归工作台管理（日志、端口探活、预览、停止都在工作台里）；需要常驻服务时用本工具，不要自己在 shell 里后台启动。命令可省略走自动探测，探测不准时用 command 指定（例如 npm run dev:h5、python -m uvicorn app.main:app --host 127.0.0.1 --port 8000）。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ACTIONS,
          description: 'start 启动（已运行则直接返回现状）、stop 停止、status 查看状态与最近日志。',
        },
        path: {
          type: 'string',
          description: '可选。项目目录，绝对路径或相对会话目录；省略时用当前会话目录。',
        },
        command: {
          type: 'string',
          description:
            '可选，仅 start。启动命令，只允许运行时白名单（node/npm/pnpm/yarn/python/java/mvn/go/dotnet 等）且不能含 shell 语法；省略时用工作台探测结果。',
        },
        port: {
          type: 'number',
          description: '可选，仅 start。预期端口（1-65535），用于端口探活与预览地址；省略时用探测值。',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string' },
          status: { type: 'string' },
          url: { type: 'string' },
          port: { type: 'number' },
          pid: { type: 'number' },
          command: { type: 'string' },
        },
        required: ['text', 'status', 'url', 'port', 'pid', 'command'],
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args, exec) {
      const input = args && typeof args === 'object' ? args : {}
      const action = str(input.action) || 'status'
      const cwd = await sessionCwd(ctx, exec)
      const raw = str(input.path).trim()
      const target = raw ? (isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw)) : cwd
      const info = await stat(target).catch(() => null)
      if (!info || !info.isDirectory()) throw new Error(`不是文件夹：${target}`)
      const project = await wb.ensureProject(target)
      const id = project.id

      if (action === 'start') {
        const state = await wb.startServer(id, {}, { command: input.command, port: input.port })
        const settled = state.status === 'starting' || state.status === 'installing' ? await waitSettled(wb, id) : state
        const tail = tailText(wb, id)
        const running = settled.status === 'running'
        const lines = [
          running ? `已在工作台启动：${project.name}` : `已交给工作台后台启动（${settled.status === 'starting' ? '构建或启动中' : settled.status}）：${project.name}`,
          `目录：${target}`,
          settled.command ? `命令：${settled.command}` : '',
          settled.phases && settled.phases.length > 1 ? `步骤：${settled.phases.join(' → ')}` : '',
          settled.url ? `地址：${settled.url}` : settled.port ? `端口：${settled.port}` : '',
          settled.exit ? `退出码：${settled.exit.code === null || settled.exit.code === undefined ? '被终止' : settled.exit.code}` : '',
          tail ? `最近日志：\n${tail}` : '',
          running
            ? '进程由工作台管理，用户在工作台点「停止」即可结束。'
            : settled.status === 'starting' || settled.status === 'installing'
              ? '进程还在工作台里继续起（Java 多模块构建几分钟是正常的），不要自己在 shell 里另起一份；' +
                '稍后用 action=status 查看进度和日志，起来后工作台会显示地址。'
              : '看日志调整命令后可用本工具重试。',
        ].filter(Boolean)
        return resultOf(lines.join('\n'), settled)
      }

      if (action === 'stop') {
        await wb.stopServer(id)
        const state = wb.serverState(id)
        const text = [`已停止：${project.name}`, `目录：${target}`, '相关进程树已结束（端口应已释放）。'].join('\n')
        return resultOf(text, state)
      }

      const state = wb.serverState(id)
      const tail = tailText(wb, id)
      const text = [
        `状态：${state.status}`,
        `目录：${target}`,
        state.command ? `命令：${state.command}` : '',
        state.url ? `地址：${state.url}` : '',
        state.exit ? `上次退出码：${state.exit.code === null || state.exit.code === undefined ? '被终止' : state.exit.code}` : '',
        tail ? `最近日志：\n${tail}` : '',
      ]
        .filter(Boolean)
        .join('\n')
      return resultOf(text, state)
    },
  })
}
