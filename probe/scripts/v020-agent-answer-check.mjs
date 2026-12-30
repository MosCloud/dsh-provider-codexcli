#!/usr/bin/env node
// S2: agent turns choose one final answer; chat streaming stays unchanged.
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { threadResumeResponse, threadStartResponse } from '../../scripts/lib/codex-fixtures.mjs'
import { validateNotification } from '../../scripts/lib/codex-schema.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
if (statSync(join(root, 'src/adapter.ts')).mtimeMs > statSync(join(root, 'lib/adapter.js')).mtimeMs) {
  console.log('FAIL  lib/adapter.js is older than src/adapter.ts — run the build first')
  process.exit(1)
}
const { CodexChatAdapter } = await import('../../lib/adapter.js')
const { AgentAnswerCollector } = await import('../../lib/agent-answer.js')
const { AgentActivityStore } = await import('../../lib/agent-activity-store.js')
const { assistantDigest } = await import('../../lib/bindings.js')
const { BindingStore } = await import('../../lib/binding-store.js')
const { SessionCoordinator } = await import('../../lib/session-coordinator.js')
const { PlacementManager } = await import('../../lib/placement-manager.js')

let failed = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failed += 1
}

class ScenarioServer {
  constructor(plan) {
    this.plan = plan
    this.running = true
    this.requests = []
    this.handlers = new Set()
    this.completedAt = undefined
    this.turns = 0
    this.latestTurnId = undefined
    this.schemaErrors = 0
  }
  onNotification(handler) {
    const checked = (method, params) => {
      const invalid = validateNotification(method, params)
      if (invalid.length > 0) {
        this.schemaErrors += 1
        failed += 1
        console.log(`FAIL  schema-invalid notification ${method}: ${invalid.join('; ')}`)
      }
      handler(method, params)
    }
    this.handlers.add(checked)
    return () => { this.handlers.delete(checked) }
  }
  emit(method, params) {
    if (method === 'turn/completed') this.completedAt = Date.now()
    for (const handler of [...this.handlers]) handler(method, params)
  }
  async stop() { this.running = false }
  async request(method, params) {
    this.requests.push({ method, params })
    if (method === 'thread/start') return threadStartResponse(`thread-${this.requests.length}`, { ephemeral: params.ephemeral === true })
    if (method === 'thread/resume') return threadResumeResponse(params.threadId)
    if (method === 'thread/turns/list') {
      return {
        data: this.latestTurnId === undefined ? [] : [{ id: this.latestTurnId, status: 'completed' }],
        nextCursor: null,
      }
    }
    if (method === 'turn/start') {
      this.turns += 1
      const turnId = `turn-${this.turns}`
      const events = this.plan({ threadId: params.threadId, turnId }) ?? []
      let elapsed = 0
      for (const event of events) {
        elapsed += event.delayMs ?? 0
        setTimeout(() => this.emit(event.method, event.params), elapsed)
      }
      return { turn: { id: turnId, status: 'inProgress', items: [] } }
    }
    throw new Error(`unexpected fake request ${method}`)
  }
}

const msg = (id, text, phase) => ({ type: 'agentMessage', id, text, phase })
const command = id => ({
  type: 'commandExecution', id, command: 'echo ok', cwd: '/tmp', status: 'completed', source: 'agent',
  commandActions: [{ type: 'unknown', command: 'echo ok' }], aggregatedOutput: 'ok', exitCode: 0,
  durationMs: 1, pluginId: null, scriptPath: null, processId: null,
})
const delta = (t, id, text) => ({
  method: 'item/agentMessage/delta', params: { threadId: t.threadId, turnId: t.turnId, itemId: id, delta: text },
})
const completed = (t, item) => ({
  method: 'item/completed', params: { threadId: t.threadId, turnId: t.turnId, completedAtMs: Date.now(), item },
})
const started = (t, item) => ({
  method: 'item/started', params: { threadId: t.threadId, turnId: t.turnId, startedAtMs: Date.now(), item },
})
const usage = t => ({
  method: 'thread/tokenUsage/updated',
  params: {
    threadId: t.threadId, turnId: t.turnId,
    tokenUsage: {
      last: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 15 },
      total: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 15 },
      modelContextWindow: 1000,
    },
  },
})
const done = (t, status = 'completed') => ({
  method: 'turn/completed',
  params: {
    threadId: t.threadId,
    turn: status === 'completed'
      ? { id: t.turnId, status, items: [] }
      : status === 'interrupted'
        ? { id: t.turnId, status, items: [] }
        : { id: t.turnId, status, error: { message: 'boom' }, items: [] },
  },
})
// Schema-complete terminal frame for B8 item snapshots and itemsView classes.
const turnCompleted = (t, items, itemsView = 'full', status = 'completed') => ({
  method: 'turn/completed',
  params: {
    threadId: t.threadId,
    turn: {
      id: t.turnId, status, items, itemsView, error: null, clientTurnId: null, rootTurnId: null,
      startedAt: null, completedAt: null, durationMs: null,
    },
  },
})
const deliveredShape = events => events
  .filter(e => ['block-start', 'text-delta', 'block-end', 'finish'].includes(e.type))
  .map(e => e.type)
const noAnswerEvents = events => deliveredShape(events).length === 0

function adapterFor(server, mode, hooks = {}) {
  const runtime = {
    cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => [],
    sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }), sessionRole: () => mode === 'agent' ? 'subagent' : 'ordinary',
    ensureServer: async () => server, serverStopNotice: () => undefined,
    ...hooks,
  }
  return new CodexChatAdapter(
    { provider: mode === 'agent' ? 'codex-cli-agent' : 'codex-cli-chat', displayName: 'probe', serviceTier: 'default', mode },
    () => server, {}, runtime, 2_000, { warn: () => {} },
  )
}

function unifiedAdapterFor(server, role) {
  const info = { provider: 'codex-cli', id: 'gpt-6.3-astra', name: 'Test', reasoning: { efforts: [{ id: 'low' }] } }
  const catalog = {
    current: () => [{ info }],
    resolve: () => info,
    snapshot: () => ({ instanceId: 'fake', sourceEpoch: 1, status: 'ready', fresh: true, complete: true }),
  }
  const runtime = {
    cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => [],
    sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }), sessionRole: () => role,
    ensureServer: async () => server, serverStopNotice: () => undefined,
  }
  return new CodexChatAdapter(
    { provider: 'codex-cli', builtin: true, displayName: 'probe', serviceTier: 'default', mode: 'chat' },
    () => server, catalog, runtime, 2_000, { warn: () => {} },
  )
}

