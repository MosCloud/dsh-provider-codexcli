/** S2: no real host, credentials, CLI or model. Run after npm run build. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import { projectChatRequest } from '../../lib/request-projection.js'
import { AgentActivityStore } from '../../lib/agent-activity-store.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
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
function fixture({ role = 'ordinary', status = 'ready', answer = 'final', mutate, store = true, builtin = true } = {}) {
  const calls = [], activity = [], chunks = [], commits = []
  let listener, reads = 0, session = {}, turn = 7, cwd = '/tmp', disabled = false
  const catalog = {
    current: () => ['ready', 'stale'].includes(status) ? [{ info: { id: model } }] : [],
    snapshot: () => ({ status, fresh: ['ready', 'empty', 'all-hidden'].includes(status), complete: ['ready', 'empty', 'all-hidden'].includes(status) }),
    resolve: (provider, id) => status === 'ready' && id === model ? { provider, id, name: id, reasoning: { efforts: [{ id: 'low', name: 'low' }], defaultEffort: 'low' } } : undefined,
    ensureFilled: async () => false, refresh: async () => { if (status === 'stale') status = 'ready' },
  }
  const server = {
    running: true, onNotification: fn => { listener = fn; return () => { } },
    async request(method, p) {
      calls.push({ method, p })
      if (method === 'thread/start') {
        if (mutate === 'session') session = {}
        if (mutate === 'surface') cwd = '/other'
        if (mutate === 'range') disabled = true
        if (mutate === 'catalog') status = 'partial'
        return threadStartResponse('thread', { ephemeral: p.ephemeral === true })
      }
      assert.equal(method, 'turn/start')
      if (mutate === 'replace-at-ack') session = {}
      if (mutate === 'advance-at-ack') turn++
      const frame = { threadId: 'thread', turnId: 'turn' }
      const emit = (kind, data) => listener(kind, { ...frame, ...data })
      const cmd = { type: 'commandExecution', id: 'step', command: 'echo ok', status: 'inProgress' }
      emit('item/started', { item: cmd })
      emit('item/completed', { item: { ...cmd, status: 'completed', exitCode: 0 } })
      emit('item/agentMessage/delta', { itemId: 'm', delta: 'result' })
      if (answer !== 'delta') emit('item/completed', { item: { type: 'agentMessage', id: 'm', text: answer === 'empty' ? '' : 'result', phase: 'final_answer' } })
      emit('turn/completed', { turn: { id: 'turn', status: 'completed', items: [] } })
      return { turn: { id: 'turn', status: 'inProgress', items: [] } }
    }
  }
  const runtime = {
    cwd: () => '/tmp', idleRecycleMs: () => 600000, maxThreads: () => 8, enabledModels: () => disabled ? ['another'] : [],
    sessionRole: () => { reads++; return role === 'missing' ? undefined : role }, sessionIdentity: () => session,
    sessionSurface: () => ({ mode: 'workspace-write', cwd }), sessionTurn: () => turn,
    onBindingChanged: (_, binding) => commits.push(binding.lastTurnId),
    activity: !store ? undefined : { startTurn: x => activity.push(['start', x]), step: x => activity.push(['step', x]), finishTurn: x => activity.push(['finish', x]) },
    ensureServer: async () => server, serverStopNotice: () => undefined
  }
  const adapter = new CodexChatAdapter({ provider: U, mode: 'chat', displayName: label, serviceTier: 'default', builtin }, () => server, catalog, runtime, 2000, { warn: () => { } })
  const run = async (extra = {}) => {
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
      }
    } catch (e) { error = e }
    return { error, text: chunks.filter(x => x.type === 'text-delta').map(x => x.text).join(''), finish: chunks.filter(x => x.type === 'finish').length, reads }
  }
  return { adapter, run, calls, activity, commits, catalog, runtime }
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
    assert.deepEqual(calls.map(x => x.method), ['thread/start', 'turn/start'])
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
if (failed) process.exitCode = 1
