#!/usr/bin/env node
// Step 3 B5 intent/ordering matrix. Exercises the built controller only; no network,
// no real settings service, no model calls.
import { SettingsController } from '../../lib/settings-controller.js'

let passed = 0
let failed = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (ok) passed += 1
  else failed += 1
}
const waitFor = async (predicate, ms = 500) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (predicate()) return true; await new Promise(resolve => setTimeout(resolve, 5)) }
  return predicate()
}
const NS = 'llm-codex-cli'
const EXPLICIT_ERRORS = ['settings/conflict', 'settings/rejected', 'settings/forbidden', 'settings/missing-namespace', 'settings/invalid-revision']
const OUTCOMES = [...EXPLICIT_ERRORS, 'gateway/internal', 'transport/unknown', 'ok']

const baseState = (codexBin, userCodexBin, baseCodexBin, cliOrigin) => ({
  value: { models: ['a'], injectThirdPartyProfile: false, codexBin },
  ...(userCodexBin === undefined ? {} : { userCodexBin }),
  ...(baseCodexBin === undefined ? {} : { baseCodexBin }),
  cliOrigin,
})
const fullState = (patch = {}) => ({
  writable: true,
  value: { codexBin: '/old', models: ['a', 'b'], injectThirdPartyProfile: false },
  userCodexBin: '/old',
  baseCodexBin: '/base',
  cliOrigin: 'explicit',
  ...patch,
})

// Matrices A/B: first write (or conflict retry) is in flight when the second CLI
// value is drafted. In B the matching event is delivered before the late Enter/blur.
async function runQueueCase({ retry, event, outcome, restore, lateCommit }) {
  const calls = []
  const entered = Promise.withResolvers()
  const drafted = Promise.withResolvers()
  const release = Promise.withResolvers()
  const eventDelivered = Promise.withResolvers()
  const a = restore ? '/base' : '/A'
  let revision = 1
  let value = '/old'
  let draftAtEvent
  let ctl
  const snapshot = () => ({
    ns: NS, revision, writable: true,
    value: { codexBin: value, models: ['a'], injectThirdPartyProfile: false },
    userCodexBin: value, baseCodexBin: '/base', cliOrigin: 'explicit',
  })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    async mutate(_ns, ops, rev) {
      if (rev !== revision) throw Error('stale input')
      const op = ops[0]
      calls.push(op.op === 'unset' ? 'unset' : op.value)
      if (calls.length === 1 && retry) { revision += 1; return { ok: false, error: { code: 'settings/conflict' } } }
      if (calls.length === (retry ? 2 : 1)) {
        entered.resolve()
        if (lateCommit) {
          await drafted.promise
          value = a; revision += 1
          draftAtEvent = ctl.getState().cliDraft
          ctl.acceptExternal(snapshot())
          eventDelivered.resolve()
          await release.promise
        } else {
          await release.promise
          value = a; revision += 1
          if (event) { draftAtEvent = ctl.getState().cliDraft; ctl.acceptExternal(snapshot()) }
        }
        if (outcome !== 'ok') return { ok: false, error: { code: outcome } }
      } else { value = op.value; revision += 1 }
      return { ok: true, value: snapshot() }
    },
  }
  ctl = new SettingsController(host, { ns: NS })
  await ctl.start()
  if (restore) ctl.restoreCliInherited()
  else { ctl.editCli('/A'); ctl.commitCli() }
  await entered.promise
  ctl.editCli('/B')
  drafted.resolve()
  if (lateCommit) { await eventDelivered.promise; ctl.commitCli(); release.resolve() }
  else { ctl.commitCli(); release.resolve() }
  await ctl.whenIdle()
  const state = ctl.getState()
  const error = state.errors.cli?.code ?? ''
  const expected = Array(retry ? 2 : 1).fill(restore ? 'unset' : '/A')
  const deny = EXPLICIT_ERRORS.includes(outcome)
  if (!deny) expected.push('/B')
  const ok = calls.join() === expected.join() && value === (deny ? a : '/B')
    && Boolean(error) === deny && state.pending.cli !== true
    && (!event || draftAtEvent === '/B')
    && state.cliDraft === (deny ? '/B' : undefined)
  ctl.dispose()
  return { ok, calls, expected, value, error, pending: state.pending.cli === true, draft: state.cliDraft, draftAtEvent }
}

for (const matrix of ['queued-before-event', 'commit-after-event']) {
  for (const retry of [false, true]) for (const event of [false, true]) for (const outcome of OUTCOMES) for (const restore of [false, true]) {
    if (matrix === 'commit-after-event' && !event) continue
    const lateCommit = matrix === 'commit-after-event' && event
    const result = await runQueueCase({ retry, event, outcome, restore, lateCommit })
    check(result.ok,
      `R6 matrix ${matrix} ${restore ? 'restore' : 'set'} ${retry ? 'retry' : 'first'} ${event ? 'event' : 'no-event'} ${outcome}`,
      JSON.stringify(result))
  }
}

// Control: a brand-new edit started only after the event was displayed is not a
// dependent draft from before the event. The old restore rejection must not cancel it.
{
  const calls = []
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const eventDelivered = Promise.withResolvers()
  const drafted = Promise.withResolvers()
  let revision = 1, value = '/old', draftAtEvent, ctl
  const snapshot = () => ({ ns: NS, revision, writable: true, value: { codexBin: value, models: ['a'], injectThirdPartyProfile: false }, userCodexBin: value, baseCodexBin: '/base', cliOrigin: 'explicit' })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    async mutate(_ns, ops, rev) {
      if (rev !== revision) throw Error('stale input')
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      if (calls.length === 1) {
        entered.resolve()
        await drafted.promise
        value = '/base'; revision += 1
        draftAtEvent = ctl.getState().cliDraft
        ctl.acceptExternal(snapshot())
        eventDelivered.resolve()
        await release.promise
        return { ok: false, error: { code: 'settings/conflict' } }
      }
      value = ops[0].value; revision += 1
      return { ok: true, value: snapshot() }
    },
  }
  ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.restoreCliInherited(); await entered.promise
  drafted.resolve(); await eventDelivered.promise
  ctl.editCli('/B'); ctl.commitCli()
  release.resolve(); await ctl.whenIdle()
  const out = ctl.getState()
  check(draftAtEvent === undefined && calls.join() === 'unset,/B' && value === '/B' && out.errors.cli === undefined && out.pending.cli !== true,
    'R6 control new edit after displayed event is independent of old restore rejection',
    JSON.stringify({ draftAtEvent, calls, value, err: out.errors, pending: out.pending }))
  ctl.dispose()
}

// A -> B -> C: only the direct dependent of a confirmed predecessor may advance.
function chainHost() {
  let rev = 1
  let state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const host = {
    ns: NS, calls: [], pending: [],
    snapshot() { return { ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) } },
    async describe() { return { ok: true, value: host.snapshot() } },
    mutate(_ns, ops) {
      host.calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      return new Promise(resolve => host.pending.push({ ops: structuredClone(ops), resolve }))
    },
    apply(bin) { state = structuredClone({ ...state, value: { ...state.value, codexBin: bin }, userCodexBin: bin }); rev += 1 },
    async complete(index, bin, result = undefined) {
      host.apply(bin)
      host.pending[index].resolve(result ?? { ok: true, value: host.snapshot() })
    },
  }
  return host
}
for (const chain of ['success', 'middle-rejected']) {
  const host = chainHost()
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start()
  for (const value of ['/A', '/B', '/C']) { ctl.editCli(value); ctl.commitCli() }
  await waitFor(() => host.pending.length === 1)
  await host.complete(0, '/A')
  await waitFor(() => host.pending.length >= 2 || !ctl.getState().busy)
  let out
  if (chain === 'success') {
    if (host.pending.length >= 2) await host.complete(1, '/B')
    await waitFor(() => host.pending.length >= 3 || !ctl.getState().busy)
    if (host.pending.length >= 3) await host.complete(2, '/C')
    await ctl.whenIdle()
    out = ctl.getState()
    check(host.calls.join() === '/A,/B,/C' && out.snapshot?.value?.codexBin === '/C' && out.errors.cli === undefined && out.pending.cli !== true,
      'R6 A->B->C each confirmed predecessor advances only its direct dependent',
      JSON.stringify({ calls: host.calls, final: out.snapshot?.value?.codexBin, err: out.errors }))
  } else {
    if (host.pending.length >= 2) host.pending[1].resolve({ ok: false, error: { code: 'settings/rejected' } })
    await waitFor(() => host.pending.length >= 3 || !ctl.getState().busy, 300)
    const dispatchedC = host.pending.length >= 3
    if (dispatchedC) await host.complete(2, '/C')
    await ctl.whenIdle()
    out = ctl.getState()
    check(!dispatchedC && host.calls.join() === '/A,/B' && out.snapshot?.value?.codexBin === '/A' && out.errors.cli !== undefined && out.pending.cli !== true,
      'R6 A->B->C rejected B cancels C even though A was confirmed',
      JSON.stringify({ calls: host.calls, dispatchedC, final: out.snapshot?.value?.codexBin, err: out.errors }))
  }
  ctl.dispose()
}