async function run(plan, mode = 'agent', hooks = {}, options = {}) {
  const server = options.server ?? new ScenarioServer(plan)
  const adapter = options.adapter ?? adapterFor(server, mode, hooks)
  const sessionId = options.sessionId ?? 'child-session'
  const messages = options.messages ?? [{ role: 'user', content: [{ type: 'text', text: 'go' }] }]
  server.completedAt = undefined
  const events = []
  let text = ''
  let replayState
  let usageChunk
  let reason
  let error
  try {
    for await (const chunk of adapter.stream({
      model: 'gpt-6.3-astra', reasoningEffort: 'low', sessionId, messages,
    })) {
      events.push({ type: chunk.type, at: Date.now(), afterTerminal: server.completedAt !== undefined })
      if (chunk.type === 'text-delta') text += chunk.text
      if (chunk.type === 'usage') usageChunk = chunk.usage
      if (chunk.type === 'finish') { reason = chunk.reason; replayState = chunk.replayState }
    }
  } catch (caught) { error = caught }
  return { server, adapter, events, text, usageChunk, replayState, reason, error, bindings: adapter.exportBindings() }
}

// Pure collector boundary cases.
{
  const c = new AgentAnswerCollector()
  c.noteDelta('a', 'par')
  c.noteDelta('a', 'tial')
  c.noteCompleted('a', '', 'partial_answer')
  c.noteCompleted('b', 'final', 'final_answer')
  c.noteCompleted('b', 'duplicate-ignored', 'commentary')
  check(c.selectFinalAnswer() === 'final', 'collector prefers explicit final_answer and ignores duplicate completion')
  const legacy = new AgentAnswerCollector()
  legacy.noteCompleted('x', 'legacy', undefined)
  check(legacy.selectFinalAnswer() === 'legacy', 'collector accepts single phase-null completed message')
  const onlyCommentary = new AgentAnswerCollector()
  onlyCommentary.noteDelta('c', 'progress')
  onlyCommentary.noteCompleted('c', 'progress', 'commentary')
  check(onlyCommentary.selectFinalAnswer() === undefined, 'collector refuses commentary-only turn')
  const deltasForFinal = new AgentAnswerCollector()
  deltasForFinal.noteDelta('a', '1')
  deltasForFinal.noteDelta('b', 'X')
  deltasForFinal.noteDelta('a', '2')
  deltasForFinal.noteCompleted('a', '', 'final_answer')
  deltasForFinal.noteCompleted('b', 'later partial', 'partial_answer')
  check(deltasForFinal.selectFinalAnswer() === '12', 'empty completed final falls back to that itemId delta aggregate and outranks a later partial')
  const snapshotWins = new AgentAnswerCollector()
  snapshotWins.noteDelta('a', '1')
  snapshotWins.noteDelta('b', 'X')
  snapshotWins.noteDelta('a', '2')
  snapshotWins.noteCompleted('a', 'snapshot', 'final_answer')
  snapshotWins.noteCompleted('b', 'later partial', 'partial_answer')
  check(snapshotWins.selectFinalAnswer() === 'snapshot', 'completed snapshot outranks buffered deltas for the same itemId')
}

// 1. Mixed phases + command item + usage: final text only and no early answer.
{
  const r = await run(t => [
    delta(t, 'm1', 'working...'), delta(t, 'm2', 'draft...'),
    completed(t, command('cmd-1')),
    completed(t, msg('m1', 'working...', 'commentary')),
    completed(t, msg('m2', 'draft...', 'partial_answer')),
    delta(t, 'm3', 'FINAL'),
    completed(t, msg('m3', 'FINAL', 'final_answer')),
    usage(t), done(t),
  ])
  const firstBlock = r.events.find(e => e.type === 'block-start')
  const firstText = r.events.find(e => e.type === 'text-delta')
  check(r.error === undefined && r.text === 'FINAL' && r.reason?.kind === 'stop', 'mixed commentary/partial/final delivers only final answer', JSON.stringify({ text: r.text, error: r.error?.message, reason: r.reason }))
  check(r.usageChunk?.outputTokens === 5 && firstBlock?.afterTerminal === true && firstText?.afterTerminal === true, 'agent waits for terminal completion before emitting block/text; usage preserved', JSON.stringify({ firstBlock, firstText, usage: r.usageChunk }))
}

// 2. partial-only fallback after a successful completed turn.
{
  const r = await run(t => [completed(t, msg('p1', 'PARTIAL_ONLY', 'partial_answer')), done(t)])
  check(r.error === undefined && r.text === 'PARTIAL_ONLY' && r.reason?.kind === 'stop', 'partial-only completed turn is accepted as compatibility fallback')
}

// 3. Interleaved item deltas + no-delta completed + duplicate completion.
{
  const r = await run(t => [
    delta(t, 'b', 'B'), delta(t, 'a', 'A'), completed(t, msg('a', 'A', 'final_answer')),
    delta(t, 'a', 'LATE'), completed(t, msg('b', 'B', 'final_answer')),
    completed(t, msg('b', 'B2', 'commentary')), done(t),
  ])
  check(r.error === undefined && r.text === 'B' && r.events.filter(e => e.type === 'text-delta').length === 1, 'interleaved itemId aggregation and duplicate completion do not concatenate or duplicate', JSON.stringify({ text: r.text, deltas: r.events.filter(e => e.type === 'text-delta').length }))
}

// 4. phase:null legacy single completed message.
{
  const r = await run(t => [completed(t, msg('legacy', 'LEGACY', null)), done(t)])
  check(r.error === undefined && r.text === 'LEGACY', 'phase:null completed message remains compatible')
}

// 5. commentary only: explicit error, no binding commit callback.
{
  let commits = 0
  const r = await run(t => [delta(t, 'c', 'thinking'), completed(t, msg('c', 'thinking', 'commentary')), done(t)], 'agent', { onBindingChanged: () => { commits += 1 } })
  check(r.error?.code === 'EMPTY_RESPONSE' && r.events.every(e => e.type !== 'text-delta' && e.type !== 'finish') && commits === 0, 'commentary-only is a diagnostic error and never commits an answer', JSON.stringify({ code: r.error?.code, commits }))
}

// 6. failed / interrupted / transport closed / late final: never fabricate success.
for (const [label, plan] of [
  ['failed', t => [completed(t, msg('f', 'looks-final', 'final_answer')), done(t, 'failed')]],
  ['interrupted', t => [completed(t, msg('i', 'looks-final', 'final_answer')), done(t, 'interrupted')]],
  ['transport-closed', t => [completed(t, msg('x', 'looks-final', 'final_answer')), { method: 'transport/closed', params: { reason: 'gone' } }]],
  ['late-final', t => [done(t), { ...completed(t, msg('z', 'LATE_FINAL', 'final_answer')), delayMs: 20 }]],
]) {
  const r = await run(plan)
  check(r.error !== undefined && r.reason === undefined && r.text === '', `${label} never fabricates a successful answer`, `${r.error?.code ?? 'no error'}`)
}

