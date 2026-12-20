#!/usr/bin/env node
import { ModelCatalog } from '../../lib/catalog.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const row = { id: 'a', model: 'a', displayName: 'A', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }], defaultReasoningEffort: 'low' }
class S {
  constructor(mode) { this.mode = mode; this.running = true; this.handlers = new Set(); this.turns = 0 }
  onNotification(fn) { this.handlers.add(fn); return () => this.handlers.delete(fn) }
  emit(method, params) { for (const h of [...this.handlers]) h(method, params) }
  async stop() { this.running = false }
  async request(method, params) {
    if (method === 'model/list') return { data: [row], nextCursor: null }
    if (method === 'thread/start') return { thread: { id: 't1' } }
    if (method === 'turn/start') {
      this.turns += 1; const turnId = 'u1'
      const sendFrames = () => { this.emit('item/agentMessage/delta', { threadId: 't1', turnId, itemId: 'm1', delta: 'ok' }); this.emit('item/completed', { threadId: 't1', turnId, completedAtMs: Date.now(), item: { type: 'agentMessage', id: 'm1', text: 'ok', phase: 'final_answer' } }); this.emit('turn/completed', { threadId: 't1', turn: { id: turnId, status: 'completed', items: [] } }) }
      if (this.mode === 'exit-before-ack') { this.running = false; sendFrames() }
      else if (this.mode === 'exit-after-ack') { setTimeout(() => { sendFrames(); this.running = false }, 2) }
      else if (this.mode === 'missing-terminal') { this.running = false }
      else if (this.mode === 'wrong-turn') { this.running = false; setTimeout(() => this.emit('turn/completed', { threadId: 't1', turn: { id: 'wrong', status: 'completed', items: [] } }), 2) }
      else { setTimeout(sendFrames, 2) }
      return { turn: { id: turnId, status: 'inProgress', items: [] } }
    }
    if (method === 'turn/interrupt') return {}
    throw new Error('unexpected ' + method)
  }
}
const make = mode => {
  const server = new S(mode)
  const catalog = new ModelCatalog(() => ({ instanceId: 'last-frame', configuredBin: 'fake', sourceEpoch: 1, server, routes: [{ provider: 'codex-cli-work', mode: 'chat' }] }), () => 60_000, { sharedBudgetMs: () => 2000, defaultWaitMs: () => 500 })
  const runtime = { cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => ['a'], ensureServer: async () => server, serverStopNotice: () => undefined, sessionRole: () => 'ordinary', sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }) }
  return { adapter: new CodexChatAdapter({ provider: 'codex-cli-work', displayName: 'chat', serviceTier: 'default', mode: 'chat' }, () => server, catalog, runtime, 1000, { warn() {} }), server }
}
const collect = async (adapter, sessionId) => {
  let finish, error, text = ''
  try { for await (const chunk of adapter.stream({ model: 'a', sessionId, messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] })) { if (chunk.type === 'text-delta') text += chunk.text; if (chunk.type === 'finish') finish = chunk.reason?.kind } } catch (e) { error = e }
  return { finish, error: error?.code, text }
}
for (const [mode, expectFinish] of [['normal', 'stop'], ['exit-before-ack', 'stop'], ['exit-after-ack', 'stop']]) {
  const { adapter, server } = make(mode); const result = await collect(adapter, `s-${mode}`)
  check(result.error === undefined && result.finish === expectFinish && result.text === 'ok' && server.turns === 1, `adapter last complete frame ${mode} succeeds with correlated terminal`, JSON.stringify(result))
}
for (const mode of ['missing-terminal', 'wrong-turn']) {
  const { adapter } = make(mode); const result = await collect(adapter, `s-${mode}`)
  check(result.finish !== 'stop' && (result.error !== undefined || result.text !== 'ok'), `adapter negative ${mode} does not report successful stop`, JSON.stringify(result))
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
