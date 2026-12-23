#!/usr/bin/env node
// Transcript node and client mount of the read-only activity RPC.
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { Context } from '@deepseek-ai/cordis'
import * as TypertClient from '@deepseek-ai/dsh-typert-registry/client'
import * as GatewayClient from '@deepseek-ai/dsh-api-gateway/client'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const src = readFileSync(join(root, 'client.js'), 'utf8')
let failed = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failed += 1
}

const activeRunner = { current: undefined }
const makeElement = (type, props, ...children) => ({
  type,
  props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children },
})
const React = {
  createElement: makeElement,
  Component: class Component {},
  useState(initial) {
    const runner = activeRunner.current
    const index = runner.index++
    if (!(index in runner.states)) runner.states[index] = typeof initial === 'function' ? initial() : initial
    const set = value => {
      runner.states[index] = typeof value === 'function' ? value(runner.states[index]) : value
    }
    return [runner.states[index], set]
  },
  useLayoutEffect(fn, deps) { React.useEffect(fn, deps) },
  useEffect(fn, deps) {
    const runner = activeRunner.current
    const index = runner.index++
    const previous = runner.effects.get(index)
    const changed = previous === undefined || deps === undefined || deps.length !== previous.deps.length
      || deps.some((value, i) => !Object.is(value, previous.deps[i]))
    if (changed) runner.pending.push({ index, fn, deps })
  },
  useRef(value) {
    const runner = activeRunner.current
    const index = runner.index++
    if (!(index in runner.states)) runner.states[index] = { current: value }
    return runner.states[index]
  },
  useId: () => 'activity-test',
  useCallback: fn => fn,
}
const sandbox = {
  window: { __ModuleLoader__: { load(entry) { sandbox.entry = entry } }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } },
  console, JSON, Object, Array, String, Number, Boolean, Error, TypeError, Math, Date, Symbol, Reflect, Promise, Set, Map,
  AbortController, setTimeout, clearTimeout,
}
sandbox.globalThis = sandbox
vm.createContext(sandbox)
vm.runInContext(src, sandbox, { filename: 'client.js' })
const mod = sandbox.entry.factory(name => {
  if (name === 'react') return React
  throw new Error(`unexpected require: ${name}`)
})

const registrations = []
let remoteRead
const mountedContributions = []
const remoteCalls = []
const definitions = []
const ctx = {
  inject(keys, callback) { if (keys[0] !== 'modelDirectories') callback(ctx) },
  uiConversation: { events: { register: def => definitions.push(def) } },
  locale: { register: () => () => {}, bind: () => key => key },
  effect(fn) { return fn() },
  slots: {
    inject: (_key, callback) => callback(),
    register: (options, component) => { registrations.push({ options, component }); return () => {} },
  },
  remote: {
    async $mount(value) {
      mountedContributions.push(value)
      if (value?.descriptors?.some(d => d?.namespace === 'codexCliAgentActivity')) {
        ctx.remote.codexCliAgentActivity = {
          readTurn: async (request, signal) => {
            remoteCalls.push({ request, hasSignal: signal !== undefined })
            return remoteRead(request, signal)
          },
        }
      }
      if (value?.descriptors?.some(d => d?.namespace === 'codexCliCatalog')) {
        ctx.remote.codexCliCatalog = { read: async () => { throw new Error('catalog read not used in agent UI probe') } }
      }
      return () => {}
    },
  },
}
mod.apply(ctx)
await new Promise(resolve => setTimeout(resolve, 0))

const activity = registrations.find(entry => entry.options?.name === 'conversation.chat.node')
check(activity?.options.key === 'codex-cli-activity' && definitions.filter(d => d.target === 'chat').length === 1
  && !registrations.some(entry => ['conversation.chat.turnTail', 'conversation.input.dock'].includes(entry.options.name)),
  'one independent turn node instead of the legacy dock and turn tail')
if (!activity) process.exit(1)
const def = definitions.find(d => d.kind === activity.options.key)
const project = (status, answerAnchorSeq, route) => {
  const data = new Map([['turn-process', { answerAnchorSeq }], ['codex-cli-used', route]])
  const turn = { turn: 1, status, data, end: status === 'closed' ? { seq: 20 } : undefined }
  return def.buildViewNode({ key: 'k', kind: def.kind, id: '1', state: {}, start: { location: { kind: 'step', turn } } })
}
const node = project('closed', 17, 'codex-cli')
check(node.groupTree === 'turn' && node.anchorSeq > 16 && node.anchorSeq < 17 && node.key === 'k'
  && project('closed', null, 'codex-cli-agent').anchorSeq < 20,
  'position before final answer or end; stable turn key')
