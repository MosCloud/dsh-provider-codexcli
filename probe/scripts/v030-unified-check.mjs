/** S2: no real host, credentials, CLI or model. Run after npm run build. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import { projectChatRequest } from '../../lib/request-projection.js'
import { AgentActivityStore } from '../../lib/agent-activity-store.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { desiredThreadTitle, ThreadTitleSync } from '../../lib/thread-title.js'
import { applyRawRouteOps, planRawRouteMigration, ROUTE_DEFAULTS_VERSION } from '../../lib/route-migration.js'
import { threadStartResponse } from '../../scripts/lib/codex-fixtures.mjs'

let failed = 0
async function test(name, run) {
  try { await run(); console.log('PASS', name) }
  catch (e) { ++failed; console.error('FAIL', name, e.message) }
}
const U = 'codex-cli', C = U + '-chat', W = U + '-work', G = U + '-agent'
const label = 'OpenAI (Codex CLI)'
const row = (suffix, mode) => ({ displayName: label + suffix, ...(mode ? { mode } : {}), tools: false, serviceTier: 'default' })
const u = row('', 'chat'), c = row(' · Chat'), w = row(' · Work', 'chat'), g = row(' · Agent', 'agent')
const v3 = { routeDefaultsVersion: 3, routes: { [W]: w, [G]: g } }
const plan = (raw, effective = raw, target = 4) => planRawRouteMigration({
  rawConfig: raw, inherited: { routes: { [U]: u } }, override: raw,
  effectiveConfig: { routeDefaultsVersion: 1, routes: {}, disabledDefaultRoutes: [], ...effective },
  targetLayer: 'profile', layerProven: true, entryMatches: true, revisionMatches: true,
}, target)
await test('bundle: only U, version 4, fixed tool depends on proved ownership', () => {
  const rows = parse(readFileSync(new URL('../../cordis.patch.yml', import.meta.url), 'utf8'))[0].insert
  const fixed = rows.find(x => x.id === 'tool-subagent-codex-local')
  assert.deepEqual(rows[0].config.routes, { [U]: u })
  assert.equal(rows[0].config.routeDefaultsVersion, 4)
  assert.equal(ROUTE_DEFAULTS_VERSION, 4)
  assert.equal(fixed.name, 'dsh-provider-codexcli/delegation')
  assert.deepEqual(fixed.config, {})
  assert.equal(rows.filter(r => r.id === fixed.id).length, 1)
  assert(fixed.inject.includes('codexCliBuiltin'))
})
for (const [name, raw] of Object.entries({
  v1: { routes: { [C]: c } }, v2: { routeDefaultsVersion: 2, routes: { [C]: c, [G]: g } }, v3,
})) {
  await test(name + ' exact legacy defaults collapse atomically; unrelated row intact', () => {
    const original = structuredClone(raw)
    const r = plan({ ...raw, routes: { ...raw.routes, other: w } })
    assert.deepEqual(r.runtimeRoutes, { [U]: u, other: w })
    assert.equal(r.builtin, true)
    assert.equal(r.persistence.kind, 'safe')
    assert.deepEqual(r.persistence.ops.at(-1), { op: 'set', path: ['routeDefaultsVersion'], value: 4 })
    assert.equal(r.persistence.ops.filter(x => x.op === 'unset').length, Object.keys(raw.routes).length)
    assert.deepEqual(raw, original)
  })
}
for (const [name, raw] of Object.entries({
  collision: { routes: { [U]: u }, routeDefaultsVersion: 3 }, customized: { ...v3, routes: { [W]: { ...w, serviceTier: 'flex' }, [G]: g } },
  customU: { routes: { [U]: w }, routeDefaultsVersion: 4 }, single: { routes: { [G]: g }, routeDefaultsVersion: 3 },
  mixed: { ...v3, routes: { ...v3.routes, [C]: c } }, disabled: { ...v3, disabledDefaultRoutes: [G] },
  partial: { routeDefaultsVersion: 3, disabledDefaultRoutes: [W] }, future: { ...v3, routeDefaultsVersion: 5 },
  invalid: { ...v3, routeDefaultsVersion: 1.5 }, dynamic: { ...v3, routes: { [W]: { __jsExpr: 'work()' }, [G]: g } },
})) {
  await test(name + ' preserves declaration, no implicit U or fixed tool', () => {
    const effective = name === 'dynamic' ? v3 : raw
    const r = plan(raw, effective)
    assert.equal(r.builtin, false)
    assert.deepEqual(r.runtimeRoutes, effective.routes ?? {})
    assert.equal(r.persistence.kind, 'manual')
    assert.deepEqual(r.persistence.ops, [])
  })
}
// Older Chat → Work migration renamed the row without materializing mode.
for (const raw of [{ routes: { [C]: c } }, { routeDefaultsVersion: 2, routes: { [C]: c, [G]: g } }]) {
  await test('v' + (raw.routeDefaultsVersion ?? 1) + ' via v3 with omitted Work mode upgrades once', () => {
    const legacy = applyRawRouteOps(raw, plan(raw, raw, 3).persistence.ops)
    assert.equal(legacy.routeDefaultsVersion, 3)
    assert(!Object.hasOwn(legacy.routes[W], 'mode'))
    const r = plan(legacy)
    assert.equal(r.builtin, true)
    assert.equal(r.persistence.kind, 'safe')
    const upgraded = applyRawRouteOps(legacy, r.persistence.ops)
    assert.deepEqual(upgraded.routes, { [U]: u })
    assert.equal(upgraded.routeDefaultsVersion, 4)
    assert.equal(plan(upgraded).persistence.kind, 'not-needed')
    for (const custom of [{ displayName: 'Local Work' }, { serviceTier: 'flex' }, { mode: 'agent' }, { tools: true }]) {
      const changed = structuredClone(legacy)
      Object.assign(changed.routes[W], custom)
      const kept = plan(changed)
      assert.equal(kept.builtin, false)
      assert.deepEqual(kept.runtimeRoutes, changed.routes)
      assert.deepEqual(kept.persistence.ops, [])
    }
  })
}

const expr = { __jsExpr: "'/tmp'" }
for (const [label, routes] of Object.entries({ inherited: {}, v3, v4: { routes: { [U]: u }, routeDefaultsVersion: 4 } })) {
  await test(label + ': dynamic cwd does not change runtime ownership or permit persistence', () => {
    const raw = { ...routes, cwd: expr }
    const r = plan(raw, { ...routes, cwd: '/tmp' })
    assert.deepEqual(r.runtimeRoutes, { [U]: u })
    assert.equal(r.builtin, true)
    assert.deepEqual(r.persistence.ops, [])
    assert.equal(r.persistence.kind, 'manual')
  })
}
await test('dynamic routing evidence and explicit empty do not inherit U', () => {
  for (const raw of [expr, { routes: expr }, { routeDefaultsVersion: expr }, { disabledDefaultRoutes: expr }, { routes: {}, cwd: expr }]) {
    const r = plan(raw, { routes: {} })
    assert.equal(r.builtin, false)
    assert.deepEqual(r.runtimeRoutes, {})
    assert.deepEqual(r.persistence.ops, [])
  }
})
await test('absent routes vs empty vs all disabled vs current; mismatch cannot confer ownership', () => {
  for (const raw of [{}, { models: [] }, { routeDefaultsVersion: 4, routes: { [U]: u } }]) {
    const r = plan(raw)
    assert.deepEqual(r.runtimeRoutes, { [U]: u })
    assert.equal(r.builtin, true)
    assert.equal(r.persistence.kind, 'not-needed')
  }
  for (const routes of [{}, { custom: w }]) {
    const r = plan({ routes, routeDefaultsVersion: 3 })
    assert.deepEqual(r.runtimeRoutes, routes)
    assert.equal(r.builtin, false)
  }
  const d = plan({ routeDefaultsVersion: 3, disabledDefaultRoutes: [W, G, 'other'] })
  assert.deepEqual(d.runtimeRoutes, {})
  assert.deepEqual(new Set(d.runtimeDisabled), new Set([U, 'other']))
  const mismatch = plan(v3, { ...v3, routes: { [U]: u } })
  assert.equal(mismatch.builtin, false)
  assert.equal(mismatch.persistence.kind, 'manual')
})

await test('v4 explicit disable never revives even a contradictory declaration', () => {
  const raw = { routes: { [U]: u, other: w }, routeDefaultsVersion: 4, disabledDefaultRoutes: [U] }
  const r = plan(raw)
  assert.deepEqual(r.runtimeRoutes, { other: w })
  assert.equal(r.builtin, false)
  assert.equal(r.persistence.kind, 'manual')
  assert.deepEqual(raw.routes, { [U]: u, other: w })
})

const model = 'fixture'
function fixture({
  role = 'ordinary', status = 'ready', answer = 'final', mutate, store = true, builtin = true,
  readStates, readStateThreadId = 'thread', readStateAfterResponse = false, updateMode = 'ok',
  placement, stopAfter, dshTitle = '主会话标题', label = '校对翻译', nameBehavior = 'ok',
  projectionFailure = false,
} = {}) {
  const calls = [], activity = [], commits = []
  const listeners = new Set()
  let reads = 0, session = {}, turn = 7, cwd = '/tmp', disabled = false
  let codexTurnId = 'turn', updateBehavior = updateMode
  let currentTitle = dshTitle, currentLabel = label
  const ownSeq = { own: true }
  const dshSession = {
    header: { origin: role === 'subagent' ? 'subagent' : ['side', 'rewind'].includes(role) ? role : 'ordinary' },
    isOwnSeq: seq => seq === ownSeq,
  }
  const projections = {
    getProjections: keys => ({ values: keys.includes('subagent')
      ? { subagent: { mode: 'continuable', label: currentLabel, seq: ownSeq } }
      : { title: currentTitle } }),
  }
  const rawEmit = (method, params) => { for (const fn of [...listeners]) fn(method, params) }
  const catalog = {
    current: () => ['ready', 'stale'].includes(status) ? [{ info: { id: model } }] : [],
    snapshot: () => ({ status, fresh: ['ready', 'empty', 'all-hidden'].includes(status), complete: ['ready', 'empty', 'all-hidden'].includes(status) }),
    resolve: (provider, id) => status === 'ready' && id === model ? { provider, id, name: id, reasoning: { efforts: [{ id: 'low', name: 'low' }], defaultEffort: 'low' } } : undefined,
    ensureFilled: async () => false, refresh: async () => { if (status === 'stale') status = 'ready' },
  }
  const server = {
    running: true, onNotification: fn => { listeners.add(fn); return () => { listeners.delete(fn) } },
    async request(method, p, _signal, timeoutMs) {
      calls.push({ method, p, timeoutMs })
      if (method === 'thread/start') {
        if (mutate === 'session') session = {}
        if (mutate === 'surface') cwd = '/other'
        if (mutate === 'range') disabled = true
        if (mutate === 'catalog') status = 'partial'
        return threadStartResponse('thread', { ephemeral: p.ephemeral === true })
      }
      if (method === 'thread/readState/update') {
        if (updateBehavior === 'ok') return { readState: { firstUnread: null, revision: `${p.expectedRevision}-next` } }
        if (updateBehavior === 'conflict') throw new Error('thread read state revision conflict')
        if (updateBehavior === 'unsupported') throw new Error('unsupported request method thread/readState/update')
        if (updateBehavior === 'hang') return new Promise(() => {})
        throw new Error('unknown update mode')
      }
      if (method === 'thread/name/set') {
        if (nameBehavior === 'fail') throw new Error('thread naming failed')
        return {}
      }
      assert.equal(method, 'turn/start')
      if (mutate === 'replace-at-ack') session = {}
      if (mutate === 'advance-at-ack') turn++
      const frame = { threadId: 'thread', turnId: codexTurnId }
      const emit = (kind, data) => rawEmit(kind, { ...frame, ...data })
      const emitEvents = () => {
        const cmd = { type: 'commandExecution', id: 'step', command: 'echo ok', status: 'inProgress' }
        emit('item/started', { item: cmd })
        emit('item/completed', { item: { ...cmd, status: 'completed', exitCode: 0 } })
        emit('item/agentMessage/delta', { itemId: 'm', delta: 'result' })
        if (answer !== 'delta') emit('item/completed', { item: { type: 'agentMessage', id: 'm', text: answer === 'empty' ? '' : 'result', phase: 'final_answer' } })
        for (const readState of readStates ?? []) rawEmit('thread/readState/changed', { threadId: readStateThreadId, readState })
        emit('turn/completed', { turn: { id: codexTurnId, status: 'completed', items: [] } })
      }
      if (readStateAfterResponse) setTimeout(emitEvents, 0)
      else emitEvents()
      return { turn: { id: codexTurnId, status: 'inProgress', items: [] } }
    }
  }
  const runtime = {
    cwd: () => '/tmp', idleRecycleMs: () => 600000, maxThreads: () => 8, enabledModels: () => disabled ? ['another'] : [],
    sessionRole: () => { reads++; return role === 'missing' ? undefined : role }, sessionIdentity: () => session,
    sessionSurface: () => ({ mode: 'workspace-write', cwd }), sessionTurn: () => turn,
    sessionTitle: () => {
      if (projectionFailure) throw new Error('projection unavailable')
      return desiredThreadTitle(dshSession, projections)
    },
    ...builtin ? { titleSync: new ThreadTitleSync(() => server, { debug: () => {} }) } : {},
    onBindingChanged: (_, binding) => commits.push(binding.lastTurnId),
    activity: !store ? undefined : { startTurn: x => activity.push(['start', x]), step: x => activity.push(['step', x]), finishTurn: x => activity.push(['finish', x]) },
    ensureServer: async () => server, serverStopNotice: () => undefined,
    ...placement === undefined ? {} : { placementManager: placement },
  }
  const adapter = new CodexChatAdapter({ provider: U, mode: 'chat', displayName: label, serviceTier: 'default', builtin }, () => server, catalog, runtime, 2000, { warn: () => { } })
  const run = async (extra = {}) => {
    const chunks = []
    let error
    try {
      const request = {
        sessionId: 's', model, reasoningEffort: 'low',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'TASK' }] }], ...extra
      }
      if (mutate === 'tools') for (const key of ['tools', 'toolHistory']) {
        Object.defineProperty(request, key, { enumerable: true, get() { throw new Error('read ' + key) } })
      }
      for await (const chunk of adapter.stream(request)) {
        chunks.push(chunk)
        if (mutate === 'advance-after-finish' && chunk.type === 'finish') turn++
        if (stopAfter !== undefined && chunk.type === stopAfter) break
      }
    } catch (e) { error = e }
    return { error, text: chunks.filter(x => x.type === 'text-delta').map(x => x.text).join(''), finish: chunks.filter(x => x.type === 'finish').length, reads }
  }
  return {
    adapter, run, calls, activity, commits, catalog, runtime,
    readStateUpdates: () => calls.filter(x => x.method === 'thread/readState/update'),
    nameSets: () => calls.filter(x => x.method === 'thread/name/set'),
    emitTitle: title => runtime.titleSync?.observeTitle('s', title),
    setDshTitle: value => { currentTitle = value },
    setLabel: value => { currentLabel = value },
    setTurnId: id => { codexTurnId = id },
    setUpdateMode: mode => { updateBehavior = mode },
  }
}
await test('only ordinary built-in session executions explicitly override the thread tier', async () => {
  for (const [opts,extra,expected] of [
    [{}, {}, 'default'], [{ role: 'subagent' }, {}, 'default'],
    [{ builtin: false }, {}, undefined], [{}, { sessionId: undefined }, undefined],
    [{}, { purpose: 'title' }, undefined],
  ]) {
    const { run, calls } = fixture(opts)
    assert.ifError((await run(extra)).error)
    const turns = calls.filter(x => x.method === 'turn/start')
    assert.equal(turns.length, 1)
    assert.equal(turns[0].p.serviceTierForTurn, expected)
    assert.equal(Object.hasOwn(turns[0].p, 'serviceTierForTurn'), expected !== undefined)
    assert(!Object.hasOwn(turns[0].p, 'serviceTier'))
  }
})
for (const mutate of ['steady', 'replace-at-ack', 'advance-at-ack', 'advance-after-finish']) {
  await test('DSH turn ownership: ' + mutate, async () => {
    const { run, calls, activity, commits } = fixture({ mutate, role: 'subagent' })
    const out = await run()
    assert.equal(calls.filter(c => c.method === 'turn/start').length, 1)
    assert(activity.every(([, a]) => a.turn === 7))
    assert.deepEqual(commits, mutate === 'steady' ? ['turn'] : [])
    if (mutate.endsWith('-at-ack')) {
      assert.equal(out.error?.code, 'ABORTED')
      assert.deepEqual([out.text, out.finish], ['', 0])
    } else {
      assert.ifError(out.error)
      assert.deepEqual([out.text, out.finish, activity.at(-1)[1].state], ['result', 1, 'completed'])
    }
  })
}
await test('a complete empty startup refresh is authoritative without another fetch', async () => {
  const { adapter, catalog, runtime } = fixture({ status: 'not-ready' })
  runtime.ensureServer = async () => { catalog.snapshot = () => ({ status: 'empty', fresh: true, complete: true }) }
  catalog.ensureFilled = async () => { throw new Error('unexpected second fetch') }
  await assert.rejects(adapter.resolveModel(U, model), { code: 'MODEL_UNSUPPORTED' })
})
for (const role of ['ordinary', 'subagent']) for (const answer of ['final', 'delta', 'empty']) {
  await test(role + ' ' + answer + ' role, 17B delivery, correlated step sequence and terminal', async () => {
    const { calls, activity, run } = fixture({ role, answer })
    const r = await run()
    const ok = answer === 'final' || (role === 'subagent' ? answer === 'empty' : answer === 'delta')
    assert.equal(r.reads, 1)
    assert.deepEqual(calls.map(x => x.method), ['thread/start', 'turn/start', ...ok ? ['thread/name/set'] : []])
    if (ok) assert.deepEqual(calls.at(-1).p, { threadId: 'thread', name: role === 'subagent' ? '子任务 · 校对翻译' : '主会话标题' })
    assert.equal(calls[0].p.baseInstructions.includes('working on a delegated task'), role === 'subagent')
    assert.equal(calls[0].p.dynamicTools, undefined)
    assert(JSON.stringify(calls[1].p.input).includes('TASK'))
    assert.deepEqual([calls[1].p.model, calls[1].p.effort, calls[1].p.cwd, calls[1].p.sandboxPolicy.type], [model, 'low', '/tmp', 'workspaceWrite'])
    assert.deepEqual([r.text, r.finish, !!r.error], [ok ? 'result' : '', +ok, !ok])
    assert.deepEqual(activity.map(([k, x]) => [k, x.step?.id, x.step?.state ?? x.state]), [
      ['start', undefined, undefined], ['step', 'step', 'running'], ['step', 'step', 'completed'], ['finish', undefined, ok ? 'completed' : 'failed']])
    for (const [, x] of activity) assert.deepEqual([x.sessionId, x.turn, x.codexThreadId, x.codexTurnId], ['s', 7, 'thread', 'turn'])
  })
}
await test('public list: provider, freshness, confirmed absence vs incomplete response', async () => {
  const { adapter } = fixture({ status: 'stale' })
  assert.deepEqual((await adapter.listModels(U)).map(m => m.id), [model])
  await assert.rejects(adapter.listModels('other'), { code: 'MODEL_UNSUPPORTED' })
  await assert.rejects(adapter.resolveModel('other', model), { code: 'MODEL_UNSUPPORTED' })
  for (const status of ['empty', 'all-hidden']) assert.deepEqual(await fixture({ status }).adapter.listModels(U), [])
  for (const status of ['partial', 'failed']) await assert.rejects(fixture({ status }).adapter.listModels(U), { code: 'SERVER' })
})
for (const role of ['side', 'rewind']) {
  await test(role + ' is not delegated, keeps ordinary answer and activity', async () => {
    const { run, calls, activity } = fixture({ role, answer: 'delta' })
    const r = await run()
    assert.equal(r.text, 'result')
    assert(!calls[0].p.baseInstructions.includes('working on a delegated task'))
    assert.equal(activity.at(-1)[1].state, 'completed')
  })
}
for (const status of ['empty', 'all-hidden', 'partial', 'failed', 'ready']) {
  await test('strict preflight ' + status, async () => {
    const { adapter, calls } = fixture({ status })
    await assert.rejects(adapter.resolveModel(U, 'unlisted'), { code: ['empty', 'all-hidden', 'ready'].includes(status) ? 'MODEL_UNSUPPORTED' : 'SERVER' })
    assert.equal(calls.length, 0)
  })
}
for (const mutate of ['session', 'surface', 'range', 'catalog', 'role', 'effort', 'model', 'provider']) {
  await test('reject ' + mutate + ' before dispatch', async () => {
    const { run, calls } = fixture({ mutate, role: mutate === 'role' ? 'missing' : 'subagent' })
    const r = await run(mutate === 'effort' ? { reasoningEffort: 'xhigh' } : mutate === 'model' ? { model: 'bad' } : mutate === 'provider' ? { provider: 'other' } : {})
    const codes = {
      session: 'INVALID_REQUEST', surface: 'INVALID_REQUEST', role: 'INVALID_REQUEST',
      range: 'MODEL_UNSUPPORTED', model: 'MODEL_UNSUPPORTED', provider: 'MODEL_UNSUPPORTED',
      catalog: 'SERVER', effort: 'UNSUPPORTED_REASONING_EFFORT'
    }
    assert.equal(r.error?.code, codes[mutate])
    assert(!calls.some(x => x.method === 'turn/start'))
    if (['role', 'effort', 'model', 'provider'].includes(mutate)) assert.equal(calls.length, 0)
  })
}
await test('main, child and auxiliary do not inspect DSH tool surfaces', async () => {
  for (const role of ['ordinary', 'subagent', 'auxiliary']) {
    const { run } = fixture({ role, mutate: 'tools' })
    const result = await run(role === 'auxiliary' ? { purpose: 'title' } : {})
    assert.ifError(result.error)
    assert.equal(result.finish, 1)
  }
})
await test('no activity service still delivers child; helper and no-session isolated', async () => {
  const child = fixture({ store: false, role: 'subagent' })
  assert.equal((await child.run()).finish, 1)
  for (const extra of [{ sessionId: undefined }, { purpose: 'title' }]) {
    const { run, calls, activity } = fixture({ role: 'subagent' })
    const r = await run(extra)
    assert.deepEqual([r.finish, r.reads, activity.length], [1, 0, 0])
    assert.equal(calls[0].p.sandbox, 'read-only')
    assert.equal(calls[0].p.ephemeral, true)
  }
})
await test('provider switch replaces only a fully attributed model persona, never an arbitrary mid-system message', () => {
  const text = text => ({ type: 'text', text })
  const persona = 'deployment:persona-prefix'
  const block = (value, name = persona) => ({
    role: 'system', content: [text(value)], source: {
      kind: 'system-prompt',
      sections: [{ name, state: 'active', order: 0, contentIndex: 0 }]
    }
  })
  const before = block('old persona')
  const update = block('new persona')
  update.content.unshift(text('replacement notice'))
  Object.assign(update.source.sections[0], { contentIndex: 1, noticeIndex: [0] })
  const request = (middle, route = 'unified') => projectChatRequest({
    messages: [before,
      { role: 'user', content: [text('first')] }, { role: 'assistant', content: [text('answer')] }, middle,
      { role: 'user', content: [text('next')] }]
  }, { route, sessionRole: 'subagent' })
  const result = request(update).history
  assert(result.baseInstructions.includes('new persona') && !result.baseInstructions.includes('old persona'))
  assert(!result.baseInstructions.includes('replacement notice'))
  assert.deepEqual(result.messages.map(m => m.text), ['first', 'answer', 'next'])
  for (const bad of [block('new', 'other'), { ...update, content: [...update.content, text('extra')] },
  { ...update, source: { ...update.source, reset: true } }, { ...update, source: { ...update.source, complete: true } }]) {
    assert.throws(() => request(bad), /system messages after/)
  }
  assert.throws(() => request(update, 'chat'), /system messages after/)
})
await test('committed snapshots: no missing steps, no duplicate or late start can reopen a completed turn', async () => {
  const writes = []
  const store = new AgentActivityStore({ table: () => ({ entries: () => [], put: async (_, value) => writes.push(structuredClone(value)) }) }, { warn: () => { } })
  const key = { sessionId: 's', turn: 7, codexThreadId: 'thread', codexTurnId: 'turn' }
  await store.startTurn({ ...key, startedAt: 10 })
  for (const [state, at] of [['running', 20], ['completed', 30]]) {
    await store.applyStep({ ...key, step: { kind: 'command', id: 'step', label: 'echo', state }, at })
  }
  await store.finishTurn({ ...key, state: 'completed', at: 40 })
  await store.startTurn({ ...key, startedAt: 10 })
  await store.startTurn({ ...key, codexTurnId: 'superseded', startedAt: 5 })
  assert.equal(writes.at(-1).completedAt, 40)
  assert.deepEqual(writes.map(x => [x.state, x.steps.length, x.steps[0]?.state]), [
    ['running', 0, undefined], ['running', 1, 'running'], ['running', 1, 'completed'], ['completed', 1, 'completed']])
})

const readStateReceipt = (turnId, revision) => ({ firstUnread: { type: 'turn', turnId }, revision })
const drainNames = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)) }
const userMessage = text => ({ role: 'user', content: [{ type: 'text', text }] })
const assistantMessage = text => ({ role: 'assistant', content: [{ type: 'text', text }] })
function placementFor(commitTurn) {
  return { beforeTurn: async () => {}, captureManagedTarget: () => undefined, stageCandidate: async () => {}, commitTurn }
}
function deferredPlacement() {
  let release, enteredResolve
  const entered = new Promise(resolve => { enteredResolve = resolve })
  const gate = new Promise(resolve => { release = resolve })
  const calls = []
  const placement = placementFor(async input => { calls.push(input); enteredResolve(); await gate; return { ok: true } })
  return { placement, entered, release, calls }
}

function twoThreadReadState() {
  const calls = [], listeners = new Set()
  const configs = new Map([
    ['sa', { id: 'sa', role: 'ordinary', threadId: 'thread-a', turnId: 'turn-a', turn: 1, cwd: '/tmp/a', identity: {} }],
    ['sb', { id: 'sb', role: 'subagent', threadId: 'thread-b', turnId: 'turn-b', turn: 2, cwd: '/tmp/b', identity: {} }],
  ])
  const byThread = new Map([...configs.values()].map(c => [c.threadId, c]))
  const byCwd = new Map([...configs.values()].map(c => [c.cwd, c]))
  const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
  const gates = { sa: deferred(), sb: deferred() }, entered = { sa: deferred(), sb: deferred() }, turnStarted = { sa: deferred(), sb: deferred() }
  const emit = (method, params) => { for (const fn of [...listeners]) fn(method, params) }
  const server = {
    running: true,
    onNotification(fn) { listeners.add(fn); return () => { listeners.delete(fn) } },
    async request(method, p) {
      calls.push({ method, p })
      if (method === 'thread/start') return threadStartResponse(byCwd.get(p.cwd).threadId, { ephemeral: false })
      if (method === 'turn/start') {
        const cfg = byThread.get(p.threadId)
        turnStarted[cfg.id].resolve()
        return { turn: { id: cfg.turnId, status: 'inProgress', items: [] } }
      }
      if (method === 'thread/readState/update') return { readState: { firstUnread: null, revision: `${p.expectedRevision}-next` } }
      if (method === 'thread/name/set') return {}
      if (method === 'turn/interrupt') return {}
      throw new Error(`unexpected method ${method}`)
    },
  }
  const placement = placementFor(async input => { entered[input.sessionId].resolve(); await gates[input.sessionId].promise; return { ok: true } })
  const runtime = {
    cwd: () => '/tmp', idleRecycleMs: () => 600000, maxThreads: () => 8, enabledModels: () => [],
    sessionRole: sid => configs.get(sid)?.role, sessionIdentity: sid => configs.get(sid)?.identity,
    sessionSurface: sid => ({ mode: 'workspace-write', cwd: configs.get(sid)?.cwd }), sessionTurn: sid => configs.get(sid)?.turn,
    sessionTitle: sid => sid === 'sa' ? '主会话 A' : '子任务 · 校对翻译',
    titleSync: new ThreadTitleSync(() => server, { debug: () => {} }),
    onBindingChanged: () => {}, ensureServer: async () => server, serverStopNotice: () => undefined, placementManager: placement,
  }
  const catalog = {
    current: () => [{ info: { id: model } }], snapshot: () => ({ status: 'ready', fresh: true, complete: true }),
    resolve: (provider, id) => id === model ? { provider, id, name: id, reasoning: { efforts: [{ id: 'low', name: 'low' }], defaultEffort: 'low' } } : undefined,
    ensureFilled: async () => false, refresh: async () => {},
  }
  const adapter = new CodexChatAdapter({ provider: U, mode: 'chat', displayName: label, serviceTier: 'default', builtin: true }, () => server, catalog, runtime, 2000, { warn: () => { } })
  const run = async sessionId => {
    const local = []
    let error
    try {
      for await (const chunk of adapter.stream({ sessionId, model, reasoningEffort: 'low', messages: [{ role: 'user', content: [{ type: 'text', text: 'TASK' }] }] })) local.push(chunk)
    } catch (caught) { error = caught }
    return { error, text: local.filter(x => x.type === 'text-delta').map(x => x.text).join(''), finish: local.filter(x => x.type === 'finish').length }
  }
  const emitReadState = (threadId, readState) => emit('thread/readState/changed', { threadId, readState })
  const complete = sessionId => {
    const cfg = configs.get(sessionId), frame = { threadId: cfg.threadId, turnId: cfg.turnId }
    const cmd = { type: 'commandExecution', id: 'step', command: 'echo ok', status: 'inProgress' }
    emit('item/started', { ...frame, item: cmd })
    emit('item/completed', { ...frame, item: { ...cmd, status: 'completed', exitCode: 0 } })
    emit('item/agentMessage/delta', { ...frame, itemId: 'm', delta: 'result' })
    emit('item/completed', { ...frame, item: { type: 'agentMessage', id: 'm', text: 'result', phase: 'final_answer' } })
    emit('turn/completed', { threadId: cfg.threadId, turn: { id: cfg.turnId, status: 'completed', items: [] } })
  }
  return {
    run, calls, emitReadState, complete,
    readStateUpdates: () => calls.filter(x => x.method === 'thread/readState/update'),
    nameSets: () => calls.filter(x => x.method === 'thread/name/set'),
    entered: sid => entered[sid].promise, turnStarted: sid => turnStarted[sid].promise, release: sid => gates[sid].resolve(),
  }
}

await test('read state: main and subagent write once after binding commit for early and late receipts', async () => {
  for (const role of ['ordinary', 'subagent']) for (const after of [false, true]) {
    const gate = deferredPlacement()
    const f = fixture({ role, placement: gate.placement, readStateAfterResponse: after, readStates: [readStateReceipt('turn', 'rev-1')] })
    const running = f.run()
    await gate.entered
    assert.equal(f.readStateUpdates().length, 0, `${role}/${after}: no write before binding commit`)
    assert(f.calls.some(x => x.method === 'turn/start'))
    assert.equal(f.calls.filter(x => x.method === 'thread/name/set').length, 0, `${role}/${after}: no name before binding commit`)
    gate.release()
    const out = await running
    assert.ifError(out.error)
    assert.deepEqual([out.text, out.finish], ['result', 1], `${role}/${after}`)
    const updates = f.readStateUpdates()
    assert.equal(updates.length, 1, `${role}/${after}: expected exactly one readState update`)
    assert.deepEqual(updates[0].p, { threadId: 'thread', expectedRevision: 'rev-1', operation: { type: 'read' } })
    assert(updates[0].timeoutMs > 0 && updates[0].timeoutMs <= 2000)
    const names = f.calls.filter(x => x.method === 'thread/name/set')
    assert.deepEqual(names.map(x => x.p), [{ threadId: 'thread', name: role === 'subagent' ? '子任务 · 校对翻译' : '主会话标题' }], `${role}/${after}: expected one thread name after binding commit`)
    assert.equal(gate.calls.length, 1)
  }
})

await test('read state: earlier, manual and cleared unread plus foreign thread receipts are ignored', async () => {
  const cases = [
    ['older turn', { readStates: [{ firstUnread: { type: 'turn', turnId: 'older' }, revision: 'rev-old' }] }],
    ['manual unread', { readStates: [{ firstUnread: { type: 'threadStart' }, revision: 'rev-manual' }] }],
    ['manual after current', { readStates: [readStateReceipt('turn', 'rev-1'), { firstUnread: { type: 'threadStart' }, revision: 'rev-later' }] }],
    ['cleared', { readStates: [{ firstUnread: null, revision: 'rev-clear' }] }],
    ['foreign thread', { readStates: [readStateReceipt('turn', 'rev-foreign')], readStateThreadId: 'other-thread' }],
  ]
  for (const [label, options] of cases) {
    const f = fixture(options)
    const out = await f.run()
    assert.ifError(out.error)
    assert.deepEqual([out.text, out.finish], ['result', 1], label)
    assert.equal(f.readStateUpdates().length, 0, label)
  }
})

await test('read state: interleaved threads commit and update independently', async () => {
  const f = twoThreadReadState()
  const runA = f.run('sa'), runB = f.run('sb')
  await Promise.all([f.turnStarted('sa'), f.turnStarted('sb')])
  await new Promise(resolve => setTimeout(resolve, 0))
  f.emitReadState('thread-a', readStateReceipt('turn-a', 'rev-a'))
  f.emitReadState('thread-b', readStateReceipt('turn-b', 'rev-b'))
  f.complete('sa'); f.complete('sb')
  await Promise.all([f.entered('sa'), f.entered('sb')])
  assert.equal(f.readStateUpdates().length, 0)
  f.release('sb')
  await new Promise(resolve => setTimeout(resolve, 0))
  let updates = f.readStateUpdates()
  assert.equal(updates.length, 1)
  assert.deepEqual(updates[0].p, { threadId: 'thread-b', expectedRevision: 'rev-b', operation: { type: 'read' } })
  f.release('sa')
  const [a, b] = await Promise.all([runA, runB])
  assert.ifError(a.error); assert.ifError(b.error)
  assert.deepEqual([a.text, a.finish, b.text, b.finish], ['result', 1, 'result', 1])
  await drainNames()
  assert.deepEqual(f.nameSets().map(x => [x.p.threadId, x.p.name]), [['thread-b', '子任务 · 校对翻译'], ['thread-a', '主会话 A']])
  updates = f.readStateUpdates()
  assert.equal(updates.length, 2)
  assert.deepEqual(updates.map(x => [x.p.threadId, x.p.expectedRevision]), [['thread-b', 'rev-b'], ['thread-a', 'rev-a']])
})

await test('read state: interrupted, failed, lost-ownership and non-eligible executions do not write', async () => {
  for (const stopAfter of ['text-delta', 'finish']) {
    const f = fixture({ readStates: [readStateReceipt('turn', 'rev-1')], stopAfter })
    await f.run()
    assert.equal(f.readStateUpdates().length, 0, 'interrupted ' + stopAfter)
  }
  for (const [label, commitTurn] of [
    ['failed commit', async () => ({ ok: false, detail: 'test' })],
    ['throwing commit', async () => { throw new Error('commit failed') }],
  ]) {
    const f = fixture({ readStates: [readStateReceipt('turn', 'rev-1')], placement: placementFor(commitTurn) })
    const out = await f.run()
    assert.ifError(out.error)
    assert.deepEqual([out.text, out.finish], ['result', 1], label)
    assert.equal(f.readStateUpdates().length, 0, label)
  }
  const lost = fixture({ role: 'subagent', mutate: 'advance-after-finish', readStates: [readStateReceipt('turn', 'rev-1')] })
  const lostOut = await lost.run()
  assert.ifError(lostOut.error)
  assert.deepEqual([lostOut.text, lostOut.finish], ['result', 1])
  assert.equal(lost.readStateUpdates().length, 0, 'lost ownership')
  for (const [label, options, extra] of [
    ['side', { role: 'side' }, {}], ['rewind', { role: 'rewind' }, {}], ['custom', { builtin: false }, {}],
    ['auxiliary', {}, { purpose: 'title' }], ['sessionless', {}, { sessionId: undefined }],
  ]) {
    const f = fixture({ ...options, readStates: [readStateReceipt('turn', 'rev-1')] })
    const out = await f.run(extra)
    assert.ifError(out.error)
    assert.deepEqual([out.text, out.finish], ['result', 1], label)
    assert.equal(f.readStateUpdates().length, 0, label)
  }
})

await test('read state: update failures are bounded and non-retrying; receipts are per turn', async () => {
  for (const mode of ['conflict', 'unsupported', 'hang']) {
    const frames = [readStateReceipt('turn', 'rev-1')]
    const f = fixture({ updateMode: mode, readStates: frames })
    const out = await f.run()
    assert.ifError(out.error)
    assert.deepEqual([out.text, out.finish], ['result', 1], mode)
    const updates = f.readStateUpdates()
    assert.equal(updates.length, 1, mode)
    assert(updates[0].timeoutMs > 0 && updates[0].timeoutMs <= 2000)
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(f.readStateUpdates().length, 1, mode + ' retried')
    f.setUpdateMode('ok'); f.setTurnId('turn-2'); frames.length = 0
    const next = await f.run({ messages: [userMessage('TASK'), assistantMessage('result'), userMessage('NEXT')] })
    assert.ifError(next.error)
    assert.deepEqual([next.text, next.finish], ['result', 1], mode + ' next turn')
    assert.equal(f.readStateUpdates().length, 1, mode + ' next turn')
    assert.equal(f.calls.filter(x => x.method === 'thread/start').length, 1, mode + ' same thread')
  }
  const frames = [readStateReceipt('turn-1', 'rev-1')]
  const f = fixture({ readStates: frames })
  f.setTurnId('turn-1')
  let messages = [userMessage('TASK')]
  let out = await f.run({ messages })
  assert.ifError(out.error)
  assert.deepEqual([out.text, out.finish], ['result', 1])
  assert.equal(f.readStateUpdates().length, 1)
  frames.length = 0; f.setTurnId('turn-2')
  messages = [...messages, assistantMessage('result'), userMessage('NEXT-1')]
  out = await f.run({ messages })
  assert.ifError(out.error)
  assert.deepEqual([out.text, out.finish], ['result', 1])
  assert.equal(f.readStateUpdates().length, 1, 'a new turn must not reuse the previous revision')
  frames.push(readStateReceipt('turn-3', 'rev-3')); f.setTurnId('turn-3')
  messages = [...messages, assistantMessage('result'), userMessage('NEXT-2')]
  out = await f.run({ messages })
  assert.ifError(out.error)
  assert.deepEqual([out.text, out.finish], ['result', 1])
  const updates = f.readStateUpdates()
  assert.equal(updates.length, 2)
  assert.deepEqual(updates.map(x => x.p.expectedRevision), ['rev-1', 'rev-3'])
  assert.equal(f.calls.filter(x => x.method === 'thread/start').length, 1)
})
await test('thread naming: desiredThreadTitle only accepts own subagent label or ordinary title', () => {
  const projections = {
    getProjections: keys => ({ values: keys.includes('subagent')
      ? { subagent: { mode: 'continuable', label: '校对翻译', seq: 1 } }
      : { title: '主会话标题' } }),
  }
  assert.equal(desiredThreadTitle({ header: { origin: 'subagent' }, isOwnSeq: seq => seq === 1 }, projections), '子任务 · 校对翻译')
  assert.equal(desiredThreadTitle({ header: { origin: 'subagent' }, isOwnSeq: () => false }, projections), undefined)
  assert.equal(desiredThreadTitle({ header: { origin: 'side' }, isOwnSeq: () => true }, projections), undefined)
  assert.equal(desiredThreadTitle({ header: { origin: 'ordinary' }, isOwnSeq: () => true }, projections), '主会话标题')
  assert.equal(desiredThreadTitle({ header: {}, isOwnSeq: () => true }, { getProjections: () => ({ values: {} }) }), undefined)
})
await test('thread naming: late title, manual rename, dedup and busy-turn latest value', async () => {
  const f = fixture({ dshTitle: '', readStates: [readStateReceipt('turn', 'rev-1')] })
  const out = await f.run()
  assert.ifError(out.error)
  assert.deepEqual([out.text, out.finish], ['result', 1])
  assert.equal(f.nameSets().length, 0, 'no title means no name')
  f.emitTitle('首句摘录'); await drainNames()
  assert.deepEqual(f.nameSets().map(x => x.p.name), ['首句摘录'])
  f.emitTitle('正式标题'); await drainNames()
  assert.deepEqual(f.nameSets().map(x => x.p.name), ['首句摘录', '正式标题'])
  f.emitTitle('正式标题'); await drainNames()
  assert.equal(f.nameSets().length, 2, 'same name is not written twice')
  assert(f.nameSets().every(x => x.p.threadId === 'thread' && x.timeoutMs > 0 && x.timeoutMs <= 2000))
  f.setDshTitle('旧标题')
  f.runtime.titleSync.beginTurn('s')
  f.emitTitle('续聊中改名')
  assert.equal(f.nameSets().length, 2, 'no write while a turn may replace the thread')
  f.runtime.titleSync.commit('s', 'thread', '旧标题'); await drainNames()
  assert.deepEqual(f.nameSets().map(x => x.p.name), ['首句摘录', '正式标题', '续聊中改名'])
})
await test('thread naming: native named thread and explicit DSH rename', async () => {
  const calls = []
  const server = { async request(method, p) { calls.push({ method, p }); return {} } }
  const sync = new ThreadTitleSync(() => server, { debug: () => {} })
  sync.beginTurn('s')
  sync.observeResume('s', 'thread', true)
  sync.commit('s', 'thread', '主会话标题'); await drainNames()
  assert.equal(calls.length, 0, 'native named thread is not overwritten on ordinary continuation')
  sync.observeTitle('s', '手动改名'); await drainNames()
  assert.deepEqual(calls.map(x => x.p), [{ threadId: 'thread', name: '手动改名' }], 'explicit DSH rename wins')
  const missing = new ThreadTitleSync(() => server, { debug: () => {} })
  missing.observeResume('s2', 'thread-2', undefined)
  missing.commit('s2', 'thread-2', 'DSH 当前标题'); await drainNames()
  assert.equal(calls.length, 1, 'absent resume name preserves an existing name')
  missing.observeResume('s2', 'thread-2', false)
  missing.beginTurn('s2')
  missing.commit('s2', 'thread-2', 'DSH 当前标题'); await drainNames()
  assert.deepEqual(calls.map(x => x.p), [
    { threadId: 'thread', name: '手动改名' },
    { threadId: 'thread-2', name: 'DSH 当前标题' },
  ], 'explicitly null resume name allows backfill')
  const child = new ThreadTitleSync(() => server, { debug: () => {} })
  child.beginTurn('child'); child.commit('child', 'child-thread', '子任务 · 校对翻译'); await drainNames()
  child.forget('child') // subagent idle unload
  child.beginTurn('child'); child.commit('child', 'child-thread', '子任务 · 校对翻译'); await drainNames()
  assert.equal(calls.length, 3, 'session disposal does not drop same-thread naming dedup')
})
await test('thread naming: unbound sessions and evicted bindings do not retain state', async () => {
  const server = { async request() { return {} } }
  const sync = new ThreadTitleSync(() => server, { debug: () => {} })
  for (let i = 0; i < 100; i++) sync.observeTitle('unbound-' + i, '标题 ' + i)
  assert.equal(sync.states.size, 0, 'unbound ordinary sessions keep no naming state')
  sync.beginTurn('first'); sync.observeTitle('first', '晚到标题'); sync.endTurn('first')
  assert.equal(sync.states.size, 0, 'a turn without a commit leaves no naming state')
  sync.commit('evicted', 'thread-e', '子任务 · 校对翻译'); await drainNames()
  assert.equal(sync.states.size, 1)
  sync.evict('evicted')
  assert.equal(sync.states.size, 0, 'adapter eviction drops naming state')
})
await test('thread naming: explicit user rename after restart finds the committed built-in binding', async () => {
  const calls = []
  const server = { async request(method, p) { calls.push({ method, p }); return {} } }
  const bindings = new Map([['old', 'thread-old']])
  const sync = new ThreadTitleSync(() => server, { debug: () => {} }, sid => bindings.get(sid))
  // A fresh process where another session already brought up the connection.
  sync.observeTitle('unrelated', 'S3_OTHER', false)
  assert.equal(sync.states.size, 0, 'unrelated non-user event leaves no state')
  sync.observeTitle('old', '整理旧会话 · 甲', true)
  await drainNames()
  assert.deepEqual(calls.map(c => [c.method, c.p]), [['thread/name/set', { threadId: 'thread-old', name: '整理旧会话 · 甲' }]])
  sync.observeResume('old', 'thread-old', true) // native name shown on resume
  sync.beginTurn('old')
  sync.commit('old', 'thread-old', '整理旧会话 · 甲')
  sync.endTurn('old'); await drainNames()
  assert.equal(calls.length, 1, 'continuation respects the native name and does not rewrite')
  // Explicit user rename of an unbound or custom-route session must not write or retain state.
  sync.observeTitle('custom', '自定义标题', true)
  assert.equal(sync.states.size, 1, 'no state for unbound/custom session')
  assert.equal(calls.length, 1)
  // Busy turn suppresses immediate writes and consumes the latest title at commit.
  sync.beginTurn('old')
  sync.observeTitle('old', '续聊中改名', true)
  assert.equal(calls.length, 1, 'no write to the old thread while a turn may replace it')
  sync.commit('old', 'thread-old', '整理旧会话 · 甲'); await drainNames()
  assert.deepEqual(calls.map(c => c.p.name), ['整理旧会话 · 甲', '续聊中改名'])
})
await test('thread naming: adapter committedThreadId only reads committed built-in bindings', async () => {
  const f = fixture({ readStates: [readStateReceipt('turn', 'rev-1')] })
  assert.equal(f.adapter.committedThreadId('s'), undefined)
  await f.run()
  assert.equal(f.adapter.committedThreadId('s'), 'thread')
  assert.equal(f.adapter.committedThreadId('other'), undefined)
})
await test('thread naming: subagent follow-up, non-eligible routes and naming failures', async () => {
  const f = fixture({ role: 'subagent', readStates: [readStateReceipt('turn', 'rev-1')] })
  let out = await f.run()
  assert.ifError(out.error)
  assert.deepEqual(f.nameSets().map(x => x.p), [{ threadId: 'thread', name: '子任务 · 校对翻译' }])
  f.setDshTitle('只补充第二项')
  out = await f.run({ messages: [userMessage('TASK'), assistantMessage('result'), userMessage('NEXT')] })
  assert.ifError(out.error)
  assert.equal(f.nameSets().length, 1, 'follow-up keeps original child label')
  for (const [caseName, options, extra] of [
    ['custom route', { builtin: false }, {}],
    ['side', { role: 'side' }, {}],
    ['rewind', { role: 'rewind' }, {}],
    ['auxiliary', {}, { purpose: 'title' }],
    ['sessionless', {}, { sessionId: undefined }],
  ]) {
    const g = fixture({ ...options, readStates: [readStateReceipt('turn', 'rev-1')] })
    const r = await g.run(extra)
    assert.ifError(r.error)
    assert.deepEqual([r.text, r.finish], ['result', 1], caseName)
    assert.equal(g.nameSets().length, 0, caseName)
  }
  const failed = fixture({ placement: placementFor(async () => ({ ok: false, detail: 'test' })) })
  assert.ifError((await failed.run()).error)
  assert.equal(failed.nameSets().length, 0, 'failed commit does not name')
  for (const [caseName, options] of [
    ['projection failure', { projectionFailure: true }],
    ['name RPC failure', { nameBehavior: 'fail' }],
  ]) {
    const g = fixture({ ...options, readStates: [readStateReceipt('turn', 'rev-1')] })
    const r = await g.run()
    assert.ifError(r.error)
    assert.deepEqual([r.text, r.finish], ['result', 1], caseName)
    assert.equal(g.readStateUpdates().length, 1, caseName + ' still updates read state')
  }
  await drainNames()
})
if (failed) process.exitCode = 1
