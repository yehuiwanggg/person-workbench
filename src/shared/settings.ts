// 快捷键配置的纯逻辑：主进程与设置弹窗共用同一套规范化/校验，
// 避免两边对“Alt+A”“alt+a”产生不同理解。

export type ShortcutAction = 'screenshot' | 'openSettings'
export type ShortcutScope = 'global' | 'local'

export interface ShortcutDefinition {
  action: ShortcutAction
  label: string
  scope: ShortcutScope
}

export interface ShortcutStatus {
  ok: boolean
  error: string | null
}

export type NotificationPreset = 'system' | 'bright' | 'soft' | 'complete'

export interface NotificationSettings {
  enabled: boolean
  preset: NotificationPreset
  volume: number
}

/** 右侧 DSH 对话页的外观开关。改完立即对当前 webview 生效，不需要重启引擎。 */
export interface ChatAppearanceSettings {
  /** 隐藏 DSH 自带侧边栏、会话标题栏等导航 chrome，只留对话。默认开。 */
  hideSidebar: boolean
}

/** 桌面壳是否随系统登录自动启动。 */
export interface StartupSettings {
  openAtLogin: boolean
}

export interface SettingsState {
  version: 1
  shortcuts: Record<ShortcutAction, string>
  status: Record<ShortcutAction, ShortcutStatus>
  notifications: NotificationSettings
  chat: ChatAppearanceSettings
  startup: StartupSettings
}

export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
  { action: 'screenshot', label: '截图', scope: 'global' },
  { action: 'openSettings', label: '打开设置', scope: 'local' },
]

export const DEFAULT_SHORTCUTS: Record<ShortcutAction, string> = {
  // Alt+A 常被微信占用，默认避开；用户可在设置里改成自己习惯的组合。
  screenshot: 'Alt+Shift+A',
  openSettings: 'Ctrl+,',
}

export const NOTIFICATION_PRESETS: Array<{ id: NotificationPreset; label: string }> = [
  { id: 'system', label: '系统通知' },
  { id: 'bright', label: '清脆' },
  { id: 'soft', label: '柔和' },
  { id: 'complete', label: '完成' },
]

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enabled: true,
  preset: 'system',
  volume: 0.8,
}

export const DEFAULT_CHAT_SETTINGS: ChatAppearanceSettings = {
  hideSidebar: true,
}

export const DEFAULT_STARTUP_SETTINGS: StartupSettings = {
  openAtLogin: false,
}

const NOTIFICATION_PRESET_IDS = new Set<NotificationPreset>(NOTIFICATION_PRESETS.map((item) => item.id))

/** 旧配置文件没有 chat 段，缺省按默认（隐藏）处理；值只接受布尔。 */
export function normalizeChatSettings(input: unknown): ChatAppearanceSettings {
  const raw = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  return {
    hideSidebar:
      typeof raw.hideSidebar === 'boolean' ? raw.hideSidebar : DEFAULT_CHAT_SETTINGS.hideSidebar,
  }
}

/** 旧配置没有 startup 段，缺省按“不自动启动”处理；只接受布尔值。 */
export function normalizeStartupSettings(input: unknown): StartupSettings {
  const raw = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  return {
    openAtLogin:
      typeof raw.openAtLogin === 'boolean'
        ? raw.openAtLogin
        : DEFAULT_STARTUP_SETTINGS.openAtLogin,
  }
}

/** 配置文件和 IPC 都可能来自旧版本/手改文件，统一在这里夹紧，主进程不再重复猜。 */
export function normalizeNotificationSettings(input: unknown): NotificationSettings {
  const raw = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const preset = typeof raw.preset === 'string' && NOTIFICATION_PRESET_IDS.has(raw.preset as NotificationPreset)
    ? (raw.preset as NotificationPreset)
    : DEFAULT_NOTIFICATION_SETTINGS.preset
  const volume =
    typeof raw.volume === 'number' && Number.isFinite(raw.volume)
      ? Math.min(1, Math.max(0, raw.volume))
      : DEFAULT_NOTIFICATION_SETTINGS.volume
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_NOTIFICATION_SETTINGS.enabled,
    preset,
    volume,
  }
}

const MODIFIER_ORDER = ['Ctrl', 'Alt', 'Shift', 'Super'] as const
type Modifier = (typeof MODIFIER_ORDER)[number]

const MODIFIER_ALIASES: Record<string, Modifier> = {
  ctrl: 'Ctrl',
  control: 'Ctrl',
  alt: 'Alt',
  shift: 'Shift',
  super: 'Super',
  meta: 'Super',
  win: 'Super',
  windows: 'Super',
}

const NAMED_KEYS: Record<string, string> = {
  space: 'Space',
  tab: 'Tab',
  enter: 'Enter',
  return: 'Enter',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  insert: 'Insert',
}

// 浏览器的 KeyboardEvent.key 与 Electron accelerator 名字不同（尤其空格和方向键）。
const EVENT_KEY_ALIASES: Record<string, string> = {
  ' ': 'Space',
  spacebar: 'Space',
  arrowup: 'Up',
  arrowdown: 'Down',
  arrowleft: 'Left',
  arrowright: 'Right',
}

const PUNCTUATION = new Set([',', '.', '/', ';', "'", '[', ']', '\\', '-', '=', '`'])

