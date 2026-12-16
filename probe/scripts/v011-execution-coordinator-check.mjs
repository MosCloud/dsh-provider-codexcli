#!/usr/bin/env node
// Step 3A: shared session gate, cross-adapter attempted-dirty enforcement,
// durable binding commit/fence integration, server-generation validation and
// recovery snapshots. Uses a deterministic in-memory Codex child only.
import {
  mkdir as fsMkdir, readFile as fsReadFile, rename as fsRename,
  rm as fsRm, writeFile as fsWriteFile,
} from 'node:fs/promises'
import { rmSync } from 'node:fs'
import { join } from 'node:path'

import { CodexChatAdapter } from '../../lib/adapter.js'
import { turnEnvironmentPreface } from '../../lib/request-projection.js'
import { BindingStore } from '../../lib/binding-store.js'
import { SessionCoordinator } from '../../lib/session-coordinator.js'
import { validateNotification, validateRequest, validateResponse } from '../../scripts/lib/codex-schema.mjs'
import { threadResumeResponse, threadStartResponse } from '../../scripts/lib/codex-fixtures.mjs'

let failures = 0
const ENV = body => `${turnEnvironmentPreface({ mode: 'read-only', cwd: '/tmp' })}\n\n${body}`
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

class FakeServer {
  constructor() {
    this.running = true
    this.calls = []
    this.listeners = new Set()
    this.nextThread = 1
    this.nextTurn = 1
    this.threads = new Map()
    this.turns = new Map()
    this.turnQueue = []
    this.stopCalls = 0
    this.interrupts = []
    this.deleted = []
    this.failTurnList = false
  }

  enqueueTurn(action) {
    this.turnQueue.push(action)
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
        threadId: turn.threadId, turnId, itemId: 'item-1', delta: text,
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

  async request(method, params) {
    const call = { method, params }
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
        cwd: params.cwd ?? '/tmp', ephemeral: params.ephemeral === true,
        model: params.model ?? 'gpt-6.3-astra',
      }))
    }
    if (method === 'thread/resume') {
      const thread = this.threads.get(params.threadId)
      if (thread === undefined) throw new Error(`thread not found: ${params.threadId}`)
      return this.response(method, threadResumeResponse(params.threadId, {
        cwd: thread.cwd, ephemeral: thread.ephemeral,
      }))
    }
    if (method === 'thread/turns/list') {
      if (this.failTurnList) throw new Error('fake thread/turns/list unavailable')
      const latest = this.threads.get(params.threadId)?.latest
      return this.response(method, {
        data: latest === undefined ? [] : [{ id: latest.id, status: latest.status, items: [] }],
      })
    }
    if (method === 'turn/start') {
      const action = this.turnQueue.shift() ?? { kind: 'complete', text: 'ok' }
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
        this.finishTurn(turnId, '', 'failed', action.message ?? 'failed')
        return result
      }
      if (action.kind === 'hold') return result
      throw new Error(`unknown fake action ${action.kind}`)
    }
    if (method === 'turn/interrupt') {
      this.interrupts.push({ threadId: params.threadId, turnId: params.turnId })
      const turn = this.turns.get(params.turnId)
      if (turn !== undefined && !turn.done) this.finishTurn(params.turnId, '', 'interrupted')
      return this.response(method, {})
    }
    if (method === 'thread/delete') {
      this.deleted.push(params.threadId)
      this.threads.delete(params.threadId)
      return this.response(method, {})
    }
    if (method === 'threadSection/list') return this.response(method, { data: [] })
    if (method === 'threadSection/create') {
      return this.response(method, { section: { id: 'section-1', name: params.name } })
    }
    if (method === 'thread/section/move') return this.response(method, {})
    throw new Error(`unexpected fake request ${method}`)
  }

  async stop() {
    this.stopCalls += 1
    this.running = false
    for (const handler of [...this.listeners]) handler('transport/closed', { reason: 'fake child stopped' })
  }
}

async function drive(adapter, options) {
  let text = ''
  let finish
  let error
  let code
  try {
    for await (const chunk of adapter.stream({ model: 'gpt-6.3-astra', ...options })) {
      if (chunk.type === 'text-delta') text += chunk.text
      if (chunk.type === 'finish') finish = chunk.reason
    }
  } catch (failure) {
    error = failure instanceof Error ? failure.message : String(failure)
    code = failure?.code
  }
  return { text, finish, error, code }
}

