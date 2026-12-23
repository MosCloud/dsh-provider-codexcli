/** Real catalog and policy resolver; no external account, model, or host. */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import Registry from '@deepseek-ai/dsh-typert-registry'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { ModelCatalog } from '../../lib/catalog.js'
import { speedTarget } from '../../lib/speed-target.js'
import { Speed, SpeedRemote } from '../../lib/speed.js'

const dir = mkdtempSync(join(tmpdir(), 'speed-'))
const host = new Context()
const S = 'default', F = 'priority', U = 'ultrafast'
const model = 'test', sessionId = 's'
const row = (...tiers) => ({
  model, displayName: model, hidden: false, serviceTiers: tiers.map(id => ({ id })),
  supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low',
})
// Both switches on, nine visible Fast-only models. No plan-name inference.
let rows = Array.from({ length: 9 }, (_, i) => ({ ...row(F), model: i ? 'other-' + i : model }))
let flags = {}, independent = true, enabled = [true, true], workspace = 'private-test-workspace'
let userId = 'private-test-user'
let onRead, broken, stale = false, listener, projectOff = false, threads = 0
const turns = [], features = []
const server = {
  running: true, accepting: true,
  onNotification(fn) { listener = fn; return () => {} },
  async request(method, p) {
    if (method === 'thread/start') {
      threads++
      return { thread: { id: 'existing' }, cwd: p.cwd, modelProvider: 'openai', serviceTier: F }
    }
    if (method === 'turn/start') {
      turns.push(p)
      const id = 'turn-' + turns.length
      const frame = { threadId: p.threadId, turnId: id }
      listener('item/completed', { ...frame, item: { type: 'agentMessage', id: 'answer', text: 'done', phase: 'final_answer' } })
      listener('turn/completed', { ...frame, turn: { id, status: 'completed', items: [] } })
      return { turn: { id, status: 'inProgress', items: [] } }
    }
    if (method === 'model/list') return { data: rows, nextCursor: null }
    if (method === 'account/read') {
      assert.equal(p.refreshToken, false)
      return { account: { type: 'chatgpt', planType: 'pro' }, userId, workspaceRouting: { chatgptAccountId: workspace } }
    }
    if (method === 'configRequirements/read') {
      assert.equal(p, null)
      return { requirements: { featureRequirements: flags }, supportsIndependentSpeedModes: independent }
    }
    assert.equal(method, 'experimentalFeature/list')
    features.push(p.threadId)
    onRead?.()
    const i = p.cursor ? 1 : 0
    return { data: [{ name: i ? 'ultrafast_mode' : 'fast_mode', enabled: enabled[i] && !(p.threadId && projectOff), defaultEnabled: true }],
      nextCursor: broken ? 'repeated' : i ? null : 'next' }
  },
}
const catalog = new ModelCatalog(() => server, () => stale ? 0 : 60000, {
  readContextWindows: async () => new Map(), onList: (s, g) => speed.onList(s, g),
})
const session = { id: sessionId, header: { createdAt: 1 } }
const agent = { id: sessionId, session, model: { current: () => ({ provider: 'codex-cli', model }) } }
const speed = new Speed(dir, catalog, () => ({ server, models: [], scopeEpoch: 0 }), () => undefined, () => model)
const request = (body = {}, kind = 'owner', signal = new AbortController().signal) => host.get('typertGateway').invoke({
  namespace: 'codexCliSpeed', method: body.selection ? 'save' : 'read', args: { request: body },
  peer: { id: 'test', ctx: host, principal: { kind }, signal, interactions: 'none', dispose: async () => {} },
})
const change = ({ context, revision }, selection, sid) => ({ context, revision, selection, ...(sid ? { sessionId: sid } : {}) })
try {
  await host.plugin(Registry)
  await host.plugin(RemoteAccess)
  await host.plugin(Gateway, {})
  host.provide('sessions', { get: id => id === sessionId ? session : undefined })
  host.provide('agents', { get: id => id === sessionId ? agent : undefined })
  await host.plugin({ apply(scope) { new SpeedRemote(scope, speed) } })
  await catalog.refresh()
  assert.equal(catalog.current().length, 9)
  // An idle child has no live Session. Its projection (not its original
  // header) is the authority for a later workspace-root/change.
  const cold = {
    source: 'prepared', cursor: 6, inheritedEventCount: 2,
    header: { id: 'idle', createdAt: 2, parentSession: sessionId, origin: 'subagent', cwd: '/old' },
    projections: { values: { workingDirectory: dir, subagent: { seq: 2, mode: 'continuable' },
      modelSelection: { next: { provider: 'codex-cli', model } } } },
  }
  const root = { source: 'live', header: { id: sessionId, createdAt: 1 },
    projections: { values: { subagentCatalog: [{ id: 'idle', mode: 'continuable', createdAt: 2 }] } } }
  const services = {
    agents: { get: id => id === sessionId ? agent : undefined },
    sessions: { get: id => id === sessionId ? session : undefined },
    remoteAccess: { allows: () => true }, subagents: { rootOf: () => agent },
    sessionQuery: { observeSession: id => ({ ...id === 'idle' ? cold : root, [Symbol.dispose]() {} }) },
  }
  const idleSpeed = new Speed(dir, catalog, () => ({ server, models: [], scopeEpoch: 0 }),
    (id, server, prepared) => {
      assert.equal(id, 'idle')
      assert.equal(prepared, true)
      return { threadId: 'actual-child', modelProvider: 'openai', cwd: dir }
    }, () => undefined)
  idleSpeed.onList(server, catalog.snapshot().snapshotGeneration)
  for (const [cwd, expected] of [[dir, [S, F]], ['/moved', [S]], [null, [S]]]) {
    cold.projections.values.workingDirectory = cwd
    const target = await speedTarget({ get: name => services[name] }, 'idle', () => {})
    const view = await idleSpeed.view(target.session, target.model, target.identity, target.check)
    assert.deepEqual(view.value.available, expected, 'idle child must use verified projected directory')
    if (cwd === dir) assert.equal(features.at(-1), 'actual-child')
  }
  console.log('PASS speed: unloaded child checks recorded workspace against the actual loaded thread')
  const first = await request()
  assert.deepEqual(first.available, [S, F])
  assert.equal(first.effective, S)
  assert(!JSON.stringify(first).includes('private-test'))
  assert.equal((await request(change(first, U))).status, 'invalid')
  await assert.rejects(request(change(first, F), 'member'))
  assert.equal((await request(change(first, F))).status, 'applied')
  assert.equal((await request(change(first, F))).status, 'conflict')
  const follow = await request({ sessionId })
  assert.equal(follow.effective, F)
  assert.equal(follow.selection, 'follow')
  await assert.rejects(request(change(follow, F, sessionId), 'member'))
  assert.equal((await request(change({ ...follow, context: first.context }, S, sessionId))).status, 'refresh')
  const ctl = new AbortController()
  onRead = () => ctl.abort()
  await assert.rejects(request(change(follow, F, sessionId), 'owner', ctl.signal))
  onRead = undefined
  assert.equal((await request(change(follow, S, sessionId))).status, 'applied')
  assert.equal((await request({ sessionId })).effective, S)
  assert.equal((await request()).effective, F)
  const file = join(dir, 'codex-cli-speed.json')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert(!readFileSync(file, 'utf8').includes('private-test'))
  // Use the production resolver from the real adapter, not a preselected tier stub.
  const adapter = new CodexChatAdapter({ provider: 'codex-cli', mode: 'chat', builtin: true, serviceTier: S },
    () => server, catalog, {
      sessionRole: () => 'ordinary', sessionIdentity: () => session, sessionTurn: () => 1,
      sessionSurface: () => ({ mode: 'read-only', cwd: dir }), cwd: () => dir,
      maxThreads: () => 8, idleRecycleMs: () => 60000, enabledModels: () => [],
      speed: () => speed, ensureServer: async () => server, serverStopNotice: () => undefined,
    }, 2000, { warn() {} })
  const messages = []
  async function send(expected, paid = expected !== S) {
    const n = turns.length, before = features.length
    messages.push({ role: 'user', content: [{ type: 'text', text: 'next-' + n }] })
    let answer = ''
    for await (const chunk of adapter.stream({ model, sessionId, messages })) {
      if (chunk.type === 'text-delta') answer += chunk.text
    }
    assert.equal(answer, 'done')
    messages.push({ role: 'assistant', content: [{ type: 'text', text: answer }] })
    assert.equal(turns.length, n + 1)
    assert.equal(threads, 1)
    assert.equal(turns[n].threadId, 'existing')
    assert.equal(turns[n].serviceTierForTurn, expected)
    assert(!Object.hasOwn(turns[n], 'serviceTier'))
    assert.deepEqual(features.slice(before), paid ? ['existing', 'existing'] : [])
  }
  const set = async selection => {
    const result = await request(change(await request({ sessionId }), selection, sessionId))
    assert.equal(result.status, 'applied')
  }
  await send(S)
  await set('follow')
  await send(F)
  projectOff = true
  await send(S, true)
  projectOff = false
  broken = true
  const fallback = await request({ sessionId })
  assert.equal(fallback.selection, 'follow')
  assert.equal(fallback.status, 'unknown')
  assert.equal(fallback.notice, 'unavailable')
  assert.equal(fallback.effective, S)
  assert.equal(fallback.wantsAcceleration, true)
  await set(S)
  assert.equal((await request({ sessionId })).wantsAcceleration, false)
  broken = false
  await send(S)
  rows = [row(F, U)]
  await catalog.refresh()
  await set(U)
  await send(U)
  await set('follow')
  await send(F)
  // Withdraw the proof synchronously after feature reads but before dispatch.
  const frozen = speed.capture(session)
  const resolve = await speed.prepare(frozen, server, model, { threadId: 'existing', modelProvider: 'openai', cwd: dir }, dir)
  speed.invalidate()
  assert.equal(resolve(), S)
  await catalog.refresh()
  const beforeSwitch = await request({ sessionId })
  workspace = 'changed'
  assert.notEqual((await request(change(beforeSwitch, F, sessionId))).status, 'applied')
  assert.equal((await request({ sessionId })).effective, S)
  await send(S, true)
  // A response can be lost after publication. Do not retry or report success.
  const commit = speed.store.commit.bind(speed.store)
  speed.store.commit = async (...args) => {
    assert.equal(await commit(...args), true)
    throw new Error('missing acknowledgement')
  }
  const recovery = await request({ sessionId })
  assert.equal((await request(change(recovery, S, sessionId))).status, 'reread-required')
  speed.store.commit = commit
  const reread = await request({ sessionId })
  assert.equal(reread.selection, S)
  assert.equal(reread.revision, recovery.revision + 1)
  await send(S)
  const separateDir = mkdtempSync(join(dir, 'other-'))
  // Store a paid choice before checking that another profile cannot inherit it.
  await set(F)
  assert.equal(speed.capture(session).pref.tier, F)
  assert.equal(new Speed(separateDir, catalog, () => undefined, () => undefined, () => model).capture(session), undefined)
  const otherProvider = await speed.prepare(speed.capture(session), server, model,
    { threadId: 'existing', modelProvider: 'custom', cwd: dir }, dir)
  assert.equal(otherProvider(), S)
  // Same catalog, same workspace, different actor. Never borrow paid intent.
  userId = 'other'
  await catalog.refresh()
  const switched = await request({ sessionId })
  assert.equal(switched.selection, null)
  assert.deepEqual(switched.available, [S, F, U])
  await send(S, true)
  userId = 'private-test-user'
  await catalog.refresh()
  await send(F)
  userId = undefined
  await catalog.refresh()
  assert.equal((await request({ sessionId })).status, 'unknown')
  await set(S)
  await send(S)
  userId = 'private-test-user'
  await catalog.refresh()
  console.log('PASS speed: single thread, explicit Standard, both accelerators, project veto, late invalidation, separate profile')
  console.log('PASS speed: lost acknowledgement, account and provider isolation, reset under missing identity')
  assert.equal((await request()).effective, S)
  for (const [tiers, policy, separate, switches, expected] of [
    [[], {}, true, [true, true], [S]], [[F, U], {}, true, [true, true], [S, F, U]],
    [[F, U], {fast_mode: false}, true, [true, true], [S, U]],
    [[F, U], {fast_mode: false}, undefined, [true, true], [S]],
    [[F, U], {ultrafast_mode: false}, true, [true, true], [S, F]],
    [[F, U], {}, true, [false, true], [S, U]], [[F, U], {}, true, [true, false], [S, F]],
    [['fast', 'UltraFast'], {}, true, [true, true], [S]],
  ]) {
    rows = [row(...tiers)]; flags = policy; independent = separate; enabled = switches
    await catalog.refresh()
    assert.deepEqual((await request()).available, expected)
  }
  rows = [row(F), row(U)]
  await catalog.refresh()
  assert(catalog.snapshot().complete)
  assert.deepEqual((await request()).available, [S])
  rows = [row(F, U)]
  await catalog.refresh()
  broken = true
  assert.deepEqual((await request()).available, [S])
  broken = false
  stale = true
  assert.deepEqual((await request()).available, [S])
  console.log('PASS speed: catalog intersections, pagination, Owner Gateway, CAS, disconnect, defaults and session override')
} finally {
  await host.fiber.dispose()
  rmSync(dir, { recursive: true, force: true })
}
