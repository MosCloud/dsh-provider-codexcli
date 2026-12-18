#!/usr/bin/env node
import { SettingsController } from '../../lib/settings-controller.js'
import { createWebLocksAdapter, SettingsRefreshCoordinator } from '../../lib/settings-refresh-coordinator.js'
let failed = 0
const check = (ok, name, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`); if (!ok) failed++ }
class Host {
  constructor() { this.ns = 'llm-codex-cli'; this.revision = 1; this.writable = true; this.value = { models: ['a', 'b'], refreshToken: 0 }; this.modelsOrigin = 'explicit'; this.ops = [] }
  snapshot() { return { ns: this.ns, revision: this.revision, writable: this.writable, modelsOrigin: this.modelsOrigin, value: structuredClone(this.value) } }
  async describe() { return { ok: true, value: this.snapshot() } }
  async mutate(ns, ops, expected) { this.ops.push(structuredClone(ops)); if (expected !== this.revision) return { ok: false, error: { code: 'settings/conflict' } }; for (const op of ops) { const k = op.path[0]; if (op.op === 'set') this.value[k] = structuredClone(op.value); else delete this.value[k] } this.revision += 1; if ('models' in this.value) this.modelsOrigin = 'explicit'; return { ok: true, value: this.snapshot() } }
}
class Storage { constructor() { this.map = new Map() } getItem(k) { return this.map.get(k) ?? null } setItem(k, v) { this.map.set(k, v) } removeItem(k) { this.map.delete(k) } keys() { return [...this.map.keys()] } }
const make = async catalog => { const host = new Host(); const controller = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a', 'b'] }); await controller.start(); const storage = new Storage(); return { host, controller, storage, refresh: new SettingsRefreshCoordinator(controller, storage, catalog, { ns: host.ns, now: () => 1000, createToken: () => 42 }) } }
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true, models: ['a', 'b'] } } })
  const outcome = await refresh.refresh()
  check(JSON.stringify(outcome) === '{"catalogue":"read","selection":"restored"}' && host.value.models.join() === 'a,b' && host.ops.length === 2 && host.ops[0].some(op => op.path[0] === 'refreshToken' && op.value === 42) && storage.map.size === 0,
    'refresh writes marker then atomic lift, reads outside lock, restores exact selection with expected revision, clears marker', { outcome, ops: host.ops.length })
  controller.dispose()
}
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: false } } })
  const outcome = await refresh.refresh()
  check(outcome.catalogue === 'failed' && outcome.selection === 'restored' && host.value.models.join() === 'a,b' && storage.map.size === 0,
    'catalogue failure and selection restore are independent; failed read still restores and clears marker')
  controller.dispose()
}
{
  let release; const readGate = new Promise(resolve => { release = resolve })
  const { host, controller, storage, refresh } = await make({ async read() { await readGate; host.value.models = ['foreign']; host.value.refreshToken = 99; host.revision += 1; return { ok: true, models: ['foreign'] } } })
  const first = refresh.refresh(); const second = refresh.refresh()
  for (let i = 0; i < 20 && host.ops.length < 1; i += 1) await new Promise(resolve => setTimeout(resolve, 0))
  check(first === second && host.value.models.length === 0 && storage.map.size === 1, 'repeated refresh is coalesced; lift []+marker is owned while catalogue is pending')
  release(); const outcome = await first
  check(outcome.selection === 'pending-verification' && host.value.models.join() === 'foreign' && storage.map.size === 1,
    'foreign token/selection observed after read is preserved with ownership marker kept')
  controller.dispose()
}
// F-03: a write that lands before the exclusive drain is the refresh baseline, not the stale render snapshot.
{
  const { host, controller, refresh } = await make({ async read() { return { ok: true, models: ['a', 'b'] } } })
  const pending = refresh.refresh()
  host.value.models = ['foreign']; host.revision += 1
  const outcome = await pending
  check(outcome.selection === 'restored' && host.value.models.join() === 'foreign', 'refresh baseline comes from exclusive post-drain snapshot, never a stale pre-lock selection', { outcome, models: host.value.models })
  controller.dispose()
}
// F-04: invalid or unknown provenance never writes marker/lift; All updates only token, not models.
{
  const bad = await make({ async read() { return { ok: true } } })
  bad.host.value.models = ['a', 'a']
  const badOutcome = await bad.refresh.refresh()
  check(badOutcome.catalogue === 'not-read' && bad.host.ops.length === 0 && bad.storage.map.size === 0, 'duplicate unparseable selection is rejected before persistent marker or lift', badOutcome)
  bad.controller.dispose()
  const unknown = await make({ async read() { return { ok: true } } })
  unknown.host.modelsOrigin = 'unknown'
  const unknownOutcome = await unknown.refresh.refresh()
  check(unknownOutcome.catalogue === 'not-read' && unknown.host.ops.length === 0, 'unknown dynamic model provenance cannot be overwritten by refresh', unknownOutcome)
  unknown.controller.dispose()
  const all = await make({ async read() { return { ok: true } } })
  all.host.value.models = []; all.host.modelsOrigin = 'unset'
  const allOutcome = await all.refresh.refresh()
  check(allOutcome.selection === 'confirmed-original' && all.host.ops.length === 1 && all.host.ops[0].every(op => op.path[0] === 'refreshToken') && all.storage.map.size === 0,
    'All/unset refresh updates only refreshToken and clears marker without writing models []', { allOutcome, ops: all.host.ops })
  all.controller.dispose()
}
// F-05: an unfinished transaction is recovered first; no second lift/token overwrites it.
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true, models: [] } } })
  host.value.models = []; host.value.refreshToken = 99; host.revision += 1; host.modelsOrigin = 'explicit'
  const marker = { ns: host.ns, token: 99, previousModels: ['z'], started: 100 }
  storage.setItem('dsh-codexcli-refresh:llm-codex-cli:99', JSON.stringify(marker))
  const outcome = await refresh.refresh()
  check(outcome.catalogue === 'not-read' && host.ops.length === 1 && host.value.models.join() === 'z' && storage.map.size === 0,
    'fresh post-drain token finds interrupted marker even when controller cache is stale; no second lift', { outcome, models: host.value.models, cachedToken: controller.getState().snapshot.value.refreshToken })
  controller.dispose()
}
// F-06: ok ACK that did not actually establish token/[] is not treated as catalogue read.
{
  let reads = 0
  const { host, controller, refresh } = await make({ async read() { reads += 1; return { ok: true } } })
  host.mutate = async function (ns, ops, expected) { this.ops.push(structuredClone(ops)); return { ok: true, value: this.snapshot() } }
  const outcome = await refresh.refresh()
  check(outcome.catalogue === 'not-read' && reads === 0 && host.value.models.join() === 'a,b', 'success-shaped ACK without observed lift ownership does not authorize catalogue read', outcome)
  controller.dispose()
}
// F-05: current Host token selects the matching marker among several stale markers.
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true } } })
  host.value.models = []; host.value.refreshToken = 99; host.revision += 1; host.modelsOrigin = 'explicit'; controller.acceptExternal(host.snapshot())
  storage.setItem('dsh-codexcli-refresh:llm-codex-cli:23', JSON.stringify({ ns: host.ns, token: 23, previousModels: ['old'], started: 1 }))
  storage.setItem('dsh-codexcli-refresh:llm-codex-cli:99', JSON.stringify({ ns: host.ns, token: 99, previousModels: ['new'], started: 2 }))
  const outcome = await refresh.refresh()
  check(outcome.catalogue === 'not-read' && outcome.selection === 'restored' && host.value.models.join() === 'new' && storage.getItem('dsh-codexcli-refresh:llm-codex-cli:23') !== null,
    'current Host token selects matching marker, not oldest stale marker', { outcome, models: host.value.models })
  controller.dispose()
}
// F-05: unreadable storage and exhausted token generator both stop with zero writes.
{
  const unreadable = await make({ async read() { return { ok: true } } })
  unreadable.host.value.refreshToken = 99; unreadable.host.revision += 1; unreadable.controller.acceptExternal(unreadable.host.snapshot())
  unreadable.storage.getItem = () => { throw new Error('storage denied') }
  const unable = await unreadable.refresh.refresh()
  check(unable.catalogue === 'not-read' && unreadable.host.ops.length === 0 && unreadable.storage.map.size === 0,
    'unreadable recovery evidence stops refresh before lift', unable)
  unreadable.controller.dispose()
  const fixed = await make({ async read() { return { ok: true } } })
  fixed.host.value.refreshToken = 42; fixed.host.revision += 1; fixed.controller.acceptExternal(fixed.host.snapshot())
  fixed.refresh = new SettingsRefreshCoordinator(fixed.controller, fixed.storage, { async read() { return { ok: true } } }, { ns: fixed.host.ns, createToken: () => 42 })
  const exhausted = await fixed.refresh.refresh()
  check(exhausted.catalogue === 'not-read' && fixed.host.ops.length === 0 && fixed.storage.map.size === 0,
    'fixed/colliding token generator is bounded and exits with zero writes', exhausted)
  fixed.controller.dispose()
}
// F-05/F-06: mismatched namespace and unset marker provenance never read catalogue or write.
{
  const wrong = await make({ async read() { return { ok: true } } })
  const coordinator = new SettingsRefreshCoordinator(wrong.controller, wrong.storage, { async read() { return { ok: true } } }, { ns: 'other-ns', createToken: () => 42 })
  const outcome = await coordinator.refresh()
  check(outcome.catalogue === 'not-read' && wrong.host.ops.length === 0 && wrong.storage.map.size === 0,
    'mismatched namespace cannot authorise writes', outcome)
  wrong.controller.dispose()
  let reads = 0
  const provenance = await make({ async read() { reads += 1; return { ok: true } } })
  const original = provenance.host.mutate.bind(provenance.host)
  provenance.host.mutate = async (...args) => { const reply = await original(...args); if (reply.ok) { provenance.host.modelsOrigin = 'unset'; reply.value.modelsOrigin = 'unset' } return reply }
  const noProof = await provenance.refresh.refresh()
  check(noProof.catalogue === 'not-read' && reads === 0 && provenance.host.value.models.length === 0 && provenance.storage.map.size === 1,
    'lift ACK without explicit model provenance does not authorise catalogue read; recovery marker remains', { noProof, reads })
  provenance.controller.dispose()
  let catalogReads = 0
  const ref = {}
  const all = await make({ async read() { catalogReads += 1; ref.host.value.models = ['foreign']; return { ok: true } } })
  ref.host = all.host
  all.host.value.models = []; all.host.modelsOrigin = 'explicit'; all.host.revision += 1; all.controller.acceptExternal(all.host.snapshot())
  const allOutcome = await all.refresh.refresh()
  check(allOutcome.selection === 'kept-foreign' && all.host.value.models.join() === 'foreign' && all.storage.map.size === 0
    && all.host.ops.length === 1 && all.host.ops[0].every(op => op.path[0] === 'refreshToken'),
    'All refresh (real initial []) with external nonempty selection reports kept-foreign without writing models', { allOutcome, catalogReads, ops: all.host.ops })
  all.controller.dispose()
}
{
  const { host, controller, storage } = await make({ async read() { return { ok: true } } })
  const waiting = new SettingsRefreshCoordinator(controller, storage, { async read() { return { ok: true } } }, {
    ns: host.ns, lock: { acquire: (_name, signal) => new Promise(resolve => { signal.addEventListener('abort', () => resolve(undefined), { once: true }) }) },
  })
  const disposer = waiting.refresh(); waiting.dispose(); const stopped = await disposer
  check(stopped.catalogue === 'not-read' && host.ops.length === 0 && storage.map.size === 0, 'dispose while waiting for refresh lock aborts before marker/lift', stopped)
  controller.dispose()
}
{
  const ref = {}
  const { host, controller, storage } = await make({ async read() { ref.nestedDuringRead = ref.active; return { ok: true } } })
  let active = 0
  const lock = { async acquire() { active += 1; ref.active = active; return () => { active -= 1; ref.active = active } } }
  const coordinator = new SettingsRefreshCoordinator(controller, storage, { async read() { ref.nestedDuringRead = ref.active; return { ok: true } } }, { ns: host.ns, lock })
  const outcome = await coordinator.refresh()
  check(outcome.selection === 'restored' && ref.nestedDuringRead === 1 && active === 0 && host.ops.length === 2,
    'transaction lock remains held across lift, catalogue read and restore, then releases once')
  controller.dispose()
}
// Web Locks adapter holds two refresh transactions mutually exclusive and releases on abort.
{
  let busy = false; const waiters = []
  const manager = { request(_name, options, callback) { return new Promise(resolve => { const run = async () => { busy = true; await callback({}); busy = false; resolve(); waiters.shift()?.() }; if (options.signal?.aborted) { resolve(); return } if (busy) waiters.push(run); else void run() }) } }
  const lock = createWebLocksAdapter(manager)
  const first = await lock.acquire('refresh', new AbortController().signal)
  let secondHeld; let second
  const secondPromise = lock.acquire('refresh', new AbortController().signal).then(release => { secondHeld = release; second = release })
  await new Promise(resolve => setTimeout(resolve, 0))
  check(typeof first === 'function' && second === undefined && busy === true, 'second Web Locks refresh waits while first transaction holds lock')
  first(); await secondPromise
  check(typeof secondHeld === 'function' && busy === true, 'releasing first lets second acquire exclusive transaction lock')
  secondHeld(); await new Promise(resolve => setTimeout(resolve, 0))
  const aborted = new AbortController(); aborted.abort()
  check(await lock.acquire('refresh', aborted.signal) === undefined, 'already-aborted lock request cannot enter')
}
// Legacy v0.2.2 pending marker with fractional token restores when exact Host token matches.
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true } } })
  host.value.models = []; host.value.refreshToken = 123.456; host.revision += 1; host.modelsOrigin = 'explicit'; controller.acceptExternal(host.snapshot())
  storage.setItem('dsh-codexcli.pending.llm-codex-cli', JSON.stringify({ models: ['a'], token: 123.456 }))
  const outcome = await refresh.refresh()
  check(outcome.catalogue === 'not-read' && outcome.selection === 'restored' && host.value.models.join() === 'a' && storage.getItem('dsh-codexcli.pending.llm-codex-cli') === null,
    'legacy fractional pending token matches fresh Host value, restores original and removes old key', outcome)
  controller.dispose()
}
// A simultaneous writer advances revision after restore describe: one bounded re-read/retry.
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true } } })
  const original = host.mutate.bind(host); let interrupted = false
  host.mutate = async (ns, ops, expected) => {
    if (!interrupted && ops.some(op => op.path[0] === 'models' && Array.isArray(op.value) && op.value.length > 0)) {
      interrupted = true; host.ops.push(structuredClone(ops)); host.revision += 1
      return { ok: false, error: { code: 'settings/conflict' } }
    }
    return original(ns, ops, expected)
  }
  const outcome = await refresh.refresh()
  check(outcome.selection === 'restored' && host.value.models.join() === 'a,b' && host.ops.length === 3 && storage.map.size === 0,
    'restore conflict re-reads and retries once with the new expected revision, then restores exactly', { outcome, ops: host.ops.length })
  controller.dispose()
}
// Refresh lock window: models blocked, CLI deferred, Profile allowed and drained before restore.
{
  const ref = {}
  const { host, controller, storage, refresh } = await make({ async read() {
    controller.setProfile(true)
    controller.toggleModel('a')
    controller.editCli('/new'); controller.commitCli()
    return { ok: true }
  } })
  ref.host = host
  const outcome = await refresh.refresh()
  for (let i = 0; i < 30 && host.value.codexBin !== '/new'; i += 1) await new Promise(resolve => setTimeout(resolve, 0))
  check(outcome.selection === 'restored' && host.value.models.join() === 'a,b' && host.value.injectThirdPartyProfile === true
    && host.value.codexBin === '/new' && host.ops.length === 4 && controller.getState().refreshing === false && controller.getState().pending.profile === undefined,
    'refresh window blocks model toggle, allows Profile during read, defers CLI, then drains CLI after restore', { outcome, models: host.value.models, profile: host.value.injectThirdPartyProfile, cli: host.value.codexBin, ops: host.ops.length })
  controller.dispose()
}
// Web Locks adapter: aborting after acquisition must not release a held lock.
{
  let held = false
  const manager = { request(name, options, callback) { held = true; return callback({ name }).finally(() => { held = false }) } }
  const adapter = createWebLocksAdapter(manager)
  const abort = new AbortController()
  const release = await adapter.acquire('x', abort.signal)
  check(held === true && typeof release === 'function', 'adapter reports the lock as held after acquisition')
  abort.abort(); await new Promise(resolve => setTimeout(resolve, 0))
  check(held === true, 'aborting the signal after acquisition does not release the held lock')
  release(); await new Promise(resolve => setTimeout(resolve, 0))
  check(held === false, 'explicit release frees the lock')
}
// Startup recovery: restore an interrupted lift once, never lift a healthy selection.
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true, models: ['a', 'b'] } } })
  const clean = await refresh.recover()
  check(clean === undefined && host.ops.length === 0 && storage.map.size === 0, 'recovery probe on a healthy profile performs zero writes')
  host.value.models = []; host.value.refreshToken = 99; host.revision += 1; host.modelsOrigin = 'explicit'; controller.acceptExternal(host.snapshot())
  storage.setItem('dsh-codexcli-refresh:llm-codex-cli:99', JSON.stringify({ ns: host.ns, token: 99, previousModels: ['z'], started: 100 }))
  const recovered = await refresh.recover()
  check(recovered?.selection === 'restored' && recovered.catalogue === 'not-read' && host.value.models.join() === 'z' && host.ops.length === 1 && storage.map.size === 0,
    'startup recovery restores an interrupted marker with a single restore write and clears it', { recovered, ops: host.ops.length })
  const again = await refresh.recover()
  check(again === undefined && host.ops.length === 1, 'second recovery probe is a no-op')
  controller.dispose()
}
// requireLock without a lock: recovery and refresh stay disabled with zero writes.
{
  const { host, controller, storage } = await make({ async read() { return { ok: true } } })
  const refresh = new SettingsRefreshCoordinator(controller, storage, { async read() { return { ok: true } } }, { ns: host.ns, requireLock: true })
  host.value.models = []; host.value.refreshToken = 99; host.revision += 1; host.modelsOrigin = 'explicit'; controller.acceptExternal(host.snapshot())
  storage.setItem('dsh-codexcli-refresh:llm-codex-cli:99', JSON.stringify({ ns: host.ns, token: 99, previousModels: ['z'], started: 100 }))
  const recovered = await refresh.recover()
  const outcome = await refresh.refresh()
  check(recovered?.recoveryRequired === true && recovered.selection === 'pending-verification' && outcome.catalogue === 'not-read' && outcome.selection === 'not-applied' && host.ops.length === 0 && storage.map.size === 1,
    'requireLock without Web Locks reports unresolved recovery and blocks refresh with zero writes', { recovered, outcome })
  controller.dispose()
}
// canRefresh false: no catalog read, no lift, no recovery write.
{
  const { host, controller, storage } = await make({ async read() { return { ok: true } } })
  let reads = 0
  const refresh = new SettingsRefreshCoordinator(controller, storage, { async read() { reads += 1; return { ok: true, models: ['a', 'b'] } } }, { ns: host.ns, canRefresh: () => false })
  host.value.models = []; host.value.refreshToken = 99; host.revision += 1; host.modelsOrigin = 'explicit'; controller.acceptExternal(host.snapshot())
  storage.setItem('dsh-codexcli-refresh:llm-codex-cli:99', JSON.stringify({ ns: host.ns, token: 99, previousModels: ['z'], started: 100 }))
  const outcome = await refresh.refresh()
  const recovered = await refresh.recover()
  check(outcome.catalogue === 'not-read' && recovered === undefined && reads === 0 && host.ops.length === 0 && storage.map.size === 1,
    'canRefresh false blocks refresh and recovery before any catalog read or write', { outcome, recovered })
  controller.dispose()
}
// dispose during an active refresh: lock stays held, restore finishes, whenIdle settles.
{
  let held = false
  const lock = { async acquire(name, signal) { if (signal.aborted) return undefined; held = true; return () => { held = false } } }
  let releaseCatalog
  const host = new Host(); const controller = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a', 'b'] }); await controller.start()
  const storage = new Storage()
  const refresh = new SettingsRefreshCoordinator(controller, storage, { async read() { return new Promise(resolve => { releaseCatalog = () => resolve({ ok: true, models: ['a', 'b'] }) }) } }, { ns: host.ns, lock, requireLock: true, createToken: () => 42 })
  const running = refresh.refresh()
  for (let i = 0; i < 40 && host.value.models.length !== 0; i += 1) await new Promise(resolve => setTimeout(resolve, 0))
  check(host.value.models.length === 0 && held === true && typeof releaseCatalog === 'function', 'refresh is lifted and holds the lock while catalog is pending')
  refresh.dispose(); await new Promise(resolve => setTimeout(resolve, 0))
  check(held === true, 'dispose during an active refresh keeps the lock held')
  releaseCatalog(); const outcome = await running; await refresh.whenIdle()
  check(outcome.selection === 'restored' && host.value.models.join() === 'a,b' && storage.map.size === 0 && held === false,
    'active refresh completes restore and releases the lock before whenIdle resolves', { outcome, models: host.value.models })
  controller.dispose()
}
// Lost/thrown lift ACK after the Host applied: reconcile inside the lease and finish restore.
for (const mode of ['gateway', 'throw']) {
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true, models: ['a', 'b'] } } })
  const original = host.mutate.bind(host); let lost = false
  host.mutate = async (ns, ops, expected) => {
    if (!lost && ops.some(op => op.path[0] === 'refreshToken')) {
      lost = true
      if (mode === 'throw') { original(ns, ops, expected); throw new Error('ack lost') }
      original(ns, ops, expected)
      return { ok: false, error: { code: 'gateway/internal', message: 'carrier failed' } }
    }
    return original(ns, ops, expected)
  }
  const outcome = await refresh.refresh()
  check(outcome.catalogue === 'read' && outcome.selection === 'restored' && host.value.models.join() === 'a,b' && host.ops.length === 2 && storage.map.size === 0,
    `${mode}: lost lift ACK after apply is reconciled and the same transaction restores without a second lift`, { outcome, ops: host.ops.length })
  controller.dispose()
}
// Lost ACK where the Host did not apply the lift: clean up marker and leave models unchanged.
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true, models: ['a', 'b'] } } })
  const original = host.mutate.bind(host)
  host.mutate = async (ns, ops, expected) => {
    if (ops.some(op => op.path[0] === 'refreshToken')) return { ok: false, error: { code: 'gateway/internal' } }
    return original(ns, ops, expected)
  }
  const outcome = await refresh.refresh()
  check(outcome.catalogue === 'not-read' && host.value.models.join() === 'a,b' && host.ops.length === 0 && storage.map.size === 0,
    'unapplied gateway failure on lift removes the unused marker and performs no catalog read or restore', { outcome, models: host.value.models, ops: host.ops.length, markers: storage.map.size })
  controller.dispose()
}
// Fresh exclusive snapshot can revoke refresh eligibility before any write.
{
  const { host, controller, storage } = await make({ async read() { return { ok: true } } })
  let reads = 0
  const refresh = new SettingsRefreshCoordinator(controller, storage, { async read() { reads += 1; return { ok: true, models: ['a', 'b'] } } }, { ns: host.ns, canRefresh: snapshot => snapshot === undefined })
  const outcome = await refresh.refresh()
  check(outcome.catalogue === 'not-read' && reads === 0 && host.ops.length === 0 && storage.map.size === 0,
    'canRefresh is re-evaluated with the fresh exclusive snapshot before marker or lift', { outcome })
  controller.dispose()
}
// dispose after acquiring the lock but before lift describe returns: zero writes, lock released.
{
  let held = false
  const lock = { async acquire(name, signal) { if (signal.aborted) return undefined; held = true; return () => { held = false } } }
  const host = new Host(); const controller = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a', 'b'] }); await controller.start()
  const storage = new Storage()
  const refresh = new SettingsRefreshCoordinator(controller, storage, { async read() { return { ok: true, models: ['a', 'b'] } } }, { ns: host.ns, lock, requireLock: true })
  let releaseDescribe; let describeStarted = false
  host.describe = () => { describeStarted = true; return new Promise(resolve => { releaseDescribe = () => resolve({ ok: true, value: host.snapshot() }) }) }
  const running = refresh.refresh()
  for (let i = 0; i < 40 && !describeStarted; i += 1) await new Promise(resolve => setTimeout(resolve, 0))
  check(describeStarted && held === true && host.ops.length === 0, 'refresh holds the lock while its pre-lift describe is pending')
  refresh.dispose(); releaseDescribe()
  const outcome = await running; await refresh.whenIdle()
  check(outcome.catalogue === 'not-read' && host.ops.length === 0 && storage.map.size === 0 && held === false,
    'dispose before lift commits stops the transaction with zero writes and releases the lock', { outcome, ops: host.ops.length })
  controller.dispose()
}
// Lost ACK: first reconcile describe fails, second succeeds and proves ownership -> restore immediately.
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true, models: ['a', 'b'] } } })
  const originalMutate = host.mutate.bind(host)
  const originalDescribe = host.describe.bind(host)
  let liftApplied = false
  let failedOnce = false
  host.mutate = async (ns, ops, expected) => {
    if (!liftApplied && ops.some(op => op.path[0] === 'refreshToken')) {
      liftApplied = true
      await originalMutate(ns, ops, expected)
      return { ok: false, error: { code: 'gateway/internal' } }
    }
    return originalMutate(ns, ops, expected)
  }
  host.describe = async () => {
    if (liftApplied && !failedOnce) { failedOnce = true; return { ok: false, error: { code: 'gateway/internal' } } }
    return originalDescribe()
  }
  const outcome = await refresh.refresh()
  check(outcome.catalogue === 'not-read' && outcome.selection === 'restored' && host.value.models.join() === 'a,b' && host.ops.length === 2 && storage.map.size === 0,
    'second reconciliation describe proving lift ownership restores immediately without a second lift', { outcome, ops: host.ops.length, models: host.value.models })
  controller.dispose()
}
// Explicit recoveryRequired distinguishes confirmed non-application from unresolved restore obligations.
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true } } })
  const original = host.mutate.bind(host)
  host.mutate = async (ns, ops, expected) => ops.some(op => op.path[0] === 'refreshToken')
    ? { ok: false, error: { code: 'settings/rejected' } }
    : original(ns, ops, expected)
  const outcome = await refresh.refresh()
  check(outcome.selection === 'not-applied' && outcome.recoveryRequired !== true && host.value.models.join() === 'a,b' && storage.map.size === 0,
    'confirmed rejected lift reports not-applied with no recovery obligation', { outcome, models: host.value.models })
  controller.dispose()
}
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true } } })
  const original = host.mutate.bind(host)
  let liftApplied = false
  host.mutate = async (ns, ops, expected) => {
    if (!liftApplied && ops.some(op => op.path[0] === 'refreshToken')) { liftApplied = true; await original(ns, ops, expected); return { ok: false, error: { code: 'gateway/internal' } } }
    return original(ns, ops, expected)
  }
  host.describe = async () => liftApplied ? { ok: false, error: { code: 'gateway/internal' } } : { ok: true, value: host.snapshot() }
  const outcome = await refresh.refresh()
  check(outcome.selection === 'pending-verification' && outcome.recoveryRequired === true && outcome.previousModels?.join() === 'a,b' && storage.map.size === 1,
    'unverifiable applied lift reports recoveryRequired with original models and keeps the marker', { outcome, markers: storage.map.size })
  controller.dispose()
}
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true } } })
  host.value.models = []; host.value.refreshToken = 99; host.revision += 1; host.modelsOrigin = 'explicit'; controller.acceptExternal(host.snapshot())
  storage.setItem('dsh-codexcli-refresh:llm-codex-cli:99', JSON.stringify({ ns: host.ns, token: 99, previousModels: ['z'], started: 100 }))
  host.mutate = async () => ({ ok: false, error: { code: 'settings/rejected' } })
  const outcome = await refresh.recover()
  check(outcome?.selection === 'restore-failed' && outcome.recoveryRequired === true && outcome.previousModels?.join() === 'z' && storage.map.size === 1,
    'startup recovery failure reports recoveryRequired and original models for UI locking', { outcome, markers: storage.map.size })
  controller.dispose()
}
// R4-01: recovery evidence read failures after finding a marker keep recoveryRequired + original models.
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true } } })
  host.value.models = []; host.value.refreshToken = 99; host.revision += 1; host.modelsOrigin = 'explicit'; controller.acceptExternal(host.snapshot())
  storage.setItem('dsh-codexcli-refresh:llm-codex-cli:99', JSON.stringify({ ns: host.ns, token: 99, previousModels: ['z'], started: 100 }))
  const originalDescribe = host.describe.bind(host)
  let calls = 0
  host.describe = async () => { calls += 1; if (calls === 2) return { ok: false, error: { code: 'gateway/internal' } }; return originalDescribe() }
  const failed = await refresh.recover()
  check(failed?.selection === 'restore-failed' && failed.recoveryRequired === true && failed.previousModels?.join() === 'z' && storage.map.size === 1,
    'recover read failure after finding marker returns recoveryRequired with original models', { failed, markers: storage.map.size })
  host.describe = originalDescribe
  const ok = await refresh.recover()
  check(ok?.selection === 'restored' && ok.recoveryRequired !== true && host.value.models.join() === 'z' && storage.map.size === 0,
    'subsequent recover with readable snapshot restores and clears the obligation', { ok })
  controller.dispose()
}
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true } } })
  host.value.models = []; host.value.refreshToken = 99; host.revision += 1; host.modelsOrigin = 'explicit'; controller.acceptExternal(host.snapshot())
  storage.setItem('dsh-codexcli-refresh:llm-codex-cli:99', JSON.stringify({ ns: host.ns, token: 99, previousModels: ['z'], started: 100 }))
  host.describe = async () => ({ ok: false, error: { code: 'gateway/internal' } })
  const failed = await refresh.recover()
  check(failed?.recoveryRequired === true && failed.previousModels?.join() === 'z' && storage.map.size === 1,
    'recover first describe failure still uses cached token marker evidence to keep the lock', { failed })
  controller.dispose()
}
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true } } })
  host.value.models = []; host.value.refreshToken = 99; host.revision += 1; host.modelsOrigin = 'explicit'; controller.acceptExternal(host.snapshot())
  storage.setItem('dsh-codexcli-refresh:llm-codex-cli:99', JSON.stringify({ ns: host.ns, token: 99, previousModels: ['z'], started: 100 }))
  const originalDescribe = host.describe.bind(host)
  let calls = 0
  host.describe = async () => { calls += 1; if (calls === 2) return { ok: false, error: { code: 'gateway/internal' } }; return originalDescribe() }
  const failed = await refresh.refresh()
  check(failed.selection === 'restore-failed' && failed.recoveryRequired === true && failed.previousModels?.join() === 'z' && storage.map.size === 1 && host.value.models.length === 0,
    'refresh recovery path read failure keeps recoveryRequired and marker instead of reporting not-applied', { failed, markers: storage.map.size })
  controller.dispose()
}
// R5-01: readonly startup still identifies the matching marker and keeps recoveryRequired.
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true } } })
  host.writable = false
  host.value.models = []; host.value.refreshToken = 99; host.revision += 1; host.modelsOrigin = 'explicit'
  controller.acceptExternal(host.snapshot())
  storage.setItem('dsh-codexcli-refresh:llm-codex-cli:99', JSON.stringify({ ns: host.ns, token: 99, previousModels: ['z'], started: 100 }))
  const pending = await refresh.recover()
  check(pending?.selection === 'pending-verification' && pending.recoveryRequired === true && pending.previousModels?.join() === 'z' && host.ops.length === 0 && storage.map.size === 1,
    'readonly recovery still reports recoveryRequired with original models and performs no write', { pending })
  host.writable = true
  host.revision += 1
  controller.acceptExternal(host.snapshot())
  const restored = await refresh.recover()
  check(restored?.selection === 'restored' && restored.recoveryRequired !== true && host.value.models.join() === 'z' && storage.map.size === 0,
    'recovery after regaining writability restores and clears the marker', { restored })
  controller.dispose()
}
// S3-01: legacy v0.2.2 markers, including All-mode empty arrays and stale tokens.
{
  const legacyKey = 'dsh-codexcli.pending.llm-codex-cli'
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true, models: ['a', 'b'] } } })
  host.value.models = []; host.value.refreshToken = 42.5; host.revision += 1; host.modelsOrigin = 'unset'
  controller.acceptExternal(host.snapshot())
  storage.setItem(legacyKey, JSON.stringify({ models: [], token: 42.5 }))
  const outcome = await refresh.recover()
  check(outcome?.selection === 'confirmed-original' && outcome.catalogue === 'not-read' && host.ops.length === 0 && storage.getItem(legacyKey) === null,
    'legacy All-mode empty-array marker is verified, confirms All and removes the legacy key', { outcome })
  controller.dispose()
}
{
  const legacyKey = 'dsh-codexcli.pending.llm-codex-cli'
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true, models: ['a', 'b'] } } })
  host.value.models = ['a', 'b']; host.value.refreshToken = 42.5; host.revision += 1; host.modelsOrigin = 'explicit'
  controller.acceptExternal(host.snapshot())
  storage.setItem(legacyKey, JSON.stringify({ models: ['a'], token: 32.5 }))
  const recovered = await refresh.recover()
  check(recovered === undefined && host.ops.length === 0 && storage.getItem(legacyKey) !== null,
    'valid legacy marker for another token is not a current recovery obligation', { recovered })
  const refreshed = await refresh.refresh()
  check(refreshed.selection === 'restored' && host.value.models.join() === 'a,b' && host.ops.length === 2,
    'normal refresh is not blocked by a stale valid legacy marker', { refreshed })
  controller.dispose()
}
{
  const legacyKey = 'dsh-codexcli.pending.llm-codex-cli'
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true } } })
  host.value.models = []; host.value.refreshToken = 42.5; host.revision += 1; host.modelsOrigin = 'unset'
  controller.acceptExternal(host.snapshot())
  storage.setItem(legacyKey, JSON.stringify({ models: 'bad', token: 42.5 }))
  const outcome = await refresh.recover()
  check(outcome?.selection === 'pending-verification' && outcome.recoveryRequired === true && storage.getItem(legacyKey) !== null,
    'corrupt legacy marker remains conservative and keeps recoveryRequired', { outcome })
  controller.dispose()
}
// S4-02: completed recovery marker cannot regain write eligibility when removeItem fails.
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true, models: ['a', 'b'] } } })
  storage.removeItem = () => { throw new Error('remove denied') }
  const outcome = await refresh.refresh()
  const tombstone = storage.map.get('dsh-codexcli-refresh:llm-codex-cli:42')
  check(outcome.selection === 'restored' && host.value.models.join() === 'a,b' && tombstone !== undefined && JSON.parse(tombstone).completed === true,
    'failed marker removal writes a completed tombstone instead of leaving a recoverable marker', { outcome, tombstone })
  // User explicitly switches to All; Host keeps the same refresh token 42.
  host.value.models = []; host.modelsOrigin = 'explicit'; host.revision += 1
  const nextController = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a', 'b'] }); await nextController.start()
  const next = new SettingsRefreshCoordinator(nextController, storage, { async read() { return { ok: true, models: ['a', 'b'] } } }, { ns: host.ns, createToken: () => 99 })
  const recovered = await next.recover()
  check(recovered === undefined && host.value.models.length === 0 && host.ops.length === 2,
    'a completed tombstone is not a recovery obligation for a later explicit All selection', { recovered, models: host.value.models })
  controller.dispose(); nextController.dispose()
}
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true, models: ['a', 'b'] } } })
  storage.removeItem = () => { throw new Error('remove denied') }
  let allowSet = true
  const originalSet = storage.setItem.bind(storage)
  storage.setItem = (key, value) => { if (!allowSet) throw new Error('set denied'); return originalSet(key, value) }
  const originalMutate = host.mutate.bind(host)
  host.mutate = async (ns, ops, expected) => {
    const reply = await originalMutate(ns, ops, expected)
    if (ops.some(op => op.path[0] === 'models' && Array.isArray(op.value) && op.value.length > 0)) allowSet = false
    return reply
  }
  const outcome = await refresh.refresh()
  check(outcome.selection === 'restored' && host.value.models.join() === 'a,b' && storage.map.size === 1,
    'when both removal and tombstone write fail the marker file remains but recovery succeeded', { outcome, markers: storage.map.size })
  host.value.models = []; host.modelsOrigin = 'explicit'; host.revision += 1
  const recovered = await refresh.recover()
  check(recovered === undefined && host.value.models.length === 0,
    'in-memory completed set prevents the same coordinator from restoring a stale marker over explicit All', { recovered, models: host.value.models })
  controller.dispose()
}
// S4-03: storage.setItem failure before lift must not manufacture a recovery obligation even if later describes fail.
{
  const { host, controller, storage } = await make({ async read() { return { ok: true } } })
  storage.setItem = () => { throw new Error('set denied') }
  const originalDescribe = host.describe.bind(host)
  let describes = 0
  host.describe = async () => { describes += 1; return describes === 1 ? originalDescribe() : { ok: false, error: { code: 'gateway/internal' } } }
  const refresh = new SettingsRefreshCoordinator(controller, storage, { async read() { return { ok: true } } }, { ns: host.ns, createToken: () => 42 })
  const outcome = await refresh.refresh()
  check(outcome.selection === 'not-applied' && outcome.recoveryRequired !== true && host.ops.length === 0 && storage.map.size === 0,
    'failed marker persistence before lift reports not-applied with no recovery obligation', { outcome, ops: host.ops.length, markers: storage.map.size })
  controller.dispose()
}
// S4-02a: when removeItem and tombstone setItem both fail, invalidation stays pending until storage recovers.
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true, models: ['a', 'b'] } } })
  storage.removeItem = () => { throw new Error('remove denied') }
  let failSet = false
  const originalSet = storage.setItem.bind(storage)
  storage.setItem = (key, value) => { if (failSet && key.startsWith('dsh-codexcli-refresh:')) throw new Error('set denied'); return originalSet(key, value) }
  const originalMutate = host.mutate.bind(host)
  host.mutate = async (ns, ops, expected) => {
    const reply = await originalMutate(ns, ops, expected)
    if (ops.some(op => op.path[0] === 'models' && Array.isArray(op.value) && op.value.length > 0)) failSet = true
    return reply
  }
  const outcome = await refresh.refresh()
  check(outcome.selection === 'restored' && refresh.hasPendingInvalidation() === true && refresh.retryPendingInvalidation() === false && storage.map.size === 1,
    'both failed invalidation writes leave a pending invalidation state instead of silently succeeding', { outcome, pending: refresh.hasPendingInvalidation() })
  failSet = false
  storage.removeItem = (key) => { storage.map.delete(key) }
  check(refresh.retryPendingInvalidation() === true && storage.map.size === 0, 'retryPendingInvalidation clears the marker once storage recovers')
  controller.dispose()
}
// S4-02b: a completed legacy tombstone for an old token must not lock a newer token.
{
  const legacyKey = 'dsh-codexcli.pending.llm-codex-cli'
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true } } })
  host.value.models = []; host.value.refreshToken = 42.5; host.revision += 1; host.modelsOrigin = 'explicit'
  controller.acceptExternal(host.snapshot())
  storage.removeItem = () => { throw new Error('remove denied') }
  storage.setItem(legacyKey, JSON.stringify({ models: ['a'], token: 42.5 }))
  const outcome = await refresh.recover()
  const tombstone = JSON.parse(storage.getItem(legacyKey))
  check(outcome?.selection === 'restored' && host.value.models.join() === 'a' && tombstone.completed === true,
    'legacy recovery with failed removal leaves a completed tombstone', { outcome, tombstone })
  host.value.models = ['a', 'b']; host.value.refreshToken = 43; host.modelsOrigin = 'explicit'; host.revision += 1
  const nextController = new SettingsController(host, { ns: host.ns }); await nextController.start()
  const next = new SettingsRefreshCoordinator(nextController, storage, { async read() { return { ok: true } } }, { ns: host.ns, createToken: () => 99 })
  const recovered = await next.recover()
  check(recovered === undefined && host.value.models.join() === 'a,b' && host.ops.length === 1,
    'completed legacy tombstone is not an obligation after the Host token changes', { recovered, models: host.value.models })
  controller.dispose(); nextController.dispose()
}
// S4-07: a healthy historical token with no marker is not an obligation when the lock request fails.
{
  const { host, controller, storage } = await make({ async read() { return { ok: true } } })
  host.value.models = ['a', 'b']; host.value.refreshToken = 99; host.revision += 1; host.modelsOrigin = 'explicit'
  controller.acceptExternal(host.snapshot())
  const failingLock = { async acquire() { throw new Error('lock denied') } }
  const refresh = new SettingsRefreshCoordinator(controller, storage, { async read() { return { ok: true } } }, { ns: host.ns, lock: failingLock, requireLock: true })
  const recovered = await refresh.recover()
  check(recovered === undefined && host.ops.length === 0 && storage.map.size === 0,
    'lock failure with a positive historical token but no local marker returns no recovery obligation', { recovered })
  controller.dispose()
}
// S4-05: explicit All safety checks shared storage for a leftover marker for the current token.
{
  const { host, controller, storage, refresh } = await make({ async read() { return { ok: true } } })
  const key = 'dsh-codexcli-refresh:llm-codex-cli:42'
  storage.setItem(key, JSON.stringify({ ns: host.ns, token: 42, previousModels: ['a', 'b'], started: 100 }))
  check(refresh.ensureExplicitAllSafe(42) === true && storage.getItem(key) === null, 'explicit All safety invalidates a leftover matching marker before writing')
  storage.setItem(key, JSON.stringify({ ns: host.ns, token: 42, previousModels: ['a', 'b'], started: 100 }))
  const originalRemove = storage.removeItem.bind(storage)
  storage.removeItem = () => { throw new Error('remove denied') }
  let failSet = true
  const originalSet = storage.setItem.bind(storage)
  storage.setItem = (k, v) => { if (failSet && k.startsWith('dsh-codexcli-refresh:')) throw new Error('set denied'); return originalSet(k, v) }
  check(refresh.ensureExplicitAllSafe(42) === false && refresh.hasPendingInvalidation() === true,
    'explicit All safety refuses when neither removal nor tombstone can be persisted')
  failSet = false
  storage.removeItem = originalRemove
  check(refresh.ensureExplicitAllSafe(42) === true && refresh.hasPendingInvalidation() === false && storage.map.size === 0,
    'explicit All safety succeeds once tombstone persistence recovers')
  controller.dispose()
}
console.log(failed ? `\n${failed} FAILED` : '\nALL PASS'); process.exitCode = failed ? 1 : 0