const callsOf = (server, method) => server.calls.filter(call => call.method === method)
const turnStarts = server => callsOf(server, 'turn/start')
const inputOf = call => call.params.input[0].text
const bindingOf = (adapter, sessionId) => adapter.exportBindings()[sessionId]
function seedThread(server, { id = 'thread-1', latestTurn = 'turn-1', status = 'completed' } = {}) {
  server.threads.set(id, { id, cwd: '/tmp', ephemeral: false, latest: { id: latestTurn, status } })
}
const dir = `/tmp/v011-coordinator-contract-${process.pid}`
rmSync(dir, { recursive: true, force: true })
await fsMkdir(dir, { recursive: true })

const baseIo = {
  readFile: (path, encoding) => fsReadFile(path, encoding),
  mkdir: async (path, options) => await fsMkdir(path, options),
  writeFile: (path, data, options) => fsWriteFile(path, data, options),
  rename: (from, to) => fsRename(from, to),
  rm: (path, options) => fsRm(path, options),
}

async function makeStack(name, { io, timeoutMs = 500, initialServer = new FakeServer() } = {}) {
  const filePath = join(dir, `${name}.json`)
  const store = new BindingStore({ filePath, ...io === undefined ? {} : { io }, timeoutMs })
  const loaded = await store.load()
  const ready = Promise.resolve()
  const coordinator = new SessionCoordinator(store)
  const env = { current: initialServer, ensureCalls: 0 }
  const logs = []
  const runtime = {
    cwd: () => '/tmp',
    idleRecycleMs: () => 3_600_000,
    maxThreads: () => 8,
    enabledModels: () => [],
    sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }),
    threadSection: () => '',
    sessionCoordinator: coordinator,
    bindingsReady: () => ready,
    ensureServer: async () => {
      env.ensureCalls += 1
      if (!env.current.running) throw new Error('fake server stopped')
      return env.current
    },
    serverStopNotice: () => 'probe stop',
  }
  const makeAdapter = () => new CodexChatAdapter(
    { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
    () => env.current,
    {},
    runtime,
    30_000,
    { warn: message => logs.push(String(message)), debug: () => {} },
  )
  return { store, loaded, coordinator, env, runtime, logs, makeAdapter }
}

