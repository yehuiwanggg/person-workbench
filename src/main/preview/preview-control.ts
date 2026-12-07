// 预览控制服务：把工作台里的 <webview> 暴露给 DSH 工具。
//
// 预览页面不是独立 BrowserWindow，而是主窗口里的 guest WebContents。工具侧
// 只和本机控制口通信，主进程用 CDP 检查/操作这个 guest，因此模型看到和点的
// 就是用户正在看的同一个页面，不另开一套浏览器。
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { ipcMain, webContents, type BrowserWindow, type WebContents } from 'electron'
import {
  isLoopbackHttpUrl,
  type PreviewGuestInput,
  type PreviewMode,
  type PreviewOpenRequest,
  type PreviewOpenResult
} from '../../shared/preview'

const OPEN_EVENT = 'preview:open-request'
const CLOSE_EVENT = 'preview:close-request'
const VERIFY_EVENT = 'preview:session-start'
const SESSION_END_EVENT = 'preview:session-ended'
const CONTROL_FILE = '.person-workbench-preview.json'
const MAX_BODY_BYTES = 1024 * 1024
const OPEN_TIMEOUT_MS = 25_000

interface ConsoleLine {
  at: number
  level: string
  text: string
}

interface PreviewGuest {
  id: number
  path: string
  url: string
  target: WebContents
  console: ConsoleLine[]
  // 最近一次 snapshot 的 ref → 指纹。页面热更新后 ref 可能指向另一个元素，
  // 点击/输入前用它拦住“旧 ref 点了新节点”这种静默错误。
  refs: Map<number, string>
  // 通过 workbench_preview 打开这个预览的 DSH 会话；手动预览为空集。
  // 同一预览可以被多个会话打开，只有最后一个会话结束时才自动关闭。
  sessionIds: Set<string>
  // 只有工具打开的预览才自动关闭，避免用户手动预览时被后台会话结束误关。
  autoClose: boolean
}

interface SnapshotElement {
  ref: number
  tag: string
  role: string
  name: string
  type: string
  value: string
  disabled: boolean
  fingerprint: string
  rect: { x: number; y: number; width: number; height: number }
}

interface SnapshotResult {
  title: string
  url: string
  text: string
  elements: SnapshotElement[]
}

interface OpenRequestState {
  requestId: string
  sessionId: string
  resolve: (value: PreviewOpenResult) => void
  timer: NodeJS.Timeout
}

export class PreviewCommandError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 400) {
    super(message)
    this.name = 'PreviewCommandError'
    this.code = code
    this.status = status
  }
}

function pathKey(value: string | undefined): string {
  return (value ?? '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

/** DSH 事件里的 sessionId 有时带 session- 前缀，工具侧统一去前缀再比较。 */
export function sessionKey(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/^session-/, '') : ''
}

function asString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new PreviewCommandError('invalid_argument', `${field} 不能为空`)
  }
  return value.trim()
}

function asPath(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new PreviewCommandError('invalid_argument', 'path 必须是字符串')
  return value.trim()
}

const SNAPSHOT_SCRIPT = `(() => {
  const clean = () => document.querySelectorAll('[data-person-workbench-ref]').forEach((el) => {
    el.removeAttribute('data-person-workbench-ref')
    el.removeAttribute('data-person-workbench-fp')
  })
  clean()
  const visible = (el) => {
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0 && rect.bottom > -40 && rect.top < innerHeight + 40
  }
  const label = (el) => {
    const text = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || el.innerText || el.value || el.getAttribute('name') || el.id || '')
      .replace(/\\s+/g, ' ').trim()
    return text.slice(0, 80)
  }
  const fingerprint = (el) => [el.tagName.toLowerCase(), el.id || '', el.getAttribute('name') || '', el.getAttribute('type') || '', label(el)].join('|')
  const nodes = Array.from(document.querySelectorAll('a,button,input,textarea,select,[role="button"],[role="link"],[role="checkbox"],[role="radio"],[contenteditable="true"]'))
    .filter((el) => visible(el) && !el.disabled)
    .slice(0, 160)
  const elements = nodes.map((el, index) => {
    const ref = index + 1
    const fp = fingerprint(el)
    el.setAttribute('data-person-workbench-ref', String(ref))
    el.setAttribute('data-person-workbench-fp', fp)
    const rect = el.getBoundingClientRect()
    return {
      ref,
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || '',
      name: label(el),
      type: el.getAttribute('type') || '',
      value: el.type === 'password' ? '' : (el.value || ''),
      disabled: Boolean(el.disabled),
      fingerprint: fp,
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }
    }
  })
  const text = (document.body ? document.body.innerText : '') || ''
  return { title: document.title || '', url: location.href, text: text.replace(/\\n{3,}/g, '\\n\\n').slice(0, 6000), elements }
})()`