// 6b. Agent activity sink observes normalized command/file lifecycle only in agent mode.
{
  const seen = { starts: [], steps: [], finishes: [] }
  const sink = {
    startTurn: input => { seen.starts.push(input) },
    step: input => { seen.steps.push(input) },
    finishTurn: input => { seen.finishes.push(input) },
  }
  const runningCommand = { ...command('cmd-a'), status: 'inProgress', aggregatedOutput: null, exitCode: null, durationMs: null }
  const doneCommand = { ...command('cmd-a'), status: 'completed',
    commandActions: [{ type: 'read', command: runningCommand.command, name: 'answer.ts', path: '/private/answer.ts' }] }
  const runningFile = { type: 'fileChange', id: 'file-a', changes: [{ path: '/x', kind: { type: 'add' }, diff: '+x' }], status: 'inProgress' }
  const doneFile = { ...runningFile, status: 'completed' }
  const r = await run(t => [
    started(t, runningCommand), completed(t, doneCommand), started(t, runningFile), completed(t, doneFile),
    completed(t, msg('m', 'ACTIVITY_OK', 'final_answer')), done(t),
  ], 'agent', { sessionTurn: () => 2, activity: sink })
  check(r.error === undefined && r.text === 'ACTIVITY_OK' && seen.starts.length === 1 && seen.starts[0].turn === 2
    && seen.steps.length === 4 && seen.steps[0].step.kind === 'command' && seen.steps[0].step.label === '@1:command'
    && seen.steps[1].step.label === '@1:read:answer.ts'
    && seen.steps[2].step.kind === 'fileChange' && seen.steps[2].step.label === '1 file changed'
    && seen.finishes.length === 1 && seen.finishes[0].state === 'completed',
  'agent reports normalized command/file activity and completed turn to sink', JSON.stringify({ seen, text: r.text }))
  check(r.replayState?.response?.codexHasSteps === true && !JSON.stringify(r.bindings).includes('codexHasSteps'),
    'activity is signalled only in response metadata, not the binding')
  const chatSeen = []
  const chatSink = { startTurn: x => chatSeen.push(x), step: x => chatSeen.push(x), finishTurn: x => chatSeen.push(x) }
  const empty = await run(t => [completed(t, msg('m', 'CHAT', 'final_answer')), done(t)], 'chat', { sessionTurn: () => 1, activity: chatSink })
  check(empty.replayState?.response && !('codexHasSteps' in empty.replayState.response), 'no marker without steps')
  check(chatSeen.length === 2 && chatSeen[0].turn === 1 && chatSeen[1].state === 'completed',
    'ordinary turns start and close activity even without steps')
  // A completion-only burst must finish even while the first storage write is held.
  {
    let release
    const gate = new Promise(resolve => { release = resolve })
    const store = new AgentActivityStore({ table: () => ({ entries: () => [], put: () => gate }) })
    const burst = t => [completed(t, doneCommand), completed(t, msg('m', 'BURST', 'final_answer')), done(t)]
    const delayed = {
      startTurn(input) { void store.startTurn(input) },
      step(input) { void store.applyStep(input) },
      finishTurn(input) { void store.finishTurn(input) },
    }
    const result = await run(burst, 'chat', { sessionTurn: () => 1, activity: delayed })
    const pending = store.readTurn('child-session', 1).turns.length === 0
    release()
    await store.flush()
    check(pending && result.text === 'BURST' && result.replayState?.response?.codexHasSteps === true
      && store.readTurn('child-session', 1).turns[0]?.steps.length === 1,
      'finish marks a normalized step before storage publishes, without awaiting the write')
    const unavailable = await run(burst, 'chat', { sessionTurn: () => 1,
      activity: { startTurn() {}, step: () => false, finishTurn() {} } })
    check(unavailable.text === 'BURST' && !('codexHasSteps' in unavailable.replayState.response),
      'unavailable sink declines the step without adding an empty disclosure')
  }
  const throwing = { startTurn() { throw new Error('sink start') }, step() { throw new Error('sink step') }, finishTurn() { throw new Error('sink finish') } }
  const resilient = await run(t => [
    started(t, runningCommand), completed(t, doneCommand), completed(t, msg('m', 'STILL_OK', 'final_answer')), done(t),
  ], 'agent', { sessionTurn: () => 1, activity: throwing })
  check(resilient.error === undefined && !resilient.replayState?.response?.codexHasSteps && resilient.text === 'STILL_OK' && resilient.reason?.kind === 'stop',
    'throwing activity sink never changes the delivered answer or finish')
  {
    // Real AgentActivityStore: start put succeeds, step batch put rejects asynchronously, finish succeeds.
    let putCalls = 0; let failedPuts = 0; const tableRows = new Map()
    const failingDomain = { table: () => ({ entries: () => tableRows.entries(), put: async (k, v) => { putCalls += 1; await new Promise(r => setTimeout(r, 3)); if (putCalls === 2) { failedPuts += 1; throw new Error('async step batch disk unavailable') } tableRows.set(k, v) } }) }
    const realStore = new AgentActivityStore(failingDomain)
    const asyncFailingSink = { startTurn: i => { void realStore.startTurn(i).catch(() => {}) }, step: i => { void realStore.applyStep(i).catch(() => {}) }, finishTurn: i => { void realStore.finishTurn(i).catch(() => {}) } }
    const plan = t => [started(t, runningCommand), completed(t, doneCommand), completed(t, msg('m', 'ASYNC_FAIL_SINK_OK', 'final_answer')), done(t)]
    const withFailed = await run(plan, 'agent', { sessionTurn: () => 1, activity: asyncFailingSink })
    const withoutSummary = await run(plan, 'agent', { sessionTurn: () => 1 })
    await realStore.flush()
    const turns = realStore.readSession('child-session').turns
    const finishes = withFailed.events.filter(e => e.type === 'finish')
    check(withFailed.error === undefined && withFailed.text === 'ASYNC_FAIL_SINK_OK' && withFailed.reason?.kind === 'stop' && finishes.length === 1
      && withoutSummary.error === undefined && withFailed.text === withoutSummary.text && withFailed.reason?.kind === withoutSummary.reason?.kind
      && withFailed.bindings['child-session']?.lastAnswerDigest === withoutSummary.bindings['child-session']?.lastAnswerDigest && withFailed.bindings['child-session']?.threadId === withoutSummary.bindings['child-session']?.threadId
      && failedPuts === 1 && putCalls === 3 && turns.length === 1 && turns[0].state === 'completed' && turns[0].steps.length === 0,
    'real activity store start-ok / step-batch async failure / finish-ok: one rejected put, empty steps, completed turn; delivered answer, unique stop finish and binding digest equal disabled summaries', JSON.stringify({ withFailed: { text: withFailed.text, reason: withFailed.reason, finishes: finishes.length, binding: withFailed.bindings['child-session'] }, without: { text: withoutSummary.text, binding: withoutSummary.bindings['child-session'] }, failedPuts, putCalls, turns }))
  }
  const failedActivity = { starts: [], steps: [], finishes: [] }
  const failedSink = {
    startTurn: x => failedActivity.starts.push(x),
    step: x => failedActivity.steps.push(x),
    finishTurn: x => failedActivity.finishes.push(x),
  }
  const noFinal = await run(t => [
    completed(t, msg('c', 'progress', 'commentary')), done(t),
  ], 'agent', { sessionTurn: () => 3, activity: failedSink })
  check(noFinal.error?.code === 'EMPTY_RESPONSE' && failedActivity.finishes.length === 1
    && failedActivity.finishes[0].state === 'failed',
  'activity is not marked completed when final answer validation fails', JSON.stringify(failedActivity.finishes))
  const anchorFailure = { starts: [], steps: [], finishes: [] }
  const noisySink = {
    startTurn: x => anchorFailure.starts.push(x),
    step: x => anchorFailure.steps.push(x),
    finishTurn: x => anchorFailure.finishes.push(x),
  }
  const anchorBroken = await run(t => [
    completed(t, msg('m', 'ANCHOR_STILL_OK', 'final_answer')), done(t),
  ], 'agent', { sessionTurn: () => { throw new Error('projection unavailable') }, activity: noisySink })
  check(anchorBroken.error === undefined && anchorBroken.text === 'ANCHOR_STILL_OK'
    && anchorFailure.starts.length === 0 && anchorFailure.steps.length === 0,
  'throwing sessionTurn is isolated and never affects the answer')
  check(seen.finishes[0]?.codexThreadId === 'thread-1' && seen.finishes[0]?.codexTurnId === 'turn-1',
    'activity events carry the matching Codex thread/turn identity')
}

