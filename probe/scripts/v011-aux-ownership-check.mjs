#!/usr/bin/env node
// v0.1.1 Step 2: auxiliary `purpose` requests stay off the chat route's
// bindings, locks, thread pool, filing and deletion, and never stop the shared
// child on a timeout. This is ownership isolation only: existing surface
// permissions and the raw helper request are preserved (tightening/projection
// belongs to v0.1.2).
//
// Everything here drives the built adapter against an in-memory app-server. It
// checks the actual RPC params and streams, not only exported bindings.
import { CodexChatAdapter } from '../../lib/adapter.js'
import { turnEnvironmentPreface } from '../../lib/request-projection.js'
import { validateNotification, validateRequest, validateResponse } from '../../scripts/lib/codex-schema.mjs'
import { threadResumeResponse, threadStartResponse } from '../../scripts/lib/codex-fixtures.mjs'

let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const waitFor = async (predicate, label, timeoutMs = 1_500) => {
  const until = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= until) {
      check(false, `timed out waiting for ${label}`)
      return false
    }
    await sleep(5)
  }
  return true
}

const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
const assistant = text => ({ role: 'assistant', content: [{ type: 'text', text }] })

/**
 * A schema-checking fake of the narrow CodexAppServer surface used by the adapter.
 * Per-turn behavior comes from an explicit queue; the default turn completes.
 */
class FakeServer {
  constructor(defaultTurn = { kind: 'complete', text: 'ok' }) {
    this.running = true
    this.calls = []
    this.listeners = new Set()
    this.nextThread = 1
    this.nextTurn = 1
    this.threads = new Map()
    this.turns = new Map()
    this.turnQueue = []
    this.defaultTurn = defaultTurn
    this.stopCalls = 0
    this.interrupts = []
    this.deferredStarts = []
  }

  enqueueTurn(action) {
    this.turnQueue.push(action)
  }

  releaseTurnStart(turnId) {
    const entry = this.deferredStarts.find(candidate => candidate.turnId === turnId)
    if (entry === undefined) throw new Error(`no deferred turn/start for ${turnId}`)
    entry.release()
  }

  onNotification(handler) {
    this.listeners.add(handler)
    return () => this.listeners.delete(handler)
  }

  emit(method, params) {
    const invalid = validateNotification(method, params)
    if (invalid.length > 0) {
      failures += 1
      console.log(`FAIL  schema-invalid notification ${method}: ${invalid.join('; ')}`)
    }
    for (const handler of [...this.listeners]) handler(method, params)
  }

  response(method, result) {
    const invalid = validateResponse(method, result)
    if (invalid.length > 0) {
      failures += 1
      console.log(`FAIL  schema-invalid response ${method}: ${invalid.join('; ')}`)
    }
    return result
  }

  finishTurn(turnId, text, status = 'completed', error) {
    const turn = this.turns.get(turnId)
    if (turn === undefined || turn.done) return
    turn.done = true
    if (status === 'completed' && typeof text === 'string' && text.length > 0) {
      this.emit('item/agentMessage/delta', {
        threadId: turn.threadId,
        turnId,
        itemId: 'item-1',
        delta: text,
      })
    }
    if (status === 'completed') {
      const thread = this.threads.get(turn.threadId)
      if (thread !== undefined) thread.latest = { id: turnId, status: 'completed' }
    }
    this.emit('turn/completed', {
      threadId: turn.threadId,
      turn: {
        id: turnId,
        status,
        items: [],
        ...error === undefined ? {} : { error: { message: error } },
      },
    })
  }

  async request(method, params, signal) {
    const call = { method, params, signal }
    this.calls.push(call)
    const invalid = validateRequest(method, params)
    if (invalid.length > 0) {
      failures += 1
      console.log(`FAIL  schema-invalid request ${method}: ${invalid.join('; ')}`)
    }
    if (method === 'thread/start') {
      const id = `thread-${this.nextThread++}`
      call.threadId = id
      this.threads.set(id, { id, cwd: params.cwd ?? '/tmp', ephemeral: params.ephemeral === true, latest: undefined })
      return this.response(method, threadStartResponse(id, {
        cwd: params.cwd ?? '/tmp',
        ephemeral: params.ephemeral === true,
        model: params.model ?? 'gpt-6.3-astra',
      }))
    }
    if (method === 'thread/resume') {
      const thread = this.threads.get(params.threadId)
      if (thread === undefined) throw new Error(`thread not found: ${params.threadId}`)
      return this.response(method, threadResumeResponse(params.threadId, {
        cwd: thread.cwd,
        ephemeral: thread.ephemeral,
      }))
    }
    if (method === 'thread/turns/list') {
      const thread = this.threads.get(params.threadId)
      const latest = thread?.latest
      return this.response(method, {
        data: latest === undefined ? [] : [{ id: latest.id, status: latest.status, items: [] }],
      })
    }
    if (method === 'turn/start') {
      const action = this.turnQueue.shift() ?? this.defaultTurn
      if (action.kind === 'reject') throw new Error(action.message ?? 'turn/start rejected')
      const turnId = `turn-${this.nextTurn++}`
      const turn = { id: turnId, threadId: params.threadId, done: false }
      this.turns.set(turnId, turn)
      call.turnId = turnId
      const result = this.response(method, { turn: { id: turnId, status: 'inProgress', items: [] } })
      if (action.kind === 'complete') {
        this.finishTurn(turnId, action.text ?? 'ok')
        return result
      }
      if (action.kind === 'fail') {
        this.finishTurn(turnId, '', 'failed', action.message ?? 'turn failed')
        return result
      }
      if (action.kind === 'hold') return result
      if (action.kind === 'deferred') {
        return await new Promise((resolve, reject) => {
          let timer
          const entry = {
            turnId,
            settled: false,
            release: () => {
              if (entry.settled) return
              entry.settled = true
              clearTimeout(timer)
              resolve(result)
            },
            expire: () => {
              if (entry.settled) return
              entry.settled = true
              reject(new Error('app-server request timed out: turn/start'))
            },
          }
          timer = setTimeout(entry.expire, action.outerMs ?? 5_000)
          this.deferredStarts.push(entry)
        })
      }
      if (action.kind === 'hang') {
        return await new Promise((_, reject) => {
          const outer = setTimeout(() => reject(new Error('app-server request timed out: turn/start')), action.outerMs ?? 500)
          outer.unref?.()
        })
      }
      throw new Error(`unknown fake turn action: ${action.kind}`)
    }
    if (method === 'turn/interrupt') {
      this.interrupts.push({ threadId: params.threadId, turnId: params.turnId })
      const turn = this.turns.get(params.turnId)
      if (turn !== undefined && !turn.done) this.finishTurn(params.turnId, '', 'interrupted')
      return this.response(method, {})
    }
    if (method === 'thread/delete') {
      this.threads.delete(params.threadId)
      return this.response(method, {})
    }
    if (method === 'threadSection/list') return this.response(method, { data: [] })
    if (method === 'threadSection/create') {
      return this.response(method, { section: { id: 'section-1', name: params.name } })
    }
    if (method === 'thread/section/move') return this.response(method, {})
    throw new Error(`unexpected fake request: ${method}`)
  }

