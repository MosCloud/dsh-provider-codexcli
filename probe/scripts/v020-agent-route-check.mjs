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
  BUILT_IN_ROUTE_DEFAULTS,
  LEGACY_ROUTE_DEFAULTS_VERSION,
  ROUTE_DEFAULTS_VERSION,
  mergeRouteDefaults,
  migrateRouteDefaults: migrate,
  planRouteDefaults: plan,
  routeDefaultsMigrationOps,
} = await import('../../lib/index.js')

// Keep the historical v3 migration algorithm tested at its explicit target.
// Current migration and execution cases run at the end of this same verify step.
const planRouteDefaults = (routes, from, disabled, to = 3) => plan(routes, from, disabled, to)
const migrateRouteDefaults = (settings, ns, logger, options) => migrate(settings, ns, logger, options, 3)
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
  { provider: mode === 'agent' ? 'codex-cli-agent' : 'codex-cli-work', displayName: 'probe', serviceTier: 'default', ...(mode === undefined ? {} : { mode }) },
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
const chatAdapter = adapter('chat')
const agentAdapter = adapter('agent')
check(defaultAdapter.providerRetryPolicy().maxRetries === 0, 'omitted mode disables automatic provider retry', `-> ${defaultAdapter.providerRetryPolicy().maxRetries}`)
check(chatAdapter.providerRetryPolicy().maxRetries === 0, 'explicit chat mode disables automatic provider retry', `-> ${chatAdapter.providerRetryPolicy().maxRetries}`)
check(agentAdapter.providerRetryPolicy().maxRetries === 0, 'agent mode disables automatic retry', `-> ${agentAdapter.providerRetryPolicy().maxRetries}`)
{
  const model = { provider: 'codex-cli-agent', id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }
  const catalog = {
    ensureFilled: async () => {},
    current: () => [{ info: model }],
    resolve: () => model,
  }
  const visible = new CodexChatAdapter(
    { provider: 'codex-cli-work', displayName: 'Work', serviceTier: 'default' },
    () => server, catalog, runtime(), 2_000, { warn: () => {} },
  )
  const hidden = new CodexChatAdapter(
    { provider: 'codex-cli-agent', displayName: 'Agent', serviceTier: 'default', mode: 'agent' },
    () => server, catalog, runtime(), 2_000, { warn: () => {} },
  )
  const listedWork = await visible.listModels('codex-cli-work')
  const listedAgent = await hidden.listModels('codex-cli-agent')
  const resolvedAgent = await hidden.resolveModel('codex-cli-agent', 'gpt-6.3-astra')
  check(listedWork.length === 1 && listedWork[0].id === 'gpt-6.3-astra' && listedAgent.length === 0,
    'Work is published to the public model catalog while Agent is hidden', JSON.stringify({ listedWork, listedAgent }))
  check(resolvedAgent.id === 'gpt-6.3-astra' && resolvedAgent.provider === 'codex-cli-agent',
    'fixed Agent delegation still resolves its strict catalog model while hidden from listing')
}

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
check(reason?.kind === 'stop' && server.requests.some(r => r.method === 'thread/start' && r.params.ephemeral === true), 'work sessionless behavior is unchanged', JSON.stringify(server.requests.map(r => r.method)))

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
  { provider: mode === 'agent' ? 'codex-cli-agent' : 'codex-cli-work', displayName: 'probe', serviceTier: 'default', mode },
  () => server,
  {},
  routedRuntime(mode),
  2_000,
  { warn: () => {} },
)
const firstWork = routeAdapter('chat')
const switchedAgent = routeAdapter('agent')
// Each adapter needs its own runtime getter closure, but both share coordinator/store.
await drain(firstWork, { sessionId: 'switch-session' })
const workThread = server.threadIds[0]
const boundBefore = store.getBindings()['switch-session']?.threadId
await drain(switchedAgent, {
  sessionId: 'switch-session',
  messages: [user('hi'), assistant('ok'), user('next')],
})
const threadsStarted = [...server.threadIds]
const newAgentTurn = server.turns.at(-1)
const forbiddenCalls = server.requests.filter(r => r.method === 'thread/delete' || r.method === 'thread/archive')
check(boundBefore === workThread && threadsStarted.length === 2 && newAgentTurn?.threadId !== workThread && forbiddenCalls.length === 0,
  'work→agent route switch rebuilds via shared binding/digest instead of appending old work thread',
  JSON.stringify({ boundBefore, threadsStarted, newAgentTurn, forbiddenCalls }))
