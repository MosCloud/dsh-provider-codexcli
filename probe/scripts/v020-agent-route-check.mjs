#!/usr/bin/env node
// S1: explicit agent route contract, call boundary, retry policy, and chat isolation.
import { statSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { threadStartResponse } from '../../scripts/lib/codex-fixtures.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
if (statSync(join(root, 'src/adapter.ts')).mtimeMs > statSync(join(root, 'lib/adapter.js')).mtimeMs) {
  console.log('FAIL  lib/adapter.js is older than src/adapter.ts — run the build first')
  process.exit(1)
}

const {
  CodexChatAdapter,
} = await import('../../lib/adapter.js')
const {
  AGENT_ROUTE_CAPABILITIES,
  ROUTE_CAPABILITIES,
  projectChatRequest,
} = await import('../../lib/request-projection.js')
const { BindingStore } = await import('../../lib/binding-store.js')
const { SessionCoordinator } = await import('../../lib/session-coordinator.js')
const {
  LEGACY_ROUTE_DEFAULTS_VERSION,
  ROUTE_DEFAULTS_VERSION,
  mergeRouteDefaults,
  migrateRouteDefaults,
  routeDefaultsMigrationOps,
} = await import('../../lib/index.js')

let failed = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failed += 1
}

class FakeServer {
  constructor() {
    this.running = true
    this.requests = []
    this.turns = []
    this.threadIds = []
    this.latestByThread = new Map()
    this.handlers = new Set()
  }
  onNotification(handler) {
    this.handlers.add(handler)
    return () => { this.handlers.delete(handler) }
  }
  emit(method, params) {
    for (const handler of [...this.handlers]) handler(method, params)
  }
  async stop() { this.running = false }
  async request(method, params) {
    this.requests.push({ method, params })
    if (method === 'thread/start') {
      const id = `thread-${this.requests.length}`
      this.threadIds.push(id)
      return threadStartResponse(id, { ephemeral: params.ephemeral === true })
    }
    if (method === 'thread/resume') {
      return { thread: { id: params.threadId } }
    }
    if (method === 'thread/turns/list') {
      const id = this.latestByThread.get(params.threadId)
      return { data: id === undefined ? [] : [{ id, status: 'completed', items: [] }] }
    }
    if (method === 'turn/start') {
      const id = `turn-${this.turns.length + 1}`
      this.turns.push({ id, threadId: params.threadId, model: params.model })
      this.latestByThread.set(params.threadId, id)
      setTimeout(() => {
        this.emit('item/agentMessage/delta', {
          threadId: params.threadId, turnId: id, itemId: `item-${id}`, delta: 'ok',
        })
        this.emit('item/completed', {
          threadId: params.threadId,
          turnId: id,
          completedAtMs: Date.now(),
          item: { type: 'agentMessage', id: `item-${id}`, text: 'ok', phase: 'final_answer' },
        })
        this.emit('turn/completed', {
          threadId: params.threadId,
          turn: { id, status: 'completed', items: [] },
        })
      }, 0)
      return { turn: { id, status: 'inProgress', items: [] } }
    }
    throw new Error(`unexpected fake request ${method}`)
  }
}

const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
const assistant = text => ({ role: 'assistant', content: [{ type: 'text', text }] })
const base = () => ({
  cwd: () => '/tmp',
  idleRecycleMs: () => 600_000,
  maxThreads: () => 8,
  enabledModels: () => [],
  sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }),
  ensureServer: async () => server,
  serverStopNotice: () => undefined,
})
let role = 'ordinary'
let server = new FakeServer()
const runtime = () => ({ ...base(), sessionRole: () => role })
const adapter = (mode) => new CodexChatAdapter(
  { provider: mode === 'agent' ? 'codex-cli-agent' : 'codex-cli-chat', displayName: 'probe', serviceTier: 'default', ...(mode === undefined ? {} : { mode }) },
  () => server,
  {},
  runtime(),
  2_000,
  { warn: () => {} },
)
async function drain(a, extra) {
  let reason
  const { messages = [user('hi')], ...fields } = extra ?? {}
  for await (const chunk of a.stream({
    model: 'gpt-6.3-astra', reasoningEffort: 'low', messages, ...fields,
  })) {
    if (chunk.type === 'finish') reason = chunk.reason
  }
  return reason
}