const marked = (status, step, flags) => {
  const turn = { turn: 1, status, steps: [{ step }], data: new Map(), end: { seq: 20 } }
  const matches = flags.map((codexHasSteps, i) => ({ event: { type: 'assistant/message',
    data: { step: i + 1, message: { source: { replayState: { response: { codexHasSteps } } } } } } }))
  return def.buildViewNode({ key: 'k', start: { location: { turn } }, matches }).groupTree
}
check(marked('closed', 2, [false, true]) === 'process', 'marked last reply contributes to native duration')
check(marked('closed', 2, [true]) === 'turn' && marked('closed', 2, [true, undefined]) === 'turn'
  && marked('open', 1, [true]) === 'turn' && marked('closed', 1, ['true']) === 'turn',
  'never borrow membership from earlier attempts, open turns or malformed metadata')
const custom = project('closed', 17, 'my-codex')
check(custom?.key === node.key && custom.visibility !== 'hidden',
  'a custom history key stays mounted for authorized lookup, without guessing from its name')
const admission = definitions.find(d => d.kind === 'codex-cli-admission')
const route = definitions.find(d => d.kind === 'codex-cli-route')
const none = { previous: () => undefined }
const step = { event: { type: 'step/start', data: { turn: 1, step: 2 } } }
const missing = admission?.start({}, step, none)
check(missing !== undefined && admission.buildLocationData({ state: missing }, 'step', null) === null,
  'partial history without a predecessor has valid state but no route assertion')
const pick = route.start({}, { event: { type: 'model/selection', data: { provider: 'other' } } }, none)
const reader = { previous: () => ({ state: pick }) }
check(admission?.start({}, step, reader)?.value === 'other',
  'a pending choice can veto the next admission without rewriting the previous actual request')
const activityContributions = mountedContributions.filter(c => c?.package === 'dsh-provider-codexcli')
const catalogContributions = mountedContributions.filter(c => c?.package === 'dsh-provider-codexcli-catalog')
const activityContribution = activityContributions[0]
const catalogContribution = catalogContributions[0]
const descriptor = activityContribution?.descriptors?.[0]
const catalogDescriptor = catalogContribution?.descriptors?.[0]
check(activityContributions.length === 1 && activityContribution?.descriptors?.length === 1
  && descriptor?.namespace === 'codexCliAgentActivity' && descriptor?.method === 'readTurn' && descriptor?.invocation?.kind === 'direct'
  && descriptor?.cancellation?.parameter === 'signal' && descriptor?.parameters?.length === 1 && descriptor?.parameters?.[0]?.wire === 'request'
  && descriptor?.parameters?.[0]?.codec?.mode === 'strict' && descriptor?.result?.mode === 'strict',
'client mounts one strict, cancellable single-turn descriptor', JSON.stringify({ package: activityContribution?.package, descriptor }))
check(catalogContributions.length === 1 && catalogContribution?.descriptors?.length === 1
  && catalogDescriptor?.namespace === 'codexCliCatalog' && catalogDescriptor?.method === 'read' && catalogDescriptor?.invocation?.kind === 'direct'
  && catalogDescriptor?.cancellation?.parameter === 'signal' && Array.isArray(catalogDescriptor?.parameters) && catalogDescriptor.parameters.length === 0
  && catalogDescriptor?.result?.mode === 'strict',
'client mounts one strict, argument-free cancellable catalogue descriptor', JSON.stringify({ package: catalogContribution?.package, descriptor: catalogDescriptor }))