const lastThread = store.getBindings()['switch-session']?.threadId
check(lastThread !== undefined && lastThread !== workThread && lastThread === newAgentTurn?.threadId,
  'shared store records the new agent target without deleting the old thread',
  JSON.stringify({ lastThread, workThread }))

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

// Versioned built-in defaults and the v3 Chat -> Work rename: preserve
// explicit customizations, honor removals/opt-outs, and report conflicts.
{
  const oldDefault = { displayName: 'OpenAI (Codex CLI) · Chat', mode: 'chat', tools: false, serviceTier: 'default' }
  const customChat = { displayName: 'My Codex Chat', mode: 'chat', tools: false, serviceTier: 'flex' }
  const customAgent = { displayName: 'My Own Agent', mode: 'agent', tools: false, serviceTier: 'priority' }
  check(ROUTE_DEFAULTS_VERSION === 4 && BUILT_IN_ROUTE_DEFAULTS.length === 1
    && BUILT_IN_ROUTE_DEFAULTS[0]?.id === 'codex-cli'
    && BUILT_IN_ROUTE_DEFAULTS[0]?.config.displayName === 'OpenAI (Codex CLI)',
  'v4 canonical built-in is the unified provider')
  const legacyDefault = planRouteDefaults({ 'codex-cli-chat': oldDefault }, 2)
  check(legacyDefault.conflicts.length === 0
    && legacyDefault.routes['codex-cli-work']?.displayName === 'OpenAI (Codex CLI) · Work'
    && !Object.hasOwn(legacyDefault.routes, 'codex-cli-chat')
    && !Object.hasOwn(legacyDefault.routes, 'codex-cli-agent'),
  'v2 textual old default renames to Work without re-adding a removed Agent', JSON.stringify(legacyDefault.routes))
  const custom = planRouteDefaults({ 'codex-cli-chat': customChat, 'codex-cli-agent': customAgent }, 2)
  check(custom.conflicts.length === 0 && custom.routes['codex-cli-work']?.displayName === 'My Codex Chat'
    && custom.routes['codex-cli-work']?.serviceTier === 'flex'
    && custom.routes['codex-cli-agent']?.serviceTier === 'priority'
    && !Object.hasOwn(custom.routes, 'codex-cli-chat'),
  'v2 explicit custom Chat renames to Work while preserving custom fields and Agent', JSON.stringify(custom.routes))
  const fromV1 = planRouteDefaults({ 'codex-cli-chat': customChat }, LEGACY_ROUTE_DEFAULTS_VERSION)
  check(fromV1.routes['codex-cli-work']?.displayName === 'My Codex Chat'
    && fromV1.routes['codex-cli-agent']?.mode === 'agent' && !Object.hasOwn(fromV1.routes, 'codex-cli-chat'),
  'v1 Chat snapshot renames to Work and receives the v2 Agent default', JSON.stringify(fromV1.routes))
  const oldDisabled = planRouteDefaults({}, 2, ['codex-cli-chat', 'codex-cli-agent', 'custom'], 3)
  check(oldDisabled.disabledDefaultRoutes.join(',') === 'codex-cli-work,codex-cli-agent,custom'
    && Object.keys(oldDisabled.routes).length === 0,
  'disabled legacy Chat id maps to Work and explicit removals stay removed', JSON.stringify(oldDisabled))
  const inherited = planRouteDefaults({}, 0, [], 3)
  check(Object.keys(inherited.routes).sort().join(',') === 'codex-cli-agent,codex-cli-work',
  'omitted routes at version 0 initialize the complete canonical built-in table')
  const conflict = planRouteDefaults({ 'codex-cli-chat': customChat, 'codex-cli-work': oldDefault }, 2)
  check(conflict.conflicts.includes('legacy-chat-and-custom-work-conflict')
    && Object.hasOwn(conflict.routes, 'codex-cli-chat') && Object.hasOwn(conflict.routes, 'codex-cli-work'),
  'conflicting legacy Chat and custom Work are reported without overwriting either', JSON.stringify(conflict.conflicts))
  const current = planRouteDefaults({ 'codex-cli-work': customChat }, 3)
  check(!Object.hasOwn(current.routes, 'codex-cli-chat') && !Object.hasOwn(current.routes, 'codex-cli-agent') && current.conflicts.length === 0,
  'a current-version profile remains authoritative after removing a built-in')
}