  async stop() {
    this.stopCalls += 1
    this.running = false
    for (const handler of [...this.listeners]) handler('transport/closed', { reason: 'fake child stopped' })
  }
}

function makeHarness(server, options = {}) {
  const stats = { ensureCalls: 0, bindingsReadyCalls: 0, maxThreadsCalls: 0, changes: [] }
  const runtime = {
    cwd: () => options.cwd ?? '/tmp',
    idleRecycleMs: () => options.idleRecycleMs ?? 3_600_000,
    maxThreads: () => {
      stats.maxThreadsCalls += 1
      return options.maxThreads ?? 8
    },
    enabledModels: () => [],
    sessionSurface: options.sessionSurface ?? (() => ({ mode: 'workspace-write', cwd: '/tmp' })),
    threadSection: () => options.threadSection ?? '',
    onBindingChanged: (sessionId, binding) => stats.changes.push({ sessionId, binding }),
    bindingsReady: async () => {
      stats.bindingsReadyCalls += 1
      if (options.bindingsReadyDelayMs !== undefined) await sleep(options.bindingsReadyDelayMs)
    },
    ensureServer: async () => {
      stats.ensureCalls += 1
      return server
    },
    serverStopNotice: () => 'probe stop',
  }
  const adapter = new CodexChatAdapter(
    { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
    () => server,
    {},
    runtime,
    options.idleTimeoutMs ?? 5_000,
    { warn() {}, debug() {} },
  )
  return { adapter, stats }
}

async function drive(adapter, options) {
  let text = ''
  let finish
  let error
  let code
  const chunks = []
  try {
    for await (const chunk of adapter.stream({
      model: 'gpt-6.3-astra',
      signal: options.signal,
      ...options,
    })) {
      chunks.push(chunk.type)
      if (chunk.type === 'text-delta') text += chunk.text
      if (chunk.type === 'finish') finish = chunk.reason
    }
  } catch (failure) {
    error = failure instanceof Error ? failure.message : String(failure)
    code = failure?.code
  }
  return { text, finish, error, code, chunks }
}

const callsOf = (server, method) => server.calls.filter(call => call.method === method)
const turnStarts = server => callsOf(server, 'turn/start')
const inputOf = call => call.params.input[0].text
const ENV = (body, cwd = '/tmp', mode = 'workspace-write') =>
  `${turnEnvironmentPreface({ mode, cwd })}\n\n${body}`
const bindingOf = (adapter, sessionId) => adapter.exportBindings()[sessionId]

/** Count every read of adapter-owned threads/running while a helper runs. */
function guardPrivateMaps(adapter) {
  const counts = { threads: 0, running: 0 }
  const threads = Object.getOwnPropertyDescriptor(adapter, 'threads')
  const running = Object.getOwnPropertyDescriptor(adapter, 'running')
  if (threads === undefined || running === undefined) throw new Error('adapter private maps missing')
  Object.defineProperty(adapter, 'threads', {
    configurable: true,
    get() { counts.threads += 1; return threads.value },
  })
  Object.defineProperty(adapter, 'running', {
    configurable: true,
    get() { counts.running += 1; return running.value },
  })
  return {
    counts,
    restore() {
      Object.defineProperty(adapter, 'threads', threads)
      Object.defineProperty(adapter, 'running', running)
    },
  }
}

/** Commit one ordinary chat turn and return its thread/turn. */
async function commitMain(server, adapter, sessionId, text = 'main answer') {
  server.enqueueTurn({ kind: 'complete', text })
  const before = turnStarts(server).length
  const result = await drive(adapter, { sessionId, messages: [user('question one')] })
  const call = turnStarts(server)[before]
  return { result, threadId: call?.params.threadId }
}

// ---------------------------------------------------------------------------
// 1. Committed chat survives every auxiliary purpose and keeps appending to
//    its original thread with only the new user message.
// ---------------------------------------------------------------------------
{
  const server = new FakeServer()
  const { adapter, stats } = makeHarness(server)
  const main = await commitMain(server, adapter, 'session-main', 'main answer')
  check(main.result.finish?.kind === 'stop', 'ordinary chat commits first', JSON.stringify(main.result))
  const originalBinding = JSON.stringify(bindingOf(adapter, 'session-main'))
  const mainThread = main.threadId
  check(typeof mainThread === 'string', 'main thread was created', String(mainThread))
  const startsBefore = callsOf(server, 'thread/start').length
  const changesBefore = stats.changes.length

  for (const purpose of ['session-title', 'compaction', 'auto-review', 'timeline-report', 'future/unknown-purpose']) {
    const result = await drive(adapter, {
      sessionId: 'session-main',
      purpose,
      messages: [user('question one'), assistant('main answer'), user(`helper ${purpose}`)],
    })
    check(result.finish?.kind === 'stop', `helper ${purpose} completes`, result.error ?? '')
  }
  const newStarts = callsOf(server, 'thread/start').slice(startsBefore)
  check(newStarts.length === 5, 'each auxiliary purpose opened its own ephemeral thread', `${newStarts.length}`)
  check(newStarts.every(call => call.params.ephemeral === true), 'all auxiliary threads are ephemeral')
  const openedIds = newStarts.map(call => call.threadId)
  check(openedIds.every(id => typeof id === 'string') && new Set(openedIds).size === 5,
    'five helper calls received five distinct returned thread ids', openedIds.join(','))
  check(openedIds.every(id => id !== mainThread), 'no auxiliary thread reuses the chat thread', openedIds.join(','))
  const helperTurns = turnStarts(server).slice(-5)
  check(helperTurns.length === 5 && helperTurns.every((call, index) => call.params.threadId === openedIds[index]),
    'each helper turn uses the thread id returned to that same call',
    `${helperTurns.map(call => call.params.threadId).join(',')} vs ${openedIds.join(',')}`)
  check(helperTurns.every(call => call.params.threadId !== mainThread), 'no auxiliary turn is sent to the chat thread')
  check(JSON.stringify(bindingOf(adapter, 'session-main')) === originalBinding, 'auxiliary calls do not rewrite the main binding')
  check(stats.changes.length === changesBefore, 'auxiliary calls emit no binding-change event')
  check(callsOf(server, 'thread/resume').length === 0, 'sequential helpers do not resume the main thread')
  check(callsOf(server, 'thread/delete').length === 0, 'auxiliary calls delete no thread')

  const beforeQ2 = callsOf(server, 'thread/start').length
  server.enqueueTurn({ kind: 'complete', text: 'second answer' })
  const q2 = await drive(adapter, {
    sessionId: 'session-main',
    messages: [user('question one'), assistant('main answer'), user('question two')],
  })
  check(q2.finish?.kind === 'stop', 'ordinary Q2 succeeds after helpers', q2.error ?? '')
  const q2Turn = turnStarts(server).at(-1)
  check(q2Turn?.params.threadId === mainThread, 'Q2 stays on the original main thread', String(q2Turn?.params.threadId))
  check(inputOf(q2Turn) === ENV('question two'), 'Q2 sends only the fresh chat message', JSON.stringify(inputOf(q2Turn)))
  check(callsOf(server, 'thread/start').length === beforeQ2, 'Q2 starts no replacement thread')
  check(callsOf(server, 'thread/resume').length === 0, 'Q2 resumes nothing')
  check(callsOf(server, 'thread/delete').length === 0, 'Q2 deletes nothing')
  check(bindingOf(adapter, 'session-main')?.threadId === mainThread, 'the committed binding still names the main thread')
  check(bindingOf(adapter, 'session-main')?.frontierMessageCount === 3, 'Q2 committed the projected message frontier',
    String(bindingOf(adapter, 'session-main')?.frontierMessageCount))
}

// ---------------------------------------------------------------------------
// 2. A helper that fails or is cancelled still leaves the chat binding intact.
// ---------------------------------------------------------------------------
for (const mode of ['failure', 'cancel']) {
  const server = new FakeServer()
  const { adapter, stats } = makeHarness(server)
  const main = await drive(adapter, { sessionId: `session-${mode}`, messages: [user('question one')] })
  check(main.finish?.kind === 'stop', `${mode}: main committed first`)
  const mainThread = [...new Set(turnStarts(server).map(call => call.params.threadId))][0]
  const beforeBinding = JSON.stringify(bindingOf(adapter, `session-${mode}`))
  const beforeChanges = stats.changes.length
  if (mode === 'failure') server.enqueueTurn({ kind: 'fail', message: 'helper failed' })
  else server.enqueueTurn({ kind: 'hold' })
  const controller = new AbortController()
  const helperPromise = drive(adapter, {
    sessionId: `session-${mode}`,
    purpose: 'session-title',
    signal: controller.signal,
    messages: [user('title request')],
  })
  let helper
  if (mode === 'cancel') {
    await waitFor(() => turnStarts(server).length >= 2, `${mode} helper turn to start`)
    controller.abort()
    helper = await helperPromise
  } else helper = await helperPromise
  if (mode === 'failure') {
    check(helper.code === 'SERVER' && helper.finish === undefined, 'failing helper fails with SERVER, not success',
      `${helper.code}: ${helper.error}`)
  } else {
    check(helper.code === 'ABORTED' && helper.finish === undefined, 'cancelled helper fails with ABORTED, not a successful stop',
      `${helper.code}: ${helper.error}`)
  }
  check(JSON.stringify(bindingOf(adapter, `session-${mode}`)) === beforeBinding, `${mode} helper leaves the main binding byte-identical`)
  check(stats.changes.length === beforeChanges, `${mode} helper emits no binding-change event`)
  server.enqueueTurn({ kind: 'complete', text: 'second answer' })
  const q2 = await drive(adapter, {
    sessionId: `session-${mode}`,
    messages: [user('question one'), assistant('ok'), user('question two')],
  })
  check(q2.finish?.kind === 'stop', `${mode}: Q2 succeeds afterwards`, q2.error ?? '')
  const turn = turnStarts(server).at(-1)
  check(turn?.params.threadId === mainThread, `${mode}: Q2 still appends to the original thread`, String(turn?.params.threadId))
  check(inputOf(turn) === ENV('question two'), `${mode}: Q2 sends only its fresh text`, JSON.stringify(inputOf(turn)))
  check(server.stopCalls === 0, `${mode} helper stops no shared server`)
}

// ---------------------------------------------------------------------------
// 3. Main chat and helper run concurrently on the same sessionId, in either
//    start order. They cannot share a thread or cross-deliver their streams.
// ---------------------------------------------------------------------------
for (const order of ['main-first', 'helper-first']) {
  const server = new FakeServer()
  const { adapter } = makeHarness(server)
  server.enqueueTurn({ kind: 'hold' })
  server.enqueueTurn({ kind: 'hold' })
  const sessionId = `session-${order}`
  const mainAbort = new AbortController()
  const helperAbort = new AbortController()
  const mainOptions = {
    sessionId,
    signal: mainAbort.signal,
    messages: [user('main concurrent question')],
  }
  const helperOptions = {
    sessionId,
    purpose: 'session-title',
    signal: helperAbort.signal,
    messages: [user('helper concurrent task')],
  }
  let mainPromise
  let helperPromise
  if (order === 'main-first') {
    mainPromise = drive(adapter, mainOptions)
    await waitFor(() => turnStarts(server).length === 1, 'main turn to start')
    helperPromise = drive(adapter, helperOptions)
  } else {
    helperPromise = drive(adapter, helperOptions)
    await waitFor(() => turnStarts(server).length === 1, 'helper turn to start')
    mainPromise = drive(adapter, mainOptions)
  }
  const bothStarted = await waitFor(() => turnStarts(server).length === 2, 'both concurrent turns to start')
  if (!bothStarted) {
    for (const turn of server.turns.values()) if (!turn.done) server.finishTurn(turn.id, 'settled')
    await Promise.allSettled([mainPromise, helperPromise].filter(Boolean))
    check(false, `${order}: main and helper start concurrently without a lock rejection`)
    continue
  }
  const [helperCall, mainCall] = order === 'main-first'
    ? [turnStarts(server)[1], turnStarts(server)[0]]
    : [turnStarts(server)[0], turnStarts(server)[1]]
  check(helperCall.params.threadId !== mainCall.params.threadId, `${order}: main and helper use different threads`,
    `${helperCall.params.threadId} / ${mainCall.params.threadId}`)
  const helperTurnId = [...server.turns.values()].find(turn => turn.threadId === helperCall.params.threadId)?.id
  const mainTurnId = [...server.turns.values()].find(turn => turn.threadId === mainCall.params.threadId)?.id
  server.finishTurn(helperTurnId, 'helper text', 'completed')
  const helper = await helperPromise
  check(helper.finish?.kind === 'stop' && helper.text === 'helper text', `${order}: helper completes independently`,
    helper.error ?? JSON.stringify(helper.text))
  check(server.turns.get(mainTurnId)?.done === false, `${order}: main is still running after helper completes`)
  server.finishTurn(mainTurnId, 'main text', 'completed')
  const main = await mainPromise
  check(main.finish?.kind === 'stop' && main.text === 'main text', `${order}: main completes independently`,
    main.error ?? JSON.stringify(main.text))
  check(callsOf(server, 'thread/start').length === 2, `${order}: exactly one thread per request`)
  check(callsOf(server, 'thread/resume').length === 0, `${order}: no cross-thread resume`)
  check(server.stopCalls === 0, `${order}: no shared stop`)
  check(server.interrupts.length === 0, `${order}: neither side interrupts the other`)
  check(bindingOf(adapter, sessionId)?.threadId === mainCall.params.threadId, `${order}: main thread committed`)
  server.enqueueTurn({ kind: 'complete', text: 'ok' })
  const next = await drive(adapter, {
    sessionId,
    messages: [user('main concurrent question'), assistant('main text'), user('follow-up')],
  })
  check(next.finish?.kind === 'stop', `${order}: next main turn succeeds`, next.error ?? '')
  check(turnStarts(server).at(-1)?.params.threadId === mainCall.params.threadId,
    `${order}: next main turn stays on the main thread`)
  check(inputOf(turnStarts(server).at(-1)) === ENV('follow-up'), `${order}: next main turn carries only fresh text`)
}

// ---------------------------------------------------------------------------
// 3b. A helper never touches chat-owned threads/running/maxThreads on any
//     completion path. Reading those maps would make a pooled/ephemeral helper
//     observable even when it leaves the main binding unchanged afterward.
// ---------------------------------------------------------------------------
for (const mode of ['success', 'failure', 'cancel']) {
  const server = new FakeServer()
  const { adapter, stats } = makeHarness(server, { maxThreads: 1 })
  if (mode === 'failure') server.enqueueTurn({ kind: 'fail', message: 'private-map helper failed' })
  if (mode === 'cancel') server.enqueueTurn({ kind: 'hold' })
  const guard = guardPrivateMaps(adapter)
  const maxBefore = stats.maxThreadsCalls
  const controller = new AbortController()
  const helperPromise = drive(adapter, {
    sessionId: `session-private-${mode}`,
    purpose: 'session-title',
    ...mode === 'cancel' ? { signal: controller.signal } : {},
    messages: [user(`private map helper ${mode}`)],
  })
  let helper
  if (mode === 'cancel') {
    await waitFor(() => turnStarts(server).length === 1, `${mode} private-map helper to start`)
    controller.abort()
    helper = await helperPromise
  } else {
    helper = await helperPromise
  }
  const accesses = {
    threads: guard.counts.threads,
    running: guard.counts.running,
    maxThreads: stats.maxThreadsCalls - maxBefore,
  }
  guard.restore()
  check(mode === 'success'
    ? helper.finish?.kind === 'stop'
    : mode === 'failure'
      ? helper.code === 'SERVER'
      : helper.code === 'ABORTED',
  `private-map ${mode}: helper reaches its expected outcome`, helper.error ?? helper.finish?.kind ?? '')
  check(accesses.threads === 0 && accesses.running === 0 && accesses.maxThreads === 0,
    `private-map ${mode}: helper reads no threads/running/maxThreads`,
    JSON.stringify(accesses))
  check(bindingOf(adapter, `session-private-${mode}`) === undefined,
    `private-map ${mode}: helper creates no binding`)
  check(callsOf(server, 'thread/delete').length === 0,
    `private-map ${mode}: helper deletes nothing`)
  check(server.stopCalls === 0, `private-map ${mode}: helper stops no shared server`)
}

// ---------------------------------------------------------------------------
// 3c. A helper must not release another request's running lock. With main
//     still active, a third ordinary request is rejected with zero new RPC;
//     the original main later commits exactly once.
// ---------------------------------------------------------------------------
for (const mode of ['success', 'failure', 'cancel']) {
  const server = new FakeServer()
  const { adapter, stats } = makeHarness(server, { idleTimeoutMs: 10_000 })
  const sessionId = `session-lock-leak-${mode}`
  server.enqueueTurn({ kind: 'hold' })
  const mainPromise = drive(adapter, { sessionId, messages: [user('main held open')] })
  await waitFor(() => turnStarts(server).length === 1, `${mode}: main lock-holder to start`)
  const mainCall = turnStarts(server)[0]
  if (mode === 'failure') server.enqueueTurn({ kind: 'fail', message: 'lock helper failed' })
  if (mode === 'cancel') server.enqueueTurn({ kind: 'hold' })
  const controller = new AbortController()
  const helperPromise = drive(adapter, {
    sessionId,
    purpose: 'session-title',
    ...mode === 'cancel' ? { signal: controller.signal } : {},
    messages: [user(`lock-leak helper ${mode}`)],
  })
  await waitFor(() => turnStarts(server).length === 2, `${mode}: helper alongside held main`)
  if (mode === 'cancel') controller.abort()
  const helper = await helperPromise
  check(mode === 'success'
    ? helper.finish?.kind === 'stop'
    : mode === 'failure'
      ? helper.code === 'SERVER'
      : helper.code === 'ABORTED',
  `lock-leak ${mode}: helper settles before main`, helper.error ?? helper.finish?.kind ?? '')
  check(server.turns.get(mainCall.turnId)?.done === false,
    `lock-leak ${mode}: helper completion leaves the main turn open`)

  const callsAfterHelper = server.calls.length
  const third = await drive(adapter, { sessionId, messages: [user('third while main is still running')] })
  check(third.code === 'INVALID_REQUEST' && third.finish === undefined,
    `lock-leak ${mode}: third same-session chat is rejected with INVALID_REQUEST`,
    `${third.code}: ${third.error}`)
  check(server.calls.length === callsAfterHelper,
    `lock-leak ${mode}: rejected third chat sends zero new RPC`,
    `${callsAfterHelper} -> ${server.calls.length}`)
  check(server.turns.get(mainCall.turnId)?.done === false,
    `lock-leak ${mode}: rejected third chat leaves the original main running`)

  server.finishTurn(mainCall.turnId, 'original main completed')
  const main = await mainPromise
  const sessionChanges = stats.changes.filter(change => change.sessionId === sessionId)
  check(main.finish?.kind === 'stop' && main.text === 'original main completed',
    `lock-leak ${mode}: original main still completes normally`, main.error ?? main.text)
  check(bindingOf(adapter, sessionId)?.threadId === mainCall.params.threadId,
    `lock-leak ${mode}: original main remains the committed thread`)
  check(sessionChanges.length === 1,
    `lock-leak ${mode}: original main commits exactly once`, String(sessionChanges.length))
}

// ---------------------------------------------------------------------------
// 4. bindingsReady is a chat concern only.
// ---------------------------------------------------------------------------
{
  const server = new FakeServer()
  const { adapter, stats } = makeHarness(server, { bindingsReadyDelayMs: 300 })
  const startedAt = Date.now()
  const result = await drive(adapter, {
    sessionId: 'session-loading',
    purpose: 'session-title',
    messages: [user('title during binding load')],
  })
  const elapsed = Date.now() - startedAt
  check(result.finish?.kind === 'stop', 'helper completes while bindings are loading', result.error ?? '')
  check(stats.bindingsReadyCalls === 0, 'helper never waits on bindingsReady', String(stats.bindingsReadyCalls))
  check(elapsed < 280, 'helper does not burn the binding-load delay', `${elapsed}ms`)
  check(bindingOf(adapter, 'session-loading') === undefined, 'helper creates no binding while loading')
}

// ---------------------------------------------------------------------------
// 5. maxThreads=1 with a live main turn: helper is not pooled and cannot evict.
// ---------------------------------------------------------------------------
pool: {
  const server = new FakeServer()
  const { adapter } = makeHarness(server, { maxThreads: 1 })
  server.enqueueTurn({ kind: 'hold' })
  server.enqueueTurn({ kind: 'hold' })
  const sessionId = 'session-pool'
  const mainAbort = new AbortController()
  const helperAbort = new AbortController()
  const mainPromise = drive(adapter, {
    sessionId,
    signal: mainAbort.signal,
    messages: [user('pool main')],
  })
  await waitFor(() => turnStarts(server).length === 1, 'pool main turn')
  const mainThread = turnStarts(server)[0].params.threadId
  const helperPromise = drive(adapter, {
    sessionId,
    purpose: 'session-title',
    signal: helperAbort.signal,
    messages: [user('pool helper')],
  })
  const helperStarted = await waitFor(() => turnStarts(server).length === 2, 'pool helper turn')
  if (!helperStarted) {
    for (const turn of server.turns.values()) if (!turn.done) server.finishTurn(turn.id, 'settled')
    await Promise.allSettled([mainPromise, helperPromise])
    check(false, 'pool helper starts while main is in flight')
    break pool
  }
  const helperThread = turnStarts(server)[1].params.threadId
  const helperTurn = [...server.turns.values()].find(turn => turn.threadId === helperThread)
  server.finishTurn(helperTurn.id, 'helper ok')
  const helper = await helperPromise
  check(helper.finish?.kind === 'stop', 'pool helper completes', helper.error ?? '')
  check(callsOf(server, 'thread/start').length === 2, 'pool helper keeps its own thread')
  const mainTurn = [...server.turns.values()].find(turn => turn.threadId === mainThread)
  server.finishTurn(mainTurn.id, 'main ok')
  const main = await mainPromise
  check(main.finish?.kind === 'stop', 'pool main still completes', main.error ?? '')
  check(bindingOf(adapter, sessionId)?.threadId === mainThread, 'pool main binding survived helper')
  check(server.stopCalls === 0, 'pool case stops nothing')
  server.enqueueTurn({ kind: 'complete', text: 'next ok' })
  const next = await drive(adapter, { sessionId, messages: [user('pool main'), assistant('main ok'), user('pool next')] })
  check(next.finish?.kind === 'stop', 'pool follow-up succeeds', next.error ?? '')
  check(turnStarts(server).at(-1)?.params.threadId === mainThread, 'pool follow-up reuses main thread')
}

// ---------------------------------------------------------------------------
// 6. threadSection names are for chat threads; helper opens unfilled and no
//    section RPC is issued for it. Plain sessionless ephemeral is also unfiled.
// ---------------------------------------------------------------------------
{
  const server = new FakeServer()
  const { adapter } = makeHarness(server, { threadSection: 'DSH' })
  const result = await drive(adapter, {
    sessionId: 'session-section',
    purpose: 'session-title',
    messages: [user('helper with section configured')],
  })
  check(result.finish?.kind === 'stop', 'section helper completes', result.error ?? '')
  check(callsOf(server, 'thread/start')[0]?.params.ephemeral === true, 'section helper uses ephemeral thread')
  const sectionCalls = server.calls.filter(call => call.method.startsWith('threadSection/') || call.method === 'thread/section/move')
  check(sectionCalls.length === 0, 'helper issues no section RPC', sectionCalls.map(call => call.method).join(','))
  check(callsOf(server, 'thread/delete').length === 0, 'section helper deletes nothing')
}
{
  const server = new FakeServer()
  const { adapter, stats } = makeHarness(server, { threadSection: 'DSH' })
  const result = await drive(adapter, { messages: [user('plain sessionless task')] })
  const sectionCalls = server.calls.filter(call => call.method.startsWith('threadSection/') || call.method === 'thread/section/move')
  check(result.finish?.kind === 'stop', 'plain sessionless turn completes', result.error ?? '')
  check(callsOf(server, 'thread/start')[0]?.params.ephemeral === true, 'sessionless chat opens an ephemeral thread')
  check(sectionCalls.length === 0, 'sessionless chat issues no section RPC', sectionCalls.map(call => call.method).join(','))
  check(stats.changes.length === 0 && Object.keys(adapter.exportBindings()).length === 0,
    'sessionless chat creates no binding or binding-change event')
  check(callsOf(server, 'thread/delete').length === 0, 'sessionless chat deletes nothing')
}

// ---------------------------------------------------------------------------
// 7. Missing/unknown session surface fails before any server/RPC.
// ---------------------------------------------------------------------------
for (const [label, sessionSurface] of [
  ['missing', () => undefined],
  ['unknown mode', () => ({ mode: 'unknown-mode', cwd: '/tmp' })],
]) {
  const server = new FakeServer()
  const { adapter, stats } = makeHarness(server, { sessionSurface })
  const result = await drive(adapter, {
    sessionId: 'session-bad',
    purpose: 'session-title',
    messages: [user('title task')],
  })
  check(result.code === 'INVALID_REQUEST', `helper rejects ${label} surface before RPC`, `${result.code}: ${result.error}`)
  check(server.calls.length === 0, `${label}: helper sends no RPC`)
  check(stats.ensureCalls === 0, `${label}: helper starts no server`)
  check(server.stopCalls === 0, `${label}: helper stops nothing`)
}

// ---------------------------------------------------------------------------
// 8. v0.1.2 keeps helper ownership isolation, forces read-only execution in the
//    resolved cwd, preserves producer base instructions and adds turn environment.
// ---------------------------------------------------------------------------
{
  const server = new FakeServer()
  const { adapter } = makeHarness(server, {
    sessionSurface: sessionId => sessionId === 'session-deep'
      ? { mode: 'danger-full-access', cwd: '/work/deep' }
      : { mode: 'workspace-write', cwd: '/tmp' },
  })
  const result = await drive(adapter, {
    sessionId: 'session-deep',
    purpose: 'session-title',
    system: 'helper raw system',
    messages: [user('title task')],
  })
  check(result.finish?.kind === 'stop', 'surface-preserving helper completes', result.error ?? '')
  const start = callsOf(server, 'thread/start')[0]
  const turn = turnStarts(server)[0]
  check(start?.params.ephemeral === true, 'helper thread is ephemeral')
  check(start?.params.cwd === '/work/deep', 'helper thread uses resolved cwd', String(start?.params.cwd))
  check(start?.params.sandbox === 'read-only', 'helper thread forces read-only sandbox',
    String(start?.params.sandbox))
  check(start?.params.approvalPolicy === 'never', 'helper thread uses approvalPolicy never')
  check(start?.params.baseInstructions === 'helper raw system', 'helper preserves raw base instructions',
    JSON.stringify(start?.params.baseInstructions))
  check(turn?.params.cwd === '/work/deep', 'helper turn uses resolved cwd', String(turn?.params.cwd))
  check(turn?.params.sandboxPolicy?.type === 'readOnly' && turn.params.sandboxPolicy.networkAccess === false,
    'helper turn forces readOnly/no-network policy', JSON.stringify(turn?.params.sandboxPolicy))
  check(turn?.params.runtimeWorkspaceRoots?.join(',') === '/work/deep', 'helper turn replaces runtime roots with cwd')
  check(turn?.params.approvalPolicy === 'never', 'helper turn uses approvalPolicy never')
  check(inputOf(turn) === ENV('User: title task', '/work/deep', 'read-only'),
    'helper turn carries read-only environment preface and raw task text',
    JSON.stringify(inputOf(turn)))
  check(inputOf(turn).startsWith(turnEnvironmentPreface({ mode: 'read-only', cwd: '/work/deep' })),
    'helper adds the exact read-only environment note')
  check(!inputOf(turn).includes('[Codex route capabilities]'), 'helper adds no chat capability note')
  check(bindingOf(adapter, 'session-deep') === undefined, 'helper leaves no persisted surface binding')
}

// 8b. A helper keeps the complete raw request: options.system + leading system +
// ordinary history + its own instruction. Exact wire text catches both dropped
// leading system messages and a helper that only sends its final message.
{
  const server = new FakeServer()
  const { adapter } = makeHarness(server)
  const result = await drive(adapter, {
    sessionId: 'session-helper-transcript',
    purpose: 'compaction',
    system: 'options system',
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'leading system instructions' }] },
      user('q1'),
      assistant('a1'),
      user('helper instruction'),
    ],
  })
  check(result.finish?.kind === 'stop', 'full-transcript helper completes', result.error ?? '')
  const start = callsOf(server, 'thread/start')[0]
  const turn = turnStarts(server)[0]
  check(start?.params.baseInstructions === 'options system\n\nleading system instructions',
    'helper base keeps options.system and leading system messages verbatim',
    JSON.stringify(start?.params.baseInstructions))
  check(inputOf(turn) === ENV('User: q1\n\nAssistant: a1\n\nUser: helper instruction', '/tmp', 'read-only'),
    'helper input keeps all raw history plus only the read-only preface',
    JSON.stringify(inputOf(turn)))
}