class Runner {
  constructor(component) {
    this.component = component
    this.states = []
    this.effects = new Map()
    this.pending = []
    this.index = 0
    this.cleanups = []
  }
  render(props) {
    activeRunner.current = this
    this.index = 0
    this.pending = []
    const tree = this.component(props)
    for (const effect of this.pending) {
      const old = this.effects.get(effect.index)
      if (typeof old?.cleanup === 'function') old.cleanup()
      const cleanup = effect.fn()
      this.effects.set(effect.index, { deps: effect.deps ?? [], cleanup })
    }
    activeRunner.current = undefined
    return tree
  }
  dispose() {
    for (const effect of this.effects.values()) if (typeof effect.cleanup === 'function') effect.cleanup()
  }
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0))
function texts(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const child of node) texts(child, out); return out }
  if (node.type === 'style') return out
  if (typeof node === 'object') texts(node.props?.children, out)
  return out
}
function findType(node, type, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const child of node) findType(child, type, out); return out }
  if (node.type === type) out.push(node)
  findType(node.props?.children, type, out)
  return out
}
const inject = activity.options.inject()
const t = key => ({ changeFile: 'change {n} file', activitySteps: 'Executed {n} steps', agentStepsOmitted: '{n} omitted' })[key] ?? key
const props = (sessionId, turn, extra = {}) => {
  const { origin = 'subagent', ...rest } = extra
  return {
    progressT: t, readActivity: inject.readActivity, sessionId,
    node: { location: { turn }, data: { route: 'codex-cli' } },
    useProjection: () => ({}), usePresentation: fn => fn({ foldCompletedTurns: true }),
    useSession: fn => fn({ running: false }),
    useSessions: selector => selector({ byId: { [sessionId]: { origin } } }),
    ...rest,
  }
}

// The turn node keeps its original start even after steer. Only the last step gates live reads.
for (const [first, next, actual, count] of [
  ['other', 'codex-cli', 'codex-cli', 1], ['codex-cli', 'other', 'codex-cli', 0],
  ['codex-cli', 'codex-cli', 'codex-cli', 1], ['other', 'other', 'other', 0],
]) {
  const state = admission?.start({}, step, { previous: () => ({ state: { expected: next } }) })
  const entry = admission?.buildLocationData({ state }, 'step', null)
  const data = new Map([[entry?.key, entry?.value]])
  const turn = { turn: 1, status: 'open', data: new Map(), steps: [{}, { data }] }
  const n = def.buildViewNode({ key: 'k', id: '1', state: { expected: first }, start: { location: { turn } } })
  const runner = new Runner(activity.component)
  const before = remoteCalls.length
  remoteRead = async () => ({ ok: false })
  runner.render(props('switch-' + first + next, turn, { node: n, useSession: fn => fn({ running: true }),
    useProjection: () => ({ lastUsed: { provider: actual }, current: { provider: 'other' } }) }))
  await flush()
  check(remoteCalls.length - before === count, 'step admission ' + first + ' -> ' + next + ' with lastUsed ' + actual)
  runner.dispose()
}

// Unavailable and empty states do not throw or render a tool card.
remoteRead = async () => ({ ok: false, error: { code: 'gateway/internal', message: 'offline' } })
{
  const runner = new Runner(activity.component)
  runner.render(props('s-unavailable', { turn: 1, status: 'closed' }))
  await flush()
  const tree = runner.render(props('s-unavailable', { turn: 1, status: 'closed' }))
  check(tree === null, 'failed historical read leaves the native answer alone')
  runner.dispose()
}

// Completed summary: collapsed by default, expandable, safe labels only.
const SECRET_RECORD = {
  version: 1, sessionId: 's-ready', turn: 2, codexThreadId: 'th', codexTurnId: 'u', state: 'completed',
  startedAt: 1, completedAt: 5, omittedSteps: 1,
  steps: [
    { id: 'c', kind: 'command', label: 'echo', state: 'completed', startedAt: 2, completedAt: 3 },
    { id: 'f', kind: 'fileChange', label: '1 file changed', state: 'failed', startedAt: 2, completedAt: 4 },
  ],
  command: 'SECRET_COMMAND', output: 'SECRET_OUTPUT', diff: 'SECRET_DIFF',
}
remoteRead = async (request) => ({
  ok: true,
  value: { available: true, turns: request.sessionId === 's-ready' ? [SECRET_RECORD] : [] },
})
{
  const runner = new Runner(activity.component)
  const first = runner.render(props('s-ready', { turn: 2, status: 'closed' }))
  await flush()
  const tree = runner.render(props('s-ready', { turn: 2, status: 'closed' }))
  const buttons = findType(tree, 'button')
  const collapsedText = texts(tree).join(' ')
  check(buttons.length === 1 && buttons[0].props['aria-expanded'] === false
    && collapsedText.includes('Executed 3 steps') && !collapsedText.includes('omitted'),
  'completed turn renders one collapsed button with step count, leaving turn state to DSH', collapsedText)
  buttons[0].props.onClick()
  const openTree = runner.render(props('s-ready', { turn: 2, status: 'closed' }))
  const openText = texts(openTree).join(' ')
  check(!openText.includes('echo') && openText.includes('runCommand') && openText.includes('change 1 file')
    && findType(openTree, 'span').some(span => span.props['aria-label'] === 'stepStateCompleted') && openText.includes('stepStateFailed')
    && texts(findType(openTree, 'button')[0]).join(' ').includes('1 omitted') && openText.split('omitted').length === 2 && !openText.includes('SECRET'),
  'expanded summary shows safe labels/statuses/omitted count and no raw activity', openText)
  check(findType(openTree, 'button')[0].props['aria-expanded'] === true
    && findType(openTree, 'span').some(span => String(span.props?.style?.color).includes('--dsw-alias-state-error-primary')),
  'expanded state and failed-step color follow the host theme')
  runner.dispose()
}

