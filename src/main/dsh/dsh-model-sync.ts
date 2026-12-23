import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { createHash, randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { mkdir, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual, parseEnv } from 'node:util'
import { isMap, isSeq, parseDocument } from 'yaml'

const PATCH = 'cordis.patch.yml'
const CREDENTIALS = '.credentials.yaml'
const ADAPTER = '@deepseek-ai/dsh-llm-pi-ai'
const DEEPSEEK_ADAPTER = '@deepseek-ai/dsh-llm-deepseek-api-key'
const DEEPSEEK_ROW = 'llm-deepseek'
const DEEPSEEK_REF = 'DEEPSEEK_API_KEY'
const DEFAULT_MODEL_ROW = 'agent-default-model'
const LEGACY_PREFIX = 'PW_DESKTOP_MODEL_'
const PREFIX = 'PW_SYNC_MODEL_'
type Mapping = Record<string, unknown>
type Selection = { provider: string; model: string; reasoningEffort?: string }
type Side = 'desktop' | 'workbench'
type Provider = { config: Mapping; ref?: string; key?: string; digest: string }
type Conflict = { id: string; revision: string }
type ResolveConflict = (id: string) => Promise<Side | undefined>
type SyncState = {
  synced: Record<string, string>
  importedKeys: Record<string, string | null>
}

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
  let deepSeekIndex = -1
  for (const [position, entry] of entries.entries()) {
    if (entry?.id === 'llm-pi-ai' && (!entry.name || entry.name === ADAPTER)) index = position
    if (entry?.id === DEEPSEEK_ROW && (!entry.name || entry.name === DEEPSEEK_ADAPTER)) deepSeekIndex = position
  }
  const config = mapping(entries[index]?.config)
  const deepSeek = { apiKeyEnv: DEEPSEEK_REF, ...mapping(entries[deepSeekIndex]?.config) }
  return { document, entries, index, config, providers: mapping(config.providers), deepSeekIndex, deepSeek }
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
 * 同步后默认模型如果离开了目录，可沿用对端仍可路由的默认值，或选目录内的模型。
 */
function replacementFor(
  catalog: Map<string, string[]>,
  current: Selection,
  otherDefault: Selection | undefined,
): Selection | undefined {
  if (otherDefault !== undefined && routable(catalog, otherDefault)) return otherDefault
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

function syncStateOf(text: string | undefined): SyncState {
  const state: unknown = text === undefined ? [] : JSON.parse(text)
  if (Array.isArray(state)) return { synced: {}, importedKeys: {} }
  const { synced, importedKeys } = mapping(state)
  const baseline = mapping(synced)
  const legacy = mapping(importedKeys)
  const isDigest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
  if (Object.values(baseline).some((value) => !isDigest(value))
    || Object.values(legacy).some((value) => value !== null && !isDigest(value))) {
    throw new Error('模型同步记录无效')
  }
  return { synced: baseline as SyncState['synced'], importedKeys: legacy as SyncState['importedKeys'] }
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    const fields = mappingOrUndefined(entry)
    return fields === undefined ? entry : Object.fromEntries(Object.keys(fields).sort().map((key) => [key, fields[key]]))
  })
}

function providerOf(value: unknown, refs: Mapping, env: Mapping): Provider | undefined {
  if (value === undefined) return undefined
  const { apiKeyEnv, ...config } = mapping(value)
  const ref = typeof apiKeyEnv === 'string' && apiKeyEnv ? apiKeyEnv : undefined
  const secret = ref === undefined ? undefined
    : Object.hasOwn(refs, ref) ? refs[ref] : process.env[ref] || env[ref]
  const key = typeof secret === 'string' && secret ? secret : undefined
  return { config, ref, key, digest: hash(stableJson([config, ref !== undefined, key])) }
}