const defaultAdapter = adapter(undefined)
const agentAdapter = adapter('agent')
check(defaultAdapter.providerRetryPolicy().maxRetries === 2, 'omitted mode keeps chat retry policy', `-> ${defaultAdapter.providerRetryPolicy().maxRetries}`)
check(agentAdapter.providerRetryPolicy().maxRetries === 0, 'agent mode disables automatic retry', `-> ${agentAdapter.providerRetryPolicy().maxRetries}`)

const chatProjection = projectChatRequest({ provider: 'p', model: 'm', messages: [user('hi')] })
const agentProjection = projectChatRequest({ provider: 'p', model: 'm', messages: [user('hi')] }, { route: 'agent' })
check(chatProjection.history.baseInstructions === ROUTE_CAPABILITIES, 'omitted route keeps exact chat capability contract')
check(agentProjection.history.baseInstructions === AGENT_ROUTE_CAPABILITIES, 'agent route has its own capability contract')
check(chatProjection.history.baseInstructions !== agentProjection.history.baseInstructions && chatProjection.frontier.digest !== agentProjection.frontier.digest, 'route contracts and digests are distinct')

server = new FakeServer()
let error
try { await drain(agentAdapter) } catch (caught) { error = caught }
check(error?.code === 'INVALID_REQUEST' && server.requests.length === 0, 'agent rejects ordinary sessionless before any RPC', `${error?.code}; rpc=${server.requests.length}`)

role = 'ordinary'
server = new FakeServer()
error = undefined
try { await drain(agentAdapter, { sessionId: 'ordinary-session' }) } catch (caught) { error = caught }
check(error?.code === 'INVALID_REQUEST' && server.requests.length === 0, 'agent rejects ordinary session before any RPC', `${error?.code}; rpc=${server.requests.length}`)

role = 'subagent'
server = new FakeServer()
let reason = await drain(agentAdapter, { sessionId: 'child-session' })
check(reason?.kind === 'stop' && server.requests.some(r => r.method === 'thread/start' && r.params.ephemeral === false) && server.requests.some(r => r.method === 'turn/start'), 'agent admits subagent session and runs persistent turn', JSON.stringify({ reason: reason?.kind, methods: server.requests.map(r => r.method) }))

role = 'ordinary'
server = new FakeServer()
reason = await drain(agentAdapter, { sessionId: 'aux-session', purpose: 'compaction' })
check(reason?.kind === 'stop' && server.requests.some(r => r.method === 'thread/start' && r.params.ephemeral === true), 'agent auxiliary purpose stays ephemeral and allowed', JSON.stringify(server.requests.map(r => r.method)))

role = undefined
server = new FakeServer()
reason = await drain(defaultAdapter)
check(reason?.kind === 'stop' && server.requests.some(r => r.method === 'thread/start' && r.params.ephemeral === true), 'chat sessionless behavior is unchanged', JSON.stringify(server.requests.map(r => r.method)))

// Switching routes on one DSH subagent session must rebuild through the shared
// binding/coordinator path rather than append an agent request to the chat thread.
const bindDir = mkdtempSync(join(tmpdir(), 'v020-route-bindings-'))
process.env.DSH_CODEXCLI_BINDINGS = join(bindDir, 'bindings.json')
const store = new BindingStore()
const loaded = await store.load()
if (!loaded.storeReadable) throw new Error('isolated binding store is unreadable')
const coordinator = new SessionCoordinator(store)
const bindingsReady = async () => {}
role = 'subagent'
server = new FakeServer()
const routedRuntime = (mode) => ({
  ...runtime(),
  sessionCoordinator: coordinator,
  bindingsReady,
  sessionRole: () => role,
  // Exercise cold restore/digest verification on every reused binding.
  idleRecycleMs: () => 0,
})
const routeAdapter = mode => new CodexChatAdapter(
  { provider: mode === 'agent' ? 'codex-cli-agent' : 'codex-cli-chat', displayName: 'probe', serviceTier: 'default', mode },
  () => server,
  {},
  routedRuntime(mode),
  2_000,
  { warn: () => {} },
)
const firstChat = routeAdapter('chat')
const switchedAgent = routeAdapter('agent')
// Each adapter needs its own runtime getter closure, but both share coordinator/store.
await drain(firstChat, { sessionId: 'switch-session' })
const chatThread = server.threadIds[0]
const boundBefore = store.getBindings()['switch-session']?.threadId
await drain(switchedAgent, {
  sessionId: 'switch-session',
  messages: [user('hi'), assistant('ok'), user('next')],
})
const threadsStarted = [...server.threadIds]
const newAgentTurn = server.turns.at(-1)
const forbiddenCalls = server.requests.filter(r => r.method === 'thread/delete' || r.method === 'thread/archive')
check(boundBefore === chatThread && threadsStarted.length === 2 && newAgentTurn?.threadId !== chatThread && forbiddenCalls.length === 0,
  'chat→agent route switch rebuilds via shared binding/digest instead of appending old chat thread',
  JSON.stringify({ boundBefore, threadsStarted, newAgentTurn, forbiddenCalls }))