function keyEvent(key: string): { key: string; code: string; keyCode: number; text?: string } {
  switch (key) {
    case 'Enter':
      return { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' }
    case 'Escape':
      return { key: 'Escape', code: 'Escape', keyCode: 27 }
    case 'Tab':
      return { key: 'Tab', code: 'Tab', keyCode: 9 }
    case 'Backspace':
      return { key: 'Backspace', code: 'Backspace', keyCode: 8 }
    case 'Delete':
      return { key: 'Delete', code: 'Delete', keyCode: 46 }
    case 'ArrowUp':
      return { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 }
    case 'ArrowDown':
      return { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 }
    case 'ArrowLeft':
      return { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 }
    case 'ArrowRight':
      return { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 }
    case 'Space':
      return { key: ' ', code: 'Space', keyCode: 32, text: ' ' }
    default:
      throw new PreviewCommandError('invalid_argument', `不支持的按键：${key}`)
  }
}

export class PreviewManager {
  private readonly guests = new Map<number, PreviewGuest>()
  private readonly byPath = new Map<string, number>()
  private activeId: number | null = null

  constructor(private readonly shotsDir: string) {}

  private guest(target?: number | string): PreviewGuest {
    const id = typeof target === 'number' ? target : target ? this.byPath.get(pathKey(target)) : undefined
    const guest = id ? this.guests.get(id) : this.activeId ? this.guests.get(this.activeId) : undefined
    if (!guest) throw new PreviewCommandError('preview_not_open', '预览还没有打开', 404)
    return guest
  }

  private async send(guest: PreviewGuest, method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    try {
      return await guest.target.debugger.sendCommand(method, params)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new PreviewCommandError('cdp_error', `预览命令失败：${message}`, 502)
    }
  }

  private async evaluate(guest: PreviewGuest, expression: string): Promise<unknown> {
    const result = await this.send(guest, 'Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    }) as { result?: { value?: unknown }; exceptionDetails?: { text?: string; exception?: { description?: string } } }
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? '页面脚本执行失败'
      throw new PreviewCommandError('eval_error', detail, 400)
    }
    return result.result?.value
  }

  /**
   * 校验 ref 仍然指向 snapshot 时的同一个元素。
   * HMR 会替换 DOM，但 data-person-workbench-ref 可能还挂在旧节点上；
   * 只看 ref 会把输入/点击发到错误元素上，所以必须比对快照指纹。
   */
  private assertFreshRef(guest: PreviewGuest, ref: number, fingerprint: string | null): void {
    const expected = guest.refs.get(ref)
    if (!expected) {
      throw new PreviewCommandError('element_stale', `ref=${ref} 已过期，请重新 snapshot`, 409)
    }
    if (!fingerprint || fingerprint !== expected) {
      throw new PreviewCommandError('element_stale', `页面已变化，ref=${ref} 不再指向原来的元素，请重新 snapshot`, 409)
    }
  }

  /** 等待一次页面加载结束；超时只返回当前状态，避免工具一直挂住。 */
  private waitForLoad(guest: PreviewGuest, timeoutMs = 15_000): Promise<void> {
    return new Promise((resolve) => {
      let timer: NodeJS.Timeout
      const done = (): void => {
        clearTimeout(timer)
        guest.target.removeListener('did-stop-loading', done)
        resolve()
      }
      timer = setTimeout(done, timeoutMs)
      guest.target.once('did-stop-loading', done)
    })
  }

  async register(input: PreviewGuestInput): Promise<void> {
    if (!Number.isInteger(input.webContentsId)) {
      throw new PreviewCommandError('invalid_argument', 'webContentsId 无效')
    }
    if (!isLoopbackHttpUrl(input.url)) {
      throw new PreviewCommandError('invalid_url', '只能预览本机 http(s) 地址')
    }
    const target = webContents.fromId(input.webContentsId)
    if (!target || target.isDestroyed()) {
      throw new PreviewCommandError('preview_not_open', '预览页面已经关闭', 404)
    }
    if (!target.hostWebContents) {
      throw new PreviewCommandError('invalid_guest', '目标不是内嵌预览页面')
    }

    const previousPath = this.byPath.get(pathKey(input.path))
    if (previousPath && previousPath !== input.webContentsId) await this.unregister(previousPath)
    if (this.guests.has(input.webContentsId)) await this.unregister(input.webContentsId)

    const sessionId = sessionKey(input.sessionId)
    const guest: PreviewGuest = {
      id: input.webContentsId,
      path: input.path,
      url: input.url,
      target,
      console: [],
      refs: new Map(),
      sessionIds: new Set(sessionId ? [sessionId] : []),
      autoClose: Boolean(sessionId)
    }
    this.guests.set(guest.id, guest)
    if (guest.path) this.byPath.set(pathKey(guest.path), guest.id)
    this.activeId = guest.id
    target.once('destroyed', () => void this.unregister(guest.id))
    try {
      if (!target.debugger.isAttached()) target.debugger.attach('1.3')
      target.debugger.on('message', (_event, method, params) => {
        if (method === 'Runtime.consoleAPICalled' || method === 'Runtime.exceptionThrown' || method === 'Log.entryAdded') {
          const detail = params as { type?: unknown; entry?: { level?: unknown } }
          const level =
            method === 'Runtime.consoleAPICalled'
              ? String(detail.type || 'log')
              : method === 'Runtime.exceptionThrown'
                ? 'error'
                : String(detail.entry?.level || 'log')
          const line = JSON.stringify(params)
          guest.console.push({ at: Date.now(), level, text: line.slice(0, 3000) })
          if (guest.console.length > 300) guest.console.splice(0, guest.console.length - 300)
        }
      })
      await this.send(guest, 'Page.enable')
      await this.send(guest, 'Runtime.enable')
      await this.send(guest, 'Log.enable')
    } catch (error) {
      await this.unregister(guest.id).catch(() => undefined)
      throw error
    }
  }

  async unregister(id: number): Promise<void> {
    const guest = this.guests.get(id)
    if (!guest) return
    this.guests.delete(id)
    if (guest.path) this.byPath.delete(pathKey(guest.path))
    if (this.activeId === id) this.activeId = this.guests.keys().next().value ?? null
    try {
      if (guest.target.debugger.isAttached()) guest.target.debugger.detach()
    } catch {
      // 页面可能已经销毁，detach 失败不影响会话清理。
    }
  }

  dispose(): void {
    for (const id of [...this.guests.keys()]) void this.unregister(id)
  }

  openSummary(guest: PreviewGuest): { path: string; url: string; webContentsId: number } {
    return { path: guest.path, url: guest.url, webContentsId: guest.id }
  }

  findSummary(path: string): { path: string; url: string; webContentsId: number } | null {
    const id = this.byPath.get(pathKey(path))
    const guest = id ? this.guests.get(id) : undefined
    return guest ? this.openSummary(guest) : null
  }

  /** 把一次工具打开登记到已有预览实例；同一预览可被多个会话共用。 */
  attachSession(path: string, sessionId: string): { path: string; url: string } | null {
    const key = sessionKey(sessionId)
    const id = this.byPath.get(pathKey(path))
    const guest = id ? this.guests.get(id) : undefined
    if (!key || !guest) return null
    guest.sessionIds.add(key)
    // 同一个预览先被手动打开、再被工具复用时，从这一刻起归会话管理，
    // 否则回合结束不会自动关闭。
    guest.autoClose = true
    guest.autoClose = true
    return { path: guest.path, url: guest.url }
  }

  /**
   * 会话结束时解除它对预览的占用。返回需要自动关闭的预览路径；
   * 手动预览（sessionIds 为空）和仍被其他会话使用的预览不会关闭。
   */
  sessionEnded(sessionId: string): string[] {
    const key = sessionKey(sessionId)
    if (!key) return []
    const closed: string[] = []
    for (const guest of this.guests.values()) {
      if (!guest.sessionIds.delete(key)) continue
      if (guest.autoClose && guest.sessionIds.size === 0) closed.push(guest.path)
    }
    return closed
  }

  async snapshot(path?: string): Promise<SnapshotResult> {
    const guest = this.guest(path)
    const value = await this.evaluate(guest, SNAPSHOT_SCRIPT)
    if (!value || typeof value !== 'object') throw new PreviewCommandError('snapshot_error', '页面快照失败', 502)
    const result = value as SnapshotResult
    guest.refs = new Map(result.elements.map((item) => [item.ref, item.fingerprint]))
    guest.url = result.url || guest.url
    return result
  }

  async click(path: string | undefined, ref: unknown): Promise<{ ref: number; name: string }> {
    const elementRef = Number(ref)
    if (!Number.isInteger(elementRef) || elementRef < 1) {
      throw new PreviewCommandError('invalid_argument', 'ref 必须是 snapshot 返回的编号')
    }
    const guest = this.guest(path)
    const center = await this.evaluate(guest, `(() => {
      const el = document.querySelector('[data-person-workbench-ref="${elementRef}"]')
      if (!el) return null
      const r = el.getBoundingClientRect()
      return {
        x: r.x + r.width / 2,
        y: r.y + r.height / 2,
        name: (el.getAttribute('aria-label') || el.innerText || '').trim().slice(0, 80),
        fingerprint: el.getAttribute('data-person-workbench-fp')
      }
    })()`) as { x: number; y: number; name: string; fingerprint: string | null } | null
    if (!center) throw new PreviewCommandError('element_not_found', `找不到 ref=${elementRef} 的元素，请重新 snapshot`, 404)
    this.assertFreshRef(guest, elementRef, center.fingerprint)
    await this.send(guest, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: center.x, y: center.y })
    await this.send(guest, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: center.x, y: center.y, button: 'left', clickCount: 1 })
    await this.send(guest, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: center.x, y: center.y, button: 'left', clickCount: 1 })
    return { ref: elementRef, name: center.name }
  }

  async type(path: string | undefined, ref: unknown, text: string, clear: boolean): Promise<{ ref: number; length: number; changed: boolean }> {
    const elementRef = Number(ref)
    if (!Number.isInteger(elementRef) || elementRef < 1) {
      throw new PreviewCommandError('invalid_argument', 'ref 必须是 snapshot 返回的编号')
    }
    const guest = this.guest(path)
    // clear 必须走 DOM 选区而不是合成 Ctrl+A：CDP 的 insertText 不会像真实键盘那样
    // 先处理浏览器快捷键，合成 Ctrl+A 在部分 WebContents 里选不中文本，结果变成追加。
    const state = await this.evaluate(guest, `(() => {
      const el = document.querySelector('[data-person-workbench-ref="${elementRef}"]')
      if (!el) return null
      el.focus()
      ${clear ? `if (typeof el.select === 'function') el.select()
      else {
        const range = document.createRange()
        range.selectNodeContents(el)
        const selection = getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
      }` : `try {
        if (typeof el.setSelectionRange === 'function' && typeof el.value === 'string') el.setSelectionRange(el.value.length, el.value.length)
        else if (el.isContentEditable) {
          const range = document.createRange()
          range.selectNodeContents(el)
          range.collapse(false)
          const selection = getSelection()
          selection.removeAllRanges()
          selection.addRange(range)
        }
      } catch {
        // number/date 等输入框不支持 setSelectionRange，保持浏览器默认焦点即可。
      }`}
      const editable = typeof el.value === 'string' || el.isContentEditable
      return {
        editable,
        focused: document.activeElement === el,
        value: typeof el.value === 'string' ? el.value : (el.isContentEditable ? (el.innerText || '') : ''),
        fingerprint: el.getAttribute('data-person-workbench-fp')
      }
    })()`) as { editable: boolean; focused: boolean; value: string; fingerprint: string | null } | null
    if (!state) throw new PreviewCommandError('element_not_found', `找不到 ref=${elementRef} 的输入框`, 404)
    this.assertFreshRef(guest, elementRef, state.fingerprint)
    if (!state.editable) throw new PreviewCommandError('not_editable', `ref=${elementRef} 不是输入框`, 400)
    if (!state.focused) throw new PreviewCommandError('focus_failed', `无法聚焦 ref=${elementRef}`, 409)

    const expected = clear ? text : `${state.value}${text}`
    await this.send(guest, 'Input.insertText', { text })
    // Vue/React 的 v-model 依赖 input 事件；CDP insertText 在部分受控输入框里只改 DOM
    // 不改组件状态，随后渲染又会把值写回去。这里回读并补一次原生 setter + input 事件，
    // 让框架真正收到这次输入。
    const verified = await this.evaluate(guest, `(() => {
      const el = document.querySelector('[data-person-workbench-ref="${elementRef}"]')
      if (!el) return null
      const expected = ${JSON.stringify(expected)}
      const inserted = ${JSON.stringify(text)}
      const read = () => (typeof el.value === 'string' ? el.value : (el.isContentEditable ? (el.innerText || '') : ''))
      let value = read()
      const before = ${JSON.stringify(state.value)}
      let changed = value !== before
      if (value !== expected) {
        try {
          if (el.isContentEditable) {
            el.textContent = expected
          } else {
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
            if (!setter) return { error: '输入框不支持程序赋值' }
            setter.call(el, expected)
          }
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: inserted }))
          el.dispatchEvent(new Event('change', { bubbles: true }))
          value = read()
          changed = true
        } catch (error) {
          return { error: String(error) }
        }
      }
      return { value: el.type === 'password' ? '' : value, length: value.length, changed }
    })()`) as { value?: string; length?: number; changed?: boolean; error?: string } | null
    if (!verified) throw new PreviewCommandError('element_stale', `ref=${elementRef} 在输入时消失，请重新 snapshot`, 409)
    if (verified.error) throw new PreviewCommandError('type_failed', `输入失败：${verified.error}`, 500)
    return { ref: elementRef, length: verified.length ?? expected.length, changed: verified.changed === true }
  }

  async press(path: string | undefined, key: string): Promise<{ key: string }> {
    const guest = this.guest(path)
    const event = keyEvent(key)
    await this.send(guest, 'Input.dispatchKeyEvent', { type: 'keyDown', ...event })
    await this.send(guest, 'Input.dispatchKeyEvent', { type: 'keyUp', key: event.key, code: event.code, keyCode: event.keyCode })
    return { key }
  }

  async evaluateExpression(path: string | undefined, expression: string): Promise<unknown> {
    if (!expression.trim()) throw new PreviewCommandError('invalid_argument', 'expression 不能为空')
    if (expression.length > 20_000) throw new PreviewCommandError('invalid_argument', 'expression 太长')
    return this.evaluate(this.guest(path), expression)
  }

  async setViewport(
    path: string | undefined,
    width: unknown,
    height: unknown,
    dpr: unknown,
    mobile: unknown
  ): Promise<{ width: number; height: number; dpr: number; mobile: boolean }> {
    const guest = this.guest(path)
    const numeric = (value: unknown, min: number, max: number, fallback: number): number => {
      const parsed = Number(value)
      return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : fallback
    }
    const w = numeric(width, 320, 3840, 0)
    const h = numeric(height, 240, 2160, 0)
    if (!w || !h) {
      await this.send(guest, 'Emulation.clearDeviceMetricsOverride')
      await this.send(guest, 'Emulation.setTouchEmulationEnabled', { enabled: false })
      return { width: 0, height: 0, dpr: 0, mobile: false }
    }
    const scale = numeric(dpr, 1, 3, 1)
    const isMobile = mobile === true
    await this.send(guest, 'Emulation.setDeviceMetricsOverride', {
      width: w,
      height: h,
      deviceScaleFactor: scale,
      mobile: isMobile,
      screenWidth: w,
      screenHeight: h
    })
    await this.send(guest, 'Emulation.setTouchEmulationEnabled', { enabled: isMobile })
    return { width: w, height: h, dpr: scale, mobile: isMobile }
  }

  async screenshot(path: string | undefined): Promise<{ file: string; bytes: number }> {
    const capture = await this.send(this.guest(path), 'Page.captureScreenshot', { format: 'png', fromSurface: true }) as { data?: string }
    if (!capture.data) throw new PreviewCommandError('screenshot_error', '截图失败', 502)
    mkdirSync(this.shotsDir, { recursive: true })
    const file = join(this.shotsDir, `preview-${Date.now()}.png`)
    const buffer = Buffer.from(capture.data, 'base64')
    writeFileSync(file, buffer)
    return { file, bytes: buffer.byteLength }
  }

  async console(path?: string): Promise<{ lines: ConsoleLine[] }> {
    return { lines: [...this.guest(path).console] }
  }

  async refresh(path?: string): Promise<{ refreshed: boolean; url: string }> {
    const guest = this.guest(path)
    const loaded = this.waitForLoad(guest)
    // 用 WebContents.reload 而不是 Page.reload：后者在 Electron <webview> 里会
    // 让调试目标被销毁，随后 refresh 返回“Object has been destroyed”，弹窗也可能
    // 被连带关掉；WebContents 的 reload 与用户点标题栏刷新完全一致。
    guest.target.reload()
    await loaded
    guest.url = guest.target.getURL() || guest.url
    return { refreshed: true, url: guest.url }
  }

  /** 已有预览实例改地址时复用同一个 guest，避免 open 拿旧 URL 假装成功。 */
  async navigate(path: string, url: string): Promise<PreviewOpenResult> {
    const guest = this.guest(path)
    if (!isLoopbackHttpUrl(url)) {
      throw new PreviewCommandError('invalid_url', '只能预览本机 http(s) 地址')
    }
    const loaded = this.waitForLoad(guest)
    // 同样用 WebContents.loadURL：CDP Page.navigate 在 <webview> 里会换调试目标。
    await guest.target.loadURL(url)
    await loaded
    guest.url = guest.target.getURL() || url
    return { ok: true, path: guest.path, url: guest.url, webContentsId: guest.id }
  }

  async close(path?: string): Promise<{ closed: boolean; path?: string }> {
    const guest = this.guest(path)
    this.byPath.delete(pathKey(guest.path))
    this.guests.delete(guest.id)
    if (this.activeId === guest.id) this.activeId = this.guests.keys().next().value ?? null
    try {
      if (guest.target.debugger.isAttached()) guest.target.debugger.detach()
    } catch {
      // ignore
    }
    return { closed: true, path: guest.path }
  }
}

