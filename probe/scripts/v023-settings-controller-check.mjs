#!/usr/bin/env node
// Offline red/green contract for the pure v0.2.3 instant-settings controller.
import { SettingsController, cliRestoreKind } from '../../lib/settings-controller.js'
let failed = 0
const check = (ok, label, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`); if (!ok) failed += 1 }
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
class Host {
  constructor() { this.ns = 'llm-codex-cli'; this.revision = 1; this.writable = true; this.value = { injectThirdPartyProfile: false, models: [], codexBin: '/old' }; this.status = 'ok'; this.queue = []; this.waiters = []; this.maxInFlight = 0; this.inFlight = 0; this.calls = []; this.auto = true; this.hold = [] }
  snapshot() { return { ns: this.ns, revision: this.revision, writable: this.writable, value: structuredClone(this.value) } }
  async describe() { return { ok: true, value: this.snapshot() } }
  async mutate(ns, ops, expected) {
    this.calls.push({ ops: structuredClone(ops), expected })
    this.inFlight += 1; this.maxInFlight = Math.max(this.maxInFlight, this.inFlight)
    if (!this.auto) await new Promise(r => this.hold.push(r))
    else await Promise.resolve()
    this.inFlight -= 1
    if (this.status === 'reject') return { ok: false, error: { code: 'settings/rejected', message: 'no' } }
    if (this.status === 'lost') { this.apply(ops); return Promise.reject(Object.assign(new Error('lost'), { code: 'transport/unknown' })) }
    if (expected !== this.revision) return { ok: false, error: { code: 'settings/conflict' } }
    this.apply(ops); return { ok: true, value: this.snapshot() }
  }
  apply(ops) { for (const op of ops) { const k = op.path[0]; if (op.op === 'set') this.value[k] = structuredClone(op.value); else delete this.value[k] } this.revision += 1 }
  external(mutator) { mutator(this.value); this.revision += 1 }
  release() { const r = this.hold.shift(); r?.() }
}
const waitFor = async (predicate, ms = 500) => { const end = Date.now() + ms; while (Date.now() < end) { if (predicate()) return true; await new Promise(r => setTimeout(r, 5)) } return false }
const host = new Host(); const catalog = ['gpt-a', 'gpt-b', 'gpt-c']
const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => catalog })
await ctl.start()
check(ctl.getState().status === 'ready' && ctl.getState().snapshot?.revision === 1, 'starts from confirmed Host snapshot')
// Serial queue and one commit per valid intent.
host.auto = false
ctl.setProfile(true); ctl.toggleModel('gpt-a')
await waitFor(() => host.calls.length === 1)
check(host.maxInFlight === 1 && host.calls.length === 1, 'profile write starts and model intent waits behind it', { calls: host.calls.length })
host.release(); await waitFor(() => host.calls.length === 2); host.release(); await waitFor(() => !ctl.getState().busy)
check(host.maxInFlight === 1 && host.value.injectThirdPartyProfile === true && host.value.models.join() === 'gpt-b,gpt-c', 'strictly one in-flight write; model removal materializes explicit set')
// All->off two; first rejected cancels dependent second and restores confirmed.
host.auto = true; host.external(v => { v.models = [] }); ctl.acceptExternal(host.snapshot()); await waitFor(() => !ctl.getState().busy && host.value.models.length === 0)
const rev = host.revision; host.auto = false; host.status = 'reject'
const beforeRejectedModels = host.calls.length
ctl.toggleModel('gpt-a'); ctl.toggleModel('gpt-b')
await waitFor(() => host.calls.length > beforeRejectedModels)
host.release()
await waitFor(() => !ctl.getState().busy)
check(host.value.models.length === 0 && host.revision === rev && ctl.getState().errors.models?.code === 'dependent-cancelled' && host.calls.length === beforeRejectedModels + 1, 'rejected model predecessor cancels dependent full-set intent', { calls: host.calls.slice(beforeRejectedModels), error: ctl.getState().errors.models })
// Stale retry disappears when external same-field changed.
host.status = 'ok'; host.auto = true; ctl.acceptExternal(host.snapshot())
host.status = 'reject'; host.auto = true; ctl.toggleModel('gpt-a'); await waitFor(() => !ctl.getState().busy && !!ctl.getState().errors.models)
host.external(v => { v.models = ['gpt-b'] }); ctl.acceptExternal(host.snapshot())
check(ctl.getState().errors.models === undefined && !Object.hasOwn(ctl.getState().snapshot?.value ?? {}, 'never'), 'external same-field update clears stale retry/error')
host.status = 'ok'
// CLI uncommitted draft cannot overwrite external edit.
ctl.editCli('/draft'); host.external(v => { v.codexBin = '/remote' }); ctl.acceptExternal(host.snapshot()); ctl.commitCli()
check(host.value.codexBin === '/remote' && ctl.getState().errors.cli?.code === 'external-edit', 'unsubmitted CLI draft conflicts with external path')
// CLI A confirms while B is only a draft: keep B and advance baseline.
host.auto = false; host.calls.length = 0
ctl.editCli('/A'); ctl.commitCli(); await waitFor(() => host.calls.length === 1)
ctl.editCli('/B'); host.release(); await waitFor(() => host.value.codexBin === '/A'); await waitFor(() => !ctl.getState().busy)
check(ctl.getState().cliDraft === '/B', 'CLI confirmed A keeps newer unsubmitted draft B')
ctl.commitCli(); await waitFor(() => host.calls.length === 2); host.release(); await waitFor(() => !ctl.getState().busy)
check(host.value.codexBin === '/B' && ctl.getState().cliDraft === undefined, 'B baseline advanced to A and commits exactly once')
// Lost receipt: Host committed, re-read converges without duplicate.
host.auto = true; host.status = 'lost'; host.calls.length = 0
ctl.setProfile(false); await waitFor(() => host.value.injectThirdPartyProfile === false && !ctl.getState().busy)
check(host.calls.length === 1 && ctl.getState().errors.profile === undefined, 'unknown receipt reconciles by re-read without blind replay', { calls: host.calls.length })
// Readonly blocks direct intents and dispose cancels timers/results.
host.status = 'ok'; host.writable = false; ctl.acceptExternal(host.snapshot()); const rr = host.revision; const calls = host.calls.length
ctl.setProfile(true); ctl.retry('profile'); await new Promise(r => setTimeout(r, 20))
check(host.revision === rr && host.calls.length === calls, 'readonly blocks direct set/retry without Host calls')
ctl.dispose(); check(ctl.getState().busy === false, 'dispose exposes no active writer')

// --- S1 simplified per-model semantics (no All/Custom UI) -------------------
class ModelHost {
  constructor(models = []) {
    this.ns = 'llm-codex-cli'; this.revision = 1; this.writable = true
    this.value = { models: [...models], injectThirdPartyProfile: false, codexBin: '/old' }
    this.calls = []; this.reject = false; this.conflictOnce = false
  }
  snapshot() { return { ns: this.ns, revision: this.revision, writable: this.writable, value: structuredClone(this.value) } }
  async describe() { return { ok: true, value: this.snapshot() } }
  async mutate(ns, ops, expected) {
    this.calls.push({ ops: structuredClone(ops), expected })
    await Promise.resolve()
    if (this.reject) return { ok: false, error: { code: 'settings/rejected' } }
    if (this.conflictOnce) { this.conflictOnce = false; this.revision += 1; return { ok: false, error: { code: 'settings/conflict' } } }
    if (expected !== this.revision) return { ok: false, error: { code: 'settings/conflict' } }
    for (const op of ops) {
      const key = op.path[0]
      if (op.op === 'set') this.value[key] = structuredClone(op.value); else delete this.value[key]
    }
    this.revision += 1
    return { ok: true, value: this.snapshot() }
  }
  external(mutator) { mutator(this.value); this.revision += 1 }
}
async function modelCtl(models, info, validate) {
  const host = new ModelHost(models)
  const state = { host, info, validations: [], validate }
  const controller = new SettingsController(host, {
    ns: host.ns,
    getCatalogInfo: () => ({ ...state.info, ids: [...state.info.ids] }),
    validateModels: (snapshot, target, baseline, proof) => {
      state.validations.push({ revision: snapshot.revision, target: [...target], baseline: structuredClone(baseline), proof: structuredClone(proof) })
      return state.validate ? state.validate(snapshot, target, baseline, proof, state) : true
    },
  })
  await controller.start()
  return { host, state, controller }
}
const settleModel = async controller => { await waitFor(() => !controller.getState().busy); await new Promise(r => setTimeout(r, 10)) }
const proofValidator = (snapshot, target, baseline, proof, state) => {
  if (proof === undefined) return true
  return proof.contextKey === state.info.contextKey && proof.generation === state.info.generation && state.info.full === true
}
{
  // A1: complete [] -> off B writes [A,C], no proof.
  const { host, state, controller } = await modelCtl([], { ids: ['a', 'b', 'c'], full: true, contextKey: 'ctx', generation: 7 })
  controller.toggleModel('b'); await settleModel(controller)
  check(host.value.models.join() === 'a,c' && host.calls.length === 1 && state.validations[0]?.proof?.action === 'disable'
    && state.validations[0]?.proof?.id === 'b' && JSON.stringify(state.validations[0]?.proof?.baseline) === '[]'
    && state.validations[0]?.proof?.contextKey === 'ctx' && state.validations[0]?.proof?.generation === 7,
    'A1 complete [] off B writes [a,c] with disable proof (id/context/generation)', { models: host.value.models, proof: state.validations[0]?.proof })
  controller.dispose()
}
{
  // A2: complete [A,C] -> on B normalizes to [] with an enable proof.
  const { host, state, controller } = await modelCtl(['a', 'c'], { ids: ['a', 'b', 'c'], full: true, contextKey: 'ctx', generation: 7 }, proofValidator)
  controller.toggleModel('b'); await settleModel(controller)
  const proof = state.validations[0]?.proof
  check(host.value.models.length === 0 && host.calls.length === 1 && proof?.action === 'enable' && proof?.id === 'b'
    && JSON.stringify(proof?.baseline) === '["a","c"]' && proof?.contextKey === 'ctx' && proof?.generation === 7,
    'A2 complete [a,c] on B writes [] with enable id/baseline/context/generation proof', { models: host.value.models, proof })
  controller.dispose()
}
{
  // A3: partial evidence never authorizes normalization.
  const { host, state, controller } = await modelCtl(['a', 'b'], { ids: ['a', 'b'], full: false, contextKey: 'ctx', generation: 8 }, proofValidator)
  controller.toggleModel('b'); await settleModel(controller)
  controller.toggleModel('b'); await settleModel(controller)
  check(host.value.models.join() === 'a,b' && host.calls.length === 2 && state.validations.every(v => v.proof === undefined),
    'A3 partial catalogue off/on B stays explicit [a,b], never guesses []', { models: host.value.models, proofs: state.validations.map(v => v.proof) })
  controller.dispose()
}
{
  // A4: obsolete id outside the complete catalogue blocks normalization.
  const { host, state, controller } = await modelCtl(['a', 'b', 'obsolete'], { ids: ['a', 'b', 'c'], full: true, contextKey: 'ctx', generation: 9 }, proofValidator)
  controller.toggleModel('c'); await settleModel(controller)
  check(host.value.models.join() === 'a,b,obsolete,c' && state.validations[0]?.proof === undefined,
    'A4 enabling the last missing model keeps obsolete explicit id and does not normalize', { models: host.value.models })
  controller.dispose()
}
{
  // A5: [A, obsolete] protects A as the last confirmed-available model; obsolete can be removed.
  const { host, controller } = await modelCtl(['a', 'obsolete'], { ids: ['a', 'b', 'c'], full: true, contextKey: 'ctx', generation: 10 })
  controller.toggleModel('a'); await settleModel(controller)
  check(host.calls.length === 0 && host.value.models.join() === 'a,obsolete' && controller.getState().errors.models?.code === 'last-model',
    'A5 turning off A in [a,obsolete] is rejected with zero writes (A is last confirmed available)', { calls: host.calls.length, error: controller.getState().errors.models })
  controller.toggleModel('obsolete'); await settleModel(controller)
  check(host.calls.length === 1 && host.value.models.join() === 'a', 'A5 obsolete historical id can still be removed while A stays', { models: host.value.models })
  controller.dispose()
}
{
  // A6: the only available model cannot be switched off.
  const { host, controller } = await modelCtl([], { ids: ['a'], full: true, contextKey: 'ctx', generation: 11 })
  controller.toggleModel('a'); await settleModel(controller)
  check(host.calls.length === 0 && host.value.models.length === 0 && controller.getState().errors.models?.code === 'last-model',
    'A6 the only available model cannot be turned off', { calls: host.calls.length })
  controller.dispose()
}
{
  // Off from [] requires a complete catalogue; no fake explicit reconstruction from partial data.
  const { host, controller } = await modelCtl([], { ids: ['a', 'b'], full: false, contextKey: 'ctx', generation: 12 })
  controller.toggleModel('a'); await settleModel(controller)
  check(host.calls.length === 0 && controller.getState().errors.models?.code === 'catalogue-required',
    'off from unrestricted state is refused without complete evidence', { calls: host.calls.length, error: controller.getState().errors.models })
  controller.dispose()
}
{
  // A8: mounting/external state equal to full catalogue never auto-normalizes.
  const { host, state, controller } = await modelCtl(['a', 'b', 'c'], { ids: ['a', 'b', 'c'], full: true, contextKey: 'ctx', generation: 13 })
  controller.acceptExternal(host.snapshot())
  host.external(v => { v.models = ['a', 'b'] }); controller.acceptExternal(host.snapshot())
  await new Promise(r => setTimeout(r, 15))
  check(host.calls.length === 0 && host.value.models.join() === 'a,b' && state.validations.length === 0,
    'A8 mount and external updates that equal a subset/full never write or normalize', { calls: host.calls.length, models: host.value.models })
  controller.dispose()
}
{
  // A9: the intent is formed as [] under the old evidence, then the context/generation changes before validate; zero writes, no explicit fallback.
  const { host, state, controller } = await modelCtl(['a', 'c'], { ids: ['a', 'b', 'c'], full: true, contextKey: 'ctx', generation: 14 },
    (snapshot, target, baseline, proof, inner) => {
      if (proof !== undefined) inner.info = { ids: ['a', 'b', 'c', 'd'], full: true, contextKey: 'ctx-next', generation: 15 }
      return proofValidator(snapshot, target, baseline, proof, inner)
    })
  controller.toggleModel('b'); await settleModel(controller)
  check(host.calls.length === 0 && host.value.models.join() === 'a,c' && controller.getState().errors.models?.code === 'models-context-changed' && controller.getState().optimistic.models === undefined && state.validations[0]?.proof?.id === 'b',
    'A9 stale normalization proof cancels the write; no fallback explicit set is sent', { calls: host.calls.length, models: host.value.models, error: controller.getState().errors.models, proof: state.validations[0]?.proof })
  controller.dispose()
}
{
  // Marker cleanup failure refuses normalization and propagates its code.
  const { host, controller } = await modelCtl(['a', 'c'], { ids: ['a', 'b', 'c'], full: true, contextKey: 'ctx', generation: 16 },
    (snapshot, target, baseline, proof) => proof === undefined ? true : 'marker-cleanup-pending')
  controller.toggleModel('b'); await settleModel(controller)
  check(host.calls.length === 0 && host.value.models.join() === 'a,c' && controller.getState().errors.models?.code === 'marker-cleanup-pending',
    'normalization does not bypass marker-cleanup refusal', { error: controller.getState().errors.models })
  controller.dispose()
}
{
  // Conflict retry revalidates the exact proof against the fresh snapshot revision.
  const { host, state, controller } = await modelCtl(['a', 'c'], { ids: ['a', 'b', 'c'], full: true, contextKey: 'ctx', generation: 17 }, proofValidator)
  host.conflictOnce = true
  controller.toggleModel('b'); await settleModel(controller)
  const first = state.validations[0]; const second = state.validations[1]
  check(host.calls.length === 2 && host.value.models.length === 0 && state.validations.length === 2 && first?.revision === 1 && second?.revision === 2
    && first?.proof?.id === 'b' && second?.proof?.id === 'b' && second?.proof?.generation === 17 && controller.getState().errors.models === undefined,
    'conflict retry revalidates the same enable proof on the fresh snapshot before the second mutate', { calls: host.calls.map(c => c.expected), validations: state.validations.map(v => ({ r: v.revision, proof: v.proof?.id, gen: v.proof?.generation })) })
  controller.dispose()
}
{
  // A14: enabling a cached but unconfirmed model stays explicit and does not disarm the last-confirmed guard.
  const { host, state, controller } = await modelCtl(['a'], { ids: ['a'], full: false, contextKey: 'ctx', generation: 18 })
  controller.toggleModel('b'); await settleModel(controller)
  check(host.value.models.join() === 'a,b' && state.validations[0]?.proof === undefined, 'A14 unconfirmed cached model can be explicitly enabled', { models: host.value.models })
  const callsBefore = host.calls.length
  controller.toggleModel('a'); await settleModel(controller)
  check(host.calls.length === callsBefore && host.value.models.join() === 'a,b' && controller.getState().errors.models?.code === 'last-model',
    'A14 A stays protected as the only confirmed available model while B is unconfirmed', { calls: host.calls.length, error: controller.getState().errors.models })
  state.info = { ids: ['a', 'b'], full: false, contextKey: 'ctx', generation: 19 }
  controller.toggleModel('a'); await settleModel(controller)
  check(host.value.models.join() === 'b' && host.calls.length === callsBefore + 1,
    'A14 once B is confirmed, A can be turned off and B remains', { models: host.value.models })
  controller.dispose()
}
{
  // A15: a normalized intent rejected by settings/rejected keeps its proof; after CLI/context changes the manual retry is refused with zero new writes.
  const { host, state, controller } = await modelCtl(['a', 'c'], { ids: ['a', 'b', 'c'], full: true, contextKey: 'ctx', generation: 20 }, proofValidator)
  host.reject = true
  controller.toggleModel('b'); await settleModel(controller)
  check(host.calls.length === 1 && host.value.models.join() === 'a,c' && controller.getState().errors.models?.code === 'settings/rejected' && JSON.stringify(controller.getState().retry.models) === '[]',
    'rejected normalization keeps retry only for the exact [] target', { error: controller.getState().errors.models, retry: controller.getState().retry.models })
  state.info = { ids: ['a', 'b', 'c', 'd'], full: true, contextKey: 'ctx-next', generation: 21 }
  host.reject = false
  controller.retry('models'); await settleModel(controller)
  check(host.calls.length === 1 && host.value.models.join() === 'a,c' && controller.getState().errors.models?.code === 'models-context-changed' && controller.getState().retry.models === undefined,
    'A15 stale proof on manual retry is cancelled with zero writes and never falls back to explicit [a,b,c]', { calls: host.calls.length, models: host.value.models, error: controller.getState().errors.models })
  controller.dispose()
}


{
  // A17: a rejected [] → [a,c] disable intent must not revive after the catalogue grew to include D.
  const { host, state, controller } = await modelCtl([], { ids: ['a', 'b', 'c'], full: true, contextKey: 'ctx', generation: 30 }, proofValidator)
  host.reject = true
  controller.toggleModel('b'); await settleModel(controller)
  const proof = state.validations[0]?.proof
  check(host.calls.length === 1 && host.value.models.length === 0 && proof?.action === 'disable' && proof?.id === 'b' && JSON.stringify(controller.getState().retry.models) === '["a","c"]',
    'A17 [] off B rejected keeps disable retry for exact [a,c] with id/context/generation proof', { calls: host.calls.length, retry: controller.getState().retry.models, proof })
  state.info = { ids: ['a', 'b', 'c', 'd'], full: true, contextKey: 'ctx', generation: 31 }
  host.reject = false
  controller.retry('models'); await settleModel(controller)
  check(host.calls.length === 1 && host.value.models.length === 0 && controller.getState().errors.models?.code === 'models-context-changed' && controller.getState().retry.models === undefined,
    'A17 stale disable proof after catalogue gained D is cancelled with zero new writes (D is not silently disabled)', { calls: host.calls.length, models: host.value.models, error: controller.getState().errors.models })
  controller.dispose()
}
{
  // A17 conflict variant: first mutate conflicts, evidence changes before the retry validation → only the first mutate happens.
  const { host, state, controller } = await modelCtl([], { ids: ['a', 'b', 'c'], full: true, contextKey: 'ctx', generation: 32 },
    (snapshot, target, baseline, proof, inner) => {
      if (proof?.action === 'disable' && inner.validations.filter(v => v.proof?.action === 'disable').length >= 2) {
        inner.info = { ids: ['a', 'b', 'c', 'd'], full: true, contextKey: 'ctx', generation: 33 }
      }
      return proofValidator(snapshot, target, baseline, proof, inner)
    })
  host.conflictOnce = true
  controller.toggleModel('b'); await settleModel(controller)
  check(host.calls.length === 1 && host.value.models.length === 0 && controller.getState().errors.models?.code === 'models-context-changed' && state.validations.length === 2
    && state.validations.every(v => v.proof?.action === 'disable' && v.proof?.id === 'b'),
    'A17 conflict retry revalidates disable proof; stale evidence cancels the retry instead of disabling D', { calls: host.calls.length, models: host.value.models, validations: state.validations.length, error: controller.getState().errors.models })
  controller.dispose()
}

{
  // B1: desired-state model API is idempotent while the first intent is pending.
  const { host, state, controller } = await modelCtl(['a', 'b'], { ids: ['a', 'b'], full: true, contextKey: 'ctx', generation: 40 }, proofValidator)
  controller.setModelEnabled('b', false)
  controller.setModelEnabled('b', false)
  await settleModel(controller)
  check(host.calls.length === 1 && host.value.models.join() === 'a'
    && state.validations[0]?.proof === undefined,
    'B1 repeated setModelEnabled(b,false) while pending keeps one explicit [a] write', { calls: host.calls, models: host.value.models })
  controller.dispose()
}
{
  // B1: legal user-seen OFF -> ON full enable still writes canonical [] once.
  const { host, state, controller } = await modelCtl(['a'], { ids: ['a', 'b'], full: true, contextKey: 'ctx', generation: 41 }, proofValidator)
  controller.setModelEnabled('b', true)
  controller.setModelEnabled('b', true)
  await settleModel(controller)
  check(host.calls.length === 1 && host.value.models.length === 0 && state.validations[0]?.proof?.action === 'enable'
    && state.validations[0]?.proof?.id === 'b' && JSON.stringify(state.validations[0]?.proof?.baseline) === '["a"]',
    'B1 repeated setModelEnabled(b,true) from OFF writes canonical [] with enable proof once', { calls: host.calls, models: host.value.models, proof: state.validations[0]?.proof })
  controller.dispose()
}
{
  // B5: cli restore distinguishes genuine unset inheritance from rc.5 value-level restoration.
  const cliHost = (initial, response) => {
    let rev = initial.revision ?? 1
    let state = structuredClone(initial.state)
    const host = {
      ns: 'llm-codex-cli', calls: [],
      setState(next) { rev += 1; state = { ...state, ...structuredClone(next) } },
      snapshot() { return { ns: host.ns, revision: rev, writable: true, ...structuredClone(state), value: structuredClone(state.value) } },
      async describe() { return { ok: true, value: host.snapshot() } },
      async mutate(ns, ops, expected) {
        host.calls.push({ ns, ops: structuredClone(ops), expected })
        if (expected !== rev) return { ok: false, error: { code: 'settings/conflict' } }
        const next = typeof response === 'function' ? response(host.snapshot(), ops) : response
        if (next?.ok === false) return next
        rev += 1; state = { ...state, ...structuredClone(next.state) }
        return { ok: true, value: host.snapshot() }
      },
    }
    return host
  }
  const baseState = (codexBin, userCodexBin, baseCodexBin, cliOrigin) => ({
    value: { models: ['a'], injectThirdPartyProfile: false, codexBin },
    ...(userCodexBin === undefined ? {} : { userCodexBin }),
    ...(baseCodexBin === undefined ? {} : { baseCodexBin }),
    cliOrigin,
  })
  {
    const initial = baseState('', '', '/base', 'explicit')
    const host = cliHost({ state: initial }, { state: baseState('/base', '/base', '/base', 'explicit') })
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited(); await ctl.whenIdle(); await new Promise(r => setTimeout(r, 10))
    check(host.calls.length === 1 && ctl.getState().errors.cli === undefined && ctl.getState().snapshot?.value?.codexBin === '/base'
      && cliRestoreKind(ctl.getState().snapshot) === 'base-value',
      'B5 explicit base-valued rc.5 unset settles as base-value without unexpected-response', { err: ctl.getState().errors, snap: ctl.getState().snapshot })
    ctl.restoreCliInherited(); await ctl.whenIdle(); await new Promise(r => setTimeout(r, 10))
    check(host.calls.length === 2 && host.calls[1].ops[0].op === 'unset' && ctl.getState().errors.cli === undefined && ctl.getState().snapshot?.value?.codexBin === '/base'
      && cliRestoreKind(ctl.getState().snapshot) === 'base-value',
      'B5 restoring again while explicit base-value re-issues unset and settles base-value (only inherited is zero-write)', { calls: host.calls.length, err: ctl.getState().errors })
    ctl.dispose()
  }
  {
    // Primary regression: unique explicit value already equal to base must still issue unset and become inherited.
    const initial = baseState('/base', '/base', '/base', 'explicit')
    const host = cliHost({ state: initial }, { state: baseState('/base', undefined, '/base', 'unset') })
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited(); await ctl.whenIdle(); await new Promise(r => setTimeout(r, 10))
    check(host.calls.length === 1 && host.calls[0].ops[0].op === 'unset' && ctl.getState().errors.cli === undefined
      && ctl.getState().snapshot?.cliOrigin === 'unset' && cliRestoreKind(ctl.getState().snapshot) === 'inherited',
      'B5 explicit value equal to base without sibling overrides still sends unset and reaches genuine inheritance', { calls: host.calls.length, err: ctl.getState().errors, snap: ctl.getState().snapshot })
    ctl.restoreCliInherited(); await ctl.whenIdle(); await new Promise(r => setTimeout(r, 10))
    check(host.calls.length === 1 && cliRestoreKind(ctl.getState().snapshot) === 'inherited',
      'B5 restore clicked again while genuinely inherited is a zero-write idempotent settle', { calls: host.calls.length })
    ctl.dispose()
  }
  {
    // Concurrent external edit to an explicit base-valued path during the pre-write read is rejected, not overwritten.
    const initial = baseState('/typed', '/typed', '/base', 'explicit')
    let releaseDescribe; const gate = new Promise(r => { releaseDescribe = r })
    let blockState = 'off'
    const host = cliHost({ state: initial }, { state: baseState('/base', '/base', '/base', 'explicit') })
    const originalDescribe = host.describe.bind(host)
    host.describe = async () => {
      if (blockState === 'armed') { blockState = 'waiting'; await gate; host.setState(baseState('/base', '/base', '/base', 'explicit')) }
      return originalDescribe()
    }
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start()
    blockState = 'armed'
    ctl.restoreCliInherited()
    for (let i = 0; i < 50 && blockState !== 'waiting'; i += 1) await new Promise(r => setTimeout(r, 0))
    releaseDescribe()
    await ctl.whenIdle(); await new Promise(r => setTimeout(r, 10))
    check(host.calls.length === 0 && ctl.getState().errors.cli?.code === 'external-edit'
      && ctl.getState().snapshot?.value?.codexBin === '/base',
      'B5 concurrent external edit to base-valued explicit path cancels restore with external-edit and zero write', { calls: host.calls.length, err: ctl.getState().errors, snap: ctl.getState().snapshot })
    ctl.dispose()
  }
  {
    const initial = baseState('', '', null, 'explicit')
    const host = cliHost({ state: initial }, { state: baseState(null, null, null, 'unknown') })
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited(); await ctl.whenIdle(); await new Promise(r => setTimeout(r, 10))
    check(host.calls.length === 1 && ctl.getState().errors.cli === undefined && ctl.getState().snapshot?.value?.codexBin === null
      && cliRestoreKind(ctl.getState().snapshot) === 'base-value',
      'B5 null base explicit-null rc.5 unset settles as base-value, not unexpected-response', { err: ctl.getState().errors, snap: ctl.getState().snapshot })
    ctl.dispose()
  }
  {
    const initial = baseState('', '', '/base', 'explicit')
    const host = cliHost({ state: initial }, { state: baseState('/base', undefined, '/base', 'unset') })
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited(); await ctl.whenIdle(); await new Promise(r => setTimeout(r, 10))
    check(ctl.getState().errors.cli === undefined && cliRestoreKind(ctl.getState().snapshot) === 'inherited',
      'B5 true unset without other overrides stays inherited, distinct from base-value', { snap: ctl.getState().snapshot })
    ctl.dispose()
  }
  {
    const initial = baseState('/typed', '/typed', '/base', 'explicit')
    const host = cliHost({ state: initial }, { state: baseState('/typed', '/typed', '/base', 'explicit') })
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited(); await ctl.whenIdle(); await new Promise(r => setTimeout(r, 10))
    check(host.calls.length === 1 && ctl.getState().errors.cli?.code === 'unexpected-response'
      && cliRestoreKind(ctl.getState().snapshot) === 'explicit',
      'B5 negative: explicit value different from base is never accepted as restored', { err: ctl.getState().errors, snap: ctl.getState().snapshot })
    ctl.dispose()
  }
  {
    // Residual B5: starting from an explicit base-value snapshot, a failed unset must
    // reject with the failure code and never silently settle as restored.
    const initial = baseState('/base', '/base', '/base', 'explicit')
    const failures = [
      ['conflict', () => ({ ok: false, error: { code: 'settings/conflict' } }), 'conflict'],
      ['throw', () => { throw new Error('transport lost') }, 'uncertain'],
      ['unknown', () => ({ ok: false, error: { code: 'transport/unknown' } }), 'uncertain'],
      ['forbidden', () => ({ ok: false, error: { code: 'settings/forbidden' } }), 'settings/forbidden'],
      ['missing-namespace', () => ({ ok: false, error: { code: 'settings/missing-namespace' } }), 'settings/missing-namespace'],
      ['invalid-revision', () => ({ ok: false, error: { code: 'settings/invalid-revision' } }), 'settings/invalid-revision'],
    ]
    for (const [label, response, expectedCode] of failures) {
      const host = cliHost({ state: initial }, response)
      const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
      await ctl.start(); ctl.restoreCliInherited(); await ctl.whenIdle(); await new Promise(r => setTimeout(r, 10))
      const state = ctl.getState()
      check(host.calls.length === 1 && state.errors.cli?.code === expectedCode
        && state.pending.cli !== true && state.optimistic.cli === undefined
        && state.snapshot?.value?.codexBin === '/base' && cliRestoreKind(state.snapshot) === 'base-value',
        `B5 initial explicit base-value ${label} rejects ${expectedCode} instead of silently settling`,
        { calls: host.calls.length, err: state.errors, snap: state.snapshot })
      ctl.dispose()
    }
  }
  {
    // An unrelated external field write bumps global revision but leaves this CLI's
    // explicit base-value evidence unchanged; failed restore must still reject.
    for (const [label, respond, expectedCode] of [
      ['conflict', () => ({ ok: false, error: { code: 'settings/conflict' } }), 'conflict'],
      ['throw', () => { throw new Error('lost ack') }, 'uncertain'],
    ]) {
      let host
      const initial = baseState('/base', '/base', '/base', 'explicit')
      const response = () => { host.setState(baseState('/base', '/base', '/base', 'explicit')); return respond() }
      host = cliHost({ state: initial }, response)
      const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
      await ctl.start(); ctl.restoreCliInherited(); await ctl.whenIdle(); await new Promise(r => setTimeout(r, 10))
      const state = ctl.getState()
      check(host.calls.length === 1 && state.errors.cli?.code === expectedCode && state.snapshot?.revision === 2
        && state.snapshot?.value?.codexBin === '/base' && cliRestoreKind(state.snapshot) === 'base-value',
        `B5 unrelated revision bump with unchanged base-value ${label} still rejects ${expectedCode}`,
        { calls: host.calls.length, rev: state.snapshot?.revision, err: state.errors })
      ctl.dispose()
    }
  }
  {
    // An explicit Host conflict that left an explicit base-value (sibling override)
    // must report conflict; lost/unknown ACKs still reconcile from a changed CLI state.
    const initial = baseState('', '', '/base', 'explicit')
    const outcomes = [
      ['conflict', () => ({ ok: false, error: { code: 'settings/conflict' } }), 'conflict'],
      ['throw', () => { throw new Error('lost ack') }, undefined],
      ['unknown', () => ({ ok: false, error: { code: 'transport/unknown' } }), undefined],
    ]
    for (const [label, respond, expectedError] of outcomes) {
      let host
      const response = () => { host.setState(baseState('/base', '/base', '/base', 'explicit')); return respond() }
      host = cliHost({ state: initial }, response)
      const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
      await ctl.start(); ctl.restoreCliInherited(); await ctl.whenIdle(); await new Promise(r => setTimeout(r, 10))
      const state = ctl.getState()
      check(host.calls.length === 1 && state.snapshot?.value?.codexBin === '/base' && cliRestoreKind(state.snapshot) === 'base-value'
        && (expectedError === undefined ? state.errors.cli === undefined : state.errors.cli?.code === expectedError),
        `B5 changed explicit other to explicit base-value before ${label} ${expectedError === undefined ? 'reconciles as base-value' : `reports ${expectedError}`}`,
        { calls: host.calls.length, err: state.errors, snap: state.snapshot })
      ctl.dispose()
    }
  }
  {
    // First-write and retry reconciliation share one rule: an unrelated revision
    // conflict may retry, but an explicit conflict whose readback is an explicit
    // base-value still reports conflict; a lost retry ACK settles the changed CLI state.
    const initial = baseState('/other', '/other', '/base', 'explicit')
    for (const [label, second, expectedError] of [
      ['conflict', () => ({ ok: false, error: { code: 'settings/conflict' } }), 'conflict'],
      ['lost-ack', () => { throw new Error('lost retry ack') }, undefined],
    ]) {
      let rev = 1
      let state = structuredClone(initial)
      const calls = []
      const host = {
        ns: 'llm-codex-cli', calls,
        async describe() { return { ok: true, value: { ns: host.ns, revision: rev, writable: true, ...structuredClone(state), value: structuredClone(state.value) } } },
        async mutate(ns, ops, expected) {
          calls.push({ ns, ops: structuredClone(ops), expected })
          if (calls.length === 1) { rev += 1; return { ok: false, error: { code: 'settings/conflict' } } }
          state = baseState('/base', '/base', '/base', 'explicit'); rev += 1
          return second()
        },
      }
      const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
      await ctl.start(); ctl.restoreCliInherited(); await ctl.whenIdle(); await new Promise(r => setTimeout(r, 10))
      const out = ctl.getState()
      check(calls.length === 2 && out.snapshot?.value?.codexBin === '/base' && cliRestoreKind(out.snapshot) === 'base-value'
        && (expectedError === undefined ? out.errors.cli === undefined : out.errors.cli?.code === expectedError)
        && out.pending.cli !== true && out.optimistic.cli === undefined,
        `B5 conflict retry readback ${label} ${expectedError === undefined ? 'settles base-value' : `reports ${expectedError}`}`,
        { calls: calls.map(c => c.expected), err: out.errors, snap: out.snapshot })
      ctl.dispose()
    }
  }
  {
    // Normal successful ACK from an initial explicit base-value snapshot still settles.
    const initial = baseState('/base', '/base', '/base', 'explicit')
    const host = cliHost({ state: initial }, { state: baseState('/base', '/base', '/base', 'explicit') })
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited(); await ctl.whenIdle(); await new Promise(r => setTimeout(r, 10))
    check(host.calls.length === 1 && ctl.getState().errors.cli === undefined
      && ctl.getState().snapshot?.value?.codexBin === '/base' && cliRestoreKind(ctl.getState().snapshot) === 'base-value',
      'B5 normal successful unset ACK on initial explicit base-value settles base-value without error',
      { calls: host.calls.length, err: ctl.getState().errors, snap: ctl.getState().snapshot })
    ctl.dispose()
  }
  const cliEvidenceHost = initialState => {
    let rev = 1
    let state = structuredClone({ writable: true, ...initialState })
    const host = {
      ns: 'llm-codex-cli', calls: [], pending: [],
      snapshot() { return { ns: host.ns, revision: rev, ...structuredClone(state), value: structuredClone(state.value) } },
      async describe() { return { ok: true, value: host.snapshot() } },
      mutate(ns, ops, expected) {
        host.calls.push({ ns, ops: structuredClone(ops), expected })
        return new Promise(resolve => host.pending.push({ ops: structuredClone(ops), expected, resolve }))
      },
      external(patch) { state = structuredClone({ writable: true, ...patch }); rev += 1 },
      bump() { rev += 1 },
    }
    return host
  }
  const baseValueState = { ...baseState('/base', '/base', '/base', 'explicit'), writable: true }
  for (const retry of [false, true]) for (const eventFirst of [false, true]) {
    // First write and conflict retry, both event-before-ACK and ACK-before-event.
    const host = cliEvidenceHost(baseState('/other', '/other', '/base', 'explicit'))
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited()
    await waitFor(() => host.pending.length === 1)
    if (retry) {
      host.bump()
      ctl.acceptExternal(host.snapshot())
      check(ctl.getState().pending.cli === true && ctl.getState().errors.cli === undefined,
        `B5 unrelated revision event keeps ${eventFirst ? 'event' : 'ack'}-first retry restore pending`,
        { err: ctl.getState().errors, pending: ctl.getState().pending })
      host.pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
      await waitFor(() => host.pending.length === 2)
    }
    host.external(baseValueState)
    if (eventFirst) {
      ctl.acceptExternal(host.snapshot()); const mid = ctl.getState()
      check(mid.pending.cli === true && mid.errors.cli === undefined && mid.optimistic.cli === null
        && cliRestoreKind(mid.snapshot) === 'base-value',
        `B5 document-updated base-value before ${retry ? 'retry ' : ''}ACK only updates view and keeps pending`,
        { err: mid.errors, pending: mid.pending, optimistic: mid.optimistic, snap: mid.snapshot })
    }
    host.pending.at(-1).resolve({ ok: false, error: { code: 'settings/conflict' } })
    if (!eventFirst) {
      await waitFor(() => !ctl.getState().busy)
      ctl.acceptExternal(host.snapshot())
    }
    await waitFor(() => !ctl.getState().busy)
    const out = ctl.getState()
    check(out.errors.cli?.code === 'conflict' && cliRestoreKind(out.snapshot) === 'base-value'
      && out.pending.cli !== true && out.optimistic.cli === undefined && host.calls.length === (retry ? 2 : 1)
      && host.calls.every(call => call.ops.length === 1 && call.ops[0].op === 'unset'),
      `B5 ${retry ? 'retry ' : 'first '}${eventFirst ? 'event-before-ACK' : 'ACK-before-event'} explicit conflict reports conflict with one unset per attempt`,
      { calls: host.calls.length, err: out.errors, pending: out.pending, snap: out.snapshot })
    ctl.dispose()
  }
  {
    // Event-first explicit base-value success settles as value-level restoration, no extra write.
    const host = cliEvidenceHost(baseState('/other', '/other', '/base', 'explicit'))
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited(); await waitFor(() => host.pending.length === 1)
    host.external(baseValueState); ctl.acceptExternal(host.snapshot())
    host.pending[0].resolve({ ok: true, value: host.snapshot() })
    await waitFor(() => !ctl.getState().busy)
    const out = ctl.getState()
    check(out.errors.cli === undefined && cliRestoreKind(out.snapshot) === 'base-value' && out.pending.cli !== true
      && out.optimistic.cli === undefined && host.calls.length === 1,
      'B5 event-before-ACK base-value success settles value-level once', { err: out.errors, calls: host.calls.length, snap: out.snapshot })
    ctl.dispose()
  }
  {
    // Event-first genuine inheritance still settles inherited without an extra write.
    const host = cliEvidenceHost(baseState('/other', '/other', '/base', 'explicit'))
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited(); await waitFor(() => host.pending.length === 1)
    host.external(baseState('/base', undefined, '/base', 'unset'))
    ctl.acceptExternal(host.snapshot())
    host.pending[0].resolve({ ok: true, value: host.snapshot() })
    await waitFor(() => !ctl.getState().busy)
    const out = ctl.getState()
    check(out.errors.cli === undefined && cliRestoreKind(out.snapshot) === 'inherited' && out.pending.cli !== true
      && out.optimistic.cli === undefined && host.calls.length === 1,
      'B5 event-before-ACK genuine inheritance settles inherited once', { err: out.errors, calls: host.calls.length, snap: out.snapshot })
    ctl.dispose()
  }
  for (const failure of ['transport/unknown', 'throw']) {
    // Event-first lost/unknown ACK still reconciles explicit base-value without duplicate write.
    const host = cliEvidenceHost(baseState('/other', '/other', '/base', 'explicit'))
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited(); await waitFor(() => host.pending.length === 1)
    host.external(baseValueState); ctl.acceptExternal(host.snapshot())
    if (failure === 'throw') host.pending[0].resolve(Promise.reject(Object.assign(new Error('lost ack'), { code: 'transport/unknown' })))
    else host.pending[0].resolve({ ok: false, error: { code: failure } })
    await waitFor(() => !ctl.getState().busy)
    const out = ctl.getState()
    check(out.errors.cli === undefined && cliRestoreKind(out.snapshot) === 'base-value' && out.pending.cli !== true
      && host.calls.length === 1,
      `B5 event-before-ACK unknown result (${failure}) reconciles base-value once`, { err: out.errors, calls: host.calls.length, snap: out.snapshot })
    ctl.dispose()
  }
  {
    // A draft typed while restore is pending survives its event/conflict and an empty draft is not cleared by settle.
    const host = cliEvidenceHost(baseState('/other', '/other', '/base', 'explicit'))
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited(); await waitFor(() => host.pending.length === 1)
    ctl.editCli('/draft')
    host.external(baseValueState); ctl.acceptExternal(host.snapshot())
    check(ctl.getState().cliDraft === '/draft' && ctl.getState().pending.cli === true,
      'B5 event-before-ACK base-value keeps newer CLI draft and pending restore')
    host.pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
    await waitFor(() => !ctl.getState().busy)
    check(ctl.getState().errors.cli?.code === 'conflict' && ctl.getState().cliDraft === '/draft'
      && ctl.getState().pending.cli !== true,
      'B5 restore conflict does not clear newer CLI draft', { err: ctl.getState().errors, draft: ctl.getState().cliDraft })
    ctl.dispose()
  }
  {
    const host = cliEvidenceHost(baseState('/other', '/other', '/base', 'explicit'))
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited(); await waitFor(() => host.pending.length === 1)
    ctl.editCli('')
    host.external(baseValueState); ctl.acceptExternal(host.snapshot())
    host.pending[0].resolve({ ok: true, value: host.snapshot() })
    await waitFor(() => !ctl.getState().busy)
    check(ctl.getState().errors.cli === undefined && ctl.getState().cliDraft === '' && ctl.getState().pending.cli !== true
      && cliRestoreKind(ctl.getState().snapshot) === 'base-value',
      'B5 restore settle keeps newer empty CLI draft', { draft: ctl.getState().cliDraft, err: ctl.getState().errors })
    ctl.dispose()
  }
  for (const retry of [false, true]) {
    const host = cliEvidenceHost(baseState('/other', '/other', '/base', 'explicit'))
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited(); await waitFor(() => host.pending.length === 1)
    if (retry) {
      host.bump()
      host.pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
      await waitFor(() => host.pending.length === 2)
    }
    ctl.editCli('')
    host.external(baseValueState); ctl.acceptExternal(host.snapshot())
    const mid = ctl.getState()
    host.pending.at(-1).resolve({ ok: false, error: { code: 'settings/conflict' } })
    await waitFor(() => !ctl.getState().busy)
    const out = ctl.getState()
    check(mid.pending.cli === true && mid.cliDraft === '' && mid.optimistic.cli === null
      && out.errors.cli?.code === 'conflict' && out.cliDraft === '' && out.pending.cli !== true
      && out.optimistic.cli === undefined && host.calls.length === (retry ? 2 : 1)
      && cliRestoreKind(out.snapshot) === 'base-value',
      `B5 ${retry ? 'retry' : 'first'} restore conflict keeps newer empty CLI draft without extra write`,
      { calls: host.calls.length, err: out.errors, draft: out.cliDraft, midDraft: mid.cliDraft, pending: out.pending, snap: out.snapshot })
    ctl.dispose()
  }
  {
    // A newer committed CLI intent is not overwritten by the old restore's late receipt.
    const host = cliEvidenceHost(baseState('/other', '/other', '/base', 'explicit'))
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited(); await waitFor(() => host.pending.length === 1)
    ctl.editCli('/next'); ctl.commitCli()
    host.external(baseValueState); ctl.acceptExternal(host.snapshot())
    host.pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
    await waitFor(() => !ctl.getState().busy)
    const out = ctl.getState()
    check(out.errors.cli?.code === 'external-edit' && out.snapshot?.value?.codexBin === '/base'
      && out.pending.cli !== true && out.optimistic.cli === undefined && host.calls.length === 1,
      'B5 old restore receipt does not overwrite newer CLI intent external-edit or issue duplicate write',
      { err: out.errors, calls: host.calls.length, snap: out.snapshot })
    ctl.dispose()
  }
  {
    // Connection rebuild: a new controller is not touched by the old connection's event or receipt.
    const host = cliEvidenceHost(baseState('/other', '/other', '/base', 'explicit'))
    const old = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await old.start(); old.restoreCliInherited(); await waitFor(() => host.pending.length === 1)
    old.dispose()
    host.external(baseValueState)
    old.acceptExternal(host.snapshot())
    host.pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
    await new Promise(resolve => setTimeout(resolve, 10))
    const rebuilt = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await rebuilt.start()
    const before = rebuilt.getState()
    old.acceptExternal(host.snapshot())
    const after = rebuilt.getState()
    check(before.snapshot?.revision === after.snapshot?.revision && before.snapshot?.value?.codexBin === '/base'
      && after.errors.cli === undefined && after.pending.cli !== true && host.calls.length === 1,
      'B5 connection rebuild isolates new controller from old connection event and receipt',
      { rev: after.snapshot?.revision, err: after.errors, calls: host.calls.length })
    rebuilt.dispose(); old.dispose()
  }
  {
    // Revoked write permission before ACK clears pending and the late conflict cannot restore state or duplicate writes.
    const host = cliEvidenceHost(baseState('/other', '/other', '/base', 'explicit'))
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited(); await waitFor(() => host.pending.length === 1)
    host.external({ ...baseValueState, writable: false }); ctl.acceptExternal(host.snapshot())
    host.pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
    await new Promise(resolve => setTimeout(resolve, 15))
    const out = ctl.getState()
    check(out.snapshot?.writable === false && out.snapshot?.value?.codexBin === '/base' && out.pending.cli !== true
      && out.optimistic.cli === undefined && host.calls.length === 1,
      'B5 revoked snapshot plus late conflict never restores pending state or repeats unset',
      { writable: out.snapshot?.writable, err: out.errors, pending: out.pending, calls: host.calls.length })
    ctl.dispose()
  }
  for (const eventFirst of [false, true]) {
    // External third CLI value: the old restore conflict must not overwrite the third value.
    const host = cliEvidenceHost(baseState('/other', '/other', '/base', 'explicit'))
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited(); await waitFor(() => host.pending.length === 1)
    host.external({ ...baseState('/third', '/third', '/base', 'explicit'), writable: true })
    if (eventFirst) ctl.acceptExternal(host.snapshot())
    host.pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
    await waitFor(() => !ctl.getState().busy)
    if (!eventFirst) ctl.acceptExternal(host.snapshot())
    const out = ctl.getState()
    check(out.snapshot?.value?.codexBin === '/third' && out.errors.cli !== undefined && out.pending.cli !== true
      && out.optimistic.cli === undefined && host.calls.length === 1
      && (eventFirst ? out.errors.cli.code === 'external-edit' : true),
      `B5 external third CLI value survives old restore receipt (${eventFirst ? 'event-before-ACK' : 'ACK-before-event'})`,
      { err: out.errors, snap: out.snapshot, calls: host.calls.length })
    ctl.dispose()
  }
  {
    // R5: two consecutive CLI commits, own first-write event before ACK keeps the newer /B intent and advances its baseline.
    const host = cliEvidenceHost(baseState('/old', '/old', '/base', 'explicit'))
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.editCli('/A'); ctl.commitCli(); await waitFor(() => host.pending.length === 1)
    ctl.editCli('/B'); ctl.commitCli()
    host.external({ ...baseState('/A', '/A', '/base', 'explicit'), writable: true }); ctl.acceptExternal(host.snapshot())
    const mid = ctl.getState()
    check(mid.pending.cli === true && mid.optimistic.cli === '/B' && mid.cliDraft === '/B' && mid.errors.cli === undefined,
      'R5 own first CLI event before ACK keeps newer queued /B intent and draft', { pending: mid.pending, optimistic: mid.optimistic, draft: mid.cliDraft, err: mid.errors })
    host.pending[0].resolve({ ok: true, value: host.snapshot() })
    await waitFor(() => host.pending.length === 2)
    host.external({ ...baseState('/B', '/B', '/base', 'explicit'), writable: true })
    host.pending[1].resolve({ ok: true, value: host.snapshot() })
    await waitFor(() => !ctl.getState().busy)
    const out = ctl.getState()
    check(host.calls.length === 2 && host.calls[0].ops[0].value === '/A' && host.calls[1].ops[0].value === '/B'
      && out.errors.cli === undefined && out.snapshot?.value?.codexBin === '/B' && out.cliDraft === undefined && out.pending.cli !== true,
      'R5 /A then /B with own event before first ACK writes both in order and settles', { calls: host.calls.map(c => c.ops), err: out.errors, snap: out.snapshot, draft: out.cliDraft })
    ctl.dispose()
  }
  {
    // R5: explicit base then restore inherits; own first event before ACK must still issue the queued unset.
    const host = cliEvidenceHost(baseState('/old', '/old', '/base', 'explicit'))
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.editCli('/base'); ctl.commitCli(); await waitFor(() => host.pending.length === 1)
    ctl.restoreCliInherited()
    host.external({ ...baseState('/base', '/base', '/base', 'explicit'), writable: true }); ctl.acceptExternal(host.snapshot())
    host.pending[0].resolve({ ok: true, value: host.snapshot() })
    await waitFor(() => host.pending.length === 2)
    host.external({ ...baseState('/base', undefined, '/base', 'unset'), writable: true })
    host.pending[1].resolve({ ok: true, value: host.snapshot() })
    await waitFor(() => !ctl.getState().busy)
    const out = ctl.getState()
    check(host.calls.length === 2 && host.calls[0].ops[0].op === 'set' && host.calls[1].ops[0].op === 'unset'
      && out.errors.cli === undefined && cliRestoreKind(out.snapshot) === 'inherited' && out.pending.cli !== true,
      'R5 explicit base then restore with own event before ACK writes queued unset', { calls: host.calls.map(c => c.ops), err: out.errors, snap: out.snapshot })
    ctl.dispose()
  }
  for (const draftText of ['/B', '']) {
    // R5: draft entered during pending restore survives its event, then Enter commits after the restore ACK.
    const host = cliEvidenceHost(baseState('/old', '/old', '/base', 'explicit'))
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.restoreCliInherited(); await waitFor(() => host.pending.length === 1)
    ctl.editCli(draftText)
    host.external({ ...baseState('/base', '/base', '/base', 'explicit'), writable: true }); ctl.acceptExternal(host.snapshot())
    ctl.commitCli(); await waitFor(() => host.pending.length === 1)
    host.pending[0].resolve({ ok: true, value: host.snapshot() })
    await waitFor(() => host.pending.length === 2)
    const applied = draftText === '' ? baseState('', '', '/base', 'explicit') : baseState(draftText, draftText, '/base', 'explicit')
    host.external({ ...applied, writable: true })
    host.pending[1].resolve({ ok: true, value: host.snapshot() })
    await waitFor(() => !ctl.getState().busy)
    const out = ctl.getState()
    check(host.calls.length === 2 && host.calls[0].ops[0].op === 'unset' && host.calls[1].ops[0].path?.[0] === 'codexBin'
      && (draftText === '' ? host.calls[1].ops[0].op === 'set' && host.calls[1].ops[0].value === '' : host.calls[1].ops[0].value === draftText)
      && out.errors.cli === undefined && out.snapshot?.value?.codexBin === draftText && out.pending.cli !== true && out.cliDraft === undefined,
      `R5 draft ${JSON.stringify(draftText)} during pending restore survives event and commits after restore ACK`,
      { calls: host.calls.map(c => c.ops), err: out.errors, snap: out.snapshot, draft: out.cliDraft })
    ctl.dispose()
  }
  for (const retryLost of [false, true]) {
    // R5: first write succeeds at Host but its ACK is lost; confirmed readback advances queued /B baseline.
    let rev = 1; let state = structuredClone({ writable: true, ...baseState('/old', '/old', '/base', 'explicit') })
    let firstCalls = 0
    const host = {
      ns: 'llm-codex-cli', calls: [], pending: [],
      snapshot() { return { ns: host.ns, revision: rev, ...structuredClone(state), value: structuredClone(state.value) } },
      async describe() { return { ok: true, value: host.snapshot() } },
      mutate(ns, ops, expected) {
        host.calls.push({ ns, ops: structuredClone(ops), expected })
        return new Promise(resolve => host.pending.push({ ops: structuredClone(ops), resolve }))
      },
      external(patch) { state = structuredClone({ writable: true, ...patch }); rev += 1 },
      bump() { rev += 1 },
    }
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.editCli('/A'); ctl.commitCli(); await waitFor(() => host.pending.length === 1)
    if (retryLost) {
      host.bump(); host.pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
      await waitFor(() => host.pending.length === 2)
    }
    ctl.editCli('/B'); ctl.commitCli()
    host.external({ ...baseState('/A', '/A', '/base', 'explicit'), writable: true })
    host.pending.at(-1).resolve({ ok: false, error: { code: 'gateway/internal' } })
    await waitFor(() => host.pending.length === (retryLost ? 3 : 2))
    host.external({ ...baseState('/B', '/B', '/base', 'explicit'), writable: true })
    host.pending.at(-1).resolve({ ok: true, value: host.snapshot() })
    await waitFor(() => !ctl.getState().busy)
    const out = ctl.getState(); const ops = host.calls.map(c => c.ops[0].op === 'unset' ? null : c.ops[0].value)
    check(JSON.stringify(ops) === JSON.stringify(retryLost ? ['/A', '/A', '/B'] : ['/A', '/B']) && out.errors.cli === undefined
      && out.snapshot?.value?.codexBin === '/B' && out.pending.cli !== true,
      `R5 lost ACK after ${retryLost ? 'conflict retry' : 'first dispatch'} advances queue baseline and writes /B`,
      { ops, err: out.errors, snap: out.snapshot })
    ctl.dispose()
  }
  {
    // R5: queued restore cannot borrow the active different write's attempted=true to settle an external explicit base-value.
    const host = cliEvidenceHost(baseState('/old', '/old', '/base', 'explicit'))
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.editCli('/A'); ctl.commitCli(); await waitFor(() => host.pending.length === 1)
    ctl.restoreCliInherited()
    host.external({ ...baseState('/base', '/base', '/base', 'explicit'), writable: true }); ctl.acceptExternal(host.snapshot())
    host.pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
    await waitFor(() => !ctl.getState().busy)
    const out = ctl.getState()
    check(host.calls.length === 1 && out.errors.cli !== undefined && out.pending.cli !== true && out.optimistic.cli === undefined,
      'R5 queued restore does not borrow active write attempted state or silently settle explicit base-value',
      { calls: host.calls.map(c => c.ops), err: out.errors, pending: out.pending, snap: out.snapshot })
    ctl.dispose()
  }
  {
    // R5: a pre-write describe already matching /A after an external write must not authorize queued /B.
    const baseHost = cliEvidenceHost(baseState('/old', '/old', '/base', 'explicit'))
    const ctl = new SettingsController(baseHost, { ns: baseHost.ns, getCatalog: () => ['a'] })
    await ctl.start()
    const realDescribe = baseHost.describe.bind(baseHost); let releaseDescribe; let hold = true
    baseHost.describe = () => { if (hold) { hold = false; return new Promise(resolve => { releaseDescribe = () => resolve(realDescribe()) }) } return realDescribe() }
    ctl.editCli('/A'); ctl.commitCli(); await waitFor(() => typeof releaseDescribe === 'function')
    ctl.editCli('/B'); ctl.commitCli()
    baseHost.external({ ...baseState('/A', '/A', '/base', 'explicit'), writable: true })
    releaseDescribe(); await waitFor(() => !ctl.getState().busy)
    const out = ctl.getState()
    check(baseHost.calls.length === 0 && out.errors.cli?.code === 'external-edit' && out.snapshot?.value?.codexBin === '/A'
      && out.pending.cli !== true && out.optimistic.cli === undefined,
      'R5 external /A seen only by active pre-write describe does not advance or authorize queued /B',
      { calls: baseHost.calls.map(c => c.ops), err: out.errors, snap: out.snapshot, pending: out.pending })
    ctl.dispose()
  }
  for (const retry of [false, true]) for (const eventFirst of [false, true]) {
    // R5 residual: an explicit settings/conflict never proves /A applied even if readback equals /A; queued /B is not authorized.
    const host = cliEvidenceHost(baseState('/old', '/old', '/base', 'explicit'))
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.editCli('/A'); ctl.commitCli(); await waitFor(() => host.pending.length === 1)
    if (retry) {
      host.bump(); host.pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
      await waitFor(() => host.pending.length === 2)
    }
    ctl.editCli('/B'); ctl.commitCli()
    host.external({ ...baseState('/A', '/A', '/base', 'explicit'), writable: true })
    if (eventFirst) ctl.acceptExternal(host.snapshot())
    host.pending.at(-1).resolve({ ok: false, error: { code: 'settings/conflict' } })
    await waitFor(() => !ctl.getState().busy)
    const out = ctl.getState(); const ops = host.calls.map(c => c.ops[0].op === 'unset' ? null : c.ops[0].value)
    check(JSON.stringify(ops) === JSON.stringify(Array(retry ? 2 : 1).fill('/A')) && out.errors.cli !== undefined
      && out.snapshot?.value?.codexBin === '/A' && out.pending.cli !== true && out.optimistic.cli === undefined,
      `R5 ${retry ? 'retry' : 'first'} explicit conflict at external /A never authorizes queued /B (${eventFirst ? 'event-first' : 'no-event'})`,
      { ops, err: out.errors, snap: out.snapshot, pending: out.pending, optimistic: out.optimistic })
    ctl.dispose()
  }
  for (const rejection of ['settings/rejected', 'settings/forbidden', 'settings/missing-namespace', 'settings/invalid-revision']) for (const eventFirst of [false, true]) {
    // R5 residual: an explicit rejection returned by the conflict retry cannot be upgraded to success by an external /A readback.
    const host = cliEvidenceHost(baseState('/old', '/old', '/base', 'explicit'))
    const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => ['a'] })
    await ctl.start(); ctl.editCli('/A'); ctl.commitCli(); await waitFor(() => host.pending.length === 1)
    host.bump(); host.pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } }); await waitFor(() => host.pending.length === 2)
    ctl.editCli('/B'); ctl.commitCli()
    host.external({ ...baseState('/A', '/A', '/base', 'explicit'), writable: true }); if (eventFirst) ctl.acceptExternal(host.snapshot())
    host.pending.at(-1).resolve({ ok: false, error: { code: rejection } })
    await waitFor(() => !ctl.getState().busy)
    const out = ctl.getState(); const ops = host.calls.map(c => c.ops[0].op === 'unset' ? null : c.ops[0].value)
    check(JSON.stringify(ops) === JSON.stringify(['/A', '/A']) && out.errors.cli !== undefined
      && out.snapshot?.value?.codexBin === '/A' && out.pending.cli !== true && out.optimistic.cli === undefined,
      `R5 conflict retry explicit ${rejection} never authorizes queued /B (${eventFirst ? 'event-first' : 'no-event'})`,
      { ops, err: out.errors, snap: out.snapshot, pending: out.pending, optimistic: out.optimistic })
    ctl.dispose()
  }
  {
    const changedBase = { ns: 'llm-codex-cli', revision: 2, writable: true, ...baseState('/base', '/base', '/new-base', 'explicit') }
    const explicitOther = { ns: 'llm-codex-cli', revision: 2, writable: true, ...baseState('/base', '/other', '/base', 'explicit') }
    check(cliRestoreKind(changedBase) === 'explicit' && cliRestoreKind(explicitOther) === 'explicit',
      'B5 after base changes the old explicit value no longer counts as base-value and is not silently inherited')
  }
}

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed ? 1 : 0
