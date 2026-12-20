#!/usr/bin/env node
import { ModelCatalog } from '../../lib/catalog.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
let failed = 0
const warnings = []
let slowAckMode = 'ok'
let ackDelay = 250
let earlyTerminal = false
let lateTerminalDelay = 0
let boundMs = 0
let interruptMode = 'ok'
let hardMs = 0
let sustained = false
let finishBAt = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failed += 1
}
const row = { id: 'a', model: 'a', displayName: 'A', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }], defaultReasoningEffort: 'low' }
class FakeServer {
  constructor(id, onIsolate) {
    this.id = id
    this.onIsolate = onIsolate
    this.running = true
    this.accepting = true
    this.isolated = false
    this.handlers = new Set()
    this.leases = new Set()
    this.cleanups = new Set()
    this.turns = 0
    this.interrupts = 0
    this.stops = 0
    this.threads = 0
    this.interruptCalls = []
    this.abandons = 0
    this.terminationPromise = new Promise(resolve => { this.resolveTermination = resolve })
  }
  get lateTurnBoundMs() { return boundMs > 0 ? boundMs : 90_000 }
  onNotification(fn) { this.handlers.add(fn); return () => this.handlers.delete(fn) }
  emit(method, params) { for (const h of [...this.handlers]) h(method, params) }
  async stop() { if (!this.running) return; if (this.sustainTimer) clearInterval(this.sustainTimer); this.stops += 1; this.running = false; this.accepting = false; this.resolveTermination?.(); this.emit('transport/closed', { reason: this.stopReason ?? 'stopped' }) }
  maybeStop() { if (this.isolated && this.running && this.leases.size === 0 && this.cleanups.size === 0) void this.stop() }
  tryAcquireExecution() {
    if (!this.accepting || !this.running) return undefined
    const token = {}
    this.leases.add(token)
    return () => { this.leases.delete(token); this.maybeStop() }
  }
  retainLateCleanup() {
    const token = {}
    this.cleanups.add(token)
    return () => { this.cleanups.delete(token); this.maybeStop() }
  }
  isolate(reason) {
    if (this.isolated) return
    this.isolated = true
    this.accepting = false
    if (hardMs > 0) setTimeout(() => { if (this.running && this.cleanups.size > 0) { this.stopReason = 'The shared Codex process was retired after an unresolved turn exceeded the isolation limit. This turn was interrupted; check for changes before retrying.'; void this.stop() } }, hardMs)
    this.onIsolate(this)
  }
  requestDetached(method, params) {
    if (method !== 'turn/start' || !this.running) return { state: 'not_sent' }
    let settled = false
    let resolveTerminal
    const terminal = new Promise(resolve => { resolveTerminal = resolve })
    void this.request(method, params).then(
      value => { if (settled) return; settled = true; resolveTerminal({ kind: 'response', value }) },
      error => { if (settled) return; settled = true; resolveTerminal({ kind: error?.name === 'JsonRpcResponseError' ? 'server_error' : 'transport_error', error }) },
    )
    return {
      state: 'sent',
      terminal,
      serverTerminated: this.terminationPromise,
      abandon: () => {
        this.abandons += 1
        if (settled) return
        settled = true
        resolveTerminal({ kind: 'transport_error', error: new Error('detached observation abandoned') })
      },
    }
  }
  async request(method, params) {
    if (method === 'model/list') return { data: [row], nextCursor: null }
    if (method === 'thread/start') { this.threads += 1; return { thread: { id: `th-${this.threads}` } } }
    if (method === 'turn/start') {
      this.turns += 1
      if (this.id === 'srv-1' && params.threadId === 'th-1') {
        if (slowAckMode === 'hang') return new Promise(() => {})
        if (slowAckMode === 'server-error') return await new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('injected turn/start refusal'), { name: 'JsonRpcResponseError' })), ackDelay))
        if (earlyTerminal) { setTimeout(() => this.emit('turn/completed', { threadId: params.threadId, turn: { id: 'turn-A', status: 'completed', items: [] } }), 50); setTimeout(() => this.emit('turn/completed', { threadId: params.threadId, turn: { id: 'other-turn', status: 'completed', items: [] } }), 60) }
        if (lateTerminalDelay > 0) setTimeout(() => this.emit('turn/completed', { threadId: params.threadId, turn: { id: 'turn-A', status: 'completed', items: [] } }), lateTerminalDelay)
        return new Promise(resolve => setTimeout(() => resolve(slowAckMode === 'invalid' ? { turn: { id: '' } } : { turn: { id: 'turn-A' } }), ackDelay))
      }
      const turnId = `turn-${params.threadId}`
      const finish = () => {
        this.emit('item/completed', { threadId: params.threadId, turnId, completedAtMs: Date.now(), item: { type: 'agentMessage', id: 'm', text: 'ok', phase: 'final_answer' } })
        this.emit('turn/completed', { threadId: params.threadId, turn: { id: turnId, status: 'completed', items: [] } })
      }
      if (this.id === 'srv-1' && params.threadId === 'th-2' && sustained) {
        this.sustainTimer = setInterval(() => this.emit('item/agentMessage/delta', { threadId: params.threadId, turnId, itemId: 'm', delta: 'ok' }), 20)
        if (finishBAt > 0) setTimeout(finish, finishBAt)
      } else if (this.id === 'srv-1' && params.threadId === 'th-2') {
        setTimeout(() => this.emit('item/agentMessage/delta', { threadId: params.threadId, turnId, itemId: 'm', delta: 'ok' }), 80)
        setTimeout(finish, 160)
      } else {
        setTimeout(() => { this.emit('item/agentMessage/delta', { threadId: params.threadId, turnId, itemId: 'm', delta: 'ok' }); finish() }, 5)
      }
      return { turn: { id: turnId, status: 'inProgress', items: [] } }
    }
    if (method === 'turn/interrupt') { this.interrupts += 1; this.interruptCalls.push({ threadId: params.threadId, turnId: params.turnId }); if (interruptMode === 'reject') return Promise.reject(new Error('interrupt rejected')); if (interruptMode === 'hang') return new Promise(() => {}); if (interruptMode === 'confirm') setTimeout(() => this.emit('turn/completed', { threadId: params.threadId, turn: { id: params.turnId, status: 'interrupted', items: [] } }), 10); return {} }
    throw new Error(`unexpected ${method}`)
  }
}
const servers = []
let current
const ensureServer = async () => {
  if (current !== undefined) return current
  const srv = new FakeServer(`srv-${servers.length + 1}`, (instance) => {
    if (current === instance) current = undefined
  })
  servers.push(srv)
  current = srv
  return srv
}
const catalog = new ModelCatalog(() => ({ instanceId: 'iso-drain', configuredBin: 'fake', sourceEpoch: 1, server: current, routes: [{ provider: 'codex-cli-work', mode: 'chat' }] }), () => 60_000, { sharedBudgetMs: () => 2000, defaultWaitMs: () => 500 })
const runtime = { cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => ['a'], ensureServer, serverStopNotice: () => undefined, sessionRole: (sid) => String(sid).startsWith('child-') ? 'subagent' : 'ordinary', sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }) }
const adapter = new CodexChatAdapter({ provider: 'codex-cli-work', displayName: 'chat', serviceTier: 'default', mode: 'chat' }, () => current, catalog, runtime, 100, { warn(message) { warnings.push(String(message)) } })
const agentAdapter = new CodexChatAdapter({ provider: 'codex-cli-agent', displayName: 'agent', serviceTier: 'default', mode: 'agent' }, () => current, catalog, runtime, 100, { warn(message) { warnings.push(String(message)) } })
const collect = async (sessionId, signal, selected = adapter) => {
  let finish, error, text = ''
  try {
    for await (const chunk of selected.stream({ model: 'a', sessionId, signal, messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] })) {
      if (chunk.type === 'text-delta') text += chunk.text
      if (chunk.type === 'finish') finish = chunk.reason?.kind
    }
  } catch (e) { error = e }
  return { finish, error: error?.code, errorMessage: error?.message, text }
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
interruptMode = 'confirm'
const a = collect('session-a')
await sleep(5)
const b = collect('child-b', undefined, agentAdapter)
await sleep(130)
const c = collect('session-c')
await sleep(260)
const [ra, rb, rc] = await Promise.all([a, b, c])
check(ra.error === 'TIMEOUT' && rb.finish === 'stop' && rb.text === 'ok' && rc.finish === 'stop' && rc.text === 'ok' && servers.length === 2,
  'A ACK timeout isolates old; already admitted B completes on old; C starts and completes on fresh instance', JSON.stringify({ ra, rb, rc, servers: servers.map(s => ({ id: s.id, stops: s.stops, interrupts: s.interrupts, turns: s.turns })) }))