// 7. In-band retrying error does not end the turn early.
{
  const r = await run(t => [
    { method: 'error', params: { threadId: t.threadId, turnId: t.turnId, willRetry: true, error: { message: 'reconnect' } } },
    completed(t, msg('r', 'RECOVERED', 'final_answer')), done(t),
  ])
  check(r.error === undefined && r.text === 'RECOVERED' && r.reason?.kind === 'stop', 'willRetry:true keeps waiting for terminal completion')
}

// S2: failure notices are actionable and never expose raw protocol payloads.
{
  const RAW = 'RAW_MSG_SENTINEL_4f2a'
  const DETAIL = 'DETAIL_SENTINEL_9c7e'
  const HINT = 'The previous turn may have made changes. Check them before retrying.'
  const payload = info => ({ message: RAW, codexErrorInfo: info, additionalDetails: DETAIL })
  const cases = [
    { info: 'unauthorized', hint: '身份验证失败，请用 codex login status 检查本机登录状态' },
    { info: 'rateLimitExceeded', hint: '请求受到限流，请稍后再试' },
  ]
  for (const role of ['ordinary', 'subagent']) {
    for (const c of cases) {
      for (const shape of ['failed-turn', 'error-notice']) {
        const plan = shape === 'failed-turn'
          ? t => [{
            method: 'turn/completed',
            params: { threadId: t.threadId, turn: { id: t.turnId, status: 'failed', error: payload(c.info), items: [] } },
          }]
          : t => [{
            method: 'error',
            params: { threadId: t.threadId, turnId: t.turnId, willRetry: false, error: payload(c.info) },
          }]
        const server = new ScenarioServer(plan)
        const result = await run(plan, 'chat', {}, { server, adapter: unifiedAdapterFor(server, role), sessionId: 's2-session' })
        const message = String(result.error?.message ?? '')
        const expectedCode = shape === 'failed-turn' ? 'SERVER' : 'TRANSPORT'
        check(result.server.requests.filter(request => request.method === 'turn/start').length === 1
          && noAnswerEvents(result.events) && result.text === '' && result.reason === undefined
          && result.error?.code === expectedCode
          && message.includes(c.hint)
          && (shape !== 'failed-turn' || message.includes('turn failed'))
          && message.split(HINT).length - 1 === 1
          && !message.includes(RAW) && !message.includes(DETAIL)
          && result.server.schemaErrors === 0,
        `S2 ${role}/${shape}/${c.info}: one dispatch, ${expectedCode}, actionable hint once, no raw payload`,
        JSON.stringify({ code: result.error?.code, message }))
      }
    }
  }
  const unknownPlan = t => [{
    method: 'turn/completed',
    params: { threadId: t.threadId, turn: { id: t.turnId, status: 'failed', error: payload('other'), items: [] } },
  }]
  const server = new ScenarioServer(unknownPlan)
  const unknown = await run(unknownPlan, 'chat', {}, { server, adapter: unifiedAdapterFor(server, 'ordinary'), sessionId: 's2-session' })
  const message = String(unknown.error?.message ?? '')
  check(unknown.error?.code === 'SERVER' && message.includes('turn failed')
    && !message.includes('身份验证失败') && !message.includes('请求受到限流')
    && !message.includes(RAW) && !message.includes(DETAIL)
    && unknown.server.schemaErrors === 0 && noAnswerEvents(unknown.events),
  'S2 unknown error type: generic diagnostic, no false auth/rate-limit inference, no raw payload',
  JSON.stringify({ code: unknown.error?.code, message }))

  // Objects are not protocol strings: an unknown object shape must stay generic
  // and must not smuggle arbitrary keys or HTTP status into the hint.
  for (const info of [{ unauthorized: { httpStatusCode: 401 } }, { futureVariant: { httpStatusCode: 503 } }]) {
    const objectPlan = t => [{
      method: 'turn/completed',
      params: { threadId: t.threadId, turn: { id: t.turnId, status: 'failed', error: payload(info), items: [] } },
    }]
    const objectServer = new ScenarioServer(objectPlan)
    const r = await run(objectPlan, 'chat', {}, { server: objectServer, adapter: unifiedAdapterFor(objectServer, 'ordinary'), sessionId: 's2-session' })
    const text = String(r.error?.message ?? '')
    check(r.error?.code === 'SERVER' && text.includes('请求失败，请检查 Codex CLI 状态后重试')
      && !text.includes('身份验证失败') && !text.includes('请求受到限流')
      && !text.includes('HTTP 401') && !text.includes('HTTP 503')
      && !text.includes(RAW) && !text.includes(DETAIL) && objectServer.schemaErrors === 0,
    `S2 unknown codexErrorInfo object ${JSON.stringify(info)} stays generic without raw data`,
    JSON.stringify({ message: text }))
  }
  // A known HTTP-carrying object variant keeps only its validated numeric status.
  const httpPlan = t => [{
    method: 'turn/completed',
    params: { threadId: t.threadId, turn: { id: t.turnId, status: 'failed', error: payload({ httpConnectionFailed: { httpStatusCode: 503 } }), items: [] } },
  }]
  const httpServer = new ScenarioServer(httpPlan)
  const http = await run(httpPlan, 'chat', {}, { server: httpServer, adapter: unifiedAdapterFor(httpServer, 'ordinary'), sessionId: 's2-session' })
  check(String(http.error?.message ?? '').includes('请求失败（HTTP 503），请检查 Codex CLI 状态后重试')
    && !String(http.error?.message ?? '').includes(RAW),
  'S2 known HTTP error object keeps its numeric status with a bounded hint', JSON.stringify({ message: http.error?.message }))
}

