// 模型侧的工作台预览入口。
//
// 预览页面是工作台里真实的 <webview>，模型通过本机控制口让主进程用 CDP
// 操作它：看到的 DOM 和用户看到的一致，点击/输入都是真实事件，React 能正常响应。
// 工具本身不碰 Electron，只读主进程写下的控制文件（URL + token），再做 HTTP 调用。
import { readFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { dshHome } from './common.js'
import { str } from '../shared.js'

const CONTROL_FILE = '.person-workbench-preview.json'
const ACTIONS = ['open', 'close', 'snapshot', 'click', 'type', 'press', 'eval', 'screenshot', 'viewport', 'console', 'refresh']
const MAX_TEXT = 4000

function controlFile() {
  return resolve(dshHome(), CONTROL_FILE)
}

async function controlInfo() {
  let raw
  try {
    raw = await readFile(controlFile(), 'utf8')
  } catch {
    throw new Error('工作台预览服务未连接：请先在项目卡片点「预览」打开一次页面')
  }
  let info
  try {
    info = JSON.parse(raw)
  } catch {
    throw new Error('工作台预览控制文件损坏：请重启工作台')
  }
  if (!info || typeof info.url !== 'string' || typeof info.token !== 'string') {
    throw new Error('工作台预览控制文件缺少地址或 token：请重启工作台')
  }
  return info
}

async function callControl(body, signal) {
  const info = await controlInfo()
  let response
  try {
    response = await fetch(info.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-person-workbench-preview-token': info.token,
      },
      body: JSON.stringify(body),
      signal,
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`连不上工作台预览控制口：${reason}`)
  }
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload || payload.ok === false) {
    const message = payload?.error?.message || `预览命令失败（HTTP ${response.status}）`
    throw new Error(message)
  }
  return payload.result
}

/** DSH 会话 id 可能带 session- 前缀；主进程统一按裸 id 比较。 */
function sessionIdOf(exec) {
  const session = exec?.agent?.session
  const raw = typeof session?.id === 'string' ? session.id : session?.header?.id
  return typeof raw === 'string' ? raw.trim().replace(/^session-/, '') : ''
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

function resolvePath(cwd, value) {
  const raw = str(value).trim()
  if (!raw) return ''
  return isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw)
}

function clip(value, max = MAX_TEXT) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null)
  return text.length > max ? `${text.slice(0, max)}\n…（已截断）` : text
}

function snapshotText(data) {
  if (!data || typeof data !== 'object') return clip(data)
  const elements = Array.isArray(data.elements) ? data.elements : []
  const lines = [
    `页面：${data.title || '(无标题)'}`,
    `地址：${data.url || ''}`,
    elements.length ? `可操作元素 ${elements.length} 个：` : '没有可操作元素。',
    ...elements.map((item) => {
      const bits = [`[${item.ref}]`, item.tag, item.role && item.role !== item.tag ? item.role : '', `“${item.name || ''}”`]
      if (item.type) bits.push(`type=${item.type}`)
      if (item.value) bits.push(`value=“${clip(item.value, 80)}”`)
      if (item.disabled) bits.push('(disabled)')
      return bits.filter(Boolean).join(' ')
    }),
    data.text ? `\n页面文本：\n${clip(data.text, 3000)}` : '',
  ].filter(Boolean)
  return lines.join('\n')
}

function consoleText(input) {
  const lines = Array.isArray(input) ? input : Array.isArray(input?.lines) ? input.lines : []
  if (!lines.length) return '控制台没有输出。'
  return lines
    .slice(-60)
    .map((line) => {
      let text = line?.text || ''
      try {
        const parsed = JSON.parse(text)
        const args = Array.isArray(parsed?.args)
          ? parsed.args.map((arg) => arg?.value ?? arg?.description ?? '').filter(Boolean).join(' ')
          : ''
        text = args || parsed?.exceptionDetails?.exception?.description || parsed?.entry?.text || text
      } catch {
        // 保留原始文本。
      }
      return `[${line?.level || 'console'}] ${clip(String(text), 500)}`
    })
    .join('\n')
}