// Same-value convergence for Profile/models and genuine inherited CLI: an explicit
// conflict never confirms the write or authorizes a dependent, but a simple
// same-intent target already reached by another writer converges without a UI error.
function convergenceHost(initial) {
  let rev = 1
  let state = structuredClone(initial)
  const host = {
    ns: NS, calls: [], pending: [],
    snapshot() { return { ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) } },
    async describe() { return { ok: true, value: host.snapshot() } },
    mutate(_ns, ops) { host.calls.push(structuredClone(ops)); return new Promise(resolve => host.pending.push({ resolve })) },
    replace(next) { state = structuredClone(next); rev += 1 },
    bump() { rev += 1 },
  }
  return host
}
async function runConvergence(label, setup, targetState, expectedSnapshot, expectedError) {
  const host = convergenceHost(fullState())
  const ctl = new SettingsController(host, { ns: NS, getCatalog: () => ['a', 'b'] })
  await ctl.start()
  const retry = label.endsWith('-retry')
  setup(ctl)
  await waitFor(() => host.pending.length === 1)
  if (retry) {
    host.bump(); host.pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
    await waitFor(() => host.pending.length === 2)
  }
  const index = retry ? 1 : 0
  host.replace(targetState)
  host.pending[index].resolve({ ok: false, error: { code: 'settings/conflict' } })
  await waitFor(() => !ctl.getState().busy)
  const out = ctl.getState()
  const errorCode = out.errors[expectedError.field]?.code
  const ok = host.calls.length === (retry ? 2 : 1)
    && errorCode === expectedError.code && out.pending[expectedError.field] !== true
    && expectedSnapshot(out.snapshot)
  check(ok, `R6 convergence ${label}`, JSON.stringify({ calls: host.calls.length, errors: out.errors, snapshot: out.snapshot }))
  ctl.dispose()
}
const profileTrue = () => fullState({ value: { codexBin: '/old', models: ['a', 'b'], injectThirdPartyProfile: true } })
const modelsA = () => fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false } })
const inheritedState = () => ({ writable: true, value: { codexBin: '/base', models: ['a', 'b'], injectThirdPartyProfile: false }, baseCodexBin: '/base', cliOrigin: 'unset' })
const explicitBaseValue = () => fullState({ value: { codexBin: '/base', models: ['a', 'b'], injectThirdPartyProfile: false }, userCodexBin: '/base' })
for (const retry of [false, true]) {
  await runConvergence(`profile-simple-conflict${retry ? '-retry' : ''}`, ctl => ctl.setProfile(true), profileTrue(),
    snap => snap?.value?.injectThirdPartyProfile === true, { field: 'profile', code: undefined })
  await runConvergence(`models-simple-conflict${retry ? '-retry' : ''}`, ctl => ctl.toggleModel('b'), modelsA(),
    snap => JSON.stringify(snap?.value?.models) === JSON.stringify(['a']), { field: 'models', code: undefined })
}
await runConvergence('inherited-simple-conflict', ctl => ctl.restoreCliInherited(), inheritedState(),
  snap => snap?.cliOrigin === 'unset' && snap?.value?.codexBin === '/base' && snap?.userCodexBin === undefined, { field: 'cli', code: undefined })
await runConvergence('inherited-explicit-base-value-keeps-conflict', ctl => ctl.restoreCliInherited(), explicitBaseValue(),
  snap => snap?.cliOrigin === 'explicit' && snap?.value?.codexBin === '/base' && snap?.userCodexBin === '/base', { field: 'cli', code: 'conflict' })
{
  const host = convergenceHost(fullState())
  const ctl = new SettingsController(host, { ns: NS, getCatalog: () => ['a', 'b'] })
  await ctl.start(); ctl.setProfile(true); await waitFor(() => host.pending.length === 1)
  host.replace(profileTrue())
  host.pending[0].resolve({ ok: false, error: { code: 'settings/rejected' } })
  await waitFor(() => !ctl.getState().busy)
  const out = ctl.getState()
  check(host.calls.length === 1 && out.errors.profile?.code === 'settings/rejected' && out.pending.profile !== true,
    'R6 explicit settings/rejected is not widened into same-value convergence', JSON.stringify({ errors: out.errors }))
  ctl.dispose()
}

// Lifecycle priority: revoke while A is pending and B is only queued; a late A ACK
// must not restore writable state or dispatch B.
{
  const host = chainHost()
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.editCli('/A'); ctl.commitCli(); await waitFor(() => host.pending.length === 1)
  ctl.editCli('/B'); ctl.commitCli()
  host.apply('/A')
  const lateAck = host.snapshot()
  const readOnly = host.snapshot(); readOnly.writable = false; readOnly.revision += 1
  ctl.acceptExternal(readOnly)
  const callsBeforeLate = host.calls.slice()
  host.pending[0].resolve({ ok: true, value: lateAck })
  const idle = await waitFor(() => !ctl.getState().busy, 300)
  const out = ctl.getState()
  check(idle && callsBeforeLate.join() === '/A' && host.calls.join() === '/A' && out.snapshot?.writable === false
    && out.snapshot?.revision === readOnly.revision && out.snapshot?.value?.codexBin === '/A'
    && out.pending.cli !== true && out.optimistic.cli === undefined,
    'R6 read-only snapshot cancels queued B and late A ACK cannot restore writability or dispatch B',
    JSON.stringify({ idle, calls: host.calls, rev: out.snapshot?.revision, writable: out.snapshot?.writable, err: out.errors, pending: out.pending }))
  ctl.dispose()
}

// Gap 1: continuing to edit the same uncommitted draft keeps its dependency;
// a fresh draft started after the displayed event is independent.
async function runTypingCase({ afterEvent, textSequence, expectCalls, expectFinal, expectDraft, expectError }) {
  let rev = 1, value = '/old', ctl
  const calls = []
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const snapshot = () => ({ ns: NS, revision: rev, writable: true, value: { codexBin: value, models: ['a'], injectThirdPartyProfile: false }, userCodexBin: value, baseCodexBin: '/base', cliOrigin: 'explicit' })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    async mutate(_ns, ops, expectedRev) {
      if (expectedRev !== rev) throw Error('stale input')
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      if (calls.length === 1) {
        entered.resolve(); await release.promise
        return { ok: false, error: { code: 'settings/conflict' } }
      }
      value = ops[0].value; rev += 1
      return { ok: true, value: snapshot() }
    },
  }
  ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.restoreCliInherited(); await entered.promise
  if (afterEvent) {
    value = '/base'; rev += 1; ctl.acceptExternal(snapshot())
  }
  for (let index = 0; index < textSequence.length; index += 1) {
    ctl.editCli(textSequence[index])
    if (!afterEvent && index === 0) { value = '/base'; rev += 1; ctl.acceptExternal(snapshot()) }
  }
  ctl.commitCli()
  release.resolve(); await ctl.whenIdle()
  const out = ctl.getState()
  const ok = calls.join() === expectCalls.join() && value === expectFinal && out.cliDraft === expectDraft
    && Boolean(out.errors.cli) === expectError && out.pending.cli !== true
  check(ok, `R6 typing ${afterEvent ? 'new-draft-after-event' : 'same-draft-before-event'} ${JSON.stringify(textSequence)}`,
    JSON.stringify({ calls, value, draft: out.cliDraft, err: out.errors, pending: out.pending }))
  ctl.dispose()
}
await runTypingCase({ afterEvent: false, textSequence: ['/B', '/BC'], expectCalls: ['unset'], expectFinal: '/base', expectDraft: '/BC', expectError: true })
await runTypingCase({ afterEvent: false, textSequence: ['/B', ''], expectCalls: ['unset'], expectFinal: '/base', expectDraft: '', expectError: true })
await runTypingCase({ afterEvent: true, textSequence: ['/B', '/BC'], expectCalls: ['unset', '/BC'], expectFinal: '/BC', expectDraft: undefined, expectError: false })

