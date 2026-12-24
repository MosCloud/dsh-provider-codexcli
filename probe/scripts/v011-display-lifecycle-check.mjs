#!/usr/bin/env node
// Step 3B offline deterministic checks for display lifecycle, journaled write
// RPC barriers, candidate staging, promotion/retirement, clean evidence and
// conservative recovery. No real CLI/model/threads are touched.
import {
  mkdir as fsMkdir, readFile as fsReadFile, rename as fsRename, rm as fsRm,
  writeFile as fsWriteFile,
} from 'node:fs/promises'
import { rmSync } from 'node:fs'
import { join } from 'node:path'

import { CodexChatAdapter } from '../../lib/adapter.js'
import { CodexAppServer } from '../../lib/appserver.js'
import { BindingStore } from '../../lib/binding-store.js'
import { PlacementManager } from '../../lib/placement-manager.js'
import { SessionCoordinator } from '../../lib/session-coordinator.js'
import { assistantDigest, historyDigest, projectedHistoryDigest } from '../../lib/bindings.js'
import { PROJECTION_POLICY_VERSION, ROUTE_CAPABILITIES } from '../../lib/request-projection.js'
import { validateNotification, validateRequest, validateResponse } from '../../scripts/lib/codex-schema.mjs'
import { threadResumeResponse, threadStartResponse } from '../../scripts/lib/codex-fixtures.mjs'

let failures = 0
const globalPolicyViolations = []
const finishViolations = []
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
const clone = value => JSON.parse(JSON.stringify(value))

function makeWorld() {
  return {
    sections: [],
    id: { section: 0, thread: 0, turn: 0 },
    threads: new Map(),
  }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

class FakeCodex {
  constructor(world = makeWorld()) {
    this.world = world
    this.running = true
    this.calls = []
    this.notifications = new Set()
    this.turnQueue = []
    this.sectionListFailures = 0
    this.threadListFailures = 0
    this.turnsListFailures = 0
    this.sectionPageCap = 100
    this.threadPageCap = 10
    this.sectionListDelayMs = 0
    this.sectionListDelayOnCall = 0
    this.sectionListCalls = 0
    this.omitSectionListNextCursor = false
    this.omitThreadListSection = false
    this.omitThreadListNextCursor = false
    this.movePlans = []
    this.createPlans = []
    this.heldMutations = []
    this.deleteCalls = 0
    this.archiveCalls = 0
    this.terminated = false
    this.terminatedDeferred = deferred()
    this.problems = []
    this.startStatus = { type: 'idle' }
    this.forceEphemeral = false
  }

  get sections() { return this.world.sections }
  get threads() { return this.world.threads }

  onNotification(handler) {
    this.notifications.add(handler)
    return () => this.notifications.delete(handler)
  }

  addSection(name, id) {
    this.world.id.section += 1
    const section = { id: id ?? `sec-${name}-${this.world.id.section}`, name, appearance: null }
    this.sections.push(section)
    return section
  }

  guardPolicy(method, params) {
    if (method === 'thread/delete') {
      this.deleteCalls += 1
      globalPolicyViolations.push({ kind: 'thread/delete', params: clone(params) })
    }
    if (method === 'thread/archive') {
      this.archiveCalls += 1
      globalPolicyViolations.push({ kind: 'thread/archive', params: clone(params) })
    }
    if (method === 'thread/list') {
      const ids = params?.includedThreadIds
      if (!Array.isArray(ids) || ids.length !== 1 || typeof ids[0] !== 'string'
        || ids[0].trim().length === 0
        || params.archived !== false) {
        globalPolicyViolations.push({ kind: 'thread/list-enumeration', params: clone(params) })
      }
    }
  }

  addThread(id, { section = null, ephemeral = false, status = { type: 'idle' }, turns = [] } = {}) {
    const thread = {
      id,
      cwd: '/tmp/v011-display',
      ephemeral,
      createdAt: 1,
      updatedAt: 1,
      section,
      sectionEnteredAt: section === null ? null : 1,
      status: { ...status },
      turns: [...turns],
      deleted: false,
      archived: false,
      sourceKind: 'appServer',
    }
    this.threads.set(id, thread)
    return thread
  }

  publicThread(thread) {
    return {
      id: thread.id,
      cliVersion: '0.180.0',
      createdAt: thread.createdAt ?? 1,
      cwd: thread.cwd ?? '/tmp/v011-display',
      ephemeral: thread.ephemeral,
      modelProvider: 'openai',
      preview: '',
      projectId: null,
      sessionId: `session-${thread.id}`,
      source: 'appServer',
      status: clone(thread.status),
      turns: [],
      updatedAt: thread.updatedAt ?? 1,
      section: thread.section === null ? null : clone(thread.section),
      sectionEnteredAt: thread.sectionEnteredAt ?? null,
    }
  }

  emit(method, params) {
    const invalid = validateNotification(method, params)
    if (invalid.length > 0) this.problems.push(`${method} notification: ${invalid.join('; ')}`)
    for (const handler of [...this.notifications]) handler(method, params)
  }

  response(method, value) {
    const invalid = validateResponse(method, value)
    if (invalid.length > 0) this.problems.push(`${method} response: ${invalid.join('; ')}`)
    return clone(value)
  }

  finishTurn(turnId, text, status = 'completed', error) {
    const turn = this.world.threads.get('__turnOwner:' + turnId)
    void turn
  }

  enqueueTurn(action) {
    this.turnQueue.push(action)
  }

  recordCall(method, params) {
    const call = { method, params: clone(params) }
    this.calls.push(call)
    const invalid = validateRequest(method, params)
    if (invalid.length > 0) this.problems.push(`${method} request: ${invalid.join('; ')}`)
    return call
  }

  readPage(items, cursor, limit, prefix) {
    const offset = cursor === undefined || cursor === null ? 0 : Number(String(cursor).slice(prefix.length))
    const page = items.slice(offset, offset + limit)
    const next = offset + page.length
    return { page, nextCursor: next < items.length ? `${prefix}${next}` : null }
  }

  performMove(params) {
    const thread = this.threads.get(params.threadId)
    if (thread === undefined || thread.deleted) return false
    const section = params.sectionId === null
      ? null
      : this.sections.find(entry => entry.id === params.sectionId) ?? undefined
    if (section === undefined) return false
    thread.section = section === null ? null : clone(section)
    thread.sectionEnteredAt = section === null ? null : Date.now()
    return true
  }

  performCreate(name) {
    this.world.id.section += 1
    const section = { id: `sec-${this.world.id.section}`, name, appearance: null }
    this.sections.push(section)
    return clone(section)
  }

  makeDetached(kind, params) {
    const method = kind === 'move' ? 'thread/section/move' : 'threadSection/create'
    this.recordCall(method, params)
    const plan = (kind === 'move' ? this.movePlans : this.createPlans).shift() ?? { kind: 'normal' }
    const terminal = deferred()
    const serverTerminated = this.terminatedDeferred.promise
    const entry = {
      method, params: clone(params), plan, applied: false, resolved: false,
      apply: () => {
        if (entry.applied) return
        entry.applied = true
        if (kind === 'move') {
          entry.applyResult = this.performMove(params)
        } else {
          entry.applyResult = this.performCreate(params.name)
        }
        if (typeof plan.afterApply === 'function') plan.afterApply()
      },
    }
    const settle = (result) => {
      if (entry.resolved) return
      entry.resolved = true
      terminal.resolve(result)
    }
    entry.resolveSuccess = () => settle({
      kind: 'response', value: this.response(method, kind === 'move' ? {} : { section: entry.applyResult ?? { id: 'unused', name: params.name, appearance: null } }),
    })
    entry.resolveServerError = message => settle({ kind: 'server_error', error: new Error(message ?? 'fake server error') })
    entry.resolveTransportError = message => settle({ kind: 'transport_error', error: new Error(message ?? 'fake transport error') })
    const ready = () => ({ state: 'sent', terminal: terminal.promise, serverTerminated })
    if (plan.kind === 'normal') {
      entry.apply()
      entry.resolveSuccess()
      return ready()
    }
    if (plan.kind === 'server_error_no_apply') {
      entry.resolveServerError(plan.message)
      return ready()
    }
    if (plan.kind === 'server_error_after_apply') {
      entry.apply()
      entry.resolveServerError(plan.message)
      return ready()
    }
    if (plan.kind === 'transport_error_after_apply') {
      entry.apply()
      entry.resolveTransportError(plan.message)
      return ready()
    }
    if (plan.kind === 'success_noop') {
      entry.resolveSuccess()
      return ready()
    }
    if (plan.kind === 'hold') {
      this.heldMutations.push(entry)
      return ready()
    }
    if (plan.kind === 'apply_then_hold') {
      entry.apply()
      this.heldMutations.push(entry)
      return ready()
    }
    throw new Error(`unknown fake mutation plan ${plan.kind}`)
  }

  requestDetached(method, params) {
    this.guardPolicy(method, params)
    if (!this.running) return { state: 'not_sent' }
    if (method === 'thread/section/move') return this.makeDetached('move', params)
    if (method === 'threadSection/create') return this.makeDetached('create', params)
    return { state: 'not_sent' }
  }

  async request(method, params) {
    const call = this.recordCall(method, params)
    this.guardPolicy(method, params)
    if (!this.running) throw new Error('fake server not running')
    if (method === 'thread/start') {
      this.world.id.thread += 1
      const id = `thread-${this.world.id.thread}`
      call.threadId = id
      const ephemeral = this.forceEphemeral || params.ephemeral === true
      const thread = this.addThread(id, { section: null, ephemeral, status: this.startStatus })
      const response = threadStartResponse(id, { cwd: params.cwd ?? thread.cwd, ephemeral, model: params.model })
      response.thread = { ...response.thread, ...this.publicThread(thread), status: clone(response.thread.status), turns: [] }
      return this.response(method, response)
    }
    if (method === 'thread/resume') {
      const thread = this.threads.get(params.threadId)
      if (thread === undefined || thread.deleted) throw new Error(`thread not found: ${params.threadId}`)
      return this.response(method, threadResumeResponse(params.threadId, {
        cwd: thread.cwd, ephemeral: thread.ephemeral,
      }))
    }
    if (method === 'thread/turns/list') {
      if (this.turnsListFailures > 0) {
        this.turnsListFailures -= 1
        throw new Error('fake thread/turns/list failure')
      }
      const thread = this.threads.get(params.threadId)
      if (thread === undefined) {
        return this.response(method, { data: [], nextCursor: null })
      }
      let rows = [...thread.turns]
      if (params.sortDirection !== 'asc') rows.reverse()
      const limit = params.limit ?? 20
      const { page } = this.readPage(rows, params.cursor, limit, 'turn:')
      return this.response(method, {
        data: page.map(row => ({ ...row, items: [] })),
        nextCursor: null, backwardsCursor: null,
      })
    }
    if (method === 'thread/list') {
      if (this.threadListFailures > 0) {
        this.threadListFailures -= 1
        throw new Error('fake thread/list failure')
      }
      let rows = [...this.threads.values()].filter(thread => !thread.deleted && thread.archived === false)
      if (params.archived === true) rows = rows.filter(thread => thread.archived)
      else rows = rows.filter(thread => !thread.archived)
      if (Array.isArray(params.includedThreadIds)) {
        const wanted = new Set(params.includedThreadIds)
        rows = rows.filter(thread => wanted.has(thread.id))
      }
      if (Object.hasOwn(params, 'sectionId')) {
        rows = rows.filter(thread => (thread.section?.id ?? null) === params.sectionId)
      }
      if (params.sortDirection === 'desc') rows.reverse()
      const limit = Math.min(params.limit ?? 50, this.threadPageCap)
      const { page, nextCursor } = this.readPage(rows, params.cursor, limit, 'thread:')
      const response = {
        data: page.map((thread) => {
          const row = this.publicThread(thread)
          if (this.omitThreadListSection) delete row.section
          return row
        }),
        nextCursor, backwardsCursor: null,
      }
      if (this.omitThreadListNextCursor) delete response.nextCursor
      return this.response(method, response)
    }
    if (method === 'thread/read') {
      const thread = this.threads.get(params.threadId)
      if (thread === undefined) throw new Error(`thread not found: ${params.threadId}`)
      return this.response(method, { thread: this.publicThread(thread) })
    }
    if (method === 'threadSection/list') {
      this.sectionListCalls += 1
      if (this.sectionListDelayMs > 0
        && (this.sectionListDelayOnCall === 0 || this.sectionListDelayOnCall === this.sectionListCalls)) {
        await sleep(this.sectionListDelayMs)
      }
      if (this.sectionListFailures > 0) {
        this.sectionListFailures -= 1
        throw new Error('fake threadSection/list failure')
      }
      const limit = Math.min(params.limit ?? 1, this.sectionPageCap)
      const { page, nextCursor } = this.readPage(this.sections, params.cursor, limit, 'section:')
      const response = { data: clone(page), nextCursor }
      if (this.omitSectionListNextCursor) delete response.nextCursor
      return this.response(method, response)
    }
    if (method === 'threadSection/create') {
      const created = this.performCreate(params.name)
      return this.response(method, { section: created })
    }
    if (method === 'thread/section/move') {
      if (!this.performMove(params)) throw new Error(`move target missing: ${params.threadId}`)
      return this.response(method, {})
    }
    if (method === 'turn/start') {
      const action = this.turnQueue.shift() ?? { kind: 'complete', text: 'ok' }
      if (action.kind === 'reject') throw new Error(action.message ?? 'turn/start rejected')
      const thread = this.threads.get(params.threadId)
      this.world.id.turn += 1
      const turnId = `turn-${this.world.id.turn}`
      call.turnId = turnId
      const turnRow = { id: turnId, status: 'inProgress', items: [], threadId: params.threadId }
      const result = this.response(method, { turn: { id: turnId, status: 'inProgress', items: [] } })
      if (thread !== undefined) {
        thread.turns.push(turnRow)
        thread.status = { type: 'active', activeFlags: [] }
      }
      const finish = (status, text, error) => {
        turnRow.status = status
        if (thread !== undefined) thread.status = { type: 'idle' }
        if (status === 'completed' && typeof text === 'string' && text.length > 0) {
          this.emit('item/agentMessage/delta', {
            threadId: params.threadId, turnId, itemId: `item-${turnId}`, delta: text,
          })
          this.emit('item/completed', {
            threadId: params.threadId, turnId, completedAtMs: Date.now(),
            item: { type: 'agentMessage', id: `item-${turnId}`, text, phase: 'final_answer' },
          })
        }
        this.emit('turn/completed', {
          threadId: params.threadId,
          turn: {
            id: turnId, status, items: [],
            ...error === undefined ? {} : { error: { message: error } },
          },
        })
      }
      if (action.kind === 'complete') {
        finish('completed', action.text ?? 'ok')
        return result
      }
      if (action.kind === 'fail') {
        finish('failed', '', action.message ?? 'failed')
        return result
      }
      if (action.kind === 'hold') {
        call.release = () => finish('completed', action.text ?? 'ok')
        return result
      }
      if (action.kind === 'hold_fail') {
        call.release = () => finish('failed', '', action.message ?? 'failed')
        return result
      }
      throw new Error(`unknown turn action ${action.kind}`)
    }
    if (method === 'turn/interrupt') {
      return this.response(method, {})
    }
    if (method === 'thread/delete') {
      const thread = this.threads.get(params.threadId)
      if (thread !== undefined) thread.deleted = true
      return this.response(method, {})
    }
    if (method === 'thread/archive') {
      return this.response(method, {})
    }
    throw new Error(`unexpected fake request ${method}`)
  }

  /** Request self, used by turn/start hold helpers. */
  releaseTurn(call) {
    call.release?.()
  }

  terminate() {
    this.running = false
    if (!this.terminated) {
      this.terminated = true
      this.terminatedDeferred.resolve()
    }
  }
}

const dir = `/tmp/v011-display-check-${process.pid}`
rmSync(dir, { recursive: true, force: true })
await fsMkdir(dir, { recursive: true })
let stackSeq = 0

async function makeStack(options = {}) {
  stackSeq += 1
  const name = options.name ?? `stack-${stackSeq}`
  const filePath = options.filePath ?? join(dir, `${name}.json`)
  const store = new BindingStore({
    filePath, timeoutMs: options.storeTimeoutMs ?? 500,
    ...options.storeIo === undefined ? {} : { io: options.storeIo },
  })
  const loaded = await store.load()
  const coordinator = new SessionCoordinator(store)
  const server = options.server ?? new FakeCodex(options.world)
  const world = server.world
  const logs = []
  let scopeName = options.scopeName ?? 'DSH'
  if (options.seedSections !== false) {
    if (!world.sections.some(section => section.id === 'sec-dsh')) {
      world.sections.push({ id: 'sec-dsh', name: 'DSH', appearance: null })
    }
    if (!world.sections.some(section => section.id === 'sec-hist')) {
      world.sections.push({ id: 'sec-hist', name: 'DSH · 历史', appearance: null })
    }
    if (!world.sections.some(section => section.id === 'sec-other')) {
      world.sections.push({ id: 'sec-other', name: 'Other', appearance: null })
    }
  }
  const env = { current: server, ensureCalls: 0, scopeName, sectionEpoch: 0, logs }
  const manager = new PlacementManager({
    store, coordinator,
    logger: { warn: message => logs.push(String(message)), debug: () => {} },
    callTimeoutMs: options.callTimeoutMs ?? 150,
    reconcileBudgetMs: options.reconcileBudgetMs ?? 1200,
    scopeName: () => env.scopeName,
  })
  let adapterMode = 'chat'
  const runtime = {
    cwd: () => '/tmp/v011-display',
    sessionRole: () => adapterMode === 'agent' ? 'subagent' : 'ordinary',
    idleRecycleMs: () => 3_600_000,
    maxThreads: () => 8,
    enabledModels: () => [],
    sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp/v011-display' }),
    threadSection: () => env.scopeName,
    threadSectionState: () => ({ name: env.scopeName, epoch: env.sectionEpoch, usable: true }),
    sessionCoordinator: coordinator,
    placementManager: manager,
    bindingsReady: async () => {},
    ensureServer: async () => {
      env.ensureCalls += 1
      if (!env.current.running) throw new Error('fake server stopped')
      return env.current
    },
    serverStopNotice: () => 'fake stop',
  }
  return {
    name, filePath, store, loaded, coordinator, manager, env, runtime, world, logs,
    makeAdapter(mode = 'chat') {
      adapterMode = mode
      return new CodexChatAdapter(
        { provider: mode === 'agent' ? 'codex-cli-agent' : 'codex-cli-chat', displayName: 'probe', serviceTier: 'default', mode },
        () => env.current,
        {},
        runtime,
        30_000,
        { warn: message => logs.push(String(message)), debug: () => {} },
      )
    },
  }
}

async function drive(adapter, options) {
  let text = ''
  let finish
  let finishCount = 0
  let code
  let error
  let completed = false
  try {
    for await (const chunk of adapter.stream({ model: 'gpt-6.3-astra', ...options })) {
      if (chunk.type === 'text-delta') text += chunk.text
      if (chunk.type === 'finish') {
        finish = chunk.reason
        finishCount += 1
      }
    }
    completed = true
  } catch (failure) {
    code = failure?.code
    error = failure instanceof Error ? failure.message : String(failure)
  }
  if (finishCount > 1 || (completed && finishCount !== 1)) {
    finishViolations.push({ sessionId: options.sessionId, completed, finishCount, finish, code, error })
  }
  return { text, finish, finishCount, code, error }
}

const callsOf = (server, method) => server.calls.filter(call => call.method === method)
const movesOf = server => callsOf(server, 'thread/section/move').map(call => ({
  threadId: call.params.threadId, sectionId: call.params.sectionId,
}))
const placementOf = (store, sessionId) => store.getPlacement(sessionId)
const bindingOf = (adapter, sessionId) => adapter.exportBindings()[sessionId]
const SCOPE = {
  sectionName: 'DSH', historyName: 'DSH · 历史',
  sectionId: 'sec-dsh', historySectionId: 'sec-hist',
}

function bindingFor(threadId, turnId, frontier = [user('q1')], answer = 'a1') {
  return {
    threadId,
    frontierMessageCount: frontier.length,
    frontierDigest: projectedHistoryDigest(
      ROUTE_CAPABILITIES,
      frontier.map(message => ({
        role: message.role,
        text: message.content.filter(block => block.type === 'text').map(block => block.text).join('\n'),
      })),
      PROJECTION_POLICY_VERSION,
    ),
    lastAnswerDigest: assistantDigest(answer),
    lastTurnId: turnId,
    lastUsed: Date.now(),
  }
}

function managedSession(threadId, turnId, overrides = {}) {
  const generation = overrides.generation ?? 1
  return {
    generation,
    revision: 1,
    status: 'active',
    scope: SCOPE,
    target: { generation, threadId, lastTurnId: turnId },
    confirmedCurrent: {
      generation, threadId, lastTurnId: turnId, sectionId: 'sec-dsh',
    },
    pendingPromotion: null,
    pendingRetirements: [],
    unresolved: [],
    ...overrides,
  }
}

// 1. First managed turn: stage H before turn, T1, promote S, T2, clean; no delete.
{
  const stack = await makeStack({ name: 'first-managed', scopeName: 'DSH' })
  const server = stack.env.current
  // Force multi-page section discovery: H is not on the first page.
  server.sectionPageCap = 1
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: 's1', messages: [user('q1')] })
  const placement = placementOf(stack.store, 's1')
  const stored = stack.store.getBindings().s1
  const serverGen = stack.coordinator.serverGeneration(server)
  const stageMove = movesOf(server).find(move => move.sectionId === 'sec-hist')
  check(result.finish?.kind === 'stop' && result.text === 'a1' && result.code === undefined,
    'first managed turn answers once without second failure', JSON.stringify(result))
  check(stored?.threadId === 'thread-1' && placement?.status === 'active'
    && placement.generation === 1 && placement.target.threadId === 'thread-1'
    && placement.confirmedCurrent?.threadId === 'thread-1'
    && placement.pendingPromotion === null && placement.pendingRetirements.length === 0
    && placement.scope.sectionId === 'sec-dsh' && placement.scope.historySectionId === 'sec-hist',
  'T1/T2 persist generation 1 confirmed in S with H scope', JSON.stringify(placement))
  check(server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && stageMove?.threadId === 'thread-1'
    && callsOf(server, 'thread/start').length === 1
    && stack.store.getInFlight().length === 0,
  'candidate was staged H before promotion to S; journal clean', JSON.stringify({
    section: server.threads.get('thread-1')?.section?.id, moves: movesOf(server), inflight: stack.store.getInFlight(),
  }))
  check(stack.coordinator.isClean(serverGen, 's1', 1, 'thread-1', 'turn-1')
    && server.deleteCalls === 0 && server.archiveCalls === 0,
  'clean recorded after T2 ack; no delete/archive RPC')
  const stageIndex = server.calls.findIndex(call => call.method === 'thread/section/move'
    && call.params.sectionId === 'sec-hist')
  const firstTurnIndex = server.calls.findIndex(call => call.method === 'turn/start')
  const promoteIndex = server.calls.findIndex(call => call.method === 'thread/section/move'
    && call.params.sectionId === 'sec-dsh')
  check(stageIndex >= 0 && stageIndex < firstTurnIndex && firstTurnIndex < promoteIndex,
    'candidate moves only to H before turn; S move happens after successful turn',
    JSON.stringify({ stageIndex, firstTurnIndex, promoteIndex }))
  check(server.problems.length === 0, 'all fake requests/responses/notifications schema-valid', JSON.stringify(server.problems.slice(0, 4)))
}