function winningSide(
  id: string,
  desktop: Provider | undefined,
  workbench: Provider | undefined,
  baseline: string | undefined,
  importedKeys: SyncState['importedKeys'],
): Side | undefined {
  if (baseline !== undefined) {
    // 清除 Key 或删除供应商时，由冲突对话框决定是否同步删除。
    if (desktop?.digest === baseline && workbench && (!desktop.key || workbench.key)) return 'workbench'
    if (workbench?.digest === baseline && desktop && (!workbench.key || desktop.key)) return 'desktop'
    return undefined
  }
  if (!desktop) return 'workbench'
  if (!workbench) return 'desktop'
  const pristineDeepSeek = (provider: Provider) =>
    provider.ref === DEEPSEEK_REF && !provider.key && Object.keys(provider.config).length === 0
  if (id === DEEPSEEK_ADAPTER && pristineDeepSeek(desktop)) return 'workbench'
  if (id === DEEPSEEK_ADAPTER && pristineDeepSeek(workbench)) return 'desktop'
  if (!isDeepStrictEqual(desktop.config, workbench.config)) return undefined
  if (desktop.key && !workbench.key) return 'desktop'
  if (workbench.key && !desktop.key) return 'workbench'

  // 从单向同步升级时，旧指纹可以辨认是桌面副本还是工作台换过 Key。
  const ref = workbench.ref
  if (ref?.startsWith(LEGACY_PREFIX) && Object.hasOwn(importedKeys, ref)) {
    const previousKey = importedKeys[ref]
    if ((desktop.key ? hash(desktop.key) : null) === previousKey) return 'workbench'
    if ((workbench.key ? hash(workbench.key) : null) === previousKey) return 'desktop'
  }
  return undefined
}

type Credentials = ReturnType<typeof credentialDocument> & { file: string; dirty: boolean }
type Profile = {
  file: string
  patch: ReturnType<typeof modelPatch>
  providers: Map<string, unknown>
  env: Mapping
  credentials: Credentials
  retiredRefs: Set<string>
}

function setProvider(profile: Profile, id: string, current: Provider | undefined, incoming: Provider | undefined): void {
  if (current?.ref?.startsWith(PREFIX)) profile.retiredRefs.add(current.ref)
  if (!incoming) {
    profile.providers.delete(id)
    return
  }
  const config = { ...incoming.config }
  if (incoming.ref !== undefined) {
    // 先写独立引用，再切换 profile。旧配置始终只会看到自己的 Key。
    const ref = PREFIX + randomUUID().replaceAll('-', '').toUpperCase()
    config.apiKeyEnv = ref
    if (incoming.key !== undefined) {
      const { document } = profile.credentials
      document.set('version', 1)
      if (!isMap(document.get('refs', true))) document.set('refs', document.createNode({}))
      document.setIn(['refs', ref], incoming.key)
      profile.credentials.dirty = true
    }
  }
  profile.providers.set(id, config)
}

async function saveProfile(profile: Profile, other: Profile): Promise<void> {
  const { patch } = profile
  const providers = Object.fromEntries([...profile.providers].filter(([id]) => id !== DEEPSEEK_ADAPTER))
  const deepSeek = profile.providers.get(DEEPSEEK_ADAPTER)
  const deepSeekChanged = !isDeepStrictEqual(patch.deepSeek, deepSeek)
  const providersChanged = !isDeepStrictEqual(patch.providers, providers)
  if (!providersChanged && !deepSeekChanged) return
  if (providersChanged) {
    if (patch.index < 0) {
      patch.document.add({ id: 'llm-pi-ai', name: ADAPTER, config: { providers } })
    } else {
      patch.document.setIn([patch.index, 'config'], { ...patch.config, providers })
    }
  }
  if (deepSeekChanged) {
    if (patch.deepSeekIndex < 0) {
      patch.document.add({ id: DEEPSEEK_ROW, name: DEEPSEEK_ADAPTER, config: deepSeek })
    } else {
      patch.document.setIn([patch.deepSeekIndex, 'config'], deepSeek)
    }
  }
  const defaultIndex = patch.entries.findIndex((entry) => entry?.id === DEFAULT_MODEL_ROW)
  const currentDefault = selectionOf(patch.entries[defaultIndex]?.config)
  const catalog = catalogOf(providers)
  if (currentDefault && Object.hasOwn(patch.providers, currentDefault.provider) && !routable(catalog, currentDefault)) {
    const fallback = selectionOf(other.patch.entries.find((entry) => entry?.id === DEFAULT_MODEL_ROW)?.config)
    const repaired = replacementFor(catalog, currentDefault, fallback)
    if (repaired) {
      const config = { ...mapping(patch.entries[defaultIndex].config) }
      delete config.reasoningEffort
      patch.document.setIn([defaultIndex, 'config'], { ...config, ...repaired })
    }
  }
  await writeFileAtomic(profile.file, patch.document.toString(), { mode: 0o600 })
}

