#!/usr/bin/env node
import { ModelCatalog } from '../../lib/catalog.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const row = id => ({ id, model: id, displayName: id.toUpperCase(), hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }], defaultReasoningEffort: 'low' })
class Server {
  constructor() { this.running = true; this.handlers = new Set(); this.turns = 0; this.threads = 0; this.modelLists = 0 }
  onNotification(fn) { this.handlers.add(fn); return () => this.handlers.delete(fn) }
  emit(method, params) { for (const h of [...this.handlers]) h(method, params) }
  async stop() { this.running = false }
  async request(method, params) {
    if (method === 'model/list') { this.modelLists += 1; return { data: [row('a'), row('b')], nextCursor: null } }
    if (method === 'thread/start') { this.threads += 1; return { thread: { id: `thread-${this.threads}` } } }
    if (method === 'turn/start') {
      this.turns += 1; const turnId = `turn-${this.turns}`
      setTimeout(() => {
        this.emit('item/agentMessage/delta', { threadId: params.threadId, turnId, itemId: 'm1', delta: 'ok' })
        this.emit('item/completed', { threadId: params.threadId, turnId, completedAtMs: Date.now(), item: { type: 'agentMessage', id: 'm1', text: 'ok', phase: 'final_answer' } })
        this.emit('turn/completed', { threadId: params.threadId, turn: { id: turnId, status: 'completed', items: [] } })
      }, 5)
      return { turn: { id: turnId, status: 'inProgress', items: [] } }
    }
    throw new Error(`unexpected ${method}`)
  }
}
const server = new Server()
const catalog = new ModelCatalog(() => ({ instanceId: 'fixed-a', configuredBin: 'codex', sourceEpoch: 1, server, routes: [{ provider: 'codex-cli-work', mode: 'chat' }, { provider: 'codex-cli-agent', mode: 'agent' }] }), () => 60_000, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
await catalog.refresh()
const runtime = (enabled) => ({ cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => enabled, ensureServer: async () => server, serverStopNotice: () => undefined, sessionRole: sid => sid === 'child' ? 'subagent' : 'ordinary', sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }) })
const make = (mode, provider, enabled) => new CodexChatAdapter({ provider, displayName: mode, serviceTier: 'default', mode }, () => server, catalog, runtime(enabled), 2_000, { warn: () => {} })
const work = make('chat', 'codex-cli-work', ['a'])
const agent = make('agent', 'codex-cli-agent', ['a'])
const listedWork = await work.listModels('codex-cli-work')
check(listedWork.map(m => m.id).join(',') === 'a', 'fixed [a]: Work public list shows only a', JSON.stringify(listedWork.map(m => m.id)))
check((await agent.listModels('codex-cli-agent')).length === 0, 'fixed [a]: Agent public listModels stays empty')
const agentA = await agent.resolveModel('codex-cli-agent', 'a')
check(agentA.id === 'a', 'fixed [a]: Agent a exact resolution succeeds')
let agentB
try { await agent.resolveModel('codex-cli-agent', 'b') } catch (error) { agentB = error }
check(agentB?.code === 'MODEL_UNSUPPORTED', 'fixed [a]: Agent b exact resolution fails MODEL_UNSUPPORTED', String(agentB?.code))
const collect = async (adapter, model, sessionId) => {
  let finish; let error
  try {
    for await (const chunk of adapter.stream({ model, reasoningEffort: 'low', sessionId, messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] })) if (chunk.type === 'finish') finish = chunk.reason
  } catch (e) { error = e }
  return { finish, error }
}
const beforeTurns = server.turns
const workA = await collect(work, 'a', 'work-a')
check(workA.error === undefined && server.turns === beforeTurns + 1, 'fixed [a]: Work a dispatches exactly one normal turn', JSON.stringify({ turns: server.turns - beforeTurns, finish: workA.finish, err: workA.error?.message }))
const beforeB = server.turns
const workB = await collect(work, 'b', 'work-b')
check(workB.error?.code === 'MODEL_UNSUPPORTED' && server.turns === beforeB, 'fixed [a]: Work b is blocked before dispatch with zero turn/start', JSON.stringify({ turns: server.turns - beforeB, code: workB.error?.code }))
const beforeAgentTurns = server.turns
const agentAttempt = await collect(agent, 'b', 'child').catch(() => ({}))
check(server.turns === beforeAgentTurns && agentB?.code === 'MODEL_UNSUPPORTED', 'fixed [a]: Agent b produces zero dispatch/exact success', JSON.stringify({ turns: server.turns - beforeAgentTurns, resolveCode: agentB?.code, streamCode: agentAttempt?.error?.code }))
check(server.modelLists === 1 && server.threads <= 1, 'catalog warmed once; only Work a created thread/turn', JSON.stringify({ modelLists: server.modelLists, threads: server.threads, turns: server.turns }))
// Step 9 06c: public catalogue never synthesizes ghost ids when the real V∩E is empty.
const workGone = make('chat', 'codex-cli-work', ['gone1', 'gone2'])
const goneList = await workGone.listModels('codex-cli-work')
check(goneList.length === 0, '06c: V={a,b}, E=[gone1,gone2] public listModels returns [] with no ghost rows', JSON.stringify(goneList))
const workMixed = make('chat', 'codex-cli-work', ['a', 'gone'])
check((await workMixed.listModels('codex-cli-work')).map(m => m.id).join(',') === 'a', '06c: V∩E keeps only real a, never adds ghost')
const goneResolved = await workGone.resolveModel('codex-cli-work', 'gone1')
check(goneResolved.id === 'gone1' && goneResolved.provider === 'codex-cli-work', '06c: Work unknown exact fallback remains callable in allowed scope')
const agentGoneAllowed = make('agent', 'codex-cli-agent', ['gone1'])
let agentGone
try { await agentGoneAllowed.resolveModel('codex-cli-agent', 'gone1') } catch (e) { agentGone = e }
check(agentGone?.code === 'MODEL_UNSUPPORTED', '06c: Agent allowed scope gone1 strict resolution rejects MODEL_UNSUPPORTED', String(agentGone?.code))
const beforeGoneTurns = server.turns
const workGoneRun = await collect(workGone, 'gone1', 'work-gone')
check(workGoneRun.error === undefined && server.turns === beforeGoneTurns + 1, '06c: allowed unknown Work gone1 dispatches once', JSON.stringify({ turns: server.turns - beforeGoneTurns, err: workGoneRun.error?.message }))
check(catalog.resolve('codex-cli-work', 'gone1') === undefined, '06c: real catalogue resolve carries no ghost entry')
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
