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
async function run(turnStart, idleTimeoutMs = 2_000) {
  const listeners = []
  let seq = 0
  const calls = []
  const server = {
    running: true,
    userAgent: 'stub',
    onNotification(handler) {
      listeners.push(handler)
      return () => { const at = listeners.indexOf(handler); if (at >= 0) listeners.splice(at, 1) }
    },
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
    () => server, {}, runtime, idleTimeoutMs, { warn() {}, debug() {}, info() {} },
  )
  let text = ''
  let finished
  let error
  const startedAt = Date.now()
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
  return { text, finished, error, calls, elapsed: Date.now() - startedAt, listeners: listeners.length }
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

// 5. An interrupt before any delta must be reported as an interrupt, not as empty text.
{
  const result = await run((params, listeners, n) => {
    const turnId = `turn-${n}`
    for (const listener of listeners) {
      listener('turn/completed', {
        threadId: params.threadId,
        turn: { id: turnId, status: 'interrupted', items: [] },
      })
    }
    return { turn: { id: turnId } }
  })
  check(/interrupted/.test(result.error ?? ''), 'an interrupt says it was interrupted', result.error ?? '(none)')
}

// 6. A second completion must not rewrite the outcome of the first.
{
  const result = await run((params, listeners, n) => {
    const turnId = `turn-${n}`
    for (const listener of listeners) {
      // Text first, so an empty answer cannot mask what this case is about.
      listener('item/agentMessage/delta', { threadId: params.threadId, turnId, delta: 'ok' })
      listener('turn/completed', { threadId: params.threadId, turn: { id: turnId, status: 'completed', items: [] } })
      listener('turn/completed', {
        threadId: params.threadId,
        turn: { id: turnId, status: 'failed', error: { message: 'a later frame' }, items: [] },
      })
    }
    return { turn: { id: turnId } }
  })
  check(result.error === undefined, 'a second completion does not turn a stop into an error', result.error ?? '')
}

// 7. A neighbour streaming into its own thread must not keep this turn alive. One child
//    serves every session, so counting activity before filtering the thread let a hang go
//    unnoticed for as long as anybody else was talking.
{
  const result = await run((params, listeners, n) => {
    const turnId = `turn-${n}`
    // This turn receives nothing at all; another thread talks the whole time.
    const noise = setInterval(() => {
      for (const listener of listeners) {
        listener('item/agentMessage/delta', { threadId: 'a-different-thread', turnId: 'their-turn', delta: 'noise' })
      }
    }, 150)
    noise.unref?.()
    setTimeout(() => clearInterval(noise), 6_000).unref?.()
    return { turn: { id: turnId } }
  })
  check(/no activity/.test(result.error ?? ''), 'a neighbour\'s traffic does not keep this turn alive', result.error ?? '(none)')
  // The watchdog wakes on the idle budget, so the second check is where it fires; what
  // matters is that it fires while the neighbour is still talking (the noise runs 6s).
  check(result.elapsed < 6_000, 'and the turn gives up on its own budget', `${result.elapsed} ms`)
}

// 8. A rejected turn/start must leave no listener behind. The subscription came before
//    the request, so without the surrounding try a rejection leaked one per attempt — and
//    the leaked closure kept collecting into a turn nobody was reading.
{
  const result = await run((params, listeners, n) => {
    const turnId = `turn-${n}`
    return Promise.reject(new Error('the child refused the turn'))
  })
  check(/refused the turn/.test(result.error ?? ''), 'a rejected turn reports the rejection', result.error ?? '(none)')
  check(result.listeners === 0, 'and leaves no listener behind', `${result.listeners} listener(s)`)
}

// 9. Frames with no thread belong to no turn: a stream of them must not keep this turn's
//    watchdog fed. The child emits several of these on its own schedule.
{
  const result = await run((params, listeners, n) => {
    const turnId = `turn-${n}`
    // Broadcasts run three times longer than the idle budget; if they counted as activity
    // the turn could not give up until they stopped.
    const noise = setInterval(() => {
      for (const listener of listeners) {
        listener('account/rateLimits/updated', { rateLimits: {} })
        listener('skills/changed', {})
        listener('configWarning', { message: 'whatever' })
      }
    }, 25)
    noise.unref?.()
    setTimeout(() => clearInterval(noise), 800).unref?.()
    return { turn: { id: turnId } }
  }, 250)
  check(/no activity/.test(result.error ?? ''), 'thread-less broadcasts do not keep the turn alive', result.error ?? '(none)')
  // Under a loaded gate run the 250 ms budget can slip; a fed watchdog would wait out the
  // whole 800 ms of broadcasts instead, so the margin still separates the two.
  check(result.elapsed < 700, 'and the budget fires while they are still arriving', `${result.elapsed} ms`)
}

// 10. A completion without turn.id cannot end the turn: the schema requires it, and
//     accepting it let any stray frame decide the outcome.
{
  const result = await run((params, listeners, n) => {
    const turnId = `turn-${n}`
    for (const listener of listeners) {
      listener('turn/completed', { threadId: params.threadId, turn: { status: 'completed', items: [] } })
      listener('item/agentMessage/delta', { threadId: params.threadId, turnId, delta: 'body' })
    }
    return { turn: { id: turnId } }
  })
  check(result.text === 'body', 'a completion with no id does not end the turn', JSON.stringify(result.text))
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