{
  const customChat = { displayName: 'My Codex Chat', mode: 'chat', tools: false, serviceTier: 'default' }
  let state = {
    revision: 7,
    user: { routes: { 'codex-cli-chat': structuredClone(customChat) }, routeDefaultsVersion: 2 },
    value: { routes: { 'codex-cli-chat': structuredClone(customChat) }, disabledDefaultRoutes: [], routeDefaultsVersion: 2 },
  }
  const opsSeen = []
  const fakeSettings = {
    describe: () => [{ ns: 'llm-codex-cli', revision: state.revision, user: structuredClone(state.user), value: structuredClone(state.value) }],
    async mutate(ns, ops, expectedRevision) {
      opsSeen.push({ ns, ops: structuredClone(ops), expectedRevision })
      if (expectedRevision !== state.revision) throw { code: 'SETTINGS_CONFLICT' }
      state.revision += 1
      for (const op of ops) {
        if (op.path[0] === 'routes' && op.path.length === 2) {
          const key = op.path[1]
          for (const holder of [state.user.routes, state.value.routes]) {
            if (op.op === 'set') holder[key] = structuredClone(op.value)
            else delete holder[key]
          }
        } else if (op.path.join('.') === 'disabledDefaultRoutes') {
          state.user.disabledDefaultRoutes = structuredClone(op.value)
          state.value.disabledDefaultRoutes = structuredClone(op.value)
        } else if (op.path.join('.') === 'routeDefaultsVersion') {
          state.user.routeDefaultsVersion = op.value
          state.value.routeDefaultsVersion = op.value
        }
      }
    },
  }
  const first = await migrateRouteDefaults(fakeSettings, 'llm-codex-cli')
  const second = await migrateRouteDefaults(fakeSettings, 'llm-codex-cli')
  check(first === 'migrated' && second === 'not-needed' && opsSeen.length === 1
    && opsSeen[0].expectedRevision === 7
    && opsSeen[0].ops.some(op => op.op === 'set' && op.path.join('.') === 'routes.codex-cli-work'
      && op.value.displayName === 'My Codex Chat')
    && opsSeen[0].ops.some(op => op.op === 'unset' && op.path.join('.') === 'routes.codex-cli-chat')
    && opsSeen[0].ops.some(op => op.path.join('.') === 'routeDefaultsVersion' && op.value === 3)
    && state.user.routes['codex-cli-work'].displayName === 'My Codex Chat'
    && !Object.hasOwn(state.user.routes, 'codex-cli-chat')
    && !Object.hasOwn(state.user.routes, 'codex-cli-agent')
    && state.user.routeDefaultsVersion === 3,
  'one v3 migration renames Work, records marker and rerun is a no-op',
  JSON.stringify({ first, second, calls: opsSeen.length, state }))
  const verifyOps = (user, value, options) => routeDefaultsMigrationOps({
    ns: 'llm-codex-cli', revision: 9, user, value,
  }, 3, options)
  check(verifyOps({ routes: state.user.routes, routeDefaultsVersion: 3, disabledDefaultRoutes: ['codex-cli-agent'] }, state.value).length === 0,
    'current-version profile stays authoritative even if it removes a built-in later')
  const disabledOps = verifyOps({
    routes: { 'codex-cli-chat': structuredClone(customChat) }, disabledDefaultRoutes: ['codex-cli-agent'],
  }, {
    routes: { 'codex-cli-chat': structuredClone(customChat) }, disabledDefaultRoutes: ['codex-cli-agent'],
  })
  check(disabledOps.length === 3 && disabledOps.some(op => op.op === 'unset'
    && op.path.join('.') === 'routes.codex-cli-chat')
    && disabledOps.some(op => op.op === 'set'
    && op.path.join('.') === 'routes.codex-cli-work')
    && disabledOps.some(op => op.path.join('.') === 'routeDefaultsVersion' && op.value === 3),
  'legacy profile with disabled Agent renames Work and keeps Agent absent', JSON.stringify(disabledOps))
  const absentRoutesOps = verifyOps({}, { routes: {}, disabledDefaultRoutes: [] }, { routesDeclared: false })
  check(absentRoutesOps.length === 3
    && absentRoutesOps.some(op => op.op === 'set' && op.path.join('.') === 'routes.codex-cli-work')
    && absentRoutesOps.some(op => op.op === 'set' && op.path.join('.') === 'routes.codex-cli-agent')
    && absentRoutesOps.some(op => op.path.join('.') === 'routeDefaultsVersion' && op.value === 3),
  'omitted routes initialize canonical Work + Agent and marker', JSON.stringify(absentRoutesOps))
  const absentRoutesDisabledOps = verifyOps({ disabledDefaultRoutes: ['codex-cli-agent'] }, {
    routes: {}, disabledDefaultRoutes: ['codex-cli-agent'],
  }, { routesDeclared: false })
  check(absentRoutesDisabledOps.length === 2
    && absentRoutesDisabledOps.some(op => op.op === 'set' && op.path.join('.') === 'routes.codex-cli-work')
    && !absentRoutesDisabledOps.some(op => op.path.join('.') === 'routes.codex-cli-agent')
    && absentRoutesDisabledOps.some(op => op.path.join('.') === 'routeDefaultsVersion' && op.value === 3),
  'omitted routes + disabled Agent initialize Work only', JSON.stringify(absentRoutesDisabledOps))
  const absentCurrentOps = verifyOps({ routeDefaultsVersion: 3 }, { routes: {}, disabledDefaultRoutes: [], routeDefaultsVersion: 3 }, { routesDeclared: false })
  check(absentCurrentOps.length === 2
    && absentCurrentOps.some(op => op.path.join('.') === 'routes.codex-cli-work')
    && absentCurrentOps.some(op => op.path.join('.') === 'routes.codex-cli-agent'),
  'omitted routes still initialize complete defaults at the current marker without rewriting it', JSON.stringify(absentCurrentOps))
  const explicitEmptyOps = verifyOps({ routes: {}, routeDefaultsVersion: 2 }, { routes: {}, disabledDefaultRoutes: [], routeDefaultsVersion: 2 }, { routesDeclared: true })
  check(explicitEmptyOps.length === 1 && explicitEmptyOps[0].path.join('.') === 'routeDefaultsVersion',
    'explicit empty routes map remains empty across v3 migration', JSON.stringify(explicitEmptyOps))

  let conflicts = 0
  let conflictState = {
    revision: 3,
    user: { routes: { 'codex-cli-chat': structuredClone(customChat) }, routeDefaultsVersion: 2 },
    value: { routes: { 'codex-cli-chat': structuredClone(customChat) }, routeDefaultsVersion: 2 },
  }
  const conflictSettings = {
    describe: () => [{
      ns: 'llm-codex-cli', revision: conflictState.revision,
      user: structuredClone(conflictState.user), value: structuredClone(conflictState.value),
    }],
    async mutate(ns, ops, expectedRevision) {
      conflicts += 1
      if (conflicts === 1) {
        conflictState.revision += 1
        throw { code: 'SETTINGS_CONFLICT' }
      }
      if (expectedRevision !== conflictState.revision) throw { code: 'SETTINGS_CONFLICT' }
      conflictState.revision += 1
      for (const op of ops) {
        if (op.path[0] === 'routes' && op.path.length === 2) {
          if (op.op === 'set') conflictState.user.routes[op.path[1]] = structuredClone(op.value)
          else delete conflictState.user.routes[op.path[1]]
        }
        if (op.path.join('.') === 'routeDefaultsVersion') conflictState.user.routeDefaultsVersion = op.value
      }
    },
  }
  const retried = await migrateRouteDefaults(conflictSettings, 'llm-codex-cli')
  check(retried === 'migrated' && conflicts === 2 && conflictState.revision === 5
    && conflictState.user.routes['codex-cli-work'].displayName === 'My Codex Chat'
    && conflictState.user.routeDefaultsVersion === 3,
  'concurrent settings edit re-reads and succeeds against the fresh revision',
  JSON.stringify({ retried, conflicts, revision: conflictState.revision }))

  let switchedCalls = 0
  let switchedState = {
    revision: 11,
    user: { codexBin: 'codex' },
    value: { routes: {}, disabledDefaultRoutes: [] },
  }
  const switchedSettings = {
    describe: () => [{
      ns: 'llm-codex-cli', revision: switchedState.revision,
      user: structuredClone(switchedState.user), value: structuredClone(switchedState.value),
    }],
    async mutate() {
      switchedCalls += 1
      switchedState = {
        revision: 12,
        user: {
          routes: { 'codex-cli-work': { displayName: 'User Saved Work', mode: 'chat', tools: false, serviceTier: 'default' } },
          routeDefaultsVersion: 3,
        },
        value: {
          routes: { 'codex-cli-work': { displayName: 'User Saved Work', mode: 'chat', tools: false, serviceTier: 'default' } },
          disabledDefaultRoutes: [],
          routeDefaultsVersion: 3,
        },
      }
      throw { code: 'SETTINGS_CONFLICT' }
    },
  }
  const switched = await migrateRouteDefaults(switchedSettings, 'llm-codex-cli', undefined, { routesDeclared: false })
  check(switched === 'not-needed' && switchedCalls === 1 && switchedState.user.routeDefaultsVersion === 3
    && Object.keys(switchedState.user.routes).join(',') === 'codex-cli-work',
  'conflict re-read observes user-saved current Work-only routes and performs no stale second write',
  JSON.stringify({ switched, calls: switchedCalls, user: switchedState.user }))

  // A declaration present in the startup snapshot may be removed by another
  // writer while this migration is in flight; newest raw shape must win.
  let latestNoRoutes = {
    revision: 21,
    user: { routes: { 'codex-cli-chat': structuredClone(customChat) }, routeDefaultsVersion: 2 },
    value: { routes: { 'codex-cli-chat': structuredClone(customChat) }, routeDefaultsVersion: 2 },
  }
  let latestNoRoutesCalls = 0
  const latestNoRoutesSettings = {
    describe: () => [{
      ns: 'llm-codex-cli', revision: latestNoRoutes.revision,
      user: structuredClone(latestNoRoutes.user), value: structuredClone(latestNoRoutes.value),
    }],
    async mutate(ns, ops, expectedRevision) {
      latestNoRoutesCalls += 1
      if (latestNoRoutesCalls === 1) {
        latestNoRoutes = { revision: 22, user: { codexBin: 'codex' }, value: { routes: {}, disabledDefaultRoutes: [] } }
        throw { code: 'SETTINGS_CONFLICT' }
      }
      if (expectedRevision !== latestNoRoutes.revision) throw { code: 'SETTINGS_CONFLICT' }
      latestNoRoutes.revision += 1
      latestNoRoutes.user.routes ??= {}
      for (const op of ops) {
        if (op.path[0] === 'routes' && op.path.length === 2 && op.op === 'set') latestNoRoutes.user.routes[op.path[1]] = structuredClone(op.value)
        if (op.path.join('.') === 'routeDefaultsVersion') latestNoRoutes.user.routeDefaultsVersion = op.value
      }
    },
  }
  const latestNoRoutesResult = await migrateRouteDefaults(latestNoRoutesSettings, 'llm-codex-cli', undefined, { routesDeclared: true })
  check(latestNoRoutesResult === 'migrated' && latestNoRoutesCalls === 2
    && Object.keys(latestNoRoutes.user.routes).sort().join(',') === 'codex-cli-agent,codex-cli-work'
    && latestNoRoutes.user.routeDefaultsVersion === 3,
  'conflict re-read from declared routes to omitted routes initializes full canonical defaults',
  JSON.stringify({ result: latestNoRoutesResult, calls: latestNoRoutesCalls, user: latestNoRoutes.user }))

  let latestEmpty = {
    revision: 31,
    user: { routes: { 'codex-cli-chat': structuredClone(customChat) }, routeDefaultsVersion: 2 },
  }
  let latestEmptyCalls = 0
  const latestEmptySettings = {
    describe: () => [{
      ns: 'llm-codex-cli', revision: latestEmpty.revision,
      user: structuredClone(latestEmpty.user), value: structuredClone(latestEmpty.user),
    }],
    async mutate(ns, ops, expectedRevision) {
      latestEmptyCalls += 1
      if (latestEmptyCalls === 1) {
        latestEmpty = { revision: 32, user: { routes: {}, routeDefaultsVersion: 2 } }
        throw { code: 'SETTINGS_CONFLICT' }
      }
      if (expectedRevision !== latestEmpty.revision) throw { code: 'SETTINGS_CONFLICT' }
      latestEmpty.revision += 1
      if (ops.some(op => op.path.join('.') === 'routes.codex-cli-work' || op.path.join('.') === 'routes.codex-cli-agent')) {
        throw new Error('explicit empty routes must not be populated')
      }
      latestEmpty.user.routeDefaultsVersion = 3
    },
  }
  const latestEmptyResult = await migrateRouteDefaults(latestEmptySettings, 'llm-codex-cli', undefined, { routesDeclared: true })
  check(latestEmptyResult === 'migrated' && latestEmptyCalls === 2
    && Object.keys(latestEmpty.user.routes).length === 0 && latestEmpty.user.routeDefaultsVersion === 3,
  'conflict re-read from declared routes to explicit empty routes only advances the marker',
  JSON.stringify({ result: latestEmptyResult, calls: latestEmptyCalls, user: latestEmpty.user }))

  const rawExpressionRoute = { displayName: { __jsExpr: 'ctx.customLabel' }, tools: false, serviceTier: 'default' }
  const expressionOps = verifyOps({
    routes: { 'codex-cli-chat': structuredClone(customChat), custom: rawExpressionRoute },
    routeDefaultsVersion: 2,
  }, {
    routes: { 'codex-cli-chat': structuredClone(customChat), custom: { ...rawExpressionRoute, displayName: 'resolved' } },
    routeDefaultsVersion: 2,
  })
  check(!expressionOps.some(op => op.path.join('.') === 'routes.custom')
    && expressionOps.some(op => op.op === 'set' && op.path.join('.') === 'routes.codex-cli-work'),
  'route migration preserves untouched route expressions and never writes resolved values over them',
  JSON.stringify(expressionOps))

  const dynamicCases = [
    {
      label: 'whole routes expression',
      user: { routes: { __jsExpr: 'ctx.dynamicRoutes' }, routeDefaultsVersion: 2 },
      value: { routes: { 'codex-cli-chat': structuredClone(customChat) }, disabledDefaultRoutes: [], routeDefaultsVersion: 2 },
    },
    {
      label: 'disabled list expression',
      user: { disabledDefaultRoutes: [{ __jsExpr: "'codex-cli-agent'" }] },
      value: { routes: {}, disabledDefaultRoutes: ['codex-cli-agent'] },
    },
    {
      label: 'mixed disabled expression',
      user: { routes: { 'codex-cli-chat': structuredClone(customChat) }, disabledDefaultRoutes: ['codex-cli-agent', { __jsExpr: 'ctx.extraDisabled' }] },
      value: { routes: { 'codex-cli-chat': structuredClone(customChat) }, disabledDefaultRoutes: ['codex-cli-agent', 'custom'] },
    },
    {
      label: 'dynamic legacy Chat route',
      user: { routes: { 'codex-cli-chat': { __jsExpr: 'ctx.dynamicChatRoute' } }, routeDefaultsVersion: 2 },
      value: { routes: { 'codex-cli-chat': structuredClone(customChat) }, routeDefaultsVersion: 2 },
    },
  ]
  for (const sample of dynamicCases) {
    let mutateCalls = 0
    const dynamicSettings = {
      describe: () => [{ ns: 'llm-codex-cli', revision: 1, user: structuredClone(sample.user), value: structuredClone(sample.value) }],
      async mutate() { mutateCalls += 1 },
    }
    const result = await migrateRouteDefaults(dynamicSettings, 'llm-codex-cli')
    check(result === 'failed' && mutateCalls === 0
      && routeDefaultsMigrationOps({ ns: 'llm-codex-cli', revision: 1, user: sample.user, value: sample.value }, 3)
        .length === 0,
    `dynamic configuration is not rewritten: ${sample.label}`, JSON.stringify({ result, mutateCalls }))
  }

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
    routes: { get: () => ({ 'codex-cli-work': { displayName: 'Work only', tools: false, serviceTier: 'default' } }) },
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
  check(applied && registeredAdapters.length === 1 && registeredAdapters[0].providers[0] === 'codex-cli-work'
    && !injectRequests.some(names => names.includes('storageDomain')),
  'pure-work apply on minimal host needs no activity storage or Typert remote',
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

// Zero registered routes is valid explicit configuration; the Host rejects an
// empty configurable-provider directory, so the plugin must skip that call.
{
  const { apply } = await import('../../lib/index.js')
  const disposers = []
  let adapterCalls = 0
  let directoryCalls = 0
  const previousBindings = process.env.DSH_CODEXCLI_BINDINGS
  const emptyDir = mkdtempSync(join(tmpdir(), 'v020-empty-routes-'))
  process.env.DSH_CODEXCLI_BINDINGS = join(emptyDir, 'bindings.json')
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
    routes: { get: () => ({}) },
    routeDefaultsVersion: { get: () => 2 },
    disabledDefaultRoutes: { get: () => [] },
  }
  const emptyCtx = {
    fiber: { entry: { options: { id: 'llm-codex-cli', config: { routes: {}, routeDefaultsVersion: 2 } } } },
    inject: (names, callback) => {
      if (names.includes('storageDomain')) throw new Error('no agent route should initialize activity storage')
      // This reduced activation probe has no tools/subagents/agents services;
      // real Cordis only runs a callback once all its injected services exist.
      if (names.includes('subagents')) return undefined
      return callback({
        effect: fn => { const disposer = fn(); disposers.push(disposer); return disposer },
        settings: { configure: () => {} },
        sessions: { get: () => undefined },
        get: () => undefined,
      })
    },
    effect: fn => { const disposer = fn(); disposers.push(disposer); return disposer },
    on: () => {},
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    llm: {
      registerAdapter: () => { adapterCalls += 1; return () => {} },
      registerConfigurableProviders: providers => {
        directoryCalls += 1
        if (providers.length === 0) throw new Error('INVALID_DIRECTORY')
        return () => {}
      },
    },
  }
  let applied = true
  let applyError
  try { apply(emptyCtx, getters) } catch (error) { applied = false; applyError = error }
  check(applied && adapterCalls === 0 && directoryCalls === 0,
    'explicit empty route set loads without empty-directory registration',
    JSON.stringify({ applyError: applyError instanceof Error ? applyError.message : applyError, adapterCalls, directoryCalls }))

  // The adapter stays registered until reload. Its dedicated source must still
  // check the current raw and effective route, not just the activation plan.
  const stock = { displayName: 'OpenAI (Codex CLI)', mode: 'chat', tools: false, serviceTier: 'default' }
  const options = { id: 'llm-codex-cli', config: { routes: { 'codex-cli': stock }, routeDefaultsVersion: 4 } }
  let builtin
  apply({
    ...emptyCtx, fiber: { entry: { options } },
    reflect: { provide: () => {} },
    inject: (names, cb) => names.includes('storageDomain') ? undefined : emptyCtx.inject(names, cb),
    provide: (key, value) => { if (key === 'codexCliBuiltin') builtin = value },
  }, {
    ...getters,
    routes: { get: () => options.config.routes },
    routeDefaultsVersion: { get: () => options.config.routeDefaultsVersion },
    disabledDefaultRoutes: { get: () => options.config.disabledDefaultRoutes ?? [] },
  })
  check(!!builtin.snapshot().catalog, 'built-in route supplies the dedicated tool at activation')
  for (const [label, routes, disabledDefaultRoutes] of [
    ['disabled', {}, ['codex-cli']],
    ['replaced', { 'codex-cli': { ...stock, displayName: 'Custom' } }, []],
  ]) {
    options.config = { routes, disabledDefaultRoutes, routeDefaultsVersion: 4 }
    let reason
    try { builtin.snapshot() } catch (error) { reason = error.message }
    check(/route.*reload/i.test(reason), 'dedicated source refuses a ' + label + ' route before reload', reason)
  }
  for (const dispose of disposers.reverse()) {
    try { dispose?.() } catch { /* best effort */ }
  }
  if (previousBindings === undefined) delete process.env.DSH_CODEXCLI_BINDINGS
  else process.env.DSH_CODEXCLI_BINDINGS = previousBindings
  rmSync(emptyDir, { recursive: true, force: true })
}

// The reserved Agent id carries Agent semantics even when the profile omits
// `mode` (the schema keeps an omitted mode undefined); an explicit non-agent
// mode is refused.
{
  const { apply, Config } = await import('../../lib/index.js')
  // Exercise the real route schema projection through an in-memory object.
  const projected = Config.dict.routes.inner({ displayName: 'My custom agent' })
  check(projected.mode === undefined && projected.tools === false && projected.serviceTier === 'default',
  'the route schema preserves an omitted custom Agent mode without materializing chat')

  const runCase = async (rawRoutes, resolvedMode) => {
    const registered = []
    const logs = []
    const disposers = []
    let activityInjected = false
    const previous = process.env.DSH_CODEXCLI_BINDINGS
    const dir = mkdtempSync(join(tmpdir(), 'v020-reserved-agent-'))
    process.env.DSH_CODEXCLI_BINDINGS = join(dir, 'bindings.json')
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
      routes: { get: () => ({
        'codex-cli-agent': {
          displayName: rawRoutes['codex-cli-agent'].displayName,
          ...(resolvedMode === undefined ? {} : { mode: resolvedMode }),
          tools: false,
          serviceTier: 'default',
        },
      }) },
      routeDefaultsVersion: { get: () => 3 },
      disabledDefaultRoutes: { get: () => [] },
    }
    const ctx = {
      fiber: { entry: { options: { id: 'llm-codex-cli', config: { routes: rawRoutes, routeDefaultsVersion: 3 } } } },
      provide: () => {},
      reflect: { provide: () => {} },
      inject: (names, callback) => {
        if (names.includes('storageDomain')) {
          activityInjected = true
          return
        }
        return callback({
          effect: fn => { const disposer = fn(); disposers.push(disposer); return disposer },
          settings: { configure: () => {} },
          sessions: { get: () => undefined },
          get: () => undefined,
        })
      },
      effect: fn => { const disposer = fn(); disposers.push(disposer); return disposer },
      on: () => {},
      logger: { debug: () => {}, info: () => {}, warn: message => logs.push(message), error: () => {} },
      llm: {
        registerAdapter: (providers, adapter) => { registered.push({ providers, adapter }); return () => {} },
        registerConfigurableProviders: () => () => {},
      },
    }
    let error
    try { apply(ctx, getters) } catch (caught) { error = caught }
    await new Promise(resolve => setTimeout(resolve, 30))
    for (const dispose of disposers.reverse()) {
      try { dispose?.() } catch { /* best effort */ }
    }
    if (previous === undefined) delete process.env.DSH_CODEXCLI_BINDINGS
    else process.env.DSH_CODEXCLI_BINDINGS = previous
    rmSync(dir, { recursive: true, force: true })
    return { registered, logs, error, activityInjected }
  }

  const implicit = await runCase({ 'codex-cli-agent': { displayName: 'My custom agent' } })
  const agent = implicit.registered[0]
  check(implicit.error === undefined && implicit.registered.length === 1
    && agent?.adapter?.providerRetryPolicy().maxRetries === 0
    && (await agent.adapter.listModels('codex-cli-agent')).length === 0
    && implicit.activityInjected,
  'customized reserved Agent without mode still registers as Agent-only and stays out of the catalog',
  JSON.stringify({ error: implicit.error?.message, providers: implicit.registered.map(entry => entry.providers), logs: implicit.logs }))
  const explicit = await runCase({ 'codex-cli-agent': { displayName: 'Bad explicit chat', mode: 'chat' } }, 'chat')
  check(explicit.error === undefined && explicit.registered.length === 0
    && !explicit.activityInjected
    && explicit.logs.some(line => line.includes('explicit non-agent mode')),
  'an explicit chat mode on the reserved Agent id warns and is safely refused',
  JSON.stringify({ error: explicit.error?.message, providers: explicit.registered.map(entry => entry.providers), logs: explicit.logs }))
  const dynamicAgent = await runCase({
    'codex-cli-agent': { displayName: 'Dynamic Agent', mode: { __jsExpr: "'agent'" } },
  }, 'agent')
  check(dynamicAgent.error === undefined && dynamicAgent.registered.length === 1
    && dynamicAgent.activityInjected
    && dynamicAgent.registered[0].adapter.providerRetryPolicy().maxRetries === 0,
  'an explicitly declared dynamic Agent mode is judged by its resolved agent value',
  JSON.stringify({ error: dynamicAgent.error?.message, providers: dynamicAgent.registered.map(entry => entry.providers), logs: dynamicAgent.logs }))
  const dynamicChat = await runCase({
    'codex-cli-agent': { displayName: 'Dynamic Chat', mode: { __jsExpr: "'chat'" } },
  }, 'chat')
  check(dynamicChat.error === undefined && dynamicChat.registered.length === 0
    && !dynamicChat.activityInjected
    && dynamicChat.logs.some(line => line.includes('explicit non-agent mode')),
  'an explicitly declared dynamic mode resolving to chat is safely refused',
  JSON.stringify({ error: dynamicChat.error?.message, providers: dynamicChat.registered.map(entry => entry.providers), logs: dynamicChat.logs }))
}

await import('./v030-unified-check.mjs')
await import('./v030-delegation-check.mjs')
await import('./v030-commands-check.mjs')
await import('./v031-speed-check.mjs')
await import('./v038-delegation-call-check.mjs')
await import('./v0311-find-subagent-check.mjs')
await import('./v0313-archive-link-check.mjs')
await import('./v0313-archive-ui-check.mjs')
await import('./v100-model-scope-check.mjs')
if (process.exitCode) failed += 1
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