check(servers[0].interrupts === 1 && JSON.stringify(servers[0].interruptCalls) === JSON.stringify([{ threadId: 'th-1', turnId: 'turn-A' }]) && servers[0].stops === 1 && servers[1].turns === 1,
  'late A ACK causes exactly one interrupt on old instance and old is reclaimed after cleanup completes', JSON.stringify(servers.map(s => ({ id: s.id, stops: s.stops, interrupts: s.interrupts, cleanups: s.cleanups.size }))))
servers.length = 0; current = undefined; slowAckMode = 'invalid'; ackDelay = 120; hardMs = 350
const bad = collect('session-bad')
await sleep(520); const badResult = await bad
check(badResult.error === 'TIMEOUT' && warnings.some(w => w.includes('without a usable turn id')) && servers[0].interrupts === 0 && servers[0].stops === 1 && servers[0].cleanups.size === 0,
  'late invalid turn id sends no interrupt, keeps cleanup unresolved, then hard reclaims old and releases on termination', JSON.stringify({ badResult, server: { stops: servers[0].stops, interrupts: servers[0].interrupts, cleanups: servers[0].cleanups.size } }))
for (const mode of ['reject', 'hang']) {
  servers.length = 0; current = undefined; slowAckMode = 'ok'; interruptMode = mode; ackDelay = 120; hardMs = 350
  const pending = collect(`session-int-${mode}`)
  await sleep(520); const result = await pending
  check(result.error === 'TIMEOUT' && warnings.some(w => w.includes('late turn/interrupt failed or received no response')) && servers[0].interrupts === 1 && servers[0].stops === 1 && servers[0].cleanups.size === 0 && String(servers[0].stopReason ?? '').includes('isolation limit'),
    `late interrupt ${mode} occurs before hard, is bounded/warned, keeps cleanup until hard reclaims old then releases`, JSON.stringify({ mode, result, server: { stops: servers[0].stops, interrupts: servers[0].interrupts, cleanups: servers[0].cleanups.size } }))
}
{
  servers.length = 0; current = undefined; slowAckMode = 'hang'; interruptMode = 'ok'; hardMs = 150; sustained = true
  const a = collect('session-hard-a'); await sleep(5); const b = collect('session-hard-b')
  await sleep(180); const c = collect('session-hard-c')
  await sleep(120)
  const [ra, rb, rc] = await Promise.all([a, b, c])
  check(ra.error === 'TIMEOUT' && rb.error === 'TRANSPORT' && String(rb.errorMessage ?? '').includes('isolation limit') && rc.finish === 'stop' && rc.text === 'ok' && servers.length === 2 && servers[0].stops === 1 && String(servers[0].stopReason ?? '').includes('isolation limit'),
    'sustained B output cannot renew hard limit; A times out, B fails once when old hard-retired, C completes on fresh instance', JSON.stringify({ ra, rb, rc, servers: servers.map(s => ({ id: s.id, stops: s.stops, reason: s.stopReason })) }))
  slowAckMode = 'ok'; hardMs = 0; sustained = false
}
{
  servers.length = 0; current = undefined; slowAckMode = 'ok'; interruptMode = 'ok'; hardMs = 0; sustained = false
  ackDelay = 250; const ac = new AbortController(); const cancelled = collect('session-cancel-a', ac.signal)
  await sleep(5); const b = collect('session-cancel-b'); await sleep(20); ac.abort()
  const ra = await cancelled; const rb = await b
  await sleep(120); const c = collect('session-cancel-c'); const rc = await c
  check(ra.error === 'ABORTED' && rb.finish === 'stop' && rb.text === 'ok' && rc.finish === 'stop' && servers.length === 1 && servers[0].stops === 0 && servers[0].interrupts === 1,
    'cancelled ordinary A uses late interrupt without isolating or killing shared instance; B and C succeed on same server', JSON.stringify({ ra, rb, rc, servers: servers.map(s => ({ id: s.id, stops: s.stops, interrupts: s.interrupts })) }))
}
{
  servers.length = 0; current = undefined; slowAckMode = 'ok'; interruptMode = 'ok'; hardMs = 0; sustained = false
  const aux = (async () => {
    let finish, error
    try { for await (const chunk of adapter.stream({ provider: 'codex-cli-work', model: 'a', purpose: 'session-title', messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }] })) { if (chunk.type === 'finish') finish = chunk.reason?.kind } } catch (e) { error = e?.code }
    return { finish, error }
  })()
  await sleep(5); const b = collect('session-aux-b'); const [ra, rb] = await Promise.all([aux, b]); await sleep(120)
  check(ra.error === 'TIMEOUT' && rb.finish === 'stop' && servers.length === 1 && servers[0].stops === 0 && servers[0].interrupts === 1,
    'timed-out auxiliary request does not isolate or kill shared instance; B completes and late aux ACK interrupts once', JSON.stringify({ ra, rb, server: { stops: servers[0].stops, interrupts: servers[0].interrupts } }))
}
{
  servers.length = 0; current = undefined; slowAckMode = 'ok'; interruptMode = 'confirm'; hardMs = 350; sustained = true; finishBAt = 500
  const a = collect('session-confirm-a'); await sleep(5); const b = collect('session-confirm-b'); await sleep(650)
  const [ra, rb] = await Promise.all([a, b])
  check(ra.error === 'TIMEOUT' && rb.finish === 'stop' && servers[0].interrupts === 1 && servers[0].stops === 1 && servers[0].cleanups.size === 0 && String(servers[0].stopReason ?? '') === '',
    'confirmed stopped A releases cleanup before hard limit; healthy B finishing past hard limit is not killed and old reclaims after B', JSON.stringify({ ra, rb, server: { stops: servers[0].stops, interrupts: servers[0].interrupts, cleanups: servers[0].cleanups.size, reason: servers[0].stopReason } }))
  sustained = false; finishBAt = 0; hardMs = 0; interruptMode = 'ok'
}
{
  servers.length = 0; current = undefined; slowAckMode = 'ok'; interruptMode = 'ok'; ackDelay = 250; hardMs = 0; sustained = false; earlyTerminal = true
  const pending = collect('session-early-terminal'); await sleep(330); const result = await pending
  check(result.error === 'TIMEOUT' && servers[0].interrupts === 0 && servers[0].stops === 1 && servers[0].cleanups.size === 0,
    'matching terminal buffered before timeout survives another turn terminal; late ACK confirms stop with no interrupt', JSON.stringify({ result, server: { stops: servers[0].stops, interrupts: servers[0].interrupts, cleanups: servers[0].cleanups.size } }))
  earlyTerminal = false
}
{
  servers.length = 0; current = undefined; slowAckMode = 'ok'; interruptMode = 'ok'; ackDelay = 250; hardMs = 0; sustained = false; lateTerminalDelay = 150
  const pending = collect('session-late-terminal-before-ack'); await sleep(330); const result = await pending
  check(result.error === 'TIMEOUT' && warnings.some(w => w.includes('buffered matching terminal')) && servers[0].interrupts === 0 && servers[0].stops === 1 && servers[0].cleanups.size === 0,
    'matching terminal after timeout and before ACK releases cleanup without sending interrupt', JSON.stringify({ result, server: { stops: servers[0].stops, interrupts: servers[0].interrupts, cleanups: servers[0].cleanups.size } }))
  lateTerminalDelay = 0
}
{
  servers.length = 0; current = undefined; slowAckMode = 'server-error'; interruptMode = 'ok'; ackDelay = 250; hardMs = 350; sustained = true; finishBAt = 500
  const a = collect('session-server-error-a'); await sleep(5); const b = collect('session-server-error-b'); await sleep(620)
  const [ra, rb] = await Promise.all([a, b])
  check(ra.error === 'TIMEOUT' && rb.finish === 'stop' && rb.text === 'ok' && servers[0].interrupts === 0 && servers[0].cleanups.size === 0 && servers[0].stops === 1 && String(servers[0].stopReason ?? '') === '',
    'late turn/start server_error definitively releases cleanup without interrupt and healthy B survives hard limit', JSON.stringify({ ra, rb, server: { stops: servers[0].stops, interrupts: servers[0].interrupts, cleanups: servers[0].cleanups.size, reason: servers[0].stopReason } }))
  sustained = false; finishBAt = 0; hardMs = 0; slowAckMode = 'ok'
}
{
  servers.length = 0; current = undefined; slowAckMode = 'ok'; interruptMode = 'confirm'; hardMs = 0; sustained = false; ackDelay = 700
  const a = collect('session-late-beyond-legacy-a'); await sleep(5); const b = collect('session-late-beyond-legacy-b'); await sleep(820)
  const [ra, rb] = await Promise.all([a, b])
  check(ra.error === 'TIMEOUT' && rb.finish === 'stop' && rb.text === 'ok' && servers[0].interrupts === 1 && servers[0].cleanups.size === 0 && servers[0].stops === 1 && servers[0].stopReason === undefined,
    'late ACK well past caller deadline reaches detached observer, interrupts once, releases cleanup and keeps B healthy', JSON.stringify({ ra, rb, server: { stops: servers[0].stops, interrupts: servers[0].interrupts, cleanups: servers[0].cleanups.size } }))
  ackDelay = 250; interruptMode = 'ok'
}
{
  servers.length = 0; current = undefined; slowAckMode = 'hang'; interruptMode = 'ok'; hardMs = 0; sustained = false; boundMs = 80
  const ac = new AbortController(); const a = collect('session-cancel-bound-a', ac.signal); await sleep(5); const b = collect('session-cancel-bound-b'); ac.abort()
  const ra = await a; await sleep(120); const rb = await b
  check(ra.error === 'ABORTED' && rb.finish === 'stop' && rb.text === 'ok' && servers[0].stops === 0 && servers[0].interrupts === 0 && servers[0].abandons === 1 && servers[0].cleanups.size === 0 && warnings.some(w => w.includes('correlation bound expired')),
    'cancelled no-ACK correlation abandons its own waiter at bound without isolating or stopping healthy shared B', JSON.stringify({ ra, rb, server: { stops: servers[0].stops, interrupts: servers[0].interrupts, abandons: servers[0].abandons, cleanups: servers[0].cleanups.size } }))
  boundMs = 0; slowAckMode = 'ok'
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