export class PreviewControlService {
  private readonly manager: PreviewManager
  private server: ReturnType<typeof createServer> | null = null
  private token = ''
  private readonly pending = new Map<string, OpenRequestState>()
  private readonly sessionCloseTimers = new Set<NodeJS.Timeout>()

  constructor(
    private readonly window: BrowserWindow,
    dshHome: string,
    shotsDir: string
  ) {
    this.manager = new PreviewManager(shotsDir)
    this.dshHome = dshHome
  }

  private readonly dshHome: string

  get isRunning(): boolean {
    return this.server !== null
  }

  async start(): Promise<void> {
    if (this.server) return
    this.token = randomUUID()
    this.registerIpc()
    const server = createServer((req, res) => void this.handle(req, res))
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    this.server = server
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('预览控制口启动失败')
    mkdirSync(this.dshHome, { recursive: true })
    writeFileSync(
      join(this.dshHome, CONTROL_FILE),
      JSON.stringify({ url: `http://127.0.0.1:${address.port}/command`, token: this.token, pid: process.pid }, null, 2),
      { mode: 0o600 }
    )
  }

  /**
 * DSH 会话结束（turn/end 或 running=false）时调用。
 * 只关闭由该会话通过工具打开、且没有其他会话在用的预览；手动预览不动。
 * 先通知渲染层显示「已完成」，再延迟真正注销，避免弹窗立刻消失、
 * 用户看不到最后一帧结果。
 */
sessionEnded(sessionId: string): void {
    const paths = this.manager.sessionEnded(sessionId)
    for (const path of paths) {
      if (!this.window.isDestroyed()) {
        this.window.webContents.send(SESSION_END_EVENT, { path, reason: 'session-ended' })
      }
      const timer = setTimeout(() => {
        this.sessionCloseTimers.delete(timer)
        try {
          if (this.manager.findSummary(path)) void this.manager.close(path)
        } catch {
          // 弹窗可能已被用户手动关闭，注销失败不影响其他预览。
        }
      }, 1_500)
      this.sessionCloseTimers.add(timer)
    }
  }

