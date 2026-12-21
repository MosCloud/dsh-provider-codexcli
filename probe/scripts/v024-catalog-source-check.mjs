#!/usr/bin/env node
// Step 6: catalog source/epoch/generation isolation and shared read-only snapshot contract.
const { ModelCatalog: Catalog } = await import('../../lib/catalog.js')
const { CodexChatAdapter } = await import('../../lib/adapter.js')
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const fullRow = (id, model = id, extra = {}) => ({
  id, model, displayName: `Name ${id}`, hidden: false,
  supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }, { reasoningEffort: 'high', description: 'high' }],
  defaultReasoningEffort: 'low', ...extra,
})
class FakeServer {
  constructor({ pages, requestHook, running = true } = {}) {
    this.pages = pages ?? [{ data: [fullRow('a'), fullRow('b')], nextCursor: null }]
    this.requestHook = requestHook
    this.running = running
    this.requests = []
    this.calls = 0
  }
  async request(method, params, signal) {
    if (method !== 'model/list') throw new Error(`unexpected ${method}`)
    this.calls += 1
    if (this.requestHook) return await this.requestHook(this, params, this.calls, signal)
    const index = typeof params.cursor === 'string' ? Number(params.cursor) : 0
    return structuredClone(this.pages[index] ?? { data: [], nextCursor: null })
  }
}
const source = (server, epoch = 1, instanceId = 'inst-1', routes = [{ provider: 'work', mode: 'chat' }, { provider: 'agent', mode: 'agent' }]) => ({ instanceId, configuredBin: 'codex', sourceEpoch: epoch, server, routes })
const model = (serve, ttl = () => 60_000, options = {}) => new Catalog(serve, ttl, options)
const makeCat = (serverOptions, ttl = () => 60_000, options = {}) => { const srv = new FakeServer(serverOptions); return { srv, cat: model(() => source(srv), ttl, options) } }