// Gap 2: a late restore ACK is compared by its exact confirmed CLI state key with
// the latest trusted snapshot; only unrelated field changes may release B.
async function runAckSourceCase({ ackKind, latestKind, retry = false }) {
  const rev = { current: 1 }
  let ctl
  const calls = []
  let releaseAttempt
  const entered = Promise.withResolvers()
  const baseSnap = () => ({ ns: NS, revision: rev.current, writable: true, value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old', baseCodexBin: '/base', cliOrigin: 'explicit' })
  let hostState = baseSnap()
  const host = {
    async describe() { return { ok: true, value: structuredClone(hostState) } },
    mutate(_ns, ops, expectedRev) {
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      if (retry && calls.length === 1) { rev.current += 1; hostState = { ...hostState, revision: rev.current }; return Promise.resolve({ ok: false, error: { code: 'settings/conflict' } }) }
      if (calls.length === (retry ? 2 : 1)) {
        return new Promise(resolve => { entered.resolve(); releaseAttempt = resolve })
      }
      const next = { ...hostState, revision: ++rev.current, value: { ...hostState.value, codexBin: ops[0].value }, userCodexBin: ops[0].value, cliOrigin: 'explicit' }
      hostState = next
      return Promise.resolve({ ok: true, value: structuredClone(next) })
    },
  }
  ctl = new SettingsController(host, { ns: NS })
  await ctl.start()
  ctl.restoreCliInherited(); await entered.promise
  ctl.editCli('/B'); ctl.commitCli()
  const ack = ackKind === 'inherited'
    ? { ns: NS, revision: 2, writable: true, value: { codexBin: '/base', models: ['a'], injectThirdPartyProfile: false }, baseCodexBin: '/base', cliOrigin: 'unset' }
    : { ns: NS, revision: 2, writable: true, value: { codexBin: '/base', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/base', baseCodexBin: '/base', cliOrigin: 'explicit' }
  const latest = latestKind === 'inherited-same'
    ? { ns: NS, revision: 3, writable: true, value: { codexBin: '/base', models: ['b'], injectThirdPartyProfile: false }, baseCodexBin: '/base', cliOrigin: 'unset' }
    : latestKind === 'inherited-new'
      ? { ns: NS, revision: 3, writable: true, value: { codexBin: '/new', models: ['a'], injectThirdPartyProfile: false }, baseCodexBin: '/new', cliOrigin: 'unset' }
      : { ns: NS, revision: 3, writable: true, value: { codexBin: '/base', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/base', baseCodexBin: '/base', cliOrigin: 'explicit' }
  hostState = structuredClone(latest)
  rev.current = latest.revision
  ctl.acceptExternal(structuredClone(latest))
  releaseAttempt({ ok: true, value: structuredClone(ack) })
  await waitFor(() => calls.length >= (retry ? 3 : 2) || !ctl.getState().busy, 250)
  if (calls.length === (retry ? 3 : 2)) {
    // Allowed variant: B was released and applied.
    const applied = { ...structuredClone(latest), revision: 4, value: { ...latest.value, codexBin: '/B' }, userCodexBin: '/B', cliOrigin: 'explicit' }
    hostState = structuredClone(applied)
    // The pending B resolver is stored on the host promise chain; resolve via microtask mutation result.
  }
  await ctl.whenIdle()
  const out = ctl.getState()
  const allowed = latestKind === 'inherited-same' && ackKind === 'inherited'
  const expectedCalls = allowed ? (retry ? ['unset', 'unset', '/B'] : ['unset', '/B']) : (retry ? ['unset', 'unset'] : ['unset'])
  const ok = calls.join() === expectedCalls.join() && (allowed
    ? out.errors.cli === undefined && out.snapshot?.value?.codexBin === '/B'
    : out.errors.cli?.code === 'external-edit' && out.pending.cli !== true && out.snapshot?.value?.codexBin === (latestKind === 'inherited-new' ? '/new' : '/base'))
  check(ok, `R6 ACK source ${ackKind} vs latest ${latestKind}${retry ? ' retry' : ''}`,
    JSON.stringify({ calls, expectedCalls, final: out.snapshot?.value?.codexBin, err: out.errors, pending: out.pending }))
  ctl.dispose()
}
await runAckSourceCase({ ackKind: 'inherited', latestKind: 'inherited-same' })
await runAckSourceCase({ ackKind: 'inherited', latestKind: 'explicit' })
await runAckSourceCase({ ackKind: 'explicit', latestKind: 'inherited-same' })
await runAckSourceCase({ ackKind: 'inherited', latestKind: 'inherited-new' })
await runAckSourceCase({ ackKind: 'inherited', latestKind: 'explicit', retry: true })

// Gap 3: a no-write converged predecessor detaches an uncommitted draft, which
// must not hang; blur is blocked and explicit reconfirmation can dispatch.
{
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  let releaseDescribe, holdDescribe = false
  const calls = []
  const pending = []
  const host = {
    ns: NS, calls, pending,
    snapshot() { return { ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) } },
    async describe() {
      if (holdDescribe) { holdDescribe = false; return new Promise(resolve => { releaseDescribe = () => resolve({ ok: true, value: host.snapshot() }) }) }
      return { ok: true, value: host.snapshot() }
    },
    mutate(_ns, ops) {
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      return new Promise(resolve => pending.push({ ops: structuredClone(ops), resolve }))
    },
    apply(bin) { state = structuredClone({ ...state, value: { ...state.value, codexBin: bin }, userCodexBin: bin }); rev += 1 },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start()
  holdDescribe = true
  ctl.editCli('/A'); ctl.commitCli()
  await waitFor(() => typeof releaseDescribe === 'function')
  ctl.editCli('/B')
  host.apply('/A')
  releaseDescribe(); await waitFor(() => !ctl.getState().busy)
  const converged = ctl.getState()
  const detached = converged.cliDraft === '/B' && converged.errors.cli !== undefined && converged.pending.cli !== true && calls.length === 0
  ctl.commitCli(false); await new Promise(resolve => setTimeout(resolve, 20))
  const blurBlocked = calls.length === 0 && ctl.getState().cliDraft === '/B'
  ctl.commitCli(true); const dispatchedB = await waitFor(() => pending.length === 1, 200)
  if (dispatchedB) { host.apply('/B'); pending[0].resolve({ ok: true, value: host.snapshot() }); await waitFor(() => !ctl.getState().busy) }
  if (dispatchedB) {
    ctl.editCli('/C'); ctl.commitCli(); const dispatchedC = await waitFor(() => pending.length === 2, 200)
    if (dispatchedC) { host.apply('/C'); pending[1].resolve({ ok: true, value: host.snapshot() }) }
  }
  await ctl.whenIdle()
  const out = ctl.getState()
  check(detached && blurBlocked && dispatchedB && calls.join() === '/B,/C' && out.snapshot?.value?.codexBin === '/C' && out.errors.cli === undefined && out.pending.cli !== true,
    'R6 no-write convergence detaches dependent draft; blur blocked, explicit reconfirm and C dispatch',
    JSON.stringify({ detached, blurBlocked, dispatchedB, calls, final: out.snapshot?.value?.codexBin, err: out.errors, pending: out.pending }))
  ctl.dispose()
}

// Gap 4: revocation invalidates the authorization epoch for older describes,
// dispatches and late ACKs; a newer trusted writable snapshot can re-authorize new work.
{
  // Dispatched A + late writable ACK after readonly must not restore writability.
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = []; let release
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    mutate(_ns, ops) { calls.push(ops[0].value); return new Promise(resolve => { release = resolve }) },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.editCli('/A'); ctl.commitCli(); await waitFor(() => calls.length === 1)
  rev = 2; state = { ...state, writable: false }; ctl.acceptExternal(snapshot())
  rev = 3; const late = { ...snapshot(), revision: 3, writable: true, value: { ...snapshot().value, codexBin: '/A' }, userCodexBin: '/A' }
  release({ ok: true, value: late }); await new Promise(resolve => setTimeout(resolve, 30))
  const out = ctl.getState()
  check(out.snapshot?.writable === false && out.snapshot?.revision === 2 && out.pending.cli !== true && calls.join() === '/A',
    'R6 revocation blocks dispatched late ACK from restoring writability', JSON.stringify({ calls, rev: out.snapshot?.revision, writable: out.snapshot?.writable, pending: out.pending }))
  // New trusted writable snapshot re-authorizes new work.
  rev = 4; state = { ...state, writable: true }; ctl.acceptExternal(snapshot())
  ctl.editCli('/B'); ctl.commitCli(); await waitFor(() => calls.length === 2)
  rev = 5; state = { ...state, value: { ...state.value, codexBin: '/B' }, userCodexBin: '/B' }; release({ ok: true, value: snapshot() })
  await ctl.whenIdle()
  const reopened = ctl.getState()
  check(reopened.snapshot?.writable === true && reopened.snapshot?.value?.codexBin === '/B' && calls.join() === '/A,/B' && reopened.errors.cli === undefined,
    'R6 newer trusted writable snapshot re-authorizes subsequent work', JSON.stringify({ calls, value: reopened.snapshot?.value?.codexBin, err: reopened.errors }))
  ctl.dispose()
}
{
  // Old pre-write describe returning a newer writable snapshot after readonly must not dispatch.
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = []; let releaseDescribe
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  let hold = false
  const host = {
    async describe() {
      if (hold) { hold = false; return new Promise(resolve => { releaseDescribe = resolve }) }
      return { ok: true, value: snapshot() }
    },
    async mutate(_ns, ops) { calls.push(ops[0].value); return { ok: true, value: snapshot() } },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); hold = true; ctl.editCli('/A'); ctl.commitCli(); await waitFor(() => typeof releaseDescribe === 'function')
  rev = 2; state = { ...state, writable: false }; ctl.acceptExternal(snapshot())
  const newer = { ...snapshot(), revision: 3, writable: true }
  releaseDescribe({ ok: true, value: newer }); await new Promise(resolve => setTimeout(resolve, 40))
  const out = ctl.getState()
  check(calls.length === 0 && out.snapshot?.writable === false && out.snapshot?.revision === 2 && out.pending.cli !== true,
    'R6 revocation blocks old pre-write describe returning newer writable snapshot from dispatch', JSON.stringify({ calls, rev: out.snapshot?.revision, writable: out.snapshot?.writable, pending: out.pending }))
  ctl.dispose()
}
{
  // Revocation during retry pre-write describe blocks the retry dispatch.
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = []; let releaseRetryDescribe
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  let describeCount = 0
  const host = {
    async describe() {
      describeCount += 1
      if (describeCount === 3) return new Promise(resolve => { releaseRetryDescribe = resolve })
      return { ok: true, value: snapshot() }
    },
    async mutate(_ns, ops) { calls.push(ops[0].value); return { ok: false, error: { code: 'settings/conflict' } } },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.editCli('/A'); ctl.commitCli()
  await waitFor(() => typeof releaseRetryDescribe === 'function')
  rev = 2; state = { ...state, writable: false }; ctl.acceptExternal(snapshot())
  releaseRetryDescribe({ ok: true, value: { ...snapshot(), revision: 3, writable: true } })
  await new Promise(resolve => setTimeout(resolve, 40))
  const out = ctl.getState()
  check(calls.length === 1 && out.snapshot?.writable === false && out.snapshot?.revision === 2 && out.pending.cli !== true,
    'R6 revocation during retry describe blocks retry dispatch and keeps readonly snapshot', JSON.stringify({ calls, rev: out.snapshot?.revision, writable: out.snapshot?.writable, pending: out.pending }))
  ctl.dispose()
}

// Three-intent chain with A's event arriving after B is committed but before C:
// A's event must not detach C from the newer queued/active B intent.
async function runThreeIntentCase({ phase, bOutcome }) {
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = [], pending = []
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    mutate(_ns, ops) {
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      return new Promise(resolve => pending.push({ ops: structuredClone(ops), resolve }))
    },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start()
  ctl.editCli('/A'); ctl.commitCli(); await waitFor(() => pending.length === 1)
  ctl.editCli('/B'); ctl.commitCli()
  rev = 2; state = structuredClone({ ...state, value: { ...state.value, codexBin: '/A' }, userCodexBin: '/A' })
  ctl.acceptExternal(snapshot())
  const ackA = snapshot()
  if (phase === 'dispatched') {
    pending[0].resolve({ ok: true, value: ackA })
    await waitFor(() => pending.length === 2, 250)
  }
  ctl.editCli('/C'); ctl.commitCli()
  if (phase === 'queued') pending[0].resolve({ ok: true, value: ackA })
  const bDispatched = await waitFor(() => pending.length === 2, 250)
  if (bDispatched) {
    if (bOutcome === 'success') {
      rev = 3; state = structuredClone({ ...state, value: { ...state.value, codexBin: '/B' }, userCodexBin: '/B' })
      pending[1].resolve({ ok: true, value: snapshot() })
    } else pending[1].resolve({ ok: false, error: { code: 'settings/rejected' } })
  }
  await waitFor(() => pending.length === 3 || !ctl.getState().busy, 250)
  const cDispatched = pending.length === 3
  if (cDispatched) {
    rev = 4; state = structuredClone({ ...state, value: { ...state.value, codexBin: '/C' }, userCodexBin: '/C' })
    pending[2].resolve({ ok: true, value: snapshot() })
  }
  await ctl.whenIdle()
  const out = ctl.getState()
  const ok = bDispatched && (bOutcome === 'success'
    ? cDispatched && calls.join() === '/A,/B,/C' && out.snapshot?.value?.codexBin === '/C' && out.errors.cli === undefined && out.pending.cli !== true
    : !cDispatched && calls.join() === '/A,/B' && out.snapshot?.value?.codexBin === '/A' && out.errors.cli !== undefined
      && out.cliDraft === '/C' && out.pending.cli !== true)
  check(ok, `R6 three-intent A-event B-${phase} B-${bOutcome} keeps C dependent on B`,
    JSON.stringify({ bDispatched, cDispatched, calls, final: out.snapshot?.value?.codexBin, err: out.errors, draft: out.cliDraft, pending: out.pending }))
  ctl.dispose()
}
await runThreeIntentCase({ phase: 'queued', bOutcome: 'success' })
await runThreeIntentCase({ phase: 'queued', bOutcome: 'rejected' })
await runThreeIntentCase({ phase: 'dispatched', bOutcome: 'success' })
await runThreeIntentCase({ phase: 'dispatched', bOutcome: 'rejected' })

// R7 #3: a draft formed before a same-effective-value source change must not
// silently overwrite the newer inherited state; models-only changes stay valid.
const inheritedBaseState = (models = []) => ({
  writable: true,
  value: { codexBin: '/base', models, injectThirdPartyProfile: false },
  baseCodexBin: '/base', cliOrigin: 'unset',
})
async function runSameValueSourceCase(mode) {
  let rev = 1
  let state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = [], pending = []
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    mutate(_ns, ops) {
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      return new Promise(resolve => pending.push({ ops: structuredClone(ops), resolve }))
    },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.restoreCliInherited(); await waitFor(() => pending.length === 1)
  const explicitBase = fullState({ value: { codexBin: '/base', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/base' })
  rev = 2; state = structuredClone(explicitBase); ctl.acceptExternal(snapshot())
  if (mode === 'after-second') {
    rev = 3; state = inheritedBaseState(['a']); ctl.acceptExternal(snapshot())
    ctl.editCli('/B'); ctl.commitCli()
  } else {
    ctl.editCli('/B')
    if (mode === 'committed-before') ctl.commitCli()
    if (mode === 'models-only') { rev = 3; state = structuredClone({ ...explicitBase, value: { ...explicitBase.value, models: ['b'] } }); ctl.acceptExternal(snapshot()) }
    else { rev = 3; state = inheritedBaseState(['a']); ctl.acceptExternal(snapshot()) }
    if (mode !== 'committed-before') ctl.commitCli()
  }
  pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
  const bDispatched = await waitFor(() => pending.length === 2, 250)
  if (bDispatched) {
    rev += 1; state = fullState({ value: { codexBin: '/B', models: ['b'], injectThirdPartyProfile: false }, userCodexBin: '/B' })
    pending[1].resolve({ ok: true, value: snapshot() })
  }
  await ctl.whenIdle()
  const out = ctl.getState()
  let ok
  if (mode === 'models-only' || mode === 'after-second') {
    ok = bDispatched && calls.join() === 'unset,/B' && out.snapshot?.value?.codexBin === '/B' && out.errors.cli === undefined && out.pending.cli !== true && out.cliDraft === undefined
  } else {
    ok = !bDispatched && calls.join() === 'unset' && out.snapshot?.cliOrigin === 'unset' && out.snapshot?.value?.codexBin === '/base'
      && out.errors.cli !== undefined && out.pending.cli !== true && (mode !== 'source-change' || out.cliDraft === '/B')
  }
  check(ok, `R7 same-value source ${mode}`, JSON.stringify({ bDispatched, calls, origin: out.snapshot?.cliOrigin, value: out.snapshot?.value?.codexBin, err: out.errors, draft: out.cliDraft, pending: out.pending }))
  ctl.dispose()
}
await runSameValueSourceCase('source-change')
await runSameValueSourceCase('models-only')
await runSameValueSourceCase('committed-before')
await runSameValueSourceCase('after-second')

// R7 #4: after an external third CLI value cancels the displayed pending state,
// a newly formed B must not bind to the stale active A; its late success or
// explicit conflict receipt must not cancel or clear B.
async function runThirdValueCase({ restore, outcome }) {
  let rev = 1
  let state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = [], pending = []
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    mutate(_ns, ops) {
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      return new Promise(resolve => pending.push({ ops: structuredClone(ops), resolve }))
    },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start()
  if (restore) ctl.restoreCliInherited()
  else { ctl.editCli('/A'); ctl.commitCli() }
  await waitFor(() => pending.length === 1)
  let ack
  if (outcome === 'success') {
    rev = 2
    state = restore
      ? fullState({ value: { codexBin: '/base', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/base', baseCodexBin: '/base' })
      : fullState({ value: { codexBin: '/A', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/A' })
    ack = snapshot()
  }
  rev = outcome === 'success' ? 3 : 2
  state = fullState({ value: { codexBin: '/third', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/third' })
  ctl.acceptExternal(snapshot())
  ctl.editCli('/B'); ctl.commitCli()
  if (outcome === 'success') pending[0].resolve({ ok: true, value: ack })
  else if (outcome === 'conflict') pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
  else pending[0].resolve({ ok: false, error: { code: 'gateway/internal' } })
  const bDispatched = await waitFor(() => pending.length === 2, 250)
  let midErrorOk = true
  if (bDispatched) {
    midErrorOk = ctl.getState().errors.cli === undefined
    rev = outcome === 'success' ? 4 : 3; state = fullState({ value: { codexBin: '/B', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/B' })
    pending[1].resolve({ ok: true, value: snapshot() })
  }
  await ctl.whenIdle()
  const out = ctl.getState()
  const ok = bDispatched && calls.join() === `${restore ? 'unset' : '/A'},/B` && out.snapshot?.value?.codexBin === '/B'
    && out.errors.cli === undefined && out.pending.cli !== true && out.cliDraft === undefined && midErrorOk
  check(ok, `R7 third-value ${restore ? 'restore' : 'set'} then old ${outcome} keeps new B`, JSON.stringify({ bDispatched, midErrorOk, calls, value: out.snapshot?.value?.codexBin, err: out.errors, draft: out.cliDraft, pending: out.pending }))
  ctl.dispose()
}
for (const restore of [false, true]) for (const outcome of ['success', 'conflict', 'unknown']) await runThirdValueCase({ restore, outcome })

// R7 #4b: third value arrives while the old intent's conflict retry is in flight;
// a late retry success ACK or unknown receipt must not cancel new B.
async function runThirdValueRetryCase({ restore, outcome }) {
  let rev = 1
  let state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = [], pending = []
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    mutate(_ns, ops) {
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      if (calls.length === 1) return Promise.resolve({ ok: false, error: { code: 'settings/conflict' } })
      return new Promise(resolve => pending.push({ ops: structuredClone(ops), resolve }))
    },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start()
  if (restore) ctl.restoreCliInherited(); else { ctl.editCli('/A'); ctl.commitCli() }
  await waitFor(() => pending.length === 1)
  let ack
  if (outcome === 'success') {
    rev = 2
    state = restore
      ? fullState({ value: { codexBin: '/base', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/base', baseCodexBin: '/base' })
      : fullState({ value: { codexBin: '/A', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/A' })
    ack = snapshot()
  }
  rev = outcome === 'success' ? 3 : 2
  state = fullState({ value: { codexBin: '/third', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/third' })
  ctl.acceptExternal(snapshot())
  ctl.editCli('/B'); ctl.commitCli()
  pending[0].resolve(outcome === 'success' ? { ok: true, value: ack } : { ok: false, error: { code: 'gateway/internal' } })
  const bDispatched = await waitFor(() => pending.length === 2, 250)
  let midErrorOk = true
  if (bDispatched) {
    midErrorOk = ctl.getState().errors.cli === undefined
    rev = outcome === 'success' ? 4 : 3
    state = fullState({ value: { codexBin: '/B', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/B' })
    pending[1].resolve({ ok: true, value: snapshot() })
  }
  await ctl.whenIdle()
  const out = ctl.getState()
  const first = restore ? 'unset' : '/A'
  const expected = `${first},${first},/B`
  const ok = bDispatched && calls.join() === expected && out.snapshot?.value?.codexBin === '/B'
    && out.errors.cli === undefined && out.pending.cli !== true && out.cliDraft === undefined && midErrorOk
  check(ok, `R7 third-value during ${restore ? 'restore' : 'set'} conflict retry, old retry ${outcome} keeps new B`, JSON.stringify({ bDispatched, midErrorOk, calls, expected, value: out.snapshot?.value?.codexBin, err: out.errors, draft: out.cliDraft, pending: out.pending }))
  ctl.dispose()
}
await runThirdValueRetryCase({ restore: false, outcome: 'unknown' })
await runThirdValueRetryCase({ restore: true, outcome: 'success' })

// R7 #5: A's rejection must not suppress an independent B or a draft C that
// depends on B; B success should let C commit on blur or Enter.
async function runUnrelatedPredecessorCase({ bOutcome, action }) {
  let rev = 1
  let state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = [], pending = []
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    mutate(_ns, ops) {
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      return new Promise(resolve => pending.push({ ops: structuredClone(ops), resolve }))
    },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.restoreCliInherited(); await waitFor(() => pending.length === 1)
  const explicitBase = fullState({ value: { codexBin: '/base', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/base' })
  rev = 2; state = structuredClone(explicitBase); ctl.acceptExternal(snapshot())
  ctl.editCli('/B'); ctl.commitCli()
  ctl.editCli('/C')
  pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
  const bDispatched = await waitFor(() => pending.length === 2, 250)
  if (bDispatched) {
    if (bOutcome === 'success') {
      rev = 3; state = fullState({ value: { codexBin: '/B', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/B' })
      pending[1].resolve({ ok: true, value: snapshot() })
    } else pending[1].resolve({ ok: false, error: { code: 'settings/rejected' } })
  }
  await waitFor(() => !ctl.getState().busy, 250)
  if (bOutcome === 'success') {
    ctl.commitCli(action === 'Enter')
    const cDispatched = await waitFor(() => pending.length === 3, 250)
    if (cDispatched) {
      rev = 4; state = fullState({ value: { codexBin: '/C', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/C' })
      pending[2].resolve({ ok: true, value: snapshot() })
    }
    await ctl.whenIdle()
    const out = ctl.getState()
    check(cDispatched && calls.join() === 'unset,/B,/C' && out.snapshot?.value?.codexBin === '/C' && out.errors.cli === undefined && out.pending.cli !== true && out.cliDraft === undefined,
      `R7 unrelated A reject, B success, C ${action} commits`,
      JSON.stringify({ bDispatched, cDispatched, calls, value: out.snapshot?.value?.codexBin, err: out.errors, draft: out.cliDraft, pending: out.pending }))
  } else if (action === 'Enter') {
    ctl.commitCli(true)
    const cDispatched = await waitFor(() => pending.length === 3, 250)
    if (cDispatched) {
      rev = 4; state = fullState({ value: { codexBin: '/C', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/C' })
      pending[2].resolve({ ok: true, value: snapshot() })
    }
    await ctl.whenIdle()
    const out = ctl.getState()
    check(cDispatched && calls.join() === 'unset,/B,/C' && out.snapshot?.value?.codexBin === '/C' && out.errors.cli === undefined && out.pending.cli !== true && out.cliDraft === undefined,
      'R7 unrelated A reject, B rejected, C explicit Enter reconfirms and writes',
      JSON.stringify({ bDispatched, cDispatched, calls, value: out.snapshot?.value?.codexBin, err: out.errors, draft: out.cliDraft, pending: out.pending }))
  } else {
    ctl.commitCli(false)
    await new Promise(resolve => setTimeout(resolve, 30))
    await ctl.whenIdle()
    const out = ctl.getState()
    check(calls.join() === 'unset,/B' && out.snapshot?.value?.codexBin === '/base' && out.errors.cli !== undefined && out.cliDraft === '/C' && out.pending.cli !== true,
      'R7 unrelated A reject, B rejected, C blur not written and draft kept',
      JSON.stringify({ bDispatched, calls, value: out.snapshot?.value?.codexBin, err: out.errors, draft: out.cliDraft, pending: out.pending }))
  }
  ctl.dispose()
}
await runUnrelatedPredecessorCase({ bOutcome: 'success', action: 'blur' })
await runUnrelatedPredecessorCase({ bOutcome: 'success', action: 'Enter' })
await runUnrelatedPredecessorCase({ bOutcome: 'rejected', action: 'blur' })
await runUnrelatedPredecessorCase({ bOutcome: 'rejected', action: 'Enter' })

// Step 4 adjacent regressions: own matching event must not look like external edit;
// a new draft started after that event gets a fresh baseline; re-editing an
// invalidated draft also recaptures its baseline and dependency identity.
{
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = [], pending = []
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    mutate(_ns, ops) { calls.push(ops[0].value); return new Promise(resolve => pending.push({ resolve })) },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.editCli('/A'); ctl.commitCli(); await waitFor(() => pending.length === 1)
  rev = 2; state = fullState({ value: { codexBin: '/A', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/A' })
  ctl.acceptExternal(snapshot())
  const mid = ctl.getState()
  const ownEventOk = mid.errors.cli === undefined && mid.pending.cli === true && mid.optimistic.cli === '/A' && mid.cliDraft === '/A'
  // New independent draft after the displayed event, submitted only after A conflict.
  ctl.editCli('/B')
  pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
  await waitFor(() => !ctl.getState().busy, 250)
  ctl.commitCli(true)
  const bDispatched = await waitFor(() => pending.length === 2, 250)
  if (bDispatched) {
    rev = 3; state = fullState({ value: { codexBin: '/B', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/B' })
    pending[1].resolve({ ok: true, value: snapshot() })
  }
  await ctl.whenIdle()
  const out = ctl.getState()
  check(ownEventOk && bDispatched && calls.join() === '/A,/B' && out.snapshot?.value?.codexBin === '/B' && out.errors.cli === undefined && out.cliDraft === undefined && out.pending.cli !== true,
    'R7 own matching event stays clean and new post-event draft B can commit after A conflict',
    JSON.stringify({ ownEventOk, midErr: mid.errors, midDraft: mid.cliDraft, bDispatched, calls, value: out.snapshot?.value?.codexBin, err: out.errors, draft: out.cliDraft, pending: out.pending }))
  ctl.dispose()
}
{
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = [], pending = []
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    mutate(_ns, ops) { calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value); return new Promise(resolve => pending.push({ resolve })) },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.restoreCliInherited(); await waitFor(() => pending.length === 1)
  const explicitBase = fullState({ value: { codexBin: '/base', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/base' })
  rev = 2; state = structuredClone(explicitBase); ctl.acceptExternal(snapshot())
  ctl.editCli('/B')
  rev = 3; state = inheritedBaseState(['a']); ctl.acceptExternal(snapshot())
  pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
  await waitFor(() => !ctl.getState().busy, 250)
  ctl.editCli('/B2'); ctl.commitCli(true)
  const bDispatched = await waitFor(() => pending.length === 2, 250)
  if (bDispatched) {
    rev = 4; state = fullState({ value: { codexBin: '/B2', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/B2' })
    pending[1].resolve({ ok: true, value: snapshot() })
  }
  await ctl.whenIdle()
  const out = ctl.getState()
  check(bDispatched && calls.join() === 'unset,/B2' && out.snapshot?.value?.codexBin === '/B2' && out.errors.cli === undefined && out.cliDraft === undefined && out.pending.cli !== true,
    'R7 re-edit after source invalidation recaptures baseline and commits B2',
    JSON.stringify({ bDispatched, calls, value: out.snapshot?.value?.codexBin, origin: out.snapshot?.cliOrigin, err: out.errors, draft: out.cliDraft, pending: out.pending }))
  ctl.dispose()
}

// Step 5 #9: retry replays the original intent only while the displayed draft
// still matches that target; stale retry callbacks must not dispatch.
async function runStaleRetryCase(mode) {
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  let rejectOnce = true
  const calls = [], pending = []
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    mutate(_ns, ops) {
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      if (rejectOnce) { rejectOnce = false; return Promise.resolve({ ok: false, error: { code: 'settings/rejected' } }) }
      return new Promise(resolve => pending.push({ resolve }))
    },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start()
  if (mode.startsWith('restore')) ctl.restoreCliInherited()
  else if (mode === 'empty-target-retry-same') { ctl.editCli(''); ctl.commitCli() }
  else { ctl.editCli('/A'); ctl.commitCli() }
  await ctl.whenIdle()
  const staleModes = ['set-new-draft', 'set-empty', 'restore-new-draft', 'restore-empty', 'restore-whitespace']
  if (staleModes.includes(mode)) {
    const draft = mode === 'set-empty' || mode === 'restore-empty' ? '' : mode === 'restore-whitespace' ? '   ' : '/B'
    ctl.editCli(draft)
    ctl.retry('cli')
    await new Promise(resolve => setTimeout(resolve, 20))
    const firstCall = mode.startsWith('restore') ? 'unset' : '/A'
    const staleBlocked = pending.length === 0 && JSON.stringify(calls) === JSON.stringify([firstCall])
    if (mode !== 'restore-new-draft' && !mode.startsWith('set-new')) {
      const held = ctl.getState()
      ctl.dispose()
      return { ok: staleBlocked && held.errors.cli?.code === 'settings/rejected' && held.cliDraft === draft, calls, staleBlocked, draft: held.cliDraft }
    }
    ctl.commitCli(true)
    const dispatched = await waitFor(() => pending.length === 1, 250)
    if (dispatched) {
      rev += 1; state = fullState({ value: { codexBin: '/B', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/B' })
      pending[0].resolve({ ok: true, value: snapshot() })
    }
    await ctl.whenIdle()
    const out = ctl.getState()
    const expected = mode === 'restore-new-draft' ? ['unset', '/B'] : ['/A', '/B']
    const ok = staleBlocked && dispatched && JSON.stringify(calls) === JSON.stringify(expected) && out.snapshot?.value?.codexBin === '/B' && out.errors.cli === undefined && out.pending.cli !== true
    ctl.dispose()
    return { ok, calls, dispatched, final: out.snapshot?.value?.codexBin, err: out.errors }
  }
  ctl.retry('cli')
  const dispatched = await waitFor(() => pending.length === 1, 250)
  if (mode === 'double-retry') ctl.retry('cli')
  await new Promise(resolve => setTimeout(resolve, 20))
  const expectedCalls = mode === 'restore-retry-same' ? ['unset', 'unset'] : mode === 'empty-target-retry-same' ? ['', ''] : ['/A', '/A']
  const once = dispatched && pending.length === 1 && JSON.stringify(calls) === JSON.stringify(expectedCalls)
  if (dispatched) {
    const resultBin = mode === 'restore-retry-same' ? '/base' : mode === 'empty-target-retry-same' ? '' : '/A'
    rev += 1; state = fullState({ value: { codexBin: resultBin, models: ['a'], injectThirdPartyProfile: false }, userCodexBin: resultBin, ...(mode === 'restore-retry-same' ? { baseCodexBin: '/base' } : {}) })
    pending[0].resolve({ ok: true, value: snapshot() })
  }
  await ctl.whenIdle()
  const out = ctl.getState()
  const expectedFinal = mode === 'restore-retry-same' ? '/base' : mode === 'empty-target-retry-same' ? '' : '/A'
  const ok = once && out.snapshot?.value?.codexBin === expectedFinal && out.errors.cli === undefined && out.pending.cli !== true
  ctl.dispose()
  return { ok, calls, pending: pending.length, final: out.snapshot?.value?.codexBin }
}
for (const mode of ['set-new-draft', 'set-empty', 'restore-new-draft', 'restore-empty', 'restore-whitespace', 'restore-retry-same', 'empty-target-retry-same', 'double-retry']) {
  const result = await runStaleRetryCase(mode)
  check(result.ok, `R7 retry target contract ${mode}`, JSON.stringify(result))
}

// Step 7 B5-3 residual: lost-ACK reconciliation (first attempt or conflict retry)
// is another latest-snapshot update and must invalidate an independent draft whose
// formation baseline changed by source, without overwriting its baseline/error.
async function runLostAckDraftCase({ retry, timing }) {
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = [], pending = []
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    mutate(_ns, ops) {
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      if (retry && calls.length === 1) return Promise.resolve({ ok: false, error: { code: 'settings/conflict' } })
      return new Promise(resolve => pending.push({ resolve }))
    },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.restoreCliInherited(); await waitFor(() => pending.length === 1, 250)
  const explicitBase = fullState({ value: { codexBin: '/base', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/base' })
  rev = 2; state = structuredClone(explicitBase); ctl.acceptExternal(snapshot())
  ctl.editCli('/B')
  if (timing === 'models') {
    rev = 3; state = structuredClone({ ...explicitBase, value: { ...explicitBase.value, models: ['b'] } })
  } else {
    rev = 3; state = inheritedBaseState(['a'])
  }
  if (timing === 'event-first' || timing === 'models') ctl.acceptExternal(snapshot())
  pending[0].resolve({ ok: false, error: { code: 'gateway/internal' } })
  await waitFor(() => !ctl.getState().busy, 300)
  if (timing === 'read-first') ctl.acceptExternal(snapshot())
  const afterOld = ctl.getState()
  const oldTerminal = !afterOld.pending.cli && afterOld.errors.cli !== undefined
  ctl.commitCli(false)
  if (timing === 'models') {
    const bDispatched = await waitFor(() => pending.length === 2, 250)
    if (bDispatched) {
      rev = 4; state = fullState({ value: { codexBin: '/B', models: ['b'], injectThirdPartyProfile: false }, userCodexBin: '/B' })
      pending[1].resolve({ ok: true, value: snapshot() })
    }
    await ctl.whenIdle()
    const out = ctl.getState()
    const expected = retry ? ['unset', 'unset', '/B'] : ['unset', '/B']
    const ok = bDispatched && JSON.stringify(calls) === JSON.stringify(expected) && out.snapshot?.value?.codexBin === '/B' && out.errors.cli === undefined && out.cliDraft === undefined && out.pending.cli !== true
    ctl.dispose()
    return { ok, calls, bDispatched, afterOldErr: afterOld.errors.cli?.code, final: out.snapshot?.value?.codexBin, err: out.errors }
  }
  await new Promise(resolve => setTimeout(resolve, 30))
  const out = ctl.getState()
  const expectedCalls = retry ? ['unset', 'unset'] : ['unset']
  const ok = oldTerminal && afterOld.cliDraft === '/B' && afterOld.errors.cli?.code === 'external-edit'
    && JSON.stringify(calls) === JSON.stringify(expectedCalls) && pending.length === 1
    && out.snapshot?.cliOrigin === 'unset' && out.errors.cli?.code === 'external-edit' && out.cliDraft === '/B' && out.pending.cli !== true
  ctl.dispose()
  return { ok, calls, afterOldErr: afterOld.errors.cli?.code, finalOrigin: out.snapshot?.cliOrigin, err: out.errors, draft: out.cliDraft, pending: out.pending }
}
for (const spec of [
  { retry: false, timing: 'read-first' },
  { retry: false, timing: 'event-first' },
  { retry: false, timing: 'models' },
  { retry: true, timing: 'read-first' },
  { retry: true, timing: 'event-first' },
]) {
  const result = await runLostAckDraftCase(spec)
  check(result.ok, `R7 lost-ACK ${spec.retry ? 'retry' : 'first'} ${spec.timing} preserves independent draft baseline`, JSON.stringify(result))
}

// Step 2 R8 B5-3a: ordinary set in flight, matching event r2, independent draft,
// then source-only change to inherited r3. The draft must survive as invalidated,
// not be cleared as if r3 were a third external value.
async function runOrdinarySetSourceCase(mode) {
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = [], pending = []
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    mutate(_ns, ops) {
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      return new Promise(resolve => pending.push({ resolve }))
    },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.editCli('/base'); ctl.commitCli(); const entered = await waitFor(() => pending.length === 1, 250)
  rev = 2; state = fullState({ value: { codexBin: '/base', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/base', baseCodexBin: '/base' })
  const ack = snapshot()
  ctl.acceptExternal(snapshot())
  const draftText = mode.startsWith('set-whitespace') ? ' /base ' : '/B'
  ctl.editCli(draftText)
  if (mode === 'set-whitespace-nochange' || mode === 'set-whitespace-models') {
    if (mode === 'set-whitespace-models') {
      rev = 3; state = fullState({ value: { codexBin: '/base', models: ['b'], injectThirdPartyProfile: false }, userCodexBin: '/base', baseCodexBin: '/base' })
      ctl.acceptExternal(snapshot())
    }
    const beforeAck = ctl.getState()
    const preOk = beforeAck.cliDraft === draftText && beforeAck.errors.cli === undefined
    pending[0].resolve({ ok: true, value: ack })
    await ctl.whenIdle()
    const out = ctl.getState()
    const ok = entered && preOk && out.cliDraft === draftText && out.errors.cli === undefined && out.pending.cli !== true && JSON.stringify(calls) === JSON.stringify(['/base'])
    ctl.dispose()
    return { ok, calls, entered, preOk, draftBefore: beforeAck.cliDraft, draftAfter: out.cliDraft, err: out.errors, pending: out.pending }
  }
  if (mode === 'set-models') {
    rev = 3; state = fullState({ value: { codexBin: '/base', models: ['b'], injectThirdPartyProfile: false }, userCodexBin: '/base', baseCodexBin: '/base' })
    ctl.acceptExternal(snapshot())
    pending[0].resolve({ ok: true, value: ack })
    await ctl.whenIdle()
    const before = ctl.getState()
    const preserved = before.cliDraft === draftText && before.errors.cli === undefined && before.pending.cli !== true
    ctl.commitCli(false)
    const bDispatched = await waitFor(() => pending.length === 2, 250)
    if (bDispatched) {
      rev = 4; state = fullState({ value: { codexBin: '/B', models: ['b'], injectThirdPartyProfile: false }, userCodexBin: '/B', baseCodexBin: '/base' })
      pending[1].resolve({ ok: true, value: snapshot() })
    }
    await ctl.whenIdle()
    const out = ctl.getState()
    const ok = entered && preserved && bDispatched && JSON.stringify(calls) === JSON.stringify(['/base', '/B']) && out.snapshot?.value?.codexBin === '/B' && out.errors.cli === undefined && out.cliDraft === undefined && out.pending.cli !== true
    ctl.dispose()
    return { ok, calls, preserved, bDispatched, final: out.snapshot?.value?.codexBin, err: out.errors, draft: out.cliDraft }
  }
  rev = 3; state = inheritedBaseState([])
  if (mode !== 'set-read-lost') ctl.acceptExternal(snapshot())
  if (mode === 'set-success' || mode === 'set-whitespace-success') pending[0].resolve({ ok: true, value: ack })
  else if (mode === 'set-conflict') pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
  else pending[0].resolve({ ok: false, error: { code: 'gateway/internal' } })
  const idle = await waitFor(() => !ctl.getState().busy, 300)
  if (mode === 'set-read-lost') ctl.acceptExternal(snapshot())
  await new Promise(resolve => setTimeout(resolve, 20))
  const held = ctl.getState()
  const heldFlags = { invalidated: ctl.cliDraftInvalidated, reconfirm: ctl.cliNeedsReconfirm }
  const heldOk = entered && idle && held.cliDraft === draftText && held.errors.cli?.code === 'external-edit' && held.pending.cli !== true && calls.length === 1 && heldFlags.invalidated === true && heldFlags.reconfirm === true
  ctl.commitCli(false); ctl.commitCli(true); await new Promise(resolve => setTimeout(resolve, 30))
  const blocked = ctl.getState()
  const blockedOk = blocked.cliDraft === draftText && blocked.errors.cli?.code === 'external-edit' && calls.length === 1 && pending.length === 1
  ctl.editCli('/C'); ctl.commitCli(true)
  const cDispatched = await waitFor(() => pending.length === 2, 250)
  if (cDispatched) {
    rev = 4; state = fullState({ value: { codexBin: '/C', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/C', baseCodexBin: '/base' })
    pending[1].resolve({ ok: true, value: snapshot() })
  }
  await ctl.whenIdle()
  const out = ctl.getState()
  const ok = heldOk && blockedOk && cDispatched && JSON.stringify(calls) === JSON.stringify(['/base', '/C']) && out.snapshot?.value?.codexBin === '/C' && out.errors.cli === undefined && out.cliDraft === undefined && out.pending.cli !== true
  ctl.dispose()
  return { ok, calls, entered, idle, heldOk, blockedOk, cDispatched, heldFlags, heldErr: held.errors.cli?.code, heldDraft: held.cliDraft, final: out.snapshot?.value?.codexBin, err: out.errors, draft: out.cliDraft, pending: out.pending }
}
for (const mode of ['set-success', 'set-conflict', 'set-lost', 'set-read-lost', 'set-models', 'set-whitespace-success', 'set-whitespace-nochange', 'set-whitespace-models']) {
  const result = await runOrdinarySetSourceCase(mode)
  check(result.ok, `R8 ordinary set source ${mode}`, JSON.stringify(result))
}
{
  // Step 4 non-blocking boundary: after an invalidated independent draft on a
  // source round-trip, re-editing to the Host's current explicit value and
  // submitting is a zero-write resolution; stale external-edit must clear.
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = [], pending = []
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    mutate(_ns, ops) { calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value); return new Promise(resolve => pending.push({ resolve })) },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.editCli('/base'); ctl.commitCli(); const entered = await waitFor(() => pending.length === 1, 250)
  rev = 2; state = fullState({ value: { codexBin: '/base', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/base', baseCodexBin: '/base' })
  ctl.acceptExternal(snapshot())
  ctl.editCli('/B')
  rev = 3; state = inheritedBaseState([]); ctl.acceptExternal(snapshot())
  rev = 4; state = fullState({ value: { codexBin: '/base', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/base', baseCodexBin: '/base' }); ctl.acceptExternal(snapshot())
  const before = ctl.getState()
  const beforeOk = entered && before.cliDraft === '/B' && before.errors.cli?.code === 'external-edit' && ctl.cliDraftInvalidated === true
  ctl.editCli('/base'); ctl.commitCli(true); await new Promise(resolve => setTimeout(resolve, 30))
  const out = ctl.getState()
  const ok = beforeOk && out.cliDraft === undefined && out.errors.cli === undefined && out.pending.cli !== true && JSON.stringify(calls) === JSON.stringify(['/base'])
  ctl.dispose()
  check(ok, 'R8 re-edit Host-current explicit value clears stale external-edit with zero write', JSON.stringify({ ok, entered, beforeOk, beforeErr: before.errors.cli?.code, beforeDraft: before.cliDraft, calls, finalErr: out.errors, finalDraft: out.cliDraft, finalPending: out.pending }))
}

// Step 2 R8 B5-3b: restore in flight, source inherited -> explicit base-value
// -> inherited again, with repeated events/new revision. Invalidated draft must
// keep its external-edit until re-edited; old success/lost/conflict receipts must
// not clear it or write B.
async function runRestoreRoundTripCase(mode) {
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = [], pending = []
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    mutate(_ns, ops) {
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      return new Promise(resolve => pending.push({ resolve }))
    },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.restoreCliInherited(); const entered = await waitFor(() => pending.length === 1, 250)
  rev = 2; state = inheritedBaseState(['a'])
  const ack = snapshot()
  ctl.acceptExternal(snapshot())
  ctl.editCli('/B')
  if (mode === 'restore-models') {
    rev = 3; state = inheritedBaseState(['b'])
    ctl.acceptExternal(snapshot())
    pending[0].resolve({ ok: true, value: ack })
    await ctl.whenIdle()
    const before = ctl.getState()
    const preserved = before.cliDraft === '/B' && before.errors.cli === undefined && before.pending.cli !== true
    ctl.commitCli(false)
    const bDispatched = await waitFor(() => pending.length === 2, 250)
    if (bDispatched) {
      rev = 4; state = fullState({ value: { codexBin: '/B', models: ['b'], injectThirdPartyProfile: false }, userCodexBin: '/B', baseCodexBin: '/base' })
      pending[1].resolve({ ok: true, value: snapshot() })
    }
    await ctl.whenIdle()
    const out = ctl.getState()
    const ok = entered && preserved && bDispatched && JSON.stringify(calls) === JSON.stringify(['unset', '/B']) && out.snapshot?.value?.codexBin === '/B' && out.errors.cli === undefined && out.cliDraft === undefined && out.pending.cli !== true
    ctl.dispose()
    return { ok, calls, preserved, bDispatched, final: out.snapshot?.value?.codexBin, err: out.errors, draft: out.cliDraft }
  }
  rev = 3; state = fullState({ value: { codexBin: '/base', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/base', baseCodexBin: '/base' })
  ctl.acceptExternal(snapshot())
  const afterExplicit = ctl.getState()
  rev = 4; state = inheritedBaseState(['a'])
  ctl.acceptExternal(snapshot())
  const afterR4 = ctl.getState()
  ctl.acceptExternal(snapshot())
  const afterR4repeat = ctl.getState()
  rev = 5; ctl.acceptExternal(snapshot())
  const afterR5 = ctl.getState()
  if (mode === 'restore-success') pending[0].resolve({ ok: true, value: ack })
  else if (mode === 'restore-conflict') pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
  else pending[0].resolve({ ok: false, error: { code: 'gateway/internal' } })
  const idle = await waitFor(() => !ctl.getState().busy, 300)
  await new Promise(resolve => setTimeout(resolve, 20))
  const held = ctl.getState()
  const heldFlags = { invalidated: ctl.cliDraftInvalidated, reconfirm: ctl.cliNeedsReconfirm }
  const heldOk = afterExplicit.errors.cli?.code === 'external-edit' && afterExplicit.cliDraft === '/B'
    && afterR4.cliDraft === '/B' && afterR4.errors.cli?.code === 'external-edit'
    && afterR4repeat.cliDraft === '/B' && afterR4repeat.errors.cli?.code === 'external-edit'
    && afterR5.cliDraft === '/B' && afterR5.errors.cli?.code === 'external-edit'
    && held.cliDraft === '/B' && held.errors.cli?.code === 'external-edit' && held.pending.cli !== true
    && entered && idle && heldFlags.invalidated === true && heldFlags.reconfirm === true
  ctl.commitCli(false); ctl.commitCli(true); await new Promise(resolve => setTimeout(resolve, 30))
  const blocked = ctl.getState()
  const blockedOk = blocked.cliDraft === '/B' && blocked.errors.cli?.code === 'external-edit' && calls.length === 1 && pending.length === 1
  ctl.editCli('/C'); ctl.commitCli(true)
  const cDispatched = await waitFor(() => pending.length === 2, 250)
  if (cDispatched) {
    rev = 6; state = fullState({ value: { codexBin: '/C', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/C', baseCodexBin: '/base' })
    pending[1].resolve({ ok: true, value: snapshot() })
  }
  await ctl.whenIdle()
  const out = ctl.getState()
  const ok = heldOk && blockedOk && cDispatched && JSON.stringify(calls) === JSON.stringify(['unset', '/C']) && out.snapshot?.value?.codexBin === '/C' && out.errors.cli === undefined && out.cliDraft === undefined && out.pending.cli !== true
  ctl.dispose()
  return { ok, calls, entered, idle, heldOk, blockedOk, cDispatched, heldFlags, afterExplicitErr: afterExplicit.errors.cli?.code, afterR4Err: afterR4.errors.cli?.code, afterR4repeatErr: afterR4repeat.errors.cli?.code, afterR5Err: afterR5.errors.cli?.code, heldErr: held.errors.cli?.code, heldDraft: held.cliDraft, final: out.snapshot?.value?.codexBin, err: out.errors, draft: out.cliDraft, pending: out.pending }
}
for (const mode of ['restore-success', 'restore-lost', 'restore-conflict', 'restore-models']) {
  const result = await runRestoreRoundTripCase(mode)
  check(result.ok, `R8 restore source round-trip ${mode}`, JSON.stringify(result))
}

// Ninth-review B5-3c: once an invalidated independent draft exists, a genuine
// third effective CLI value must clear that draft and show the third value while
// keeping external-edit; same-effective source changes must still preserve it.
async function runInvalidatedThirdValueCase(mode) {
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = [], pending = []
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    mutate(_ns, ops) {
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      return new Promise(resolve => pending.push({ resolve }))
    },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start()
  const restore = mode.startsWith('restore')
  if (restore) ctl.restoreCliInherited()
  else { ctl.editCli('/base'); ctl.commitCli() }
  const entered = await waitFor(() => pending.length === 1, 250)
  let ack
  if (restore) {
    rev = 2; state = inheritedBaseState(['a']); ack = snapshot(); ctl.acceptExternal(snapshot())
  } else {
    rev = 2; state = fullState({ value: { codexBin: '/base', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/base', baseCodexBin: '/base' }); ack = snapshot(); ctl.acceptExternal(snapshot())
  }
  ctl.editCli('/B')
  let beforeEventOk = true
  if (restore) {
    rev = 3; state = fullState({ value: { codexBin: '/base', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/base', baseCodexBin: '/base' })
    ctl.acceptExternal(snapshot())
    if (mode === 'restore-lost-read-first') {
      rev = 4; state = fullState({ value: { codexBin: '/third', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/third', baseCodexBin: '/base' })
      pending[0].resolve({ ok: false, error: { code: 'gateway/internal' } })
      const readDone = await waitFor(() => !ctl.getState().busy, 300)
      const beforeEvent = ctl.getState()
      beforeEventOk = readDone && beforeEvent.cliDraft === undefined && beforeEvent.errors.cli?.code === 'external-edit' && beforeEvent.snapshot?.value?.codexBin === '/third' && beforeEvent.pending.cli !== true
      ctl.acceptExternal(snapshot())
    } else if (mode === 'restore-ack-before-third' || mode === 'restore-conflict-before-third') {
      pending[0].resolve(mode === 'restore-ack-before-third' ? { ok: true, value: ack } : { ok: false, error: { code: 'settings/conflict' } })
      await waitFor(() => !ctl.getState().busy, 300)
      rev = 4; state = fullState({ value: { codexBin: '/third', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/third', baseCodexBin: '/base' })
      ctl.acceptExternal(snapshot())
    } else if (mode === 'restore-event-inherited-third-before-ack' || mode === 'restore-event-explicit-third-before-ack') {
      rev = 4
      state = mode === 'restore-event-inherited-third-before-ack'
        ? { writable: true, value: { codexBin: '/third', models: ['a'], injectThirdPartyProfile: false }, baseCodexBin: '/third', cliOrigin: 'unset' }
        : fullState({ value: { codexBin: '/third', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/third', baseCodexBin: '/third' })
      ctl.acceptExternal(snapshot())
      pending[0].resolve({ ok: true, value: ack })
    } else {
      rev = 4; state = fullState({ value: { codexBin: '/third', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/third', baseCodexBin: '/base' })
      ctl.acceptExternal(snapshot())
      pending[0].resolve({ ok: true, value: ack })
    }
  } else {
    rev = 3; state = inheritedBaseState([]); ctl.acceptExternal(snapshot())
    if (mode === 'set-event-before-ack') {
      rev = 4; state = fullState({ value: { codexBin: '/third', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/third', baseCodexBin: '/base' })
      ctl.acceptExternal(snapshot())
      pending[0].resolve({ ok: true, value: ack })
    } else {
      pending[0].resolve({ ok: true, value: ack })
      await waitFor(() => !ctl.getState().busy, 300)
      rev = 4; state = fullState({ value: { codexBin: '/third', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/third', baseCodexBin: '/base' })
      ctl.acceptExternal(snapshot())
    }
  }
  await ctl.whenIdle()
  const held = ctl.getState()
  const heldOk = entered && beforeEventOk && held.cliDraft === undefined && held.errors.cli?.code === 'external-edit' && held.pending.cli !== true && held.snapshot?.value?.codexBin === '/third'
  ctl.commitCli(false); ctl.commitCli(true); await new Promise(resolve => setTimeout(resolve, 30))
  const out = ctl.getState()
  const ok = heldOk && out.cliDraft === undefined && out.errors.cli?.code === 'external-edit' && out.pending.cli !== true && out.snapshot?.value?.codexBin === '/third' && JSON.stringify(calls) === JSON.stringify([restore ? 'unset' : '/base'])
  ctl.dispose()
  return { ok, entered, beforeEventOk, heldOk, calls, heldDraft: held.cliDraft, heldErr: held.errors.cli?.code, finalValue: out.snapshot?.value?.codexBin, finalDraft: out.cliDraft, finalErr: out.errors, finalPending: out.pending }
}
for (const mode of ['set-event-before-ack', 'set-ack-before-third', 'restore-event-before-ack', 'restore-event-inherited-third-before-ack', 'restore-event-explicit-third-before-ack', 'restore-ack-before-third', 'restore-conflict-before-third', 'restore-lost-read-first']) {
  const result = await runInvalidatedThirdValueCase(mode)
  check(result.ok, `R9 third value clears invalidated draft ${mode}`, JSON.stringify(result))
}

// Final closure: withExclusive legacy-model recovery uses io.describe/io.mutate
// whose snapshot admission must share the same effective-change draft cleanup.
async function runExclusiveLegacyThirdCase(mode) {
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const pending = [], cliOps = [], allOps = []
  let mutateBehavior
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    mutate(_ns, ops) {
      const name = ops[0].op === 'unset' ? 'unset' : ops[0].path[0] === 'models' ? 'models' : ops[0].value
      allOps.push(name); if (ops[0].path[0] === 'codexBin') cliOps.push(name)
      if (mutateBehavior !== undefined) return mutateBehavior(ops)
      return new Promise(resolve => pending.push({ resolve }))
    },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.restoreCliInherited(); const entered = await waitFor(() => pending.length === 1, 250)
  rev = 2; state = inheritedBaseState(['a']); ctl.acceptExternal(snapshot())
  ctl.editCli('/B')
  rev = 3; state = fullState({ value: { codexBin: '/base', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/base', baseCodexBin: '/base' }); ctl.acceptExternal(snapshot())
  pending[0].resolve({ ok: false, error: { code: 'settings/conflict' } })
  const idleBefore = await waitFor(() => !ctl.getState().busy, 300)
  const before = ctl.getState()
  const beforeOk = idleBefore && before.cliDraft === '/B' && before.errors.cli?.code === 'external-edit' && ctl.cliDraftInvalidated === true
  if (mode === 'pre-read') {
    rev = 4; state = fullState({ value: { codexBin: '/third', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/third', baseCodexBin: '/base' })
    await ctl.withExclusive(async io => { const current = await io.describe(); return current.value.codexBin })
  } else if (mode === 'conflict') {
    mutateBehavior = async ops => {
      rev = 4; state = fullState({ value: { codexBin: '/third', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/third', baseCodexBin: '/base' })
      return { ok: false, error: { code: 'settings/conflict' } }
    }
    await ctl.withExclusive(async io => {
      const current = await io.describe()
      const reply = await io.mutate([{ op: 'set', path: ['models'], value: ['a'] }], current.revision)
      if (!reply.ok && reply.error?.code === 'settings/conflict') { try { await io.describe() } catch {} }
      return reply
    })
  } else if (mode === 'same-effective') {
    rev = 4; state = fullState({ value: { codexBin: '/base', models: ['b'], injectThirdPartyProfile: false }, userCodexBin: '/base', baseCodexBin: '/base' })
    await ctl.withExclusive(async io => { const current = await io.describe(); return current.value.models })
  } else {
    mutateBehavior = async () => {
      rev = 4; state = fullState({ value: { codexBin: '/third', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/third', baseCodexBin: '/base' })
      return { ok: true, value: snapshot() }
    }
    await ctl.withExclusive(async io => {
      const current = await io.describe()
      return io.mutate([{ op: 'set', path: ['models'], value: ['a'] }], current.revision)
    })
  }
  ctl.acceptExternal(snapshot())
  let held = ctl.getState()
  const heldOk = mode === 'same-effective'
    ? held.cliDraft === '/B' && held.errors.cli?.code === 'external-edit' && held.snapshot?.value?.models?.join() === 'b'
    : held.cliDraft === undefined && held.errors.cli?.code === 'external-edit' && held.snapshot?.value?.codexBin === '/third'
  ctl.commitCli(false); ctl.commitCli(true); await new Promise(resolve => setTimeout(resolve, 30))
  const out = ctl.getState()
  const expectedCliOps = mode === 'same-effective' || mode === 'pre-read' ? ['unset'] : ['unset']
  const expectedAllOps = mode === 'conflict' || mode === 'mutate-success' ? ['unset', 'models'] : ['unset']
  const outOk = mode === 'same-effective'
    ? out.cliDraft === '/B' && out.errors.cli?.code === 'external-edit' && out.pending.cli !== true
    : out.cliDraft === undefined && out.errors.cli?.code === 'external-edit' && out.pending.cli !== true
  const ok = entered && beforeOk && heldOk && outOk && JSON.stringify(cliOps) === JSON.stringify(expectedCliOps) && JSON.stringify(allOps) === JSON.stringify(expectedAllOps)
  ctl.dispose()
  return { ok, entered, beforeOk, heldOk, outOk, cliOps, allOps, heldDraft: held.cliDraft, heldErr: held.errors.cli?.code, finalDraft: out.cliDraft, finalErr: out.errors, finalValue: out.snapshot?.value?.codexBin, finalModels: out.snapshot?.value?.models }
}
for (const mode of ['pre-read', 'conflict', 'same-effective', 'mutate-success']) {
  const result = await runExclusiveLegacyThirdCase(mode)
  check(result.ok, `R10 exclusive legacy snapshot admission ${mode}`, JSON.stringify(result))
}

// Reauthorization before the old ACK arrives: old intent is canceled at revoke
// and must not become the predecessor of a new intent in the new auth epoch.
{
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = [], pending = []
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  const host = {
    async describe() { return { ok: true, value: snapshot() } },
    mutate(_ns, ops) {
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      return new Promise(resolve => pending.push({ ops: structuredClone(ops), resolve }))
    },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.editCli('/A'); ctl.commitCli(); await waitFor(() => pending.length === 1)
  rev = 2; state = structuredClone({ ...state, writable: false }); ctl.acceptExternal(snapshot())
  rev = 4; state = structuredClone({ ...state, writable: true }); ctl.acceptExternal(snapshot())
  ctl.editCli('/B'); ctl.commitCli()
  const oldAck = { ...snapshot(), revision: 3, writable: true, value: { ...state.value, codexBin: '/A' }, userCodexBin: '/A' }
  pending[0].resolve({ ok: true, value: oldAck })
  const bDispatched = await waitFor(() => pending.length === 2, 300)
  if (bDispatched) { rev = 5; state = structuredClone({ ...state, value: { ...state.value, codexBin: '/B' }, userCodexBin: '/B' }); pending[1].resolve({ ok: true, value: snapshot() }); await waitFor(() => !ctl.getState().busy, 200) }
  ctl.editCli('/C'); ctl.commitCli()
  const cDispatched = bDispatched && await waitFor(() => pending.length === 3, 200)
  if (cDispatched) { rev = 6; state = structuredClone({ ...state, value: { ...state.value, codexBin: '/C' }, userCodexBin: '/C' }); pending[2].resolve({ ok: true, value: snapshot() }) }
  await ctl.whenIdle()
  const out = ctl.getState()
  check(bDispatched && cDispatched && calls.join() === '/A,/B,/C' && out.snapshot?.value?.codexBin === '/C' && out.snapshot?.writable === true && out.errors.cli === undefined && out.pending.cli !== true,
    'R6 reauthorization before old ACK lets new B and C complete while old A ACK is ignored',
    JSON.stringify({ bDispatched, cDispatched, calls, final: out.snapshot?.value?.codexBin, writable: out.snapshot?.writable, err: out.errors, pending: out.pending }))
  ctl.dispose()
}

// First-failure reconciliation observes readonly: old queued B must not dispatch,
// later reauthorization must not revive it, and a new user intent still works.
{
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = [], pending = []
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  let serveReadonlyOnce = false
  const host = {
    async describe() {
      if (serveReadonlyOnce) {
        serveReadonlyOnce = false
        const readonlySnapshot = { ...snapshot(), revision: 2, writable: false }
        rev = 3; state = structuredClone({ ...state, writable: true })
        return { ok: true, value: readonlySnapshot }
      }
      return { ok: true, value: snapshot() }
    },
    mutate(_ns, ops) {
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      return new Promise(resolve => pending.push({ ops: structuredClone(ops), resolve }))
    },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.editCli('/A'); ctl.commitCli(); await waitFor(() => pending.length === 1)
  ctl.editCli('/B'); ctl.commitCli()
  rev = 2; state = structuredClone({ ...state, writable: false, value: { ...state.value, codexBin: '/A' }, userCodexBin: '/A' })
  serveReadonlyOnce = true
  pending[0].resolve({ ok: false, error: { code: 'gateway/internal' } })
  await waitFor(() => !ctl.getState().busy, 300)
  const afterReconcile = ctl.getState()
  const noB = calls.join() === '/A' && afterReconcile.snapshot?.writable === false && afterReconcile.pending.cli !== true && afterReconcile.errors.cli !== undefined
  ctl.acceptExternal(snapshot())
  await new Promise(resolve => setTimeout(resolve, 30))
  const notRevived = calls.join() === '/A' && ctl.getState().pending.cli !== true
  ctl.editCli('/C'); ctl.commitCli()
  const cDispatched = await waitFor(() => pending.length === 2, 250)
  if (cDispatched) { rev = 4; state = structuredClone({ ...state, value: { ...state.value, codexBin: '/C' }, userCodexBin: '/C' }); pending[1].resolve({ ok: true, value: snapshot() }) }
  await ctl.whenIdle()
  const out = ctl.getState()
  check(noB && notRevived && cDispatched && calls.join() === '/A,/C' && out.snapshot?.value?.codexBin === '/C' && out.errors.cli === undefined && out.pending.cli !== true,
    'R6 first reconciliation readonly cancels queued B; reauth does not revive B; new C writes',
    JSON.stringify({ noB, notRevived, cDispatched, calls, final: out.snapshot?.value?.codexBin, writable: out.snapshot?.writable, err: out.errors, pending: out.pending }))
  ctl.dispose()
}

// Retry final reconciliation observes readonly: old queued B must not dispatch.
{
  let rev = 1, state = fullState({ value: { codexBin: '/old', models: ['a'], injectThirdPartyProfile: false }, userCodexBin: '/old' })
  const calls = [], pending = []
  const snapshot = () => ({ ns: NS, revision: rev, ...structuredClone(state), value: structuredClone(state.value) })
  let callCount = 0
  let serveReadonlyOnce = false
  const host = {
    async describe() {
      if (serveReadonlyOnce) {
        serveReadonlyOnce = false
        const readonlySnapshot = { ...snapshot(), revision: 2, writable: false }
        rev = 3; state = structuredClone({ ...state, writable: true })
        return { ok: true, value: readonlySnapshot }
      }
      return { ok: true, value: snapshot() }
    },
    mutate(_ns, ops) {
      calls.push(ops[0].op === 'unset' ? 'unset' : ops[0].value)
      callCount += 1
      if (callCount === 1) return Promise.resolve({ ok: false, error: { code: 'settings/conflict' } })
      return new Promise(resolve => pending.push({ ops: structuredClone(ops), resolve }))
    },
  }
  const ctl = new SettingsController(host, { ns: NS })
  await ctl.start(); ctl.editCli('/A'); ctl.commitCli(); await waitFor(() => pending.length === 1)
  ctl.editCli('/B'); ctl.commitCli()
  rev = 2; state = structuredClone({ ...state, writable: false, value: { ...state.value, codexBin: '/A' }, userCodexBin: '/A' })
  serveReadonlyOnce = true
  pending[0].resolve({ ok: false, error: { code: 'gateway/internal' } })
  await waitFor(() => !ctl.getState().busy, 300)
  const after = ctl.getState()
  check(calls.join() === '/A,/A' && after.snapshot?.writable === false && after.pending.cli !== true && after.errors.cli !== undefined,
    'R6 retry final reconciliation readonly cancels queued B with zero B dispatch',
    JSON.stringify({ calls, final: after.snapshot?.value?.codexBin, writable: after.snapshot?.writable, err: after.errors, pending: after.pending }))
  ctl.dispose()
}

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
console.log(`TOTAL ${passed + failed} PASSED ${passed} FAILED ${failed}`)
process.exitCode = failed === 0 ? 0 : 1