// ---------------------------------------------------------------------------
// 9. Double deadline: adapter timeout before app-server timeout late turnId is
//    interrupted; after app-server timeout no id exists, but shared child stays.
// ---------------------------------------------------------------------------
{
  const server = new FakeServer()
  const { adapter, stats } = makeHarness(server, { idleTimeoutMs: 80 })
  server.enqueueTurn({ kind: 'complete', text: 'main answer' })
  const first = await drive(adapter, { sessionId: 'session-late', messages: [user('question one')] })
  check(first.finish?.kind === 'stop', 'late case: ordinary main committed before helper')
  const mainThread = turnStarts(server)[0].params.threadId
  const beforeBinding = JSON.stringify(bindingOf(adapter, 'session-late'))
  const changesBefore = stats.changes.length
  server.enqueueTurn({ kind: 'deferred', outerMs: 1_000 })
  const helperPromise = drive(adapter, {
    sessionId: 'session-late',
    purpose: 'session-title',
    messages: [user('title times out then answers late')],
  })
  await waitFor(() => server.deferredStarts.length === 1, 'late helper turn/start pending')
  const lateCall = turnStarts(server).at(-1)
  const helper = await helperPromise
  check(helper.code === 'TIMEOUT', 'late-response helper reports TIMEOUT at adapter deadline', `${helper.code}: ${helper.error}`)
  check(server.deferredStarts[0]?.settled === false, 'helper returns before the deferred turn/start response is released')
  check(JSON.stringify(bindingOf(adapter, 'session-late')) === beforeBinding,
    'timed-out helper leaves the committed main binding byte-identical')
  check(stats.changes.length === changesBefore, 'timed-out helper emits no binding-change event')
  check(server.interrupts.length === 0, 'no interrupt is sent before the late turn id exists')
  server.releaseTurnStart(lateCall.turnId)
  await waitFor(() => server.interrupts.length === 1, 'late turnId interrupt')
  const interrupt = server.interrupts[0]
  check(interrupt?.threadId === lateCall.params.threadId && interrupt?.turnId === lateCall.turnId,
    'late interrupt uses exactly the returned helper thread id and late turn id',
    `${JSON.stringify(interrupt)} expected ${JSON.stringify({ threadId: lateCall.params.threadId, turnId: lateCall.turnId })}`)
  check(server.stopCalls === 0, 'helper timeout calls no server.stop')
  check(server.running === true, 'shared server remains running after helper deadline')
  check(callsOf(server, 'thread/delete').length === 0, 'timed-out helper deletes no thread')
  check(JSON.stringify(bindingOf(adapter, 'session-late')) === beforeBinding,
    'late interrupt also leaves the main binding byte-identical')
  server.enqueueTurn({ kind: 'complete', text: 'second answer' })
  const q2 = await drive(adapter, {
    sessionId: 'session-late',
    messages: [user('question one'), assistant('main answer'), user('question two')],
  })
  check(q2.finish?.kind === 'stop', 'main Q2 succeeds after helper timeout', q2.error ?? '')
  const q2Turn = turnStarts(server).at(-1)
  check(q2Turn?.params.threadId === mainThread && inputOf(q2Turn) === ENV('question two'),
    'Q2 appends only its fresh text to the original main thread after helper timeout',
    `${q2Turn?.params.threadId} ${JSON.stringify(inputOf(q2Turn))}`)
  check(bindingOf(adapter, 'session-late')?.threadId === mainThread, 'main binding still names its original thread')
  check(server.stopCalls === 0, 'main success after helper timeout leaves stop count at zero')
}

