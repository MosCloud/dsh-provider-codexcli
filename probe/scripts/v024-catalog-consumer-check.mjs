#!/usr/bin/env node
import { ModelCatalog } from '../../lib/catalog.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const row = { id: 'm', model: 'm', displayName: 'M', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }], defaultReasoningEffort: 'low' }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const make = () => {
  let calls = 0; const waiters = []
  const server = { running: true, request(method, params, signal, timeout) { calls += 1; return new Promise((resolve, reject) => { const w = { aborted: false, release: () => resolve({ data: [row], nextCursor: null }), fail: () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) }; waiters.push(w); signal?.addEventListener('abort', () => { w.aborted = true; w.fail() }, { once: true }) }) } }
  const source = { instanceId: 'consumer-' + Math.random(), sourceEpoch: 1, configuredBin: 'fake', server }
  const catalog = new ModelCatalog(() => source, () => 60_000, { sharedBudgetMs: () => 2000, defaultWaitMs: () => 2000, readContextWindows: async () => new Map() })
  return { catalog, server, waiters, calls: () => calls }
}
{
  const { catalog, waiters, calls } = make(); const ac = new AbortController()
  const a = catalog.ensureFilled(500, ac.signal).then(() => 'resolved', e => ({ error: e?.name ?? 'aborted' }))
  await sleep(5); const b = catalog.ensureFilled(1000).then(() => 'resolved', e => ({ error: e?.name ?? 'aborted' }))
  await sleep(10); ac.abort(); const ra = await a; await sleep(10); const afterCancel = { calls: calls(), aborted: waiters.some(w => w.released === 'abort') }
  waiters[0].release(); const rb = await b
  check(ra?.error !== undefined && rb === 'resolved' && calls() === 1 && catalog.snapshot().status === 'ready' && Object.keys(catalog.snapshot().visibleRows[0] ?? {}).length > 0,
    'shared catalogue A cancels only its wait; B keeps the single RPC association and obtains ready snapshot', JSON.stringify({ ra, rb, calls: calls(), afterCancel }))
}
{
  const { catalog, waiters, calls } = make(); const ac = new AbortController()
  const bg = catalog.refresh(1000, { background: true })
  await sleep(5); const fg = catalog.ensureFilled(500, ac.signal).then(() => 'resolved', e => ({ error: e?.name ?? 'aborted' }))
  await sleep(10); ac.abort(); const rf = await fg; await sleep(20)
  waiters[0].release(); const rb = await bg; await sleep(10)
  check(rf?.error !== undefined && rb === true && calls() === 1 && catalog.snapshot().status === 'ready' && catalog.snapshot().visibleRows.length === 1,
    'background refresh owner keeps shared read alive after all foreground consumers cancel', JSON.stringify({ rf, rb, calls: calls(), status: catalog.snapshot().status }))
}
{
  const { catalog, waiters, calls } = make(); const ac = new AbortController()
  const only = catalog.ensureFilled(500, ac.signal).then(() => 'resolved', e => ({ error: e?.name ?? 'aborted' }))
  await sleep(10); ac.abort(); const r1 = await only
  const second = catalog.ensureFilled(500).then(() => 'resolved', e => ({ error: e?.name ?? 'aborted' }))
  await sleep(10); const newTask = calls() === 2; waiters[1]?.release(); const r2 = await second
  check(r1?.error !== undefined && newTask && r2 === 'resolved' && catalog.snapshot().visibleRows.length === 1,
    'last consumer cancellation aborts old read; a fresh task starts and succeeds normally', JSON.stringify({ r1, r2, calls: calls(), newTask }))
}
{
  const { catalog, waiters, calls } = make()
  const old = catalog.ensureFilled(500).then(() => 'resolved', e => ({ error: e?.code ?? e?.name }))
  await sleep(10); catalog.invalidate(); await sleep(10)
  const oldAborted = waiters[0]?.aborted === true
  const next = catalog.ensureFilled(500).then(() => 'resolved', e => ({ error: e?.code ?? e?.name }))
  await sleep(10); const freshIdle = waiters.length === 2 && waiters[1] !== waiters[0]; waiters[1]?.release(); const rn = await next; const ro = await old
  check(oldAborted && freshIdle && rn === 'resolved' && catalog.snapshot().status === 'ready' && calls() === 2,
    'invalidate aborts old catalogue read; new task is isolated from old finally and succeeds with fresh snapshot', JSON.stringify({ oldAborted, freshIdle, rn, ro, calls: calls() }))
}
{
  const { catalog, waiters, calls } = make(); const ac = new AbortController()
  const peer = catalog.ensureFilled(500).then(() => 'resolved', e => ({ error: e?.name ?? 'aborted' }))
  await sleep(5)
  const cancelled = catalog.refresh(0, { signal: ac.signal }).then(() => 'resolved', e => ({ error: e?.name ?? 'aborted' }))
  ac.abort(); const rc = await Promise.race([cancelled, new Promise(r => setTimeout(() => r('waiting'), 80))]); await sleep(20)
  const peerStill = waiters.length === 1 && waiters[0] && calls() === 1
  waiters[0].release(); const rp = await peer
  check(rc?.error !== undefined && peerStill && rp === 'resolved', 'refresh(0,{signal}) still wakes on cancellation while peer waits on same shared task', JSON.stringify({ rc, peerStill, rp }))
}
{
  const makeBudget = budget => {
    const calls = []
    const server = { running: true, request(method, params, signal) { let resolve, reject; const p = new Promise((res, rej) => { resolve = res; reject = rej }); const rec = { method, params, aborted: false, resolve: v => resolve(v) }; calls.push(rec); signal?.addEventListener('abort', () => { rec.aborted = true; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) }, { once: true }); return p } }
    const source = { instanceId: 'budget-' + Math.random(), sourceEpoch: 1, configuredBin: 'fake', server }
    const catalog = new ModelCatalog(() => source, () => 60_000, { sharedBudgetMs: () => budget, defaultWaitMs: () => budget + 100, readContextWindows: async () => new Map() })
    return { catalog, calls }
  }
  {
    const { catalog, calls } = makeBudget(250)
    const p = catalog.refresh(300); await sleep(20)
    const row2 = { id: 'slow', model: 'slow', displayName: 'Slow', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }], defaultReasoningEffort: 'low' }
    calls[0].resolve({ data: [row2], nextCursor: null }); const ok = await p
    check(ok === true && catalog.snapshot().status === 'ready' && catalog.snapshot().visibleRows.some(r => r.id === 'slow') && calls.length === 1,
      'normal delayed catalogue under sufficient budget yields real ready metadata', JSON.stringify({ ok, status: catalog.snapshot().status, calls: calls.length }))
  }
  {
    const { catalog, calls } = makeBudget(45)
    const p = catalog.refresh(300); await sleep(15)
    calls[0].resolve({ data: [row], nextCursor: 'page-2' }); const ok = await p
    const snap = catalog.snapshot()
    check(ok === false && snap.failure === 'timeout' && calls.length === 2 && calls[1].aborted === true && calls.every(c => c.aborted === true || c === calls[0]),
      'two-page shared budget expiry aborts unresolved second page before return and maps failure timeout', JSON.stringify({ ok, failure: snap.failure, calls: calls.map(c => ({ method: c.method, aborted: c.aborted, cursor: c.params?.cursor })) }))
  }
}
{
  const calls = []
  const server = { running: true, accepting: true, onNotification() { return () => {} }, request(method, params, signal) { let reject; const p = new Promise((_, rej) => { reject = rej }); const rec = { aborted: false }; calls.push(rec); signal?.addEventListener('abort', () => { rec.aborted = true; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) }, { once: true }); return p } }
  const source = { instanceId: 'adapter-list-budget', sourceEpoch: 1, configuredBin: 'fake', server }
  const catalog = new ModelCatalog(() => source, () => 60_000, { sharedBudgetMs: () => 25, defaultWaitMs: () => 25, readContextWindows: async () => new Map() })
  const runtime = { cwd: () => '/tmp', idleRecycleMs: () => 60_000, maxThreads: () => 4, enabledModels: () => [], ensureServer: async () => server, serverStopNotice: () => undefined, sessionRole: () => 'ordinary', sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }), catalogWaitMs: () => 25 }
  const adapter = new CodexChatAdapter({ provider: 'codex-cli-work', displayName: 'Work', serviceTier: 'default', mode: 'chat' }, () => server, catalog, runtime, 1000, { warn() {} })
  const started = Date.now(); let code
  try { await adapter.listModels('codex-cli-work') } catch (e) { code = e?.code }
  check(code === 'SERVER' && calls.length === 1 && calls[0].aborted === true && catalog.snapshot().failure === 'timeout' && Date.now() - started < 300,
    'real adapter listModels short budget aborts model/list pending before returning SERVER and records timeout', JSON.stringify({ code, calls, failure: catalog.snapshot().failure, elapsed: Date.now() - started }))
}
// Partial retry wait cancellation: aborting a foreground waiter leaves the background-owned retry alive.
{
  const realNow = Date.now
  let now = 2_000_000
  Date.now = () => now
  try {
    let calls = 0
    let release
    let rpcSignal
    const gate = new Promise(resolve => { release = resolve })
    const second = { ...row, id: 'n', model: 'n', displayName: 'N' }
    const server = {
      running: true,
      async request(method, params, signal) {
        calls += 1
        if (calls <= 2) return { data: [row], nextCursor: 'loop' }
        rpcSignal = signal
        await gate
        return { data: [row, second], nextCursor: null }
      },
    }
    const source = { instanceId: 'retry-cancel', sourceEpoch: 1, configuredBin: 'fake', server }
    const catalog = new ModelCatalog(() => source, () => 60_000, { sharedBudgetMs: () => 2000, defaultWaitMs: () => 2000, readContextWindows: async () => new Map() })
    await catalog.refresh()
    check(catalog.snapshot().status === 'partial' && catalog.snapshot().fresh === false && calls === 2,
      'partial retry setup stays display-only non-fresh with bounded self-loop RPCs', JSON.stringify({ status: catalog.snapshot().status, fresh: catalog.snapshot().fresh, calls }))
    now += 15_000
    const bg = catalog.refreshIfStale()
    await sleep(10)
    const ac = new AbortController()
    const fg = catalog.refresh(500, { signal: ac.signal }).then(() => 'resolved', e => ({ name: e?.name, code: e?.code }))
    await sleep(5)
    ac.abort()
    const cancelled = await Promise.race([fg, sleep(100).then(() => 'waiting')])
    await sleep(5)
    check(cancelled?.name === 'AbortError' && rpcSignal?.aborted === false && calls === 3,
      'cancelling a foreground waiter on partial retry only removes that wait; background retry RPC stays alive',
      JSON.stringify({ cancelled, rpcAborted: rpcSignal?.aborted, calls }))
    release()
    await bg
    const snap = catalog.snapshot()
    check(snap.status === 'ready' && snap.fresh === true && snap.complete === true && snap.visibleRows.map(r => r.id).join(',') === 'm,n' && calls === 3,
      'background-owned partial retry completes after caller cancellation and commits fresh complete rows',
      JSON.stringify({ status: snap.status, fresh: snap.fresh, rows: snap.visibleRows.map(r => r.id), calls }))
  } finally {
    Date.now = realNow
  }
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
