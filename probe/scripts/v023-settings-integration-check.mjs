#!/usr/bin/env node
// v0.2.3 stage 2c integration: real bridge + coordinator + controller over
// gateway-shaped remote faces, shared storage, and a shared Web Locks manager
// standing in for two tabs. No real profile, CLI or model is touched.
import { createSettingsHost, createRefreshCatalog } from '../../lib/settings-client-bridge.js'
import { SettingsController } from '../../lib/settings-controller.js'
import { createWebLocksAdapter, SettingsRefreshCoordinator } from '../../lib/settings-refresh-coordinator.js'

const NS = 'llm-codex-cli'
let failed = 0
const check = (ok, name, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`); if (!ok) failed += 1 }
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms))
const clone = value => structuredClone(value)

class SharedStorage {
  constructor() { this.map = new Map(); this.failGet = false; this.failSet = false }
  getItem(key) { if (this.failGet) throw new Error('storage get denied'); return this.map.has(key) ? this.map.get(key) : null }
  setItem(key, value) { if (this.failSet) throw new Error('storage set denied'); this.map.set(key, String(value)) }
  removeItem(key) { this.map.delete(key) }
  keys() { return [...this.map.keys()] }
  markerKeys() { return this.keys().filter(key => key.startsWith('dsh-codexcli-refresh:') || key.startsWith('dsh-codexcli.pending.')) }
}

function createSharedLocks() {
  const tails = new Map()
  const held = []
  return {
    held,
    request(name, options, callback) {
      const previous = tails.get(name) ?? Promise.resolve()
      let release
      const mine = new Promise(resolve => { release = resolve })
      const tail = previous.then(() => mine)
      tails.set(name, tail)
      return previous.then(async () => {
        if (options?.signal?.aborted) { release(); if (tails.get(name) === tail) tails.delete(name); return }
        held.push(name)
        try { return await callback({ name, mode: 'exclusive' }) }
        finally {
          const index = held.lastIndexOf(name)
          if (index >= 0) held.splice(index, 1)
          release()
          if (tails.get(name) === tail) tails.delete(name)
        }
      })
    },
    async hold(name) {
      let open
      const gate = new Promise(resolve => { open = resolve })
      const running = this.request(name, { mode: 'exclusive' }, () => gate)
      for (let i = 0; i < 50 && !held.includes(name); i += 1) await tick()
      return async () => { open(); await running }
    },
  }
}

const ROUTES = {
  'codex-cli-work': { displayName: 'Work', mode: 'chat' },
  'codex-cli-agent': { displayName: 'Agent', mode: 'agent' },
}

/** Gateway-shaped settings Remote: {ok,value:{writable,namespaces:[entry]}} and namespace entries on mutate. */
class RemoteHost {
  constructor(options = {}) {
    this.revision = options.revision ?? 1
    this.writable = options.writable ?? true
    this.value = { routes: clone(options.routes ?? ROUTES), models: clone(options.models ?? ['a', 'b']), refreshToken: 0, injectThirdPartyProfile: false, codexBin: '/old' }
    this.user = options.user ?? { models: clone(this.value.models) }
    this.ops = []
    this.hook = null
  }
  entry() { return { autoGenerate: false, ns: NS, schema: {}, value: clone(this.value), user: clone(this.user), applies: 'live', secrets: [], revision: this.revision } }
  async describe() {
    if (this.hook?.describe) return this.hook.describe(this)
    return { ok: true, value: { writable: this.writable, hasDocument: true, namespaces: [{ ns: 'other', revision: 1, value: {}, user: {} }, this.entry()] } }
  }
  apply(ops) {
    for (const op of ops) {
      const key = op.path[0]
      if (op.op === 'set') this.value[key] = clone(op.value)
      else delete this.value[key]
      if (key === 'models') { if (op.op === 'set') this.user = { ...this.user, models: clone(op.value) }; else delete this.user.models }
    }
  }
  doMutate(ns, ops, expected) {
    if (ns !== NS) return { ok: false, error: { code: 'settings/missing-namespace' } }
    if (expected !== this.revision) return { ok: false, error: { code: 'settings/conflict' } }
    this.apply(ops); this.revision += 1
    return { ok: true, value: this.entry() }
  }
  async mutate(ns, ops, expected) {
    this.ops.push({ ns, ops: clone(ops), expected })
    if (this.hook?.mutate) return this.hook.mutate(this, ns, ops, expected)
    return this.doMutate(ns, ops, expected)
  }
}

class RemoteModels {
  constructor() { this.groups = [{ id: 'codex-cli-work', models: [{ id: 'a' }, { id: 'b' }] }]; this.failures = []; this.calls = 0; this.hook = null }
  async catalog() {
    this.calls += 1
    if (this.hook) return this.hook(this)
    return { ok: true, value: { groups: clone(this.groups), failures: clone(this.failures) } }
  }
}

async function makeTab(face, models, storage, locks, token) {
  const host = createSettingsHost(face, NS)
  const controller = new SettingsController(host, { ns: NS, getCatalog: () => ['a', 'b'] })
  await controller.start()
  const coordinator = new SettingsRefreshCoordinator(controller, storage, createRefreshCatalog(models, NS, () => ['codex-cli-work']), {
    ns: NS, lock: locks === undefined ? undefined : createWebLocksAdapter(locks), requireLock: true,
    createToken: () => token,
  })
  return { host, controller, coordinator }
}

// Two tabs: A holds the lock while reading; B waits, models blocked, Profile allowed, CLI deferred.
{
  const face = new RemoteHost()
  const models = new RemoteModels()
  const storage = new SharedStorage()
  const locks = createSharedLocks()
  const a = await makeTab(face, models, storage, locks, 42)
  const b = await makeTab(face, models, storage, locks, 43)
  let releaseCatalog
  let started
  const startedPromise = new Promise(resolve => { started = resolve })
  let deferNext = true
  models.hook = () => {
    if (deferNext) { deferNext = false; started(); return new Promise(resolve => { releaseCatalog = () => resolve({ ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }, { id: 'b' }] }], failures: [] } }) }) }
    return { ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }, { id: 'b' }] }], failures: [] } }
  }
  const refreshA = a.coordinator.refresh()
  await startedPromise
  check(face.value.models.length === 0 && face.value.refreshToken === 42 && locks.held.length === 1 && storage.markerKeys().length === 1,
    'tab A lifts atomically, holds the Web Lock and persists its marker', { models: face.value.models, held: locks.held.length, markers: storage.markerKeys() })
  const refreshB = b.coordinator.refresh()
  await tick(5)
  check(locks.held.length === 1 && b.controller.getState().refreshing === true, 'tab B waits for the lock inside its refresh window')
  const opsBefore = face.ops.length
  b.controller.toggleModel('a')
  await tick(5)
  check(face.ops.length === opsBefore, 'tab B model toggle is blocked while waiting for the lock')
  b.controller.setProfile(true)
  await tick(5)
  check(face.value.injectThirdPartyProfile === true && b.controller.getState().pending.profile === undefined, 'tab B Profile write proceeds during the refresh wait')
  b.controller.editCli('/b-cli'); b.controller.commitCli()
  await tick(10)
  check(!face.ops.some(row => row.ops.some(op => op.path[0] === 'codexBin')), 'tab B CLI write is deferred while waiting for the lock')
  releaseCatalog()
  const outcomeA = await refreshA
  check(outcomeA.catalogue === 'read' && outcomeA.selection === 'restored' && face.value.models.join() === 'a,b' && storage.markerKeys().length === 0,
    'tab A restores its selection and releases its marker before B proceeds', { outcomeA, models: face.value.models })
  const outcomeB = await refreshB
  for (let i = 0; i < 50 && face.value.codexBin !== '/b-cli'; i += 1) await tick()
  check(outcomeB.catalogue === 'read' && outcomeB.selection === 'restored' && face.value.models.join() === 'a,b', 'tab B then performs its own complete refresh with a fresh token', { outcomeB })
  check(face.value.injectThirdPartyProfile === true && face.value.codexBin === '/b-cli' && face.ops.some(row => row.ops.some(op => op.path[0] === 'refreshToken' && op.value === 43)),
    'Profile survives both tabs and deferred CLI drains after B restores', { profile: face.value.injectThirdPartyProfile, cli: face.value.codexBin })
  check(locks.held.length === 0 && storage.markerKeys().length === 0 && face.value.models.join() === 'a,b', 'both tabs leave the lock and marker clean with models intact')
  a.controller.dispose(); b.controller.dispose()
}

// Reload/crash recovery and a second tab waiting to recover the same marker.
{
  const face = new RemoteHost()
  const models = new RemoteModels()
  const storage = new SharedStorage()
  const locks = createSharedLocks()
  face.value.models = []; face.user = { models: [] }; face.value.refreshToken = 99; face.revision += 1
  storage.setItem(`dsh-codexcli-refresh:${NS}:99`, JSON.stringify({ ns: NS, token: 99, previousModels: ['a', 'b'], started: 100 }))
  const releaseOther = await locks.hold(`dsh-codexcli-refresh:${NS}`)
  const tab = await makeTab(face, models, storage, locks, 77)
  const recovering = tab.coordinator.recover()
  await tick(5)
  check(locks.held.length === 1 && face.ops.length === 0 && storage.markerKeys().length === 1, 'recovery waits for the cross-tab lock without writing')
  releaseOther()
  const recovered = await recovering
  check(recovered?.selection === 'restored' && face.value.models.join() === 'a,b' && face.ops.length === 1 && storage.markerKeys().length === 0,
    'a reloaded tab recovers an interrupted lift with exactly one restore write', { recovered, ops: face.ops.length })
  const second = await makeTab(face, models, storage, locks, 78)
  const again = await second.coordinator.recover()
  check(again === undefined && face.ops.length === 1, 'a later tab finds no remaining recovery obligation')
  tab.controller.dispose(); second.controller.dispose()
}

// Bridge + coordinator over gateway-shaped failures and dynamic user config.
{
  const face = new RemoteHost()
  let loseLift = true
  face.hook = { mutate: (host, ns, ops, expected) => {
    if (loseLift && ops.some(op => op.path[0] === 'refreshToken')) {
      loseLift = false; host.doMutate(ns, ops, expected)
      return { ok: false, error: { code: 'gateway/internal', message: 'carrier failed' } }
    }
    return host.doMutate(ns, ops, expected)
  } }
  const models = new RemoteModels(); const storage = new SharedStorage(); const locks = createSharedLocks()
  const tab = await makeTab(face, models, storage, locks, 55)
  const outcome = await tab.coordinator.refresh()
  check(outcome.catalogue === 'read' && outcome.selection === 'restored' && face.value.models.join() === 'a,b' && face.ops.length === 2 && storage.markerKeys().length === 0,
    'gateway/internal after an applied lift is reconciled through the bridge and restored', { outcome, ops: face.ops.length })
  tab.controller.dispose()

  const unapplied = new RemoteHost()
  unapplied.hook = { mutate: (host, ns, ops, expected) => ops.some(op => op.path[0] === 'refreshToken')
    ? { ok: false, error: { code: 'gateway/internal' } } : host.doMutate(ns, ops, expected) }
  const tab2 = await makeTab(unapplied, new RemoteModels(), new SharedStorage(), createSharedLocks(), 56)
  const outcome2 = await tab2.coordinator.refresh()
  check(outcome2.selection === 'not-applied' && unapplied.value.models.join() === 'a,b' && unapplied.ops.length === 1, 'unapplied gateway lift reports not-applied and leaves selection intact', { outcome2 })
  tab2.controller.dispose()

  const dynamic = new RemoteHost({ user: { models: { __jsExpr: '!!process.env.CODEX_MODELS' } } })
  const storage3 = new SharedStorage()
  const tab3 = await makeTab(dynamic, new RemoteModels(), storage3, createSharedLocks(), 57)
  const outcome3 = await tab3.coordinator.refresh()
  check(outcome3.catalogue === 'not-read' && dynamic.ops.length === 0 && storage3.markerKeys().length === 0, 'dynamic __jsExpr user models is unknown origin and never lifted', { outcome3 })
  tab3.controller.dispose()
}

// Storage failures keep the zero-write safety contract.
{
  const face = new RemoteHost(); const storage = new SharedStorage(); storage.failSet = true
  const tab = await makeTab(face, new RemoteModels(), storage, createSharedLocks(), 61)
  const outcome = await tab.coordinator.refresh()
  check(outcome.catalogue === 'not-read' && face.ops.length === 0 && face.value.models.join() === 'a,b' && storage.markerKeys().length === 0,
    'storage setItem failure stops before any lift write and leaves no marker', { outcome, ops: face.ops.length })
  tab.controller.dispose()

  const face2 = new RemoteHost(); const storage2 = new SharedStorage(); storage2.failGet = true
  face2.value.models = []; face2.value.refreshToken = 99; face2.revision += 1
  storage2.map.set(`dsh-codexcli-refresh:${NS}:99`, JSON.stringify({ ns: NS, token: 99, previousModels: ['a', 'b'], started: 100 }))
  const tab2 = await makeTab(face2, new RemoteModels(), storage2, createSharedLocks(), 62)
  const outcome2 = await tab2.coordinator.refresh()
  check(outcome2.catalogue === 'not-read' && outcome2.selection === 'pending-verification' && outcome2.recoveryRequired === true && face2.ops.length === 0,
    'storage getItem failure reports an unresolved recovery obligation with zero writes', { outcome2 })
  tab2.controller.dispose()
}

// Web Locks adapter queue: even a manager that invokes the aborted waiter's
// late callback must not enter the critical section or receive a release fn.
{
  const state = { entries: 0 }
  const queue = []
  let current = null
  const runNext = async () => {
    if (current !== null) return
    const item = queue.shift()
    if (item === undefined) return
    current = item
    state.entries += 1
    try { await item.callback({ name: item.name }) } catch { /* manager ignores callback errors */ }
    current = null
    if (queue.length > 0) void runNext()
  }
  const manager = {
    get entries() { return state.entries },
    request(name, options, callback) {
      return new Promise(resolve => {
        queue.push({ name, callback, resolve })
        void runNext()
      })
    },
  }
  const adapter = createWebLocksAdapter(manager)
  const abort = new AbortController()
  const releaseFirst = await adapter.acquire('q', abort.signal)
  let secondRelease
  const second = adapter.acquire('q', abort.signal).then(value => { secondRelease = value; return value })
  abort.abort()
  const secondValue = await second
  check(secondValue === undefined && manager.entries === 1, 'abort while waiting resolves unavailable before any late manager callback', { entries: manager.entries })
  releaseFirst(); releaseFirst(); await tick(10)
  check(manager.entries === 2 && secondRelease === undefined && secondValue === undefined,
    'manager invokes the late callback after abort, yet the adapter grants no release and enters no critical section', { entries: manager.entries, secondRelease })
  const releaseThird = await adapter.acquire('q', new AbortController().signal)
  check(typeof releaseThird === 'function' && manager.entries === 3, 'a later waiter acquires the lock normally after the aborted callback returns')
  releaseThird(); await tick(10)
  check(current === null && queue.length === 0, 'final release drains the manager queue')
}

console.log(failed ? `\n${failed} FAILED` : '\nALL PASS')
process.exitCode = failed ? 1 : 0
