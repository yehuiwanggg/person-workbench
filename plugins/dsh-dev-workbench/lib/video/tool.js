import { mkdirSync } from 'node:fs'
import { readVideoState, videoSummaryText } from './project.js'
import { resolveVideoRoot } from '../workbench/registry.js'

/**
 * 视频工作台的模型侧工具。
 *
 * 定位和 design_open 一样：真正「打开/切换界面」只有模型能主动触发，
 * 用关键词兜底误判率太高。区别是视频工作台的读写都发生在 Electron 主进程，
 * 插件这边只能读磁盘上的项目文件，所以给模型的是一读一开两个工具：
 * - video_status：直接读 `<项目>/video/*.json`，告诉模型现在拍到哪一步了；
 * - video_open：广播 type=video 信号，让壳把左侧切到视频页。
 */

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

/**
 * 注册视频工作台工具。
 * @returns 释放函数；宿主没有 tools 服务时返回空函数。
 */
export function registerVideoTools(ctx, wb) {
  const tools = ctx.tools
  if (!tools || typeof tools.register !== 'function') return () => {}
  const disposers = []

  disposers.push(tools.register({
    name: 'video_status',
    description:
      '读取当前项目的视频工作台状态：项目参数、分镜数量与各状态、进行中/失败任务、最近导出。用户问「视频做到哪了」「还差几镜」或你要决定下一步拍什么时调用。',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '可选。项目根目录或它的 video 目录（绝对路径或相对会话目录）。省略时用当前会话目录。',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string' },
          root: { type: 'string' },
        },
        required: ['text', 'root'],
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args, exec) {
      const cwd = await sessionCwd(ctx, exec)
      const root = resolveVideoRoot(args && typeof args === 'object' ? args.path : '', cwd, wb.workbenchRegistry)
      const state = readVideoState(root)
      return { text: videoSummaryText(state), root }
    },
  }))

  disposers.push(tools.register({
    name: 'video_open',
    description:
      '在 Person Workbench 里打开视频工作台的指定视频项目（左侧切到「视频」页）。视频工作台独立管理自己的项目，不依赖开发项目；在视频会话里省略 path 即当前片子，在其他会话里应显式给出 path。只切界面，不会替你生成内容。',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '可选。视频项目目录、视频工作区目录或兼容旧布局的 `<开发项目>/video`（绝对路径或相对会话目录）。在视频会话中省略时用当前片子；开发会话中省略会解析为当前项目的 video/ 旧布局。',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string' },
          root: { type: 'string' },
        },
        required: ['text', 'root'],
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args, exec) {
      const cwd = await sessionCwd(ctx, exec)
      const root = resolveVideoRoot(args && typeof args === 'object' ? args.path : '', cwd, wb.workbenchRegistry)
      mkdirSync(root, { recursive: true })
      const state = readVideoState(root)
      try {
        wb.broadcast({ type: 'video', action: 'open', root, reason: 'tool', at: Date.now() })
      } catch {
        // 广播失败（没有订阅者/壳没启动）不影响模型继续干活。
      }
      const hint = state.shots.length
        ? `（${state.shots.length} 镜，${state.shots.filter((shot) => shot?.status === 'done').length} 镜已生成）`
        : '（还没有分镜，先在视频页生成分镜）'
      return { text: `已打开视频工作台：${root}${hint}`, root }
    },
  }))

  return () => {
    for (const dispose of disposers) {
      try {
        if (typeof dispose === 'function') dispose()
      } catch {
        // 释放失败不应影响插件卸载。
      }
    }
  }
}