{
  const server = new FakeServer()
  const { adapter, stats } = makeHarness(server, { idleTimeoutMs: 80 })
  server.enqueueTurn({ kind: 'complete', text: 'main answer' })
  const first = await drive(adapter, { sessionId: 'session-outer-timeout', messages: [user('question one')] })
  check(first.finish?.kind === 'stop', 'outer-timeout case: main committed before helper')
  const mainThread = turnStarts(server)[0].params.threadId
  const beforeBinding = JSON.stringify(bindingOf(adapter, 'session-outer-timeout'))
  const changesBefore = stats.changes.length
  server.enqueueTurn({ kind: 'deferred', outerMs: 150 })
  const helper = await drive(adapter, {
    sessionId: 'session-outer-timeout',
    purpose: 'compaction',
    messages: [user('helper whose request header times out first')],
  })
  check(helper.code === 'TIMEOUT', 'outer-timeout helper still reports TIMEOUT', `${helper.code}: ${helper.error}`)
  await waitFor(() => server.deferredStarts[0]?.settled === true, 'app-server outer timeout')
  check(server.stopCalls === 0, 'outer-timeout helper never stops the shared server')
  check(server.interrupts.length === 0, 'outer-timeout helper has no turn id to interrupt')
  check(server.running === true, 'shared server stays alive beyond the outer timeout')
  check(callsOf(server, 'thread/delete').length === 0, 'outer-timeout helper deletes no thread')
  check(JSON.stringify(bindingOf(adapter, 'session-outer-timeout')) === beforeBinding
    && stats.changes.length === changesBefore,
  'outer-timeout helper leaves the committed binding and change log untouched')
  server.enqueueTurn({ kind: 'complete', text: 'second answer' })
  const q2 = await drive(adapter, {
    sessionId: 'session-outer-timeout',
    messages: [user('question one'), assistant('main answer'), user('question two')],
  })
  check(q2.finish?.kind === 'stop', 'main Q2 succeeds after helper outer timeout', q2.error ?? '')
  const q2Turn = turnStarts(server).at(-1)
  check(q2Turn?.params.threadId === mainThread && inputOf(q2Turn) === ENV('question two'),
    'Q2 appends only its fresh text to the original thread after helper outer timeout',
    `${q2Turn?.params.threadId} ${JSON.stringify(inputOf(q2Turn))}`)
}

