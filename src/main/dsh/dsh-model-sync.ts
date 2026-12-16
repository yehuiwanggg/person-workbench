import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { watch, type FSWatcher } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual, parseEnv } from 'node:util'
import { isSeq, parseDocument } from 'yaml'

const PATCH = 'cordis.patch.yml'
const CREDENTIALS = '.credentials.yaml'
const ADAPTER = '@deepseek-ai/dsh-llm-pi-ai'
const DEFAULT_MODEL_ROW = 'agent-default-model'
const PREFIX = 'PW_DESKTOP_MODEL_'
type Mapping = Record<string, unknown>
type Selection = { provider: string; model: string; reasoningEffort?: string }

function mapping(value: unknown): Mapping {
  if (value == null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('配置结构不受支持')
  return value as Mapping
}

async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

function documentOf(text: string) {
  const document = parseDocument(text)
  if (document.errors.length) throw new Error('配置无法解析')
  return document
}

function modelPatch(text: string) {
  const document = documentOf(text)
  if (!isSeq(document.contents)) throw new Error('配置补丁必须是列表')
  const entries: Mapping[] = document.toJS()
  let index = -1
  for (const [position, entry] of entries.entries()) {
    if (entry?.id === 'llm-pi-ai' && (!entry.name || entry.name === ADAPTER)) index = position
  }
  const config = mapping(entries[index]?.config)
  return { document, entries, index, config, providers: mapping(config.providers) }
}

/** 一条 `agent-default-model` 行里可以真正用于路由的选择。 */
function selectionOf(value: unknown): Selection | undefined {
  const config = mappingOrUndefined(value)
  if (config === undefined) return undefined
  const { provider, model, reasoningEffort } = config
  if (typeof provider !== 'string' || !provider || typeof model !== 'string' || !model) return undefined
  return {
    provider,
    model,
    ...(typeof reasoningEffort === 'string' && reasoningEffort ? { reasoningEffort } : {}),
  }
}

function mappingOrUndefined(value: unknown): Mapping | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as Mapping
}

/** 供应商目录里实际可路由的 `provider -> models` 表。 */
function catalogOf(providers: Mapping): Map<string, string[]> {
  const catalog = new Map<string, string[]>()
  for (const [id, value] of Object.entries(providers)) {
    const models = mappingOrUndefined(value)?.models
    if (!Array.isArray(models)) continue
    const ids = models
      .map((entry) => mappingOrUndefined(entry)?.id)
      .filter((entry): entry is string => typeof entry === 'string' && entry !== '')
    if (ids.length) catalog.set(id, ids)
  }
  return catalog
}

function routable(catalog: Map<string, string[]>, selection: Selection): boolean {
  return catalog.get(selection.provider)?.includes(selection.model) === true
}

/**
 * 同步只搬运供应商目录，工作台里选过的默认模型却可能因为桌面端换了模型列表而失效，
 * 失效后新会话会一直停在「请选择模型」。此时退到桌面端默认，再不行退到同供应商的
 * 第一个模型；没有可用模型时保持原样，交给 DSH 自己报错。
 */
function replacementFor(
  catalog: Map<string, string[]>,
  current: Selection,
  desktopDefault: Selection | undefined,
): Selection | undefined {
  if (desktopDefault !== undefined && routable(catalog, desktopDefault)) return desktopDefault
  const sameProvider = catalog.get(current.provider)?.[0]
  if (sameProvider !== undefined) return { provider: current.provider, model: sameProvider }
  const first = catalog.entries().next()
  if (first.done === true) return undefined
  const [provider, models] = first.value
  return { provider, model: models[0] }
}

function credentialDocument(text: string) {
  const document = documentOf(text)
  const root = mapping(document.toJS())
  if (Object.keys(root).length && root.version !== 1) throw new Error('凭据格式不受支持')
  return { document, refs: mapping(root.refs) }
}

