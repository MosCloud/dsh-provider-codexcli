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
import { validateNotification, validateRequest, validateResponse } from '../../scripts/lib/codex-schema.mjs'
import { threadResumeResponse, threadStartResponse } from '../../scripts/lib/codex-fixtures.mjs'

let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}

/** Drive one turn against a stub that emits inside `turn/start`. */
async function run(turnStart, idleTimeoutMs = 2_000, options = {}) {
  const listeners = []
  let seq = 0
  const calls = []
  const interrupts = []
  let turnStartSignal
  const checkedResponse = (method, result) => {
    const invalid = validateResponse(method, result)
    if (invalid.length > 0) {
      failures += 1
      console.log(`FAIL  schema-invalid ${method} response: ${invalid.join('; ')}`)
    }
    return result
  }
  const server = {
    running: true,
    userAgent: 'stub',
    onNotification(handler) {
      const checked = (method, params) => {
        const invalid = validateNotification(method, params)
        const allowed = options.allowInvalidNotification?.(method, params) === true
        if (invalid.length > 0 && !allowed) {
          failures += 1
          console.log(`FAIL  schema-invalid notification ${method}: ${invalid.join('; ')}`)
        }
        handler(method, params)
      }
      listeners.push(checked)
      return () => { const at = listeners.indexOf(checked); if (at >= 0) listeners.splice(at, 1) }
    },
    async request(method, params, signal) {
      calls.push(method)
      const invalid = validateRequest(method, params)
      if (invalid.length > 0) {
        failures += 1
        console.log(`FAIL  schema-invalid request ${method}: ${invalid.join('; ')}`)
      }
      if (method === 'thread/start') {
        seq += 1
        return checkedResponse(method, threadStartResponse(`thread-${seq}`, {
          ephemeral: params.ephemeral === true,
        }))
      }
      if (method === 'thread/resume') return checkedResponse(method, threadResumeResponse(params.threadId))
      if (method === 'thread/turns/list') return checkedResponse(method, { data: [] })
      if (method === 'turn/start') {
        turnStartSignal = signal
        const result = await turnStart(params, listeners, calls.length, signal)
        if (result !== null && typeof result === 'object' && result.turn !== null && typeof result.turn === 'object') {
          result.turn = { status: 'inProgress', items: [], ...result.turn }
        }
        return checkedResponse(method, result)
      }
      if (method === 'turn/interrupt') {
        interrupts.push({ threadId: params.threadId, turnId: params.turnId })
        options.onInterrupt?.(params, listeners)
        return checkedResponse(method, {})
      }
      if (method === 'thread/delete') return checkedResponse(method, {})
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
  let errorCode
  const startedAt = Date.now()
  try {
    for await (const event of adapter.stream({
      model: 'm',
      sessionId: `s-${Math.random()}`,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      ...options.signal === undefined ? {} : { signal: options.signal },
    })) {
      if (event.type === 'text-delta') text += event.text
      if (event.type === 'finish') finished = event.reason
    }
  } catch (failure) {
    error = failure.message
    errorCode = failure.code
  }
  return {
    text, finished, error, errorCode, calls, interrupts, turnStartSignal,
    elapsed: Date.now() - startedAt, listeners: listeners.length,
  }
}

// 1. delta and completion, emitted before `turn/start` returns.
{
  const result = await run((params, listeners, n) => {
    const turnId = `turn-${n}`
    for (const listener of listeners) {
      listener('item/agentMessage/delta', { threadId: params.threadId, turnId, itemId: 'item-1', delta: 'hello' })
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
  check(result.errorCode === 'SERVER' && /turn failed/.test(result.error ?? '')
    && !/upstream said no/.test(result.error ?? ''),
  'a fast failure reports the failure without echoing raw CLI text', result.error ?? '(none)')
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
      listener('item/agentMessage/delta', { threadId: params.threadId, turnId, itemId: 'item-1', delta: 'kept' })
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
      listener('item/agentMessage/delta', { threadId: params.threadId, turnId, itemId: 'item-1', delta: 'late' })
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
      listener('item/agentMessage/delta', { threadId: params.threadId, turnId, itemId: 'item-1', delta: 'ok' })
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
        listener('item/agentMessage/delta', { threadId: 'a-different-thread', turnId: 'their-turn', itemId: 'item-1', delta: 'noise' })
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
      listener('item/agentMessage/delta', { threadId: params.threadId, turnId, itemId: 'item-1', delta: 'body' })
      listener('item/completed', { threadId: params.threadId, turnId, completedAtMs: Date.now(), item: { type: 'agentMessage', id: 'item-1', text: 'body', phase: 'final_answer' } })
      listener('turn/completed', { threadId: params.threadId, turn: { id: turnId, status: 'completed', items: [] } })
    }
    return { turn: { id: turnId } }
  }, 2_000, {
    // Deliberately invalid on the wire: this scenario checks the adapter's own
    // rejection of a completion without turn.id. Every other fixture is validated.
    allowInvalidNotification: (method, params) => method === 'turn/completed'
      && params?.turn?.id === undefined,
  })
  check(result.text === 'body', 'a completion with no id does not end the turn', JSON.stringify(result.text))
}

// 11. An abort after the response resolves, before the listener can be registered.
//     Waiting for a listener to fire on an already-aborted signal never happens.
{
  const controller = new AbortController()
  let responseTurnId
  const result = await run((params, listeners, n) => {
    const turnId = `turn-${n}`
    responseTurnId = turnId
    return Promise.resolve({ turn: { id: turnId } }).then(value => {
      controller.abort()
      return value
    })
  }, 5_000, {
    signal: controller.signal,
    onInterrupt(params, listeners) {
      setTimeout(() => {
        for (const listener of listeners) {
          listener('turn/completed', {
            threadId: params.threadId,
            turn: { id: params.turnId, status: 'interrupted', items: [] },
          })
        }
      }, 0)
    },
  })
  check(result.errorCode === 'ABORTED' && result.interrupts.length === 1 && result.elapsed < 700,
    'an abort just after the response interrupts immediately',
    `-> ${result.errorCode ?? result.error ?? 'no error'}, ${result.interrupts.length} interrupt(s), ${result.elapsed} ms`)
  check(result.listeners === 0 && result.interrupts[0]?.turnId === responseTurnId,
    'and leaves no listener behind', `${result.listeners} listener(s)`)
}

// 12. An abort while turn/start is in flight, before its response gives us a turn id.
//     The transport must not cancel the correlation: otherwise a late accepted turn
//     has no id we can interrupt, and it runs as an orphan.
{
  const controller = new AbortController()
  let sawSignal
  const result = await run((params, listeners, n, signal) => {
    const turnId = `turn-${n}`
    sawSignal = signal !== undefined
    setTimeout(() => { controller.abort() }, 20)
    if (signal !== undefined) {
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(Object.assign(new Error('transport aborted'), { code: 'ABORTED' }))
        }, { once: true })
        setTimeout(() => { resolve({ turn: { id: turnId } }) }, 80)
      })
    }
    return new Promise(resolve => { setTimeout(() => { resolve({ turn: { id: turnId } }) }, 80) })
  }, 5_000, {
    signal: controller.signal,
    onInterrupt(params, listeners) {
      setTimeout(() => {
        for (const listener of listeners) {
          listener('turn/completed', {
            threadId: params.threadId,
            turn: { id: params.turnId, status: 'interrupted', items: [] },
          })
        }
      }, 0)
    },
  })
  check(result.errorCode === 'ABORTED' && result.interrupts.length === 1 && result.elapsed < 700,
    'an abort while turn/start is in flight still interrupts the accepted turn',
    `-> ${result.errorCode ?? result.error ?? 'no error'}, ${result.interrupts.length} interrupt(s), ${result.elapsed} ms`)
  check(sawSignal === false && result.listeners === 0,
    'turn/start keeps its correlation and cleans up',
    `-> signal passed: ${sawSignal}, ${result.listeners} listener(s)`)
}

// 13. The interrupt is sent but the CLI never answers with a terminal frame.
//     The reader must not wait out the full idle budget (or report a timeout).
{
  const controller = new AbortController()
  const result = await run((params, listeners, n) => {
    const turnId = `turn-${n}`
    setTimeout(() => { controller.abort() }, 0)
    return { turn: { id: turnId } }
  }, 5_000, { signal: controller.signal })
  check(result.errorCode === 'ABORTED' && result.interrupts.length === 1 && result.elapsed < 3_000,
    'an unacknowledged interrupt ends within the abort grace',
    `-> ${result.errorCode ?? result.error ?? 'no error'}, ${result.interrupts.length} interrupt(s), ${result.elapsed} ms`)
  check(result.listeners === 0, 'the abort grace path leaves no listener behind', `${result.listeners} listener(s)`)
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