const lastThread = store.getBindings()['switch-session']?.threadId
check(lastThread !== undefined && lastThread !== chatThread && lastThread === newAgentTurn?.threadId,
  'shared store records the new agent target without deleting the old thread',
  JSON.stringify({ lastThread, chatThread }))

// Same-route control with the same complete continuation history: cold restore
// must verify the committed frontier and keep using the original thread.
server = new FakeServer()
const sameRouteChat = routeAdapter('chat')
await drain(sameRouteChat, { sessionId: 'same-route-session' })
const sameThread = server.threadIds[0]
await drain(sameRouteChat, {
  sessionId: 'same-route-session',
  messages: [user('hi'), assistant('ok'), user('next')],
})
const sameForbidden = server.requests.filter(r => r.method === 'thread/delete' || r.method === 'thread/archive')
check(server.threadIds.length === 1 && server.turns.at(-1)?.threadId === sameThread
  && server.requests.some(r => r.method === 'thread/resume') && sameForbidden.length === 0,
  'same-route cold restore with complete history reuses the original thread',
  JSON.stringify({ threadIds: server.threadIds, turn: server.turns.at(-1), methods: server.requests.map(r => r.method) }))
store.close()
rmSync(bindDir, { recursive: true, force: true })

// Versioned built-in defaults: an old profile snapshot gains only newly
// introduced defaults, preserving every explicit customization and opt-out.
{
  const customChat = { displayName: 'My Codex Chat', tools: false, serviceTier: 'flex' }
  const customAgent = { displayName: 'My Own Agent', mode: 'agent', tools: false, serviceTier: 'priority' }
  const legacy = { 'codex-cli-chat': customChat }
  const merged = mergeRouteDefaults(legacy, LEGACY_ROUTE_DEFAULTS_VERSION)
  check(ROUTE_DEFAULTS_VERSION === 2 && merged['codex-cli-chat'] === customChat
    && merged['codex-cli-agent']?.displayName === 'OpenAI (Codex CLI) · Agent'
    && merged['codex-cli-agent']?.mode === 'agent' && merged['codex-cli-agent']?.tools === false
    && merged['codex-cli-agent']?.serviceTier === 'default' && !Object.hasOwn(legacy, 'codex-cli-agent'),
  'legacy route snapshot gains the default agent without mutating or replacing chat', JSON.stringify(merged))
  const custom = mergeRouteDefaults({ ...legacy, 'codex-cli-agent': customAgent }, LEGACY_ROUTE_DEFAULTS_VERSION)
  check(custom['codex-cli-agent'] === customAgent, 'an explicit route with the same id is never overwritten')
  const disabled = mergeRouteDefaults(legacy, LEGACY_ROUTE_DEFAULTS_VERSION, ['codex-cli-agent'])
  check(!Object.hasOwn(disabled, 'codex-cli-agent'), 'disabledDefaultRoutes suppresses a new built-in')
  const current = mergeRouteDefaults(legacy, ROUTE_DEFAULTS_VERSION)
  check(!Object.hasOwn(current, 'codex-cli-agent'), 'a profile already at the current defaults version stays authoritative')
  const inherited = mergeRouteDefaults({}, LEGACY_ROUTE_DEFAULTS_VERSION)
  check(!Object.hasOwn(inherited, 'codex-cli-chat') && Object.hasOwn(inherited, 'codex-cli-agent'),
    'a legacy empty map receives only the newly introduced agent, not already-current chat')
}

