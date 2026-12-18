#!/usr/bin/env node
// Controlled-Promise event/ACK ordering probes for SettingsController.
import { SettingsController } from '../../lib/settings-controller.js'
let failed = 0
const check = (ok, label, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`); if (!ok) failed += 1 }
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
const until = async predicate => { for (let i = 0; i < 50; i += 1) { if (predicate()) return true; await tick() } return false }
class EventHost {
  constructor() { this.ns = 'llm-codex-cli'; this.revision = 1; this.writable = true; this.value = { injectThirdPartyProfile: false, models: [], codexBin: '/old' }; this.held = []; this.calls = [] }
  snapshot() { return { ns: this.ns, revision: this.revision, writable: this.writable, value: structuredClone(this.value) } }
  async describe() { return { ok: true, value: this.snapshot() } }
  mutate(ns, ops, expected) { this.calls.push({ ops: structuredClone(ops), expected }); return new Promise(resolve => this.held.push({ ops, expected, resolve })) }
  apply(entry) { if (entry.expected !== this.revision) return { ok: false, error: { code: 'settings/conflict' } }; for (const op of entry.ops) { const key = op.path[0]; if (op.op === 'set') this.value[key] = structuredClone(op.value); else delete this.value[key] } this.revision += 1; return { ok: true, value: this.snapshot() } }
  async commit(entry, notify) { const reply = this.apply(entry); if (notify) notify(this.snapshot()); entry.resolve(reply) }
  external(mutator) { mutator(this.value); this.revision += 1 }
}
const make = async () => { const host = new EventHost(); const controller = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a', 'b', 'c'] }); await controller.start(); return { host, controller } }
// Own Profile event before ACK must preserve queued OFF.
{
  const { host, controller } = await make()
  controller.setProfile(true); controller.setProfile(false)
  await until(() => host.held.length === 1)
  await host.commit(host.held.shift(), snap => controller.acceptExternal(snap))
  await until(() => host.held.length === 1)
  await host.commit(host.held.shift())
  check(host.calls.length === 2 && host.value.injectThirdPartyProfile === false && controller.getState().errors.profile === undefined, 'own Profile ON event before ACK preserves queued OFF', { value: host.value.injectThirdPartyProfile })
  controller.dispose()
}
// Unchanged snapshot cannot collapse final target that happens to equal current value.
{
  const { host, controller } = await make()
  controller.setProfile(true); controller.setProfile(false)
  await until(() => host.held.length === 1)
  controller.acceptExternal(host.snapshot())
  await host.commit(host.held.shift())
  await until(() => host.held.length === 1)
  check(host.value.injectThirdPartyProfile === true, 'first ON committed, OFF still queued after unchanged snapshot')
  await host.commit(host.held.shift())
  check(host.value.injectThirdPartyProfile === false, 'queued OFF survives unchanged same-revision snapshot')
  controller.dispose()
}
// CLI single own event before ACK is confirmation evidence, not external conflict.
{
  const { host, controller } = await make()
  controller.editCli('/A'); controller.commitCli(); await until(() => host.held.length === 1)
  const entry = host.held.shift(); const reply = host.apply(entry); controller.acceptExternal(reply.value); entry.resolve(reply)
  await until(() => !controller.getState().busy)
  check(host.value.codexBin === '/A' && controller.getState().errors.cli === undefined && controller.getState().cliDraft === undefined, 'single CLI own event before ACK confirms without external conflict')
  controller.dispose()
}
// A own event before ACK + submit B while ACK still held.
{
  const { host, controller } = await make()
  controller.editCli('/A'); controller.commitCli(); await until(() => host.held.length === 1)
  const a = host.held.shift(); const ar = host.apply(a); controller.acceptExternal(ar.value)
  controller.editCli('/B'); controller.commitCli()
  check(controller.getState().errors.cli === undefined && controller.getState().cliDraft === '/B', 'B submitted between own A event and A ACK keeps draft and no conflict')
  a.resolve(ar)
  await until(() => host.held.length === 1)
  const b = host.held.shift(); await host.commit(b)
  await until(() => !controller.getState().busy)
  check(host.value.codexBin === '/B' && controller.getState().cliDraft === undefined && controller.getState().errors.cli === undefined, 'A event then B submit before ACK writes A then B exactly once each', { value: host.value.codexBin })
  controller.dispose()
}
// Old writable ACK cannot roll back a newer readonly snapshot or restore permission.
{
  const { host, controller } = await make()
  controller.setProfile(true); await until(() => host.held.length === 1)
  const entry = host.held.shift(); const reply = host.apply(entry)
  host.writable = false; host.revision += 1; const readonly = host.snapshot(); controller.acceptExternal(readonly)
  entry.resolve(reply); await tick(); await tick()
  const s = controller.getState().snapshot
  check(s.revision === readonly.revision && s.writable === false && controller.getState().snapshot.writable === false, 'late success ACK cannot roll back readonly revision or permission', { snapshot: s })
  controller.dispose()
}
// Readonly external change invalidates stale retry; restoring writable does not revive it.
{
  const host = new EventHost(); let calls = 0; let mode = 'reject'
  host.mutate = function (ns, ops, expected) { calls += 1; if (mode === 'reject') return Promise.resolve({ ok: false, error: { code: 'settings/rejected' } }); return Promise.resolve(this.apply({ ops, expected })) }
  const controller = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a', 'b', 'c'] }); await controller.start()
  controller.toggleModel('a'); await until(() => !controller.getState().busy)
  const had = controller.getState().retry.models
  host.external(v => { v.models = ['a'] }); host.writable = false; controller.acceptExternal(host.snapshot())
  host.writable = true; host.revision += 1; controller.acceptExternal(host.snapshot()); mode = 'ok'; const before = calls
  controller.retry('models'); await tick(); await tick()
  check(Array.isArray(had) && had.length === 2 && calls === before && controller.getState().retry.models === undefined && controller.getState().snapshot.value.models?.[0] === 'a', 'readonly external model change clears stale retry and cannot overwrite after writable returns', { had, calls, final: controller.getState().snapshot.value.models })
  controller.dispose()
}
// Exclusive refresh-style task drains ordinary writes, excludes new field writes, then releases them in order.
{
  const { host, controller } = await make()
  controller.setProfile(true); await until(() => host.held.length === 1)
  let exclusiveStarted = false; let exclusiveValue
  const exclusive = controller.withExclusive(async io => {
    exclusiveStarted = true
    const before = await io.describe()
    const reply = await io.mutate([{ op: 'set', path: ['models'], value: [] }, { op: 'set', path: ['refreshToken'], value: 42 }], before.revision)
    exclusiveValue = reply.ok ? reply.value.value.refreshToken : reply.error
    return before.revision
  })
  await tick(); const beforeRelease = exclusiveStarted
  const profile = host.held.shift(); await host.commit(profile)
  await until(() => host.held.length === 1)
  const heldDuringExclusive = exclusiveStarted
  controller.setProfile(false) // queued behind exclusive; must not reach Host yet
  await tick(); await tick()
  const callsWhileHeld = host.calls.length
  const refresh = host.held.shift(); await host.commit(refresh)
  await exclusive
  await until(() => host.held.length === 1)
  const queued = host.held.shift(); await host.commit(queued)
  await until(() => !controller.getState().busy)
  check(beforeRelease === false && heldDuringExclusive === true && callsWhileHeld === 2 && host.calls.length === 3 && exclusiveValue === 42 && host.value.injectThirdPartyProfile === false,
    'exclusive refresh task waits for in-flight write, blocks new field writes, then drains them after release')
  controller.dispose()
}
// Exclusive ACK that became stale after readonly external event is rejected by the same snapshot admission.
{
  const { host, controller } = await make()
  const task = controller.withExclusive(async io => {
    const before = await io.describe()
    const reply = await io.mutate([{ op: 'set', path: ['models'], value: [] }, { op: 'set', path: ['refreshToken'], value: 42 }], before.revision)
    return reply
  })
  await until(() => host.held.length === 1)
  const entry = host.held.shift(); const reply = host.apply(entry)
  host.writable = false; host.revision += 1; controller.acceptExternal(host.snapshot())
  entry.resolve(reply)
  const result = await task
  check(result.ok === false && result.error?.code === 'settings/stale-response' && controller.getState().snapshot.writable === false,
    'exclusive ACK cannot bypass readonly/revision admission')
  controller.dispose()
}
// E-01: exclusive mutation is bound to the revision used by its decision.
{
  const { host, controller } = await make()
  const result = await controller.withExclusive(async io => {
    const decision = await io.describe()
    host.external(v => { v.models = ['foreign']; v.refreshToken = 43 })
    controller.acceptExternal(host.snapshot())
    const before = host.calls.length
    const reply = await io.mutate([{ op: 'set', path: ['models'], value: ['mine'] }], decision.revision)
    return { reply, calls: host.calls.length - before }
  })
  check(result.reply.ok === false && result.reply.error?.code === 'settings/conflict' && result.calls === 0 && host.value.models.join() === 'foreign',
    'exclusive restore decision cannot switch from its expectedRevision to a newer external revision')
  controller.dispose()
}
// E-02: expired lease and concurrent IO cannot escape exclusivity.
{
  const { host, controller } = await make()
  let expired
  await controller.withExclusive(async io => { expired = io })
  const before = host.calls.length
  const stale = await expired.mutate([{ op: 'set', path: ['models'], value: [] }], controller.getState().snapshot.revision)
  check(stale.ok === false && host.calls.length === before, 'exclusive lease is invalid immediately after its task ends')
  const concurrent = controller.withExclusive(async io => {
    const rev = (await io.describe()).revision
    return Promise.all([
      io.mutate([{ op: 'set', path: ['injectThirdPartyProfile'], value: true }], rev),
      io.mutate([{ op: 'set', path: ['models'], value: [] }], rev),
    ])
  })
  await until(() => host.held.length === 1)
  const inFlightAfterStart = host.calls.length - before
  const held = host.held.shift(); await host.commit(held)
  const replies = await concurrent
  check(inFlightAfterStart === 1 && replies.some(reply => reply.ok === false && reply.error?.code?.includes('exclusive-io')),
    'one lease permits only one in-flight IO; concurrent call is rejected before Host')
  controller.dispose()
}
// E-03: readonly snapshot seen by exclusive describe clears ordinary queued intent permanently.
{
  const { host, controller } = await make()
  const beforeCalls = host.calls.length
  await controller.withExclusive(async io => {
    await io.describe()
    controller.setProfile(true)
    host.writable = false; host.revision += 1
    await io.describe()
  })
  host.writable = true; host.revision += 1; controller.acceptExternal(host.snapshot())
  await tick(); await tick()
  check(controller.getState().pending.profile === undefined && controller.getState().optimistic.profile === undefined
    && host.calls.length === beforeCalls, 'exclusive readonly observation cancels pending queue; permission recovery does not resurrect it')
  controller.dispose()
}
// E-02 draining: task rejection still waits for an issued IO before releasing the lock.
{
  const { host, controller } = await make()
  const before = host.calls.length
  let rejected
  const exclusive = controller.withExclusive(async io => {
    controller.setProfile(true)
    const rev = (await io.describe()).revision
    const first = io.mutate([{ op: 'set', path: ['models'], value: [] }], rev)
    first.catch(() => {})
    await io.describe() // concurrent IO rejects and rejects this task
    await first
  }).catch(error => { rejected = error })
  await until(() => host.held.length === 1)
  const first = host.held.shift()
  check(rejected === undefined && host.calls.length - before === 1, 'task error is held while issued exclusive IO is still pending; profile waits')
  await host.commit(first)
  await exclusive
  await until(() => host.held.length === 1)
  const profile = host.held.shift(); await host.commit(profile)
  await until(() => !controller.getState().busy)
  check(rejected instanceof Error && host.calls.length - before === 2 && host.value.injectThirdPartyProfile === true,
    'issued ACK is accepted in draining, then lease releases and queued profile runs once')
  controller.dispose()
}
// E-02 draining: promise-chain continuation cannot start a second Host write after task returns.
{
  const { host, controller } = await make()
  const before = host.calls.length
  await controller.withExclusive(async io => {
    controller.setProfile(true)
    const rev = (await io.describe()).revision
    void io.describe().then(() => io.mutate([{ op: 'set', path: ['models'], value: [] }], rev))
  })
  await until(() => host.held.length === 1)
  const profile = host.held.shift(); await host.commit(profile)
  await until(() => !controller.getState().busy)
  check(host.calls.length - before === 1 && host.value.injectThirdPartyProfile === true,
    'async .then continuation is rejected during draining and cannot escape exclusive lock')
  controller.dispose()
}
// Fair barrier: ordinary intents submitted after an exclusive request stay behind it.
{
  const { host, controller } = await make()
  const before = host.calls.length
  const exclusive = controller.withExclusive(async io => {
    const rev = (await io.describe()).revision
    return io.mutate([{ op: 'set', path: ['models'], value: [] }, { op: 'set', path: ['refreshToken'], value: 42 }], rev)
  })
  controller.setProfile(true); controller.setProfile(false); controller.setProfile(true); controller.setProfile(false); controller.setProfile(true); controller.setProfile(false)
  await until(() => host.held.length === 1)
  check(host.calls.length - before === 1 && host.calls.at(-1).ops.some(op => op.path[0] === 'refreshToken'),
    'later ordinary intents do not leapfrog an earlier exclusive request')
  const lift = host.held.shift(); await host.commit(lift); await exclusive
  await until(() => host.held.length === 1)
  const profile = host.held.shift(); await host.commit(profile)
  for (let index = 0; index < 5; index += 1) {
    await until(() => host.held.length === 1)
    await host.commit(host.held.shift())
  }
  await until(() => !controller.getState().busy)
  check(host.calls.length - before === 7 && host.value.injectThirdPartyProfile === false,
    'all six queued ordinary writes drain after exclusive release with final visible intent', { calls: host.calls.length - before, value: host.value.injectThirdPartyProfile, pending: controller.getState().pending })
  controller.dispose()
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed ? 1 : 0