/**
 * 注册 workbench_preview：让 DSH 在工作台的真实预览页里做功能测试。
 *
 * 这里只做参数整理和结果排版；真正的 DOM/输入由主进程 CDP 执行，
 * 工具进程拿不到 Electron 页面，也不需要拿。
 */
export function registerPreviewTool(ctx) {
  const tools = ctx.tools
  if (!tools || typeof tools.register !== 'function') return () => {}

  return tools.register({
    name: 'workbench_preview',
    description:
      '通过 Person Workbench 的真实预览页面操作本地 Web 应用（不是另开浏览器）。open 默认在后台的隐藏离屏窗口里运行（需要给本地 url），返回 id，之后用 id 做 snapshot/click/type/eval/screenshot/console 等动作，不弹窗、不打断用户；只有用户明确说“打开给我看/一起看”时才传 visible=true 打开可见预览。先 open，再用 snapshot 看页面和可操作元素；用 snapshot 返回的 ref 执行 click/type；需要时截图、看控制台。适合改完页面后做功能自测。后台最多同时 2 个。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ACTIONS,
          description: 'open 打开预览；snapshot 看页面和元素；click/type/press 操作；eval 执行 JS；screenshot 截图；viewport 设置视口（截图前用）；console 看控制台；refresh 刷新；close 关闭（带 id 时关闭后台验证）。',
        },
        background: {
          type: 'boolean',
          description: '可选，仅 open。默认 true（只要给了 url 就在隐藏窗口里跑）；传 false 等同于 visible=true。',
        },
        visible: {
          type: 'boolean',
          description: '可选，仅 open。true 时打开用户能看到的预览弹窗，用于用户明确要求一起看；自测不要传。',
        },
        id: {
          type: 'number',
          description: '后台验证返回的 id。open(background=true) 之后的 snapshot/click/type/press/eval/screenshot/viewport/console/refresh/close 都带它。',
        },
        path: {
          type: 'string',
          description: '可选。项目目录，绝对路径或相对会话目录；省略时用当前会话目录。',
        },
        url: {
          type: 'string',
          description: '可选，仅 open。覆盖预览地址；只允许本机 http(s)。',
        },
        mode: {
          type: 'string',
          enum: ['web', 'h5'],
          description: '可选，仅 open。web 普通宽度，h5 手机宽度。',
        },
        ref: {
          type: 'number',
          description: 'click/type 必填。snapshot 返回的元素编号。',
        },
        text: {
          type: 'string',
          description: 'type 必填。要输入的文本。',
        },
        clear: {
          type: 'boolean',
          description: '可选，仅 type。先清空输入框再输入。',
        },
        key: {
          type: 'string',
          enum: ['Enter', 'Escape', 'Tab', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'],
          description: 'press 必填。要按的键。',
        },
        expression: {
          type: 'string',
          description: 'eval 必填。在页面里执行的 JS 表达式，返回值会回传。',
        },
        width: {
          type: 'number',
          description: '可选，仅 viewport 或 open(background)。宽度：viewport 320–3840；后台窗口默认 1280。',
        },
        height: {
          type: 'number',
          description: '可选，仅 viewport 或 open(background)。高度：viewport 240–2160；后台窗口默认 800。',
        },
        dpr: {
          type: 'number',
          description: '可选，仅 viewport。设备像素比，默认 1。',
        },
        mobile: {
          type: 'boolean',
          description: '可选，仅 viewport。是否模拟移动端触摸。',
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
          action: { type: 'string' },
          ok: { type: 'boolean' },
          data: { type: 'object', additionalProperties: true },
        },
        required: ['text', 'action', 'ok'],
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args, exec) {
      const input = args && typeof args === 'object' ? args : {}
      const action = str(input.action) || 'snapshot'
      const cwd = await sessionCwd(ctx, exec)
      const path = resolvePath(cwd, input.path)
      const body = { action }
      // open 默认后台（见下方）；这里先声明，结果文案也要用。
      let background = false
      // open 默认用会话目录；其它动作默认操作当前已打开的预览，
      // 只有显式给了 path 才按项目匹配，避免 cwd 和预览项目不一致时误报未打开。
      if (path) body.path = path
      else if (action === 'open') body.path = cwd

      // 后台验证的后续动作靠 id 定位隐藏窗口；可见预览没有 id，忽略它。
      if (action !== 'open' && Number.isInteger(input.id) && input.id > 0) body.id = input.id

      if (action === 'open') {
        const url = str(input.url)
        // 默认走后台：模型自测时弹窗会打断用户；只有用户明确要一起看才可见。
        const wantsVisible = input.visible === true || input.background === false
        background = !wantsVisible && Boolean(url)
        if (background) body.background = true
        if (url) body.url = url
        if (input.mode === 'h5') body.mode = 'h5'
        if (background) {
          if (Number.isFinite(input.width)) body.width = Number(input.width)
          if (Number.isFinite(input.height)) body.height = Number(input.height)
        }
        // 带会话 id，主进程才能在该回合结束时自动关闭；手动预览没有这个值。
        const sessionId = sessionIdOf(exec)
        if (sessionId) body.sessionId = sessionId
      } else if (action === 'click' || action === 'type') {
        body.ref = input.ref
        if (action === 'type') {
          body.text = str(input.text)
          body.clear = input.clear === true
        }
      } else if (action === 'press') {
        body.key = str(input.key)
      } else if (action === 'eval') {
        body.expression = str(input.expression)
      } else if (action === 'viewport') {
        if (Number.isFinite(input.width)) body.width = Number(input.width)
        if (Number.isFinite(input.height)) body.height = Number(input.height)
        if (Number.isFinite(input.dpr)) body.dpr = Number(input.dpr)
        if (input.mobile === true) body.mobile = true
      }

      const result = await callControl(body, exec?.signal)
      let text
      if (action === 'snapshot') text = snapshotText(result)
      else if (action === 'console') text = consoleText(result)
      else if (action === 'open') {
        text = background
          ? `已在后台验证中打开：${result?.url || input.url}\nid=${result?.id}，后续动作带 id=${result?.id}；用户界面不会被打断。`
          : `预览已打开：${result?.url || path}\n${input.url ? '（按你的要求打开可见预览）' : '（没给 url，只能打开项目可见预览；自测建议下一轮给 url 走后台）'}\n之后用 snapshot 查看页面。`
      }
      else if (action === 'close') text = Number.isInteger(input.id) ? '后台验证已关闭。' : '预览已关闭。'
      else if (action === 'screenshot') text = `截图已保存：${result?.file || '(未知路径)'}`
      else if (action === 'click') text = `已点击 [${result?.ref}] ${result?.name || ''}`.trim()
      else if (action === 'type') text = `已输入 ${result?.length ?? 0} 个字符${result?.changed === false ? '（值没有变化）' : ''}。`
      else if (action === 'press') text = `已按键：${result?.key || ''}`
      else if (action === 'viewport') {
        text = result?.width
          ? `视口已设为 ${result.width}×${result.height}${result.mobile ? '（移动端）' : ''}。`
          : '视口已恢复自适应。'
      } else if (action === 'refresh') text = `预览已刷新：${result?.url || ''}`.trim()
      else text = clip(result)
      // output schema 的 data 必须是对象；refresh/console 现在返回对象，
      // eval 的原始值也统一包一层，避免 DSH 因 undefined/数组拒绝无损 JSON。
      const data =
        result && typeof result === 'object' && !Array.isArray(result)
          ? result
          : result === undefined
            ? { value: null }
            : { value: result }
      return { text, action, ok: true, data }
    },
  })
}