// 9b. A helper timeout while a main turn is active cannot stop the child,
//     dirty the binding or disturb the running chat turn.
{
  const server = new FakeServer()
  const { adapter, stats } = makeHarness(server, { idleTimeoutMs: 80 })
  server.enqueueTurn({ kind: 'hold' })
  server.enqueueTurn({ kind: 'deferred', outerMs: 1_000 })
  const sessionId = 'session-timeout-while-main-active'
  const mainAbort = new AbortController()
  const helperAbort = new AbortController()
  const mainPromise = drive(adapter, { sessionId, signal: mainAbort.signal, messages: [user('main is busy')] })
  await waitFor(() => turnStarts(server).length === 1, 'timeout-while-main main turn')
  const mainCall = turnStarts(server)[0]
  // Keep the main turn's idle watchdog alive while the helper's timeout fires.
  const keepAlive = setInterval(() => {
    server.emit('item/agentMessage/delta', {
      threadId: mainCall.params.threadId, turnId: mainCall.turnId, itemId: 'keep-alive', delta: '',
    })
  }, 20)
  let helper
  let main
  try {
    const helperPromise = drive(adapter, {
      sessionId,
      purpose: 'auto-review',
      signal: helperAbort.signal,
      messages: [user('helper times out while main runs')],
    })
    await waitFor(() => server.deferredStarts.length === 1, 'timeout-while-main helper pending')
    const helperCall = turnStarts(server).at(-1)
    helper = await helperPromise
    check(helper.code === 'TIMEOUT', 'helper with active main reports TIMEOUT', `${helper.code}: ${helper.error}`)
    check(bindingOf(adapter, sessionId) === undefined, 'timed-out helper with uncommitted main creates no binding')
    check(stats.changes.length === 0, 'timed-out helper emits no binding-change event for active main')
    check(server.turns.get(mainCall.turnId)?.done === false, 'helper timeout leaves the main turn open')
    check(server.stopCalls === 0, 'helper timeout with active main stops no shared server')
    server.releaseTurnStart(helperCall.turnId)
    await waitFor(() => server.interrupts.length === 1, 'timeout-while-main late interrupt')
    check(server.interrupts[0]?.threadId === helperCall.params.threadId
      && server.interrupts[0]?.turnId === helperCall.turnId,
    'timeout-while-main interrupt names exactly the helper late turn',
    JSON.stringify(server.interrupts[0]))
    check(server.turns.get(mainCall.turnId)?.done === false, 'late helper interrupt does not touch main turn')
    server.finishTurn(mainCall.turnId, 'main still finishes')
    main = await mainPromise
    check(main.finish?.kind === 'stop' && main.text === 'main still finishes',
      'main finishes normally after helper timeout', main.error ?? main.text)
    check(bindingOf(adapter, sessionId)?.threadId === mainCall.params.threadId,
      'main commits its own thread after helper timeout')
  } finally {
    clearInterval(keepAlive)
  }
  check(server.stopCalls === 0, 'running main leaves shared stop count at zero')
  check(server.interrupts.length === 1 && server.interrupts[0].turnId !== mainCall.turnId,
    'the only interrupt belongs to the helper, never the main turn')
}