function normalizeKeyToken(raw: string): string | null {
  if (!raw) return null
  const lower = raw.toLowerCase()
  if (EVENT_KEY_ALIASES[lower]) return EVENT_KEY_ALIASES[lower]
  if (NAMED_KEYS[lower]) return NAMED_KEYS[lower]
  if (/^[a-z]$/.test(lower)) return lower.toUpperCase()
  if (/^[0-9]$/.test(lower)) return lower
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return lower.toUpperCase()
  if (PUNCTUATION.has(raw)) return raw
  return null
}

/**
 * 规范化为 Electron accelerator 的写法（Ctrl+Alt+Shift+Super 顺序、字母大写）。
 * 非法输入返回 null；是否是某个动作可用的快捷键，由 validateAccelerator 判断。
 */
export function normalizeAccelerator(input: string): string | null {
  const parts = input
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length === 0) return null

  const modifiers = new Set<Modifier>()
  let key: string | null = null
  for (const part of parts) {
    const modifier = MODIFIER_ALIASES[part.toLowerCase()]
    if (modifier) {
      if (modifiers.has(modifier)) return null
      modifiers.add(modifier)
      continue
    }
    if (key !== null) return null
    key = normalizeKeyToken(part)
    if (!key) return null
  }
  if (key === null) return null

  const ordered = MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier))
  return [...ordered, key].join('+')
}

export function isModifierOnlyKey(key: string): boolean {
  return ['control', 'alt', 'shift', 'meta'].includes(key.toLowerCase())
}

/** 从键盘事件得到 accelerator；单独按修饰键、Esc 等不产生绑定。 */
export function keyEventToAccelerator(event: {
  key: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}): string | null {
  if (isModifierOnlyKey(event.key)) return null
  if (event.key === 'Escape' || event.key === 'Tab' || event.key === 'Enter') return null
  if (event.key === 'Delete' || event.key === 'Backspace') return null
  const key = normalizeKeyToken(event.key)
  if (!key) return null
  const tokens: string[] = []
  if (event.ctrlKey) tokens.push('Ctrl')
  if (event.altKey) tokens.push('Alt')
  if (event.shiftKey) tokens.push('Shift')
  if (event.metaKey) tokens.push('Super')
  tokens.push(key)
  return normalizeAccelerator(tokens.join('+'))
}

function tokensOf(accelerator: string): string[] {
  return remember(accelerator)
}

// 规范化结果数量有限，但每次比较都 split 也没问题；保留一个小缓存让高频 keydown 不必反复解析。
const accelerators = new Map<string, string[]>()

function remember(accelerator: string): string[] {
  const cached = accelerators.get(accelerator)
  if (cached) return cached
  const tokens = accelerator.split('+')
  accelerators.set(accelerator, tokens)
  return tokens
}

export function hasAnyModifier(accelerator: string): boolean {
  return tokensOf(accelerator).some((token) => MODIFIER_ALIASES[token.toLowerCase()] !== undefined)
}

/** 全局快捷键至少要有 Ctrl/Alt/Super；只有 Shift 会把普通按键从所有程序里抢走。 */
export function hasStrongModifier(accelerator: string): boolean {
  return tokensOf(accelerator).some((token) => {
    const modifier = MODIFIER_ALIASES[token.toLowerCase()]
    return modifier === 'Ctrl' || modifier === 'Alt' || modifier === 'Super'
  })
}

export function shortcutScope(action: ShortcutAction): ShortcutScope {
  return SHORTCUT_DEFINITIONS.find((item) => item.action === action)?.scope ?? 'local'
}

/**
 * 校验并返回规范化快捷键。全局绑定必须有强修饰键，所有绑定都必须有修饰键，
 * 避免把单个字符注册成系统级快捷键。
 */
export function validateAccelerator(input: string, action: ShortcutAction): string | null {
  const normalized = normalizeAccelerator(input)
  if (!normalized) return null
  if (!hasAnyModifier(normalized)) return null
  if (shortcutScope(action) === 'global' && !hasStrongModifier(normalized)) return null
  return normalized
}

export function matchesAccelerator(
  event: { key: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean },
  accelerator: string,
): boolean {
  if (!accelerator) return false
  if (isModifierOnlyKey(event.key)) return false
  const eventKey = normalizeKeyToken(event.key)
  if (!eventKey) return false
  const tokens = remember(accelerator)
  const key = tokens[tokens.length - 1]
  if (key !== eventKey) return false
  const modifiers = new Set(tokens.slice(0, -1))
  return (
    modifiers.has('Ctrl') === event.ctrlKey &&
    modifiers.has('Alt') === event.altKey &&
    modifiers.has('Shift') === event.shiftKey &&
    modifiers.has('Super') === event.metaKey
  )
}

export function createDefaultSettings(): SettingsState {
  return {
    version: 1,
    shortcuts: { ...DEFAULT_SHORTCUTS },
    status: {
      screenshot: { ok: true, error: null },
      openSettings: { ok: true, error: null },
    },
    notifications: { ...DEFAULT_NOTIFICATION_SETTINGS },
    chat: { ...DEFAULT_CHAT_SETTINGS },
    startup: { ...DEFAULT_STARTUP_SETTINGS },
  }
}

export function defaultShortcut(action: ShortcutAction): string {
  return DEFAULT_SHORTCUTS[action]
}
