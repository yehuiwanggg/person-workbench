import assert from 'node:assert/strict'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { parse, stringify } from 'yaml'
import { DshModelSync, syncDshModels } from '../src/main/dsh/dsh-model-sync'

const providerRow = (providers: object) => ({ id: 'llm-pi-ai', config: { providers } })
const defaultRow = (provider: string, model: string, reasoningEffort?: string) => ({
  id: 'agent-default-model',
  config: { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) },
})
const route = (apiKeyEnv: string, model: string, host = 'desktop') => ({
  apiKeyEnv, api: 'openai-completions', baseURL: 'https://' + host + '.example.test/v1', models: [{ id: model }],
})

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'pw-model-sync-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  async function setup(side: string, profile: string) {
    const home = join(root, side)
    const dir = join(home, 'profiles', profile)
    const patch = join(dir, 'cordis.patch.yml')
    const credentials = join(home, '.credentials.yaml')
    await mkdir(dir, { recursive: true })
    return {
      home, patch, credentials,
      write: (...rows: object[]) => writeFileAtomic(patch, '# Keep this comment\n' + stringify(rows), { mode: 0o600 }),
      keys: (refs: object) => writeFileAtomic(credentials, stringify({ version: 1, refs, records: { grant: { kind: 'grant', payload: {} } } }), { mode: 0o600 }),
      rows: async () => parse(await readFile(patch, 'utf8')),
      values: async () => parse(await readFile(credentials, 'utf8')),
    }
  }

  const desktop = await setup('desktop', 'desktop')
  const workbench = await setup('workbench', 'web')
  const state = join(workbench.home, '.workbench-model-sync.json')
  return { desktop, workbench, state, sync: (choices?: ReadonlyMap<string, 'desktop' | 'workbench'>) =>
    syncDshModels(desktop.home, workbench.home, choices) }
}

