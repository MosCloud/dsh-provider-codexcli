#!/usr/bin/env node
// Does a turn keep what the CLI says when the answer and the notifications share one write?
//
// The transport parses a whole chunk synchronously and hands each notification to whoever
// is listening at that instant. The adapter used to subscribe *after* `turn/start`
// answered, so a fast turn — one that fails immediately, is interrupted, or answers in the
// same write — delivered its frames to nobody: the delta vanished and the turn then sat
// through the whole idle budget before reporting a timeout.
//
// Three shapes matter:
//   1. delta and completion in the same synchronous block  → the text must survive
//   2. a completion with an error, no delta                → that error, not a timeout
//   3. a late completion carrying another turn's id        → must not end this turn
import { CodexChatAdapter } from '../../lib/adapter.js'

let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}

/** Drive one turn against a stub that emits inside `turn/start`. */
async function run(turnStart) {
  const listeners = []
  let seq = 0
  const calls = []
  const server = {
    running: true,
    userAgent: 'stub',
    onNotification(handler) { listeners.push(handler); return () => {} },
    async request(method, params) {
      calls.push(method)
      if (method === 'thread/start') { seq += 1; return { thread: { id: `thread-${seq}` } } }
      if (method === 'thread/resume') return { thread: { id: params.threadId } }
      if (method === 'thread/turns/list') return { data: [] }
      if (method === 'turn/start') return turnStart(params, listeners, calls.length)
      return {}
    },
  }
  const runtime = {
    cwd: () => '/tmp',
    sessionSurface: () => ({ mode: 'workspace-write', cwd: '/tmp' }),
    idleRecycleMs: () => 3_600_000,
    maxThreads: () => 32,
    enabledModels: () => [],
    threadSection: () => '',
    ensureServer: async () => server,
    serverStopNotice: () => undefined,
    bindingsReady: async () => {},
  }
  const adapter = new CodexChatAdapter(
    { provider: 'p', displayName: 'p', serviceTier: 'default' },
    () => server, {}, runtime, 2_000, { warn() {}, debug() {}, info() {} },
  )
  let text = ''
  let finished
  let error
  try {
    for await (const event of adapter.stream({
      model: 'm',
      sessionId: `s-${Math.random()}`,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    })) {
      if (event.type === 'text-delta') text += event.text
      if (event.type === 'finish') finished = event.reason
    }
  } catch (failure) {
    error = failure.message
  }
  return { text, finished, error, calls }
}

// 1. delta and completion, emitted before `turn/start` returns.
{
  const result = await run((params, listeners, n) => {
    const turnId = `turn-${n}`
    for (const listener of listeners) {
      listener('item/agentMessage/delta', { threadId: params.threadId, turnId, delta: 'hello' })
      listener('turn/completed', { threadId: params.threadId, turn: { id: turnId, status: 'completed', items: [] } })
    }
    return { turn: { id: turnId } }
  })
  check(result.text === 'hello', 'a delta delivered before the response is kept', JSON.stringify(result.text))
  check(result.error === undefined, 'and the turn does not time out', result.error ?? '')
}

// 2. A completion with an error and no delta at all.
{
  const result = await run((params, listeners, n) => {
    const turnId = `turn-${n}`
    for (const listener of listeners) {
      listener('turn/completed', {
        threadId: params.threadId,
        turn: { id: turnId, status: 'failed', error: { message: 'upstream said no' }, items: [] },
      })
    }
    return { turn: { id: turnId } }
  })
  check(/upstream said no/.test(result.error ?? ''), 'a fast failure reports the CLI error', result.error ?? '(none)')
}

// 3. A completion for a different turn must not end this one.
{
  const result = await run((params, listeners, n) => {
    const turnId = `turn-${n}`
    for (const listener of listeners) {
      // A previous turn's completion arrives first — the interrupt-then-retry shape.
      listener('turn/completed', {
        threadId: params.threadId,
        turn: { id: 'turn-from-an-earlier-attempt', status: 'completed', items: [] },
      })
      listener('item/agentMessage/delta', { threadId: params.threadId, turnId, delta: 'kept' })
      listener('turn/completed', { threadId: params.threadId, turn: { id: turnId, status: 'completed', items: [] } })
    }
    return { turn: { id: turnId } }
  })
  check(result.text === 'kept', 'a completion from another turn does not end this one', JSON.stringify(result.text))
}

// 4. A delta that arrives after the completion must not join the answer.
{
  const result = await run((params, listeners, n) => {
    const turnId = `turn-${n}`
    for (const listener of listeners) {
      listener('turn/completed', { threadId: params.threadId, turn: { id: turnId, status: 'completed', items: [] } })
      // The turn is over; a frame that still names it must not be appended.
      listener('item/agentMessage/delta', { threadId: params.threadId, turnId, delta: 'late' })
    }
    return { turn: { id: turnId } }
  })
  check(result.text === '', 'a delta after the completion is not appended', JSON.stringify(result.text))
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