  stop(): void {
    this.manager.dispose()
    for (const timer of this.sessionCloseTimers) clearTimeout(timer)
    this.sessionCloseTimers.clear()
    for (const state of this.pending.values()) {
      clearTimeout(state.timer)
      state.resolve({ ok: false, error: '预览控制服务已关闭' })
    }
    this.pending.clear()
    this.server?.close()
    this.server = null
    try {
      unlinkSync(join(this.dshHome, CONTROL_FILE))
    } catch {
      // 控制文件可能已被清理；关闭服务时不应因此报错。
    }
  }

  private registerIpc(): void {
    ipcMain.handle('preview:register-guest', async (event, input: PreviewGuestInput) => {
      this.assertMainSender(event.sender)
      await this.manager.register(input)
    })
    ipcMain.handle('preview:unregister-guest', async (event, id: number) => {
      this.assertMainSender(event.sender)
      await this.manager.unregister(id)
    })
    ipcMain.handle('preview:open-result', async (event, requestId: string, result: PreviewOpenResult) => {
      this.assertMainSender(event.sender)
      const state = this.pending.get(requestId)
      if (!state) return
      this.pending.delete(requestId)
      clearTimeout(state.timer)
      if (result.ok && result.webContentsId && result.path && result.url) {
        await this.manager.register({
          path: result.path,
          url: result.url,
          webContentsId: result.webContentsId,
          sessionId: state.sessionId
        })
        if (state.sessionId) {
          // 弹窗可能早已打开（复用同一个预览），这里补一条验证中事件，
          // 让渲染层把状态从「手动预览」切到「验证中」。
          this.window.webContents.send(VERIFY_EVENT, {
            path: result.path,
            sessionId: state.sessionId
          })
        }
      }
      state.resolve(result)
    })
  }