test('syncs new providers, connection edits and key rotations in both directions', async (t) => {
  const { desktop, workbench, state, sync } = await fixture(t)
  const originalDesktop = route('SHARED', 'desktop-model')
  const originalWorkbench = route('SHARED', 'workbench-model', 'workbench')
  const unrelated = { id: 'unrelated', config: { enabled: true } }
  await desktop.write(providerRow({ magpie: originalDesktop }))
  await workbench.write(unrelated, providerRow({ local: originalWorkbench }))
  await desktop.keys({ SHARED: 'desktop-key' })
  await workbench.keys({ SHARED: 'workbench-key' })

  assert.deepEqual(await sync(), [])
  const desktopProviders = (await desktop.rows())[0].config.providers
  const workbenchProviders = (await workbench.rows())[1].config.providers
  assert.deepEqual(desktopProviders.magpie, originalDesktop)
  assert.deepEqual(workbenchProviders.local, originalWorkbench)
  assert.deepEqual(desktopProviders.local, { ...originalWorkbench, apiKeyEnv: desktopProviders.local.apiKeyEnv })
  assert.deepEqual(workbenchProviders.magpie, { ...originalDesktop, apiKeyEnv: workbenchProviders.magpie.apiKeyEnv })
  assert.notEqual(desktopProviders.local.apiKeyEnv, 'SHARED')
  assert.notEqual(workbenchProviders.magpie.apiKeyEnv, 'SHARED')
  assert.equal((await desktop.values()).refs[desktopProviders.local.apiKeyEnv], 'workbench-key')
  assert.equal((await workbench.values()).refs[workbenchProviders.magpie.apiKeyEnv], 'desktop-key')

  const updated = route(workbenchProviders.magpie.apiKeyEnv, 'token-plan-model', 'token-plan')
  await workbench.write(unrelated, providerRow({ ...workbenchProviders, magpie: updated }))
  await workbench.keys({ ...(await workbench.values()).refs, [updated.apiKeyEnv]: 'plan-key' })
  await sync()
  const desktopUpdated = (await desktop.rows())[0].config.providers.magpie
  assert.deepEqual(desktopUpdated, { ...updated, apiKeyEnv: desktopUpdated.apiKeyEnv })
  assert.equal((await desktop.values()).refs[desktopUpdated.apiKeyEnv], 'plan-key')
  assert.equal((await desktop.values()).refs.SHARED, 'desktop-key')

  await desktop.keys({ ...(await desktop.values()).refs, [desktopUpdated.apiKeyEnv]: 'new-key' })
  assert.deepEqual(await sync(), [])
  const workbenchUpdated = (await workbench.rows())[1].config.providers.magpie
  assert.equal((await workbench.values()).refs[workbenchUpdated.apiKeyEnv], 'new-key')
  assert.equal((await workbench.values()).refs.SHARED, 'workbench-key')
  assert.equal(Object.hasOwn((await workbench.values()).refs, updated.apiKeyEnv), false)
  assert.deepEqual((await workbench.values()).records, { grant: { kind: 'grant', payload: {} } })

  const files = [desktop.patch, workbench.patch, desktop.credentials, workbench.credentials, state]
  const snapshot = () => Promise.all(files.map((file) => readFile(file, 'utf8')))
  const before = await snapshot()
  assert.deepEqual(await sync(), [])
  assert.deepEqual(await snapshot(), before)
  assert.match(before[1], /# Keep this comment/)
  assert.deepEqual((await workbench.rows())[0], unrelated)
  assert.doesNotMatch(before[4], /desktop-key|workbench-key|plan-key|new-key/)
  await writeFile(desktop.patch, '[invalid')
  await assert.rejects(sync())
  assert.equal(await readFile(workbench.patch, 'utf8'), before[1])
})

test('preserves both versions on conflict, ignores stale choices and confirms deletion', async (t) => {
  const { desktop, workbench, sync } = await fixture(t)
  await desktop.write(providerRow({ magpie: route('MAGPIE', 'old') }))
  await desktop.keys({ MAGPIE: 'original' })
  await sync()

  const workbenchRef = (await workbench.rows())[0].config.providers.magpie.apiKeyEnv
  await workbench.keys({ [workbenchRef]: 'workbench-edit' })
  await desktop.write(providerRow({ magpie: route('MAGPIE', 'new', 'changed-endpoint') }))
  const [conflict] = await sync()
  assert.equal(conflict.id, 'magpie')
  assert.equal((await desktop.values()).refs.MAGPIE, 'original')
  assert.equal((await workbench.rows())[0].config.providers.magpie.models[0].id, 'old')

  await workbench.keys({ [workbenchRef]: 'latest-edit' })
  const [latest] = await sync(new Map([[conflict.revision, 'desktop']]))
  assert.notEqual(latest.revision, conflict.revision)
  assert.deepEqual(await sync(new Map([[latest.revision, 'workbench']])), [])
  const accepted = (await desktop.rows())[0].config.providers.magpie
  assert.equal(accepted.models[0].id, 'old')
  assert.equal((await desktop.values()).refs[accepted.apiKeyEnv], 'latest-edit')

  await desktop.write(providerRow({}))
  const [removal] = await sync()
  assert.equal(removal.id, 'magpie')
  assert.ok((await workbench.rows())[0].config.providers.magpie)
  assert.deepEqual(await sync(new Map([[removal.revision, 'desktop']])), [])
  assert.deepEqual((await workbench.rows())[0].config.providers, {})
  assert.deepEqual(await sync(), [])
})

test('uses the legacy import fingerprint to carry a local key edit back to Desktop', async (t) => {
  const { desktop, workbench, state, sync } = await fixture(t)
  const ref = 'PW_DESKTOP_MODEL_4D4147504945'
  await desktop.write(providerRow({ magpie: route('MAGPIE', 'same') }))
  await desktop.keys({ MAGPIE: 'abc' })
  await workbench.write(providerRow({ magpie: route(ref, 'same') }))
  await workbench.keys({ [ref]: 'local-edit' })
  await writeFile(state, JSON.stringify({
    providers: ['magpie'],
    importedKeys: { [ref]: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
  }))
  assert.deepEqual(await sync(), [])
  const imported = (await desktop.rows())[0].config.providers.magpie.apiKeyEnv
  assert.equal((await desktop.values()).refs[imported], 'local-edit')
})

test('repairs the receiving default if a synchronized model list invalidates it', async (t) => {
  const { desktop, workbench, sync } = await fixture(t)
  await desktop.write(providerRow({ qwen: route('KEY', 'old') }))
  await workbench.write(providerRow({ qwen: route('KEY', 'old') }), defaultRow('qwen', 'old', 'max'))
  assert.deepEqual(await sync(), [])

  await desktop.write(providerRow({ qwen: route('KEY', 'new') }), defaultRow('qwen', 'new'))
  await sync()
  assert.deepEqual((await workbench.rows())[1].config, { provider: 'qwen', model: 'new' })
  const current = (await workbench.rows())[0].config.providers.qwen
  await workbench.write(providerRow({ qwen: { ...current, models: [{ id: 'new' }, { id: 'extra' }] } }), defaultRow('qwen', 'extra'))
  await sync()
  assert.deepEqual((await desktop.rows())[1].config, { provider: 'qwen', model: 'new' })
})

test('watches both profiles and syncs the native DeepSeek API key and endpoint', async (t) => {
  const { desktop, workbench } = await fixture(t)
  const sync = new DshModelSync(desktop.home, workbench.home)
  t.after(() => sync.dispose())
  // Wait for atomic writes from the watcher, including the first creation of a patch or key file.
  async function until(check: () => Promise<boolean>) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check().catch(() => false)) return
      await delay(50)
    }
    assert.fail('DSH model settings were not synced')
  }
  await sync.start()
  try {
    const config = { baseURL: 'https://deepseek.example.test', models: [{ id: 'deepseek-test' }] }
    await desktop.write({ id: 'llm-deepseek', config })
    await desktop.keys({ DEEPSEEK_API_KEY: 'native-desktop' })
    await until(async () => {
      const row = (await workbench.rows()).find((entry: { id: string }) => entry.id === 'llm-deepseek')
      assert.ok(row)
      assert.deepEqual(row.config.models, config.models)
      return row.config.baseURL === config.baseURL && (await workbench.values()).refs[row.config.apiKeyEnv] === 'native-desktop'
    })
    const received = (await workbench.rows()).find((entry: { id: string }) => entry.id === 'llm-deepseek').config
    await workbench.keys({ [received.apiKeyEnv]: 'native-workbench' })
    await until(async () => {
      const row = (await desktop.rows()).find((entry: { id: string }) => entry.id === 'llm-deepseek')
      return (await desktop.values()).refs[row.config.apiKeyEnv] === 'native-workbench'
    })
  } finally {
    sync.dispose()
  }
})