function withLocks<T>(files: string[], operation: () => Promise<T>): Promise<T> {
  return files.reduceRight<() => Promise<T>>((next, file) => () => withFileLock(file, next), operation)()
}

export async function syncDshModels(
  desktopHome: string,
  workbenchHome: string,
  choices: ReadonlyMap<string, Side> = new Map(),
): Promise<Conflict[]> {
  for (const [home, profile] of [[desktopHome, 'desktop'], [workbenchHome, 'web']]) {
    await mkdir(join(home, 'profiles', profile), { recursive: true, mode: 0o700 })
  }
  const [desktopRoot, workbenchRoot] = await Promise.all([realpath(desktopHome), realpath(workbenchHome)])
  const desktopPatch = join(desktopRoot, 'profiles', 'desktop', PATCH)
  const workbenchPatch = join(workbenchRoot, 'profiles', 'web', PATCH)
  const desktopKeys = join(desktopRoot, CREDENTIALS)
  const workbenchKeys = join(workbenchRoot, CREDENTIALS)
  const stateFile = join(workbenchRoot, '.workbench-model-sync.json')
  // 设置页使用同样的文件锁。先取 patch 锁，读写凭据和目录都在同一轮加锁内完成。
  return withLocks([...new Set([desktopPatch, workbenchPatch, desktopKeys, workbenchKeys])], async () => {
    const previous = syncStateOf(await readOptional(stateFile))
    const synced = new Map(Object.entries(previous.synced))
    const loadCredentials = async (file: string): Promise<Credentials> => ({
      ...credentialDocument(await readOptional(file) ?? ''),
      file,
      dirty: false,
    })
    const loadProfile = async (home: string, file: string, credentials: Credentials): Promise<Profile> => {
      const patch = modelPatch(await readOptional(file) ?? '[]')
      return {
        file, patch, credentials,
        providers: new Map([...Object.entries(patch.providers), [DEEPSEEK_ADAPTER, patch.deepSeek]]),
        env: mapping(parseEnv(await readOptional(join(home, '.env')) ?? '')),
        retiredRefs: new Set(),
      }
    }
    const desktopCredentials = await loadCredentials(desktopKeys)
    const workbenchCredentials = desktopKeys === workbenchKeys ? desktopCredentials : await loadCredentials(workbenchKeys)
    const desktop = await loadProfile(desktopRoot, desktopPatch, desktopCredentials)
    const workbench = await loadProfile(workbenchRoot, workbenchPatch, workbenchCredentials)
    const conflicts: Conflict[] = []
    const ids = new Set([...desktop.providers.keys(), ...workbench.providers.keys(), ...Object.keys(previous.synced)])

    for (const id of ids) {
      const read = (profile: Profile) => providerOf(
        profile.providers.get(id),
        profile.credentials.refs,
        profile.env,
      )
      const left = read(desktop)
      const right = read(workbench)
      if (left?.digest === right?.digest) {
        if (left) synced.set(id, left.digest)
        else synced.delete(id)
        continue
      }
      const revision = hash(stableJson([id, left?.digest, right?.digest]))
      const baseline = Object.hasOwn(previous.synced, id) ? previous.synced[id] : undefined
      const side = choices.get(revision) ?? winningSide(id, left, right, baseline, previous.importedKeys)
      if (side === undefined) {
        conflicts.push({ id: id === DEEPSEEK_ADAPTER ? 'DeepSeek API' : id, revision })
        continue
      }
      const incoming = side === 'desktop' ? left : right
      if (side === 'desktop') setProvider(workbench, id, right, left)
      else setProvider(desktop, id, left, right)
      if (incoming) synced.set(id, incoming.digest)
      else synced.delete(id)
    }

    const profiles = [desktop, workbench]
    for (const credentials of new Set([desktopCredentials, workbenchCredentials])) {
      if (credentials.dirty) {
        await writeFileAtomic(credentials.file, credentials.document.toString(), { mode: 0o600 })
      }
    }
    await saveProfile(desktop, workbench)
    await saveProfile(workbench, desktop)
    for (const credentials of new Set([desktopCredentials, workbenchCredentials])) {
      const linked = profiles.filter((profile) => profile.credentials === credentials)
      const active = new Set(linked.flatMap((profile) => [...profile.providers.values()].map((value) => mapping(value).apiKeyEnv)))
      const retired = linked.flatMap((profile) => [...profile.retiredRefs])
      let changed = false
      for (const ref of retired) {
        if (active.has(ref) || !Object.hasOwn(credentials.refs, ref)) continue
        credentials.document.deleteIn(['refs', ref])
        changed = true
      }
      if (changed) await writeFileAtomic(credentials.file, credentials.document.toString(), { mode: 0o600 })
    }
    const next: SyncState = { synced: Object.fromEntries(synced), importedKeys: previous.importedKeys }
    if (!isDeepStrictEqual(previous, next)) await writeFileAtomic(stateFile, JSON.stringify(next), { mode: 0o600 })
    return conflicts
  })
}