// 1. Shared gate across two adapters; B catches up from the store and verifies.
{
  const stack = await makeStack('gate')
  const server = stack.env.current
  const a = stack.makeAdapter()
  const b = stack.makeAdapter()
  server.enqueueTurn({ kind: 'hold' })
  const aPromise = drive(a, { sessionId: 'gate-session', messages: [user('q1')] })
  await waitFor(() => turnStarts(server).length === 1, 'adapter A turn started')
  const mainCall = turnStarts(server)[0]
  const callsBefore = server.calls.length
  const ensuredBefore = stack.env.ensureCalls
  const rejected = await drive(b, { sessionId: 'gate-session', messages: [user('q2')] })
  check(rejected.code === 'INVALID_REQUEST' && server.calls.length === callsBefore
    && stack.env.ensureCalls === ensuredBefore,
  'B is rejected by the shared session gate before any RPC or server start',
  JSON.stringify({ code: rejected.code, calls: server.calls.length - callsBefore }))
  server.finishTurn(mainCall.turnId, 'a1')
  const aResult = await aPromise
  check(aResult.finish?.kind === 'stop' && stack.store.getBindings()['gate-session']?.threadId === 'thread-1',
    'A commits through the durable store')
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const bResult = await drive(b, {
    sessionId: 'gate-session',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const lastTurn = turnStarts(server).at(-1)
  check(bResult.finish?.kind === 'stop' && bResult.text === 'a2'
    && callsOf(server, 'thread/resume').length === 1
    && callsOf(server, 'thread/turns/list').length === 1
    && lastTurn.params.threadId === 'thread-1' && inputOf(lastTurn) === ENV('q2'),
  'after A releases the gate, B refreshes the store binding, verifies latest turn and appends only q2',
  JSON.stringify({ resume: callsOf(server, 'thread/resume').length, turn: lastTurn?.params.threadId, input: inputOf(lastTurn) }))
  check(stack.store.isPersistFenced('gate-session') === false,
    'no persistence fence remains after normal commits')
}

// 2. A failed attempt through adapter B dirties the shared thread; adapter A's
//    stale local hot binding must not append to it.
{
  const stack = await makeStack('shared-dirty')
  const server = stack.env.current
  const a = stack.makeAdapter()
  const b = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const first = await drive(a, { sessionId: 'dirty-session', messages: [user('q1')] })
  const firstBinding = bindingOf(a, 'dirty-session')
  check(first.finish?.kind === 'stop' && firstBinding?.threadId === 'thread-1',
    'shared-dirty: first turn commits thread-1')
  server.enqueueTurn({ kind: 'fail', message: 'B failed attempt' })
  const failed = await drive(b, {
    sessionId: 'dirty-session',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  check(failed.code === 'SERVER' && turnStarts(server).at(-1).params.threadId === 'thread-1'
    && JSON.stringify(bindingOf(a, 'dirty-session')) === JSON.stringify(firstBinding),
  'shared-dirty: B attempts thread-1 and fails without replacing the committed binding',
  JSON.stringify({ failed: failed.code, starts: turnStarts(server).length }))
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const retried = await drive(a, {
    sessionId: 'dirty-session',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const retryCall = turnStarts(server).at(-1)
  check(retried.finish?.kind === 'stop'
    && callsOf(server, 'thread/start').length === 2
    && retryCall.params.threadId === 'thread-2'
    && inputOf(retryCall) === ENV('User: q1\n\nAssistant: a1\n\nUser: q2'),
  'shared-dirty: A rebuilds on a fresh thread with the full transcript instead of hot-appending a shared-dirty thread',
  JSON.stringify({ starts: callsOf(server, 'thread/start').length, thread: retryCall.params.threadId, input: inputOf(retryCall) }))
  check(stack.store.getBindings()['dirty-session']?.threadId === 'thread-2',
    'shared-dirty: retry commits the new thread to the shared store')
}

// 3. A failed durable ack does not falsely commit or report a second failure;
//    the next turn rebuilds instead of reusing the uncommitted candidate.
{
  let failNextRename = true
  const io = {
    ...baseIo,
    rename: async (from, to) => {
      if (failNextRename) {
        failNextRename = false
        throw Object.assign(new Error('simulated ack rename failure'), { code: 'EACCES' })
      }
      await fsRename(from, to)
    },
  }
  const stack = await makeStack('ack-failure', { io })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const first = await drive(adapter, { sessionId: 'ack-fail', messages: [user('q1')] })
  check(first.finish?.kind === 'stop' && first.code === undefined
    && bindingOf(adapter, 'ack-fail') === undefined
    && stack.store.getBindings()['ack-fail'] === undefined,
  'ack failure after answer delivery is not a second failed finish and publishes no binding',
  JSON.stringify({ finish: first.finish?.kind, code: first.code }))
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const second = await drive(adapter, {
    sessionId: 'ack-fail',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const last = turnStarts(server).at(-1)
  check(second.finish?.kind === 'stop' && callsOf(server, 'thread/start').length === 2
    && last.params.threadId === 'thread-2'
    && inputOf(last) === ENV('User: q1\n\nAssistant: a1\n\nUser: q2')
    && bindingOf(adapter, 'ack-fail')?.threadId === 'thread-2',
  'next turn after failed ack rebuilds from the full transcript on a new thread',
  JSON.stringify({ starts: callsOf(server, 'thread/start').length, thread: last.params.threadId }))
}

// 4. Caller-visible persist timeout fences the session, blocks the next turn
//    before RPC, then a late successful write becomes the authoritative snapshot.
{
  let releaseWrite
  const gate = new Promise(resolve => { releaseWrite = resolve })
  let reachedResolve
  const reached = new Promise(resolve => { reachedResolve = resolve })
  let holdNext = true
  const io = {
    ...baseIo,
    writeFile: async (path, data, options) => {
      await fsWriteFile(path, data, options)
      if (holdNext) {
        holdNext = false
        reachedResolve()
        await gate
      }
    },
  }
  const stack = await makeStack('late-write', { io, timeoutMs: 40 })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const firstPromise = drive(adapter, { sessionId: 'late-session', messages: [user('q1')] })
  await waitFor(() => stack.store.isPersistFenced('late-session'), 'late write timeout fence')
  await reached
  const first = await firstPromise
  check(first.finish?.kind === 'stop' && first.code === undefined
    && stack.store.getBindings()['late-session'] === undefined,
  'timed-out ack is unknown: answer is delivered but no binding is published',
  JSON.stringify({ finish: first.finish?.kind, code: first.code }))
  const callsBefore = server.calls.length
  const ensuredBefore = stack.env.ensureCalls
  const blocked = await drive(adapter, {
    sessionId: 'late-session', messages: [user('q1'), assistant('a1'), user('q2')],
  })
  check(blocked.code === 'INVALID_REQUEST' && server.calls.length === callsBefore
    && stack.env.ensureCalls === ensuredBefore,
  'a live persist fence blocks the next same-session turn before any RPC/ensureServer',
  JSON.stringify({ code: blocked.code, calls: server.calls.length - callsBefore }))
  releaseWrite()
  await waitFor(() => !stack.store.isPersistFenced('late-session'), 'late write fence to clear')
  check(stack.store.getBindings()['late-session']?.threadId === 'thread-1',
    'late successful write publishes into the authoritative store')
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const retry = await drive(adapter, {
    sessionId: 'late-session', messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const last = turnStarts(server).at(-1)
  check(retry.finish?.kind === 'stop' && retry.text === 'a2'
    && callsOf(server, 'thread/resume').length === 1
    && callsOf(server, 'thread/turns/list').length === 1
    && last.params.threadId === 'thread-2'
    && inputOf(last) === ENV('User: q1\n\nAssistant: a1\n\nUser: q2')
    && stack.store.getBindings()['late-session']?.threadId === 'thread-2',
  'next turn after the late write syncs the store, but the timed-out attempt stays dirty and safely rebuilds on thread-2',
  JSON.stringify({ resume: callsOf(server, 'thread/resume').length, turns: callsOf(server, 'thread/turns/list').length,
    thread: last.params.threadId, input: inputOf(last), stored: stack.store.getBindings()['late-session']?.threadId }))
}

// 5. A new app-server object is a new generation. Preload the same thread id
//    to exercise resume + latest verification (match, mismatch, query failure)
//    and a resume failure; candidates get a different id and failed candidates
//    still preserve the old committed export/store.
{
  async function setupGeneration(name) {
    const stack = await makeStack(name)
    const server1 = stack.env.current
    const adapter = stack.makeAdapter()
    server1.enqueueTurn({ kind: 'complete', text: 'a1' })
    const first = await drive(adapter, { sessionId: `${name}-session`, messages: [user('q1')] })
    const oldBinding = bindingOf(adapter, `${name}-session`)
    const server2 = new FakeServer()
    server2.nextThread = 10
    server2.nextTurn = 2
    stack.env.current = server2
    return { stack, adapter, server2, first, oldBinding, sessionId: `${name}-session` }
  }
  const followUp = [user('q1'), assistant('a1'), user('q2')]
  const fullInput = ENV('User: q1\n\nAssistant: a1\n\nUser: q2')

  // 5a. New server has thread-1 with matching completed turn-1: verify then append.
  {
    const { stack, adapter, server2, first, oldBinding, sessionId } = await setupGeneration('generation-match')
    seedThread(server2)
    server2.enqueueTurn({ kind: 'complete', text: 'a2' })
    const result = await drive(adapter, { sessionId, messages: followUp })
    const last = turnStarts(server2).at(-1)
    check(first.finish?.kind === 'stop' && oldBinding?.threadId === 'thread-1'
      && result.finish?.kind === 'stop' && result.text === 'a2'
      && callsOf(server2, 'thread/resume').length === 1
      && callsOf(server2, 'thread/turns/list').length === 1
      && callsOf(server2, 'thread/start').length === 0
      && last.params.threadId === 'thread-1' && inputOf(last) === ENV('q2')
      && stack.store.getBindings()[sessionId]?.threadId === 'thread-1'
      && stack.store.getBindings()[sessionId]?.lastTurnId === 'turn-2',
    'new server with matching preloaded thread verifies latest and appends q2 to original thread-1',
    JSON.stringify({ resume: callsOf(server2, 'thread/resume').length, lists: callsOf(server2, 'thread/turns/list').length,
      starts: callsOf(server2, 'thread/start').length, thread: last?.params.threadId, input: last === undefined ? undefined : inputOf(last) }))
  }

  // 5b. New server's latest turn mismatches or is unreadable: one new candidate
  //     with a different id gets full history; failed candidate keeps old export/store.
  for (const mode of ['mismatch', 'query_failure']) {
    const { stack, adapter, server2, oldBinding, sessionId } = await setupGeneration(`generation-${mode}`)
    seedThread(server2, mode === 'mismatch'
      ? { latestTurn: 'turn-unexpected', status: 'completed' }
      : { latestTurn: 'turn-1', status: 'completed' })
    if (mode === 'query_failure') server2.failTurnList = true
    server2.enqueueTurn({ kind: 'fail', message: `candidate rejected after ${mode}` })
    const failed = await drive(adapter, { sessionId, messages: followUp })
    const starts = callsOf(server2, 'thread/start')
    const lastStart = turnStarts(server2).at(-1)
    check(failed.code === 'SERVER'
      && callsOf(server2, 'thread/resume').length === 1
      && callsOf(server2, 'thread/turns/list').length === 1
      && starts.length === 1 && starts[0].threadId !== 'thread-1'
      && lastStart.params.threadId === starts[0].threadId && inputOf(lastStart) === fullInput,
    `generation ${mode}: exactly one different-id candidate gets full history`,
    JSON.stringify({ code: failed.code, thread: starts[0]?.threadId, input: lastStart === undefined ? undefined : inputOf(lastStart) }))
    check(JSON.stringify(bindingOf(adapter, sessionId)) === JSON.stringify(oldBinding)
      && JSON.stringify(stack.store.getBindings()[sessionId]) === JSON.stringify(oldBinding),
    `generation ${mode}: failed candidate preserves old committed export and store`,
    JSON.stringify({ exported: bindingOf(adapter, sessionId) }))
  }

  // 5c. Resume itself fails on the new server: exactly one different-id candidate
  //     with full history; failed candidate preserves old committed export/store.
  {
    const { stack, adapter, server2, oldBinding, sessionId } = await setupGeneration('generation-resume-fail')
    server2.enqueueTurn({ kind: 'fail', message: 'candidate rejected after resume failure' })
    const failed = await drive(adapter, { sessionId, messages: followUp })
    const starts = callsOf(server2, 'thread/start')
    const lastStart = turnStarts(server2).at(-1)
    check(failed.code === 'SERVER'
      && callsOf(server2, 'thread/resume').length === 1
      && callsOf(server2, 'thread/turns/list').length === 0
      && starts.length === 1 && starts[0].threadId !== 'thread-1'
      && lastStart.params.threadId === starts[0].threadId && inputOf(lastStart) === fullInput,
    'generation resume failure: exactly one different-id candidate gets full history',
    JSON.stringify({ code: failed.code, thread: starts[0]?.threadId, input: lastStart === undefined ? undefined : inputOf(lastStart) }))
    check(JSON.stringify(bindingOf(adapter, sessionId)) === JSON.stringify(oldBinding)
      && JSON.stringify(stack.store.getBindings()[sessionId]) === JSON.stringify(oldBinding),
    'generation resume failure: failed candidate preserves old committed export and store',
    JSON.stringify({ exported: bindingOf(adapter, sessionId) }))
  }
}

// 5d. A success ack with the wrong session/thread/turn identity must not be
//     accepted as a commit: no local published snapshot, dirty remains set,
//     and no second terminal error is emitted after the answer.
{
  function badAckCoordinator(coordinator, field) {
    return {
      tryEnter: value => coordinator.tryEnter(value),
      leave: lease => coordinator.leave(lease),
      isBusy: sessionId => coordinator.isBusy(sessionId),
      prepareSession: sessionId => coordinator.prepareSession(sessionId),
      markAttemptDirty: (sessionId, threadId) => coordinator.markAttemptDirty(sessionId, threadId),
      markCommitSucceeded: (sessionId, threadId) => coordinator.markCommitSucceeded(sessionId, threadId),
      serverGeneration: server => coordinator.serverGeneration(server),
      commitBinding: async (sessionId, binding) => {
        const ack = await coordinator.commitBinding(sessionId, binding)
        if (!ack.ok) return ack
        return {
          ...ack,
          [field]: field === 'sessionId'
            ? `${sessionId}-wrong`
            : field === 'bindingThreadId'
              ? 'thread-wrong'
              : 'turn-wrong',
        }
      },
    }
  }
  for (const field of ['sessionId', 'bindingThreadId', 'bindingLastTurnId']) {
    const stack = await makeStack(`ack-identity-${field}`)
    const server = stack.env.current
    const sessionId = `ack-${field}`
    const coordinator = badAckCoordinator(stack.coordinator, field)
    const adapter = new CodexChatAdapter(
      { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
      () => stack.env.current,
      {},
      { ...stack.runtime, sessionCoordinator: coordinator },
      30_000,
      { warn: () => {}, debug: () => {} },
    )
    server.enqueueTurn({ kind: 'complete', text: 'a1' })
    const result = await drive(adapter, { sessionId, messages: [user('q1')] })
    check(result.finish?.kind === 'stop' && result.code === undefined
      && bindingOf(adapter, sessionId) === undefined
      && stack.coordinator.prepareSession(sessionId).dirtyThreadIds.has('thread-1')
      && stack.store.getBindings()[sessionId]?.threadId === 'thread-1',
    `mismatched ack ${field}: not published locally and attemptedDirty remains in the shared coordinator`,
    JSON.stringify({ result: { finish: result.finish?.kind, code: result.code },
      exported: bindingOf(adapter, sessionId),
      dirty: [...stack.coordinator.prepareSession(sessionId).dirtyThreadIds] }))
  }
}

// 6. Shared attempted-dirty is independent of legacy/managed classification:
//    a loaded managed placement sees the same dirty set, and Step 3A does not
//    silently overwrite a managed binding without its placement transaction.
{
  const store = new BindingStore({ filePath: join(dir, 'managed-direct.json'), timeoutMs: 500 })
  await store.load()
  const managedBinding = {
    threadId: 'thread-m', frontierMessageCount: 1, frontierDigest: 'a'.repeat(64),
    lastAnswerDigest: 'b'.repeat(64), lastTurnId: 'turn-m', lastUsed: 1_800_000_000_000,
  }
  const scope = {
    sectionName: 'DSH', historyName: 'DSH · 历史', sectionId: 'sec-dsh', historySectionId: 'sec-hist',
  }
  const managedAck = await store.commitBinding({
    sessionId: 'managed-s',
    binding: managedBinding,
    placement: {
      generation: 1, revision: 1, status: 'active', scope,
      target: { generation: 1, threadId: 'thread-m', lastTurnId: 'turn-m' },
      confirmedCurrent: { generation: 1, threadId: 'thread-m', lastTurnId: 'turn-m', sectionId: 'sec-dsh' },
      pendingPromotion: null, pendingRetirements: [], unresolved: [],
    },
    expectedPlacement: null,
  })
  const coordinator = new SessionCoordinator(store)
  coordinator.markAttemptDirty('managed-s', 'thread-m')
  const prepared = coordinator.prepareSession('managed-s')
  const refused = await coordinator.commitBinding('managed-s', { ...managedBinding, lastTurnId: 'turn-m2' })
  check(managedAck.ok && prepared.binding?.threadId === 'thread-m'
    && prepared.dirtyThreadIds.has('thread-m'),
  'shared attempted-dirty applies to a managed placement session without special-casing legacy')
  check(!refused.ok && refused.code === 'unavailable',
    'Step 3A coordinator refuses to overwrite an existing managed binding without Step 3B placement transaction')
  coordinator.markCommitSucceeded('managed-s', 'thread-m')
  check(!coordinator.prepareSession('managed-s').dirtyThreadIds.has('thread-m'),
    'only a matching successful commit clears the managed thread dirty mark')
}

// 7. A corrupt top-level store blocks a normal session before ensureServer/RPC.
{
  const filePath = join(dir, 'corrupt.json')
  await fsWriteFile(filePath, '{bad json', { mode: 0o600 })
  const stack = await makeStack('corrupt-unused')
  // Replace its store with one over the corrupt file.
  const store = new BindingStore({ filePath, timeoutMs: 500 })
  const loaded = await store.load()
  const coordinator = new SessionCoordinator(store)
  const server = new FakeServer()
  let ensureCalls = 0
  const adapter = new CodexChatAdapter(
    { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
    () => server,
    {},
    {
      cwd: () => '/tmp', idleRecycleMs: () => 3_600_000, maxThreads: () => 8,
      enabledModels: () => [], sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }),
      threadSection: () => '', sessionCoordinator: coordinator, bindingsReady: async () => {},
      ensureServer: async () => { ensureCalls += 1; return server },
      serverStopNotice: () => 'probe stop',
    },
    30_000,
    { warn: () => {}, debug: () => {} },
  )
  const result = await drive(adapter, { sessionId: 'corrupt-session', messages: [user('q')] })
  check(!loaded.storeReadable && result.code === 'INVALID_REQUEST'
    && ensureCalls === 0 && server.calls.length === 0,
  'unreadable binding store blocks the session before starting a child or sending RPC')
  check(stack.loaded.storeReadable, 'independent healthy store remains unaffected')
}

rmSync(dir, { recursive: true, force: true })
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