// 9c. Cancellation arrives before turn/start returns an id: the helper aborts
//     without stopping the child, and the late id is still interrupted alone.
{
  const server = new FakeServer()
  const { adapter, stats } = makeHarness(server, { idleTimeoutMs: 80 })
  server.enqueueTurn({ kind: 'deferred', outerMs: 1_000 })
  const controller = new AbortController()
  const helperPromise = drive(adapter, {
    sessionId: 'session-cancel-before-id',
    purpose: 'auto-review',
    signal: controller.signal,
    messages: [user('cancel before turn id')],
  })
  await waitFor(() => server.deferredStarts.length === 1, 'cancel-before-id turn/start pending')
  const lateCall = turnStarts(server)[0]
  controller.abort()
  const helper = await helperPromise
  check(helper.code === 'ABORTED' && helper.finish === undefined,
    'pre-id cancellation fails with ABORTED before any turn id is returned', `${helper.code}: ${helper.error}`)
  check(server.interrupts.length === 0, 'pre-id cancellation cannot interrupt a turn it cannot name yet')
  check(server.deferredStarts[0]?.settled === false, 'pre-id cancellation returns before the late reply')
  check(server.stopCalls === 0 && server.running === true, 'pre-id cancellation stops no shared server')
  server.releaseTurnStart(lateCall.turnId)
  await waitFor(() => server.interrupts.length === 1, 'pre-id late turn interrupt')
  check(server.interrupts[0]?.threadId === lateCall.params.threadId
    && server.interrupts[0]?.turnId === lateCall.turnId,
  'pre-id cancellation interrupts exactly its late helper turn',
  JSON.stringify(server.interrupts[0]))
  check(stats.changes.length === 0 && Object.keys(adapter.exportBindings()).length === 0,
    'pre-id cancellation touches no binding or binding-change callback')
  check(callsOf(server, 'thread/delete').length === 0, 'pre-id cancellation deletes no thread')
  server.enqueueTurn({ kind: 'complete', text: 'main after pre-id cancel' })
  const main = await drive(adapter, { sessionId: 'session-cancel-before-id', messages: [user('main after cancel')] })
  check(main.finish?.kind === 'stop' && main.text === 'main after pre-id cancel',
    'main can use the same shared server after pre-id helper cancellation', main.error ?? main.text)
}