// Arbitrary routes can own Codex records. A previous execution in the
// same session/turn is not evidence for a later, possibly foreign, step.
for (const [provider, time, visible] of [['private', 1, true], ['codex-cli-lookalike', 6, false], ['foreign', undefined, false]]) {
  const sessionId = 'history-' + provider
  const turn = { turn: 2, status: 'closed', data: new Map(), steps: [{ step: 2, start: { time } }] }
  const n = def.buildViewNode({ key: 'k', id: '2', state: {}, start: { location: { turn } } })
  const runner = new Runner(activity.component)
  const before = remoteCalls.length
  remoteRead = async () => ({ ok: true, value: { available: true, turns: [{ ...SECRET_RECORD, sessionId }] } })
  const input = props(sessionId, turn, { node: n })
  runner.render(input)
  await flush()
  const tree = runner.render(input)
  check(remoteCalls.length === before + 1 && remoteCalls[before].request.sessionId === sessionId
    && remoteCalls[before].request.turn === 2 && !!tree === visible, 'authorized last-step lookup for ' + provider)
  runner.dispose()
}

// Empty/missing turn and running records are hidden; closed-turn only.
remoteRead = async () => ({ ok: true, value: { available: true, turns: [] } })
{
  const runner = new Runner(activity.component)
  runner.render(props('s-empty', { turn: 1, status: 'closed' }))
  await flush()
  const tree = runner.render(props('s-empty', { turn: 1, status: 'closed' }))
  check(tree === null, 'no matching summary renders nothing')
  runner.dispose()
}
remoteRead = async () => ({ ok: false, error: {} })
{
  const runner = new Runner(activity.component)
  const tree = runner.render(props('s-open', { turn: 3, status: 'open' }))
  check(tree === null, 'open turn never requests or renders a completed summary')
  runner.dispose()
}
{
  let requested = false
  remoteRead = async () => { requested = true; return { ok: true, value: { available: true, turns: [] } } }
  const runner = new Runner(activity.component)
  const main = props('ordinary-chat', { turn: 1, status: 'closed' }, { origin: 'ordinary' })
  runner.render(main)
  await flush()
  check(runner.render(main) === null && requested && remoteCalls.at(-1).request.turn === 1, 'ordinary chat also requests just its own turn; no record means no summary')
  runner.dispose()
}

// Switching sessions never paints the previous session's summary, even before
// the new request resolves.
{
  const resolvers = new Map()
  remoteRead = (request) => new Promise(resolve => {
    resolvers.set(request.sessionId, () => resolve({
      ok: true,
      value: { available: true, turns: [{ ...SECRET_RECORD, sessionId: request.sessionId, turn: 1, steps: [
        { id: 'x', kind: 'command', label: request.sessionId === 's-A' ? '@1:read:A_COMMAND' : '@1:read:B_COMMAND', state: 'completed', startedAt: 1, completedAt: 2 },
      ], omittedSteps: 0 }] },
    }))
  })
  const runner = new Runner(activity.component)
  runner.render(props('s-A', { turn: 1, status: 'closed' }))
  await flush()
  resolvers.get('s-A')()
  await flush()
  const aTree = runner.render(props('s-A', { turn: 1, status: 'closed' }))
  const aButton = findType(aTree, 'button')[0]
  aButton.props.onClick()
  const aOpen = runner.render(props('s-A', { turn: 1, status: 'closed' }))
  check(texts(aOpen).join(' ').includes('A_COMMAND'), 'session A displays its own activity')
  const stale = runner.render(props('s-B', { turn: 1, status: 'closed' }))
  check(findType(stale, 'button').length === 0 && !texts(stale).join('').includes('A_COMMAND'), 'switching Session hides the previous session summary while loading')
  await flush()
  resolvers.get('s-B')()
  await flush()
  const bTree = runner.render(props('s-B', { turn: 1, status: 'closed' }))
  const bText = texts(bTree).join(' ')
  check(!bText.includes('A_COMMAND') && findType(bTree,'button')[0]?.props['aria-expanded'] === false, 'session B starts collapsed')
  findType(bTree,'button')[0].props.onClick()
  check(texts(runner.render(props('s-B', { turn: 1, status: 'closed' }))).join(' ').includes('B_COMMAND'), 'session B shows only its own loaded activity')
  runner.dispose()
}