// 2. Append updates placement without any section RPC; rebuild promotes new
//    generation and retires only the clean old current to H (no delete).
{
  const stack = await makeStack({ name: 'append-and-replace' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's2', messages: [user('q1')] })
  const movesAfterFirst = movesOf(server).length
  const serverGen = stack.coordinator.serverGeneration(server)
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const second = await drive(adapter, {
    sessionId: 's2', messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const afterAppend = placementOf(stack.store, 's2')
  check(second.finish?.kind === 'stop' && second.text === 'a2'
    && movesOf(server).length === movesAfterFirst
    && afterAppend?.generation === 1 && afterAppend.target.threadId === 'thread-1'
    && afterAppend.target.lastTurnId === 'turn-2'
    && afterAppend.confirmedCurrent?.lastTurnId === 'turn-2'
    && afterAppend.pendingPromotion === null && afterAppend.revision === 3,
  'managed append updates target/confirmed revision atomically with no section RPC',
  JSON.stringify(afterAppend))
  check(stack.coordinator.isClean(serverGen, 's2', 1, 'thread-1', 'turn-2')
    && !stack.coordinator.isClean(serverGen, 's2', 1, 'thread-1', 'turn-1'),
  'append records new clean turn only after ack; prior turn clean was revoked before attempt')
  server.enqueueTurn({ kind: 'complete', text: 'a3' })
  const third = await drive(adapter, {
    sessionId: 's2', system: 'changed-system-for-rebuild',
    messages: [user('q1'), assistant('a1'), user('q2'), assistant('a2'), user('q3')],
  })
  const replaced = placementOf(stack.store, 's2')
  const moves = movesOf(server)
  check(third.finish?.kind === 'stop' && third.text === 'a3'
    && replaced?.generation === 2 && replaced.target.threadId === 'thread-2'
    && replaced.target.lastTurnId === 'turn-3'
    && replaced.confirmedCurrent?.threadId === 'thread-2'
    && replaced.confirmedCurrent?.lastTurnId === 'turn-3'
    && replaced.pendingPromotion === null && replaced.pendingRetirements.length === 0,
  'rebuild T1/T2 promotes generation 2 and clears retired pending',
  JSON.stringify(replaced))
  check(server.threads.get('thread-1')?.section?.id === 'sec-hist'
    && server.threads.get('thread-2')?.section?.id === 'sec-dsh'
    && moves.some(move => move.threadId === 'thread-1' && move.sectionId === 'sec-hist')
    && moves.some(move => move.threadId === 'thread-2' && move.sectionId === 'sec-dsh')
    && callsOf(server, 'thread/delete').length === 0
    && stack.store.getInFlight().length === 0,
  'old current retires to H only after new current is confirmed in S; zero delete/archive/journal',
  JSON.stringify({ moves, inflight: stack.store.getInFlight(), deletes: server.deleteCalls }))
  check(stack.coordinator.isClean(serverGen, 's2', 2, 'thread-2', 'turn-3')
    && server.problems.length === 0,
  'new generation clean recorded after T2; all requests/responses schema-valid', JSON.stringify(server.problems.slice(0, 3)))
}

// 3. Failed first turn: candidate remains staged H, no binding/placement/promotion/delete.
{
  const stack = await makeStack({ name: 'first-fails' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'fail', message: 'first turn failed' })
  const result = await drive(adapter, { sessionId: 's-fail', messages: [user('q1')] })
  check(result.code === 'SERVER' && result.finish === undefined
    && stack.store.getBindings()['s-fail'] === undefined
    && placementOf(stack.store, 's-fail') === undefined
    && server.threads.get('thread-1')?.section?.id === 'sec-hist'
    && movesOf(server).length === 1 && movesOf(server)[0].sectionId === 'sec-hist'
    && server.deleteCalls === 0 && stack.store.getInFlight().length === 0,
  'failed candidate stays in H without binding, placement, promotion or deletion',
  JSON.stringify({ code: result.code, moves: movesOf(server), binding: stack.store.getBindings()['s-fail'] }))
}

// 4. Ambiguous H leaves candidate unfiled, but initial management still
//    promotes B to a confirmed S scope with history ID null and unresolved issue.
{
  const stack = await makeStack({ name: 'h-ambiguous', seedSections: false })
  const server = stack.env.current
  server.sections.push({ id: 'sec-dsh', name: 'DSH', appearance: null })
  server.sections.push({ id: 'sec-h1', name: 'DSH · 历史', appearance: null })
  server.sections.push({ id: 'sec-h2', name: 'DSH · 历史', appearance: null })
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: 's-amb', messages: [user('q1')] })
  const placement = placementOf(stack.store, 's-amb')
  check(result.finish?.kind === 'stop' && result.text === 'a1'
    && placement?.scope.historySectionId === null
    && placement.confirmedCurrent?.threadId === 'thread-1'
    && placement.pendingPromotion === null
    && placement.unresolved.some(issue => issue.reason === 'section_ambiguous')
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && movesOf(server).length === 1
    && callsOf(server, 'threadSection/create').length === 0,
  'ambiguous H never creates/guesses; B unfiled promotes to known S with unresolved issue',
  JSON.stringify({ placement, moves: movesOf(server), creates: callsOf(server, 'threadSection/create').length }))
}

// 5. Legacy binding is resumed/appended binding-only; never retroactively managed.
{
  const stack = await makeStack({ name: 'legacy-binding' })
  const server = stack.env.current
  server.addThread('legacy-thread', {
    section: server.sections.find(section => section.id === 'sec-dsh'),
    turns: [{ id: 'turn-legacy-1', status: 'completed', items: [] }],
  })
  const legacy = {
    threadId: 'legacy-thread', frontierMessageCount: 1,
    frontierDigest: projectedHistoryDigest(
      ROUTE_CAPABILITIES,
      [{ role: 'user', text: 'q1' }],
      PROJECTION_POLICY_VERSION,
    ),
    lastAnswerDigest: assistantDigest('a1'), lastTurnId: 'turn-legacy-1', lastUsed: Date.now(),
  }
  const seeded = await stack.store.commitBinding({ sessionId: 's-legacy', binding: legacy })
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-legacy', messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const stored = stack.store.getBindings()['s-legacy']
  check(seeded.ok && result.finish?.kind === 'stop' && result.text === 'a2'
    && stored?.threadId === 'legacy-thread' && stored.lastTurnId === 'turn-1'
    && placementOf(stack.store, 's-legacy') === undefined
    && movesOf(server).length === 0 && callsOf(server, 'thread/start').length === 0
    && callsOf(server, 'thread/resume').length === 1,
  'legacy thread resumes, verifies, appends and commits binding-only without placement or moves',
  JSON.stringify({ stored, placement: placementOf(stack.store, 's-legacy'), moves: movesOf(server) }))
}

// 6. A failed attempt on current A revokes clean A. Replacement C still
//    promotes, but A is not queued/retired and remains visible in S.
{
  const stack = await makeStack({ name: 'dirty-old-no-retire' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-dirty', messages: [user('q1')] })
  const serverGen = stack.coordinator.serverGeneration(server)
  server.enqueueTurn({ kind: 'fail', message: 'append attempt failed' })
  const failed = await drive(adapter, {
    sessionId: 's-dirty', messages: [user('q1'), assistant('a1'), user('q2')],
  })
  check(failed.code === 'SERVER'
    && !stack.coordinator.isClean(serverGen, 's-dirty', 1, 'thread-1', 'turn-1')
    && placementOf(stack.store, 's-dirty')?.target.lastTurnId === 'turn-1',
  'failed attempt on current A revokes clean without changing persisted target')
  server.enqueueTurn({ kind: 'complete', text: 'a3' })
  const rebuilt = await drive(adapter, {
    sessionId: 's-dirty', system: 'force-rebuild-after-dirty',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-dirty')
  check(rebuilt.finish?.kind === 'stop'
    && placement?.generation === 2 && placement.confirmedCurrent?.threadId === 'thread-2'
    && placement.pendingPromotion === null && placement.pendingRetirements.length === 0
    && placement.unresolved.some(issue => issue.reason === 'clean_evidence_missing'
      && issue.threadId === 'thread-1')
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && server.threads.get('thread-2')?.section?.id === 'sec-dsh'
    && movesOf(server).filter(move => move.threadId === 'thread-1' && move.sectionId === 'sec-hist').length === 1,
  'new clean generation promotes while dirty old A stays in S with unresolved clean_evidence_missing',
  JSON.stringify({ placement, moves: movesOf(server) }))
}

// 7. Runtime S change/empty suspends and clears pending without section RPCs;
//    restoring the setting never auto-resumes.
{
  const stack = await makeStack({ name: 'scope-change' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-scope', messages: [user('q1')] })
  const movesBefore = movesOf(server).length
  const createsBefore = callsOf(server, 'threadSection/create').length
  stack.env.scopeName = 'NEW'
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const changed = await drive(adapter, {
    sessionId: 's-scope', messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const suspended = placementOf(stack.store, 's-scope')
  check(changed.finish?.kind === 'stop'
    && suspended?.status === 'suspended' && suspended.suspendedReason === 'scope_changed'
    && suspended.scope.sectionName === 'DSH' && suspended.scope.sectionId === 'sec-dsh'
    && suspended.target.threadId === 'thread-1' && suspended.target.lastTurnId === 'turn-2'
    && suspended.pendingPromotion === null && suspended.pendingRetirements.length === 0
    && suspended.unresolved.some(issue => issue.reason === 'scope_changed')
    && movesOf(server).length === movesBefore
    && callsOf(server, 'threadSection/create').length === createsBefore,
  'scope name change suspends, syncs target and clears pending without create/move',
  JSON.stringify(suspended))
  stack.env.scopeName = ''
  server.enqueueTurn({ kind: 'complete', text: 'a3' })
  const disabled = await drive(adapter, {
    sessionId: 's-scope', messages: [user('q1'), assistant('a1'), user('q2'), assistant('a2'), user('q3')],
  })
  const off = placementOf(stack.store, 's-scope')
  check(disabled.finish?.kind === 'stop' && off?.status === 'suspended'
    && off.suspendedReason === 'display_disabled'
    && off.scope.sectionName === 'DSH'
    && off.unresolved.some(issue => issue.reason === 'display_disabled')
    && movesOf(server).length === movesBefore,
  'S empty suspends display_disabled and still commits target binding without actions',
  JSON.stringify(off))
  stack.env.scopeName = 'DSH'
  server.enqueueTurn({ kind: 'complete', text: 'a4' })
  const back = await drive(adapter, {
    sessionId: 's-scope',
    messages: [user('q1'), assistant('a1'), user('q2'), assistant('a2'), user('q3'), assistant('a3'), user('q4')],
  })
  const still = placementOf(stack.store, 's-scope')
  check(back.finish?.kind === 'stop' && still?.status === 'suspended'
    && still.suspendedReason === 'display_disabled'
    && still.target.lastTurnId === 'turn-4'
    && movesOf(server).length === movesBefore && server.deleteCalls === 0,
  'restored scope name does not auto-resume a suspended placement',
  JSON.stringify(still))
}

// 8. Reload recovery of T1 pending promotion: promotes with journal and T2 but
//    never grants clean; old pending retirement has no clean and becomes unresolved.
{
  const stack = await makeStack({ name: 'recover-t1', seedSections: false })
  const server = stack.env.current
  server.sections.push({ id: 'sec-dsh', name: 'DSH', appearance: null })
  server.sections.push({ id: 'sec-hist', name: 'DSH · 历史', appearance: null })
  server.addThread('old-a', {
    section: server.sections.find(section => section.id === 'sec-dsh'),
    turns: [{ id: 'turn-old', status: 'completed', items: [] }],
  })
  server.addThread('new-b', {
    section: server.sections.find(section => section.id === 'sec-hist'),
    turns: [{ id: 'turn-new', status: 'completed', items: [] }],
  })
  const binding = bindingFor('new-b', 'turn-new')
  const oldBinding = { ...bindingFor('old-a', 'turn-old'), lastUsed: Date.now() }
  const firstAck = await stack.store.commitBinding({
    sessionId: 's-rec', binding: oldBinding,
    placement: managedSession('old-a', 'turn-old'),
    expectedPlacement: null,
  })
  const seeded = managedSession('new-b', 'turn-new', {
    generation: 2, revision: 2,
    confirmedCurrent: { generation: 1, threadId: 'old-a', lastTurnId: 'turn-old', sectionId: 'sec-dsh' },
    pendingPromotion: {
      generation: 2, threadId: 'new-b', sectionId: 'sec-dsh',
      source: { kind: 'history', sectionId: 'sec-hist' },
    },
    pendingRetirements: [{
      threadId: 'old-a', retiredGeneration: 1, expectedTurnId: 'turn-old',
      expectedStatus: 'completed', sectionId: 'sec-dsh', historySectionId: 'sec-hist',
    }],
  })
  const seededAck = await stack.store.commitBinding({
    sessionId: 's-rec', binding, placement: seeded,
    expectedPlacement: { revision: 1, generation: 1 },
  })
  check(firstAck.ok && seededAck.ok, 'recovery T1 fixture accepted by store', JSON.stringify({ firstAck, seededAck }))
  await stack.manager.beforeTurn(server, 's-rec', 'DSH')
  const recovered = placementOf(stack.store, 's-rec')
  check(recovered?.confirmedCurrent?.threadId === 'new-b'
    && recovered.pendingPromotion === null
    && recovered.pendingRetirements.length === 0
    && recovered.unresolved.some(issue => issue.reason === 'clean_evidence_missing' && issue.threadId === 'old-a')
    && !stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-rec', 2, 'new-b', 'turn-new')
    && server.threads.get('old-a')?.section?.id === 'sec-dsh'
    && movesOf(server).length === 1,
  'reload reconcile promotes/T2 without granting clean and prunes old pending retirement despite B success',
  JSON.stringify({ recovered, clean: stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-rec', 2, 'new-b', 'turn-new') }))
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-rec', messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-rec')
  check(result.finish?.kind === 'stop' && result.text === 'a2'
    && placement?.confirmedCurrent?.threadId === 'new-b'
    && placement.pendingPromotion === null && placement.pendingRetirements.length === 0
    && placement.unresolved.some(issue => issue.reason === 'clean_evidence_missing'
      && issue.threadId === 'old-a')
    && server.threads.get('new-b')?.section?.id === 'sec-dsh'
    && server.threads.get('old-a')?.section?.id === 'sec-dsh'
    && movesOf(server).length === 1 && movesOf(server)[0].threadId === 'new-b',
  'reload T1 promotes B/T2 without clean; old A is never moved because process clean is absent',
  JSON.stringify({ placement, moves: movesOf(server), cleanB: stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-rec', 2, 'new-b', 'turn-new') }))
}

// 9. Reload finds B already in S but without a promote token: no T2, no retire.
{
  const stack = await makeStack({ name: 'recover-already-s', seedSections: false })
  const server = stack.env.current
  server.sections.push({ id: 'sec-dsh', name: 'DSH', appearance: null })
  server.sections.push({ id: 'sec-hist', name: 'DSH · 历史', appearance: null })
  const inS = server.sections.find(section => section.id === 'sec-dsh')
  server.addThread('old-a', { section: inS, turns: [{ id: 'turn-old', status: 'completed', items: [] }] })
  server.addThread('new-b', { section: inS, turns: [{ id: 'turn-new', status: 'completed', items: [] }] })
  const binding = bindingFor('new-b', 'turn-new')
  const oldBinding = { ...bindingFor('old-a', 'turn-old'), lastUsed: Date.now() }
  const firstAck = await stack.store.commitBinding({
    sessionId: 's-already', binding: oldBinding,
    placement: managedSession('old-a', 'turn-old'),
    expectedPlacement: null,
  })
  const seeded = managedSession('new-b', 'turn-new', {
    generation: 2, revision: 2,
    confirmedCurrent: { generation: 1, threadId: 'old-a', lastTurnId: 'turn-old', sectionId: 'sec-dsh' },
    pendingPromotion: {
      generation: 2, threadId: 'new-b', sectionId: 'sec-dsh',
      source: { kind: 'history', sectionId: 'sec-hist' },
    },
    pendingRetirements: [{
      threadId: 'old-a', retiredGeneration: 1, expectedTurnId: 'turn-old',
      expectedStatus: 'completed', sectionId: 'sec-dsh', historySectionId: 'sec-hist',
    }],
  })
  const seededAck = await stack.store.commitBinding({
    sessionId: 's-already', binding, placement: seeded,
    expectedPlacement: { revision: 1, generation: 1 },
  })
  check(firstAck.ok && seededAck.ok, 'recover-already-S fixture accepted by store', JSON.stringify({ firstAck, seededAck }))
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-already', messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-already')
  check(result.finish?.kind === 'stop'
    && placement?.confirmedCurrent?.threadId === 'old-a'
    && placement.confirmedCurrent.lastTurnId === 'turn-old'
    && placement.pendingPromotion === null
    && placement.pendingRetirements.length === 0
    && placement.unresolved.some(issue => issue.reason === 'clean_evidence_missing' && issue.threadId === 'old-a')
    && placement.unresolved.some(issue => issue.reason === 'target_not_current' && issue.threadId === 'new-b')
    && movesOf(server).length === 0 && server.threads.get('old-a')?.section?.id === 'sec-dsh',
  'B already in S with no own promote token is never retro-confirmed; A is not retired',
  JSON.stringify({ placement, moves: movesOf(server) }))
}

// 10. Residual inFlight token from before reload isolates matching session,
//     never replays the move, never fabricates session/scope.
{
  const stack = await makeStack({ name: 'recover-inflight', seedSections: false })
  const server = stack.env.current
  server.sections.push({ id: 'sec-dsh', name: 'DSH', appearance: null })
  server.sections.push({ id: 'sec-hist', name: 'DSH · 历史', appearance: null })
  server.addThread('stale-b', {
    section: null,
    turns: [{ id: 'turn-old', status: 'completed', items: [] }],
  })
  const binding = bindingFor('stale-b', 'turn-old')
  const seeded = managedSession('stale-b', 'turn-old', {
    confirmedCurrent: null,
    pendingPromotion: {
      generation: 1, threadId: 'stale-b', sectionId: 'sec-dsh', source: { kind: 'unfiled' },
    },
  })
  await stack.store.commitBinding({ sessionId: 's-stale', binding, placement: seeded, expectedPlacement: null })
  const staleOp = {
    token: 'stale-promote-token', kind: 'move', purpose: 'promote', sessionId: 's-stale',
    generation: 1, threadId: 'stale-b', sourceSectionId: null, targetSectionId: 'sec-dsh',
    startedAt: Date.now(),
  }
  await stack.store.updateJournal({ journal: { add: staleOp } })
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-stale', messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-stale')
  check(result.finish?.kind === 'stop'
    && placement?.status === 'suspended' && placement.suspendedReason === 'mutation_interrupted'
    && placement.pendingPromotion === null
    && placement.unresolved.some(issue => issue.reason === 'mutation_interrupted')
    && stack.store.getInFlight().some(op => op.token === 'stale-promote-token')
    && server.threads.get('stale-b')?.section === null
    && movesOf(server).length === 0 && server.threads.size === 1,
  'reloaded inFlight move token suspends matching session, retains token and performs no move',
  JSON.stringify({ placement, inflight: stack.store.getInFlight(), moves: movesOf(server) }))
}

// 11. Promotion move terminal outcomes are always followed by readback:
//     terminal failure/not-applied or success-with-noop clears the token and
//     records promotion_failed without retry; server_error-after-apply with
//     readback in S is still allowed to T2.
for (const planKind of ['server_error_no_apply', 'success_noop', 'server_error_after_apply']) {
  const stack = await makeStack({ name: `promote-${planKind}` })
  const server = stack.env.current
  server.movePlans.push({ kind: 'normal' }, { kind: planKind })
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: 's-move', messages: [user('q1')] })
  const placement = placementOf(stack.store, 's-move')
  const confirmed = planKind === 'server_error_after_apply'
  check(result.finish?.kind === 'stop' && result.text === 'a1' && result.code === undefined
    && placement?.pendingPromotion === null
    && (confirmed
      ? placement.confirmedCurrent?.threadId === 'thread-1'
        && placement.unresolved.length === 0
        && stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-move', 1, 'thread-1', 'turn-1')
      : placement.confirmedCurrent === null
        && placement.unresolved.some(issue => issue.reason === 'promotion_failed')
        && !stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-move', 1, 'thread-1', 'turn-1'))
    && server.threads.get('thread-1')?.section?.id === (confirmed ? 'sec-dsh' : 'sec-hist')
    && movesOf(server).length === 2 && stack.store.getInFlight().length === 0,
  `promotion ${planKind}: readback decides T2 vs promotion_failed, answer remains single finish`,
  JSON.stringify({ placement, moves: movesOf(server), inflight: stack.store.getInFlight() }))
  if (!confirmed) {
    const movesBefore = movesOf(server).length
    server.enqueueTurn({ kind: 'complete', text: 'a2' })
    const second = await drive(adapter, {
      sessionId: 's-move', messages: [user('q1'), assistant('a1'), user('q2')],
    })
    const after = placementOf(stack.store, 's-move')
    check(second.finish?.kind === 'stop' && movesOf(server).length === movesBefore
      && after?.pendingPromotion === null && after.confirmedCurrent === null
      && stack.store.getInFlight().length === 0,
    `promotion ${planKind}: next turn never auto-retries a failed promotion move`,
    JSON.stringify({ moves: movesOf(server), placement: after }))
  }
}

// 11b. Failed promotion of replacement C never retires old A.
{
  const stack = await makeStack({ name: 'promote-fail-keeps-old' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-keep', messages: [user('q1')] })
  server.movePlans.push({ kind: 'normal' }, { kind: 'server_error_no_apply' })
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-keep', system: 'replacement-promote-fails',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-keep')
  check(result.finish?.kind === 'stop'
    && placement?.generation === 2 && placement.target.threadId === 'thread-2'
    && placement.confirmedCurrent?.threadId === 'thread-1'
    && placement.pendingPromotion === null
    && placement.pendingRetirements.some(item => item.threadId === 'thread-1')
    && placement.unresolved.some(issue => issue.reason === 'promotion_failed')
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && server.threads.get('thread-2')?.section?.id === 'sec-hist'
    && movesOf(server).filter(move => move.threadId === 'thread-1' && move.sectionId === 'sec-hist').length === 1,
  'failed replacement promotion preserves old visible A in S and never retires it',
  JSON.stringify({ placement, moves: movesOf(server) }))
}

// 12. In-process promotion move without terminal: barrier blocks retry/retire;
//     late terminal + readback permits T2 on the next trigger without duplicate move.
{
  const stack = await makeStack({ name: 'late-promote-terminal', callTimeoutMs: 35 })
  const server = stack.env.current
  server.movePlans.push({ kind: 'normal' }, { kind: 'hold' })
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const first = await drive(adapter, { sessionId: 's-late', messages: [user('q1')] })
  const pending = placementOf(stack.store, 's-late')
  check(first.finish?.kind === 'stop' && first.text === 'a1'
    && pending?.pendingPromotion?.threadId === 'thread-1'
    && pending.confirmedCurrent === null
    && platformHeld(server) === 1
    && movesOf(server).length === 2
    && stack.store.getInFlight().some(op => op.purpose === 'promote' && op.threadId === 'thread-1'),
  'promotion move without terminal leaves durable token and pending, answer still succeeds',
  JSON.stringify({ held: platformHeld(server), placement: pending, inflight: stack.store.getInFlight() }))
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const second = await drive(adapter, {
    sessionId: 's-late', messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const stillPending = placementOf(stack.store, 's-late')
  check(second.finish?.kind === 'stop' && movesOf(server).length === 2
    && stillPending?.pendingPromotion?.threadId === 'thread-1'
    && stillPending.target.lastTurnId === 'turn-2'
    && stillPending.confirmedCurrent === null,
  'barrier prevents duplicate promote while thread remains in H; append preserves pending',
  JSON.stringify({ moves: movesOf(server), placement: stillPending }))
  const held = server.heldMutations[0]
  held.apply()
  held.resolveSuccess()
  await sleep(5)
  server.enqueueTurn({ kind: 'complete', text: 'a3' })
  const third = await drive(adapter, {
    sessionId: 's-late',
    messages: [user('q1'), assistant('a1'), user('q2'), assistant('a2'), user('q3')],
  })
  const confirmed = placementOf(stack.store, 's-late')
  check(third.finish?.kind === 'stop'
    && movesOf(server).length === 2
    && confirmed?.pendingPromotion === null
    && confirmed.confirmedCurrent?.threadId === 'thread-1'
    && confirmed.confirmedCurrent?.lastTurnId === 'turn-3'
    && confirmed.target.lastTurnId === 'turn-3'
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && stack.store.getInFlight().length === 0,
  'late terminal + readback confirms T2 on next trigger without duplicate move; append then advances current',
  JSON.stringify({ moves: movesOf(server), placement: confirmed, inflight: stack.store.getInFlight() }))
  check(stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-late', 1, 'thread-1', 'turn-2') === false
    && stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-late', 1, 'thread-1', 'turn-3') === true,
  'T2 recovery itself grants no clean; subsequent full append commits new clean')
}

// 13. Stage move without terminal is presentation-only: first success commits
//     binding-only; late cleanup never retroactively manages the thread.
{
  const stack = await makeStack({ name: 'stage-unknown', callTimeoutMs: 35 })
  const server = stack.env.current
  server.movePlans.push({ kind: 'hold' })
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const first = await drive(adapter, { sessionId: 's-stage', messages: [user('q1')] })
  check(first.finish?.kind === 'stop'
    && placementOf(stack.store, 's-stage') === undefined
    && stack.store.getBindings()['s-stage']?.threadId === 'thread-1'
    && platformHeld(server) === 1
    && movesOf(server).length === 1
    && server.threads.get('thread-1')?.section === null
    && stack.store.getInFlight().some(op => op.purpose === 'stage'),
  'unknown stage move leaves candidate unfiled, blocks promotion and still commits binding-only',
  JSON.stringify({ placement: placementOf(stack.store, 's-stage'), inflight: stack.store.getInFlight(), moves: movesOf(server) }))
  const held = server.heldMutations[0]
  held.apply()
  held.resolveSuccess()
  await sleep(5)
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const second = await drive(adapter, {
    sessionId: 's-stage', messages: [user('q1'), assistant('a1'), user('q2')],
  })
  check(second.finish?.kind === 'stop' && placementOf(stack.store, 's-stage') === undefined
    && stack.store.getInFlight().length === 0
    && server.threads.get('thread-1')?.section?.id === 'sec-hist'
    && movesOf(server).length === 1,
  'late stage cleanup leaves binding unmanaged forever; no retroactive placement or promotion',
  JSON.stringify({ moves: movesOf(server), inflight: stack.store.getInFlight() }))
}

// 14. Section create single-flight across adapters/sessions; create timeout does
//     not duplicate; query failure is not absence and creates nothing.
{
  const stack = await makeStack({ name: 'create-singleflight', seedSections: false, callTimeoutMs: 250 })
  const server = stack.env.current
  server.addThread('cand-1')
  server.addThread('cand-2')
  server.createPlans.push({ kind: 'hold' })
  const p1 = stack.manager.stageCandidate(server, 'cs-1', 'cand-1', 'DSH')
  const p2 = stack.manager.stageCandidate(server, 'cs-2', 'cand-2', 'DSH')
  await waitFor(() => server.heldMutations.length === 1, 'single create sent')
  const held = server.heldMutations[0]
  check(callsOf(server, 'threadSection/create').length === 1
    && movesOf(server).length === 0,
  'two concurrent stage callers share one threadSection/create call')
  held.apply()
  held.resolveSuccess()
  await Promise.all([p1, p2])
  const history = server.sections.filter(section => section.name === 'DSH · 历史')
  check(callsOf(server, 'threadSection/create').length === 1
    && history.length === 1
    && server.threads.get('cand-1')?.section?.id === history[0].id
    && server.threads.get('cand-2')?.section?.id === history[0].id
    && movesOf(server).length === 2,
  'single-flight result is reused by both candidates; no duplicate section or failed move')
}
{
  const stack = await makeStack({
    name: 'create-timeout', seedSections: false, callTimeoutMs: 35, reconcileBudgetMs: 300,
  })
  const server = stack.env.current
  server.addThread('cand-timeout')
  server.createPlans.push({ kind: 'hold' }, { kind: 'normal' })
  await stack.manager.stageCandidate(server, 's-ct', 'cand-timeout', 'DSH')
  check(callsOf(server, 'threadSection/create').length === 1
    && movesOf(server).length === 0
    && server.threads.get('cand-timeout')?.section === null
    && stack.store.getInFlight().some(op => op.kind === 'create' && op.sectionName === 'DSH · 历史'),
  'create timeout leaves durable create journal/barrier and does not move candidate')
  await stack.manager.stageCandidate(server, 's-ct', 'cand-timeout', 'DSH')
  check(callsOf(server, 'threadSection/create').length === 1,
    'second stage during unresolved create sends no duplicate create')
  const held = server.heldMutations[0]
  held.apply()
  held.resolveSuccess()
  await sleep(5)
  await stack.manager.beforeTurn(server, 's-ct', 'DSH')
  check(callsOf(server, 'threadSection/create').length === 1
    && stack.store.getInFlight().length === 0,
  'late create terminal + readback clears token without retrying create')
  await stack.manager.stageCandidate(server, 's-ct', 'cand-timeout', 'DSH')
  check(server.threads.get('cand-timeout')?.section?.name === 'DSH · 历史'
    && callsOf(server, 'threadSection/create').length === 1
    && movesOf(server).length === 1,
  'later stage uses the resolved H and moves once with no second create')
}
{
  const stack = await makeStack({ name: 'section-query-fail', seedSections: false })
  const server = stack.env.current
  server.sectionListFailures = 20
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: 's-qfail', messages: [user('q1')] })
  check(result.finish?.kind === 'stop' && placementOf(stack.store, 's-qfail') === undefined
    && stack.store.getBindings()['s-qfail']?.threadId === 'thread-1'
    && callsOf(server, 'threadSection/create').length === 0
    && movesOf(server).length === 0 && server.deleteCalls === 0,
  'section query failure is not absence: no create/move, successful binding-only commit')
}

// 15. User-moved old thread is never pulled back or retired; pending becomes unresolved.
{
  const stack = await makeStack({ name: 'user-moved-old' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-moved', messages: [user('q1')] })
  server.threads.get('thread-1').section = server.sections.find(section => section.id === 'sec-other')
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-moved', system: 'replacement-with-user-moved-old',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-moved')
  const moves = movesOf(server)
  check(result.finish?.kind === 'stop'
    && placement?.confirmedCurrent?.threadId === 'thread-2'
    && placement.pendingRetirements.length === 0
    && placement.unresolved.some(issue => issue.reason === 'old_not_in_current_section'
      && issue.threadId === 'thread-1')
    && server.threads.get('thread-1')?.section?.id === 'sec-other'
    && moves.filter(move => move.sectionId === 'sec-hist' && move.threadId === 'thread-1').length === 1
    && server.deleteCalls === 0,
  'user-moved old A remains in Other; tokenized retirement is not sent; unresolved recorded',
  JSON.stringify({ placement, moves }))
}

// 16. T1 durable ack failure after delivered answer: no promotion/placement/clean/second failure.
{
  let renameCount = 0
  const failAt = 3 // stage journal add (1), stage cleanup (2), T1 commit (3)
  const io = {
    readFile: (path, encoding) => fsReadFile(path, encoding),
    mkdir: async (path, options) => await fsMkdir(path, options),
    writeFile: (path, data, options) => fsWriteFile(path, data, options),
    rename: async (from, to) => {
      renameCount += 1
      if (renameCount === failAt) throw Object.assign(new Error('T1 simulated failure'), { code: 'EACCES' })
      await fsRename(from, to)
    },
    rm: (path, options) => fsRm(path, options),
  }
  const stack = await makeStack({ name: 't1-ack-failure', storeIo: io })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: 's-t1fail', messages: [user('q1')] })
  check(result.finish?.kind === 'stop' && result.code === undefined && result.text === 'a1'
    && bindingOf(adapter, 's-t1fail') === undefined
    && stack.store.getBindings()['s-t1fail'] === undefined
    && placementOf(stack.store, 's-t1fail') === undefined
    && server.threads.get('thread-1')?.section?.id === 'sec-hist'
    && movesOf(server).length === 1 && server.deleteCalls === 0
    && stack.store.getInFlight().length === 0
    && !stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-t1fail', 1, 'thread-1', 'turn-1'),
  'T1 ack failure publishes no binding/placement, promotes nothing, records no clean, no second terminal',
  JSON.stringify({ result, moves: movesOf(server), binding: stack.store.getBindings()['s-t1fail'] }))
}

// 17. Promotion move applied but readback failed: barrier/token stays; later
//     readback on a new trigger confirms T2, while no duplicate move is sent.
{
  const stack = await makeStack({ name: 'promote-readback-fail' })
  const server = stack.env.current
  server.movePlans.push(
    { kind: 'normal' },
    { kind: 'normal', afterApply: () => { server.threadListFailures = 1 } },
  )
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const first = await drive(adapter, { sessionId: 's-rbfail', messages: [user('q1')] })
  const pending = placementOf(stack.store, 's-rbfail')
  check(first.finish?.kind === 'stop'
    && pending?.pendingPromotion?.threadId === 'thread-1'
    && pending.confirmedCurrent === null
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && movesOf(server).length === 2
    && stack.store.getInFlight().some(op => op.purpose === 'promote')
    && !stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-rbfail', 1, 'thread-1', 'turn-1'),
  'move with failed readback confirms nothing and keeps token/barrier pending',
  JSON.stringify({ pending, inflight: stack.store.getInFlight(), moves: movesOf(server) }))
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const second = await drive(adapter, {
    sessionId: 's-rbfail', messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-rbfail')
  check(second.finish?.kind === 'stop'
    && placement?.pendingPromotion === null
    && placement.confirmedCurrent?.threadId === 'thread-1'
    && placement.confirmedCurrent?.lastTurnId === 'turn-2'
    && placement.target.lastTurnId === 'turn-2'
    && movesOf(server).length === 2
    && stack.store.getInFlight().length === 0,
  'later successful readback confirms existing token via T2 and no duplicate promotion move',
  JSON.stringify({ placement, moves: movesOf(server), inflight: stack.store.getInFlight() }))
}

function platformHeld(server) {
  return server.heldMutations.length
}

// 18. Ambiguous S is neither created, selected, nor staged (candidate stays
//     unfiled and management commit is binding-only).
{
  const stack = await makeStack({ name: 's-ambiguous', seedSections: false })
  const server = stack.env.current
  server.sections.push({ id: 'sec-s1', name: 'DSH', appearance: null })
  server.sections.push({ id: 'sec-s2', name: 'DSH', appearance: null })
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: 's-samb', messages: [user('q1')] })
  check(result.finish?.kind === 'stop'
    && placementOf(stack.store, 's-samb') === undefined
    && stack.store.getBindings()['s-samb']?.threadId === 'thread-1'
    && server.threads.get('thread-1')?.section === null
    && movesOf(server).length === 0
    && callsOf(server, 'threadSection/create').length === 0
    && server.deleteCalls === 0,
  'ambiguous runtime S blocks staging/create/move; successful turn stays binding-only',
  JSON.stringify({ moves: movesOf(server), creates: callsOf(server, 'threadSection/create').length }))
}

// 19. Staging unknown on a replacement while prior placement is active:
//     successful binding still commits and synchronizes target, but session
//     suspends mutation_interrupted and preserves old visible A untouched.
{
  const stack = await makeStack({ name: 'stage-unknown-old-active', callTimeoutMs: 35 })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-stale-old', messages: [user('q1')] })
  server.movePlans.push({ kind: 'hold' })
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-stale-old', system: 'replacement-stage-unknown',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-stale-old')
  check(result.finish?.kind === 'stop'
    && placement?.status === 'suspended' && placement.suspendedReason === 'mutation_interrupted'
    && placement.generation === 2 && placement.target.threadId === 'thread-2'
    && placement.target.lastTurnId === 'turn-2'
    && placement.confirmedCurrent?.threadId === 'thread-1'
    && placement.pendingPromotion === null && placement.pendingRetirements.length === 0
    && placement.unresolved.some(issue => issue.reason === 'mutation_interrupted')
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && server.threads.get('thread-2')?.section === null
    && stack.store.getInFlight().some(op => op.purpose === 'stage'),
  'active replacement with unknown staging suspends/syncs binding, preserves A, never promotes new B',
  JSON.stringify({ placement, moves: movesOf(server), inflight: stack.store.getInFlight() }))
}

// 20. A new app-server object invalidates section cache/server-gen clean:
//     replacement still promotes C on the new server but old A is not retired.
{
  const stack = await makeStack({ name: 'new-server-generation' })
  const server1 = stack.env.current
  const adapter = stack.makeAdapter()
  server1.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-gen', messages: [user('q1')] })
  const server2 = new FakeCodex(stack.world)
  stack.env.current = server2
  server2.sectionPageCap = 1
  server2.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-gen', system: 'new-server-replacement',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-gen')
  check(result.finish?.kind === 'stop'
    && placement?.generation === 2 && placement.confirmedCurrent?.threadId === 'thread-2'
    && placement.pendingPromotion === null && placement.pendingRetirements.length === 0
    && placement.unresolved.some(issue => issue.reason === 'clean_evidence_missing'
      && issue.threadId === 'thread-1')
    && server2.threads.get('thread-2')?.section?.id === 'sec-dsh'
    && server2.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && callsOf(server2, 'threadSection/list').length >= 3
    && movesOf(server2).length === 2
    && server2.deleteCalls === 0,
  'new server generation uses fresh section discovery, promotes C, but old clean is not honored for A',
  JSON.stringify({ placement, server2Moves: movesOf(server2), listCalls: callsOf(server2, 'threadSection/list').length }))
}

// 21. External rename of the stored S id while config name is unchanged:
//     revalidation detects scope inconsistency, suspends and clears pending
//     without promoting the replacement into the renamed section.
{
  const stack = await makeStack({ name: 'external-s-rename' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-rename', messages: [user('q1')] })
  const section = server.sections.find(entry => entry.id === 'sec-dsh')
  section.name = 'DSH externally renamed'
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-rename', system: 'replacement-after-s-rename',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-rename')
  check(result.finish?.kind === 'stop'
    && placement?.status === 'suspended' && placement.suspendedReason === 'scope_changed'
    && placement.target.threadId === 'thread-2'
    && placement.confirmedCurrent?.threadId === 'thread-1'
    && placement.pendingPromotion === null && placement.pendingRetirements.length === 0
    && placement.unresolved.some(issue => issue.reason === 'scope_changed')
    && !movesOf(server).some(move => move.threadId === 'thread-2' && move.sectionId === 'sec-dsh')
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && server.threads.get('thread-2')?.section === null,
  'ID/name scope revalidation suspends instead of promoting or retiring after external section rename',
  JSON.stringify({ placement, moves: movesOf(server) }))
}

// 22. A persistence fence raised by presentation journal during candidate
//     staging is rechecked before starting the turn: no turn/start RPC is sent
//     and no second failed finish is emitted.
{
  const release = deferred()
  const reached = deferred()
  let holdFirstRename = true
  const io = {
    readFile: (path, encoding) => fsReadFile(path, encoding),
    mkdir: async (path, options) => await fsMkdir(path, options),
    writeFile: (path, data, options) => fsWriteFile(path, data, options),
    rename: async (from, to) => {
      if (holdFirstRename) {
        holdFirstRename = false
        reached.resolve()
        await release.promise
      }
      await fsRename(from, to)
    },
    rm: (path, options) => fsRm(path, options),
  }
  const stack = await makeStack({ name: 'stage-fence', storeIo: io, storeTimeoutMs: 30 })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'unused' })
  const run = drive(adapter, { sessionId: 's-fence', messages: [user('q1')] })
  await reached.promise
  const result = await run
  check(result.code === 'INVALID_REQUEST' && result.finish === undefined
    && callsOf(server, 'turn/start').length === 0
    && movesOf(server).length === 0
    && stack.store.isPersistFenced(),
  'journal persistence timeout during staging blocks the turn before turn/start RPC',
  JSON.stringify({ result: { code: result.code, finish: result.finish }, turns: callsOf(server, 'turn/start').length, fenced: stack.store.isPersistFenced() }))
  release.resolve()
  await waitFor(() => !stack.store.isPersistFenced(), 'staging late write fence settlement')
  check(stack.store.getInFlight().some(op => op.purpose === 'stage' && op.threadId === 'thread-1'),
    'late journal write remains on disk as residual stage token after caller timeout')
}

// 23. Real CodexAppServer detached API reports not_sent before any child and
//     confirms termination after stop without spawning the CLI.
{
  const server = new CodexAppServer({
    bin: '/nonexistent/codex-not-spawned', cwd: '/tmp',
    logger: { debug: () => {}, warn: () => {} }, clientVersion: '0.180.0',
  })
  const before = server.requestDetached('thread/section/move', { threadId: 'x', sectionId: null })
  await server.stop()
  const terminated = await Promise.race([
    server.waitForTermination().then(() => true),
    sleep(50).then(() => false),
  ])
  check(before.state === 'not_sent' && server.processTerminated && terminated,
    'CodexAppServer.requestDetached is not_sent with no transport; stop positively confirms termination')
}

// 24. Cache is never authority for display writes: post-success ambiguity,
//     H rename, and reloaded abandoned H create barrier all prevent wrong moves.
{
  const stack = await makeStack({ name: 'dup-s-after-success' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-dups', messages: [user('q1')] })
  const movesBefore = movesOf(server).length
  server.addSection('DSH', 'sec-dsh-dup')
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-dups', system: 'replacement-after-dup-s',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-dups')
  check(result.finish?.kind === 'stop' && movesOf(server).length === movesBefore
    && placement?.status === 'suspended' && placement.suspendedReason === 'scope_changed'
    && placement.pendingPromotion === null && placement.pendingRetirements.length === 0
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && server.threads.get('thread-2')?.section === null,
  'duplicate S after success invalidates cache: no stage/promote/retire, scope suspends',
  JSON.stringify({ placement, moves: movesOf(server) }))
}
{
  const stack = await makeStack({ name: 'dup-h-after-success' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-duph', messages: [user('q1')] })
  server.addSection('DSH · 历史', 'sec-hist-dup')
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-duph', system: 'replacement-after-dup-h',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-duph')
  const moves = movesOf(server)
  check(result.finish?.kind === 'stop'
    && placement?.confirmedCurrent?.threadId === 'thread-2'
    && placement.pendingRetirements.some(item => item.threadId === 'thread-1')
    && placement.unresolved.some(issue => issue.reason === 'section_ambiguous')
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && server.threads.get('thread-2')?.section?.id === 'sec-dsh'
    && !moves.some(move => move.threadId === 'thread-1' && move.sectionId === 'sec-hist'
      && moves.filter(item => item.threadId === 'thread-1' && item.sectionId === 'sec-hist').length > 1)
    && !moves.some(move => move.threadId === 'thread-2' && move.sectionId === 'sec-hist'),
  'duplicate H prevents staging C into H and prevents retiring old A; C still promotes independently to S',
  JSON.stringify({ placement, moves }))
}
{
  const stack = await makeStack({ name: 'rename-h-after-success' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-renh', messages: [user('q1')] })
  server.sections.find(section => section.id === 'sec-hist').name = 'History renamed by user'
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-renh', system: 'replacement-after-h-rename',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-renh')
  check(result.finish?.kind === 'stop'
    && placement?.confirmedCurrent?.threadId === 'thread-2'
    && placement.pendingRetirements.some(item => item.threadId === 'thread-1')
    && placement.unresolved.some(issue => issue.reason === 'section_unavailable')
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && server.threads.get('thread-2')?.section?.id === 'sec-dsh'
    && !movesOf(server).some(move => move.threadId === 'thread-2' && move.sectionId === 'sec-hist'),
  'renamed H blocks staging C into renamed section and blocks retiring A; pending preserved',
  JSON.stringify({ placement, moves: movesOf(server) }))
}
{
  const stack = await makeStack({ name: 'abandoned-h-create' })
  const server = stack.env.current
  const seeded = await stack.store.updateJournal({
    journal: {
      add: { token: 'abandoned-h-create', kind: 'create', sectionName: 'DSH · 历史', startedAt: Date.now() },
    },
  })
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: 's-abh', messages: [user('q1')] })
  const placement = placementOf(stack.store, 's-abh')
  check(seeded.ok && result.finish?.kind === 'stop'
    && placement?.confirmedCurrent?.threadId === 'thread-1'
    && placement.scope.historySectionId === null
    && placement.unresolved.some(issue => issue.reason === 'section_create_uncertain')
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && !movesOf(server).some(move => move.sectionId === 'sec-hist')
    && stack.store.getInFlight().some(op => op.token === 'abandoned-h-create')
    && callsOf(server, 'threadSection/create').length === 0,
  'reloaded abandoned H create barrier overrides cached H: no H move/create, S path proceeds independently',
  JSON.stringify({ placement, moves: movesOf(server), inflight: stack.store.getInFlight() }))
}

// 25. Incomplete RPC fields are unavailable (never null/end-of-pages), and
//     staging rejects active/systemError/ephemeral candidates.
{
  const stack = await makeStack({ name: 'missing-section-cursor', seedSections: false })
  const server = stack.env.current
  server.omitSectionListNextCursor = true
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: 's-nocursor', messages: [user('q1')] })
  check(result.finish?.kind === 'stop' && placementOf(stack.store, 's-nocursor') === undefined
    && callsOf(server, 'threadSection/create').length === 0 && movesOf(server).length === 0
    && callsOf(server, 'threadSection/list').length > 0,
  'threadSection/list missing nextCursor is unavailable: zero creates/moves, binding-only')
}
{
  const stack = await makeStack({ name: 'missing-thread-section' })
  const server = stack.env.current
  server.omitThreadListSection = true
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: 's-nosection', messages: [user('q1')] })
  check(result.finish?.kind === 'stop' && placementOf(stack.store, 's-nosection') === undefined
    && movesOf(server).length === 0 && server.threads.get('thread-1')?.section === null,
  'thread/list missing section is not interpreted as unfiled: no staging move, binding-only')
}
{
  const stack = await makeStack({ name: 'missing-thread-cursor' })
  const server = stack.env.current
  server.omitThreadListNextCursor = true
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: 's-nothreadcursor', messages: [user('q1')] })
  check(result.finish?.kind === 'stop' && placementOf(stack.store, 's-nothreadcursor') === undefined
    && movesOf(server).length === 0,
  'thread/list missing nextCursor is unavailable, never treated as complete page')
}
for (const mode of ['active', 'ephemeral']) {
  const stack = await makeStack({ name: `stage-reject-${mode}` })
  const server = stack.env.current
  if (mode === 'active') server.startStatus = { type: 'active', activeFlags: [] }
  else server.forceEphemeral = true
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: `s-rej-${mode}`, messages: [user('q1')] })
  const placement = placementOf(stack.store, `s-rej-${mode}`)
  check(result.finish?.kind === 'stop'
    && !movesOf(server).some(move => move.sectionId === 'sec-hist')
    && (mode === 'ephemeral' ? placement === undefined : true),
  `staging rejects ${mode} candidate before any H move`,
  JSON.stringify({ moves: movesOf(server), placement }))
}