// Ordinary chat keeps its own timeout policy. This is the contrast that makes
// the helper-specific no-stop assertions meaningful.
{
  const server = new FakeServer()
  const { adapter } = makeHarness(server, { idleTimeoutMs: 80 })
  server.enqueueTurn({ kind: 'hang', outerMs: 500 })
  const result = await drive(adapter, { sessionId: 'session-normal-timeout', messages: [user('normal timeout')] })
  check(result.code === 'TIMEOUT', 'ordinary chat timeout still reports TIMEOUT', `${result.code}: ${result.error}`)
  check(server.stopCalls === 0, 'ordinary chat timeout isolates shared instance instead of stopping its child (Step 15c)', String(server.stopCalls))
}

// ---------------------------------------------------------------------------
// 10. Cancellation is directional: helper abort leaves main alive and vice
//     versa. Each interrupt names only the cancelled turn.
// ---------------------------------------------------------------------------
{
  const server = new FakeServer()
  const { adapter } = makeHarness(server)
  server.enqueueTurn({ kind: 'hold' })
  server.enqueueTurn({ kind: 'hold' })
  const sessionId = 'session-cancel-helper'
  const mainAbort = new AbortController()
  const helperAbort = new AbortController()
  const mainPromise = drive(adapter, { sessionId, signal: mainAbort.signal, messages: [user('main held')] })
  await waitFor(() => turnStarts(server).length === 1, 'cancel-helper main start')
  const mainThread = turnStarts(server)[0].params.threadId
  const helperPromise = drive(adapter, {
    sessionId, signal: helperAbort.signal, purpose: 'session-title', messages: [user('helper held')],
  })
  await waitFor(() => turnStarts(server).length === 2, 'cancel-helper helper start')
  const helperCall = turnStarts(server)[1]
  const helperThread = helperCall.params.threadId
  helperAbort.abort()
  const helper = await helperPromise
  check(helper.code === 'ABORTED' || helper.finish?.kind === 'aborted', 'cancelled helper reports aborted',
    `${helper.code}: ${helper.error}`)
  check(server.interrupts.length === 1
    && server.interrupts[0].threadId === helperThread
    && server.interrupts[0].turnId === helperCall.turnId,
  'helper abort interrupts exactly the helper thread and turn id',
  `${JSON.stringify(server.interrupts)} expected turnId=${helperCall.turnId}`)
  const mainTurn = [...server.turns.values()].find(turn => turn.threadId === mainThread)
  check(mainTurn?.done === false, 'main turn is still open after helper abort')
  server.finishTurn(mainTurn.id, 'main survives cancel')
  const main = await mainPromise
  check(main.finish?.kind === 'stop' && main.text === 'main survives cancel',
    'main succeeds after helper abort', main.error ?? main.text)
  check(bindingOf(adapter, sessionId)?.threadId === mainThread, 'main binding intact after helper abort')
  check(server.stopCalls === 0, 'helper abort stops nothing')
}