  private assertMainSender(sender: WebContents): void {
    if (sender.id !== this.window.webContents.id) {
      throw new PreviewCommandError('invalid_sender', '不接受来自其他窗口的预览命令')
    }
  }

  private async open(input: {
    path?: unknown
    url?: unknown
    mode?: unknown
    sessionId?: unknown
  }): Promise<PreviewOpenResult> {
    const path = asPath(input.path)
    const requestedUrl = typeof input.url === 'string' ? input.url.trim() : ''
    const sessionId = sessionKey(input.sessionId)
    if (requestedUrl && !isLoopbackHttpUrl(requestedUrl)) {
      throw new PreviewCommandError('invalid_url', '只能预览本机 http(s) 地址')
    }
    if (!path && !requestedUrl) throw new PreviewCommandError('invalid_argument', 'path 或 url 至少提供一个')
    if (path) {
      const existing = this.manager.findSummary(path)
      if (existing) {
        // 工具复用已打开的预览时，把它登记到当前会话，回合结束才能自动关闭。
        if (sessionId) this.manager.attachSession(path, sessionId)
        // 已有实例时不能直接返回旧地址：调用方刚刚明确要求打开另一个 URL，
        // 否则工具会报“打开成功”但页面还停在旧地址。
        if (requestedUrl && requestedUrl !== existing.url) {
          return this.manager.navigate(path, requestedUrl)
        }
        return { ok: true, ...existing }
      }
    }
    if (this.window.isDestroyed()) throw new PreviewCommandError('window_closed', '主窗口已经关闭', 404)
    const requestId = randomUUID()
    const mode: PreviewMode = input.mode === 'h5' ? 'h5' : 'web'
    const request: PreviewOpenRequest = {
      requestId,
      path: path || undefined,
      url: requestedUrl || undefined,
      mode,
      sessionId: sessionId || undefined
    }
    const promise = new Promise<PreviewOpenResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        resolve({ ok: false, error: '打开预览超时' })
      }, OPEN_TIMEOUT_MS)
      const state = { requestId, sessionId, resolve, timer }
      this.pending.set(requestId, state)
    })
    this.window.webContents.send(OPEN_EVENT, request)
    const result = await promise
    if (!result.ok) throw new PreviewCommandError('open_failed', result.error || '打开预览失败', 502)
    return result
  }

  

  private async close(input: { path?: unknown }): Promise<{ closed: boolean; path?: string }> {
    const path = asPath(input.path)
    this.window.webContents.send(CLOSE_EVENT, { path: path || undefined })
    const result = await this.manager.close(path || undefined)
    return result
  }

  private async execute(body: Record<string, unknown>): Promise<unknown> {
    const action = asString(body.action, 'action')
    switch (action) {
      case 'open':
        return this.open(body)
      case 'close':
        return this.close(body)
      case 'snapshot':
        return this.manager.snapshot(asPath(body.path) || undefined)
      case 'click':
        return this.manager.click(asPath(body.path) || undefined, body.ref)
      case 'type':
        return this.manager.type(
          asPath(body.path) || undefined,
          body.ref,
          typeof body.text === 'string' ? body.text : '',
          body.clear === true
        )
      case 'press':
        return this.manager.press(asPath(body.path) || undefined, asString(body.key, 'key'))
      case 'eval':
        return this.manager.evaluateExpression(asPath(body.path) || undefined, asString(body.expression, 'expression'))
      case 'viewport':
        return this.manager.setViewport(
          asPath(body.path) || undefined,
          body.width,
          body.height,
          body.dpr,
          body.mobile
        )
      case 'screenshot':
        return this.manager.screenshot(asPath(body.path) || undefined)
      case 'console':
        return this.manager.console(asPath(body.path) || undefined)
      case 'refresh':
        return this.manager.refresh(asPath(body.path) || undefined)
      default:
        throw new PreviewCommandError('unknown_action', `未知动作：${action}`)
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('cache-control', 'no-store')
    if (req.method === 'GET' && req.url === '/health') {
      this.json(res, 200, { ok: true })
      return
    }
    if (req.method !== 'POST' || req.url !== '/command') {
      this.json(res, 404, { error: { code: 'not_found', message: 'Not found' } })
      return
    }
    const token = req.headers['x-person-workbench-preview-token']
    if (typeof token !== 'string' || !this.sameToken(token)) {
      this.json(res, 401, { error: { code: 'unauthorized', message: 'Invalid token' } })
      return
    }
    try {
      const body = await this.readJson(req)
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new PreviewCommandError('invalid_json', '请求体必须是对象')
      }
      const result = await this.execute(body as Record<string, unknown>)
      this.json(res, 200, { ok: true, result })
    } catch (error) {
      if (error instanceof PreviewCommandError) {
        this.json(res, error.status, { ok: false, error: { code: error.code, message: error.message } })
      } else {
        const message = error instanceof Error ? error.message : String(error)
        this.json(res, 500, { ok: false, error: { code: 'internal_error', message } })
      }
    }
  }

  private sameToken(value: string): boolean {
    const left = Buffer.from(value)
    const right = Buffer.from(this.token)
    return left.length === right.length && timingSafeEqual(left, right)
  }

  private json(res: ServerResponse, status: number, value: unknown): void {
    if (res.writableEnded) return
    const body = JSON.stringify(value)
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('content-length', Buffer.byteLength(body))
    res.end(body)
  }

  private async readJson(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = []
    let total = 0
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buffer.length
      if (total > MAX_BODY_BYTES) throw new PreviewCommandError('body_too_large', '请求体过大', 413)
      chunks.push(buffer)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }
}