// 1. Happy single explicit-nextCursor:null page; route/row contract; immutable copy.
{
  const server = new FakeServer({ pages: [{ data: [fullRow('a'), fullRow('b', 'exec-b')], nextCursor: null }] })
  const cat = model(() => source(server))
  check(await cat.refresh() === true, 'complete single page refresh returns true')
  const snap = cat.snapshot()
  check(snap.status === 'ready' && snap.complete === true && snap.fresh === true && snap.instanceId === 'inst-1' && snap.sourceEpoch === 1
    && snap.snapshotGeneration >= 1 && JSON.stringify(snap.routes) === JSON.stringify([{ provider: 'work', mode: 'chat' }, { provider: 'agent', mode: 'agent' }])
    && JSON.stringify(snap.visibleRows.map(r => r.id)) === JSON.stringify(['a', 'exec-b'])
    && snap.visibleRows.every(r => typeof r.name === 'string' && r.defaultEffort === 'low' && r.efforts.includes('high')),
  'ready snapshot carries identity/generation/routes/visible rows with execution id = wire model', JSON.stringify(snap))
  check(!('configuredBin' in snap) && !('server' in snap) && !('cursor' in snap) && !JSON.stringify(snap).includes('stdout'), 'snapshot does not expose binary/internal child/cursor/stderr')
  snap.visibleRows[0].efforts.push('bad'); snap.routes.push({ provider: 'hack', mode: 'chat' })
  const again = cat.snapshot()
  check(again.visibleRows[0].efforts.length === 2 && again.routes.length === 2, 'snapshot returns immutable defensive copies')
  check(cat.resolve('p', 'exec-b')?.id === 'exec-b' && cat.resolve('p', 'b') === undefined,
    'wire id is not a second executable alias when model differs')
}
// 1b. Live-child check, cold/invalidated routes from current source, shared budget includes cache read.
{
  const server = new FakeServer()
  let routes = [{ provider: 'work', mode: 'chat' }]
  const cat = new Catalog(() => ({ ...source(server), routes }), () => 60_000)
  await cat.refresh()
  check(cat.snapshot().routes.length === 1 && cat.snapshot().status === 'ready', 'routes come from source')
  routes = [{ provider: 'custom', mode: 'chat' }, { provider: 'agent', mode: 'agent' }]
  check(JSON.stringify(cat.snapshot().routes.map(r => r.provider)) === JSON.stringify(['custom', 'agent']), 'live route list is read from current source, never stale cache')
  server.running = false
  const stopped = cat.snapshot()
  check(stopped.status !== 'ready' && stopped.complete === false && stopped.fresh === false && stopped.visibleRows.length === 0 && cat.current().length === 0,
    'stopped child makes old snapshot non-ready and hides current entries')
  const cat2 = new Catalog(() => ({ ...source(server), routes }), () => 60_000)
  check(JSON.stringify(cat2.snapshot().routes.map(r => r.provider)) === JSON.stringify(['custom', 'agent']), 'cold snapshot still exposes current registered routes')
}
{
  let releaseRead
  const gate = new Promise(resolve => { releaseRead = resolve })
  const server = new FakeServer()
  const cat = new Catalog(() => source(server), () => 60_000, {
    sharedBudgetMs: () => 20, defaultWaitMs: () => 60,
    readContextWindows: async () => { await gate; return new Map() },
  })
  const first = await cat.refresh(60)
  const second = await cat.refresh(60)
  check(first === false && second === false && cat.snapshot().status === 'failed' && cat.snapshot().failure === 'timeout',
    'shared budget covers readContextWindows file read and releases slot after timeout', JSON.stringify(cat.snapshot()))
  releaseRead(); await sleep(10)
  check(cat.snapshot().status === 'failed' && server.calls === 0, 'hung cache read releases timeout slot without late commit/RPC')
}
// 2. Empty/all-hidden/partial/failed/stale status distinctions.
{
  const { cat: empty } = makeCat({ pages: [{ data: [], nextCursor: null }] })
  await empty.refresh()
  check(empty.snapshot().status === 'empty' && empty.snapshot().complete === true && empty.snapshot().visibleRows.length === 0, 'complete empty table -> empty status')
  const { cat: hidden } = makeCat({ pages: [{ data: [fullRow('h1', 'h1', { hidden: true }), fullRow('h2', 'h2', { hidden: true })], nextCursor: null }] })
  await hidden.refresh()
  check(hidden.snapshot().status === 'all-hidden' && hidden.snapshot().visibleRows.length === 0, 'complete all-hidden rows -> all-hidden status')
  for (const [label, pages] of [
    ['missing nextCursor', [{ data: [fullRow('a')] }]],
    ['empty nextCursor', [{ data: [fullRow('a')], nextCursor: '' }]],
    ['missing data array', [{ nextCursor: null }]],
    ['missing data with legacy models empty', [{ models: [], nextCursor: null }]],
    ['missing hidden', [{ data: [{ model: 'a', displayName: 'A', supportedReasoningEfforts: [], defaultReasoningEffort: '' }], nextCursor: null }]],
    ['default not in efforts', [{ data: [{ model: 'a', displayName: 'A', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'high' }], nextCursor: null }]],
    ['missing model', [{ data: [{ id: 'a', displayName: 'A', hidden: false, supportedReasoningEfforts: [], defaultReasoningEffort: '' }], nextCursor: null }]],
    ['conflicting duplicate', [{ data: [fullRow('a'), fullRow('a', 'a', { displayName: 'Other' })], nextCursor: null }]],
    ['conflicting hidden duplicate', [{ data: [fullRow('a'), fullRow('a', 'a', { hidden: true })], nextCursor: null }]],
  ]) {
    const { cat } = makeCat({ pages })
    const ok = await cat.refresh()
    check(ok === false && cat.snapshot().complete === false && ['partial', 'failed'].includes(cat.snapshot().status),
      `${label}: conservative non-complete snapshot, never ready/complete`, JSON.stringify(cat.snapshot()))
  }
  const { cat: dupSame } = makeCat({ pages: [{ data: [fullRow('a'), fullRow('a')], nextCursor: null }] })
  await dupSame.refresh()
  check(dupSame.snapshot().visibleRows.length === 1 && dupSame.snapshot().complete === true, 'identical duplicate metadata preserves order/dedupes without conflict')
  const { cat: conflictRows } = makeCat({ pages: [{ data: [fullRow('x'), fullRow('x', 'x', { displayName: 'X2' })], nextCursor: null }] })
  await conflictRows.refresh()
  check(conflictRows.snapshot().complete === false && conflictRows.snapshot().status === 'partial', 'conflicting metadata marks partial')
  let failServer = new FakeServer({ requestHook: async () => { throw new Error('rpc boom') } })
  const fail = model(() => source(failServer))
  await fail.refresh()
  check(fail.snapshot().status === 'failed' && fail.snapshot().failure === 'rpc-error' && fail.snapshot().complete === false && fail.snapshot().visibleRows.length === 0,
    'RPC failure yields failed fixed code with no visible rows')
  const { cat: ttlCat } = makeCat({}, () => 0)
  await ttlCat.refresh()
  await sleep(5)
  check(ttlCat.snapshot().status === 'stale' && ttlCat.snapshot().fresh === false && ttlCat.snapshot().complete === false && ttlCat.snapshot().visibleRows.length === 0,
    'TTL expiry yields stale/non-fresh/non-complete with no rows presented as proof')
}
// 3. Generation increments at attempt start; same-source concurrent calls share one RPC sequence.
{
  let release
  const gate = new Promise(resolve => { release = resolve })
  const server = new FakeServer({ requestHook: async () => { await gate; return { data: [fullRow('a')], nextCursor: null } } })
  const cat = model(() => source(server), () => 60_000, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
  const gen0 = cat.snapshot().snapshotGeneration
  const short = cat.refresh(20)
  const long = cat.refresh(1000)
  await sleep(30)
  const during = cat.snapshot()
  check(during.status === 'refreshing' && during.complete === false && during.snapshotGeneration > gen0,
    'snapshot generation increments when refresh attempt starts and reports refreshing/non-complete')
  release()
  const [shortOk, longOk] = await Promise.all([short, long])
  check(shortOk === false && longOk === true && server.calls === 1 && cat.snapshot().status === 'ready',
    'short waiter times out without cancelling shared task; long waiter succeeds; one RPC sequence for same source', JSON.stringify({ shortOk, longOk, calls: server.calls }))
}
// 4. Shared timeout releases slot, late response cannot commit; new attempt can succeed.
{
  let releaseFirst
  const gate = new Promise(resolve => { releaseFirst = resolve })
  let calls = 0
  const server = new FakeServer({ requestHook: async () => {
    calls += 1
    if (calls === 1) { await gate; return { data: [fullRow('late')], nextCursor: null } }
    return { data: [fullRow('fresh')], nextCursor: null }
  } })
  const cat = model(() => source(server), () => 60_000, { sharedBudgetMs: () => 20, defaultWaitMs: () => 500 })
  const first = await cat.refresh(500)
  check(first === false && cat.snapshot().status === 'failed' && cat.snapshot().failure === 'timeout', 'shared catalog budget timeout fails with fixed timeout code')
  releaseFirst(); await sleep(10)
  check(cat.snapshot().status === 'failed' && cat.snapshot().visibleRows.length === 0, 'late timed-out response did not commit')
  // New generation because failed task released slot?
  const second = await cat.refresh(500)
  check(second === true && cat.snapshot().status === 'ready' && cat.snapshot().visibleRows[0]?.id === 'fresh', 'new attempt after timeout can succeed with fresh rows', JSON.stringify(cat.snapshot()))
}
// 5. Same-source forced refresh failure invalidates previous complete proof (generation changed).
{
  let fail = false
  const server = new FakeServer({ requestHook: async () => { if (fail) throw new Error('down'); return { data: [fullRow('a')], nextCursor: null } } })
  const cat = model(() => source(server))
  await cat.refresh(); const genReady = cat.snapshot().snapshotGeneration
  fail = true
  const ok = await cat.refresh()
  check(!ok && cat.snapshot().snapshotGeneration > genReady && cat.snapshot().status === 'failed' && cat.snapshot().complete === false && cat.snapshot().visibleRows.length === 0,
    'forced same-source refresh failure changed generation and invalidated old complete proof', JSON.stringify(cat.snapshot()))
  fail = false
  check(await cat.refresh() === true && cat.snapshot().status === 'ready', 'failure can recover with a subsequent fresh complete refresh')
}
// 6. Source change A→B→A epochs not reused; old in-flight cannot commit or clear new inflight/finally.
{
  let currentSource
  let releaseOld
  const oldGate = new Promise(resolve => { releaseOld = resolve })
  const oldServer = new FakeServer({ requestHook: async () => { await oldGate; return { data: [fullRow('old')], nextCursor: null } } })
  const newServer = new FakeServer({ requestHook: async () => { await sleep(20); return { data: [fullRow('new')], nextCursor: null } } })
  const sA1 = source(oldServer, 1, 'inst-A'); const sB = source(newServer, 2, 'inst-A'); const sA2 = source(oldServer, 3, 'inst-A')
  currentSource = sA1
  let now = 1000
  const cat = model(() => currentSource, () => 60_000, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
  const pOld = cat.refresh(5000) // old task in flight
  await sleep(5)
  currentSource = sB; cat.invalidate() // index invalidates on source change
  const pNew = cat.refresh(5000)
  const okNew = await pNew
  check(okNew && cat.snapshot().visibleRows.map(r => r.id).join(',') === 'new' && cat.snapshot().sourceEpoch === 2,
    'new source epoch commits its own snapshot while old in-flight remains blocked')
  releaseOld(); await pOld
  check(cat.snapshot().visibleRows.map(r => r.id).join(',') === 'new' && cat.snapshot().sourceEpoch === 2,
    'old source late result does not overwrite new source snapshot')
  // Old close/late cannot clear new source; switch to A epoch3 on same old server ref, fetch A3
  currentSource = sA2; cat.invalidate()
  // Old server still has oldGate resolved so returns old; to prove epoch separation, hook keyed by call count
  const okA3 = await cat.refresh(5000)
  check(okA3 && cat.snapshot().sourceEpoch === 3 && cat.snapshot().visibleRows[0]?.id === 'old', 'A→B→A with new epoch 3 may read again; epoch 1/2 never reused')
  check(cat.snapshot().sourceEpoch !== 1 && cat.snapshot().sourceEpoch !== 2, 'old epochs not reused')
}
// 7. Old finally does not clear a still-blocked new task; third waiter joins new task (total 2 RPC).
{
  let release1, release2
  const gate1 = new Promise(resolve => { release1 = resolve })
  const gate2 = new Promise(resolve => { release2 = resolve })
  let call = 0
  const server = new FakeServer({ requestHook: async () => {
    call += 1
    if (call === 1) { await gate1; return { data: [fullRow('one')], nextCursor: null } }
    if (call === 2) { await gate2; return { data: [fullRow('two')], nextCursor: null } }
    return { data: [fullRow('three')], nextCursor: null }
  } })
  const cat = model(() => source(server), () => 60_000, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
  const p1 = cat.refresh(5000)
  await sleep(5)
  cat.invalidate()
  const p2 = cat.refresh(5000)
  for (let i = 0; i < 20 && call < 2; i += 1) await sleep(2)
  check(call === 2, 'second task is blocked in flight while first task is still pending', JSON.stringify({ call }))
  release1()
  await p1
  await sleep(10)
  const p3 = cat.refresh(5000) // must join blocked task 2, not start RPC 3
  await sleep(10)
  release2()
  const [ok2, ok3] = await Promise.all([p2, p3])
  check(ok2 && ok3 && call === 2 && cat.snapshot().visibleRows[0]?.id === 'two',
    'old task finally does not clear still-blocked new inflight; third waiter joins and total RPC is exactly two', JSON.stringify({ call, ok2, ok3 }))
}
// 8. Adapter read chain: bounded wait, pending refresh freshness, Work unknown fallback vs Agent unavailable vs disabled.
{
  const server = new FakeServer({ running: false })
  const cat = model(() => source(server), () => 60_000, { sharedBudgetMs: () => 30, defaultWaitMs: () => 30 })
  const runtime = (mode) => ({
    cwd: () => '/tmp', idleRecycleMs: () => 600000, maxThreads: () => 8, enabledModels: () => [],
    catalogWaitMs: () => 40, ensureServer: async () => server, serverStopNotice: () => undefined,
    pendingSettingsRefresh: undefined,
  })
  const work = new CodexChatAdapter({ provider: 'work', displayName: 'W', serviceTier: 'default', mode: 'chat' }, () => server, cat, { ...runtime(), ensureServer: async () => { throw new Error('no child') } }, 2000, { warn: () => {} })
  let workResolved
  workResolved = await work.resolveModel('work', 'unknown-id')
  check(workResolved?.id === 'unknown-id' && workResolved?.provider === 'work', 'Work resolveModel keeps bounded unknown exact fallback when catalog unavailable')
  const agent = new CodexChatAdapter({ provider: 'agent', displayName: 'A', serviceTier: 'default', mode: 'agent' }, () => server, cat, { ...runtime(), ensureServer: async () => { throw new Error('no child') } }, 2000, { warn: () => {} })
  let agentErr
  try { await agent.resolveModel('agent', 'unknown-id') } catch (error) { agentErr = error }
  check(agentErr?.code === 'SERVER', 'Agent unavailable/incomplete catalog reports SERVER, not MODEL_UNSUPPORTED', JSON.stringify({ code: agentErr?.code, msg: agentErr?.message }))
  const agentDisabled = new CodexChatAdapter({ provider: 'agent', displayName: 'A', serviceTier: 'default', mode: 'agent' }, () => server, cat, { ...runtime(), enabledModels: () => ['a'], ensureServer: async () => { throw new Error('no child') } }, 2000, { warn: () => {} })
  let disabledErr
  try { await agentDisabled.resolveModel('agent', 'b') } catch (error) { disabledErr = error }
  check(disabledErr?.code === 'MODEL_UNSUPPORTED', 'explicitly switched-off model still reports MODEL_UNSUPPORTED')
}
// 8b. Agent strict resolution requires a confirmed visible catalogue, not just a cached resolve hit.
{
  const server = new FakeServer()
  const cat = model(() => source(server))
  await cat.refresh()
  const mk = (enabled, srv = server, c = cat) => new CodexChatAdapter({ provider: 'agent', displayName: 'A', serviceTier: 'default', mode: 'agent' }, () => srv, c, {
    cwd: () => '/tmp', idleRecycleMs: () => 600000, maxThreads: () => 8, enabledModels: () => enabled,
    catalogWaitMs: () => 40, ensureServer: async () => srv, serverStopNotice: () => undefined,
  }, 2000, { warn: () => {} })
  const ok = await mk([]).resolveModel('agent', 'a')
  check(ok.id === 'a', 'Agent confirmed visible model resolves successfully')
  server.running = false
  let stoppedErr
  try { await mk([]).resolveModel('agent', 'a') } catch (error) { stoppedErr = error }
  check(stoppedErr?.code === 'SERVER', 'Agent cached hit on stopped child is SERVER, not confirmed present', JSON.stringify({ code: stoppedErr?.code }))
  server.running = true
  const partialSrv = new FakeServer({ pages: [{ data: [{ model: 'a', displayName: 'A', supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low' }], nextCursor: null }] })
  const partialCat = model(() => source(partialSrv)); await partialCat.refresh()
  let partialErr
  try { await mk([], partialSrv, partialCat).resolveModel('agent', 'a') } catch (error) { partialErr = error }
  check(partialErr?.code === 'SERVER', 'Agent hit in partial/unverifiable snapshot is SERVER, not strict hit', JSON.stringify({ code: partialErr?.code }))
  let disabledErr
  try { await mk(['other'], server, cat).resolveModel('agent', 'a') } catch (error) { disabledErr = error }
  check(disabledErr?.code === 'MODEL_UNSUPPORTED', 'Agent explicitly disabled model still reports MODEL_UNSUPPORTED')
}
// 9. Adapter listModels pending refresh true is not enough if snapshot stale/source changed.
{
  const server = new FakeServer({ requestHook: async () => { await sleep(120); return { data: [fullRow('late')], nextCursor: null } } })
  let ready
  const gate = new Promise(resolve => { ready = resolve })
  let sourceObj = source(server, 1)
  const cat = model(() => sourceObj, () => 60_000, { defaultWaitMs: () => 20, sharedBudgetMs: () => 20 })
  const pending = Promise.resolve(true) // stale true promise from old source
  const adapter = new CodexChatAdapter({ provider: 'work', displayName: 'W', serviceTier: 'default', mode: 'chat' }, () => server, cat, {
    cwd: () => '/tmp', idleRecycleMs: () => 600000, maxThreads: () => 8, enabledModels: () => [],
    catalogWaitMs: () => 60, ensureServer: async () => server, serverStopNotice: () => undefined,
    pendingSettingsRefresh: () => pending,
  }, 2000, { warn: () => {} })
  // Snapshot is not ready; pending true must not pass. ensureServer/refresh fails due 20ms budget; listModels should SERVER reject.
  let listErr
  try { await adapter.listModels('work') } catch (error) { listErr = error }
  check(listErr?.code === 'SERVER', 'pendingSettingsRefresh=true alone cannot bypass missing fresh snapshot', JSON.stringify({ code: listErr?.code }))
}
// 10. B2: Agent fast reject stays zero-wait; scope changes during cold wait are rechecked before returning a model.
{
  const baseRuntime = (server, overrides = {}) => ({
    cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => ['a'],
    ensureServer: async () => server, serverStopNotice: () => undefined, pendingSettingsRefresh: undefined,
    catalogWaitMs: () => 500, ...overrides,
  })
  // Fast reject at entry: disabled model must not start ensureServer or model/list.
  {
    let ensureCalls = 0
    let listCalls = 0
    const server = new FakeServer({ requestHook: async () => { listCalls += 1; return { data: [fullRow('a'), fullRow('b')], nextCursor: null } } })
    const cat = model(() => source(server), () => 60_000, { sharedBudgetMs: () => 500, defaultWaitMs: () => 500 })
    const agent = new CodexChatAdapter({ provider: 'agent', displayName: 'A', serviceTier: 'default', mode: 'agent' }, () => server, cat,
      baseRuntime(server, { enabledModels: () => ['a'], ensureServer: async () => { ensureCalls += 1; return server } }), 2000, { warn: () => {} })
    let error
    try { await agent.resolveModel('agent', 'b') } catch (caught) { error = caught }
    check(error?.code === 'MODEL_UNSUPPORTED' && ensureCalls === 0 && listCalls === 0,
      'B2 fast reject: disabled Agent model returns MODEL_UNSUPPORTED with zero ensureServer/RPC',
      JSON.stringify({ code: error?.code, ensureCalls, listCalls }))
  }
  // Scope changes while cold model/list is pending; the already-started resolution must recheck after wait.
  for (const initialScope of [['a', 'b'], []]) {
    let release
    const gate = new Promise(resolve => { release = resolve })
    let startedResolve
    const started = new Promise(resolve => { startedResolve = resolve })
    let calls = 0
    let ensures = 0
    const server = new FakeServer({ requestHook: async () => { calls += 1; startedResolve(); await gate; return { data: [fullRow('a'), fullRow('b')], nextCursor: null } } })
    const cat = model(() => source(server), () => 60_000, { sharedBudgetMs: () => 2000, defaultWaitMs: () => 2000 })
    let scope = initialScope
    const agent = new CodexChatAdapter({ provider: 'agent', displayName: 'A', serviceTier: 'default', mode: 'agent' }, () => server, cat,
      baseRuntime(server, { enabledModels: () => scope, ensureServer: async () => { ensures += 1; return server }, catalogWaitMs: () => 1000 }), 2000, { warn: () => {} })
    const pending = agent.resolveModel('agent', 'b').then(m => m.id, e => e.code)
    await started
    scope = ['a']
    release()
    const pendingResult = await pending
    const nextResult = await agent.resolveModel('agent', 'b').then(m => m.id, e => e.code)
    const allowedResult = await agent.resolveModel('agent', 'a').then(m => m.id, e => e.code)
    check(pendingResult === 'MODEL_UNSUPPORTED' && nextResult === 'MODEL_UNSUPPORTED' && allowedResult === 'a'
      && ensures === 1 && calls === 1,
    `B2 wait (${JSON.stringify(initialScope)} -> ['a']): scope change during cold wait rejects after wait; next call fast rejects; allowed model resolves`,
    JSON.stringify({ pendingResult, nextResult, allowedResult, ensures, calls }))
  }
  // Abort during wait wins over a simultaneous scope change and does not return a model.
  {
    let release
    const gate = new Promise(resolve => { release = resolve })
    let startedResolve
    const started = new Promise(resolve => { startedResolve = resolve })
    const server = new FakeServer({ requestHook: async () => { startedResolve(); await gate; return { data: [fullRow('a'), fullRow('b')], nextCursor: null } } })
    const cat = model(() => source(server), () => 60_000, { sharedBudgetMs: () => 2000, defaultWaitMs: () => 2000 })
    let scope = ['a', 'b']
    const agent = new CodexChatAdapter({ provider: 'agent', displayName: 'A', serviceTier: 'default', mode: 'agent' }, () => server, cat,
      baseRuntime(server, { enabledModels: () => scope, catalogWaitMs: () => 1000 }), 2000, { warn: () => {} })
    const ac = new AbortController()
    const pending = agent.resolveModel('agent', 'b', ac.signal).then(m => m.id, e => ({ name: e.name, code: e.code }))
    await started
    scope = ['a']
    ac.abort()
    release()
    const outcome = await pending
    check(outcome?.name === 'AbortError' && outcome?.code !== 'MODEL_UNSUPPORTED' && outcome?.code !== 'SERVER',
      'B2/B11 abort during Agent catalogue wait wins over scope change and never returns a model', JSON.stringify(outcome))
  }
}
// 11. B11: cached stale/refreshing Agent catalogue confirms within the shared wait budget; partial stays refused.
{
  const mkRuntime = (server, overrides = {}) => ({
    cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => [],
    ensureServer: async () => server, serverStopNotice: () => undefined, pendingSettingsRefresh: undefined,
    catalogWaitMs: () => 500, ...overrides,
  })
  const mkAgent = (server, cat, runtime) => new CodexChatAdapter(
    { provider: 'agent', displayName: 'A', serviceTier: 'default', mode: 'agent' },
    () => server, cat, runtime, 2000, { warn: () => {} },
  )
  // Stale non-empty cache refreshes and resolves within budget.
  {
    const realNow = Date.now
    let now = 1_000_000
    Date.now = () => now
    try {
      let calls = 0
      let ensures = 0
      const server = new FakeServer({ requestHook: async () => { calls += 1; return { data: calls === 1 ? [fullRow('a')] : [fullRow('a'), fullRow('b')], nextCursor: null } } })
      const cat = model(() => source(server), () => 60_000, { sharedBudgetMs: () => 2000, defaultWaitMs: () => 2000 })
      await cat.refresh()
      const agent = mkAgent(server, cat, mkRuntime(server, { ensureServer: async () => { ensures += 1; return server } }))
      const fresh = await agent.resolveModel('agent', 'a').then(m => m.id, e => e.code)
      check(fresh === 'a' && calls === 1 && ensures === 0,
        'Agent fresh complete cache resolves with zero extra ensureServer/RPC', JSON.stringify({ fresh, calls, ensures }))
      now += 60_000
      const stale = await agent.resolveModel('agent', 'a').then(m => m.id, e => e.code)
      const snap = cat.snapshot()
      check(stale === 'a' && calls === 2 && ensures === 1 && snap.status === 'ready' && snap.complete === true && snap.fresh === true
        && snap.visibleRows.some(r => r.id === 'b'),
      'B11 Agent stale non-empty cache refreshes within budget and resolves with fresh complete catalogue',
      JSON.stringify({ stale, calls, ensures, status: snap.status, fresh: snap.fresh, rows: snap.visibleRows.map(r => r.id) }))
    } finally { Date.now = realNow }
  }
  // In-flight background refresh is joined (no immediate SERVER, no duplicate RPC).
  {
    const realNow = Date.now
    let now = 1_000_000
    Date.now = () => now
    try {
      let calls = 0
      let ensures = 0
      let release
      const gate = new Promise(resolve => { release = resolve })
      const server = new FakeServer({ requestHook: async () => { calls += 1; if (calls === 1) return { data: [fullRow('a')], nextCursor: null }; await gate; return { data: [fullRow('a'), fullRow('b')], nextCursor: null } } })
      const cat = model(() => source(server), () => 60_000, { sharedBudgetMs: () => 2000, defaultWaitMs: () => 2000 })
      await cat.refresh()
      now += 60_001
      const agent = mkAgent(server, cat, mkRuntime(server, { ensureServer: async () => { ensures += 1; return server }, catalogWaitMs: () => 1000 }))
      const bg = cat.refresh(undefined, { background: true })
      await sleep(10)
      check(cat.snapshot().status === 'refreshing', 'background refresh in flight reports refreshing before Agent call', JSON.stringify({ status: cat.snapshot().status }))
      const pendingAgent = agent.resolveModel('agent', 'a').then(m => m.id, e => e.code)
      const raced = await Promise.race([pendingAgent, sleep(20).then(() => 'waiting')])
      check(raced === 'waiting',
        'B11 Agent joins in-flight refresh instead of immediately returning SERVER', JSON.stringify({ raced, calls, ensures }))
      release()
      const result = await pendingAgent
      await bg
      check(result === 'a' && calls === 2 && ensures === 1 && cat.snapshot().status === 'ready' && cat.snapshot().fresh === true,
        'B11 joined refresh resolves model after completion with no duplicate RPC', JSON.stringify({ result, calls, ensures, status: cat.snapshot().status }))
    } finally { Date.now = realNow }
  }
  // Hung refresh respects total wait budget and maps to SERVER without publishing late results.
  {
    let calls = 0
    let ensures = 0
    let release
    const gate = new Promise(resolve => { release = resolve })
    const server = new FakeServer({ requestHook: async () => { calls += 1; if (calls === 1) return { data: [fullRow('a')], nextCursor: null }; await gate; return { data: [fullRow('a')], nextCursor: null } } })
    const cat = model(() => source(server), () => 30, { sharedBudgetMs: () => 100, defaultWaitMs: () => 100 })
    await cat.refresh()
    await sleep(40)
    check(cat.snapshot().status === 'stale', 'Agent stale test setup reached stale non-empty cache', JSON.stringify({ status: cat.snapshot().status }))
    const agent = mkAgent(server, cat, mkRuntime(server, { ensureServer: async () => { ensures += 1; return server }, catalogWaitMs: () => 60 }))
    const started = performance.now()
    const result = await agent.resolveModel('agent', 'a').then(m => m.id, e => e.code)
    const elapsed = performance.now() - started
    const snap = cat.snapshot()
    check(result === 'SERVER' && calls === 2 && ensures === 1 && elapsed < 300
      && snap.status === 'failed' && snap.failure === 'timeout' && snap.complete === false && snap.fresh === false && snap.visibleRows.length === 0,
    'B11 hung Agent refresh is bounded by total wait budget, returns SERVER, and publishes no stale model',
    JSON.stringify({ result, calls, ensures, elapsed: Math.round(elapsed), status: snap.status, failure: snap.failure }))
    release()
    await sleep(15)
    check(cat.snapshot().status !== 'ready' && cat.snapshot().fresh === false,
      'B11 late response after budget timeout does not commit as fresh complete', JSON.stringify(cat.snapshot()))
  }
  // Caller cancellation during Agent wait propagates AbortError, aborts the owned refresh, and leaves no stale proof.
  {
    let calls = 0
    let ensures = 0
    let rpcSignal
    const server = new FakeServer({ requestHook: async (_srv, _params, _n, signal) => {
      calls += 1
      if (calls === 1) return { data: [fullRow('a')], nextCursor: null }
      rpcSignal = signal
      await new Promise((resolve, reject) => {
        const onAbort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        if (signal?.aborted) onAbort()
        else signal?.addEventListener('abort', onAbort, { once: true })
      })
      return { data: [fullRow('a')], nextCursor: null }
    } })
    const cat = model(() => source(server), () => 30, { sharedBudgetMs: () => 500, defaultWaitMs: () => 500 })
    await cat.refresh()
    await sleep(40)
    const agent = mkAgent(server, cat, mkRuntime(server, { ensureServer: async () => { ensures += 1; return server }, catalogWaitMs: () => 500 }))
    const ac = new AbortController()
    const pending = agent.resolveModel('agent', 'a', ac.signal).then(m => m.id, e => ({ name: e.name, code: e.code }))
    await sleep(15)
    ac.abort()
    const outcome = await Promise.race([pending, sleep(150).then(() => 'waiting')])
    await sleep(10)
    const snap = cat.snapshot()
    check(outcome?.name === 'AbortError' && outcome?.code !== 'MODEL_UNSUPPORTED' && outcome?.code !== 'SERVER'
      && calls === 2 && ensures === 1 && rpcSignal?.aborted === true
      && snap.fresh === false && snap.status !== 'ready',
    'B11 Agent wait cancellation returns AbortError, aborts its owned refresh RPC, and never confirms a stale model',
    JSON.stringify({ outcome, calls, ensures, rpcAborted: rpcSignal?.aborted, status: snap.status, fresh: snap.fresh }))
  }
  // Partial remains unconfirmed and does not launch an uncontrolled extra refresh from resolveModel.
  {
    let calls = 0
    const server = new FakeServer({ requestHook: async () => { calls += 1; return { data: [fullRow('a')], nextCursor: 'loop' } } })
    const cat = model(() => source(server), () => 60_000, { sharedBudgetMs: () => 1000, defaultWaitMs: () => 1000 })
    await cat.refresh()
    const agent = mkAgent(server, cat, mkRuntime(server, { catalogWaitMs: () => 1000 }))
    const before = calls
    const outcome = await agent.resolveModel('agent', 'a').then(m => m.id, e => e.code)
    check(outcome === 'SERVER' && calls === before && cat.snapshot().status === 'partial' && cat.snapshot().fresh === false,
      'B11 leaves partial catalogue refused as SERVER without bypassing B3 retry policy',
      JSON.stringify({ outcome, calls, before, status: cat.snapshot().status, fresh: cat.snapshot().fresh }))
  }
  // Source switch while Agent wait is starting: never confirm the old source's stale rows.
  {
    const realNow = Date.now
    let now = 1_000_000
    Date.now = () => now
    try {
      let callsA = 0
      let callsB = 0
      const serverA = new FakeServer({ requestHook: async () => { callsA += 1; return { data: [fullRow('a')], nextCursor: null } } })
      const serverB = new FakeServer({ requestHook: async () => { callsB += 1; return { data: [fullRow('new')], nextCursor: null } } })
      let currentSource = source(serverA, 1, 'inst-switch')
      const cat = model(() => currentSource, () => 60_000, { sharedBudgetMs: () => 2000, defaultWaitMs: () => 2000 })
      await cat.refresh()
      now += 60_000
      let ensures = 0
      const agent = mkAgent(serverA, cat, mkRuntime(serverA, {
        ensureServer: async () => {
          ensures += 1
          currentSource = source(serverB, 2, 'inst-switch')
          cat.invalidate()
          return serverB
        },
        catalogWaitMs: () => 500,
      }))
      const result = await agent.resolveModel('agent', 'new').then(m => m.id, e => e.code)
      const snap = cat.snapshot()
      check(result === 'new' && ensures === 1 && callsA === 1 && callsB === 1 && snap.sourceEpoch === 2
        && snap.status === 'ready' && snap.fresh === true && snap.visibleRows.map(r => r.id).join(',') === 'new'
        && cat.resolve('p', 'a') === undefined,
      'B11 source switch during Agent refresh waits for the new source and never confirms old stale rows',
      JSON.stringify({ result, ensures, callsA, callsB, sourceEpoch: snap.sourceEpoch, status: snap.status, rows: snap.visibleRows.map(r => r.id) }))
    } finally { Date.now = realNow }
  }
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
