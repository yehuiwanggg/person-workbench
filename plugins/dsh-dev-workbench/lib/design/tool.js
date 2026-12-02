import { mkdirSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

const KINDS = ['web', 'app', 'tablet', 'poster', 'slides', 'email']

function resolveRoot(input, cwd) {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (!raw) return join(cwd, 'design')
  const abs = isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw)
  // 允许模型直接传刚写的 index.html；目录取文件所在目录。
  if (/\.html?$/i.test(abs)) return dirname(abs)
  return basename(abs).toLowerCase() === 'design' ? abs : join(abs, 'design')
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

/**
 * 模型侧的「打开设计工作台」信号。
 *
 * 这是触发设计画布的权威入口：用户提到设计、模型写完 design/ 下的 HTML，
 * 或需要让用户看到多屏效果时调用；壳层收到 SSE 后自动切到设计 tab。
 * 关键词兜底在 events.js，不能替代这个工具——自然语言猜测误判率太高。
 */
export function registerDesignTool(ctx, wb) {
  const tools = ctx.tools
  if (!tools || typeof tools.register !== 'function') return () => {}

  return tools.register({
    name: 'design_open',
    description:
      '在 Person Workbench 的设计工作台打开项目的 design/ 目录。用户要求做界面/页面/原型，或你刚写完 design/ 下的 HTML 时调用；调用后左侧会显示设计画布。',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description:
            '可选。设计目录、项目根目录或刚写的 HTML 文件路径（绝对路径或相对会话目录）。省略时用当前会话目录下的 design/。',
        },
        kind: {
          type: 'string',
          enum: KINDS,
          description: '可选。画布默认显示类型；web/app/tablet/poster/slides/email。',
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
          origin: { type: 'string' },
        },
        required: ['text', 'root', 'origin'],
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args, exec) {
      const cwd = await sessionCwd(ctx, exec)
      const root = resolveRoot(args && typeof args === 'object' ? args.path : '', cwd)
      mkdirSync(root, { recursive: true })
      const info = await wb.ensureDesignServer(root)
      // 打开前留一版，用户改坏了可以回到模型动手前。
      wb.designSnapshot(root, '打开设计工作台')
      wb.broadcast({
        type: 'design',
        action: 'open',
        root,
        origin: info.origin,
        reason: 'tool',
        kind: args && typeof args === 'object' && KINDS.includes(args.kind) ? args.kind : undefined,
        at: Date.now(),
      })
      const files = wb.designFileList(root)
      return {
        text: `已打开设计工作台：${root}${files.length ? `（${files.length} 屏）` : '（还没有 HTML，写完调用一次即可刷新）'}。`,
        root,
        origin: info.origin,
      }
    },
  })
}