// Cache: same-session turn reuses a read; a newer turn refreshes once.
{
  let calls = 0
  remoteRead = async (request) => {
    calls += 1
    return request.sessionId === 's-cache'
      ? { ok: true, value: { available: true, turns: [{ ...SECRET_RECORD, sessionId: 's-cache', turn: calls === 1 ? 1 : 2 }] } }
      : { ok: true, value: { available: true, turns: [] } }
  }
  const one = new Runner(activity.component)
  one.render(props('s-cache', { turn: 1, status: 'closed' }))
  await flush()
  one.render(props('s-cache', { turn: 1, status: 'closed' }))
  const two = new Runner(activity.component)
  two.render(props('s-cache', { turn: 1, status: 'closed' }))
  await flush()
  const afterReuse = calls
  two.render(props('s-cache', { turn: 2, status: 'closed' }))
  await flush()
  const afterNewTurn = calls
  one.dispose(); two.dispose()
  check(afterReuse === 1, 'same-session cached activity is reused', JSON.stringify({ calls: afterReuse }))
  check(afterNewTurn === 2, 'a newer completed turn refreshes the session activity once', JSON.stringify({ calls: afterNewTurn }))
}

// A live sample can also see a completed execution before a steer in the same turn.
for (const state of ['running', 'completed']) {
  let calls = 0
  remoteRead = async request => {
    calls++
    const row = { ...SECRET_RECORD, ...request, state: calls === 1 ? state : 'completed' }
    return { ok: true, value: { available: true, turns: [row] } }
  }
  const key = { sessionId: 's-cache-' + state, turn: 2 }
  await inject.readActivity(key, new AbortController().signal, true)
  const runner = new Runner(activity.component)
  const input = props(key.sessionId, { turn: key.turn, status: 'closed' })
  runner.render(input)
  await flush()
  check(calls === 2 && texts(runner.render(input)).join(' ').includes('Executed 3 steps'),
    'closed turn refreshes once after a live ' + state + ' snapshot')
  runner.dispose()
}

// Different turn keys in one Session serialize; a different Session is independent.
{
  const starts = []
  const release = []
  remoteRead = request => new Promise(resolve => {
    starts.push(request.sessionId + ':' + request.turn)
    release.push(() => resolve({ ok: true, value: { available: true, turns: [] } }))
  })
  const read = (sessionId, turn) => inject.readActivity({ sessionId, turn }, new AbortController().signal)
  const work = Promise.all([read('serial', 1), read('serial', 2), read('other', 1)])
  await flush()
  check(starts.join(',') === 'serial:1,other:1', 'one in-flight read per session, independent sessions do not block')
  release[0](); release[1]()
  await flush()
  check(starts.length === 3 && starts[2] === 'serial:2', 'second key starts after first read settles')
  release[2]()
  await work
}

// Concurrent consumers of one turn share one single-turn read.
{
  let calls = 0
  let release
  remoteRead = () => {
    calls += 1
    return new Promise(resolve => { release = () => resolve({
      ok: true, value: { available: true, turns: [{ ...SECRET_RECORD, sessionId: 's-concurrent', turn: 1 }] },
    }) })
  }
  const runners = Array.from({ length: 12 }, () => new Runner(activity.component))
  runners.forEach(runner => runner.render(props('s-concurrent', { turn: 1, status: 'closed' })))
  await flush()
  release()
  await flush()
  check(calls === 1, '12 concurrent same-key consumers issue one turn read', JSON.stringify({ calls }))
  const rendered = runners.map(runner => runner.render(props('s-concurrent', { turn: 1, status: 'closed' })))
  check(rendered.every(tree => findType(tree, 'button').length === 1), 'all concurrent turn nodes receive the shared result')
  runners.forEach(runner => runner.dispose())
}