export class DshModelSync {
  private watchers: FSWatcher[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private queue = Promise.resolve()
  private active = false
  private conflicts: Conflict[] = []
  private prompted = new Set<string>()
  private choices = new Map<string, Side>()
  private prompting = false

  constructor(private desktopHome: string, private workbenchHome: string, private ask?: ResolveConflict) {}

  async start(): Promise<void> {
    this.active = true
    await this.refresh()
    if (!this.active || this.watchers.length) return
    for (const [home, profile] of [[this.desktopHome, 'desktop'], [this.workbenchHome, 'web']]) {
      this.watchDirectory(home, new Set([CREDENTIALS, '.env']))
      this.watchDirectory(join(home, 'profiles', profile), new Set([PATCH]))
    }
    // 补读首次同步结束到监听就绪这段时间内的保存。
    await this.refresh()
  }

  dispose(): void {
    this.active = false
    clearTimeout(this.timer)
    this.watchers.forEach((watcher) => watcher.close())
    this.watchers = []
    this.conflicts = []
    this.prompted.clear()
    this.choices.clear()
  }

  private refresh(): Promise<void> {
    this.queue = this.queue.then(async () => {
      if (!this.active) return
      const choices = new Map(this.choices)
      const conflicts = await syncDshModels(this.desktopHome, this.workbenchHome, choices)
      if (!this.active) return
      for (const revision of choices.keys()) this.choices.delete(revision)
      this.conflicts = conflicts
      this.prompted = new Set(conflicts.map(({ revision }) => revision).filter((revision) => this.prompted.has(revision)))
      void this.confirmConflicts()
    }).catch(() => {
      // YAML 异常可能带出配置片段，只记录固定信息，不把凭据写进日志。
      console.warn('[dsh-model-sync] 模型配置同步失败，保留上次已加载的配置。')
    })
    return this.queue
  }

  private async confirmConflicts(): Promise<void> {
    if (this.prompting || !this.ask) return
    this.prompting = true
    try {
      while (this.active) {
        const conflict = this.conflicts.find(({ revision }) => !this.prompted.has(revision))
        if (!conflict) return
        this.prompted.add(conflict.revision)
        const side = await this.ask(conflict.id)
        if (side && this.active) {
          // syncDshModels 在锁内重新算版本，忽略对话框打开后已过期的决定。
          this.choices.set(conflict.revision, side)
          await this.refresh()
        }
      }
    } catch {
      console.warn('[dsh-model-sync] 无法显示模型同步冲突。')
    } finally {
      this.prompting = false
    }
  }

  private watchDirectory(dir: string, files: Set<string>): void {
    try {
      // 监听目录才能收到 DSH 原子替换文件的 rename 事件，也能收到首次创建文件。
      const watcher = watch(dir, { persistent: false }, (_event, file) => {
        if (file && !files.has(file)) return
        clearTimeout(this.timer)
        this.timer = setTimeout(() => { void this.refresh() }, 600)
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
