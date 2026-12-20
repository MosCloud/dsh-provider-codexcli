#!/usr/bin/env node
// S2: agent turns choose one final answer; chat streaming stays unchanged.
import { statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { threadStartResponse } from '../../scripts/lib/codex-fixtures.mjs'
import { validateNotification } from '../../scripts/lib/codex-schema.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
if (statSync(join(root, 'src/adapter.ts')).mtimeMs > statSync(join(root, 'lib/adapter.js')).mtimeMs) {
  console.log('FAIL  lib/adapter.js is older than src/adapter.ts — run the build first')
  process.exit(1)
}
const { CodexChatAdapter } = await import('../../lib/adapter.js')
const { AgentAnswerCollector } = await import('../../lib/agent-answer.js')
const { AgentActivityStore } = await import('../../lib/agent-activity-store.js')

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
  }
  onNotification(handler) {
    const checked = (method, params) => {
      const invalid = validateNotification(method, params)
      if (invalid.length > 0) {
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

function adapterFor(server, mode, hooks = {}) {
  const runtime = {
    cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => [],
    sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }), sessionRole: () => 'subagent',
    ensureServer: async () => server, serverStopNotice: () => undefined,
    ...hooks,
  }
  return new CodexChatAdapter(
    { provider: mode === 'agent' ? 'codex-cli-agent' : 'codex-cli-chat', displayName: 'probe', serviceTier: 'default', mode },
    () => server, {}, runtime, 2_000, { warn: () => {} },
  )
}

async function run(plan, mode = 'agent', hooks = {}) {
  const server = new ScenarioServer(plan)
  const adapter = adapterFor(server, mode, hooks)
  const events = []
  let text = ''
  let usageChunk
  let reason
  let error
  try {
    for await (const chunk of adapter.stream({
      model: 'gpt-6.3-astra', reasoningEffort: 'low', sessionId: 'child-session',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }],
    })) {
      events.push({ type: chunk.type, at: Date.now(), afterTerminal: server.completedAt !== undefined })
      if (chunk.type === 'text-delta') text += chunk.text
      if (chunk.type === 'usage') usageChunk = chunk.usage
      if (chunk.type === 'finish') reason = chunk.reason
    }
  } catch (caught) { error = caught }
  return { server, events, text, usageChunk, reason, error, bindings: adapter.exportBindings() }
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
  const doneCommand = { ...command('cmd-a'), status: 'completed' }
  const runningFile = { type: 'fileChange', id: 'file-a', changes: [{ path: '/x', kind: { type: 'add' }, diff: '+x' }], status: 'inProgress' }
  const doneFile = { ...runningFile, status: 'completed' }
  const r = await run(t => [
    started(t, runningCommand), completed(t, doneCommand), started(t, runningFile), completed(t, doneFile),
    completed(t, msg('m', 'ACTIVITY_OK', 'final_answer')), done(t),
  ], 'agent', { sessionTurn: () => 2, activity: sink })
  check(r.error === undefined && r.text === 'ACTIVITY_OK' && seen.starts.length === 1 && seen.starts[0].turn === 2
    && seen.steps.length === 4 && seen.steps[0].step.kind === 'command' && seen.steps[0].step.label === 'echo'
    && seen.steps[2].step.kind === 'fileChange' && seen.steps[2].step.label === '1 file changed'
    && seen.finishes.length === 1 && seen.finishes[0].state === 'completed',
  'agent reports normalized command/file activity and completed turn to sink', JSON.stringify({ seen, text: r.text }))
  const chatSeen = []
  const chatSink = { startTurn: x => chatSeen.push(x), step: x => chatSeen.push(x), finishTurn: x => chatSeen.push(x) }
  await run(t => [completed(t, msg('m', 'CHAT', 'final_answer')), done(t)], 'chat', { sessionTurn: () => 1, activity: chatSink })
  check(chatSeen.length === 0, 'chat mode never calls the activity sink')
  const throwing = { startTurn() { throw new Error('sink start') }, step() { throw new Error('sink step') }, finishTurn() { throw new Error('sink finish') } }
  const resilient = await run(t => [
    started(t, runningCommand), completed(t, doneCommand), completed(t, msg('m', 'STILL_OK', 'final_answer')), done(t),
  ], 'agent', { sessionTurn: () => 1, activity: throwing })
  check(resilient.error === undefined && resilient.text === 'STILL_OK' && resilient.reason?.kind === 'stop',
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
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