{
  const server = new FakeServer()
  const { adapter } = makeHarness(server)
  server.enqueueTurn({ kind: 'hold' })
  server.enqueueTurn({ kind: 'hold' })
  const sessionId = 'session-cancel-main'
  const mainAbort = new AbortController()
  const helperAbort = new AbortController()
  const mainPromise = drive(adapter, { sessionId, signal: mainAbort.signal, messages: [user('main to cancel')] })
  await waitFor(() => turnStarts(server).length === 1, 'cancel-main main start')
  const mainThread = turnStarts(server)[0].params.threadId
  const helperPromise = drive(adapter, {
    sessionId, purpose: 'session-title', signal: helperAbort.signal, messages: [user('helper survives')],
  })
  await waitFor(() => turnStarts(server).length === 2, 'cancel-main helper start')
  const helperThread = turnStarts(server)[1].params.threadId
  const mainCall = turnStarts(server)[0]
  mainAbort.abort()
  const main = await mainPromise
  check(main.code === 'ABORTED' || main.finish?.kind === 'aborted', 'cancelled main reports aborted',
    `${main.code}: ${main.error}`)
  check(server.interrupts.length === 1
    && server.interrupts[0].threadId === mainThread
    && server.interrupts[0].turnId === mainCall.turnId,
  'main abort interrupts exactly the main thread and turn id',
  `${JSON.stringify(server.interrupts)} expected turnId=${mainCall.turnId}`)
  const helperTurn = [...server.turns.values()].find(turn => turn.threadId === helperThread)
  check(helperTurn?.done === false, 'helper turn is still open after main abort')
  server.finishTurn(helperTurn.id, 'helper survives cancel')
  const helper = await helperPromise
  check(helper.finish?.kind === 'stop' && helper.text === 'helper survives cancel',
    'helper succeeds after main abort', helper.error ?? helper.text)
  check(bindingOf(adapter, sessionId) === undefined, 'aborted main commits no binding')
  check(server.stopCalls === 0, 'main abort stops no shared server')
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`)
process.exitCode = failures === 0 ? 0 : 1