export async function syncDshModels(sourceHome: string, targetHome: string): Promise<void> {
  if (resolve(sourceHome).toLowerCase() === resolve(targetHome).toLowerCase()) return
  const sourcePatch = await readOptional(join(sourceHome, 'profiles', 'desktop', PATCH))
  if (sourcePatch === undefined) return
  const desktop = modelPatch(sourcePatch)
  const desktopProviders = desktop.providers
  const desktopDefault = selectionOf(
    desktop.entries.find((entry) => entry?.id === DEFAULT_MODEL_ROW)?.config,
  )
  const targetPatch = join(targetHome, 'profiles', 'web', PATCH)
  const targetCredentials = join(targetHome, CREDENTIALS)
  const stateFile = join(targetHome, '.workbench-model-sync.json')
  const { refs: desktopRefs } = credentialDocument(await readOptional(join(sourceHome, CREDENTIALS)) ?? '')
  const desktopEnv = mapping(parseEnv(await readOptional(join(sourceHome, '.env')) ?? ''))
  const syncedRefs = new Map<string, string>()
  const providers = Object.fromEntries(Object.entries(desktopProviders).map(([id, value]) => {
    const provider = mapping(value)
    const ref = provider.apiKeyEnv
    if (typeof ref !== 'string' || !ref) return [id, provider]
    const syncedRef = PREFIX + Buffer.from(ref, 'utf8').toString('hex').toUpperCase()
    const secret = Object.hasOwn(desktopRefs, ref) ? desktopRefs[ref] : (process.env[ref] || desktopEnv[ref])
    if (typeof secret === 'string' && secret) syncedRefs.set(syncedRef, secret)
    return [id, { ...provider, apiKeyEnv: syncedRef }]
  }))
  const ids = Object.keys(providers)
  await mkdir(join(targetHome, 'profiles', 'web'), { recursive: true, mode: 0o700 })
  // 与 DSH 设置页共用锁，避免并发保存覆盖其他插件配置或丢失凭据。
  await withFileLock(targetPatch, async () => {
    const last = await readOptional(stateFile)
    const previous: unknown = last === undefined ? [] : JSON.parse(last)
    if (!Array.isArray(previous) || previous.some((id) => typeof id !== 'string')) throw new Error('同步记录无效')
    if (!ids.length && !previous.length) return
    const target = modelPatch(await readOptional(targetPatch) ?? '[]')
    const current = target.providers
    const next = Object.fromEntries(Object.entries(current).filter(([id]) => !previous.includes(id)))
    const merged = { ...next, ...providers }
    // 使用独立的凭据引用，避免替换同名的工作台本地密钥。
    await withFileLock(targetCredentials, async () => {
      const credentials = credentialDocument(await readOptional(targetCredentials) ?? '')
      const old = Object.entries(credentials.refs).filter(([ref]) => ref.startsWith(PREFIX))
      if (isDeepStrictEqual(Object.fromEntries(old), Object.fromEntries(syncedRefs))) return
      credentials.document.set('version', 1)
      if (!credentials.document.has('refs')) credentials.document.set('refs', {})
      for (const [ref] of old) credentials.document.deleteIn(['refs', ref])
      for (const [ref, secret] of syncedRefs) credentials.document.setIn(['refs', ref], secret)
      await writeFileAtomic(targetCredentials, credentials.document.toString(), { mode: 0o600 })
    })
    // 目录换掉以后，工作台里原有的默认模型可能已经不在目录中；先决定要不要修，
    // 再和目录一起落盘，避免出现「目录已更新、默认还指着旧模型」的中间状态。
    const catalog = catalogOf(merged)
    const defaultIndex = target.entries.findIndex((entry) => entry?.id === DEFAULT_MODEL_ROW)
    const currentDefault = selectionOf(target.entries[defaultIndex]?.config)
    const repaired =
      currentDefault !== undefined && !routable(catalog, currentDefault)
        ? replacementFor(catalog, currentDefault, desktopDefault)
        : undefined
    const providersChanged = !isDeepStrictEqual(current, merged)
    if (providersChanged) {
      if (target.index < 0) {
        target.document.add({ id: 'llm-pi-ai', name: ADAPTER, config: { providers: merged } })
      } else {
        target.document.setIn([target.index, 'config'], { ...target.config, providers: merged })
      }
    }
    if (repaired !== undefined) {
      const config = { ...mappingOrUndefined(target.entries[defaultIndex]?.config) }
      delete config.reasoningEffort
      config.provider = repaired.provider
      config.model = repaired.model
      if (repaired.reasoningEffort !== undefined) config.reasoningEffort = repaired.reasoningEffort
      target.document.setIn([defaultIndex, 'config'], config)
    }
    if (providersChanged || repaired !== undefined) {
      await writeFileAtomic(targetPatch, target.document.toString(), { mode: 0o600 })
    }
    if (!isDeepStrictEqual(previous, ids)) await writeFileAtomic(stateFile, JSON.stringify(ids), { mode: 0o600 })
  })
}

export class DshModelSync {
  private watchers: FSWatcher[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private queue = Promise.resolve()

  constructor(private source: string, private target: string) {}

  start(): Promise<void> {
    if (!this.watchers.length) {
      this.watchDirectory(this.source, new Set([CREDENTIALS, '.env']))
      this.watchDirectory(join(this.source, 'profiles', 'desktop'), new Set([PATCH]))
    }
    return this.refresh()
  }

  dispose(): void {
    clearTimeout(this.timer)
    this.watchers.forEach((watcher) => watcher.close())
    this.watchers = []
  }

  private refresh(): Promise<void> {
    this.queue = this.queue.then(() => syncDshModels(this.source, this.target)).catch(() => {
      // YAML 异常可能带出配置片段，只记录固定信息，不把凭据写进日志。
      console.warn('[dsh-model-sync] 模型配置同步失败，保留上次已加载的配置。')
    })
    return this.queue
  }

  private watchDirectory(dir: string, files: Set<string>): void {
    try {
      // 监听目录才能收到桌面 DSH 原子替换配置产生的 rename 事件。
      const watcher = watch(dir, { persistent: false }, (_event, file) => {
        if (file && !files.has(file)) return
        clearTimeout(this.timer)
        this.timer = setTimeout(() => { void this.refresh() }, 200)
      })
      watcher.on('error', () => {
        watcher.close()
        this.watchers = this.watchers.filter((candidate) => candidate !== watcher)
      })
      this.watchers.push(watcher)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[dsh-model-sync] 无法监听桌面配置目录。')
    }
  }
}