// 8. Signed 17B: Work buffers uncertain content and publishes selected text after terminal completion.
{
  const r = await run(t => [
    { ...delta(t, 'm', 'ok'), delayMs: 10 },
    { ...done(t), delayMs: 60 },
  ], 'chat')
  const firstText = r.events.find(e => e.type === 'text-delta')
  check(r.error === undefined && r.text === 'ok' && firstText !== undefined && firstText.afterTerminal === true, 'Work 17B publishes selected text only after terminal completion', JSON.stringify({ firstText, error: r.error?.message, reason: r.reason, events: r.events }))
}

// 9. Signed 17B Work: commentary is buffered and only completed final body is published after terminal.
{
  const r = await run(t => [
    started(t, msg('progress', 'thinking out loud', 'commentary')),
    { ...delta(t, 'progress', 'thinking out loud') },
    completed(t, msg('progress', 'thinking out loud', 'commentary')),
    started(t, msg('answer', 'An', 'final_answer')),
    delta(t, 'answer', 'An'), completed(t, msg('answer', 'Answer.', 'final_answer')), done(t),
  ], 'chat')
  const deltas = r.events.filter(e => e.type === 'text-delta')
  const bodyEvents = r.events.filter(e => ['block-start', 'text-delta', 'block-end', 'finish'].includes(e.type)).map(e => e.type)
  check(r.error === undefined && r.text === 'Answer.' && deltas.length === 1 && deltas[0].afterTerminal === true && !r.text.includes('thinking') && JSON.stringify(bodyEvents) === JSON.stringify(['block-start', 'text-delta', 'block-end', 'finish']),
    'Work 17B buffers commentary, ignores truncated delta prefix and publishes authoritative body with exactly one block-start/delta/block-end/finish', JSON.stringify({ text: r.text, deltas, bodyEvents, error: r.error?.message }))
}
// 10. Work explicit empty completion is authoritative and produces no successful answer.
{
  const r = await run(t => [
    started(t, msg('e', 'draft', 'final_answer')), delta(t, 'e', 'draft'), completed(t, msg('e', '', 'final_answer')), done(t),
  ], 'chat')
  check(r.error?.code === 'EMPTY_RESPONSE' && r.text === '', 'Work explicit empty completed snapshot does not revive delta as a successful answer', JSON.stringify({ error: r.error, code: r.errorCode, text: r.text, reason: r.reason }))
}
// 11. Work multiple final items pick the last explicit final; different-turn frames are ignored.
{
  const r = await run(t => [
    started(t, msg('first', 'first body', 'final_answer')), completed(t, msg('first', 'first body', 'final_answer')),
    started(t, msg('second', 'second body', 'final_answer')), completed(t, msg('second', 'second body', 'final_answer')),
    completed({ threadId: t.threadId, turnId: 'foreign-turn' }, msg('foreign', 'foreign body', 'final_answer')),
    done(t),
  ], 'chat')
  check(r.error === undefined && r.text === 'second body' && !r.text.includes('foreign'), 'Work multiple final picks last explicit final and ignores a foreign-turn completion', JSON.stringify({ text: r.text, error: r.error?.message }))
}
// B8: full terminal snapshots, duplicate repair, phase corrections and conflicts on the real adapter path.
for (const mode of ['chat', 'agent']) {
  const cases = [
    ['full-only', t => [turnCompleted(t, [msg('ans', 'Answer.', 'final_answer')], 'full')]],
    ['full-delta-prefix', t => [
      delta(t, 'ans', 'An'),
      turnCompleted(t, [msg('ans', 'Answer.', 'final_answer')], 'full'),
    ]],
    ['full-progress', t => [
      delta(t, 'prog', 'Progress'),
      turnCompleted(t, [msg('prog', 'Progress', 'commentary'), msg('ans', 'Answer.', 'final_answer')], 'full'),
    ]],
    ['full-draft', t => [
      completed(t, msg('draft', 'Draft.', 'partial_answer')),
      turnCompleted(t, [msg('draft', 'Draft.', 'partial_answer'), msg('ans', 'Answer.', 'final_answer')], 'full'),
    ]],
    ['full-draft-prefix', t => [
      completed(t, msg('draft', 'Draft.', 'partial_answer')),
      delta(t, 'ans', 'An'),
      turnCompleted(t, [msg('draft', 'Draft.', 'partial_answer'), msg('ans', 'Answer.', 'final_answer')], 'full'),
    ]],
    ['full-truncated-repair', t => [
      completed(t, msg('ans', 'An', 'final_answer')),
      turnCompleted(t, [msg('ans', 'Answer.', 'final_answer')], 'full'),
    ]],
    ['full-order', t => [
      completed(t, msg('first', 'First.', 'final_answer')),
      turnCompleted(t, [msg('second', 'Second.', 'final_answer'), msg('first', 'First.', 'final_answer')], 'full'),
    ]],
  ]
  for (const [name, plan] of cases) {
    const expected = name === 'full-order' ? 'First.' : 'Answer.'
    const r = await run(plan, mode)
    const binding = r.bindings['child-session']
    check(r.error === undefined && r.text === expected && r.reason?.kind === 'stop'
      && JSON.stringify(deliveredShape(r.events)) === JSON.stringify(['block-start', 'text-delta', 'block-end', 'finish'])
      && r.events.filter(e => e.type === 'text-delta').length === 1
      && binding?.lastAnswerDigest === assistantDigest(expected),
      `B8 ${mode} ${name}: full terminal snapshot delivers one authoritative body and matching binding digest`,
      JSON.stringify({ text: r.text, reason: r.reason, error: r.error?.message, shape: deliveredShape(r.events), binding }))
  }
}
for (const mode of ['chat', 'agent']) {
  {
    const r = await run(t => [
      completed(t, msg('ans', 'An', 'final_answer')),
      completed(t, msg('ans', 'Answer.', 'final_answer')),
      turnCompleted(t, [], 'notLoaded'),
    ], mode)
    check(r.error === undefined && r.text === 'Answer.' && r.reason?.kind === 'stop'
      && r.bindings['child-session']?.lastAnswerDigest === assistantDigest('Answer.'),
      `B8 ${mode} duplicate completion repairs prefix with notLoaded terminal`,
      JSON.stringify({ text: r.text, reason: r.reason, error: r.error?.message, binding: r.bindings['child-session'] }))
  }
  {
    const r = await run(t => [
      completed(t, msg('ans', 'Answer.', 'final_answer')),
      completed(t, msg('ans', 'An', 'final_answer')),
      turnCompleted(t, [], 'notLoaded'),
    ], mode)
    check(r.error === undefined && r.text === 'Answer.' && r.reason?.kind === 'stop'
      && r.bindings['child-session']?.lastAnswerDigest === assistantDigest('Answer.'),
      `B8 ${mode} shorter out-of-order completion does not truncate answer`,
      JSON.stringify({ text: r.text, reason: r.reason, error: r.error?.message }))
  }
  {
    const r = await run(t => [
      completed(t, msg('prog', 'Progress', null)),
      completed(t, msg('prog', 'Progress', 'commentary')),
      turnCompleted(t, [], 'notLoaded'),
    ], mode)
    check(r.error?.code === 'EMPTY_RESPONSE' && noAnswerEvents(r.events) && r.bindings['child-session'] === undefined,
      `B8 ${mode} unknown->commentary correction is not committed as answer`,
      JSON.stringify({ error: r.error?.code, text: r.text, binding: r.bindings['child-session'], shape: deliveredShape(r.events) }))
  }
  {
    const r = await run(t => [
      completed(t, msg('prog', 'Progress', 'commentary')),
      completed(t, msg('prog', 'Progress', null)),
      turnCompleted(t, [], 'notLoaded'),
    ], mode)
    check(r.error?.code === 'EMPTY_RESPONSE' && noAnswerEvents(r.events) && r.bindings['child-session'] === undefined,
      `B8 ${mode} knownToNull keeps commentary classification and does not commit`,
      JSON.stringify({ error: r.error?.code, text: r.text, binding: r.bindings['child-session'] }))
  }
  {
    const r = await run(t => [
      completed(t, msg('ans', 'Answer.', 'final_answer')),
      completed(t, msg('ans', 'Answer.', 'partial_answer')),
      completed(t, msg('ans', 'Different', 'commentary')),
      turnCompleted(t, [], 'notLoaded'),
    ], mode)
    check(r.error === undefined && r.text === 'Answer.' && r.reason?.kind === 'stop'
      && r.bindings['child-session']?.lastAnswerDigest === assistantDigest('Answer.'),
      `B8 ${mode} commentary/partial completion cannot replace final answer`,
      JSON.stringify({ text: r.text, reason: r.reason, error: r.error?.message }))
  }
  {
    const r = await run(t => [
      completed(t, msg('first', 'An', 'final_answer')),
      completed(t, msg('second', 'Answer.', 'final_answer')),
      turnCompleted(t, [], 'notLoaded'),
    ], mode)
    check(r.error === undefined && r.text === 'Answer.' && r.reason?.kind === 'stop'
      && r.bindings['child-session']?.lastAnswerDigest === assistantDigest('Answer.'),
      `B8 ${mode} last explicit final still wins with notLoaded terminal`,
      JSON.stringify({ text: r.text, reason: r.reason, error: r.error?.message }))
  }
  {
    const finishes = []
    const hooks = {
      sessionTurn: () => 1,
      activity: { startTurn() {}, step() {}, finishTurn: input => finishes.push(input.state) },
    }
    const r = await run(t => [
      completed(t, msg('ans', 'An', 'final_answer')),
      turnCompleted(t, [msg('ans', 'Different', 'final_answer')], 'full'),
    ], mode, hooks)
    check(r.error?.code === 'MALFORMED_RESPONSE' && noAnswerEvents(r.events)
      && r.reason === undefined && r.bindings['child-session'] === undefined
      && (finishes.length === 1 && finishes[0] === 'failed'),
      `B8 ${mode} full terminal conflict fails explicitly without answer/finish/binding${mode === 'agent' ? '/completed activity' : ''}`,
      JSON.stringify({ error: r.error?.code, message: r.error?.message, text: r.text, reason: r.reason, shape: deliveredShape(r.events), binding: r.bindings['child-session'], finishes }))
  }
  {
    const r = await run(t => [
      completed(t, msg('ans', 'An', 'final_answer')),
      completed(t, msg('ans', 'Different', 'final_answer')),
      turnCompleted(t, [], 'notLoaded'),
    ], mode)
    check(r.error?.code === 'MALFORMED_RESPONSE' && noAnswerEvents(r.events)
      && r.reason === undefined && r.bindings['child-session'] === undefined,
      `B8 ${mode} duplicate completion conflict fails explicitly without binding`,
      JSON.stringify({ error: r.error?.code, text: r.text, binding: r.bindings['child-session'] }))
  }
  {
    const r = await run(t => [
      completed(t, msg('ans', 'Answer.', 'final_answer')),
      completed(t, msg('ans', '', 'final_answer')),
      turnCompleted(t, [], 'notLoaded'),
    ], mode)
    check(r.error?.code === 'MALFORMED_RESPONSE' && noAnswerEvents(r.events)
      && r.reason === undefined && r.bindings['child-session'] === undefined,
      `B8 ${mode} non-empty->empty completion conflict fails explicitly without binding`,
      JSON.stringify({ error: r.error?.code, text: r.text, binding: r.bindings['child-session'] }))
  }
  {
    const r = await run(t => [
      completed(t, msg('ans', 'Answer.', 'final_answer')),
      turnCompleted(t, [msg('ans', 'Different', 'final_answer')], 'summary'),
    ], mode)
    check(r.error === undefined && r.text === 'Answer.' && r.reason?.kind === 'stop'
      && r.bindings['child-session']?.lastAnswerDigest === assistantDigest('Answer.'),
      `B8 ${mode} summary terminal view cannot override recorded final answer`,
      JSON.stringify({ text: r.text, reason: r.reason, error: r.error?.message }))
  }
  {
    const r = await run(t => [
      turnCompleted(t, [msg('ans', 'Answer.', 'final_answer')], 'summary'),
    ], mode)
    check(r.error?.code === 'EMPTY_RESPONSE' && noAnswerEvents(r.events) && r.bindings['child-session'] === undefined,
      `B8 ${mode} summary terminal view alone is not authoritative answer`,
      JSON.stringify({ error: r.error?.code, text: r.text, binding: r.bindings['child-session'] }))
  }
  {
    const r = await run(t => [
      delta(t, 'ans', 'An'),
      turnCompleted(t, [msg('other', 'Progress', 'commentary')], 'full'),
    ], mode)
    check(r.error?.code === 'EMPTY_RESPONSE' && noAnswerEvents(r.events) && r.bindings['child-session'] === undefined,
      `B8 ${mode} full snapshot disables Work lone delta-only legacy fallback`,
      JSON.stringify({ error: r.error?.code, text: r.text, binding: r.bindings['child-session'] }))
  }
  {
    const r = await run(t => [
      turnCompleted(t, [], 'full'),
    ], mode)
    check(r.error?.code === 'EMPTY_RESPONSE' && noAnswerEvents(r.events) && r.bindings['child-session'] === undefined,
      `B8 ${mode} empty full terminal snapshot without answer fails cleanly`,
      JSON.stringify({ error: r.error?.code, text: r.text, binding: r.bindings['child-session'] }))
  }
}
// B8 second-round review: missing phase after an explicit final inherits the completed phase, not started.
for (const mode of ['chat', 'agent']) {
  for (const startPhase of ['partial_answer', 'commentary']) {
    {
      const r = await run(t => [
        started(t, msg('ans', '', startPhase)),
        completed(t, msg('ans', 'An', 'final_answer')),
        turnCompleted(t, [msg('ans', 'Answer.', null)], 'full'),
      ], mode)
      const binding = r.bindings['child-session']
      check(r.error === undefined && r.text === 'Answer.' && r.reason?.kind === 'stop'
        && JSON.stringify(deliveredShape(r.events)) === JSON.stringify(['block-start', 'text-delta', 'block-end', 'finish'])
        && r.events.filter(e => e.type === 'finish').length === 1
        && binding?.lastAnswerDigest === assistantDigest('Answer.'),
      `B8 ${mode} missing terminal phase after explicit final extends prefix (started=${startPhase})`,
      JSON.stringify({ text: r.text, reason: r.reason, error: r.error?.message, shape: deliveredShape(r.events), binding }))
    }
    {
      const r = await run(t => [
        started(t, msg('ans', '', startPhase)),
        completed(t, msg('ans', 'An', 'final_answer')),
        turnCompleted(t, [msg('ans', 'Different', null)], 'full'),
      ], mode)
      check(r.error?.code === 'MALFORMED_RESPONSE' && r.text === '' && r.reason === undefined
        && noAnswerEvents(r.events) && r.bindings['child-session'] === undefined,
      `B8 ${mode} missing terminal phase after explicit final rejects conflict (started=${startPhase})`,
      JSON.stringify({ error: r.error?.code, message: r.error?.message, text: r.text, reason: r.reason, shape: deliveredShape(r.events), binding: r.bindings['child-session'] }))
    }
  }
  {
    const r = await run(t => [
      started(t, msg('ans', '', 'partial_answer')),
      completed(t, msg('ans', 'An', 'final_answer')),
      completed(t, msg('ans', 'Answer.', null)),
      turnCompleted(t, [], 'notLoaded'),
    ], mode)
    const binding = r.bindings['child-session']
    check(r.error === undefined && r.text === 'Answer.' && r.reason?.kind === 'stop'
      && JSON.stringify(deliveredShape(r.events)) === JSON.stringify(['block-start', 'text-delta', 'block-end', 'finish'])
      && r.events.filter(e => e.type === 'finish').length === 1
      && binding?.lastAnswerDigest === assistantDigest('Answer.'),
    `B8 ${mode} missing completion phase after explicit final repairs prefix before notLoaded terminal`,
    JSON.stringify({ text: r.text, reason: r.reason, error: r.error?.message, shape: deliveredShape(r.events), binding }))
  }
  {
    const r = await run(t => [
      started(t, msg('ans', '', 'commentary')),
      completed(t, msg('ans', 'An', 'final_answer')),
      completed(t, msg('ans', 'Different', null)),
      turnCompleted(t, [], 'notLoaded'),
    ], mode)
    check(r.error?.code === 'MALFORMED_RESPONSE' && r.text === '' && r.reason === undefined
      && noAnswerEvents(r.events) && r.bindings['child-session'] === undefined,
    `B8 ${mode} missing completion phase after explicit final rejects conflict before notLoaded terminal`,
    JSON.stringify({ error: r.error?.code, message: r.error?.message, text: r.text, reason: r.reason, shape: deliveredShape(r.events), binding: r.bindings['child-session'] }))
  }
  {
    const r = await run(t => [
      completed(t, msg('ans', 'An', 'final_answer')),
      turnCompleted(t, [msg('ans', 'Answer.', null)], 'full'),
    ], mode)
    check(r.error === undefined && r.text === 'Answer.' && r.reason?.kind === 'stop'
      && r.events.filter(e => e.type === 'finish').length === 1
      && r.bindings['child-session']?.lastAnswerDigest === assistantDigest('Answer.'),
    `B8 ${mode} missing terminal phase without started remains a valid prefix control`,
    JSON.stringify({ text: r.text, reason: r.reason, error: r.error?.message, shape: deliveredShape(r.events), binding: r.bindings['child-session'] }))
  }
  {
    const r = await run(t => [
      started(t, msg('ans', '', 'partial_answer')),
      completed(t, msg('ans', 'An', 'final_answer')),
      turnCompleted(t, [msg('ans', 'Answer.', 'final_answer')], 'full'),
    ], mode)
    check(r.error === undefined && r.text === 'Answer.' && r.reason?.kind === 'stop'
      && r.events.filter(e => e.type === 'finish').length === 1
      && r.bindings['child-session']?.lastAnswerDigest === assistantDigest('Answer.'),
    `B8 ${mode} explicit final terminal phase with started partial remains a valid control`,
    JSON.stringify({ text: r.text, reason: r.reason, error: r.error?.message, shape: deliveredShape(r.events), binding: r.bindings['child-session'] }))
  }
  {
    const r = await run(t => [
      started(t, msg('ans', '', 'partial_answer')),
      completed(t, msg('ans', 'Answer.', 'final_answer')),
      completed(t, msg('ans', 'Answer.', 'partial_answer')),
      completed(t, msg('ans', 'Different', 'commentary')),
      turnCompleted(t, [], 'notLoaded'),
    ], mode)
    check(r.error === undefined && r.text === 'Answer.' && r.reason?.kind === 'stop'
      && r.bindings['child-session']?.lastAnswerDigest === assistantDigest('Answer.'),
    `B8 ${mode} explicit lower-priority completions still do not replace final with stale started`,
    JSON.stringify({ text: r.text, reason: r.reason, error: r.error?.message, binding: r.bindings['child-session'] }))
  }
}
// B8 real BindingStore digest, cold resume and unchanged binding on conflict.
{
  const tempRoot = mkdtempSync(join(tmpdir(), 'v020-answer-b8-'))
  try {
    for (const mode of ['chat', 'agent']) {
      const filePath = join(tempRoot, `${mode}.json`)
      const sessionId = `disk-${mode}`
      const server = new ScenarioServer(t => {
        if (t.turnId === 'turn-1') return [turnCompleted(t, [msg('ans', 'Answer.', 'final_answer')], 'full')]
        return [
          completed(t, msg('ans', 'An', 'final_answer')),
          turnCompleted(t, [msg('ans', 'Different', 'final_answer')], 'full'),
        ]
      })
      const store = new BindingStore({ filePath })
      await store.load()
      const coordinator = new SessionCoordinator(store)
      const placement = new PlacementManager({ store, coordinator, scopeName: () => '' })
      const adapter = adapterFor(server, mode, {
        sessionCoordinator: coordinator, placementManager: placement, bindingsReady: async () => {},
      })
      const first = await run(undefined, mode, {}, { server, adapter, sessionId })
      const bytes1 = readFileSync(filePath)
      const disk1 = JSON.parse(bytes1.toString('utf8')).bindings[sessionId]
      check(first.error === undefined && first.text === 'Answer.' && first.reason?.kind === 'stop'
        && disk1?.lastAnswerDigest === assistantDigest('Answer.'),
        `B8 ${mode} real BindingStore persists digest of the full terminal final answer`,
        JSON.stringify({ text: first.text, reason: first.reason, error: first.error?.message, binding: disk1 }))
      const followUp = [
        { role: 'user', content: [{ type: 'text', text: 'go' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'Answer.' }] },
        { role: 'user', content: [{ type: 'text', text: 'next' }] },
      ]
      const second = await run(undefined, mode, {}, { server, adapter, sessionId, messages: followUp })
      const bytes2 = readFileSync(filePath)
      const disk2 = JSON.parse(bytes2.toString('utf8')).bindings[sessionId]
      check(second.error?.code === 'MALFORMED_RESPONSE' && noAnswerEvents(second.events)
        && second.reason === undefined
        && disk2?.lastTurnId === disk1.lastTurnId && disk2?.lastAnswerDigest === assistantDigest('Answer.')
        && Buffer.compare(bytes1, bytes2) === 0,
        `B8 ${mode} conflict after a committed turn does not emit finish or advance real disk binding`,
        JSON.stringify({ error: second.error?.code, shape: deliveredShape(second.events), before: disk1, after: disk2 }))
    }
    for (const mode of ['chat', 'agent']) {
      const filePath = join(tempRoot, `missing-${mode}.json`)
      const sessionId = `disk-missing-${mode}`
      const server = new ScenarioServer(t => {
        if (t.turnId === 'turn-1') return [
          started(t, msg('ans', '', 'partial_answer')),
          completed(t, msg('ans', 'An', 'final_answer')),
          turnCompleted(t, [msg('ans', 'Answer.', null)], 'full'),
        ]
        return [
          started(t, msg('ans', '', 'commentary')),
          completed(t, msg('ans', 'An', 'final_answer')),
          turnCompleted(t, [msg('ans', 'Different', null)], 'full'),
        ]
      })
      const store = new BindingStore({ filePath })
      await store.load()
      const coordinator = new SessionCoordinator(store)
      const placement = new PlacementManager({ store, coordinator, scopeName: () => '' })
      const adapter = adapterFor(server, mode, {
        sessionCoordinator: coordinator, placementManager: placement, bindingsReady: async () => {},
      })
      const first = await run(undefined, mode, {}, { server, adapter, sessionId })
      const bytes1 = readFileSync(filePath)
      const disk1 = JSON.parse(bytes1.toString('utf8')).bindings[sessionId]
      check(first.error === undefined && first.text === 'Answer.' && first.reason?.kind === 'stop'
        && first.events.filter(e => e.type === 'finish').length === 1
        && disk1?.lastAnswerDigest === assistantDigest('Answer.'),
        `B8 ${mode} real BindingStore persists full digest for missing-phase terminal completion`,
        JSON.stringify({ text: first.text, reason: first.reason, error: first.error?.message, shape: deliveredShape(first.events), binding: disk1 }))
      const followUp = [
        { role: 'user', content: [{ type: 'text', text: 'go' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'Answer.' }] },
        { role: 'user', content: [{ type: 'text', text: 'next' }] },
      ]
      const second = await run(undefined, mode, {}, { server, adapter, sessionId, messages: followUp })
      const bytes2 = readFileSync(filePath)
      const disk2 = JSON.parse(bytes2.toString('utf8')).bindings[sessionId]
      check(second.error?.code === 'MALFORMED_RESPONSE' && noAnswerEvents(second.events)
        && second.text === '' && second.reason === undefined
        && Buffer.compare(bytes1, bytes2) === 0
        && disk2?.lastTurnId === disk1.lastTurnId && disk2?.lastAnswerDigest === assistantDigest('Answer.'),
        `B8 ${mode} real BindingStore keeps bytes and binding on missing-phase terminal conflict`,
        JSON.stringify({ error: second.error?.code, shape: deliveredShape(second.events), before: disk1, after: disk2 }))
    }
    for (const mode of ['chat', 'agent']) {
      const filePath = join(tempRoot, `cold-${mode}.json`)
      const sessionId = `cold-${mode}`
      const firstServer = new ScenarioServer(t => [turnCompleted(t, [msg('ans', 'Answer.', 'final_answer')], 'full')])
      const store1 = new BindingStore({ filePath })
      await store1.load()
      const coordinator1 = new SessionCoordinator(store1)
      const placement1 = new PlacementManager({ store: store1, coordinator: coordinator1, scopeName: () => '' })
      const adapter1 = adapterFor(firstServer, mode, {
        sessionCoordinator: coordinator1, placementManager: placement1, bindingsReady: async () => {},
      })
      const first = await run(undefined, mode, {}, { server: firstServer, adapter: adapter1, sessionId })
      const saved = JSON.parse(readFileSync(filePath, 'utf8')).bindings[sessionId]
      const secondServer = new ScenarioServer(t => [turnCompleted(t, [msg('ans', 'Follow-up.', 'final_answer')], 'full')])
      secondServer.latestTurnId = saved.lastTurnId
      secondServer.turns = 10
      const store2 = new BindingStore({ filePath })
      const snapshot = await store2.load()
      const coordinator2 = new SessionCoordinator(store2)
      const placement2 = new PlacementManager({ store: store2, coordinator: coordinator2, scopeName: () => '' })
      const adapter2 = adapterFor(secondServer, mode, {
        sessionCoordinator: coordinator2, placementManager: placement2, bindingsReady: async () => {},
      })
      adapter2.importBindings(snapshot.bindings)
      const messages = [
        { role: 'user', content: [{ type: 'text', text: 'go' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'Answer.' }] },
        { role: 'user', content: [{ type: 'text', text: 'follow-up' }] },
      ]
      const second = await run(undefined, mode, {}, { server: secondServer, adapter: adapter2, sessionId, messages })
      const saved2 = JSON.parse(readFileSync(filePath, 'utf8')).bindings[sessionId]
      const resume = secondServer.requests.find(request => request.method === 'thread/resume')
      const listed = secondServer.requests.find(request => request.method === 'thread/turns/list')
      const turnStart = secondServer.requests.find(request => request.method === 'turn/start')
      const freshStart = secondServer.requests.find(request => request.method === 'thread/start')
      check(first.error === undefined && first.text === 'Answer.' && saved?.lastAnswerDigest === assistantDigest('Answer.'),
        `B8 ${mode} seeded full-terminal turn writes the complete answer digest`,
        JSON.stringify({ text: first.text, error: first.error?.message, binding: saved }))
      check(second.error === undefined && second.text === 'Follow-up.' && second.reason?.kind === 'stop'
        && saved2?.threadId === saved.threadId && saved2?.lastAnswerDigest === assistantDigest('Follow-up.')
        && resume !== undefined && listed !== undefined && freshStart === undefined
        && turnStart?.params?.threadId === saved.threadId,
        `B8 ${mode} cold reopen verifies and reuses bound thread with new full-terminal digest`,
        JSON.stringify({ text: second.text, error: second.error?.message, shape: deliveredShape(second.events), before: saved, after: saved2, requests: secondServer.requests.map(request => request.method) }))
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
