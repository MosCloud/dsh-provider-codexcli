#!/usr/bin/env node
// v0.2.3 catalogue generation and bounded cold-start contracts.
// Uses a fake in-memory app-server only; no real CLI or model is started.
import { ModelCatalog } from '../../lib/catalog.js'
import { CodexChatAdapter, DEFAULT_IDLE_TIMEOUT_MS } from '../../lib/adapter.js'

let failed = 0
const check = (ok, name, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : '  ' + JSON.stringify(detail)}`); if (!ok) failed += 1 }
const logger = { debug: () => {}, warn: () => {} }
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

class FakeServer {
  constructor(models) { this.models = [...models]; this.fail = false; this.gate = null; this.calls = 0 }
  async request(method) {
    if (method !== 'model/list') throw new Error('unsupported ' + method)
    this.calls += 1
    if (this.gate) await this.gate
    if (this.fail) throw new Error('fake model/list failure')
    return { data: this.models.map(id => ({ id, model: id, displayName: id, hidden: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }] })), nextCursor: null }
  }
}
const makeAdapter = (catalog, getServer, extra = {}, mode = 'chat') => new CodexChatAdapter(
  { provider: 'codex-cli-chat', displayName: 'probe', mode, serviceTier: 'default' },
  getServer,
  catalog,
  { cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => [], serverStopNotice: () => undefined, ...extra },
  DEFAULT_IDLE_TIMEOUT_MS,
  logger,
)
const rejectsServer = async run => { try { await run(); return false } catch (error) { return error?.code === 'SERVER' } }

// Warm cache never starts a server or re-probes on ordinary reads.
{
  const server = new FakeServer(['alpha', 'beta'])
  const catalog = new ModelCatalog(() => server, () => 60_000)
  await catalog.refresh()
  let ensureCalls = 0
  const adapter = makeAdapter(catalog, () => server, { ensureServer: async () => { ensureCalls += 1; return server } })
  const models = await adapter.listModels('codex-cli-chat')
  check(models.map(m => m.id).join() === 'alpha,beta' && ensureCalls === 0 && server.calls === 1, 'warm cache serves without ensureServer or a new probe', { ensureCalls, calls: server.calls })
}

// Pending settings refresh waits for the fresh generation and returns the new set.
{
  const server = new FakeServer(['alpha'])
  const catalog = new ModelCatalog(() => server, () => 60_000)
  await catalog.refresh()
  let release
  server.gate = new Promise(resolve => { release = resolve })
  server.models = ['alpha', 'beta', 'gamma']
  const pending = catalog.refresh()
  let ensureCalls = 0
  const adapter = makeAdapter(catalog, () => server, { pendingSettingsRefresh: () => pending, ensureServer: async () => { ensureCalls += 1; return server } })
  let settled = false
  const listing = adapter.listModels('codex-cli-chat').then(value => { settled = true; return value })
  await delay(10)
  const waited = settled === false
  release(); server.gate = null
  const models = await listing
  check(waited && models.map(m => m.id).join() === 'alpha,beta,gamma' && ensureCalls === 0, 'pending settings refresh waits for the delayed fresh catalogue and returns the new models', { waited, ensureCalls, models: models.map(m => m.id) })
}

// A failed pending refresh stays token-bound: even a delayed read must not report stale cache.
{
  const server = new FakeServer(['alpha'])
  const catalog = new ModelCatalog(() => server, () => 60_000)
  await catalog.refresh()
  server.fail = true
  let pending = catalog.refresh()
  const adapter = makeAdapter(catalog, () => server, {
    pendingSettingsRefresh: () => pending,
    clearSettingsRefresh: p => { if (p === pending) pending = undefined },
  })
  const failed = await rejectsServer(() => adapter.listModels('codex-cli-chat'))
  check(failed === true && catalog.current().map(e => e.info.id).join() === 'alpha', 'failed pending refresh rejects instead of reporting the stale snapshot as fresh')
  await delay(2100)
  const delayed = await rejectsServer(() => adapter.listModels('codex-cli-chat'))
  check(delayed === true && pending !== undefined, 'a delayed settings read beyond two seconds still sees the failed token-bound refresh, not the old cache')
  server.models = ['alpha', 'beta']
  server.fail = false
  const recovered = await adapter.listModels('codex-cli-chat')
  const callsAfterRecover = server.calls
  const warm = await adapter.listModels('codex-cli-chat')
  check(recovered.map(m => m.id).join() === 'alpha,beta' && pending === undefined && warm.map(m => m.id).join() === 'alpha,beta' && server.calls === callsAfterRecover,
    'a successful retry clears the failed token record and later warm reads reuse the fresh cache', { callsAfterRecover, calls: server.calls })
}

// A pending refresh that lost its child retries once after ensureServer starts the new child.
{
  const oldServer = new FakeServer(['old'])
  const newServer = new FakeServer(['new-a', 'new-b'])
  let current
  const catalog = new ModelCatalog(() => current, () => 60_000)
  current = oldServer; await catalog.refresh()
  current = undefined
  const pending = Promise.resolve(false)
  let ensureCalls = 0
  const adapter = makeAdapter(catalog, () => current, {
    pendingSettingsRefresh: () => pending,
    ensureServer: async () => { ensureCalls += 1; current = newServer; return newServer },
  })
  const models = await adapter.listModels('codex-cli-chat')
  check(ensureCalls === 1 && models.map(m => m.id).join() === 'new-a,new-b', 'refresh failure after child retirement starts the new child and retries the probe', { ensureCalls, models: models.map(m => m.id) })
}

// Cold start: ensureServer supplies the first child within the shared budget.
{
  let server
  const catalog = new ModelCatalog(() => server, () => 60_000)
  let ensureCalls = 0
  const adapter = makeAdapter(catalog, () => server, { ensureServer: async () => { ensureCalls += 1; await delay(5); server = new FakeServer(['cold-a', 'cold-b']); return server } })
  const models = await adapter.listModels('codex-cli-chat')
  check(models.map(m => m.id).join() === 'cold-a,cold-b' && ensureCalls === 1, 'cold listModels starts the server once and fills the catalogue', { ensureCalls })
}

// Hung ensureServer is bounded by the total catalogue budget.
{
  const catalog = new ModelCatalog(() => undefined, () => 60_000)
  const adapter = makeAdapter(catalog, () => undefined, {
    ensureServer: () => new Promise(() => {}),
    catalogWaitMs: () => 90,
  })
  const started = Date.now()
  const failed = await rejectsServer(() => adapter.listModels('codex-cli-chat'))
  const elapsed = Date.now() - started
  check(failed === true && elapsed >= 70 && elapsed < 800, 'hung cold startup fails with SERVER within the shared bounded budget', { elapsed })
}

// Exhausted budget must not start ensureServer or produce an unhandled rejection.
{
  const unhandled = []
  const onUnhandled = reason => { unhandled.push(String(reason)) }
  process.on('unhandledRejection', onUnhandled)
  const catalog = new ModelCatalog(() => undefined, () => 60_000)
  let ensureCalls = 0
  const adapter = makeAdapter(catalog, () => undefined, {
    pendingSettingsRefresh: () => new Promise(() => {}),
    ensureServer: () => { ensureCalls += 1; return Promise.reject(new Error('failed after timeout')) },
    catalogWaitMs: () => 50,
  })
  const started = Date.now()
  const failed = await rejectsServer(() => adapter.listModels('codex-cli-chat'))
  const elapsed = Date.now() - started
  await delay(40)
  process.removeListener('unhandledRejection', onUnhandled)
  check(failed === true && elapsed < 500 && ensureCalls === 0 && unhandled.length === 0,
    'budget exhaustion never invokes ensureServer and produces no unhandled rejection', { elapsed, ensureCalls, unhandled })
}

// Startup failure followed by a fix: the first call fails, the next succeeds.
{
  let server
  let failStart = true
  let ensureCalls = 0
  const catalog = new ModelCatalog(() => server, () => 60_000)
  const adapter = makeAdapter(catalog, () => server, {
    ensureServer: async () => { ensureCalls += 1; if (failStart) throw new Error('bad codexBin'); server = new FakeServer(['fixed']); return server },
    catalogWaitMs: () => 120,
  })
  const first = await rejectsServer(() => adapter.listModels('codex-cli-chat'))
  failStart = false
  const models = await adapter.listModels('codex-cli-chat')
  check(first === true && models.map(m => m.id).join() === 'fixed' && ensureCalls === 2, 'failed startup reports SERVER and a later call recovers after the binary is fixed', { ensureCalls })
}

// Binary change: invalidate drops the old snapshot, next read starts the new child.
{
  const oldServer = new FakeServer(['old'])
  let current = oldServer
  const catalog = new ModelCatalog(() => current, () => 60_000)
  await catalog.refresh()
  current = undefined
  catalog.invalidate()
  let ensureCalls = 0
  const newServer = new FakeServer(['b-one', 'b-two'])
  const adapter = makeAdapter(catalog, () => current, { ensureServer: async () => { ensureCalls += 1; current = newServer; return newServer } })
  const models = await adapter.listModels('codex-cli-chat')
  check(ensureCalls === 1 && models.map(m => m.id).join() === 'b-one,b-two', 'invalidate after a binary change prevents the old cache from confirming the new CLI', { ensureCalls })
}

// Invalidate during an in-flight refresh: the stale result cannot commit.
{
  let release
  const oldServer = new FakeServer(['old']); oldServer.gate = new Promise(resolve => { release = resolve })
  const catalog = new ModelCatalog(() => oldServer, () => 60_000)
  const running = catalog.refresh()
  catalog.invalidate()
  release()
  const ok = await running
  check(ok === false && catalog.current().length === 0, 'invalidation during an in-flight refresh discards its result', { ok, entries: catalog.current().length })
}

// Agent route never starts a child for its public catalogue.
{
  let ensureCalls = 0
  const catalog = new ModelCatalog(() => undefined, () => 60_000)
  const adapter = makeAdapter(catalog, () => undefined, { ensureServer: async () => { ensureCalls += 1; return new FakeServer([]) } }, 'agent')
  const models = await adapter.listModels('codex-cli-chat')
  check(Array.isArray(models) && models.length === 0 && ensureCalls === 0, 'Agent listModels returns [] without ensureServer or a catalogue wait', { ensureCalls })
}


// 8S fixed [a]: Work only exposes a and rejects a turn for b before any child
// request; Agent strictly rejects b and keeps its public catalogue empty.
{
  const server = new FakeServer(['a', 'b'])
  const catalog = new ModelCatalog(() => server, () => 60_000)
  await catalog.refresh()
  let ensureCalls = 0
  const work = makeAdapter(catalog, () => server, { enabledModels: () => ['a'], ensureServer: async () => { ensureCalls += 1; return server } })
  const listed = await work.listModels('codex-cli-chat')
  check(listed.map(m => m.id).join() === 'a', 'fixed [a] Work public catalogue exposes only a', listed.map(m => m.id))
  const beforeCalls = server.calls
  let workError
  try {
    for await (const _chunk of work.stream({
      provider: 'codex-cli-chat', model: 'b',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'must not dispatch' }] }],
    })) { /* refuse */ }
  } catch (error) { workError = error }
  check(workError?.code === 'MODEL_UNSUPPORTED' && ensureCalls === 0 && server.calls === beforeCalls,
    'fixed [a] Work b turn is rejected with zero child requests/turn dispatch', { code: workError?.code, ensureCalls, calls: server.calls - beforeCalls })
  let agentEnsureCalls = 0
  let agentTurnStarts = 0
  const agentServer = {
    calls: 0,
    async request(method) {
      if (method === 'turn/start') agentTurnStarts += 1
      throw new Error('no child request expected for Agent b')
    },
  }
  const agent = makeAdapter(catalog, () => agentServer, {
    enabledModels: () => ['a'], ensureServer: async () => { agentEnsureCalls += 1; return agentServer },
  }, 'agent')
  let agentError
  try { await agent.resolveModel('codex-cli-chat', 'b') } catch (error) { agentError = error }
  check(agentError?.code === 'MODEL_UNSUPPORTED' && agentEnsureCalls === 0 && agentTurnStarts === 0,
    'fixed [a] Agent b strict resolution rejects with zero child/turn starts', { code: agentError?.code, agentEnsureCalls, agentTurnStarts })
  check((await agent.listModels('codex-cli-chat')).length === 0 && agentEnsureCalls === 0,
    'fixed [a] Agent public catalogue stays empty without starting a child')
}

console.log(failed ? `\n${failed} FAILED` : '\nALL PASS')
process.exitCode = failed ? 1 : 0
