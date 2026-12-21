#!/usr/bin/env node
import { ModelCatalog } from '../../lib/catalog.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { BindingStore } from '../../lib/binding-store.js'
import { SessionCoordinator } from '../../lib/session-coordinator.js'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { rmSync } from 'node:fs'
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const gate = () => { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej }); return { promise, resolve, reject } }
let unhandled = 0; process.on('unhandledRejection', () => { unhandled += 1 })
const neverServer = new ModelCatalog(() => ({ instanceId: 'cx', configuredBin: 'fake', sourceEpoch: 1, server: undefined, routes: [{ provider: 'codex-cli-work', mode: 'chat' }] }), () => 60_000, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
const fakeServer = { running: true, handlers: new Set(), onNotification() { return () => {} }, emit() {}, async stop() {}, async request() { throw new Error('RPC should not be sent after abort') } }
const make = (mode, provider, overrides = {}, idle = 2_000) => {
  const runtime = {
    cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => ['a'], ensureServer: async () => fakeServer,
    serverStopNotice: () => undefined, sessionRole: () => 'ordinary', sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }), catalogWaitMs: () => 6000,
    ...overrides,
  }
  return new CodexChatAdapter({ provider, displayName: mode, serviceTier: 'default', mode }, () => undefined, neverServer, runtime, idle, { warn() {} })
}
const pull = async iterable => { const it = iterable[Symbol.asyncIterator](); const next = await it.next(); return next }
try {
  {
    const g = gate(); let starts = 0
    const adapter = make('chat', 'codex-cli-work', { ensureServer: () => { starts += 1; return g.promise } })
    const ac = new AbortController(); const p = adapter.resolveModel('codex-cli-work', 'a', ac.signal); ac.abort()
    const outcome = await Promise.race([p.then(() => 'resolved', e => e.name), new Promise(r => setTimeout(() => r('timeout'), 100))])
    check(outcome === 'AbortError' && starts === 1, 'resolveModel cancels pending ensureServer with native AbortError without waiting for gate', JSON.stringify({ outcome, starts }))
    g.resolve(fakeServer); await new Promise(r => setTimeout(r, 10))
  }
  {
    let starts = 0
    const adapter = make('chat', 'codex-cli-work', { ensureServer: () => { starts += 1; return Promise.resolve(fakeServer) } })
    const ac = new AbortController(); ac.abort()
    const outcome = await adapter.resolveModel('codex-cli-work', 'a', ac.signal).then(() => 'resolved', e => e.name)
    check(outcome === 'AbortError' && starts === 0, 'pre-aborted resolveModel checks signal before starting ensureServer', JSON.stringify({ outcome, starts }))
  }
  {
    const g = gate(); let ensure = 0, leaves = 0
    const coordinator = { tryEnter: () => ({ id: 'lease-1', leave: () => { leaves += 1 } }), leave: () => { leaves += 1 }, prepareSession: () => ({ blocked: false, binding: undefined }), persistenceBlock: () => undefined }
    const adapter = make('chat', 'codex-cli-work', { ensureServer: () => { ensure += 1; return g.promise }, sessionCoordinator: coordinator })
    const ac = new AbortController(); const it = adapter.stream({ sessionId: 's1', model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], signal: ac.signal })
    const p = pull(it).then(v => ({ ok: v }), e => ({ error: e })); await new Promise(r => setTimeout(r, 10)); const t0 = Date.now(); ac.abort()
    const settled = await p; const error = settled.error; const elapsed = Date.now() - t0
    check(error?.code === 'ABORTED' && elapsed < 100 && leaves >= 1 && ensure === 1, 'stream cancels pending ensureServer as ABORTED, returns quickly and releases lease', JSON.stringify({ code: error?.code, message: error?.message, elapsed, leaves, ensure }))
    g.resolve(fakeServer); await new Promise(r => setTimeout(r, 15))
    check(leaves === 1, 'late ensureServer resolution after cancel does not release a new lease or double-leave', JSON.stringify({ leaves }))
  }
  {
    const g = gate(); let ensure = 0, leaves = 0
    const coordinator = { tryEnter: () => ({ id: 'lease-2', leave: () => { leaves += 1 } }), leave: () => { leaves += 1 }, prepareSession: () => ({ blocked: false, binding: undefined }), persistenceBlock: () => undefined }
    const adapter = make('chat', 'codex-cli-work', { bindingsReady: () => g.promise, ensureServer: async () => { ensure += 1; return fakeServer }, sessionCoordinator: coordinator })
    const ac = new AbortController(); const it = adapter.stream({ sessionId: 's2', model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], signal: ac.signal })
    const p = pull(it).then(v => ({ ok: v }), e => ({ error: e })); await new Promise(r => setTimeout(r, 10)); ac.abort()
    const settled2 = await p; const error = settled2.error; await new Promise(r => setTimeout(r, 15))
    check(error?.code === 'ABORTED' && ensure === 0 && leaves === 1, 'stream cancels pending bindingsReady before ensureServer and releases lease', JSON.stringify({ code: error?.code, ensure, leaves }))
    g.resolve();
  }
  {
    const g1 = gate(); const g2 = gate(); let ensureCount = 0; const leaves = []
    const coordinator = { tryEnter: () => { const id = `lease-${leaves.length + 1}`; return { id, leave: () => { leaves.push(id) } } }, leave: (lease) => { leaves.push(lease.id) }, prepareSession: () => ({ blocked: false, binding: undefined }), persistenceBlock: () => undefined }
    const adapter = make('chat', 'codex-cli-work', { ensureServer: () => { ensureCount += 1; return ensureCount === 1 ? g1.promise : g2.promise }, sessionCoordinator: coordinator })
    const ac1 = new AbortController(); const p1 = pull(adapter.stream({ sessionId: 's-retry', model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], signal: ac1.signal })).then(v => ({ ok: v }), e => ({ error: e }))
    await new Promise(r => setTimeout(r, 10)); ac1.abort(); const r1 = await p1
    const ac2 = new AbortController(); const p2 = pull(adapter.stream({ sessionId: 's-retry', model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], signal: ac2.signal })).then(v => ({ ok: v }), e => ({ error: e }))
    await new Promise(r => setTimeout(r, 10))
    const third = await pull(adapter.stream({ sessionId: 's-retry', model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })).then(() => undefined, e => e)
    check(r1.error?.code === 'ABORTED' && leaves.length === 1 && third?.code === 'INVALID_REQUEST', 'after cancelled old gate, same session retry acquires new lease and third concurrent is rejected', JSON.stringify({ first: r1.error?.code, leaves, third: third?.code }))
    g1.resolve(fakeServer); await new Promise(r => setTimeout(r, 15))
    const thirdLate = await pull(adapter.stream({ sessionId: 's-retry', model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })).then(() => undefined, e => e)
    check(leaves.length === 1 && ensureCount === 2 && thirdLate?.code === 'INVALID_REQUEST', 'late old ensureServer resolution does not dispatch or delete new lease; third concurrent still rejected after late settle', JSON.stringify({ leaves, ensureCount, thirdLate: thirdLate?.code }))
    ac2.abort(); const r2 = await p2
    check(r2.error?.code === 'ABORTED' && leaves.length === 2 && leaves[1] === 'lease-2', 'new request abort releases only its own lease after old gate settled', JSON.stringify({ second: r2.error?.code, leaves }))
    g2.resolve(fakeServer)
  }
  {
    const g = gate(); let active = 0
    const ac = new AbortController(); const signal = ac.signal
    const originalAdd = signal.addEventListener.bind(signal); const originalRemove = signal.removeEventListener.bind(signal)
    signal.addEventListener = (type, listener, options) => { if (type === 'abort') active += 1; return originalAdd(type, listener, options) }
    signal.removeEventListener = (type, listener, options) => { if (type === 'abort') active -= 1; return originalRemove(type, listener, options) }
    const adapter = make('chat', 'codex-cli-work', { ensureServer: () => g.promise })
    const p = adapter.resolveModel('codex-cli-work', 'a', signal).then(() => undefined, e => e)
    await new Promise(r => setTimeout(r, 10))
    const during = active
    ac.abort(); await p
    const after = active; ac.abort()
    check(during === 1 && after === 0 && active === 0, 'abort listener is registered while waiting and removed exactly once even with repeated abort', JSON.stringify({ during, after, active }))
    g.reject(new Error('late shared failure'))
    await new Promise(r => setTimeout(r, 10))
  }
  {
    const g = gate(); let ensure = 0
    const adapter = make('chat', 'codex-cli-work', { ensureServer: () => { ensure += 1; return g.promise } })
    const ac = new AbortController()
    const p = pull(adapter.stream({ provider: 'codex-cli-work', model: 'a', purpose: 'session-title', messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }], signal: ac.signal })).then(v => ({ ok: v }), e => ({ error: e }))
    await new Promise(r => setTimeout(r, 10)); ac.abort(); const settled = await p
    check(settled.error?.code === 'ABORTED' && ensure === 1, 'auxiliary startup wait cancels as ABORTED without onward dispatch', JSON.stringify({ code: settled.error?.code, ensure }))
    g.resolve(fakeServer)
  }
  {
    let enters = 0, ensure = 0
    const coordinator = { tryEnter: () => { enters += 1; return { id: 'unexpected', leave() {} } }, leave() {}, prepareSession: () => ({ blocked: false, binding: undefined }), persistenceBlock: () => undefined }
    const adapter = make('chat', 'codex-cli-work', { ensureServer: async () => { ensure += 1; return fakeServer }, sessionCoordinator: coordinator })
    const ac = new AbortController(); ac.abort()
    const settled = await pull(adapter.stream({ sessionId: 'pre-aborted', model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], signal: ac.signal })).then(() => undefined, e => e)
    check(settled?.code === 'ABORTED' && enters === 0 && ensure === 0, 'pre-aborted stream rejects before acquiring lease or starting server', JSON.stringify({ code: settled?.code, enters, ensure }))
  }
  {
    const filePath = join(tmpdir(), `v024-cancel-bindings-${process.pid}.json`)
    try { rmSync(filePath, { force: true }) } catch {}
    const store = new BindingStore({ filePath, timeoutMs: 500 }); await store.load()
    const coordinator = new SessionCoordinator(store)
    const g = gate()
    const adapter = make('chat', 'codex-cli-work', { bindingsReady: () => g.promise, sessionCoordinator: coordinator, ensureServer: async () => fakeServer })
    const ac = new AbortController()
    const p = pull(adapter.stream({ sessionId: 'real-busy', model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], signal: ac.signal })).then(v => ({ ok: v }), e => ({ error: e }))
    await new Promise(r => setTimeout(r, 10))
    const busyDuring = coordinator.isBusy('real-busy')
    ac.abort(); const settled = await p
    const busyAfter = coordinator.isBusy('real-busy')
    check(busyDuring === true && settled.error?.code === 'ABORTED' && busyAfter === false, 'real SessionCoordinator becomes non-busy immediately when bindings wait cancels', JSON.stringify({ busyDuring, busyAfter, code: settled.error?.code }))
    g.resolve(); await new Promise(r => setTimeout(r, 10)); store.close(); try { rmSync(filePath, { force: true }) } catch {}
  }
  {
    const filePath = join(tmpdir(), `v024-cancel-bindings2-${process.pid}.json`)
    try { rmSync(filePath, { force: true }) } catch {}
    const store = new BindingStore({ filePath, timeoutMs: 500 }); await store.load(); const coordinator = new SessionCoordinator(store)
    const gb = gate(); const gs = gate()
    const adapter = make('chat', 'codex-cli-work', { bindingsReady: () => gb.promise, ensureServer: () => gs.promise, sessionCoordinator: coordinator })
    const acOrd = new AbortController(); const acAux = new AbortController()
    const pOrd = pull(adapter.stream({ sessionId: 'mix-s', model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], signal: acOrd.signal })).then(() => undefined, e => e)
    await new Promise(r => setTimeout(r, 10))
    const pAux = pull(adapter.stream({ provider: 'codex-cli-work', model: 'a', purpose: 'session-title', messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }], signal: acAux.signal })).then(() => undefined, e => e)
    await new Promise(r => setTimeout(r, 10)); acAux.abort(); const auxErr = await pAux
    const busyAfterAux = coordinator.isBusy('mix-s')
    acOrd.abort(); const ordErr = await pOrd; const busyAfterOrd = coordinator.isBusy('mix-s')
    check(auxErr?.code === 'ABORTED' && busyAfterAux === true && ordErr?.code === 'ABORTED' && busyAfterOrd === false, 'auxiliary cancellation does not perturb same-session ordinary lease; ordinary cancel then clears busy', JSON.stringify({ aux: auxErr?.code, busyAfterAux, ord: ordErr?.code, busyAfterOrd }))
    gb.resolve(); gs.resolve(); await new Promise(r => setTimeout(r, 10)); store.close(); try { rmSync(filePath, { force: true }) } catch {}
  }
  {
    const filePath = join(tmpdir(), `v024-cancel-bindings3-${process.pid}.json`)
    try { rmSync(filePath, { force: true }) } catch {}
    const store = new BindingStore({ filePath, timeoutMs: 500 }); await store.load(); const coordinator = new SessionCoordinator(store)
    const g = gate()
    const adapter = make('chat', 'codex-cli-work', { sessionCoordinator: coordinator, placementManager: { beforeTurn: () => g.promise } })
    const ac = new AbortController()
    const p = pull(adapter.stream({ sessionId: 'before-turn', model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], signal: ac.signal })).then(v => ({ ok: v }), e => ({ error: e }))
    await new Promise(r => setTimeout(r, 10)); ac.abort(); await new Promise(r => setTimeout(r, 15))
    const busyPending = coordinator.isBusy('before-turn')
    const third = await pull(adapter.stream({ sessionId: 'before-turn', model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })).then(() => undefined, e => e)
    g.resolve(); const settled = await p; const busyDone = coordinator.isBusy('before-turn')
    check(busyPending === true && third?.code === 'INVALID_REQUEST' && settled.error?.code === 'ABORTED' && busyDone === false, 'abort during beforeTurn keeps lease until placement returns, rejects before thread RPC, then releases', JSON.stringify({ busyPending, third: third?.code, final: settled.error?.code, busyDone }))
    store.close(); try { rmSync(filePath, { force: true }) } catch {}
  }
  {
    const g = gate()
    const workAdapter = make('chat', 'codex-cli-work', { ensureServer: () => g.promise, catalogWaitMs: () => 15 })
    const workResolved = await Promise.race([workAdapter.resolveModel('codex-cli-work', 'a'), new Promise(r => setTimeout(() => r('timeout'), 200))])
    const agentAdapter = make('agent', 'codex-cli-agent', { ensureServer: () => g.promise, catalogWaitMs: () => 15 })
    const agentOutcome = await Promise.race([agentAdapter.resolveModel('codex-cli-agent', 'a').then(() => 'resolved', e => e.code), new Promise(r => setTimeout(() => r('timeout'), 200))])
    check(workResolved?.id === 'a' && agentOutcome === 'SERVER', 'timeout without cancellation preserves Work unknown fallback and Agent SERVER contract', JSON.stringify({ work: workResolved?.id, agentOutcome }))
    g.resolve(fakeServer)
  }
  {
    const g = gate(); const ac = new AbortController(); const signal = ac.signal; let active = 0
    const origAdd = signal.addEventListener.bind(signal); const origRemove = signal.removeEventListener.bind(signal)
    signal.addEventListener = (type, listener, options) => { if (type === 'abort') active += 1; return origAdd(type, listener, options) }
    signal.removeEventListener = (type, listener, options) => { if (type === 'abort') active -= 1; return origRemove(type, listener, options) }
    const adapter = make('chat', 'codex-cli-work', { ensureServer: () => g.promise, catalogWaitMs: () => 10 })
    const counts = []
    for (let i = 0; i < 3; i += 1) { const result = await adapter.resolveModel('codex-cli-work', 'a', signal); await new Promise(r => setTimeout(r, 5)); counts.push(active); if (result?.id !== 'a') counts.push(-1) }
    check(counts.join(',') === '0,0,0', 'timeout wins while gate still pending and abort listener returns to baseline after each attempt', JSON.stringify({ counts, active }))
    g.resolve(fakeServer)
  }
  {
    const g1 = gate(); const g2 = gate(); let ensures = 0; let rpc = 0
    const doneServer = {
      running: true, handlers: new Set(), onNotification(fn) { this.handlers.add(fn); return () => this.handlers.delete(fn) },
      emit(method, params) { for (const h of [...this.handlers]) h(method, params) },
      async stop() {},
      async request(method, params) {
        rpc += 1
        if (method === 'thread/start') return { thread: { id: 'thread-done' } }
        if (method === 'turn/start') { const turnId = 'turn-done'; setTimeout(() => { this.emit('item/agentMessage/delta', { threadId: 'thread-done', turnId, itemId: 'm1', delta: 'ok' }); this.emit('item/completed', { threadId: 'thread-done', turnId, completedAtMs: Date.now(), item: { type: 'agentMessage', id: 'm1', text: 'ok', phase: 'final_answer' } }); this.emit('turn/completed', { threadId: 'thread-done', turn: { id: turnId, status: 'completed', items: [] } }) }, 5); return { turn: { id: turnId, status: 'inProgress', items: [] } } }
        throw new Error('unexpected ' + method)
      },
    }
    const adapter = make('chat', 'codex-cli-work', { ensureServer: () => { ensures += 1; if (ensures === 1) return g1.promise; if (ensures === 2) return g2.promise; return Promise.resolve(doneServer) } })
    const ac1 = new AbortController()
    const p1 = pull(adapter.stream({ sessionId: 'reject-retry', model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], signal: ac1.signal })).then(() => undefined, e => e)
    await new Promise(r => setTimeout(r, 10)); ac1.abort(); const first = await p1
    const ac2 = new AbortController()
    const p2 = Array.fromAsync(adapter.stream({ sessionId: 'reject-retry', model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], signal: ac2.signal })).then(chunks => ({ chunks }), e => ({ error: e }))
    await new Promise(r => setTimeout(r, 10))
    const thirdDuring = await pull(adapter.stream({ sessionId: 'reject-retry', model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })).then(() => undefined, e => e)
    g1.reject(new Error('late old failure')); await new Promise(r => setTimeout(r, 15))
    const thirdAfterLateReject = await pull(adapter.stream({ sessionId: 'reject-retry', model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })).then(() => undefined, e => e)
    const rpcBeforeNew = rpc
    g2.resolve(doneServer); const p2result = await Promise.race([p2, new Promise(r => setTimeout(() => ({ timeout: true }), 500))])
    const finish = p2result.chunks?.find(c => c.type === 'finish')?.reason?.kind
    check(first?.code === 'ABORTED' && thirdDuring?.code === 'INVALID_REQUEST' && thirdAfterLateReject?.code === 'INVALID_REQUEST' && rpcBeforeNew === 0 && finish === 'stop', 'old gate late reject leaves new lease busy (third rejected after reject) and new request completes normally', JSON.stringify({ first: first?.code, thirdDuring: thirdDuring?.code, thirdAfterLateReject: thirdAfterLateReject?.code, rpcBeforeNew, finish, error: p2result.error?.message }))
  }
  {
    let starts = 0, abandons = 0, stops = 0
    const interrupts = []
    const handlers = new Set()
    let resolveTerminal
    const server = {
      running: true,
      accepting: true,
      lateTurnBoundMs: 90_000,
      onNotification(fn) { handlers.add(fn); return () => handlers.delete(fn) },
      emit(method, params) { for (const h of [...handlers]) h(method, params) },
      async stop() { stops += 1; this.running = false },
      async request(method, params) {
        if (method === 'thread/start') return { thread: { id: 'thread-late' } }
        if (method === 'turn/interrupt') {
          interrupts.push({ threadId: params.threadId, turnId: params.turnId })
          this.emit('turn/completed', { threadId: params.threadId, turn: { id: params.turnId, status: 'interrupted', items: [] } })
          return {}
        }
        throw new Error('unexpected ' + method)
      },
      requestDetached(method) {
        if (method !== 'turn/start' || !this.running) return { state: 'not_sent' }
        starts += 1
        let settled = false
        const terminal = new Promise(resolve => { resolveTerminal = resolve })
        setTimeout(() => {
          if (settled) return
          settled = true
          resolveTerminal({ kind: 'response', value: { turn: { id: 'turn-late', status: 'inProgress', items: [] } } })
        }, 350)
        return {
          state: 'sent',
          terminal,
          serverTerminated: new Promise(() => {}),
          abandon: () => {
            abandons += 1
            if (settled) return
            settled = true
            resolveTerminal({ kind: 'transport_error', error: new Error('abandoned') })
          },
        }
      },
    }
    const filePath = join(tmpdir(), `v024-cancel-late-bindings-${process.pid}.json`)
    try { rmSync(filePath, { force: true }) } catch {}
    const store = new BindingStore({ filePath, timeoutMs: 500 }); await store.load()
    const coordinator = new SessionCoordinator(store)
    const adapter = make('chat', 'codex-cli-work', { ensureServer: async () => server, sessionCoordinator: coordinator }, 100)
    const ac = new AbortController()
    const chunks = []
    const pending = (async () => {
      try {
        for await (const chunk of adapter.stream({ sessionId: 'cancel-late', model: 'a', signal: ac.signal, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) chunks.push(chunk)
        return undefined
      } catch (error) { return error }
    })()
    await new Promise(r => setTimeout(r, 10))
    ac.abort()
    const cancelled = await pending
    await new Promise(r => setTimeout(r, 420))
    const persisted = store.getBindings()['cancel-late']
    const exported = adapter.exportBindings()['cancel-late']
    store.close(); try { rmSync(filePath, { force: true }) } catch {}
    check(cancelled?.code === 'ABORTED' && starts === 1 && interrupts.length === 1
      && interrupts[0]?.threadId === 'thread-late' && interrupts[0]?.turnId === 'turn-late'
      && abandons === 0 && stops === 0 && !chunks.some(c => c.type === 'finish' || c.type === 'block-end')
      && persisted === undefined && exported === undefined,
    'cancelled detached turn/start preserves late ACK, sends one exact interrupt, releases without isolating, emits no finish and commits no binding',
    JSON.stringify({ code: cancelled?.code, starts, interrupts, abandons, stops, chunks: chunks.map(c => c.type), persisted, exported }))
  }
  check(unhandled === 0, 'late shared promise settlements produce no unhandled rejections', JSON.stringify({ unhandled }))
} finally { console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1 }