{
  let state = {
    revision: 7,
    user: { routes: { 'codex-cli-chat': { displayName: 'My Codex Chat', tools: false, serviceTier: 'default' } } },
    value: { routes: { 'codex-cli-chat': { displayName: 'My Codex Chat', tools: false, serviceTier: 'default' } }, disabledDefaultRoutes: [] },
  }
  const opsSeen = []
  const fakeSettings = {
    describe: () => [{ ns: 'llm-codex-cli', revision: state.revision, user: structuredClone(state.user), value: structuredClone(state.value) }],
    async mutate(ns, ops, expectedRevision) {
      opsSeen.push({ ns, ops: structuredClone(ops), expectedRevision })
      if (expectedRevision !== state.revision) throw { code: 'SETTINGS_CONFLICT' }
      state.revision += 1
      for (const op of ops) {
        if (op.path[0] === 'routeDefaultsVersion') {
          state.user.routeDefaultsVersion = op.value
          state.value.routeDefaultsVersion = op.value
        } else if (op.path[0] === 'routes') {
          state.user.routes[op.path[1]] = structuredClone(op.value)
          state.value.routes[op.path[1]] = structuredClone(op.value)
        }
      }
    },
  }
  const first = await migrateRouteDefaults(fakeSettings, 'llm-codex-cli')
  const second = await migrateRouteDefaults(fakeSettings, 'llm-codex-cli')
  check(first === 'migrated' && second === 'not-needed' && opsSeen.length === 1
    && opsSeen[0].expectedRevision === 7
    && opsSeen[0].ops.some(op => op.op === 'set' && op.path.join('.') === 'routes.codex-cli-agent')
    && opsSeen[0].ops.some(op => op.op === 'set' && op.path.join('.') === 'routeDefaultsVersion' && op.value === 2)
    && state.user.routes['codex-cli-chat'].displayName === 'My Codex Chat'
    && state.user.routes['codex-cli-agent'].mode === 'agent'
    && state.user.routeDefaultsVersion === 2,
  'one migration writes the missing route + version marker with optimistic revision; rerun is a no-op',
  JSON.stringify({ first, second, calls: opsSeen.length, state }))
  const verifyOps = (user, value, options) => routeDefaultsMigrationOps({
    ns: 'llm-codex-cli', revision: 9, user, value,
  }, ROUTE_DEFAULTS_VERSION, options)
  check(verifyOps({ routes: state.user.routes, routeDefaultsVersion: 2, disabledDefaultRoutes: ['codex-cli-agent'] }, state.value).length === 0,
    'current-version profile stays authoritative even if it removes a built-in later')
  const disabledOps = verifyOps({ routes: { 'codex-cli-chat': state.user.routes['codex-cli-chat'] }, disabledDefaultRoutes: ['codex-cli-agent'] }, {
    routes: { 'codex-cli-chat': state.user.routes['codex-cli-chat'] }, disabledDefaultRoutes: ['codex-cli-agent'],
  })
  check(disabledOps.length === 1 && disabledOps[0].path.join('.') === 'routeDefaultsVersion'
    && disabledOps[0].value === 2,
  'legacy profile with disabledDefaultRoutes opts out and only records the version marker', JSON.stringify(disabledOps))
  const absentRoutesOps = verifyOps({}, { routes: {}, disabledDefaultRoutes: [] }, { routesDeclared: false })
  check(absentRoutesOps.length === 3
    && absentRoutesOps.some(op => op.path.join('.') === 'routes.codex-cli-chat')
    && absentRoutesOps.some(op => op.path.join('.') === 'routes.codex-cli-agent')
    && absentRoutesOps.some(op => op.path.join('.') === 'routeDefaultsVersion'),
  'a profile omitting routes initializes the complete built-in table plus marker', JSON.stringify(absentRoutesOps))
  const absentRoutesDisabledOps = verifyOps({ disabledDefaultRoutes: ['codex-cli-agent'] }, {
    routes: {}, disabledDefaultRoutes: ['codex-cli-agent'],
  }, { routesDeclared: false })
  check(absentRoutesDisabledOps.length === 2
    && absentRoutesDisabledOps.some(op => op.path.join('.') === 'routes.codex-cli-chat')
    && !absentRoutesDisabledOps.some(op => op.path.join('.') === 'routes.codex-cli-agent')
    && absentRoutesDisabledOps.some(op => op.path.join('.') === 'routeDefaultsVersion'),
  'omitted routes + disabledDefaultRoutes initializes chat only and records marker', JSON.stringify(absentRoutesDisabledOps))
  const absentRoutesCurrentOps = verifyOps({ routeDefaultsVersion: 2 }, { routes: {}, disabledDefaultRoutes: [] }, { routesDeclared: false })
  check(absentRoutesCurrentOps.length === 2
    && absentRoutesCurrentOps.every(op => op.path.join('.').startsWith('routes.'))
    && absentRoutesCurrentOps.some(op => op.path.join('.') === 'routes.codex-cli-chat')
    && absentRoutesCurrentOps.some(op => op.path.join('.') === 'routes.codex-cli-agent'),
  'omitted routes at current marker still initialize complete defaults without rewriting marker', JSON.stringify(absentRoutesCurrentOps))
  const explicitEmptyOps = verifyOps({ routes: {} }, { routes: {}, disabledDefaultRoutes: [] }, { routesDeclared: true })
  check(explicitEmptyOps.length === 2
    && explicitEmptyOps.some(op => op.path.join('.') === 'routes.codex-cli-agent')
    && !explicitEmptyOps.some(op => op.path.join('.') === 'routes.codex-cli-chat')
    && explicitEmptyOps.some(op => op.path.join('.') === 'routeDefaultsVersion'),
  'explicit empty routes map still follows legacy version migration (new agent only)', JSON.stringify(explicitEmptyOps))

  let conflicts = 0
  let conflictState = { revision: 3, user: { routes: { 'codex-cli-chat': state.user.routes['codex-cli-chat'] } } }
  const conflictSettings = {
    describe: () => [{ ns: 'llm-codex-cli', revision: conflictState.revision, user: structuredClone(conflictState.user), value: structuredClone(conflictState.user) }],
    async mutate(ns, ops, expectedRevision) {
      conflicts += 1
      if (conflicts === 1) {
        conflictState.revision += 1
        throw { code: 'SETTINGS_CONFLICT' }
      }
      if (expectedRevision !== conflictState.revision) throw { code: 'SETTINGS_CONFLICT' }
      conflictState.revision += 1
      conflictState.user.routes['codex-cli-agent'] = ops.find(op => op.path[1] === 'codex-cli-agent').value
      conflictState.user.routeDefaultsVersion = 2
    },
  }
  const retried = await migrateRouteDefaults(conflictSettings, 'llm-codex-cli')
  check(retried === 'migrated' && conflicts === 2 && conflictState.revision === 5
    && conflictState.user.routes['codex-cli-agent'].mode === 'agent',
  'concurrent settings edit is re-read once and migration succeeds against the fresh revision',
  JSON.stringify({ retried, conflicts, revision: conflictState.revision }))

  let switchedCalls = 0
  let switchedState = {
    revision: 11,
    user: { codexBin: 'codex' },
    value: { routes: {}, disabledDefaultRoutes: [] },
  }
  const switchedSettings = {
    describe: () => [{
      ns: 'llm-codex-cli',
      revision: switchedState.revision,
      user: structuredClone(switchedState.user),
      value: structuredClone(switchedState.value),
    }],
    async mutate() {
      switchedCalls += 1
      // The concurrent user save wins the revision and explicitly chooses
      // current-version chat-only before our stale startup snapshot retries.
      switchedState = {
        revision: 12,
        user: {
          routes: { 'codex-cli-chat': { displayName: 'User Saved Chat', tools: false, serviceTier: 'default' } },
          routeDefaultsVersion: 2,
        },
        value: {
          routes: { 'codex-cli-chat': { displayName: 'User Saved Chat', tools: false, serviceTier: 'default' } },
          disabledDefaultRoutes: [],
          routeDefaultsVersion: 2,
        },
      }
      throw { code: 'SETTINGS_CONFLICT' }
    },
  }
  const switched = await migrateRouteDefaults(switchedSettings, 'llm-codex-cli', undefined, { routesDeclared: false })
  check(switched === 'not-needed' && switchedCalls === 1 && switchedState.user.routeDefaultsVersion === 2
    && Object.keys(switchedState.user.routes).join(',') === 'codex-cli-chat',
  'conflict re-read observes user-saved current chat-only routes and performs no stale second write',
  JSON.stringify({ switched, calls: switchedCalls, user: switchedState.user }))

  check(await migrateRouteDefaults(undefined, 'llm-codex-cli') === 'unavailable'
    && await migrateRouteDefaults({}, 'llm-codex-cli') === 'unavailable',
  'minimal hosts without the settings API keep loading without migration')
}