// One consumer unmounting does not abort a shared request still needed by another.
{
  let sharedSignal
  let release
  remoteRead = (_request, signal) => {
    sharedSignal = signal
    return new Promise(resolve => { release = () => resolve({
      ok: true, value: { available: true, turns: [{ ...SECRET_RECORD, sessionId: 's-shared', turn: 1 }] },
    }) })
  }
  const first = new Runner(activity.component)
  const second = new Runner(activity.component)
  first.render(props('s-shared', { turn: 1, status: 'closed' }))
  second.render(props('s-shared', { turn: 1, status: 'closed' }))
  await flush()
  first.dispose()
  check(sharedSignal?.aborted === false, 'unmounting one consumer keeps shared request alive for the other')
  release()
  await flush()
  const tree = second.render(props('s-shared', { turn: 1, status: 'closed' }))
  check(tree !== null && !sharedSignal.aborted, 'remaining consumer renders from the shared request')
  second.dispose()
}

// The component only issues a read scoped to its own session and cancels on unmount.
{
  let signalSeen
  remoteRead = (request, signal) => {
    signalSeen = { sessionId: request.sessionId, signal }
    return new Promise(() => {})
  }
  const runner = new Runner(activity.component)
  runner.render(props('s-owned', { turn: 1, status: 'closed' }))
  await flush()
  check(signalSeen?.sessionId === 's-owned' && signalSeen.signal.aborted === false, 'component reads only its own session with an abort signal')
  runner.dispose()
  check(signalSeen.signal.aborted === true, 'unmount aborts the pending activity read')
}

check(remoteCalls.length > 0 && remoteCalls.every(call => call.hasSignal === true && Number.isSafeInteger(call.request.turn)),
  'all client reads specify a turn and pass a cancellation signal')

// Real Cordis + real Client Gateway: dynamically mounted namespace must be read
// through ctx.inject, and the actual client method issues /api RPC with args.
{
  const realCtx = new Context()
  const rpcCalls = []
  const connection = {
    interactions: 'none',
    generation: { getSnapshot: () => undefined },
    rpc: {
      open: () => undefined,
      call: async (path, endpoint, payload, signal) => {
        rpcCalls.push({ path, endpoint, payload, hasSignal: signal !== undefined })
        return {
          ok: true,
          value: {
            available: true,
            turns: [{ ...SECRET_RECORD, sessionId: payload?.args?.request?.sessionId ?? 'real-session', turn: 1 }],
          },
        }
      },
    },
    openWebSocket: () => { throw new Error('no websocket expected') },
    start: () => ({ stop() {} }),
  }
  realCtx.provide('connection', connection)
  await realCtx.plugin(TypertClient)
  await realCtx.plugin(GatewayClient)
  realCtx.provide('locale', { register: () => () => {}, bind: () => key => key })
  realCtx.provide('uiConversation', { events: { register() {} } })
  const realRegistrations = []
  realCtx.provide('slots', {
    inject: (_key, callback) => callback(),
    register: (options, component) => { realRegistrations.push({ options, component }); return () => {} },
  })
  await realCtx.plugin({ name: 'v020-client-fixture', inject: ['slots', 'locale', 'remote'], apply: mod.apply })
  await new Promise(resolve => setTimeout(resolve, 10))
  const realNode = realRegistrations.find(entry => entry.options?.name === 'conversation.chat.node')
  const realInject = realNode?.options.inject?.()
  const realRead = realInject?.readActivity
    ? await Promise.race([
      realInject.readActivity({ sessionId: 'real-session', turn: 1 }, new AbortController().signal),
      new Promise(resolve => setTimeout(() => resolve({ ok: false, error: { message: 'timeout' } }), 500)),
    ])
    : undefined
  check(realRead?.ok === true && realRead.value?.turns?.[0]?.sessionId === 'real-session',
    'real Cordis client reads through the injected dynamically-mounted namespace', JSON.stringify(realRead))
  check(rpcCalls.length === 1 && rpcCalls[0].path === '/api'
    && rpcCalls[0].endpoint === 'codexCliAgentActivity/readTurn'
    && rpcCalls[0].payload?.args?.request?.turn === 1
    && rpcCalls[0].payload?.args?.request?.sessionId === 'real-session' && rpcCalls[0].hasSignal === true,
  'mounted client method sends the expected scoped /api request', JSON.stringify(rpcCalls))
  await realCtx.dispose?.()
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