// 26. T1/T2/append ack identity/revision/generation closures stop promotion,
//     clean and retirement on mismatch or timeout even when the store advanced.
{
  for (const field of ['sessionRevision', 'placementGeneration', 'bindingThreadId', 'bindingLastTurnId']) {
    const stack = await makeStack({ name: `t1-ack-${field}` })
    const server = stack.env.current
    const adapter = stack.makeAdapter()
    const orig = stack.store.commitBinding.bind(stack.store)
    let corrupted = false
    stack.store.commitBinding = async (input) => {
      const ack = await orig(input)
      if (!corrupted && ack.ok && input.placement !== undefined) {
        corrupted = true
        if (field === 'sessionRevision') return { ...ack, sessionRevision: (ack.sessionRevision ?? 0) + 1 }
        if (field === 'placementGeneration') return { ...ack, placementGeneration: (ack.placementGeneration ?? 0) + 1 }
        if (field === 'bindingThreadId') return { ...ack, bindingThreadId: 'wrong-thread' }
        return { ...ack, bindingLastTurnId: 'wrong-turn' }
      }
      return ack
    }
    server.enqueueTurn({ kind: 'complete', text: 'a1' })
    const result = await drive(adapter, { sessionId: 's-ack', messages: [user('q1')] })
    const placement = placementOf(stack.store, 's-ack')
    check(result.finish?.kind === 'stop' && result.code === undefined
      && placement?.confirmedCurrent === null
      && placement.pendingPromotion?.threadId === 'thread-1'
      && server.threads.get('thread-1')?.section?.id === 'sec-hist'
      && movesOf(server).length === 1
      && !stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-ack', 1, 'thread-1', 'turn-1')
      && bindingOf(adapter, 's-ack') === undefined,
    `T1 ack ${field} mismatch blocks promote/clean/local publish despite underlying T1 commit`,
    JSON.stringify({ placement, moves: movesOf(server) }))
  }
}
for (const field of ['bindingThreadId', 'placementGeneration', 'sessionRevision']) {
  const stack = await makeStack({ name: `t2-ack-${field}` })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-t2', messages: [user('q1')] })
  const orig = stack.store.updatePlacement.bind(stack.store)
  let corrupted = false
  stack.store.updatePlacement = async (input) => {
    const ack = await orig(input)
    if (!corrupted && ack.ok && input.placement.pendingPromotion === null
      && input.placement.confirmedCurrent?.threadId === 'thread-2') {
      corrupted = true
      if (field === 'bindingThreadId') return { ...ack, bindingThreadId: 'wrong-thread' }
      if (field === 'placementGeneration') return { ...ack, placementGeneration: (ack.placementGeneration ?? 0) + 1 }
      return { ...ack, sessionRevision: (ack.sessionRevision ?? 0) + 1 }
    }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-t2', system: 'replacement-for-t2-ack',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-t2')
  const moves = movesOf(server)
  check(result.finish?.kind === 'stop' && result.code === undefined
    && placement?.confirmedCurrent?.threadId === 'thread-2'
    && placement.pendingRetirements.some(item => item.threadId === 'thread-1')
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && moves.length === 4
    && !stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-t2', 2, 'thread-2', 'turn-2'),
  `T2 ack ${field} mismatch stops clean/retire in this reconcile despite committed T2`,
  JSON.stringify({ placement, moves }))
}
{
  const stack = await makeStack({ name: 't2-timeout-published' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-t2to', messages: [user('q1')] })
  const orig = stack.store.updatePlacement.bind(stack.store)
  let triggered = false
  let underlying
  stack.store.updatePlacement = async (input) => {
    if (!triggered && input.placement.pendingPromotion === null
      && input.placement.confirmedCurrent?.threadId === 'thread-2') {
      triggered = true
      underlying = orig(input)
      return { ok: false, code: 'timeout' }
    }
    return await orig(input)
  }
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-t2to', system: 'replacement-for-t2-timeout',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  await underlying
  const placement = placementOf(stack.store, 's-t2to')
  check(result.finish?.kind === 'stop' && result.code === undefined
    && placement?.confirmedCurrent?.threadId === 'thread-2'
    && placement.pendingRetirements.some(item => item.threadId === 'thread-1')
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && movesOf(server).length === 4
    && !stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-t2to', 2, 'thread-2', 'turn-2'),
  'T2 caller timeout with published snapshot does not grant clean or retire A in same reconcile',
  JSON.stringify({ placement, moves: movesOf(server) }))
}
{
  const stack = await makeStack({ name: 'append-ack-bad' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-appack', messages: [user('q1')] })
  const orig = stack.store.commitBinding.bind(stack.store)
  let corrupted = false
  stack.store.commitBinding = async (input) => {
    const ack = await orig(input)
    if (!corrupted && ack.ok && input.placement?.target.lastTurnId === 'turn-2') {
      corrupted = true
      return { ...ack, sessionRevision: (ack.sessionRevision ?? 0) + 1 }
    }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-appack', messages: [user('q1'), assistant('a1'), user('q2')],
  })
  check(result.finish?.kind === 'stop' && result.code === undefined
    && placementOf(stack.store, 's-appack')?.target.lastTurnId === 'turn-2'
    && bindingOf(adapter, 's-appack')?.lastTurnId === 'turn-1'
    && !stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-appack', 1, 'thread-1', 'turn-2')
    && movesOf(server).length === 2,
  'append ack revision mismatch keeps old local export, records no new clean and no moves',
  JSON.stringify({ stored: placementOf(stack.store, 's-appack'), exported: bindingOf(adapter, 's-appack') }))
}

// 27. Revalidation after journal ack and inherited create budgets.
{
  const stack = await makeStack({ name: 'retire-journal-user-move' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-rj', messages: [user('q1')] })
  const orig = stack.store.updateJournal.bind(stack.store)
  let fired = false
  stack.store.updateJournal = async (input) => {
    const ack = await orig(input)
    if (!fired && input.journal.add?.purpose === 'retire') {
      fired = true
      server.threads.get('thread-1').section = server.sections.find(section => section.id === 'sec-other')
    }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-rj', system: 'replacement-retire-journal-wait',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-rj')
  check(result.finish?.kind === 'stop' && fired
    && placement?.confirmedCurrent?.threadId === 'thread-2'
    && placement.pendingRetirements.length === 0
    && placement.unresolved.some(issue => issue.reason === 'old_not_in_current_section'
      && issue.threadId === 'thread-1')
    && server.threads.get('thread-1')?.section?.id === 'sec-other'
    && movesOf(server).filter(move => move.threadId === 'thread-1' && move.sectionId === 'sec-hist').length === 1
    && stack.store.getInFlight().length === 0,
  'user move during retire journal wait revalidates before send: no retire move, token discarded, unresolved',
  JSON.stringify({ placement, moves: movesOf(server), inflight: stack.store.getInFlight() }))
}
{
  const stack = await makeStack({ name: 'promote-journal-scope-off' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  const orig = stack.store.updateJournal.bind(stack.store)
  let fired = false
  stack.store.updateJournal = async (input) => {
    const ack = await orig(input)
    if (!fired && input.journal.add?.purpose === 'promote') {
      fired = true
      stack.env.scopeName = ''
    }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: 's-pj', messages: [user('q1')] })
  const placement = placementOf(stack.store, 's-pj')
  check(result.finish?.kind === 'stop' && fired
    && placement?.status === 'suspended' && placement.suspendedReason === 'display_disabled'
    && placement.pendingPromotion === null
    && server.threads.get('thread-1')?.section?.id === 'sec-hist'
    && movesOf(server).length === 1
    && stack.store.getInFlight().length === 0
    && !stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-pj', 1, 'thread-1', 'turn-1'),
  'scope disabled during promote journal wait prevents S move, discards token, suspends display_disabled',
  JSON.stringify({ placement, moves: movesOf(server), inflight: stack.store.getInFlight() }))
}
{
  const stack = await makeStack({ name: 'promote-journal-budget', reconcileBudgetMs: 80, callTimeoutMs: 150 })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  const orig = stack.store.updateJournal.bind(stack.store)
  let fired = false
  stack.store.updateJournal = async (input) => {
    const ack = await orig(input)
    if (!fired && input.journal.add?.purpose === 'promote') {
      fired = true
      await sleep(120)
    }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: 's-pbudget', messages: [user('q1')] })
  const placement = placementOf(stack.store, 's-pbudget')
  check(result.finish?.kind === 'stop' && fired
    && placement?.pendingPromotion?.threadId === 'thread-1'
    && placement.confirmedCurrent === null
    && server.threads.get('thread-1')?.section?.id === 'sec-hist'
    && movesOf(server).length === 1
    && stack.store.getInFlight().length === 0,
  'budget exhausted while waiting persist ack prevents promote RPC; unsent journal token is cleaned',
  JSON.stringify({ placement, moves: movesOf(server), inflight: stack.store.getInFlight() }))
}
{
  const stack = await makeStack({
    name: 'stage-budget-background-create', seedSections: false,
    reconcileBudgetMs: 30, callTimeoutMs: 200,
  })
  const server = stack.env.current
  server.sections.push({ id: 'sec-dsh', name: 'DSH', appearance: null })
  server.sectionListDelayMs = 100
  server.sectionListDelayOnCall = 2
  server.addThread('cand-bg')
  await stack.manager.stageCandidate(server, 's-bg', 'cand-bg', 'DSH')
  await sleep(150)
  check(callsOf(server, 'threadSection/create').length === 0 && movesOf(server).length === 0,
    'background section lookup inherits caller deadline and never initiates create after stage returned',
    JSON.stringify({ creates: callsOf(server, 'threadSection/create').length, listCalls: server.sectionListCalls }))
}
{
  const stack = await makeStack({ name: 'stage-journal-scope-off' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  const orig = stack.store.updateJournal.bind(stack.store)
  let fired = false
  stack.store.updateJournal = async (input) => {
    const ack = await orig(input)
    if (!fired && input.journal.add?.purpose === 'stage') {
      fired = true
      stack.env.scopeName = ''
    }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: 's-sj', messages: [user('q1')] })
  check(result.finish?.kind === 'stop' && fired
    && server.threads.get('thread-1')?.section === null
    && movesOf(server).length === 0
    && stack.store.getInFlight().length === 0
    && placementOf(stack.store, 's-sj') === undefined
    && stack.store.getBindings()['s-sj']?.threadId === 'thread-1',
  'scope disabled during stage journal wait discards unsent stage move; successful turn commits binding-only',
  JSON.stringify({ moves: movesOf(server), inflight: stack.store.getInFlight() }))
}

// 28. Mutation-killing negatives: latest-turn IDs, old eligibility guards,
//     transport_error termination gate, and detached waiter reclamation.
{
  const stack = await makeStack({ name: 'old-a-latest-mismatch' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-oldlatest', messages: [user('q1')] })
  server.threads.get('thread-1').turns.push({ id: 'external-turn', status: 'completed', items: [] })
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-oldlatest', system: 'replacement-old-latest-mismatch',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-oldlatest')
  check(result.finish?.kind === 'stop'
    && placement?.confirmedCurrent?.threadId === 'thread-2'
    && placement.pendingRetirements.length === 0
    && placement.unresolved.some(issue => issue.reason === 'retirement_ineligible'
      && issue.threadId === 'thread-1')
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && movesOf(server).filter(move => move.threadId === 'thread-1' && move.sectionId === 'sec-hist').length === 1,
  'old A latest-turn ID mismatch blocks retirement and stays in S',
  JSON.stringify({ placement, moves: movesOf(server) }))
}
{
  const stack = await makeStack({ name: 'new-b-latest-mismatch-recovery', seedSections: false })
  const server = stack.env.current
  server.sections.push({ id: 'sec-dsh', name: 'DSH', appearance: null })
  server.sections.push({ id: 'sec-hist', name: 'DSH · 历史', appearance: null })
  server.addThread('old-a', {
    section: server.sections.find(section => section.id === 'sec-dsh'),
    turns: [{ id: 'turn-old', status: 'completed', items: [] }],
  })
  server.addThread('new-b', {
    section: server.sections.find(section => section.id === 'sec-hist'),
    turns: [{ id: 'turn-wrong', status: 'completed', items: [] }],
  })
  const oldBinding = bindingFor('old-a', 'turn-old')
  const binding = bindingFor('new-b', 'turn-new')
  await stack.store.commitBinding({
    sessionId: 's-bwrong', binding: oldBinding,
    placement: managedSession('old-a', 'turn-old'), expectedPlacement: null,
  })
  const seeded = managedSession('new-b', 'turn-new', {
    generation: 2, revision: 2,
    confirmedCurrent: { generation: 1, threadId: 'old-a', lastTurnId: 'turn-old', sectionId: 'sec-dsh' },
    pendingPromotion: {
      generation: 2, threadId: 'new-b', sectionId: 'sec-dsh',
      source: { kind: 'history', sectionId: 'sec-hist' },
    },
  })
  await stack.store.commitBinding({
    sessionId: 's-bwrong', binding, placement: seeded,
    expectedPlacement: { revision: 1, generation: 1 },
  })
  await stack.manager.beforeTurn(server, 's-bwrong', 'DSH')
  const placement = placementOf(stack.store, 's-bwrong')
  check(placement?.pendingPromotion === null
    && placement.unresolved.some(issue => issue.reason === 'target_not_current' && issue.threadId === 'new-b')
    && server.threads.get('new-b')?.section?.id === 'sec-hist'
    && movesOf(server).length === 0,
  'recovery B latest-turn ID mismatch refuses promotion and leaves B in H',
  JSON.stringify({ placement, moves: movesOf(server) }))
}
for (const mode of ['active', 'systemError', 'ephemeral']) {
  const stack = await makeStack({ name: `old-a-guard-${mode}` })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-guard', messages: [user('q1')] })
  const old = server.threads.get('thread-1')
  if (mode === 'ephemeral') old.ephemeral = true
  else if (mode === 'active') old.status = { type: 'active', activeFlags: [] }
  else old.status = { type: 'systemError' }
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-guard', system: `replacement-old-guard-${mode}`,
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-guard')
  check(result.finish?.kind === 'stop'
    && placement?.confirmedCurrent?.threadId === 'thread-2'
    && placement.pendingRetirements.length === 0
    && placement.unresolved.some(issue => issue.reason === 'retirement_ineligible'
      && issue.threadId === 'thread-1')
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && movesOf(server).filter(move => move.threadId === 'thread-1' && move.sectionId === 'sec-hist').length === 1,
  `old A ${mode} guard blocks retirement and never moves it`,
  JSON.stringify({ placement, moves: movesOf(server) }))
}
{
  const stack = await makeStack({ name: 'transport-error-barrier' })
  const server1 = stack.env.current
  server1.movePlans.push({ kind: 'normal' }, { kind: 'transport_error_after_apply' })
  const adapter = stack.makeAdapter()
  server1.enqueueTurn({ kind: 'complete', text: 'a1' })
  const first = await drive(adapter, { sessionId: 's-terr', messages: [user('q1')] })
  const pending = placementOf(stack.store, 's-terr')
  await stack.manager.beforeTurn(server1, 's-terr', 'DSH')
  const still = placementOf(stack.store, 's-terr')
  check(first.finish?.kind === 'stop'
    && pending?.pendingPromotion?.threadId === 'thread-1'
    && pending.confirmedCurrent === null
    && still?.pendingPromotion?.threadId === 'thread-1'
    && server1.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && movesOf(server1).length === 2
    && stack.store.getInFlight().some(op => op.purpose === 'promote')
    && !stack.coordinator.isClean(stack.coordinator.serverGeneration(server1), 's-terr', 1, 'thread-1', 'turn-1'),
  'transport_error without confirmed child termination is no_terminal barrier: no T2/clean despite applied move',
  JSON.stringify({ placement: still, inflight: stack.store.getInFlight() }))
  server1.terminate()
  const server2 = new FakeCodex(stack.world)
  stack.env.current = server2
  await sleep(5)
  server2.enqueueTurn({ kind: 'complete', text: 'a2' })
  const second = await drive(adapter, {
    sessionId: 's-terr', messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const final = placementOf(stack.store, 's-terr')
  check(second.finish?.kind === 'stop'
    && final?.pendingPromotion === null
    && final.confirmedCurrent?.threadId === 'thread-1'
    && final.target.lastTurnId === 'turn-2'
    && stack.store.getInFlight().length === 0
    && movesOf(server2).length === 0
    && !stack.coordinator.isClean(stack.coordinator.serverGeneration(server2), 's-terr', 1, 'thread-1', 'turn-1')
    && stack.coordinator.isClean(stack.coordinator.serverGeneration(server2), 's-terr', 1, 'thread-1', 'turn-2'),
  'confirmed child termination + readback via new server clears barrier and permits T2 without duplicate move',
  JSON.stringify({ final, inflight: stack.store.getInFlight(), moves2: movesOf(server2), moves1: movesOf(server1).length }))
}
{
  const server = new CodexAppServer({
    bin: '/nonexistent/codex-not-spawned', cwd: '/tmp',
    logger: { debug: () => {}, warn: () => {} }, clientVersion: '0.180.0',
  })
  server.transport = { request: async () => ({ ok: true }) }
  server.child = { exitCode: null, signalCode: null }
  server.alive = true
  server.disposed = false
  const handles = Array.from({ length: 100 }, () => server.requestDetached('threadSection/list', { limit: 100 }))
  const outcomes = await Promise.all(handles.map(handle => handle.terminal))
  await sleep(0)
  check(outcomes.every(outcome => outcome.kind === 'response') && server.terminatedWaiters.size === 0,
    '100 successful detached requests release all child-exit waiters',
    JSON.stringify({ waiters: server.terminatedWaiters.size }))
  server.transport = { request: () => new Promise((_, reject) => { server.rejectPipe = reject }) }
  const bad = server.requestDetached('thread/section/move', { threadId: 'x', sectionId: null })
  server.rejectPipe(new Error('simulated broken pipe'))
  const badOutcome = await bad.terminal
  await sleep(0)
  check(badOutcome.kind === 'transport_error' && server.terminatedWaiters.size === 1,
    'transport_error keeps exactly one termination waiter until child exit is confirmed',
    JSON.stringify({ waiters: server.terminatedWaiters.size }))
  server.markTerminated()
  check(server.terminatedWaiters.size === 0 && server.processTerminated,
    'markTerminated releases the transport-error waiter and confirms termination')
}

// 29. Full section pagination invalidates stale name cache across sessions,
//     and staging joins/waits for a same-name create whose ID is already listed.
{
  const stack = await makeStack({ name: 'cross-session-stale-h-cache' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-cache-a', messages: [user('q1')] })
  const oldH = server.sections.find(section => section.id === 'sec-hist')
  oldH.name = 'History renamed by user'
  server.enqueueTurn({ kind: 'fail', message: 'session B failed after staging' })
  const failedB = await drive(adapter, { sessionId: 's-cache-b', messages: [user('q1')] })
  const newH = server.sections.find(section => section.name === 'DSH · 历史')
  const bThread = server.threads.get('thread-2')
  check(failedB.code === 'SERVER' && newH !== undefined && newH.id !== 'sec-hist'
    && bThread?.section?.id === newH.id
    && ![ ...server.threads.values() ].some(thread => thread.section?.id === 'sec-hist'),
  'fresh full section list clears stale renamed-H cache; B creates/stages into new H, never old renamed H ID',
  JSON.stringify({ newH, bSection: bThread?.section, sections: server.sections, moves: movesOf(server) }))
}
{
  const stack = await makeStack({
    name: 'stage-joins-visible-create', seedSections: false, callTimeoutMs: 250,
  })
  const server = stack.env.current
  server.addThread('cand-create-1')
  server.addThread('cand-create-2')
  server.createPlans.push({ kind: 'hold' })
  const first = stack.manager.stageCandidate(server, 's-create-a', 'cand-create-1', 'DSH')
  await waitFor(() => server.heldMutations.length === 1, 'held create sent')
  const held = server.heldMutations[0]
  // Server has applied the create (list now returns an ID) but no terminal yet.
  held.apply()
  const second = stack.manager.stageCandidate(server, 's-create-b', 'cand-create-2', 'DSH')
  await sleep(25)
  const prematureMoves = movesOf(server).length
  held.resolveSuccess()
  await Promise.all([first, second])
  const histories = server.sections.filter(section => section.name === 'DSH · 历史')
  check(prematureMoves === 0 && histories.length === 1
    && callsOf(server, 'threadSection/create').length === 1
    && movesOf(server).length === 2
    && server.threads.get('cand-create-1')?.section?.id === histories[0].id
    && server.threads.get('cand-create-2')?.section?.id === histories[0].id,
  'visible ID from in-flight create is not sufficient for staging: second session waits for confirmed terminal/readback',
  JSON.stringify({ prematureMoves, histories, moves: movesOf(server) }))
}

// 30. Managed H creation revalidates parent S and live config; history-source
//     promotion revalidates H name/uniqueness/registered ID after journal ack.
{
  const stack = await makeStack({ name: 'managed-null-history-scope-close', seedSections: false })
  const server = stack.env.current
  const sSection = { id: 'sec-dsh', name: 'DSH', appearance: null }
  server.sections.push(sSection)
  server.addThread('old-a', {
    section: sSection, turns: [{ id: 'turn-old', status: 'completed', items: [] }],
  })
  server.addThread('new-b', {
    section: null, turns: [{ id: 'turn-new', status: 'completed', items: [] }],
  })
  const oldPlacement = {
    generation: 1, revision: 1, status: 'active',
    scope: {
      sectionName: 'DSH', historyName: 'DSH · 历史',
      sectionId: 'sec-dsh', historySectionId: null,
    },
    target: { generation: 1, threadId: 'old-a', lastTurnId: 'turn-old' },
    confirmedCurrent: { generation: 1, threadId: 'old-a', lastTurnId: 'turn-old', sectionId: 'sec-dsh' },
    pendingPromotion: null, pendingRetirements: [], unresolved: [],
  }
  await stack.store.commitBinding({
    sessionId: 's-hclose', binding: bindingFor('old-a', 'turn-old'),
    placement: oldPlacement, expectedPlacement: null,
  })
  const orig = stack.store.updateJournal.bind(stack.store)
  let fired = false
  stack.store.updateJournal = async (input) => {
    const ack = await orig(input)
    if (!fired && input.journal.add?.kind === 'create'
      && input.journal.add.sectionName === 'DSH · 历史') {
      fired = true
      stack.env.scopeName = ''
    }
    return ack
  }
  const result = await stack.manager.commitTurn({
    sessionId: 's-hclose', binding: bindingFor('new-b', 'turn-new'),
    server, scopeName: 'DSH',
  })
  const placement = placementOf(stack.store, 's-hclose')
  check(fired && result.ok && callsOf(server, 'threadSection/create').length === 0
    && !server.sections.some(section => section.name === 'DSH · 历史')
    && placement?.status === 'suspended' && placement.suspendedReason === 'display_disabled'
    && stack.store.getInFlight().length === 0,
  'historyId=null replacement H create passes live scope into revalidation: closing scope during journal wait prevents create',
  JSON.stringify({ result, fired, placement, creates: callsOf(server, 'threadSection/create').length }))
}
{
  const stack = await makeStack({ name: 'managed-null-history-s-dup', seedSections: false })
  const server = stack.env.current
  const sSection = { id: 'sec-dsh', name: 'DSH', appearance: null }
  server.sections.push(sSection)
  server.addThread('old-a', {
    section: sSection, turns: [{ id: 'turn-old', status: 'completed', items: [] }],
  })
  server.addThread('new-b', {
    section: null, turns: [{ id: 'turn-new', status: 'completed', items: [] }],
  })
  const oldPlacement = {
    generation: 1, revision: 1, status: 'active',
    scope: {
      sectionName: 'DSH', historyName: 'DSH · 历史',
      sectionId: 'sec-dsh', historySectionId: null,
    },
    target: { generation: 1, threadId: 'old-a', lastTurnId: 'turn-old' },
    confirmedCurrent: { generation: 1, threadId: 'old-a', lastTurnId: 'turn-old', sectionId: 'sec-dsh' },
    pendingPromotion: null, pendingRetirements: [], unresolved: [],
  }
  await stack.store.commitBinding({
    sessionId: 's-hdup', binding: bindingFor('old-a', 'turn-old'),
    placement: oldPlacement, expectedPlacement: null,
  })
  const orig = stack.store.updateJournal.bind(stack.store)
  let fired = false
  stack.store.updateJournal = async (input) => {
    const ack = await orig(input)
    if (!fired && input.journal.add?.kind === 'create'
      && input.journal.add.sectionName === 'DSH · 历史') {
      fired = true
      server.sections.push({ id: 'sec-dsh-dup', name: 'DSH', appearance: null })
    }
    return ack
  }
  const result = await stack.manager.commitTurn({
    sessionId: 's-hdup', binding: bindingFor('new-b', 'turn-new'),
    server, scopeName: 'DSH',
  })
  const placement = placementOf(stack.store, 's-hdup')
  check(fired && result.ok && callsOf(server, 'threadSection/create').length === 0
    && !server.sections.some(section => section.name === 'DSH · 历史')
    && placement?.status === 'suspended' && placement.suspendedReason === 'scope_changed'
    && stack.store.getInFlight().length === 0,
  'parent S becoming ambiguous during H journal wait blocks H create and suspends scope_changed',
  JSON.stringify({ result, fired, placement, creates: callsOf(server, 'threadSection/create').length }))
}
{
  const stack = await makeStack({ name: 'promotion-journal-h-rename' })
  const server = stack.env.current
  const hist = server.sections.find(section => section.id === 'sec-hist')
  server.addThread('new-b', {
    section: hist, turns: [{ id: 'turn-new', status: 'completed', items: [] }],
  })
  await stack.store.commitBinding({
    sessionId: 's-prename', binding: bindingFor('new-b', 'turn-new'),
    placement: {
      generation: 1, revision: 1, status: 'active', scope: SCOPE,
      target: { generation: 1, threadId: 'new-b', lastTurnId: 'turn-new' },
      confirmedCurrent: null,
      pendingPromotion: {
        generation: 1, threadId: 'new-b', sectionId: 'sec-dsh',
        source: { kind: 'history', sectionId: 'sec-hist' },
      },
      pendingRetirements: [], unresolved: [],
    },
    expectedPlacement: null,
  })
  const orig = stack.store.updateJournal.bind(stack.store)
  let fired = false
  stack.store.updateJournal = async (input) => {
    const ack = await orig(input)
    if (!fired && input.journal.add?.purpose === 'promote') {
      fired = true
      hist.name = 'History renamed during promotion journal wait'
    }
    return ack
  }
  await stack.manager.beforeTurn(server, 's-prename', 'DSH')
  const placement = placementOf(stack.store, 's-prename')
  check(fired && movesOf(server).length === 0
    && server.threads.get('new-b')?.section?.id === 'sec-hist'
    && placement?.status === 'active'
    && placement.pendingPromotion?.threadId === 'new-b'
    && placement.unresolved.some(issue => issue.reason === 'section_unavailable')
    && stack.store.getInFlight().length === 0,
  'promotion from history source revalidates H name/uniqueness/registered ID after journal ack; rename blocks S move',
  JSON.stringify({ placement, moves: movesOf(server), fired }))
}

// 31. Late-successful retire with its own still-present token is allowed into
//     read-only verification/T3 cleanup; no resend, no permanent barrier.
async function lateRetireStack(name) {
  const stack = await makeStack({ name })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-late', messages: [user('q1')] })
  server.movePlans.push({ kind: 'normal' }, { kind: 'normal' }, { kind: 'hold' })
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const replacement = await drive(adapter, {
    sessionId: 's-late', system: 'late-retire-replacement',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  return { stack, server, adapter, replacement, held: server.heldMutations[0] }
}
{
  const { stack, server, adapter, replacement, held } = await lateRetireStack('late-retire-clears')
  check(replacement.finish?.kind === 'stop' && held !== undefined && movesOf(server).length === 5,
    'late-retire fixture reaches held retire move after T2', JSON.stringify({ moves: movesOf(server) }))
  held.apply()
  held.resolveSuccess()
  await sleep(0)
  await stack.manager.beforeTurn(server, 's-late', 'DSH')
  const cleared = placementOf(stack.store, 's-late')
  check(cleared?.status === 'active' && cleared.pendingRetirements.length === 0
    && server.threads.get('thread-1')?.section?.id === 'sec-hist'
    && movesOf(server).length === 5
    && stack.store.getInFlight().length === 0,
  'late successful retire token is allowed through its own barrier once terminal/readback confirmed; T3 clears pending/token',
  JSON.stringify({ cleared, moves: movesOf(server), inflight: stack.store.getInFlight() }))
  server.enqueueTurn({ kind: 'complete', text: 'a3' })
  const appended = await drive(adapter, {
    sessionId: 's-late', system: 'late-retire-replacement',
    messages: [user('q1'), assistant('a1'), user('q2'), assistant('a2'), user('q3')],
  })
  const afterAppend = placementOf(stack.store, 's-late')
  check(appended.finish?.kind === 'stop' && appended.text === 'a3'
    && afterAppend?.status === 'active' && afterAppend.pendingRetirements.length === 0
    && afterAppend.target.threadId === 'thread-2'
    && movesOf(server).length === 5
    && stack.store.getInFlight().length === 0,
  'normal append after late-retire cleanup keeps session active and adds no moves',
  JSON.stringify({ afterAppend, moves: movesOf(server) }))
  const reloaded = await makeStack({
    name: 'late-retire-reload', filePath: stack.filePath, server, seedSections: false,
  })
  await reloaded.manager.beforeTurn(server, 's-late', 'DSH')
  const afterReload = placementOf(reloaded.store, 's-late')
  check(afterReload?.status === 'active' && afterReload.pendingRetirements.length === 0
    && reloaded.store.getInFlight().length === 0,
  'reload after late-retire append stays active (no false suspended mutation_interrupted)',
  JSON.stringify({ afterReload, inflight: reloaded.store.getInFlight() }))
}
{
  const { stack, server, held } = await lateRetireStack('late-retire-readback-fails-once')
  held.apply()
  held.resolveSuccess()
  await sleep(0)
  server.threadListFailures = 1
  await stack.manager.beforeTurn(server, 's-late', 'DSH')
  const first = placementOf(stack.store, 's-late')
  check(first?.status === 'active' && first.pendingRetirements.length === 1
    && stack.store.getInFlight().some(op => op.purpose === 'retire')
    && movesOf(server).length === 5,
  'first retire readback failure leaves pending/token intact for a later reconciliation',
  JSON.stringify({ first, inflight: stack.store.getInFlight() }))
  await stack.manager.beforeTurn(server, 's-late', 'DSH')
  const second = placementOf(stack.store, 's-late')
  check(second?.status === 'active' && second.pendingRetirements.length === 0
    && server.threads.get('thread-1')?.section?.id === 'sec-hist'
    && stack.store.getInFlight().length === 0 && movesOf(server).length === 5,
  'retry after readback succeeds uses verified retire evidence to clear T3 without duplicate move',
  JSON.stringify({ second, inflight: stack.store.getInFlight(), moves: movesOf(server) }))
}

// 32. Negative/fractional revision acks are rejected; a journal ack alone is
//     never enough unless the exact token+operation exists in the store.
for (const [field, value] of [
  ['placementRevision', -1], ['placementRevision', 0.5],
  ['fileRevision', 0.25], ['fileRevision', -1],
]) {
  const stack = await makeStack({ name: `t1-invalid-${field}-${value}` })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  const orig = stack.store.commitBinding.bind(stack.store)
  let corrupted = false
  stack.store.commitBinding = async (input) => {
    const ack = await orig(input)
    if (!corrupted && ack.ok && input.placement !== undefined) {
      corrupted = true
      return { ...ack, [field]: value }
    }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: 's-badrev', messages: [user('q1')] })
  const placement = placementOf(stack.store, 's-badrev')
  check(result.finish?.kind === 'stop' && placement?.confirmedCurrent === null
    && placement.pendingPromotion?.threadId === 'thread-1'
    && server.threads.get('thread-1')?.section?.id === 'sec-hist'
    && movesOf(server).length === 1
    && !stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-badrev', 1, 'thread-1', 'turn-1'),
  `T1 ack ${field}=${value} is invalid revision: no promote/clean`,
  JSON.stringify({ placement, moves: movesOf(server) }))
}
for (const [field, value] of [['placementRevision', -1], ['fileRevision', 0.25]]) {
  const stack = await makeStack({ name: `t2-invalid-${field}-${value}` })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-badrev2', messages: [user('q1')] })
  const orig = stack.store.updatePlacement.bind(stack.store)
  let corrupted = false
  stack.store.updatePlacement = async (input) => {
    const ack = await orig(input)
    if (!corrupted && ack.ok && input.placement.pendingPromotion === null
      && input.placement.confirmedCurrent?.threadId === 'thread-2') {
      corrupted = true
      return { ...ack, [field]: value }
    }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-badrev2', system: 'replacement-bad-revision',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-badrev2')
  check(result.finish?.kind === 'stop'
    && placement?.confirmedCurrent?.threadId === 'thread-2'
    && placement.pendingRetirements.some(item => item.threadId === 'thread-1')
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && movesOf(server).length === 4
    && !stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-badrev2', 2, 'thread-2', 'turn-2'),
  `T2 ack ${field}=${value} is invalid revision: no clean/retire despite committed T2`,
  JSON.stringify({ placement, moves: movesOf(server) }))
}
for (const purpose of ['stage', 'promote', 'retire']) {
  let stack
  let server
  let adapter
  let holdsFirstRetire = false
  if (purpose === 'retire') {
    const setup = await lateRetireStackStaleAck()
    stack = setup.stack
    server = setup.server
    adapter = setup.adapter
    holdsFirstRetire = true
  } else {
    stack = await makeStack({ name: `stale-journal-${purpose}` })
    server = stack.env.current
    adapter = stack.makeAdapter()
  }
  const orig = stack.store.updateJournal.bind(stack.store)
  let fired = false
  stack.store.updateJournal = async (input) => {
    const ack = await orig(input)
    if (!fired && input.journal.add?.purpose === purpose) {
      fired = true
      await orig({ journal: { removeToken: input.journal.add.token } })
      return ack
    }
    return ack
  }
  let result
  if (purpose === 'retire') {
    server.enqueueTurn({ kind: 'complete', text: 'a2' })
    result = await drive(adapter, {
      sessionId: 's-late', system: 'late-retire-replacement',
      messages: [user('q1'), assistant('a1'), user('q2')],
    })
  } else {
    server.enqueueTurn({ kind: 'complete', text: 'a1' })
    result = await drive(adapter, { sessionId: `s-stale-${purpose}`, messages: [user('q1')] })
  }
  const stillStaged = server.threads.get('thread-1')?.section?.id === 'sec-hist'
  const movedToS = server.threads.get('thread-1')?.section?.id === 'sec-dsh'
  const moves = movesOf(server)
  const placement = placementOf(stack.store, purpose === 'retire' ? 's-late' : `s-stale-${purpose}`)
  check(fired && stack.store.getInFlight().length === 0
    && (purpose === 'stage'
      ? result.finish?.kind === 'stop' && movedToS && moves.length === 1 && moves[0].sectionId === 'sec-dsh'
      : purpose === 'promote'
        ? result.finish?.kind === 'stop' && stillStaged && moves.length === 1
          && placement?.pendingPromotion?.threadId === 'thread-1'
        : result.finish?.kind === 'stop' && movedToS && moves.length === 4
          && placement?.pendingRetirements.some(item => item.threadId === 'thread-1')),
  `stale ${purpose} journal ack with no exact stored token sends no protected move`,
  JSON.stringify({ moves, stillStaged, movedToS, placement, inflight: stack.store.getInFlight() }))
}
async function lateRetireStackStaleAck() {
  const stack = await makeStack({ name: 'stale-journal-retire' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-late', messages: [user('q1')] })
  return { stack, server, adapter }
}
{
  const stack = await makeStack({ name: 'journal-op-mismatch' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  const orig = stack.store.updateJournal.bind(stack.store)
  let fired = false
  stack.store.updateJournal = async (input) => {
    if (!fired && input.journal.add?.purpose === 'stage') {
      fired = true
      return await orig({
        journal: { add: { ...input.journal.add, targetSectionId: 'sec-other' } },
      })
    }
    return await orig(input)
  }
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: 's-opmismatch', messages: [user('q1')] })
  const moves = movesOf(server)
  const inFlight = stack.store.getInFlight()
  check(fired && result.finish?.kind === 'stop' && moves.length === 0
    && server.threads.get('thread-1')?.section === null
    && placementOf(stack.store, 's-opmismatch') === undefined
    && stack.store.getBindings()['s-opmismatch']?.threadId === 'thread-1'
    && inFlight.length === 1 && inFlight[0].targetSectionId === 'sec-other',
  'mismatched stored operation is retained as unknown barrier, never deleted or authorized; binding commits only',
  JSON.stringify({ moves, inflight: inFlight }))
}

// 33. B latest-turn identity is rechecked after retire journal persists;
//     external B turn advancement prevents moving A with the stale plan.
{
  const stack = await makeStack({ name: 'retire-journal-b-latest' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-blatest', messages: [user('q1')] })
  const orig = stack.store.updateJournal.bind(stack.store)
  let fired = false
  stack.store.updateJournal = async (input) => {
    const ack = await orig(input)
    if (!fired && input.journal.add?.purpose === 'retire') {
      fired = true
      server.threads.get('thread-2').turns.push({
        id: 'turn-external-b', status: 'completed', items: [],
      })
    }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-blatest', system: 'replacement-b-latest',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-blatest')
  check(fired && result.finish?.kind === 'stop'
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && server.threads.get('thread-2')?.turns.some(turn => turn.id === 'turn-external-b')
    && movesOf(server).length === 4
    && placement?.pendingRetirements.length === 0
    && placement.unresolved.some(issue => issue.reason === 'target_not_current'
      && issue.threadId === 'thread-1')
    && stack.store.getInFlight().length === 0,
  'B latest-turn advancement during retire journal wait leaves A in S and clears retirement target_not_current',
  JSON.stringify({ placement, moves: movesOf(server), inflight: stack.store.getInFlight() }))
}

// 34. Cross-session race: an active single-flight create owner exclusively
//     reads back/cleans its token; another session's reconcile must skip it
//     and must never turn a completed concurrent cleanup into an abandoned barrier.
{
  const stack = await makeStack({
    name: 'create-owner-h', seedSections: false, callTimeoutMs: 250,
  })
  const server = stack.env.current
  server.sections.push({ id: 'sec-dsh', name: 'DSH', appearance: null })
  server.addThread('cand-owner-h')
  let pauseNext = false
  let paused = false
  const gate = deferred()
  const origRequest = server.request.bind(server)
  server.request = async (...args) => {
    if (args[0] === 'threadSection/list' && pauseNext) {
      pauseNext = false
      const result = await origRequest(...args)
      paused = true
      await gate.promise
      return result
    }
    return await origRequest(...args)
  }
  server.createPlans.push({
    kind: 'normal',
    afterApply: () => { pauseNext = true },
  })
  const create = stack.manager.stageCandidate(server, 's-owner-h', 'cand-owner-h', 'DSH')
  await waitFor(() => paused, 'H create readback paused')
  const tokenBeforeB = stack.store.getInFlight().map(entry => entry.token)
  const listCallsBeforeB = server.sectionListCalls
  await stack.manager.beforeTurn(server, 's-other-owner-h', 'DSH')
  const tokenAfterB = stack.store.getInFlight().map(entry => entry.token)
  check(paused && tokenBeforeB.length === 1
    && tokenAfterB.length === 1 && tokenAfterB[0] === tokenBeforeB[0]
    && server.sectionListCalls === listCallsBeforeB
    && stack.manager.runtimeTokens.get(tokenBeforeB[0])?.creatorActive === true,
  'while H owner readback is paused, other-session beforeTurn performs zero extra readback, zero early remove, and leaves original token/creator active',
  JSON.stringify({
    tokenBeforeB, tokenAfterB,
    listCallsBeforeB, listCallsAfterB: server.sectionListCalls,
    creatorActive: stack.manager.runtimeTokens.get(tokenBeforeB[0])?.creatorActive,
  }))
  gate.resolve()
  await create
  await sleep(0)
  const history = server.sections.find(section => section.name === 'DSH · 历史')
  check(callsOf(server, 'threadSection/create').length === 1
    && movesOf(server).length === 1
    && history !== undefined
    && server.threads.get('cand-owner-h')?.section?.id === history.id
    && stack.store.getInFlight().length === 0
    && stack.manager.abandonedTokens.size === 0,
  'H create owner keeps terminal readback/cleanup; other-session reconcile skips active creator, no false abandoned barrier',
  JSON.stringify({ moves: movesOf(server), inflight: stack.store.getInFlight(), abandoned: [...stack.manager.abandonedTokens.keys()] }))
  server.addThread('cand-owner-h2')
  await stack.manager.stageCandidate(server, 's-owner-h2', 'cand-owner-h2', 'DSH')
  check(movesOf(server).length === 2
    && server.threads.get('cand-owner-h2')?.section?.id === history.id
    && stack.manager.abandonedTokens.size === 0,
  'after owner cleanup the confirmed H remains fully usable by later sessions',
  JSON.stringify({ moves: movesOf(server), abandoned: [...stack.manager.abandonedTokens.keys()] }))
}
{
  const stack = await makeStack({
    name: 'create-owner-s', seedSections: false, callTimeoutMs: 250,
  })
  const server = stack.env.current
  server.addThread('cand-owner-s', {
    section: null, turns: [{ id: 'turn-owner', status: 'completed', items: [] }],
  })
  let pauseNext = false
  let paused = false
  const gate = deferred()
  const origRequest = server.request.bind(server)
  server.request = async (...args) => {
    if (args[0] === 'threadSection/list' && pauseNext) {
      pauseNext = false
      const result = await origRequest(...args)
      paused = true
      await gate.promise
      return result
    }
    return await origRequest(...args)
  }
  server.createPlans.push({
    kind: 'normal',
    afterApply: () => { pauseNext = true },
  })
  const commit = stack.manager.commitTurn({
    sessionId: 's-owner-s', binding: bindingFor('cand-owner-s', 'turn-owner'),
    server, scopeName: 'DSH',
  })
  await waitFor(() => paused, 'S create readback paused')
  const tokenBeforeB = stack.store.getInFlight().map(entry => entry.token)
  const listCallsBeforeB = server.sectionListCalls
  await stack.manager.beforeTurn(server, 's-other-owner-s', 'DSH')
  const tokenAfterB = stack.store.getInFlight().map(entry => entry.token)
  check(paused && tokenBeforeB.length === 1
    && tokenAfterB.length === 1 && tokenAfterB[0] === tokenBeforeB[0]
    && server.sectionListCalls === listCallsBeforeB
    && stack.manager.runtimeTokens.get(tokenBeforeB[0])?.creatorActive === true,
  'while S owner readback is paused, other-session beforeTurn performs zero extra readback, zero early remove, and leaves original token/creator active',
  JSON.stringify({
    tokenBeforeB, tokenAfterB,
    listCallsBeforeB, listCallsAfterB: server.sectionListCalls,
    creatorActive: stack.manager.runtimeTokens.get(tokenBeforeB[0])?.creatorActive,
  }))
  gate.resolve()
  const result = await commit
  await sleep(0)
  const sSections = server.sections.filter(section => section.name === 'DSH')
  const hSections = server.sections.filter(section => section.name === 'DSH · 历史')
  const placement = placementOf(stack.store, 's-owner-s')
  check(result.ok && callsOf(server, 'threadSection/create').length === 2
    && sSections.length === 1 && hSections.length === 1
    && server.threads.get('cand-owner-s')?.section?.id === sSections[0].id
    && placement?.confirmedCurrent?.threadId === 'cand-owner-s'
    && stack.store.getInFlight().length === 0
    && stack.manager.abandonedTokens.size === 0,
  'S create owner keeps readback/cleanup during other-session reconcile; later H create and promotion proceed normally',
  JSON.stringify({ result, placement, sections: server.sections, abandoned: [...stack.manager.abandonedTokens.keys()] }))
  server.addThread('later-owner-s')
  await stack.manager.stageCandidate(server, 's-later-owner-s', 'later-owner-s', 'DSH')
  check(server.threads.get('later-owner-s')?.section?.id === hSections[0].id
    && movesOf(server).length === 2
    && stack.manager.abandonedTokens.size === 0,
  'confirmed S/H are usable after S create owner cleanup (no permanent S false barrier)',
  JSON.stringify({ moves: movesOf(server), abandoned: [...stack.manager.abandonedTokens.keys()] }))
}

// 35. A journal add conflict must never delete another request's token, even
//     when a reloaded manager restarts its sequence token/clock at the same value.
{
  const stack = await makeStack({ name: 'journal-token-conflict' })
  const server = stack.env.current
  const hist = server.sections.find(section => section.id === 'sec-hist')
  server.addThread('new-b', {
    section: hist, turns: [{ id: 'turn-new', status: 'completed', items: [] }],
  })
  await stack.store.commitBinding({
    sessionId: 's-owner-a', binding: bindingFor('new-b', 'turn-new'),
    placement: {
      generation: 1, revision: 1, status: 'active', scope: SCOPE,
      target: { generation: 1, threadId: 'new-b', lastTurnId: 'turn-new' },
      confirmedCurrent: null,
      pendingPromotion: {
        generation: 1, threadId: 'new-b', sectionId: 'sec-dsh',
        source: { kind: 'history', sectionId: 'sec-hist' },
      },
      pendingRetirements: [], unresolved: [],
    },
    expectedPlacement: null,
  })
  const ownerOp = {
    token: 'colliding-fixed-token', kind: 'move', purpose: 'promote',
    sessionId: 's-owner-a', generation: 1, threadId: 'new-b',
    sourceSectionId: 'sec-hist', targetSectionId: 'sec-dsh', startedAt: Date.now(),
  }
  const seeded = await stack.store.updateJournal({ journal: { add: ownerOp } })
  server.addThread('cand-conflict')
  stack.manager.uniqueToken = () => 'colliding-fixed-token'
  await stack.manager.stageCandidate(server, 's-owner-b', 'cand-conflict', 'DSH')
  const afterB = stack.store.getInFlight()
  check(seeded.ok && afterB.length === 1
    && afterB[0].token === 'colliding-fixed-token' && afterB[0].sessionId === 's-owner-a'
    && afterB[0].purpose === 'promote' && afterB[0].threadId === 'new-b'
    && movesOf(server).length === 0 && server.threads.get('cand-conflict')?.section === null,
  'journal add conflict (stale) leaves the existing owner token unchanged and sends no move',
  JSON.stringify({ afterB, moves: movesOf(server) }))
  const reloaded = await makeStack({
    name: 'journal-token-conflict-reload', filePath: stack.filePath, server, seedSections: false,
  })
  await reloaded.manager.beforeTurn(server, 's-owner-a', 'DSH')
  const afterReload = reloaded.store.getInFlight()
  const placement = placementOf(reloaded.store, 's-owner-a')
  check(afterReload.length === 1
    && afterReload[0].token === 'colliding-fixed-token' && afterReload[0].sessionId === 's-owner-a'
    && movesOf(server).length === 0
    && placement?.status === 'suspended' && placement.suspendedReason === 'mutation_interrupted'
    && placement.pendingPromotion === null
    && placement.unresolved.some(issue => issue.reason === 'mutation_interrupted' && issue.threadId === 'new-b'),
  'reload still sees owner promote as abandoned barrier: no resend, pending isolated mutation_interrupted, never active',
  JSON.stringify({ afterReload, placement, moves: movesOf(server) }))
}

// 36. H creation depends on parent S: an abandoned S create token blocks H
//     creation before journal and before send while binding commit survives.
{
  const stack = await makeStack({ name: 'parent-s-abandoned-barrier', seedSections: false })
  const server = stack.env.current
  const sSection = { id: 'sec-dsh', name: 'DSH', appearance: null }
  server.sections.push(sSection)
  server.addThread('old-a', {
    section: sSection, turns: [{ id: 'turn-old', status: 'completed', items: [] }],
  })
  server.addThread('new-a', {
    section: null, turns: [{ id: 'turn-new', status: 'completed', items: [] }],
  })
  await stack.store.commitBinding({
    sessionId: 's-parent-bar', binding: bindingFor('old-a', 'turn-old'),
    placement: {
      generation: 1, revision: 1, status: 'active',
      scope: {
        sectionName: 'DSH', historyName: 'DSH · 历史',
        sectionId: 'sec-dsh', historySectionId: null,
      },
      target: { generation: 1, threadId: 'old-a', lastTurnId: 'turn-old' },
      confirmedCurrent: { generation: 1, threadId: 'old-a', lastTurnId: 'turn-old', sectionId: 'sec-dsh' },
      pendingPromotion: null, pendingRetirements: [], unresolved: [],
    },
    expectedPlacement: null,
  })
  const seeded = await stack.store.updateJournal({
    journal: {
      add: { token: 'abandoned-s-create', kind: 'create', sectionName: 'DSH', startedAt: Date.now() },
    },
  })
  await stack.manager.beforeTurn(server, 's-parent-bar', 'DSH')
  const result = await stack.manager.commitTurn({
    sessionId: 's-parent-bar', binding: bindingFor('new-a', 'turn-new'),
    server, scopeName: 'DSH',
  })
  const placement = placementOf(stack.store, 's-parent-bar')
  check(seeded.ok && result.ok && callsOf(server, 'threadSection/create').length === 0
    && !server.sections.some(section => section.name === 'DSH · 历史')
    && placement?.status === 'active'
    && placement.pendingPromotion?.threadId === 'new-a'
    && placement.scope.historySectionId === null
    && stack.store.getBindings()['s-parent-bar']?.threadId === 'new-a'
    && stack.store.getInFlight().some(op => op.token === 'abandoned-s-create')
    && movesOf(server).length === 0,
  'abandoned S create barrier blocks dependent H creation and display moves; T1 binding commit is preserved',
  JSON.stringify({ result, placement, creates: callsOf(server, 'threadSection/create').length, inflight: stack.store.getInFlight() }))
}

// 37. Old-generation retire evidence resolves its exact retained pending item
//     atomically with the token; it never replays a move or clears unrelated B.
async function crossGenerationRetireFixture(name) {
  const stack = await makeStack({ name })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-cross', messages: [user('q1')] })
  server.movePlans.push({ kind: 'normal' }, { kind: 'normal' }, { kind: 'hold' })
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  await drive(adapter, {
    sessionId: 's-cross', system: 'cross-generation-b',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  server.enqueueTurn({ kind: 'complete', text: 'a3' })
  await drive(adapter, {
    sessionId: 's-cross', system: 'cross-generation-c',
    messages: [user('q1'), assistant('a1'), user('q2'), assistant('a2'), user('q3')],
  })
  const held = server.heldMutations.find(entry => entry.params.threadId === 'thread-1')
  const retire = stack.store.getInFlight().find(op => op.purpose === 'retire' && op.threadId === 'thread-1')
  return { stack, server, adapter, held, aToken: retire?.token }
}
{
  const { stack, server, held, aToken } = await crossGenerationRetireFixture('cross-gen-retire-h')
  const sSection = server.sections.find(section => section.id === 'sec-dsh')
  const origUpdatePlacement = stack.store.updatePlacement.bind(stack.store)
  const origUpdateJournal = stack.store.updateJournal.bind(stack.store)
  let movedBack = false
  const maybeMoveBack = (token) => {
    if (!movedBack && token !== undefined && token === aToken) {
      movedBack = true
      server.threads.get('thread-1').section = sSection
    }
  }
  stack.store.updatePlacement = async (input) => {
    const ack = await origUpdatePlacement(input)
    maybeMoveBack(input.journal?.removeToken)
    return ack
  }
  stack.store.updateJournal = async (input) => {
    const ack = await origUpdateJournal(input)
    maybeMoveBack(input.journal?.removeToken)
    return ack
  }
  check(held !== undefined && aToken !== undefined,
    'cross-generation fixture holds old A retire while T1 B→C retains pending A and B',
    JSON.stringify({ held: held?.params, aToken, inflight: stack.store.getInFlight() }))
  held.apply()
  held.resolveSuccess()
  await sleep(0)
  await stack.manager.beforeTurn(server, 's-cross', 'DSH')
  const placement = placementOf(stack.store, 's-cross')
  const aMoves = movesOf(server).filter(move => move.threadId === 'thread-1')
  const bMoves = movesOf(server).filter(move => move.threadId === 'thread-2')
  check(movedBack && placement?.status === 'active'
    && placement.confirmedCurrent?.threadId === 'thread-3'
    && placement.pendingRetirements.length === 0
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && server.threads.get('thread-2')?.section?.id === 'sec-hist'
    && aMoves.filter(move => move.sectionId === 'sec-hist').length === 2
    && aMoves.length === 3
    && bMoves.length === 3
    && movesOf(server).length === 8
    && stack.store.getInFlight().length === 0,
  'old-generation A retire terminal/readback atomically clears A pending+token; user move back to S is never overwritten; B retires normally',
  JSON.stringify({ movedBack, placement, aMoves, bMoves, inflight: stack.store.getInFlight() }))
}
{
  const { stack, server, held, aToken } = await crossGenerationRetireFixture('cross-gen-retire-error')
  check(held !== undefined && aToken !== undefined,
    'cross-generation server_error fixture retains old A retire evidence', JSON.stringify({ aToken }))
  held.resolveServerError('retire-not-applied')
  await sleep(0)
  await stack.manager.beforeTurn(server, 's-cross', 'DSH')
  const placement = placementOf(stack.store, 's-cross')
  const aMoves = movesOf(server).filter(move => move.threadId === 'thread-1')
  const bMoves = movesOf(server).filter(move => move.threadId === 'thread-2')
  check(placement?.status === 'active'
    && placement.pendingRetirements.length === 0
    && placement.unresolved.some(issue => issue.reason === 'retirement_uncertain' && issue.threadId === 'thread-1')
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && server.threads.get('thread-2')?.section?.id === 'sec-hist'
    && aMoves.length === 3
    && bMoves.length === 3
    && movesOf(server).length === 8
    && stack.store.getInFlight().length === 0,
  'old-generation A retire server_error/no-apply clears only A to retirement_uncertain; no immediate resend; B retires normally',
  JSON.stringify({ placement, aMoves, bMoves, inflight: stack.store.getInFlight() }))
}

// 38. Atomic expected-operation journal removal: a token swapped to a foreign
//     operation in the same Store queue is retained/isolated as stale and never
//     advances T2/T3/stage cleanup. Covers both queued swaps and late terminals.
const foreignOpFor = token => ({
  token, kind: 'move', purpose: 'stage', sessionId: 'foreign-session',
  threadId: 'foreign-thread', sourceSectionId: null, targetSectionId: 'sec-other',
  startedAt: Date.now() + 10,
})
async function swapTokenBeforeNextRemoval(store, predicate) {
  const origUpdatePlacement = store.updatePlacement.bind(store)
  const origUpdateJournal = store.updateJournal.bind(store)
  let fired = false
  let foreign = null
  store.updatePlacement = async (input) => {
    if (!fired && predicate(input)) {
      fired = true
      const token = input.journal.removeToken
      foreign = foreignOpFor(token)
      await origUpdateJournal({ journal: { removeToken: token } })
      await origUpdateJournal({ journal: { add: foreign } })
    }
    return await origUpdatePlacement(input)
  }
  store.updateJournal = async (input) => {
    if (!fired && predicate(input)) {
      fired = true
      const token = input.journal.removeToken
      foreign = foreignOpFor(token)
      await origUpdateJournal({ journal: { removeToken: token } })
      await origUpdateJournal({ journal: { add: foreign } })
    }
    return await origUpdateJournal(input)
  }
  return { get fired() { return fired }, get foreign() { return foreign } }
}
{
  const stack = await makeStack({ name: 't2-queued-token-swap' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-t2swap', messages: [user('q1')] })
  const swap = await swapTokenBeforeNextRemoval(stack.store,
    input => input.journal?.removeExpected?.purpose === 'promote')
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-t2swap', system: 't2-queued-swap-replacement',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-t2swap')
  const inFlight = stack.store.getInFlight()
  check(swap.fired && result.finish?.kind === 'stop'
    && placement?.confirmedCurrent?.threadId === 'thread-1'
    && placement.pendingPromotion?.threadId === 'thread-2'
    && placement.pendingRetirements.some(item => item.threadId === 'thread-1')
    && movesOf(server).length === 4
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && inFlight.length === 1 && inFlight[0].token === swap.foreign.token
    && inFlight[0].sessionId === 'foreign-session'
    && !stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-t2swap', 2, 'thread-2', 'turn-2'),
  'T2 queued token swap returns stale: foreign op retained, no confirm/clean/retire despite C already moved to S',
  JSON.stringify({ placement, inFlight, moves: movesOf(server) }))
  await stack.manager.beforeTurn(server, 's-t2swap', 'DSH')
  const isolatedT2 = placementOf(stack.store, 's-t2swap')
  check(movesOf(server).length === 4
    && isolatedT2?.status === 'suspended' && isolatedT2.suspendedReason === 'mutation_interrupted'
    && isolatedT2.pendingPromotion === null
    && isolatedT2.unresolved.some(issue => issue.reason === 'mutation_interrupted' && issue.threadId === 'thread-2')
    && stack.store.getInFlight().length === 1
    && stack.store.getInFlight()[0].token === swap.foreign.token,
  'T2 foreign-owner barrier isolates our promote token mutation_interrupted on later reconcile and retains foreign record',
  JSON.stringify({ isolatedT2, inFlight: stack.store.getInFlight(), moves: movesOf(server) }))
}
{
  const stack = await makeStack({ name: 't2-late-terminal-token-swap' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-t2late', messages: [user('q1')] })
  server.movePlans.push({ kind: 'normal' }, { kind: 'hold' })
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  await drive(adapter, {
    sessionId: 's-t2late', system: 't2-late-swap-replacement',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const held = server.heldMutations.find(entry => entry.params.threadId === 'thread-2')
  check(held !== undefined, 'T2 late-terminal fixture holds promote C move', JSON.stringify(server.heldMutations))
  held.apply()
  held.resolveSuccess()
  await sleep(0)
  const swap = await swapTokenBeforeNextRemoval(stack.store,
    input => input.journal?.removeExpected?.purpose === 'promote')
  await stack.manager.beforeTurn(server, 's-t2late', 'DSH')
  const placement = placementOf(stack.store, 's-t2late')
  const inFlight = stack.store.getInFlight()
  check(swap.fired && placement?.status === 'active'
    && placement.confirmedCurrent?.threadId === 'thread-1'
    && placement.pendingPromotion?.threadId === 'thread-2'
    && placement.pendingRetirements.some(item => item.threadId === 'thread-1')
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && movesOf(server).length === 4
    && inFlight.length === 1 && inFlight[0].token === swap.foreign.token
    && !stack.coordinator.isClean(stack.coordinator.serverGeneration(server), 's-t2late', 2, 'thread-2', 'turn-2'),
  'T2 late terminal cleanup with token swapped in Store queue stays stale: foreign preserved, pending/retire not advanced',
  JSON.stringify({ placement, inFlight, moves: movesOf(server) }))
  await stack.manager.beforeTurn(server, 's-t2late', 'DSH')
  const isolatedLateT2 = placementOf(stack.store, 's-t2late')
  check(movesOf(server).length === 4 && stack.store.getInFlight().length === 1
    && isolatedLateT2?.status === 'suspended'
    && isolatedLateT2.suspendedReason === 'mutation_interrupted'
    && isolatedLateT2.pendingPromotion === null,
  'late T2 foreign barrier isolates our promote token mutation_interrupted (no new move/delete, foreign retained)',
  JSON.stringify({ isolatedLateT2, inFlight: stack.store.getInFlight(), moves: movesOf(server) }))
}
{
  const stack = await makeStack({ name: 't3-queued-token-swap' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-t3swap', messages: [user('q1')] })
  const swap = await swapTokenBeforeNextRemoval(stack.store,
    input => input.journal?.removeExpected?.purpose === 'retire')
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const result = await drive(adapter, {
    sessionId: 's-t3swap', system: 't3-queued-swap-replacement',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-t3swap')
  const inFlight = stack.store.getInFlight()
  check(swap.fired && result.finish?.kind === 'stop'
    && placement?.pendingRetirements.some(item => item.threadId === 'thread-1')
    && placement.confirmedCurrent?.threadId === 'thread-2'
    && server.threads.get('thread-1')?.section?.id === 'sec-hist'
    && movesOf(server).length === 5
    && inFlight.length === 1 && inFlight[0].token === swap.foreign.token
    && inFlight[0].sessionId === 'foreign-session',
  'T3 queued token swap returns stale: foreign op retained, pending retirement not cleared',
  JSON.stringify({ placement, inFlight, moves: movesOf(server) }))
  await stack.manager.beforeTurn(server, 's-t3swap', 'DSH')
  const isolatedT3 = placementOf(stack.store, 's-t3swap')
  check(movesOf(server).length === 5
    && isolatedT3?.status === 'suspended'
    && isolatedT3.suspendedReason === 'mutation_interrupted'
    && isolatedT3.pendingRetirements.length === 0
    && isolatedT3.unresolved.some(issue => issue.reason === 'mutation_interrupted' && issue.threadId === 'thread-1')
    && stack.store.getInFlight().length === 1
    && stack.store.getInFlight()[0].token === swap.foreign.token,
  'T3 foreign-owner barrier isolates our retire token mutation_interrupted on next reconcile and retains foreign record',
  JSON.stringify({ isolatedT3, inFlight: stack.store.getInFlight(), moves: movesOf(server) }))
}
{
  const { stack, server, held } = await lateRetireStack('t3-late-token-swap')
  held.apply()
  held.resolveSuccess()
  await sleep(0)
  const swap = await swapTokenBeforeNextRemoval(stack.store,
    input => input.journal?.removeExpected?.purpose === 'retire')
  await stack.manager.beforeTurn(server, 's-late', 'DSH')
  const placement = placementOf(stack.store, 's-late')
  const inFlight = stack.store.getInFlight()
  check(swap.fired && placement?.pendingRetirements.some(item => item.threadId === 'thread-1')
    && server.threads.get('thread-1')?.section?.id === 'sec-hist'
    && movesOf(server).length === 5
    && inFlight.length === 1 && inFlight[0].token === swap.foreign.token
    && inFlight[0].sessionId === 'foreign-session',
  'T3 late-terminal PendingRetire atomic cleanup with swapped token stays stale: foreign retained, pending not cleared',
  JSON.stringify({ placement, inFlight, moves: movesOf(server) }))
  await stack.manager.beforeTurn(server, 's-late', 'DSH')
  const isolatedLateT3 = placementOf(stack.store, 's-late')
  check(movesOf(server).length === 5 && stack.store.getInFlight().length === 1
    && isolatedLateT3?.status === 'suspended'
    && isolatedLateT3.suspendedReason === 'mutation_interrupted'
    && isolatedLateT3.pendingRetirements.length === 0,
  'late T3 foreign barrier isolates our retire token mutation_interrupted, prevents duplicate move, preserves foreign record',
  JSON.stringify({ isolatedLateT3, inFlight: stack.store.getInFlight(), moves: movesOf(server) }))
}
{
  const stack = await makeStack({ name: 'stage-queued-token-swap' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  const swap = await swapTokenBeforeNextRemoval(stack.store,
    input => input.journal?.removeExpected?.purpose === 'stage')
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const result = await drive(adapter, { sessionId: 's-stageswap', messages: [user('q1')] })
  const inFlight = stack.store.getInFlight()
  check(swap.fired && result.finish?.kind === 'stop'
    && movesOf(server).length === 1 && movesOf(server)[0].sectionId === 'sec-hist'
    && server.threads.get('thread-1')?.section?.id === 'sec-hist'
    && placementOf(stack.store, 's-stageswap') === undefined
    && stack.store.getBindings()['s-stageswap']?.threadId === 'thread-1'
    && inFlight.length === 1 && inFlight[0].token === swap.foreign.token
    && inFlight[0].sessionId === 'foreign-session',
  'stage queued token swap returns stale at cleanup: foreign op retained, binding-only commit, no promote/delete',
  JSON.stringify({ inFlight, moves: movesOf(server), placement: placementOf(stack.store, 's-stageswap') }))
}

// 39. A superseded old-generation promote must never be replayed when its late
//     server_error arrives after a newer replacement C has committed.
{
  const stack = await makeStack({ name: 'superseded-promote-late-error' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: 's-sup', messages: [user('q1')] })
  server.movePlans.push({ kind: 'normal' }, { kind: 'hold' })
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  await drive(adapter, {
    sessionId: 's-sup', system: 'superseded-b',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const held = server.heldMutations.find(entry => entry.params.threadId === 'thread-2')
  check(held !== undefined && placementOf(stack.store, 's-sup')?.pendingPromotion?.threadId === 'thread-2',
    'superseded fixture leaves B promotion in flight at H', JSON.stringify(server.heldMutations))
  server.enqueueTurn({ kind: 'complete', text: 'a3' })
  await drive(adapter, {
    sessionId: 's-sup', system: 'superseded-c',
    messages: [user('q1'), assistant('a1'), user('q2'), assistant('a2'), user('q3')],
  })
  const afterC = placementOf(stack.store, 's-sup')
  const movesBeforeLate = movesOf(server).length
  held.resolveServerError('late superseded B promote error')
  await sleep(0)
  await stack.manager.beforeTurn(server, 's-sup', 'DSH')
  const final = placementOf(stack.store, 's-sup')
  const moves = movesOf(server)
  check(afterC?.generation === 3 && afterC.confirmedCurrent?.threadId === 'thread-3'
    && afterC.pendingPromotion === null
    && afterC.unresolved.some(issue => issue.reason === 'promotion_superseded'
      && issue.threadId === 'thread-2' && issue.generation === 2)
    && final?.status === 'active' && final.generation === 3
    && final.confirmedCurrent?.threadId === 'thread-3'
    && server.threads.get('thread-1')?.section?.id === 'sec-hist'
    && server.threads.get('thread-2')?.section?.id === 'sec-hist'
    && server.threads.get('thread-3')?.section?.id === 'sec-dsh'
    && moves.length === movesBeforeLate && moves.length === 7
    && moves.filter(move => move.threadId === 'thread-2').length === 2
    && stack.store.getInFlight().length === 0
    && stack.manager.runtimeTokens.size === 0
    && stack.manager.abandonedTokens.size === 0,
  'superseded B late server_error only cleans old token; C stays current, B zero re-promote and promotion_superseded remains',
  JSON.stringify({ afterC, final, moves, inflight: stack.store.getInFlight(),
    runtime: [...stack.manager.runtimeTokens.keys()], abandoned: [...stack.manager.abandonedTokens.keys()] }))
}

// 40. Managed mode hot-path: adapter1 completes and keeps its hot binding;
//     adapter2's append attempt fails and marks shared attemptedDirty; adapter1
//     retrying with identical history/system must rebuild rather than hot-append.
{
  const stack = await makeStack({ name: 'cross-adapter-attempted-dirty-managed' })
  const server = stack.env.current
  const adapter1 = stack.makeAdapter()
  const adapter2 = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter1, { sessionId: 's-xdirty', messages: [user('q1')] })
  server.enqueueTurn({ kind: 'fail', message: 'adapter2 append attempt failed' })
  const failed = await drive(adapter2, {
    sessionId: 's-xdirty', messages: [user('q1'), assistant('a1'), user('q2')],
  })
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const recovered = await drive(adapter1, {
    sessionId: 's-xdirty', messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const placement = placementOf(stack.store, 's-xdirty')
  const moves = movesOf(server)
  check(failed.code === 'SERVER' && failed.finish === undefined
    && recovered.finish?.kind === 'stop' && recovered.text === 'a2'
    && callsOf(server, 'thread/start').length === 2
    && server.threads.get('thread-2') !== undefined
    && stack.store.getBindings()['s-xdirty']?.threadId === 'thread-2'
    && placement?.generation === 2
    && placement.confirmedCurrent?.threadId === 'thread-2'
    && placement.pendingPromotion === null
    && placement.pendingRetirements.length === 0
    && placement.unresolved.some(issue => issue.reason === 'clean_evidence_missing'
      && issue.threadId === 'thread-1')
    && server.threads.get('thread-1')?.section?.id === 'sec-dsh'
    && server.threads.get('thread-2')?.section?.id === 'sec-dsh'
    && moves.length === 4,
  'cross-adapter attemptedDirty forces hot adapter1 retry to rebuild thread-2; dirty old A stays S unresolved, B promoted to S',
  JSON.stringify({ failed, recovered, placement, moves, starts: callsOf(server, 'thread/start').length }))
}

// 41. Reload with a residual stage token that has no binding/placement must
//     preserve it as a barrier without fabricating any session or scope.
{
  const stack = await makeStack({ name: 'unbound-stage-token-reload' })
  const server = stack.env.current
  const stageOp = {
    token: 'unbound-stage-residual', kind: 'move', purpose: 'stage',
    sessionId: 's-ghost', threadId: 'ghost-thread-id',
    sourceSectionId: null, targetSectionId: 'sec-hist', startedAt: Date.now(),
  }
  const seeded = await stack.store.updateJournal({ journal: { add: stageOp } })
  await stack.manager.beforeTurn(server, 's-ghost', 'DSH')
  const firstToken = stack.store.getInFlight().find(op => op.token === stageOp.token)
  server.addThread('unrelated-thread-id', { section: null, turns: [] })
  const reloaded = await makeStack({
    name: 'unbound-stage-token-reloaded', filePath: stack.filePath, server, seedSections: false,
  })
  await reloaded.manager.beforeTurn(server, 's-other', 'DSH')
  const afterReload = reloaded.store.getInFlight().find(op => op.token === stageOp.token)
  const movesBeforeStage = movesOf(server).length
  await reloaded.manager.stageCandidate(server, 's-ghost', 'ghost-thread-id', 'DSH')
  const movesAfterTargeted = movesOf(server).length
  await reloaded.manager.stageCandidate(server, 's-other', 'unrelated-thread-id', 'DSH')
  const stageMoves = movesOf(server)
  const afterStageToken = reloaded.store.getInFlight().find(op => op.token === stageOp.token)
  check(seeded.ok && firstToken?.threadId === 'ghost-thread-id'
    && stack.store.getPlacement('s-ghost') === undefined
    && stack.store.getBindings()['s-ghost'] === undefined
    && stack.manager.abandonedTokens.has(stageOp.token)
    && afterReload?.threadId === 'ghost-thread-id'
    && afterReload?.purpose === 'stage'
    && reloaded.store.getPlacement('s-ghost') === undefined
    && reloaded.store.getPlacement('s-other') === undefined
    && reloaded.store.getBindings()['s-ghost'] === undefined
    && reloaded.store.getBindings()['s-other'] === undefined
    && reloaded.manager.abandonedTokens.has(stageOp.token)
    && movesBeforeStage === 0 && movesAfterTargeted === 0
    && stageMoves.length === 1
    && stageMoves[0].threadId === 'unrelated-thread-id'
    && stageMoves[0].sectionId === 'sec-hist'
    && server.threads.get('unrelated-thread-id')?.section?.id === 'sec-hist'
    && server.threads.get('ghost-thread-id') === undefined
    && afterStageToken?.threadId === 'ghost-thread-id'
    && afterStageToken?.purpose === 'stage'
    && reloaded.manager.abandonedTokens.has(stageOp.token),
  'reload keeps unbound residual stage token isolated to its own thread: targeted stage zero move, unrelated thread moves once to H, token retained',
  JSON.stringify({ firstToken, afterReload, bindings: reloaded.store.getBindings(),
    placements: [reloaded.store.getPlacement('s-ghost'), reloaded.store.getPlacement('s-other')],
    abandoned: [...reloaded.manager.abandonedTokens.keys()],
    movesBeforeStage, movesAfterTargeted, stageMoves, afterStageToken,
    unrelatedSection: server.threads.get('unrelated-thread-id')?.section?.id }))
}

// 19b. Managed replacement B is actually staged H then fails; S3 unconfirmed issue keeps A intact; reopen C succeeds.
{
  const stack = await makeStack({ name: 'step19-managed-replacement-fails' })
  const server = stack.env.current; const adapter = stack.makeAdapter(); const other = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const first = await drive(adapter, { sessionId: 's-s3', messages: [user('q1')] })
  const before = placementOf(stack.store, 's-s3'); const beforeBinding = stack.store.getBindings()['s-s3']
  // Another adapter's failed append dirties shared attempted state; this adapter's retry must rebuild B.
  server.enqueueTurn({ kind: 'fail', message: 'dirty append attempt failed' })
  await drive(other, { sessionId: 's-s3', messages: [user('q1'), assistant('a1'), user('q2')] })
  server.enqueueTurn({ kind: 'fail', message: 'replacement B failed' })
  const failed = await drive(adapter, { sessionId: 's-s3', messages: [user('q1'), assistant('a1'), user('q2')] })
  const afterFail = placementOf(stack.store, 's-s3')
  const bThread = 'thread-2'; const bIssue = afterFail.unresolved.find(x => x.threadId === bThread && x.reason === 'target_not_confirmed')
  check(first.finish?.kind === 'stop' && failed.code === 'SERVER' && failed.finish === undefined
    && stack.store.getBindings()['s-s3'].threadId === beforeBinding.threadId
    && afterFail.generation === before.generation && afterFail.target.threadId === before.target.threadId && afterFail.target.lastTurnId === before.target.lastTurnId
    && bIssue !== undefined && bIssue.generation === before.generation && afterFail.unresolved.filter(x => x.reason === 'target_not_confirmed').length === 1
    && server.threads.get(bThread)?.section?.id === 'sec-hist' && stack.store.getInFlight().length === 0
    && server.deleteCalls === 0,
  'managed A→B staged H→B failure keeps A binding/target/generation; B exact ID has unique unconfirmed issue and token cleared', JSON.stringify({ failed, binding: stack.store.getBindings()['s-s3'], before, afterFail, bSection: server.threads.get(bThread)?.section?.id }))
  const reloaded = await makeStack({ name: 'step19-reloaded', filePath: stack.filePath, server })
  const adapter2 = reloaded.makeAdapter(); server.enqueueTurn({ kind: 'complete', text: 'c1' })
  const recovered = await drive(adapter2, { sessionId: 's-s3', messages: [user('q1'), assistant('a1'), user('q2')] })
  const afterC = placementOf(reloaded.store, 's-s3'); const finalBinding = reloaded.store.getBindings()['s-s3']
  check(recovered.finish?.kind === 'stop' && recovered.text === 'c1' && finalBinding.threadId !== beforeBinding.threadId && finalBinding.threadId !== bThread
    && afterC.target.threadId === finalBinding.threadId && afterC.confirmedCurrent?.threadId === finalBinding.threadId
    && afterC.unresolved.some(x => x.threadId === bThread && x.reason === 'target_not_confirmed' && x.generation === before.generation)
    && server.threads.get(bThread)?.section?.id === 'sec-hist' && server.deleteCalls === 0,
  'reopen then replacement C succeeds with distinct ID while staged B remains unconfirmed, un-promoted and undeleted', JSON.stringify({ recovered, finalBinding, afterC, bSection: server.threads.get(bThread)?.section?.id, deletes: server.deleteCalls }))
}

// 19c. Same managed stage-H replacement failure/reopen path in Agent mode.; S3 unconfirmed issue keeps A intact; reopen C succeeds.
{
  const stack = await makeStack({ name: 'step19-managed-agent-fails' })
  const server = stack.env.current; const adapter = stack.makeAdapter('agent'); const other = stack.makeAdapter('agent')
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const first = await drive(adapter, { sessionId: 's-s3-agent', messages: [user('q1')] })
  const before = placementOf(stack.store, 's-s3-agent'); const beforeBinding = stack.store.getBindings()['s-s3-agent']
  // Another adapter's failed append dirties shared attempted state; this adapter's retry must rebuild B.
  server.enqueueTurn({ kind: 'fail', message: 'dirty append attempt failed' })
  await drive(other, { sessionId: 's-s3-agent', messages: [user('q1'), assistant('a1'), user('q2')] })
  server.enqueueTurn({ kind: 'fail', message: 'replacement B failed' })
  const failed = await drive(adapter, { sessionId: 's-s3-agent', messages: [user('q1'), assistant('a1'), user('q2')] })
  const afterFail = placementOf(stack.store, 's-s3-agent')
  const bThread = 'thread-2'; const bIssue = afterFail.unresolved.find(x => x.threadId === bThread && x.reason === 'target_not_confirmed')
  check(first.finish?.kind === 'stop' && failed.code === 'SERVER' && failed.finish === undefined
    && stack.store.getBindings()['s-s3-agent'].threadId === beforeBinding.threadId
    && afterFail.generation === before.generation && afterFail.target.threadId === before.target.threadId && afterFail.target.lastTurnId === before.target.lastTurnId
    && bIssue !== undefined && bIssue.generation === before.generation && afterFail.unresolved.filter(x => x.reason === 'target_not_confirmed').length === 1
    && server.threads.get(bThread)?.section?.id === 'sec-hist' && stack.store.getInFlight().length === 0
    && server.deleteCalls === 0,
  'managed A→B staged H→B failure keeps A binding/target/generation; B exact ID has unique unconfirmed issue and token cleared', JSON.stringify({ failed, binding: stack.store.getBindings()['s-s3-agent'], before, afterFail, bSection: server.threads.get(bThread)?.section?.id }))
  const reloaded = await makeStack({ name: 'step19-agent-reloaded', filePath: stack.filePath, server })
  const adapter2 = reloaded.makeAdapter('agent'); server.enqueueTurn({ kind: 'complete', text: 'c1' })
  const recovered = await drive(adapter2, { sessionId: 's-s3-agent', messages: [user('q1'), assistant('a1'), user('q2')] })
  const afterC = placementOf(reloaded.store, 's-s3-agent'); const finalBinding = reloaded.store.getBindings()['s-s3-agent']
  check(recovered.finish?.kind === 'stop' && recovered.text === 'c1' && finalBinding.threadId !== beforeBinding.threadId && finalBinding.threadId !== bThread
    && afterC.target.threadId === finalBinding.threadId && afterC.confirmedCurrent?.threadId === finalBinding.threadId
    && afterC.unresolved.some(x => x.threadId === bThread && x.reason === 'target_not_confirmed' && x.generation === before.generation)
    && server.threads.get(bThread)?.section?.id === 'sec-hist' && server.deleteCalls === 0,
  'reopen then replacement C succeeds with distinct ID while staged B remains unconfirmed, un-promoted and undeleted', JSON.stringify({ recovered, finalBinding, afterC, bSection: server.threads.get(bThread)?.section?.id, deletes: server.deleteCalls }))
}

// Step 20 (09c): in-turn threadSection authority can only shrink/revoke, never expand or take over (Work + Agent).
for (const mode of ['chat', 'agent']) {
{
  const waitFor = async (pred, label) => { for (let i = 0; i < 500; i += 1) { if (pred()) return; await new Promise(r => setTimeout(r, 2)) } throw new Error('timeout waiting for ' + label) }
  const heldCall = server => server.calls.findLast(c => c.method === 'turn/start' && typeof c.release === 'function' && c.released !== true)
  // 1. Closed at entry, enabled mid-turn: binding-only, never staged/promoted in this turn.
  {
    const stack = await makeStack({ name: `step20-${mode}-closed-to-dsh`, scopeName: '' }); const server = stack.env.current; const adapter = stack.makeAdapter(mode)
    server.enqueueTurn({ kind: 'hold', text: 'a1' }); const pending = drive(adapter, { sessionId: 's-open-mid', messages: [user('q1')] })
    await waitFor(() => heldCall(server) !== undefined, 'turn hold'); stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 1; const call = heldCall(server); call.released = true; server.releaseTurn(call)
    const result = await pending; const placement = placementOf(stack.store, 's-open-mid')
    check(result.finish?.kind === 'stop' && result.text === 'a1' && stack.store.getBindings()['s-open-mid']?.threadId === 'thread-1' && placement === undefined && movesOf(server).length === 0 && server.threads.get('thread-1')?.section === null,
      'closed entry→DSH mid-turn remains binding-only with zero stage/move and no takeover', JSON.stringify({ result, binding: stack.store.getBindings()['s-open-mid'], placement, moves: movesOf(server) }))
  }
  // 2. DSH at entry, disabled mid-turn: already staged H stays H; binding-only; no active placement.
  {
    const stack = await makeStack({ name: `step20-${mode}-dsh-to-closed` }); const server = stack.env.current; const adapter = stack.makeAdapter(mode)
    server.enqueueTurn({ kind: 'hold', text: 'a1' }); const pending = drive(adapter, { sessionId: 's-close-mid', messages: [user('q1')] })
    await waitFor(() => heldCall(server) !== undefined, 'turn hold'); stack.env.scopeName = ''; stack.env.sectionEpoch = 1; const call = heldCall(server); call.released = true; server.releaseTurn(call)
    const result = await pending; const placement = placementOf(stack.store, 's-close-mid'); const moves = movesOf(server)
    check(result.finish?.kind === 'stop' && stack.store.getBindings()['s-close-mid']?.threadId === 'thread-1' && placement === undefined && moves.length === 1 && moves[0].sectionId === 'sec-hist' && server.threads.get('thread-1')?.section?.id === 'sec-hist' && stack.store.getInFlight().length === 0,
      'DSH→closed mid-turn keeps staged candidate in H and commits binding-only without promotion', JSON.stringify({ binding: stack.store.getBindings()['s-close-mid'], placement, moves }))
  }
  // 3. DSH→Other→DSH is conservative revocation: no Other history/create, stays staged H, binding-only.
  {
    const stack = await makeStack({ name: `step20-${mode}-aba` }); const server = stack.env.current; const adapter = stack.makeAdapter(mode)
    server.enqueueTurn({ kind: 'hold', text: 'a1' }); const pending = drive(adapter, { sessionId: 's-aba', messages: [user('q1')] })
    await waitFor(() => heldCall(server) !== undefined, 'turn hold'); stack.env.scopeName = 'Other'; stack.env.sectionEpoch = 1; stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 2; const call = heldCall(server); call.released = true; server.releaseTurn(call)
    const result = await pending; const placement = placementOf(stack.store, 's-aba'); const moves = movesOf(server); const names = server.sections.map(x => x.name)
    check(result.finish?.kind === 'stop' && placement === undefined && stack.store.getBindings()['s-aba']?.threadId === 'thread-1' && moves.length === 1 && moves[0].sectionId === 'sec-hist' && !names.includes('Other · 历史') && server.threads.get('thread-1')?.section?.id === 'sec-hist',
      'DSH→Other→DSH in one turn stays revoked: no Other history create/move and binding-only', JSON.stringify({ placement, moves, names }))
  }
  // 4. Managed A append with mid-turn close: real binding/target update, suspended display_disabled, no new moves.
  {
    const stack = await makeStack({ name: `step20-${mode}-managed-close` }); const server = stack.env.current; const adapter = stack.makeAdapter(mode)
    server.enqueueTurn({ kind: 'complete', text: 'a1' }); await drive(adapter, { sessionId: 's-man-close', messages: [user('q1')] }); const movesBefore = movesOf(server).length
    server.enqueueTurn({ kind: 'hold', text: 'a2' }); const pending = drive(adapter, { sessionId: 's-man-close', messages: [user('q1'), assistant('a1'), user('q2')] })
    await waitFor(() => heldCall(server) !== undefined, 'second turn hold'); stack.env.scopeName = ''; stack.env.sectionEpoch = 1; const call = heldCall(server); call.released = true; server.releaseTurn(call)
    const result = await pending; const placement = placementOf(stack.store, 's-man-close'); const moves = movesOf(server)
    check(result.finish?.kind === 'stop' && placement?.status === 'suspended' && placement.suspendedReason === 'display_disabled' && placement.target.threadId === 'thread-1' && placement.target.lastTurnId === 'turn-2' && stack.store.getBindings()['s-man-close']?.lastTurnId === 'turn-2' && placement.unresolved.some(x => x.reason === 'display_disabled') && moves.length === movesBefore,
      'managed A append with mid-turn close updates real binding/target but suspends display_disabled without new move', JSON.stringify({ result, placement, movesBefore, moves }))
  }
  // 5. Managed A→B replacement with mid-turn rename: real B binding/generation 2 committed suspended scope_changed; B stays H, no promotion/retire/delete.
  {
    const stack = await makeStack({ name: `step20-${mode}-managed-replace-rename` }); const server = stack.env.current; const adapter = stack.makeAdapter(mode)
    server.enqueueTurn({ kind: 'complete', text: 'a1' }); await drive(adapter, { sessionId: 's-man-name', messages: [user('q1')] }); const movesBefore = movesOf(server).length
    server.enqueueTurn({ kind: 'hold', text: 'a2' }); const pending = drive(adapter, { sessionId: 's-man-name', system: 'renamed', messages: [user('q1'), assistant('a1'), user('q2')] })
    await waitFor(() => heldCall(server) !== undefined, 'replacement hold'); stack.env.scopeName = 'Other'; stack.env.sectionEpoch = 1; const call = heldCall(server); call.released = true; server.releaseTurn(call)
    const result = await pending; const placement = placementOf(stack.store, 's-man-name'); const binding = stack.store.getBindings()['s-man-name']; const moves = movesOf(server)
    check(result.finish?.kind === 'stop' && result.text === 'a2' && binding?.threadId === 'thread-2' && placement?.status === 'suspended' && placement.suspendedReason === 'scope_changed' && placement.generation === 2 && placement.target.threadId === 'thread-2' && placement.target.lastTurnId === 'turn-2' && placement.confirmedCurrent?.threadId === 'thread-1' && placement.pendingPromotion === null && placement.unresolved.some(x => x.reason === 'scope_changed') && moves.length === movesBefore + 1 && server.threads.get('thread-2')?.section?.id === 'sec-hist' && server.deleteCalls === 0,
      'managed A→B replacement with mid-turn rename commits real B suspended scope_changed, B stays H, A preserved, no promote/retire/delete', JSON.stringify({ result, binding, placement, movesBefore, moves }))
  }
}

}
// Step 20 wait-window work controls: pre-dispatch scope changes cannot expand authority.
{
  const waitFor = async (pred, label) => { for (let i = 0; i < 600; i += 1) { if (pred()) return; await new Promise(r => setTimeout(r, 2)) } throw new Error('timeout waiting for ' + label) }
  // bindingsReady hold: entry closed, configuration enabled while awaiting readiness -> binding-only.
  {
    const stack = await makeStack({ name: 'step20-bindingsready-hold', scopeName: '' }); const server = stack.env.current; const adapter = stack.makeAdapter()
    let entered = false; let release; const gate = new Promise(r => { release = r })
    stack.runtime.bindingsReady = async () => { entered = true; await gate }
    server.enqueueTurn({ kind: 'complete', text: 'a1' }); const pending = drive(adapter, { sessionId: 's-br-hold', messages: [user('q1')] })
    await waitFor(() => entered, 'bindingsReady hold'); stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 1; release(); const result = await pending
    check(result.finish?.kind === 'stop' && placementOf(stack.store, 's-br-hold') === undefined && movesOf(server).length === 0 && stack.store.getBindings()['s-br-hold']?.threadId === 'thread-1',
      'bindingsReady hold with closed entry→DSH remains binding-only after release (no retroactive authority)', JSON.stringify({ result, placement: placementOf(stack.store, 's-br-hold'), moves: movesOf(server) }))
  }
  // ensureServer hold: entry closed, enabled during server wait -> binding-only.
  {
    const stack = await makeStack({ name: 'step20-ensureserver-hold', scopeName: '' }); const server = stack.env.current; const adapter = stack.makeAdapter()
    let entered = false; let release; const gate = new Promise(r => { release = r }); const originalEnsure = stack.runtime.ensureServer
    stack.runtime.ensureServer = async () => { entered = true; await gate; return await originalEnsure() }
    server.enqueueTurn({ kind: 'complete', text: 'a1' }); const pending = drive(adapter, { sessionId: 's-es-hold', messages: [user('q1')] })
    await waitFor(() => entered, 'ensureServer hold'); stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 1; release(); const result = await pending
    check(result.finish?.kind === 'stop' && placementOf(stack.store, 's-es-hold') === undefined && movesOf(server).length === 0 && stack.store.getBindings()['s-es-hold']?.threadId === 'thread-1',
      'ensureServer hold with closed entry→DSH remains binding-only after release', JSON.stringify({ result, placement: placementOf(stack.store, 's-es-hold'), moves: movesOf(server) }))
  }
  // First turn DSH→Other without ABA: staged H stays, no Other history created or moved, binding-only.
  {
    const stack = await makeStack({ name: 'step20-dsh-to-other' }); const server = stack.env.current; const adapter = stack.makeAdapter()
    server.enqueueTurn({ kind: 'hold', text: 'a1' }); const pending = drive(adapter, { sessionId: 's-other-only', messages: [user('q1')] })
    await waitFor(() => server.calls.some(c => c.method === 'turn/start' && typeof c.release === 'function' && !c.released), 'turn hold')
    stack.env.scopeName = 'Other'; stack.env.sectionEpoch = 1
    const call = server.calls.findLast(c => c.method === 'turn/start' && typeof c.release === 'function' && !c.released); call.released = true; server.releaseTurn(call)
    const result = await pending; const moves = movesOf(server); const names = server.sections.map(x => x.name)
    check(result.finish?.kind === 'stop' && placementOf(stack.store, 's-other-only') === undefined && stack.store.getBindings()['s-other-only']?.threadId === 'thread-1' && moves.length === 1 && moves[0].sectionId === 'sec-hist' && !names.includes('Other · 历史') && server.threads.get('thread-1')?.section?.id === 'sec-hist',
      'first turn DSH→Other without revert keeps candidate in H binding-only and creates no Other history', JSON.stringify({ result, moves, names, binding: stack.store.getBindings()['s-other-only'] }))
  }
}

// Step 20 journal ABA: stage token persisted, scope revokes before send → zero move, token cleared.
{
  const stack = await makeStack({ name: 'step20-journal-aba' }); const server = stack.env.current; const adapter = stack.makeAdapter()
  const originalUpdateJournal = stack.store.updateJournal.bind(stack.store)
  let enteredResolve; const entered = new Promise(r => { enteredResolve = r }); let release; const gate = new Promise(r => { release = r }); let armed = true
  stack.store.updateJournal = async input => {
    const ack = await originalUpdateJournal(input)
    const add = input?.journal?.add
    if (armed && add !== undefined && add.purpose === 'stage' && add.sessionId === 's-journal-aba') { armed = false; enteredResolve(); await gate }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a1' }); const pending = drive(adapter, { sessionId: 's-journal-aba', messages: [user('q1')] })
  await entered
  // ABA while the durable stage token exists but before any send attempt.
  stack.env.scopeName = 'Other'; stack.env.sectionEpoch = 1; stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 2
  release(); const result = await pending
  check(result.finish?.kind === 'stop' && movesOf(server).length === 0 && stack.store.getInFlight().length === 0 && placementOf(stack.store, 's-journal-aba') === undefined && stack.store.getBindings()['s-journal-aba']?.threadId === 'thread-1',
    'journal ABA before move send: zero move RPC, unsent stage token discarded with no residue, binding-only commit', JSON.stringify({ result, moves: movesOf(server), inflight: stack.store.getInFlight(), placement: placementOf(stack.store, 's-journal-aba') }))
}

// Step 20 T1 ACK window: durable T1 commit succeeds, revocation before ACK leaves no active/pendingPromotion to auto-promote.
{
  const stack = await makeStack({ name: 'step20-t1-ack-revoke' }); const server = stack.env.current; const adapter = stack.makeAdapter()
  const originalCommit = stack.store.commitBinding.bind(stack.store)
  let enteredResolve; const entered = new Promise(r => { enteredResolve = r }); let release; const gate = new Promise(r => { release = r }); let armed = true
  stack.store.commitBinding = async input => {
    const ack = await originalCommit(input)
    if (armed && input.sessionId === 's-t1-ack' && input.placement?.pendingPromotion) { armed = false; enteredResolve(); await gate }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a1' }); const pending = drive(adapter, { sessionId: 's-t1-ack', messages: [user('q1')] })
  await entered
  // Scope revokes after durable initial placement write, before the adapter/manager receives its ACK.
  stack.env.scopeName = 'Other'; stack.env.sectionEpoch = 1
  release(); const result = await pending
  const placement = placementOf(stack.store, 's-t1-ack')
  const reloaded = await makeStack({ name: 'step20-t1-ack-reloaded', filePath: stack.filePath, server }); const persisted = placementOf(reloaded.store, 's-t1-ack')
  check(result.finish?.kind === 'stop' && result.text === 'a1' && stack.store.getBindings()['s-t1-ack']?.threadId === 'thread-1'
    && placement?.status === 'suspended' && placement.suspendedReason === 'scope_changed' && placement.pendingPromotion === null
    && placement.target.threadId === 'thread-1' && placement.generation === 1
    && persisted?.status === 'suspended' && persisted.pendingPromotion === null && persisted.suspendedReason === 'scope_changed'
    && movesOf(server).length === 1 && server.deleteCalls === 0,
  'T1 durable commit with revocation before ACK stays binding-successful but conditionally suspends and leaves no active/pendingPromotion after reopen', JSON.stringify({ result, placement, persisted, moves: movesOf(server) }))
}

// Step 20 managed persistence-window revocations and placement-only compensation.
{
  // A. Managed append: revocation while append commit ACK is in flight → real binding advanced, suspended display scope, no clean/reconcile promotion.
  {
    const stack = await makeStack({ name: 'step20-managed-append-revoke' }); const server = stack.env.current; const adapter = stack.makeAdapter()
    server.enqueueTurn({ kind: 'complete', text: 'a1' }); await drive(adapter, { sessionId: 's-append-revoke', messages: [user('q1')] })
    const originalCommit = stack.store.commitBinding.bind(stack.store)
    let enteredResolve; const entered = new Promise(r => { enteredResolve = r }); let release; const gate = new Promise(r => { release = r }); let armed = true
    stack.store.commitBinding = async input => {
      const ack = await originalCommit(input)
      if (armed && input.sessionId === 's-append-revoke' && input.binding?.lastTurnId === 'turn-2' && input.placement?.target?.threadId === 'thread-1') { armed = false; enteredResolve(); await gate }
      return ack
    }
    server.enqueueTurn({ kind: 'complete', text: 'a2' }); const pending = drive(adapter, { sessionId: 's-append-revoke', messages: [user('q1'), assistant('a1'), user('q2')] })
    await entered; stack.env.scopeName = 'Other'; stack.env.sectionEpoch = 1; release(); const result = await pending
    const placement = placementOf(stack.store, 's-append-revoke'); const reloaded = await makeStack({ name: 'step20-append-reloaded', filePath: stack.filePath, server }); const persisted = placementOf(reloaded.store, 's-append-revoke')
    check(result.finish?.kind === 'stop' && result.text === 'a2' && stack.store.getBindings()['s-append-revoke']?.lastTurnId === 'turn-2'
      && placement?.status === 'suspended' && placement.suspendedReason === 'scope_changed' && placement.target.lastTurnId === 'turn-2' && placement.pendingPromotion === null
      && persisted?.status === 'suspended' && persisted.suspendedReason === 'scope_changed' && persisted.target.lastTurnId === 'turn-2',
      'managed append ACK-window ABA commits real binding turn-2 but compensates placement-only to suspended scope_changed', JSON.stringify({ result, placement, persisted }))
  }
  // B. Replacement verifyNewSource window: revocation while thread/list read held → real B binding generation2 committed, suspended, no pendingPromotion after reopen.
  {
    const stack = await makeStack({ name: 'step20-replacement-verify-revoke' }); const server = stack.env.current; const adapter = stack.makeAdapter()
    server.enqueueTurn({ kind: 'complete', text: 'a1' }); await drive(adapter, { sessionId: 's-verify-revoke', messages: [user('q1')] })
    const originalRequest = server.request.bind(server)
    let enteredResolve; const entered = new Promise(r => { enteredResolve = r }); let release; const gate = new Promise(r => { release = r }); let armed = true
    server.request = async (method, params) => {
      const response = await originalRequest(method, params)
      if (armed && method === 'thread/list' && Array.isArray(params?.includedThreadIds) && params.includedThreadIds.includes('thread-2')) { armed = false; enteredResolve(); await gate }
      return response
    }
    server.enqueueTurn({ kind: 'complete', text: 'a2' }); const pending = drive(adapter, { sessionId: 's-verify-revoke', system: 'replace', messages: [user('q1'), assistant('a1'), user('q2')] })
    await entered; stack.env.scopeName = 'MissingScope'; stack.env.sectionEpoch = 1; release(); const result = await pending
    const placement = placementOf(stack.store, 's-verify-revoke'); const binding = stack.store.getBindings()['s-verify-revoke']; const reloaded = await makeStack({ name: 'step20-verify-reloaded', filePath: stack.filePath, server }); const persisted = placementOf(reloaded.store, 's-verify-revoke')
    check(result.finish?.kind === 'stop' && result.text === 'a2' && binding?.threadId === 'thread-2' && binding.lastTurnId === 'turn-2'
      && placement?.status === 'suspended' && placement.suspendedReason === 'scope_changed' && placement.generation === 2 && placement.target.threadId === 'thread-2' && placement.pendingPromotion === null
      && persisted?.status === 'suspended' && persisted.pendingPromotion === null && persisted.generation === 2 && server.deleteCalls === 0,
      'replacement verifyNewSource-window ABA commits real B generation2 but suspends scope_changed with no pendingPromotion after reopen', JSON.stringify({ result, binding, placement, persisted }))
  }
  // C. Initial ACK compensation must not overwrite a newer same-thread binding committed before ACK returns.
  {
    const stack = await makeStack({ name: 'step20-ack-newer-binding' }); const server = stack.env.current; const adapter = stack.makeAdapter()
    const originalCommit = stack.store.commitBinding.bind(stack.store)
    let enteredResolve; const entered = new Promise(r => { enteredResolve = r }); let release; const gate = new Promise(r => { release = r }); let armed = true
    stack.store.commitBinding = async input => {
      const ack = await originalCommit(input)
      if (armed && input.sessionId === 's-newer-ack' && input.placement?.pendingPromotion) {
        armed = false
        const external = new BindingStore({ filePath: stack.filePath }); await external.load(); const cur = external.getPlacement('s-newer-ack')
        const next = JSON.parse(JSON.stringify(cur)); next.revision = cur.revision + 1; next.target.lastTurnId = 'turn-later'
        const rawBindings = JSON.parse((await import('node:fs')).readFileSync(stack.filePath, 'utf8')).bindings
        const newer = { ...rawBindings['s-newer-ack'], lastTurnId: 'turn-later', lastUsed: rawBindings['s-newer-ack'].lastUsed + 1 }
        const res = await external.commitBinding({ sessionId: 's-newer-ack', binding: newer, placement: next, expectedPlacement: { revision: cur.revision, generation: cur.generation } }); await external.flush(); external.close?.()
        if (res.ok !== true) throw new Error('newer binding setup failed ' + res.code)
        enteredResolve(); await gate
      }
      return ack
    }
    server.enqueueTurn({ kind: 'complete', text: 'a1' }); const pending = drive(adapter, { sessionId: 's-newer-ack', messages: [user('q1')] })
    await entered; stack.env.scopeName = 'Other'; stack.env.sectionEpoch = 1; release(); const result = await pending
    const doc = JSON.parse((await import('node:fs')).readFileSync(stack.filePath, 'utf8')); const sess = doc.placement.sessions['s-newer-ack']; const reloaded = await makeStack({ name: 'step20-ack-newer-reloaded', filePath: stack.filePath, server }); const persisted = placementOf(reloaded.store, 's-newer-ack')
    check(result.finish?.kind === 'stop' && result.text === 'a1' && doc.bindings['s-newer-ack'].lastTurnId === 'turn-later' && sess.target.lastTurnId === 'turn-later' && sess.revision === 2 && sess.status === 'active' && persisted?.target.lastTurnId === 'turn-later',
      'revoked T1 ACK compensation skips when newer same-thread turn-later binding exists; never overwrites newer binding', JSON.stringify({ result, binding: doc.bindings['s-newer-ack'], session: sess, persisted }))
  }
}

// Step 20 sent-promote revocation: already-sent token completes by readback, but no clean grant or automatic recovery.
{
  const waitFor = async (pred, label) => { for (let i = 0; i < 800; i += 1) { if (pred()) return; await new Promise(r => setTimeout(r, 2)) } throw new Error('timeout waiting for ' + label) }
  const stack = await makeStack({ name: 'step20-sent-promote-revoke', callTimeoutMs: 2000 }); const server = stack.env.current; const adapter = stack.makeAdapter()
  server.movePlans.push({ kind: 'normal' }, { kind: 'hold' })
  server.enqueueTurn({ kind: 'complete', text: 'a1' }); const pending = drive(adapter, { sessionId: 's-sent-promote', messages: [user('q1')] })
  await waitFor(() => (server.heldMutations?.length ?? 0) === 1 && stack.store.getInFlight().some(op => op.purpose === 'promote'), 'held promote sent')
  stack.env.scopeName = ''; stack.env.sectionEpoch = 1
  const held = server.heldMutations[0]; held.apply(); held.resolveSuccess()
  const result = await pending; await sleep(20)
  const placement = placementOf(stack.store, 's-sent-promote'); const moves = movesOf(server)
  const reloaded = await makeStack({ name: 'step20-sent-promote-reloaded', filePath: stack.filePath, server }); const persisted = placementOf(reloaded.store, 's-sent-promote')
  check(result.finish?.kind === 'stop' && result.text === 'a1' && moves.length === 2 && moves[1].sectionId === 'sec-dsh'
    && stack.store.getInFlight().length === 0
    && placement !== undefined && placement.pendingPromotion === null
    && placement.status === 'suspended' && placement.suspendedReason === 'display_disabled'
    && placement.confirmedCurrent?.threadId !== 'thread-1'
    && persisted?.status === 'suspended' && persisted.suspendedReason === 'display_disabled' && persisted.confirmedCurrent?.threadId !== 'thread-1',
    'sent promote completes original token by readback but revocation withholds clean/confirmedCurrent and reopens suspended', JSON.stringify({ result, placement, persisted, moves, inflight: stack.store.getInFlight() }))
}

// Step 20 T2 ACK window: placement update becomes durable active, then revocation before ACK return → placement-only suspend, no clean.
{
  const waitFor = async (pred, label) => { for (let i = 0; i < 800; i += 1) { if (pred()) return; await new Promise(r => setTimeout(r, 2)) } throw new Error('timeout waiting for ' + label) }
  const stack = await makeStack({ name: 'step20-t2-ack-revoke', callTimeoutMs: 2000 }); const server = stack.env.current; const adapter = stack.makeAdapter()
  const originalUpdate = stack.store.updatePlacement.bind(stack.store)
  let armed = true; let enteredResolve; const entered = new Promise(r => { enteredResolve = r }); let release; const gate = new Promise(r => { release = r })
  stack.store.updatePlacement = async input => {
    const ack = await originalUpdate(input)
    if (armed && input.sessionId === 's-t2-ack' && input.placement?.confirmedCurrent?.threadId === 'thread-1' && input.journal?.removeToken !== undefined) { armed = false; enteredResolve(); await gate }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a1' }); const pending = drive(adapter, { sessionId: 's-t2-ack', messages: [user('q1')] })
  await entered; stack.env.scopeName = ''; stack.env.sectionEpoch = 1; release()
  const result = await pending; await sleep(20)
  const placement = placementOf(stack.store, 's-t2-ack'); const moves = movesOf(server)
  const reloaded = await makeStack({ name: 'step20-t2-ack-reloaded', filePath: stack.filePath, server }); const persisted = placementOf(reloaded.store, 's-t2-ack')
check(result.finish?.kind === 'stop' && result.text === 'a1' && moves.length === 2 && stack.store.getInFlight().length === 0
  && placement?.status === 'suspended' && placement.suspendedReason === 'display_disabled' && placement.confirmedCurrent === null && placement.pendingPromotion === null
  && persisted?.status === 'suspended' && persisted.suspendedReason === 'display_disabled' && persisted.confirmedCurrent === null && persisted.pendingPromotion === null,
  'T2 ACK-window close keeps sent move/readback/token cleanup but compensation suspends display_disabled with confirmedCurrent cleared and no clean', JSON.stringify({ result, placement, persisted, moves, inflight: stack.store.getInFlight() }))
}

// Step 20 B10: revocation during journal-to-send and sent readback windows
// persists a conditional placement-only suspension; next cold/hot turns reuse
// the binding without re-running stale display work.
{
  const sid = 's-b10-promote-journal'
  const stack = await makeStack({ name: 'b10-promote-journal' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  const originalUpdateJournal = stack.store.updateJournal.bind(stack.store)
  let enteredResolve
  const entered = new Promise(resolve => { enteredResolve = resolve })
  let release
  const gate = new Promise(resolve => { release = resolve })
  let armed = true
  stack.store.updateJournal = async input => {
    const ack = await originalUpdateJournal(input)
    if (armed && input.journal?.add?.purpose === 'promote' && input.journal.add.sessionId === sid) {
      armed = false
      enteredResolve()
      await gate
    }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const pending = drive(adapter, { sessionId: sid, messages: [user('q1')] })
  await entered
  stack.env.scopeName = 'Other'; stack.env.sectionEpoch = 1
  stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 2
  release()
  const result = await pending
  const placement = placementOf(stack.store, sid)
  const binding = bindingOf(adapter, sid)
  const movesAfterFirst = movesOf(server)
  const cleanAfterFirst = stack.coordinator.isClean(
    stack.coordinator.serverGeneration(server), sid, 1, 'thread-1', 'turn-1',
  )
  const inflightAfterFirst = stack.store.getInFlight()
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const hot = await drive(adapter, {
    sessionId: sid, messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const hotPlacement = placementOf(stack.store, sid)
  const hotBinding = bindingOf(adapter, sid)
  const hotMoves = movesOf(server)
  const startsBeforeCold = callsOf(server, 'thread/start').length
  const cleanAfterHot = stack.coordinator.isClean(
    stack.coordinator.serverGeneration(server), sid, 1, 'thread-1', 'turn-2',
  )
  const reloaded = await makeStack({ name: 'b10-promote-journal-reloaded', filePath: stack.filePath, server })
  const persisted = placementOf(reloaded.store, sid)
  const coldAdapter = reloaded.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a3' })
  const cold = await drive(coldAdapter, {
    sessionId: sid,
    messages: [user('q1'), assistant('a1'), user('q2'), assistant('a2'), user('q3')],
  })
  const coldPlacement = placementOf(reloaded.store, sid)
  const coldBinding = bindingOf(coldAdapter, sid)
  const coldMoves = movesOf(server).slice(hotMoves.length)
  check(result.finish?.kind === 'stop' && result.text === 'a1' && movesAfterFirst.length === 1
    && movesAfterFirst[0].sectionId === 'sec-hist'
    && placement?.status === 'suspended' && placement.suspendedReason === 'scope_changed'
    && placement.pendingPromotion === null && placement.pendingRetirements.length === 0
    && placement.confirmedCurrent === null && placement.generation === 1
    && placement.target.threadId === 'thread-1' && placement.target.lastTurnId === 'turn-1'
    && placement.unresolved.some(issue => issue.threadId === 'thread-1' && issue.generation === 1 && issue.reason === 'scope_changed')
    && placement.unresolved.some(issue => issue.threadId === undefined && issue.reason === 'scope_changed')
    && binding?.threadId === 'thread-1' && binding?.lastTurnId === 'turn-1'
    && cleanAfterFirst === false && inflightAfterFirst.length === 0
    && stack.store.getPlacementStatus() === 'valid',
  'B10 promote journal ABA persists suspended scope_changed, clears pending/token and grants no clean', JSON.stringify({ result, placement, movesAfterFirst, cleanAfterFirst, inflightAfterFirst, binding }))
  check(hot.finish?.kind === 'stop' && hot.text === 'a2' && hotMoves.length === 1
    && hotPlacement?.status === 'suspended' && hotPlacement.pendingPromotion === null
    && hotPlacement.target.threadId === 'thread-1' && hotPlacement.target.lastTurnId === 'turn-2'
    && hotBinding?.threadId === 'thread-1' && hotBinding?.lastTurnId === 'turn-2'
    && cleanAfterHot === false
    && callsOf(server, 'thread/start').length === startsBeforeCold,
  'B10 hot next turn reuses binding, never sends stale promotion and stays suspended', JSON.stringify({ hot, hotPlacement, hotBinding, hotMoves, cleanAfterHot }))
  check(persisted?.status === 'suspended' && persisted.pendingPromotion === null
    && persisted.pendingRetirements.length === 0 && cold.finish?.kind === 'stop' && cold.text === 'a3'
    && coldMoves.length === 0 && coldPlacement?.status === 'suspended'
    && coldPlacement.target.threadId === 'thread-1' && coldPlacement.target.lastTurnId === 'turn-3'
    && coldBinding?.threadId === 'thread-1' && coldBinding?.lastTurnId === 'turn-3'
    && callsOf(server, 'thread/start').length === startsBeforeCold,
  'B10 cold reload keeps suspended placement, sends no stale promotion and reuses binding', JSON.stringify({ cold, persisted, coldPlacement, coldBinding, coldMoves }))
}

for (const retireMode of ['aba', 'off']) {
  const sid = `s-b10-retire-journal-${retireMode}`
  const stack = await makeStack({ name: `b10-retire-journal-${retireMode}`, callTimeoutMs: 2000 })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: sid, messages: [user('q1')] })
  const originalUpdateJournal = stack.store.updateJournal.bind(stack.store)
  let enteredResolve
  const entered = new Promise(resolve => { enteredResolve = resolve })
  let release
  const gate = new Promise(resolve => { release = resolve })
  let armed = true
  stack.store.updateJournal = async input => {
    const ack = await originalUpdateJournal(input)
    if (armed && input.journal?.add?.purpose === 'retire' && input.journal.add.sessionId === sid) {
      armed = false
      enteredResolve()
      await gate
    }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const pending = drive(adapter, {
    sessionId: sid, system: 'replace-for-retire-journal',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  await entered
  if (retireMode === 'aba') {
    stack.env.scopeName = 'Other'; stack.env.sectionEpoch = 1
    stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 2
  } else {
    stack.env.scopeName = ''; stack.env.sectionEpoch = 1
  }
  release()
  const result = await pending
  const reason = retireMode === 'aba' ? 'scope_changed' : 'display_disabled'
  const placement = placementOf(stack.store, sid)
  const binding = stack.store.getBindings()[sid]
  const movesAfterSecond = movesOf(server)
  if (retireMode === 'off') { stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 2 }
  server.enqueueTurn({ kind: 'complete', text: 'a3' })
  const hot = await drive(adapter, {
    sessionId: sid, system: 'replace-for-retire-journal',
    messages: [user('q1'), assistant('a1'), user('q2'), assistant('a2'), user('q3')],
  })
  const hotPlacement = placementOf(stack.store, sid)
  const hotMoves = movesOf(server).slice(movesAfterSecond.length)
  const reloaded = await makeStack({ name: `b10-retire-journal-${retireMode}-reloaded`, filePath: stack.filePath, server })
  const persisted = placementOf(reloaded.store, sid)
  const coldAdapter = reloaded.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a4' })
  const cold = await drive(coldAdapter, {
    sessionId: sid, system: 'replace-for-retire-journal',
    messages: [user('q1'), assistant('a1'), user('q2'), assistant('a2'), user('q3'), assistant('a3'), user('q4')],
  })
  const coldPlacement = placementOf(reloaded.store, sid)
  const coldMoves = movesOf(server).slice(movesAfterSecond.length + hotMoves.length)
  check(result.finish?.kind === 'stop' && result.text === 'a2' && movesAfterSecond.length === 4
    && movesAfterSecond.filter(move => move.threadId === 'thread-1' && move.sectionId === 'sec-hist').length === 1
    && placement?.status === 'suspended' && placement.suspendedReason === reason
    && placement.generation === 2 && placement.target.threadId === 'thread-2' && placement.target.lastTurnId === 'turn-2'
    && placement.confirmedCurrent?.threadId === 'thread-2'
    && placement.pendingPromotion === null && placement.pendingRetirements.length === 0
    && placement.unresolved.some(issue => issue.threadId === 'thread-1' && issue.generation === 1 && issue.reason === reason)
    && placement.unresolved.some(issue => issue.threadId === undefined && issue.reason === reason)
    && binding?.threadId === 'thread-2' && binding?.lastTurnId === 'turn-2'
    && stack.store.getInFlight().length === 0,
  `B10 retire journal ${retireMode} persists suspended ${reason}, keeps B binding/confirmed and sends no retirement`, JSON.stringify({ result, placement, binding, movesAfterSecond, inflight: stack.store.getInFlight() }))
  check(hot.finish?.kind === 'stop' && hot.text === 'a3' && hotMoves.length === 0
    && hotPlacement?.status === 'suspended' && hotPlacement.pendingRetirements.length === 0
    && hotPlacement.target.threadId === 'thread-2' && hotPlacement.target.lastTurnId === 'turn-3',
  `B10 retire journal ${retireMode} hot next turn sends no old retirement and reuses B`, JSON.stringify({ hot, hotPlacement, hotMoves }))
  check(persisted?.status === 'suspended' && persisted.pendingRetirements.length === 0
    && cold.finish?.kind === 'stop' && cold.text === 'a4' && coldMoves.length === 0
    && coldPlacement?.status === 'suspended' && coldPlacement.target.threadId === 'thread-2'
    && coldPlacement.target.lastTurnId === 'turn-4',
  `B10 retire journal ${retireMode} cold reload sends no old retirement and reuses B`, JSON.stringify({ cold, persisted, coldPlacement, coldMoves }))
}

for (const retireMode of ['aba', 'off']) {
  const sid = `s-b10-sent-retire-${retireMode}`
  const stack = await makeStack({ name: `b10-sent-retire-${retireMode}`, callTimeoutMs: 2000 })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: sid, messages: [user('q1')] })
  server.movePlans.push({ kind: 'normal' }, { kind: 'normal' }, { kind: 'hold' })
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const pending = drive(adapter, {
    sessionId: sid, system: 'replace-for-sent-retire',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  await waitFor(() => server.heldMutations.length === 1
    && stack.store.getInFlight().some(op => op.purpose === 'retire'), 'sent retirement held')
  if (retireMode === 'aba') {
    stack.env.scopeName = 'Other'; stack.env.sectionEpoch = 1
    stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 2
  } else {
    stack.env.scopeName = ''; stack.env.sectionEpoch = 1
  }
  const held = server.heldMutations[0]
  held.apply(); held.resolveSuccess()
  const result = await pending
  const reason = retireMode === 'aba' ? 'scope_changed' : 'display_disabled'
  const placement = placementOf(stack.store, sid)
  const moves = movesOf(server)
  const movesBeforeNext = moves.length
  if (retireMode === 'off') { stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 2 }
  server.enqueueTurn({ kind: 'complete', text: 'a3' })
  const hot = await drive(adapter, {
    sessionId: sid, system: 'replace-for-sent-retire',
    messages: [user('q1'), assistant('a1'), user('q2'), assistant('a2'), user('q3')],
  })
  const hotPlacement = placementOf(stack.store, sid)
  const hotMoves = movesOf(server).slice(movesBeforeNext)
  const reloaded = await makeStack({ name: `b10-sent-retire-${retireMode}-reloaded`, filePath: stack.filePath, server })
  const persisted = placementOf(reloaded.store, sid)
  check(result.finish?.kind === 'stop' && result.text === 'a2' && moves.length === 5
    && moves[4].threadId === 'thread-1' && moves[4].sectionId === 'sec-hist'
    && placement?.status === 'suspended' && placement.suspendedReason === reason
    && placement.generation === 2 && placement.confirmedCurrent?.threadId === 'thread-2'
    && placement.pendingPromotion === null && placement.pendingRetirements.length === 0
    && placement.unresolved.some(issue => issue.threadId === 'thread-1' && issue.generation === 1 && issue.reason === reason)
    && placement.unresolved.some(issue => issue.threadId === undefined && issue.reason === reason)
    && !placement.unresolved.some(issue => issue.reason === 'retirement_uncertain')
    && stack.store.getInFlight().length === 0
    && persisted?.status === 'suspended' && persisted.suspendedReason === reason
    && persisted.pendingRetirements.length === 0,
  `B10 sent retire ${retireMode} keeps actual move/readback but persists suspended ${reason}, no active/clean state`, JSON.stringify({ result, placement, moves, persisted, inflight: stack.store.getInFlight() }))
  check(hot.finish?.kind === 'stop' && hot.text === 'a3' && hotMoves.length === 0
    && hotPlacement?.status === 'suspended' && hotPlacement.pendingRetirements.length === 0
    && hotPlacement.target.threadId === 'thread-2' && hotPlacement.target.lastTurnId === 'turn-3',
  `B10 sent retire ${retireMode} next turn sends no duplicate retirement and stays suspended`, JSON.stringify({ hot, hotPlacement, hotMoves }))
}

for (const ackMode of ['aba', 'off']) {
  const sid = `s-b10-retire-ack-${ackMode}`
  const stack = await makeStack({ name: `b10-retire-ack-${ackMode}`, callTimeoutMs: 2000 })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: sid, messages: [user('q1')] })
  const originalUpdate = stack.store.updatePlacement.bind(stack.store)
  let enteredResolve
  const entered = new Promise(resolve => { enteredResolve = resolve })
  let release
  const gate = new Promise(resolve => { release = resolve })
  let armed = true
  stack.store.updatePlacement = async input => {
    const ack = await originalUpdate(input)
    if (armed && input.sessionId === sid && input.journal?.removeExpected?.purpose === 'retire') {
      armed = false
      enteredResolve()
      await gate
    }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const pending = drive(adapter, {
    sessionId: sid, system: 'replace-for-retire-ack',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  await entered
  if (ackMode === 'aba') {
    stack.env.scopeName = 'Other'; stack.env.sectionEpoch = 1
    stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 2
  } else {
    stack.env.scopeName = ''; stack.env.sectionEpoch = 1
  }
  release()
  const result = await pending
  const reason = ackMode === 'aba' ? 'scope_changed' : 'display_disabled'
  const placement = placementOf(stack.store, sid)
  const moves = movesOf(server)
  const persistedRaw = JSON.parse((await import('node:fs')).readFileSync(stack.filePath, 'utf8')).placement.sessions[sid]
  check(result.finish?.kind === 'stop' && result.text === 'a2' && moves.length === 5
    && placement?.status === 'suspended' && placement.suspendedReason === reason
    && placement.confirmedCurrent?.threadId === 'thread-2'
    && placement.pendingPromotion === null && placement.pendingRetirements.length === 0
    && placement.unresolved.some(issue => issue.threadId === 'thread-1' && issue.generation === 1 && issue.reason === reason)
    && persistedRaw?.status === 'suspended' && persistedRaw.suspendedReason === reason
    && persistedRaw.pendingRetirements.length === 0 && stack.store.getInFlight().length === 0
    && stack.store.getPlacementStatus() === 'valid',
  `B10 retire ACK-window ${ackMode} compensates durable active removal to suspended ${reason} without losing actual move`, JSON.stringify({ result, placement, moves, persistedRaw, inflight: stack.store.getInFlight() }))
}

{
  const sid = 's-b10-t2-ack-aba'
  const stack = await makeStack({ name: 'b10-t2-ack-aba', callTimeoutMs: 2000 })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  const originalUpdate = stack.store.updatePlacement.bind(stack.store)
  let enteredResolve
  const entered = new Promise(resolve => { enteredResolve = resolve })
  let release
  const gate = new Promise(resolve => { release = resolve })
  let armed = true
  stack.store.updatePlacement = async input => {
    const ack = await originalUpdate(input)
    if (armed && input.sessionId === sid
      && input.placement?.confirmedCurrent?.threadId === 'thread-1'
      && input.journal?.removeToken !== undefined) {
      armed = false
      enteredResolve()
      await gate
    }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const pending = drive(adapter, { sessionId: sid, messages: [user('q1')] })
  await entered
  stack.env.scopeName = 'Other'; stack.env.sectionEpoch = 1
  stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 2
  release()
  const result = await pending
  const placement = placementOf(stack.store, sid)
  const persisted = JSON.parse((await import('node:fs')).readFileSync(stack.filePath, 'utf8')).placement.sessions[sid]
  const serverGen = stack.coordinator.serverGeneration(server)
  check(result.finish?.kind === 'stop' && result.text === 'a1' && movesOf(server).length === 2
    && placement?.status === 'suspended' && placement.suspendedReason === 'scope_changed'
    && placement.confirmedCurrent === null && placement.pendingPromotion === null
    && placement.pendingRetirements.length === 0
    && persisted?.status === 'suspended' && persisted.suspendedReason === 'scope_changed'
    && persisted.confirmedCurrent === null && stack.store.getInFlight().length === 0
    && !stack.coordinator.isClean(serverGen, sid, 1, 'thread-1', 'turn-1'),
  'B10 T2 ACK-window ABA keeps sent move/readback/token cleanup but suspends scope_changed with confirmedCurrent cleared and no clean', JSON.stringify({ result, placement, persisted, moves: movesOf(server) }))
}

{
  const sid = 's-b10-cas-newer-promote'
  const stack = await makeStack({ name: 'b10-cas-newer-promote' })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  const originalUpdateJournal = stack.store.updateJournal.bind(stack.store)
  let enteredResolve
  const entered = new Promise(resolve => { enteredResolve = resolve })
  let release
  const gate = new Promise(resolve => { release = resolve })
  let armed = true
  let newerSaved = false
  stack.store.updateJournal = async input => {
    const ack = await originalUpdateJournal(input)
    if (armed && input.journal?.add?.purpose === 'promote' && input.journal.add.sessionId === sid) {
      armed = false
      const external = new BindingStore({ filePath: stack.filePath })
      await external.load()
      const cur = external.getPlacement(sid)
      const oldBinding = external.getBindings()[sid]
      const next = JSON.parse(JSON.stringify(cur))
      next.revision = cur.revision + 1
      next.target.lastTurnId = 'turn-later'
      const newerBinding = { ...oldBinding, lastTurnId: 'turn-later', lastUsed: oldBinding.lastUsed + 1 }
      const saved = await external.commitBinding({
        sessionId: sid, binding: newerBinding, placement: next,
        expectedPlacement: { revision: cur.revision, generation: cur.generation },
      })
      await external.flush()
      external.close?.()
      if (saved.ok !== true) throw new Error(`external newer promote state failed: ${saved.code}`)
      newerSaved = true
      enteredResolve()
      await gate
    }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const pending = drive(adapter, { sessionId: sid, messages: [user('q1')] })
  await entered
  stack.env.scopeName = 'Other'; stack.env.sectionEpoch = 1
  stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 2
  release()
  const result = await pending
  const readBack = new BindingStore({ filePath: stack.filePath })
  await readBack.load()
  const persisted = placementOf(readBack, sid)
  const persistedBinding = readBack.getBindings()[sid]
  readBack.close?.()
  check(result.finish?.kind === 'stop' && result.text === 'a1' && newerSaved
    && persisted?.status === 'active' && persisted.revision === 2
    && persisted.target.threadId === 'thread-1' && persisted.target.lastTurnId === 'turn-later'
    && persisted.pendingPromotion?.threadId === 'thread-1'
    && persistedBinding?.lastTurnId === 'turn-later',
  'B10 old revoked promotion CAS failure preserves newer generation/revision/target/binding and its pending state', JSON.stringify({ result, persisted, persistedBinding }))
}

{
  const sid = 's-b10-cas-newer-retire-ack'
  const stack = await makeStack({ name: 'b10-cas-newer-retire-ack', callTimeoutMs: 2000 })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: sid, messages: [user('q1')] })
  const originalUpdate = stack.store.updatePlacement.bind(stack.store)
  let enteredResolve
  const entered = new Promise(resolve => { enteredResolve = resolve })
  let release
  const gate = new Promise(resolve => { release = resolve })
  let armed = true
  let newerSaved = false
  stack.store.updatePlacement = async input => {
    const ack = await originalUpdate(input)
    if (armed && input.sessionId === sid && input.journal?.removeExpected?.purpose === 'retire') {
      armed = false
      const external = new BindingStore({ filePath: stack.filePath })
      await external.load()
      const cur = external.getPlacement(sid)
      const oldBinding = external.getBindings()[sid]
      const next = JSON.parse(JSON.stringify(cur))
      next.revision = cur.revision + 1
      next.target.lastTurnId = 'turn-later'
      next.confirmedCurrent = null
      const newerBinding = { ...oldBinding, lastTurnId: 'turn-later', lastUsed: oldBinding.lastUsed + 1 }
      const saved = await external.commitBinding({
        sessionId: sid, binding: newerBinding, placement: next,
        expectedPlacement: { revision: cur.revision, generation: cur.generation },
      })
      await external.flush()
      external.close?.()
      if (saved.ok !== true) throw new Error(`external newer retire state failed: ${saved.code}`)
      newerSaved = true
      enteredResolve()
      await gate
    }
    return ack
  }
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const pending = drive(adapter, {
    sessionId: sid, system: 'replace-for-cas-retire-ack',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  await entered
  stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 1
  stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 2
  release()
  const result = await pending
  const readBack = new BindingStore({ filePath: stack.filePath })
  await readBack.load()
  const persisted = placementOf(readBack, sid)
  const persistedBinding = readBack.getBindings()[sid]
  readBack.close?.()
  check(result.finish?.kind === 'stop' && result.text === 'a2' && newerSaved
    && persisted?.status === 'active' && persisted.revision === 6
    && persisted.target.generation === 2 && persisted.target.threadId === 'thread-2'
    && persisted.target.lastTurnId === 'turn-later'
    && persisted.pendingRetirements.length === 0 && persisted.confirmedCurrent === null
    && persistedBinding?.threadId === 'thread-2' && persistedBinding?.lastTurnId === 'turn-later',
  'B10 late retirement compensation CAS failure preserves newer generation/revision/target/binding', JSON.stringify({ result, persisted, persistedBinding }))
}

{
  const sid = 's-b10-promote-timeout-late'
  const stack = await makeStack({ name: 'b10-promote-timeout-late', callTimeoutMs: 60, reconcileBudgetMs: 1200 })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.movePlans.push({ kind: 'normal' }, { kind: 'hold' })
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  const pending = drive(adapter, { sessionId: sid, messages: [user('q1')] })
  await waitFor(() => server.heldMutations.length === 1
    && stack.store.getInFlight().some(op => op.purpose === 'promote'), 'timeout promotion held')
  stack.env.scopeName = 'Other'; stack.env.sectionEpoch = 1
  stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 2
  const result = await pending
  const afterTimeout = placementOf(stack.store, sid)
  const tokenAfterTimeout = stack.store.getInFlight()
  const cleanAfterTimeout = stack.coordinator.isClean(
    stack.coordinator.serverGeneration(server), sid, 1, 'thread-1', 'turn-1',
  )
  check(result.finish?.kind === 'stop' && result.text === 'a1'
    && afterTimeout?.status === 'suspended' && afterTimeout.suspendedReason === 'scope_changed'
    && afterTimeout.pendingPromotion === null && afterTimeout.confirmedCurrent === null
    && tokenAfterTimeout.length === 1 && tokenAfterTimeout[0].purpose === 'promote'
    && cleanAfterTimeout === false,
  'B10 timeout-pending promotion revocation suspends immediately, clears pending while retaining original journal token and grants no clean', JSON.stringify({ result, afterTimeout, tokenAfterTimeout, cleanAfterTimeout }))
  const held = server.heldMutations[0]
  held.apply(); held.resolveSuccess()
  await sleep(20)
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const hot = await drive(adapter, {
    sessionId: sid, messages: [user('q1'), assistant('a1'), user('q2')],
  })
  const afterHot = placementOf(stack.store, sid)
  const moves = movesOf(server)
  check(hot.finish?.kind === 'stop' && hot.text === 'a2' && moves.length === 2
    && moves[1].threadId === 'thread-1' && moves[1].sectionId === 'sec-dsh'
    && afterHot?.status === 'suspended' && afterHot.pendingPromotion === null
    && afterHot.target.threadId === 'thread-1' && afterHot.target.lastTurnId === 'turn-2'
    && stack.store.getInFlight().length === 0,
  'B10 late terminal after revoked timeout promotion only cleans original token, no resend/active, binding reused', JSON.stringify({ hot, afterHot, moves, inflight: stack.store.getInFlight() }))
}

{
  const sid = 's-b10-retire-timeout-late'
  const stack = await makeStack({ name: 'b10-retire-timeout-late', callTimeoutMs: 60, reconcileBudgetMs: 1200 })
  const server = stack.env.current
  const adapter = stack.makeAdapter()
  server.enqueueTurn({ kind: 'complete', text: 'a1' })
  await drive(adapter, { sessionId: sid, messages: [user('q1')] })
  server.movePlans.push({ kind: 'normal' }, { kind: 'normal' }, { kind: 'hold' })
  server.enqueueTurn({ kind: 'complete', text: 'a2' })
  const pending = drive(adapter, {
    sessionId: sid, system: 'replace-for-retire-timeout',
    messages: [user('q1'), assistant('a1'), user('q2')],
  })
  await waitFor(() => server.heldMutations.length === 1
    && stack.store.getInFlight().some(op => op.purpose === 'retire'), 'timeout retirement held')
  stack.env.scopeName = 'Other'; stack.env.sectionEpoch = 1
  stack.env.scopeName = 'DSH'; stack.env.sectionEpoch = 2
  const result = await pending
  const afterTimeout = placementOf(stack.store, sid)
  const tokenAfterTimeout = stack.store.getInFlight()
  check(result.finish?.kind === 'stop' && result.text === 'a2'
    && afterTimeout?.status === 'suspended' && afterTimeout.suspendedReason === 'scope_changed'
    && afterTimeout.pendingRetirements.length === 0
    && tokenAfterTimeout.length === 1 && tokenAfterTimeout[0].purpose === 'retire',
  'B10 timeout-pending retirement revocation suspends immediately, clears pending and retains original journal token', JSON.stringify({ result, afterTimeout, tokenAfterTimeout }))
  const held = server.heldMutations[0]
  held.apply(); held.resolveSuccess()
  await sleep(20)
  server.enqueueTurn({ kind: 'complete', text: 'a3' })
  const hot = await drive(adapter, {
    sessionId: sid, system: 'replace-for-retire-timeout',
    messages: [user('q1'), assistant('a1'), user('q2'), assistant('a2'), user('q3')],
  })
  const afterHot = placementOf(stack.store, sid)
  const moves = movesOf(server)
  check(hot.finish?.kind === 'stop' && hot.text === 'a3' && moves.length === 5
    && moves[4].threadId === 'thread-1' && moves[4].sectionId === 'sec-hist'
    && afterHot?.status === 'suspended' && afterHot.pendingRetirements.length === 0
    && afterHot.target.threadId === 'thread-2' && afterHot.target.lastTurnId === 'turn-3'
    && stack.store.getInFlight().length === 0,
  'B10 late terminal after revoked timeout retirement only cleans original token, no resend/active, binding reused', JSON.stringify({ hot, afterHot, moves, inflight: stack.store.getInFlight() }))
}

check(finishViolations.length === 0,
  'global single-finish invariant: every successful drive emitted exactly one finish chunk and no drive emitted multiple',
  JSON.stringify(finishViolations))
check(globalPolicyViolations.length === 0,
  'global policy: zero delete/archive and every thread/list uses one exact ID with archived:false',
  JSON.stringify(globalPolicyViolations))

rmSync(dir, { recursive: true, force: true })
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