// A pure-chat profile must still apply on a minimal host Context that provides
// neither storageDomain nor Typert provide/remote. Activity facilities are lazy.
{
  const { apply } = await import('../../lib/index.js')
  const injectRequests = []
  const disposers = []
  const logs = []
  const registeredAdapters = []
  const previousBindings = process.env.DSH_CODEXCLI_BINDINGS
  const chatDir = mkdtempSync(join(tmpdir(), 'v020-chat-only-'))
  process.env.DSH_CODEXCLI_BINDINGS = join(chatDir, 'bindings.json')
  const getters = {
    codexBin: { get: () => join(root, 'probe/scripts/v020-fake-codex.mjs') },
    cwd: { get: () => undefined },
    modelCacheTtlMinutes: { get: () => 60 },
    idleRecycleMinutes: { get: () => 10 },
    maxThreads: { get: () => 8 },
    models: { get: () => [] },
    threadSection: { get: () => '' },
    injectThirdPartyProfile: { get: () => false },
    refreshToken: { get: () => 0 },
    routes: { get: () => ({ 'codex-cli-chat': { displayName: 'Chat only', tools: false, serviceTier: 'default' } }) },
  }
  const chatCtx = {
    fiber: { entry: { options: { id: 'llm-codex-cli' } } },
    inject: (names, callback) => {
      injectRequests.push([...names])
      if (names.includes('storageDomain')) throw new Error('pure chat unexpectedly requested activity storage')
      return callback({
        effect: fn => { const disposer = fn(); disposers.push(disposer); return disposer },
        settings: { configure: () => {} },
        sessions: { get: id => ({ id, header: {} }) },
        get: name => name === 'sandboxPolicy'
          ? { resolve: () => ({ mode: 'read-only', workspaceRoot: '/tmp' }) }
          : undefined,
      })
    },
    effect: fn => { const disposer = fn(); disposers.push(disposer); return disposer },
    on: () => {},
    logger: {
      debug: message => logs.push(String(message)),
      info: message => logs.push(String(message)),
      warn: message => logs.push(String(message)),
      error: message => logs.push(String(message)),
    },
    llm: {
      registerAdapter: (providers, adapter) => { registeredAdapters.push({ providers, adapter }); return () => {} },
      registerConfigurableProviders: () => () => {},
    },
  }
  let applied = true
  let applyError
  try { apply(chatCtx, getters) } catch (error) { applied = false; applyError = error }
  check(applied && registeredAdapters.length === 1 && registeredAdapters[0].providers[0] === 'codex-cli-chat'
    && !injectRequests.some(names => names.includes('storageDomain')),
  'pure-chat apply on minimal host needs no activity storage or Typert remote',
  JSON.stringify({ applyError: applyError instanceof Error ? applyError.message : applyError, injectRequests, adapters: registeredAdapters.map(entry => entry.providers) }))
  await new Promise(resolve => setTimeout(resolve, 50))
  for (const dispose of disposers.reverse()) {
    try {
      const result = typeof dispose === 'function' ? dispose() : undefined
      if (result && typeof result.then === 'function') await result
    } catch { /* shutdown best effort */ }
  }
  if (previousBindings === undefined) delete process.env.DSH_CODEXCLI_BINDINGS
  else process.env.DSH_CODEXCLI_BINDINGS = previousBindings
  rmSync(chatDir, { recursive: true, force: true })
}

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
