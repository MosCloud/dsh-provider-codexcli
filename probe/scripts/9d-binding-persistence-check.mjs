#!/usr/bin/env node
// v2 binding persistence and canonical frontier checks.
//
// Covers the contract in docs/DECISIONS-round2.md D2: canonical history digest,
// fallback pre-assistant frontier + lastAnswerDigest, success-only commit,
// latest-turn restore verification, v1 rejection, cumulative persistence across
// recycle, and the field-complete export→save→load→import round trip.
//
// Run: node probe/scripts/9d-binding-persistence-check.mjs
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lstat as fsLstat, mkdir as fsMkdir, open as fsOpen, readFile as fsReadFile, rename as fsRename, rm as fsRm, writeFile as fsWriteFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { BindingStore } from '../../lib/binding-store.js'
import { SessionCoordinator } from '../../lib/session-coordinator.js'
import { PlacementManager } from '../../lib/placement-manager.js'
import { isPlacementSession } from '../../lib/placement.js'
import {
  FORMAT_VERSION, assistantDigest, historyDigest, isPersistedBinding, projectedHistoryDigest,
  loadBindings, mergeBindings, messageDigest, saveBindings,
} from '../../lib/bindings.js'
import {
  PROJECTION_POLICY_VERSION, ROUTE_CAPABILITIES, turnEnvironmentPreface,
} from '../../lib/request-projection.js'
import { validateNotification, validateRequest, validateResponse } from '../../scripts/lib/codex-schema.mjs'
import { threadResumeResponse, threadStartResponse } from '../../scripts/lib/codex-fixtures.mjs'

const TEMP_ROOT = mkdtempSync(join(tmpdir(), 'v024-9d-binding-'))
let testRootCleaned = false
const cleanupTestRoot = () => {
  if (testRootCleaned) return
  testRootCleaned = true
  try { rmSync(TEMP_ROOT, { recursive: true, force: true }) } catch { /* own root only; best effort during exit */ }
}
process.on('exit', cleanupTestRoot)
process.on('SIGINT', () => { cleanupTestRoot(); process.exit(130) })
process.on('SIGTERM', () => { cleanupTestRoot(); process.exit(143) })
process.on('uncaughtException', error => { cleanupTestRoot(); console.error(error); process.exit(1) })
process.on('unhandledRejection', error => { cleanupTestRoot(); console.error(error); process.exit(1) })
if (process.env.V024_9D_PRINT_ROOT === '1') console.log(`V024_9D_ROOT=${TEMP_ROOT}`)
const testHoldMs = Number(process.env.V024_9D_HOLD_MS ?? 0)
if (Number.isFinite(testHoldMs) && testHoldMs > 0) await new Promise(resolve => setTimeout(resolve, testHoldMs))
const FILE = join(TEMP_ROOT, 'codexcli-bindings-check.json')
process.env.DSH_CODEXCLI_BINDINGS = FILE
rmSync(FILE, { force: true })

let failures = 0
const finishViolations = []
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}

function makeServer({
  resumeFails = false, latestTurn = null, turnsListFails = false,
  turnStart = 0, reply = 'ok',
} = {}) {
  let seq = 0
  let turnSeq = turnStart
  const calls = []
  const threads = new Map()
  const sections = []
  let sectionSeq = 0
  const listeners = []
  const emit = (method, params) => { for (const listener of listeners) listener(method, params) }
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
    userAgent: 'stub/0.0.0',
    calls,
    threads,
    sections,
    failTurns: 0,
    rejectTurns: 0,
    holdTurnForAbort: false,
    reply,
    latestByThread: new Map(),
    holdSectionMove: false,
    releaseSectionMove: null,
    latest: latestTurn,
    turnsListFails,
    resumeFails,
    onNotification(handler) {
      const checked = (method, params) => {
        const invalid = validateNotification(method, params)
        if (invalid.length > 0) {
          failures += 1
          console.log(`FAIL  schema-invalid notification ${method}: ${invalid.join('; ')}`)
        }
        handler(method, params)
      }
      listeners.push(checked)
      return () => { const at = listeners.indexOf(checked); if (at >= 0) listeners.splice(at, 1) }
    },
    async request(method, params) {
      calls.push({ method, params })
      const invalid = validateRequest(method, params)
      if (invalid.length > 0) {
        failures += 1
        console.log(`FAIL  schema-invalid request ${method}: ${invalid.join('; ')}`)
      }
      if (method === 'thread/start') {
        seq += 1
        const id = `thread-${seq}`
        threads.set(id, {
          id, cwd: params.cwd ?? '/tmp', ephemeral: params.ephemeral === true, section: null,
        })
        return checkedResponse(method, threadStartResponse(id, {
          cwd: params.cwd ?? '/tmp', ephemeral: params.ephemeral === true,
        }))
      }
      if (method === 'thread/resume') {
        if (server.resumeFails) throw new Error(`thread not found: ${params.threadId}`)
        const thread = threads.get(params.threadId)
        return checkedResponse(method, threadResumeResponse(params.threadId, {
          cwd: thread?.cwd ?? '/tmp', ephemeral: thread?.ephemeral ?? false,
        }))
      }
      if (method === 'thread/turns/list') {
        if (server.turnsListFails) throw new Error('turns list unavailable')
        const latest = server.latestByThread.get(params.threadId) ?? server.latest
        const data = latest === null || latest === undefined ? [] : [{
          id: latest.id, status: latest.status, items: [],
        }]
        return checkedResponse(method, { data })
      }
      if (method === 'thread/list') {
        let rows = [...threads.values()]
        if (Array.isArray(params.includedThreadIds)) {
          const wanted = new Set(params.includedThreadIds)
          rows = rows.filter(thread => wanted.has(thread.id))
        }
        if (Object.hasOwn(params, 'sectionId')) {
          rows = rows.filter(thread => (thread.section?.id ?? null) === params.sectionId)
        }
        const limit = params.limit ?? rows.length
        return checkedResponse(method, {
          data: rows.slice(0, limit).map(thread => {
            const base = threadStartResponse(thread.id, {
              cwd: thread.cwd, ephemeral: thread.ephemeral,
            }).thread
            return {
              ...base,
              section: thread.section === null ? null : { id: thread.section.id, name: thread.section.name },
              sectionEnteredAt: null,
            }
          }),
          nextCursor: null,
          backwardsCursor: null,
        })
      }
      if (method === 'thread/delete') return checkedResponse(method, {})
      if (method === 'threadSection/list') {
        return checkedResponse(method, {
          data: sections.map(section => ({ ...section })),
          nextCursor: null,
        })
      }
      if (method === 'threadSection/create') {
        sectionSeq += 1
        const section = { id: `section-${sectionSeq}`, name: params.name, appearance: null }
        sections.push(section)
        return checkedResponse(method, { section: { ...section } })
      }
      if (method === 'thread/section/move') {
        if (server.holdSectionMove) {
          server.holdSectionMove = false
          await new Promise(resolve => { server.releaseSectionMove = resolve })
        }
        const thread = threads.get(params.threadId)
        if (thread !== undefined) {
          thread.section = sections.find(section => section.id === params.sectionId) ?? null
        }
        return checkedResponse(method, {})
      }
      if (method === 'turn/interrupt') {
        if (server.holdTurnForAbort) {
          server.holdTurnForAbort = false
          const id = params.turnId
          server.latest = { id, status: 'interrupted' }
          setTimeout(() => {
            emit('turn/completed', { threadId: params.threadId, turn: { id, status: 'interrupted', items: [] } })
          }, 0)
        }
        return checkedResponse(method, {})
      }
      if (method === 'turn/start') {
        if (server.rejectTurns > 0) {
          server.rejectTurns -= 1
          throw new Error('turn rejected by the child')
        }
        turnSeq += 1
        const turnId = `turn-${turnSeq}`
        const result = { turn: { id: turnId, status: 'inProgress', items: [] } }
        const failing = server.failTurns > 0
        if (failing) server.failTurns -= 1
        if (!server.holdTurnForAbort) {
          setTimeout(() => {
            emit('item/agentMessage/delta', {
              threadId: params.threadId, turnId, itemId: 'item-1', delta: failing ? 'partial' : server.reply,
            })
            server.latest = { id: turnId, status: failing ? 'failed' : 'completed' }
            server.latestByThread.set(params.threadId, { id: turnId, status: failing ? 'failed' : 'completed' })
            emit('turn/completed', {
              threadId: params.threadId,
              turn: failing
                ? { id: turnId, status: 'failed', error: { message: 'upstream' }, items: [] }
                : { id: turnId, status: 'completed', items: [] },
            })
          }, 0)
        } else {
          setTimeout(() => {
            emit('item/agentMessage/delta', {
              threadId: params.threadId, turnId, itemId: 'item-1', delta: 'partial',
            })
          }, 0)
        }
        return checkedResponse(method, result)
      }
      return {}
    },
    requestDetached(method, params) {
      calls.push({ method, params })
      const invalid = validateRequest(method, params)
      if (invalid.length > 0) {
        failures += 1
        console.log(`FAIL  schema-invalid request ${method}: ${invalid.join('; ')}`)
      }
      const response = value => Promise.resolve({ kind: 'response', value: checkedResponse(method, value) })
      const unfinishedTermination = new Promise(() => {})
      if (method === 'threadSection/list') {
        return {
          state: 'sent',
          terminal: response({ data: sections.map(section => ({ ...section })), nextCursor: null }),
          serverTerminated: unfinishedTermination,
        }
      }
      if (method === 'threadSection/create') {
        sectionSeq += 1
        const section = { id: `section-${sectionSeq}`, name: params.name, appearance: null }
        sections.push(section)
        return {
          state: 'sent',
          terminal: response({ section: { ...section } }),
          serverTerminated: unfinishedTermination,
        }
      }
      if (method === 'thread/section/move') {
        const apply = () => {
          const thread = threads.get(params.threadId)
          if (thread !== undefined) {
            thread.section = sections.find(section => section.id === params.sectionId) ?? null
          }
          return checkedResponse(method, {})
        }
        if (server.holdSectionMove) {
          server.holdSectionMove = false
          const terminal = new Promise((resolve) => {
            server.releaseSectionMove = () => { resolve({ kind: 'response', value: apply() }) }
          })
          return { state: 'sent', terminal, serverTerminated: unfinishedTermination }
        }
        return { state: 'sent', terminal: response(apply()), serverTerminated: unfinishedTermination }
      }
      return { state: 'not_sent' }
    },
  }
  return server
}

function makeAdapter(server, {
  idleRecycleMs = 600_000, maxThreads = 64, threadSection = '', extraRuntime = {},
} = {}) {
  return new CodexChatAdapter(
    { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
    () => server,
    {},
    {
      cwd: () => '/tmp',
      idleRecycleMs: () => idleRecycleMs,
      maxThreads: () => maxThreads,
      enabledModels: () => [],
      sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }),
      threadSection: () => threadSection,
      ensureServer: async () => server,
      serverStopNotice: () => undefined,
      ...extraRuntime,
    },
    30_000,
    { warn: () => {}, debug: () => {} },
  )
}

const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
const assistant = (text = 'ok') => ({ role: 'assistant', content: [{ type: 'text', text }] })
const system = text => ({ role: 'system', content: [{ type: 'text', text }] })
const turn = async (adapter, messages, sessionId, options = {}) => {
  let reason
  let finishCount = 0
  for await (const chunk of adapter.stream({
    model: 'gpt-6.3-astra', messages, sessionId, ...options,
  })) {
    if (chunk.type === 'finish') {
      reason = chunk.reason
      finishCount += 1
    }
  }
  if (finishCount !== 1) {
    finishViolations.push({ sessionId, finishCount, reason })
  }
  return reason?.kind
}
const methodCalls = (server, method) => server.calls.filter(call => call.method === method)
const inputOf = call => call.params?.input?.[0]?.text ?? ''
const isSha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const ENV = body => `${turnEnvironmentPreface({ mode: 'read-only', cwd: '/tmp' })}\n\n${body}`
const BASE = text => text === undefined ? ROUTE_CAPABILITIES : `${text}\n\n${ROUTE_CAPABILITIES}`
const digestMessage = message => ({
  role: message.role,
  text: message.content.filter(block => block.type === 'text').map(block => block.text).join('\n'),
  ...message.role === 'tool' ? { toolCallId: message.toolCallId, isError: message.isError === true } : {},
})
const digestWith = (systemText, messages) => projectedHistoryDigest(
  BASE(systemText), messages.map(digestMessage), PROJECTION_POLICY_VERSION,
)
const MANAGED_FILE = join(TEMP_ROOT, 'codexcli-binding-lifecycle-check.json')

async function makeManagedAdapter(server, { file = MANAGED_FILE, scope = 'DSH', reset = false, io } = {}) {
  if (reset) rmSync(file, { force: true })
  const store = new BindingStore({ filePath: file, timeoutMs: 500, ...(io === undefined ? {} : { io }) })
  const loaded = await store.load()
  if (!loaded.storeReadable) throw new Error('managed probe store unreadable')
  const coordinator = new SessionCoordinator(store)
  const warnings = []
  const manager = new PlacementManager({
    store, coordinator, logger: { warn: message => warnings.push(message), debug: () => {} },
    scopeName: () => scope, callTimeoutMs: 250, reconcileBudgetMs: 800,
  })
  const adapter = makeAdapter(server, {
    idleRecycleMs: 600_000,
    threadSection: scope,
    extraRuntime: {
      sessionCoordinator: coordinator,
      placementManager: manager,
      bindingsReady: async () => {},
    },
  })
  adapter.importBindings(store.getBindings())
  return { adapter, store, loaded, coordinator, manager, warnings }
}

// --- 0. canonical history encoder properties -------------------------------------
{
  const base = { system: 'base', messages: [system('lead'), user('hello'), assistant('ok')] }
  const h = historyDigest(base)
  check(isSha(h), 'history digest is lowercase SHA-256 hex', h)
  check(historyDigest({ ...base, system: 'other' }) !== h && historyDigest({ ...base, messages: [system('other'), user('hello'), assistant('ok')] }) !== h,
    'folded system/base instructions are part of the digest')
  check(historyDigest({ ...base, messages: [system('lead'), assistant('ok'), user('hello')] }) !== h,
    'message role/order changes the digest')
  check(historyDigest({ ...base, messages: [system('lead'), user('hello '), assistant('ok')] }) !== h,
    'user content changes the digest')
  check(historyDigest({ ...base, messages: [system('lead'), user('hello'), assistant('changed')] }) !== h,
    'assistant content changes the digest')
  check(historyDigest({ ...base, messages: [system('lead'), user('hello'), { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }] }) === h,
    'equivalent content blocks without ids/sources/replay metadata hash identically')
  const withMetadata = {
    system: 'base',
    messages: [
      { ...system('lead'), id: 'id-1', source: { kind: 'system-prompt' }, timestamp: 1 },
      { ...user('hello'), id: 'id-2', source: { kind: 'user' } },
      { ...assistant('ok'), id: 'id-3', source: { kind: 'model', provider: 'x', model: 'y' }, replayState: { z: 1 } },
    ],
  }
  check(historyDigest(withMetadata) === h, 'message ids, sources, timestamps and replay metadata are excluded')
  check(assistantDigest('ok') === messageDigest({ role: 'assistant', content: [{ type: 'text', text: 'ok' }] }),
    'lastAnswerDigest is the digest of role + complete assistant content')
  check(assistantDigest('ok') !== assistantDigest('no'), 'different assistant text changes lastAnswerDigest')
  const nestedA = {
    messages: [user('with file'), {
      role: 'user',
      content: [{ type: 'image', attachment: { id: 'img', meta: { width: 10, height: 20 } } }],
    }, assistant('ok')],
  }
  const nestedB = {
    messages: [user('with file'), {
      role: 'user',
      content: [{ type: 'image', attachment: { id: 'img', meta: { height: 20, width: 10 } } }],
    }, assistant('ok')],
  }
  check(historyDigest(nestedA) === historyDigest(nestedB),
    'recursive object key insertion order does not change the digest')
  check(historyDigest({ ...nestedA, messages: [ ...nestedA.messages.slice(0, 2), assistant('ok ')] }) !== historyDigest(nestedA),
    'nested content differences still change the digest')
}

// --- 1. v1 and malformed records are ignored; first use starts fresh ---------------
{
  writeFileSync(FILE, JSON.stringify({ v: 1, bindings: {
    'session-v1': { threadId: 'old-thread', sentUserMessages: 1, awaitingFirstTurn: false, lastUsed: Date.now() },
  } }))
  const loaded = await loadBindings()
  check(Object.keys(loaded).length === 0, 'v1 records are intentionally ignored')
  writeFileSync(FILE, JSON.stringify({ v: 1, bindings: {
    'session-v1-valid-shape': {
      threadId: 'old-valid-thread', frontierMessageCount: 1,
      frontierDigest: 'a'.repeat(64), lastAnswerDigest: 'b'.repeat(64),
      lastTurnId: 'turn-old-valid', lastUsed: Date.now(),
    },
  } }))
  check(Object.keys(await loadBindings()).length === 0,
    'even a v1 record carrying every v2-shaped field is ignored solely by its version')
  const server = makeServer()
  const adapter = makeAdapter(server)
  adapter.importBindings(loaded)
  await turn(adapter, [user('q1')], 'session-v1')
  check(methodCalls(server, 'thread/resume').length === 0 && methodCalls(server, 'thread/start').length === 1,
    'v1 first use starts a fresh thread instead of resuming the old one')
  check(inputOf(methodCalls(server, 'turn/start')[0]) === ENV('User: q1'),
    'v1 replacement receives the whole transcript')
  check(methodCalls(server, 'thread/delete').length === 0, 'v1 old thread is left alone')
  writeFileSync(FILE, '{ not json')
  check(Object.keys(await loadBindings()).length === 0, 'corrupt file is ignored, not thrown')
  writeFileSync(FILE, JSON.stringify({ v: FORMAT_VERSION, bindings: {
    bad: { threadId: 'x', frontierMessageCount: 1, frontierDigest: 'not-a-digest', lastAnswerDigest: '', lastTurnId: '', lastUsed: Date.now() },
  } }))
  check(Object.keys(await loadBindings()).length === 0, 'malformed v2 fields are rejected on load')
  writeFileSync(FILE, JSON.stringify({ v: FORMAT_VERSION, bindings: {
    old: {
      threadId: 'old', frontierMessageCount: 1, frontierDigest: 'a'.repeat(64),
      lastAnswerDigest: 'b'.repeat(64), lastTurnId: 'turn-old', lastUsed: Date.now() - 30 * 24 * 60 * 60 * 1000,
    },
  } }))
  check(Object.keys(await loadBindings()).slice(0,1).join(',') === 'old', 'idle v2 record older than seven days remains loadable under policy A')
}

// --- 2. multi-user turns, complete round trip, restart and append ------------------
let restartBinding
{
  const server = makeServer()
  const adapter = makeAdapter(server)
  await turn(adapter, [system('be brief'), user('q1'), user('q2')], 'session-persist')
  const exported = adapter.exportBindings()
  const key = exported['session-persist']
  check(isDeepStrictEqual(Object.keys(key ?? {}).sort(), [
    'frontierDigest', 'frontierMessageCount', 'lastAnswerDigest', 'lastTurnId', 'lastUsed', 'threadId',
  ]), 'v2 export has exactly the field-complete shape', JSON.stringify(Object.keys(key ?? {}).sort()))
  check(key?.threadId === 'thread-1' && key?.frontierMessageCount === 2
    && isSha(key?.frontierDigest) && isSha(key?.lastAnswerDigest)
    && key?.lastTurnId === 'turn-1' && typeof key?.lastUsed === 'number',
  'v2 frontier covers the pre-assistant request and answer/turn digests', JSON.stringify(key))
  check(isPersistedBinding(key), 'export type passes the v2 runtime shape check')
  await saveBindings(exported)
  const loaded = await loadBindings()
  check(isDeepStrictEqual(loaded, exported), 'export→save→load is a field-complete round trip')
  const raw = readFileSync(FILE, 'utf8')
  check(!raw.includes('q1') && !raw.includes('be brief'), 'binding file stores derived fingerprints, not transcript plaintext')
  restartBinding = loaded['session-persist']

  // A second process: fresh adapter, same stored record and a matching latest CLI turn.
  const second = makeServer({
    latestTurn: { id: key.lastTurnId, status: 'completed' }, turnStart: 1, reply: 'second',
  })
  const b = makeAdapter(second)
  b.importBindings(loaded)
  check(isDeepStrictEqual(b.exportBindings(), loaded), 'export→save→load→import preserves every field')
  await turn(b, [
    system('be brief'), user('q1'), user('q2'),
    assistant('ok'), user('q3'), user('q4'),
  ], 'session-persist')
  check(methodCalls(second, 'thread/start').length === 0, 'restart does not start another thread')
  check(methodCalls(second, 'thread/resume').length === 1, 'restart resumes the committed thread once')
  check(methodCalls(second, 'thread/turns/list').length === 1
    && isDeepStrictEqual(methodCalls(second, 'thread/turns/list')[0].params, {
      threadId: 'thread-1', limit: 1, sortDirection: 'desc',
    }),
  'restore checks the latest CLI turn with one descending page')
  check(inputOf(methodCalls(second, 'turn/start')[0]) === ENV('q3\n\nq4'),
    'restart appends only the new user messages after the matching assistant')
  const continued = b.exportBindings()['session-persist']
  check(continued?.frontierMessageCount === 5 && continued?.lastTurnId === 'turn-2'
    && continued?.lastAnswerDigest === assistantDigest('second')
    && continued?.lastAnswerDigest !== key.lastAnswerDigest,
  'second turn commits a different turn id and the digest of its own different answer', JSON.stringify(continued))
}

// --- 3. compaction, edited user/assistant, repeated identical text ----------------
{
  const server = makeServer()
  const adapter = makeAdapter(server)
  await turn(adapter, [user('original')], 'session-edit')
  await turn(adapter, [user('edited'), assistant('ok'), user('next')], 'session-edit')
  check(methodCalls(server, 'thread/start').length === 2
    && inputOf(methodCalls(server, 'turn/start')[1]) === ENV('User: edited\n\nAssistant: ok\n\nUser: next'),
  'an edited earlier user message rebuilds from the full transcript')

  const editedAssistant = makeServer()
  const a = makeAdapter(editedAssistant)
  await turn(a, [user('q')], 'session-edited-assistant')
  await turn(a, [user('q'), assistant('tampered'), user('next')], 'session-edited-assistant')
  check(methodCalls(editedAssistant, 'thread/start').length === 2
    && inputOf(methodCalls(editedAssistant, 'turn/start')[1]).includes('Assistant: tampered'),
  'an edited assistant answer fails lastAnswerDigest and rebuilds')

  const changedSystem = makeServer()
  const sys = makeAdapter(changedSystem)
  await turn(sys, [system('one'), user('q')], 'session-system-change')
  await turn(sys, [system('two'), user('q'), assistant('ok'), user('next')], 'session-system-change')
  check(methodCalls(changedSystem, 'thread/start').length === 2
    && methodCalls(changedSystem, 'thread/start')[1].params.baseInstructions === BASE('two')
    && inputOf(methodCalls(changedSystem, 'turn/start')[1]) === ENV('User: q\n\nAssistant: ok\n\nUser: next'),
  'changed system/base instructions fail the frontier digest and rebuild with the new base')

  const optionSystem = makeServer()
  const opts = makeAdapter(optionSystem)
  await turn(opts, [user('q')], 'session-options-system', { system: 'sys-one' })
  const firstSystemBinding = opts.exportBindings()['session-options-system']
  check(firstSystemBinding?.frontierDigest === digestWith('sys-one', [user('q')]),
    'committed frontier digest includes options.system on the first request')
  await turn(opts, [user('q'), assistant('ok'), user('next')], 'session-options-system', { system: 'sys-two' })
  const secondSystemBinding = opts.exportBindings()['session-options-system']
  check(methodCalls(optionSystem, 'thread/start').length === 2
    && methodCalls(optionSystem, 'thread/start')[1].params.baseInstructions === BASE('sys-two')
    && inputOf(methodCalls(optionSystem, 'turn/start')[1]) === ENV('User: q\n\nAssistant: ok\n\nUser: next'),
  'changing options.system alone fails the frontier and rebuilds with the new base instructions')
  check(secondSystemBinding?.frontierDigest === digestWith('sys-two', [user('q'), assistant('ok'), user('next')]),
    'committed frontier digest includes the changed options.system on the rebuilt thread')

  const repeated = makeServer()
  const r = makeAdapter(repeated)
  await turn(r, [user('same')], 'session-repeat')
  await turn(r, [user('same'), assistant('ok'), user('same')], 'session-repeat')
  await turn(r, [user('same'), assistant('ok'), user('same'), assistant('ok'), user('same')], 'session-repeat')
  check(methodCalls(repeated, 'thread/start').length === 1
    && methodCalls(repeated, 'turn/start').length === 3
    && inputOf(methodCalls(repeated, 'turn/start')[2]) === ENV('same'),
  'repeated identical user text with a matching assistant/frontier appends on the same thread')
  await turn(r, [user('same'), assistant('ok'), user('same'), assistant('ok'), user('same'), assistant('ok')], 'session-repeat')
  check(methodCalls(repeated, 'thread/start').length === 2
    && inputOf(methodCalls(repeated, 'turn/start').at(-1)) === ENV('User: same\n\nAssistant: ok\n\nUser: same\n\nAssistant: ok\n\nUser: same\n\nAssistant: ok'),
  'no new user after the same repeated history rebuilds instead of appending')
}

// --- 4. rebuild + several appends + restart ----------------------------------------
{
  const server = makeServer()
  const adapter = makeAdapter(server)
  await turn(adapter, [user('first')], 'session-rebuild')
  await turn(adapter, [user('compacted')], 'session-rebuild')
  await turn(adapter, [user('compacted'), assistant('ok'), user('a')], 'session-rebuild')
  await turn(adapter, [user('compacted'), assistant('ok'), user('a'), assistant('ok'), user('b')], 'session-rebuild')
  const exported = adapter.exportBindings()['session-rebuild']
  check(methodCalls(server, 'thread/start').length === 2 && exported?.frontierMessageCount === 5,
    'compaction rebuilds once, then two appends keep the replacement frontier current', JSON.stringify(exported))
  await saveBindings(adapter.exportBindings())
  const loaded = await loadBindings()
  const second = makeServer({ latestTurn: { id: exported.lastTurnId, status: 'completed' } })
  const b = makeAdapter(second)
  b.importBindings(loaded)
  await turn(b, [
    user('compacted'), assistant('ok'), user('a'), assistant('ok'), user('b'), assistant('ok'), user('c'),
  ], 'session-rebuild')
  check(methodCalls(second, 'thread/start').length === 0 && methodCalls(second, 'thread/resume').length === 1,
    'rebuild + appends survive restart on the replacement thread')
  check(inputOf(methodCalls(second, 'turn/start')[0]) === ENV('c'), 'restart after rebuild appends only the new question')
}

// --- 5. failure and abort retry leave the committed frontier intact ----------------
{
  const server = makeServer()
  const adapter = makeAdapter(server)
  await turn(adapter, [user('base')], 'session-fail')
  const before = adapter.exportBindings()['session-fail']
  server.failTurns = 1
  let failed
  // Signed 17B: failed Work turn has no delivered partial body; report the terminal SERVER as error.
  try { failed = await turn(adapter, [user('base'), assistant('ok'), user('add')], 'session-fail') } catch (error) { failed = error?.failure?.code === 'SERVER' ? 'error' : error?.code }
  check(failed === 'error' && isDeepStrictEqual(adapter.exportBindings()['session-fail'], before),
    'a failed accepted turn does not replace the committed frontier')
  await turn(adapter, [user('base'), assistant('ok'), user('add')], 'session-fail')
  check(methodCalls(server, 'thread/start').length === 2
    && inputOf(methodCalls(server, 'turn/start').at(-1)) === ENV('User: base\n\nAssistant: ok\n\nUser: add'),
  'retry after failure rebuilds from the full transcript')

  const abortServer = makeServer()
  const abortAdapter = makeAdapter(abortServer)
  await turn(abortAdapter, [user('base')], 'session-abort')
  const committed = abortAdapter.exportBindings()['session-abort']
  abortServer.holdTurnForAbort = true
  const controller = new AbortController()
  let abortError
  const draining = (async () => {
    try {
      for await (const chunk of abortAdapter.stream({
        model: 'gpt-6.3-astra', messages: [user('base'), assistant('ok'), user('abort')],
        sessionId: 'session-abort', signal: controller.signal,
      })) { if (chunk.type === 'text-delta') controller.abort() }
    } catch (error) { abortError = error }
  })()
  // Signed 17B: no Work text-delta arrives before terminal; abort once dispatched.
  await new Promise(resolve => { setTimeout(resolve, 30) })
  controller.abort()
  await draining
  await new Promise(resolve => setTimeout(resolve, 40))
  check(abortError?.code === 'ABORTED' && isDeepStrictEqual(abortAdapter.exportBindings()['session-abort'], committed),
    'an aborted accepted turn leaves the committed frontier intact',
    JSON.stringify({ code: abortError?.code, binding: abortAdapter.exportBindings()['session-abort'] }))
  await turn(abortAdapter, [user('base'), assistant('ok'), user('abort')], 'session-abort')
  check(methodCalls(abortServer, 'thread/start').length === 2
    && inputOf(methodCalls(abortServer, 'turn/start').at(-1)).includes('User: abort'),
  'retry after abort rebuilds from the full transcript')
}

// --- 6. restored verification: mismatch/status/unreadable/deleted ------------------
// --- 5b. rejected replacement cannot inherit old frontier; external deletes guarded --
{
  const server = makeServer()
  const adapter = makeAdapter(server)
  await turn(adapter, [user('q1')], 'session-reject-candidate')
  const oldThread = adapter.exportBindings()['session-reject-candidate']?.threadId
  server.rejectTurns = 1
  let rejected
  try {
    await turn(adapter, [user('q1-edited')], 'session-reject-candidate')
  } catch (error) { rejected = error }
  const rejectedCall = methodCalls(server, 'turn/start').at(-1)
  check(rejected !== undefined && adapter.exportBindings()['session-reject-candidate']?.threadId === oldThread,
    'a rejected replacement leaves the old committed snapshot exported')
  await turn(adapter, [user('q1'), assistant('ok'), user('q2')], 'session-reject-candidate')
  const recovered = methodCalls(server, 'turn/start').at(-1)
  check(methodCalls(server, 'thread/start').length === 3
    && rejectedCall?.params?.threadId !== oldThread
    && recovered?.params?.threadId !== rejectedCall?.params?.threadId
    && recovered?.params?.threadId !== oldThread
    && inputOf(recovered) === ENV('User: q1\n\nAssistant: ok\n\nUser: q2'),
  'recovering original history after a rejected replacement uses three distinct threads and full transcript',
  JSON.stringify({ starts: methodCalls(server, 'thread/start').length, oldThread, rejected: rejectedCall?.params?.threadId, recovered: recovered?.params?.threadId, input: inputOf(recovered) }))
}
{
  const server = makeServer()
  server.holdSectionMove = true
  const managed = await makeManagedAdapter(server, { file: MANAGED_FILE, reset: true })
  const { adapter, store } = managed
  const controller = new AbortController()
  const firstRun = (async () => {
    try {
      for await (const _chunk of adapter.stream({
        model: 'gpt-6.3-astra', messages: [system('old-system'), user('q')],
        sessionId: 'session-cancel-after-thread', signal: controller.signal,
      })) { /* no chunk should arrive */ }
      return undefined
    } catch (error) {
      return error
    }
  })()
  for (let i = 0; i < 100 && server.releaseSectionMove === null; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const reachedMove = server.releaseSectionMove !== null
  controller.abort()
  server.releaseSectionMove?.()
  server.releaseSectionMove = null
  const cancelError = await firstRun
  const stageMoves = methodCalls(server, 'thread/section/move')
  check(reachedMove && cancelError !== undefined
    && methodCalls(server, 'thread/start').length === 1
    && methodCalls(server, 'turn/start').length === 0
    && adapter.exportBindings()['session-cancel-after-thread'] === undefined
    && store.getBindings()['session-cancel-after-thread'] === undefined
    && store.getPlacement('session-cancel-after-thread') === undefined
    && stageMoves.length === 1
    && server.threads.get('thread-1')?.section?.name === 'DSH · 历史'
    && methodCalls(server, 'thread/delete').length === 0,
  'cancellation after thread/start and before turn/start stages only H; no turn/commit/placement/delete',
  JSON.stringify({
    reachedMove, error: String(cancelError?.message ?? cancelError),
    starts: methodCalls(server, 'thread/start').length,
    moves: stageMoves.map(call => call.params),
    candidate: server.threads.get('thread-1')?.section?.name,
  }))
  await turn(adapter, [system('new-system'), user('q')], 'session-cancel-after-thread')
  const starts = methodCalls(server, 'thread/start')
  const asks = methodCalls(server, 'turn/start')
  const committed = adapter.exportBindings()['session-cancel-after-thread']
  const placement = store.getPlacement('session-cancel-after-thread')
  check(starts.length === 2 && starts[1].params.baseInstructions === BASE('new-system')
    && asks.length === 1 && asks[0].params.threadId === 'thread-2'
    && inputOf(asks[0]) === ENV('User: q')
    && committed?.threadId === 'thread-2'
    && committed?.frontierDigest === digestWith('new-system', [user('q')])
    && placement?.confirmedCurrent?.threadId === 'thread-2'
    && placement.pendingPromotion === null
    && server.threads.get('thread-2')?.section?.name === 'DSH'
    && server.threads.get('thread-1')?.section?.name === 'DSH · 历史'
    && methodCalls(server, 'thread/delete').length === 0,
  'retry with changed system stages a fresh H candidate, promotes only committed thread-2 to S, leaves old in H (no delete)',
  JSON.stringify({
    starts: starts.map(call => call.params.baseInstructions),
    asks: asks.map(call => call.params.threadId), committed, placement,
    sections: [...server.threads.values()].map(thread => [thread.id, thread.section?.name ?? null]),
  }))
  store.close()
}
{
  const server = makeServer()
  const managed = await makeManagedAdapter(server, {
    file: join(TEMP_ROOT, 'codexcli-binding-ack-failure-check.json'), reset: true,
  })
  const { adapter, store } = managed
  const origCommit = store.commitBinding.bind(store)
  let failed = false
  store.commitBinding = async (input) => {
    if (!failed && input.placement !== undefined) {
      failed = true
      return { ok: false, code: 'write_failed', detail: 'injected placement ack failure' }
    }
    return await origCommit(input)
  }
  let text = ''
  let finish
  let finishCount = 0
  for await (const chunk of adapter.stream({
    model: 'gpt-6.3-astra', messages: [user('q1')], sessionId: 'session-ack-failure',
  })) {
    if (chunk.type === 'text-delta') text += chunk.text
    if (chunk.type === 'finish') {
      finish = chunk.reason
      finishCount += 1
    }
  }
  const firstMoves = methodCalls(server, 'thread/section/move').map(call => call.params)
  check(failed && text === 'ok' && finish?.kind === 'stop' && finishCount === 1
    && adapter.exportBindings()['session-ack-failure'] === undefined
    && store.getBindings()['session-ack-failure'] === undefined
    && store.getPlacement('session-ack-failure') === undefined
    && firstMoves.length === 1 && firstMoves[0].threadId === 'thread-1'
    && server.threads.get('thread-1')?.section?.name === 'DSH · 历史'
    && methodCalls(server, 'thread/delete').length === 0,
  'T1 placement ack failure after delivered finish keeps old export empty, no promote/retire/delete',
  JSON.stringify({ failed, text, finish, moves: firstMoves, exported: adapter.exportBindings()['session-ack-failure'] }))
  await turn(adapter, [user('q1')], 'session-ack-failure')
  const retryCommitted = adapter.exportBindings()['session-ack-failure']
  const retryPlacement = store.getPlacement('session-ack-failure')
  const retryAsks = methodCalls(server, 'turn/start')
  check(methodCalls(server, 'thread/start').length === 2
    && retryCommitted?.threadId === 'thread-2'
    && retryPlacement?.confirmedCurrent?.threadId === 'thread-2'
    && retryPlacement.pendingPromotion === null
    && retryAsks.length === 2 && inputOf(retryAsks[1]) === ENV('User: q1')
    && server.threads.get('thread-1')?.section?.name === 'DSH · 历史'
    && server.threads.get('thread-2')?.section?.name === 'DSH'
    && methodCalls(server, 'thread/delete').length === 0,
  'retry after ack failure starts a clean replacement, commits/promotes only thread-2, leaves old candidate in H',
  JSON.stringify({
    starts: methodCalls(server, 'thread/start').length, retryCommitted, retryPlacement,
    asks: retryAsks.map(inputOf),
    moves: methodCalls(server, 'thread/section/move').map(call => call.params),
  }))
  store.close()
}
{
  const file = join(TEMP_ROOT, 'codexcli-binding-ledger-mismatch-check.json')
  rmSync(file, { force: true })
  const store = new BindingStore({ filePath: file, timeoutMs: 500 })
  await store.load()
  const binding = {
    threadId: 'thread-ledger', frontierMessageCount: 1,
    frontierDigest: digestWith(undefined, [user('q1')]),
    lastAnswerDigest: assistantDigest('ok'), lastTurnId: 'turn-1', lastUsed: Date.now(),
  }
  const placement = {
    generation: 1, revision: 1, status: 'active',
    scope: {
      sectionName: 'DSH', historyName: 'DSH · 历史',
      sectionId: 'section-ledger-s', historySectionId: 'section-ledger-h',
    },
    target: { generation: 1, threadId: 'thread-ledger', lastTurnId: 'turn-1' },
    confirmedCurrent: {
      generation: 1, threadId: 'thread-ledger', lastTurnId: 'turn-1', sectionId: 'section-ledger-s',
    },
    pendingPromotion: null, pendingRetirements: [], unresolved: [],
  }
  const first = await store.commitBinding({
    sessionId: 'session-ledger', binding, placement, expectedPlacement: null,
  })
  const mismatchUpdatePlacement = {
    ...placement, revision: 2,
    target: { ...placement.target, lastTurnId: 'turn-other' },
    confirmedCurrent: { ...placement.confirmedCurrent, lastTurnId: 'turn-other' },
  }
  const mismatchCommitPlacement = {
    ...placement, revision: 2,
    target: { ...placement.target, lastTurnId: 'turn-wrong' },
    confirmedCurrent: { ...placement.confirmedCurrent, lastTurnId: 'turn-wrong' },
  }
  check(isPlacementSession(mismatchUpdatePlacement) && isPlacementSession(mismatchCommitPlacement)
    && isPlacementSession(placement),
  'ledger mismatch fixtures are structurally valid placements before cross-object consistency checks',
  JSON.stringify({ updateValid: isPlacementSession(mismatchUpdatePlacement),
    commitValid: isPlacementSession(mismatchCommitPlacement) }))
  const mismatchUpdate = await store.updatePlacement({
    sessionId: 'session-ledger',
    expectedPlacement: { revision: 1, generation: 1 },
    placement: mismatchUpdatePlacement,
  })
  const mismatchCommit = await store.commitBinding({
    sessionId: 'session-ledger',
    binding: { ...binding, lastTurnId: 'turn-next' },
    placement: mismatchCommitPlacement,
    expectedPlacement: { revision: 1, generation: 1 },
  })
  const unchanged = store.getPlacement('session-ledger')
  const flush = await store.flush()
  store.close()
  const reopened = new BindingStore({ filePath: file, timeoutMs: 500 })
  const loaded = await reopened.load()
  reopened.close()
  check(first.ok && !mismatchUpdate.ok && mismatchUpdate.code === 'invalid'
    && !mismatchCommit.ok && mismatchCommit.code === 'invalid'
    && unchanged?.revision === 1 && unchanged.target.lastTurnId === 'turn-1',
  'ledger mismatch (placement target vs binding) is rejected without mutating the durable placement',
  JSON.stringify({ first, mismatchUpdate, mismatchCommit, unchanged }))
  check(loaded.storeReadable && loaded.placementStatus === 'valid'
    && loaded.bindings['session-ledger']?.lastTurnId === 'turn-1'
    && loaded.placement?.sessions['session-ledger']?.target.threadId === 'thread-ledger'
    && loaded.placement.sessions['session-ledger'].confirmedCurrent?.sectionId === 'section-ledger-s',
  'cross-restart BindingStore load restores binding + placement ledger together',
  JSON.stringify({ loaded }))
  rmSync(file, { force: true })
}
{
  const server = makeServer()
  const adapter = makeAdapter(server)
  await turn(adapter, [user('base')], 'session-external-delete')
  server.latestByThread.set('thread-1', { id: 'external-turn', status: 'completed' })
  await turn(adapter, [user('edited'), assistant('ok'), user('next')], 'session-external-delete')
  check(methodCalls(server, 'thread/start').length === 2
    && methodCalls(server, 'thread/delete').length === 0,
  'deletion is skipped when the old thread advanced externally before replacement commit',
  JSON.stringify({ starts: methodCalls(server, 'thread/start').length, deletes: methodCalls(server, 'thread/delete').map(c => c.params), turnsList: methodCalls(server, 'thread/turns/list').map(c => c.params) }))
}
{
  const server = makeServer()
  const adapter = makeAdapter(server, { idleRecycleMs: 1 })
  await turn(adapter, [user('base')], 'session-external-idle')
  server.latestByThread.set('thread-1', { id: 'external-turn', status: 'completed' })
  await new Promise(resolve => setTimeout(resolve, 5))
  await turn(adapter, [user('base'), assistant('ok'), user('next')], 'session-external-idle')
  check(methodCalls(server, 'thread/resume').length === 1
    && methodCalls(server, 'thread/start').length === 2
    && methodCalls(server, 'thread/delete').length === 0,
  'idle resume verifies the latest CLI turn and starts fresh instead of appending/deleting')
  check(inputOf(methodCalls(server, 'turn/start').at(-1)) === ENV('User: base\n\nAssistant: ok\n\nUser: next'),
    'fresh thread after an externally changed idle thread gets the whole transcript')
}
{
  const server = makeServer()
  const adapter = makeAdapter(server)
  await turn(adapter, [user('base')], 'session-same-instance-eight-days')
  const threadId = adapter.exportBindings()['session-same-instance-eight-days']?.threadId
  const startsBefore = methodCalls(server, 'thread/start').length
  const resumesBefore = methodCalls(server, 'thread/resume').length
  const realNow = Date.now
  Date.now = () => realNow() + 8 * 24 * 60 * 60 * 1000
  try { await turn(adapter, [user('base'), assistant('ok'), user('next')], 'session-same-instance-eight-days') } finally { Date.now = realNow }
  check(methodCalls(server, 'thread/resume').length === resumesBefore + 1
    && methodCalls(server, 'thread/start').length === startsBefore
    && methodCalls(server, 'thread/turns/list').length >= 1
    && adapter.exportBindings()['session-same-instance-eight-days']?.threadId === threadId,
  'same instance advancing clock eight days still resume/verifies original thread without new thread/start', JSON.stringify({ threadId, starts: methodCalls(server,'thread/start').length, resumes: methodCalls(server,'thread/resume').length, lists: methodCalls(server,'thread/turns/list').length }))
}
{
  const server = makeServer()
  const adapter = makeAdapter(server)
  const messages = [user('original')]
  for await (const chunk of adapter.stream({
    model: 'gpt-6.3-astra', messages, sessionId: 'session-snapshot-mutation',
  })) {
    if (chunk.type === 'finish') {
      messages[0].content[0].text = 'mutated-after-finish'
      messages.push(user('late-extra'))
    }
  }
  const committed = adapter.exportBindings()['session-snapshot-mutation']
  check(committed?.frontierMessageCount === 1
    && committed?.frontierDigest === digestWith(undefined, [user('original')])
    && committed?.frontierDigest !== digestWith(undefined, [user('mutated-after-finish')]),
  'post-finish caller mutation cannot change the committed frontier snapshot')
  const earlyServer = makeServer()
  const earlyAdapter = makeAdapter(earlyServer)
  const earlyMessages = [user('before-await')]
  const iterator = earlyAdapter.stream({
    model: 'gpt-6.3-astra', messages: earlyMessages, sessionId: 'session-mutate-early',
  })
  const firstNext = iterator.next()
  earlyMessages[0].content[0].text = 'mutated-before-await'
  await firstNext
  for await (const _chunk of iterator) { /* drain */ }
  check(inputOf(methodCalls(earlyServer, 'turn/start')[0]) === ENV('User: before-await')
    && earlyAdapter.exportBindings()['session-mutate-early']?.frontierDigest
      === digestWith(undefined, [user('before-await')]),
  'caller mutation during an async await cannot change what is sent or committed')
  const before = server.calls.length
  let encodeError
  try {
    await turn(adapter, [user('ok'), {
      role: 'user', content: [{ type: 'text', text: 'ok', extra: Number.NaN }],
    }], 'session-unencodable')
  } catch (error) { encodeError = error }
  check(encodeError?.code === 'INVALID_REQUEST' && server.calls.length === before,
    'a non-finite history value fails before any RPC instead of after finish',
    JSON.stringify({ code: encodeError?.code, message: encodeError?.message }))
}

// --- 6. restored verification: mismatch/status/unreadable/deleted ------------------
function restoredFixture() {
  return {
    'session-restore': {
      threadId: 'thread-old', frontierMessageCount: 1,
      frontierDigest: digestWith(undefined, [user('q1')]),
      lastAnswerDigest: assistantDigest('ok'), lastTurnId: 'turn-expected',
      lastUsed: Date.now(),
    },
  }
}
{
  const server = makeServer({ latestTurn: { id: 'turn-expected', status: 'completed' } })
  const adapter = makeAdapter(server)
  adapter.importBindings(restoredFixture())
  await turn(adapter, [user('q1'), assistant('ok'), user('q2')], 'session-restore')
  check(methodCalls(server, 'thread/resume').length === 1 && methodCalls(server, 'thread/start').length === 0
    && inputOf(methodCalls(server, 'turn/start')[0]) === ENV('q2'),
  'restore: matching latest completed turn and frontier keeps the thread and appends q2')
}
for (const [label, options, expectRebuild] of [
  ['latest id mismatch', { latestTurn: { id: 'turn-other', status: 'completed' } }, true],
  ['latest turn not completed', { latestTurn: { id: 'turn-expected', status: 'failed' } }, true],
  ['turns list unreadable', { turnsListFails: true }, true],
  ['resume fails', { resumeFails: true }, true],
]) {
  const server = makeServer(options)
  const adapter = makeAdapter(server)
  adapter.importBindings(restoredFixture())
  await turn(adapter, [user('q1'), assistant('ok'), user('q2')], 'session-restore')
  const started = methodCalls(server, 'thread/start').length
  const full = inputOf(methodCalls(server, 'turn/start')[0])
  check(expectRebuild ? started === 1 && full === ENV('User: q1\n\nAssistant: ok\n\nUser: q2') : started === 0,
    `restore: ${label} ${expectRebuild ? 'rebuilds from the full transcript' : 'keeps the thread'}`,
    JSON.stringify({ started, full }))
  check(methodCalls(server, 'thread/delete').length === 0, `restore: ${label} leaves the old thread alone`)
}
{
  const server = makeServer({ latestTurn: { id: 'turn-expected', status: 'completed' } })
  const adapter = makeAdapter(server)
  adapter.importBindings(restoredFixture())
  await turn(adapter, [user('edited'), assistant('ok'), user('q2')], 'session-restore')
  check(methodCalls(server, 'thread/resume').length === 1 && methodCalls(server, 'thread/start').length === 1,
    'restore: latest turn match but edited history still rebuilds')
}

// --- 7. recycle keeps dormant stored records across restart ------------------------
{
  rmSync(FILE, { force: true })
  const server = makeServer()
  const adapter = makeAdapter(server, { maxThreads: 1 })
  const stored = {}
  await turn(adapter, [user('a1')], 'session-a')
  mergeBindings(stored, adapter.exportBindings())
  await turn(adapter, [user('b1')], 'session-b')
  await turn(adapter, [user('b1'), assistant('ok'), user('b2')], 'session-b')
  check(adapter.exportBindings()['session-a'] === undefined && adapter.exportBindings()['session-b'] !== undefined,
    'maxThreads sweep drops session-a from adapter memory')
  mergeBindings(stored, adapter.exportBindings())
  await saveBindings(stored)
  const loaded = await loadBindings()
  check(Object.keys(loaded).sort().join(',') === 'session-a,session-b'
    && loaded['session-a']?.threadId === 'thread-1'
    && loaded['session-b']?.threadId === 'thread-2',
  'cumulative persistence retains the recycled session and the live one across restart')
}

// --- 8. mid-history system and empty user messages are rejected visibly ------------
{
  const server = makeServer()
  const adapter = makeAdapter(server)
  let systemError
  try {
    await turn(adapter, [user('hello'), system('late'), user('bye')], 'session-late-system')
  } catch (error) { systemError = error }
  check(systemError?.code === 'INVALID_REQUEST' && /system messages after the leading system block/.test(String(systemError?.message)),
    'a mid-history system message is rejected, not silently dropped', JSON.stringify({ code: systemError?.code, message: systemError?.message }))
  let emptyError
  try {
    await turn(adapter, [user('hello'), { role: 'user', content: [{ type: 'text', text: '' }] }], 'session-empty-user')
  } catch (error) { emptyError = error }
  check(emptyError?.code === 'INVALID_REQUEST' && /user message with no text/.test(String(emptyError?.message)),
    'an empty-text user message is rejected, not silently hidden', JSON.stringify({ code: emptyError?.code, message: emptyError?.message }))
  let doubleEmptyError
  try {
    await turn(adapter, [user('hello'), { role: 'user', content: [{ type: 'text', text: '' }, { type: 'text', text: '' }] }], 'session-double-empty')
  } catch (error) { doubleEmptyError = error }
  check(doubleEmptyError?.code === 'INVALID_REQUEST' && /user message with no text/.test(String(doubleEmptyError?.message)),
    'two empty text blocks are rejected before their join can become a newline', JSON.stringify({ code: doubleEmptyError?.code, message: doubleEmptyError?.message }))
  check(server.calls.length === 0, 'history-shape rejection sends no RPC', `${server.calls.length}`)
}

// --- 9. legacy v2 digest migrates through the real store/placement lifecycle -----
{
  const file = join(TEMP_ROOT, 'codexcli-binding-v2-migration-check.json')
  rmSync(file, { force: true })
  const server = makeServer()
  const first = await makeManagedAdapter(server, { file, reset: true })
  await turn(first.adapter, [user('q1')], 'session-v2-migration')
  const oldThread = first.adapter.exportBindings()['session-v2-migration']?.threadId
  const beforePlacement = first.store.getPlacement('session-v2-migration')
  check(oldThread === 'thread-1' && beforePlacement?.status === 'active'
    && beforePlacement.target.threadId === oldThread && methodCalls(server, 'thread/delete').length === 0,
  'v2 migration fixture commits an active managed v3 binding first')
  first.store.close()
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  raw.bindings['session-v2-migration'].frontierDigest = historyDigest({ messages: [user('q1')] })
  writeFileSync(file, JSON.stringify(raw))

  const restarted = await makeManagedAdapter(server, { file })
  const loadedPlacement = restarted.store.getPlacement('session-v2-migration')
  check(beforePlacement.generation === 1
    && loadedPlacement?.status === 'active' && loadedPlacement.target.threadId === 'thread-1'
    && loadedPlacement.generation === beforePlacement.generation,
  'store loads the old v2 digest with its active generation-1 placement intact',
  JSON.stringify({ beforePlacement, loadedPlacement }))
  const startsBefore = methodCalls(server, 'thread/start').length
  const resumesBefore = methodCalls(server, 'thread/resume').length
  const listsBefore = methodCalls(server, 'thread/turns/list').length
  await turn(restarted.adapter, [user('q1'), assistant('ok'), user('q2')], 'session-v2-migration')
  const migrated = restarted.store.getPlacement('session-v2-migration')
  const newThread = restarted.adapter.exportBindings()['session-v2-migration']?.threadId
  const startsAfter = methodCalls(server, 'thread/start').length
  check(newThread !== undefined && newThread !== oldThread
    && startsAfter === startsBefore + 1
    && methodCalls(server, 'thread/resume').length === resumesBefore + 1
    && methodCalls(server, 'thread/turns/list').length > listsBefore
    && migrated?.status === 'active'
    && migrated.confirmedCurrent?.threadId === newThread
    && migrated.target.threadId === newThread
    && migrated.target.lastTurnId === 'turn-2'
    && migrated.generation === beforePlacement.generation + 1
    && migrated.unresolved.some(issue => issue.threadId === oldThread && issue.reason === 'clean_evidence_missing')
    && restarted.store.getInFlight().length === 0
    && methodCalls(server, 'thread/delete').length === 0
    && server.calls.filter(call => call.method === 'thread/archive').length === 0,
  'old v2 digest resumes/verifies then rebuilds/promotes with expected generation/unresolved and no delete',
  JSON.stringify({ oldThread, newThread, startsBefore, startsAfter,
    resumesBefore, resumes: methodCalls(server, 'thread/resume').length,
    listsBefore, lists: methodCalls(server, 'thread/turns/list').length,
    migrated }))
  await turn(restarted.adapter, [
    user('q1'), assistant('ok'), user('q2'), assistant('ok'), user('q3'),
  ], 'session-v2-migration')
  const continued = restarted.store.getPlacement('session-v2-migration')
  check(methodCalls(server, 'thread/start').length === startsAfter
    && restarted.adapter.exportBindings()['session-v2-migration']?.threadId === newThread
    && inputOf(methodCalls(server, 'turn/start').at(-1)) === ENV('q3')
    && continued?.target.threadId === newThread && continued.target.lastTurnId === 'turn-3'
    && continued.generation === migrated.generation
    && restarted.store.getInFlight().length === 0,
  'subsequent turn appends to the migrated thread and advances placement target')
  restarted.store.close()
  rmSync(file, { force: true })
}

// --- Step 5: legacy v1 through production PlacementManager/adapter lifecycle ------
{
  const { lstat: lstatBackup } = await import('node:fs/promises')
  const file = join(TEMP_ROOT, `codexcli-v1-managed-lifecycle-${process.pid}.json`)
  const backup = `${file}.legacy-v1.orig`
  const now = 1_800_000_000_000
  const row = { threadId: 'old-managed-thread', sentUserMessages: 2, awaitingFirstTurn: false, lastUsed: now - 1000, cwd: '', mode: 'read-only' }
  const originalText = JSON.stringify({ v: 1, bindings: { 'managed-v1-session': row } }, null, 2)
  rmSync(file, { force: true }); rmSync(backup, { force: true })
  writeFileSync(file, originalText, { mode: 0o600 })
  const original = await fsReadFile(file)
  const events = []
  const io = {
    readFile: (path, encoding) => fsReadFile(path, encoding),
    mkdir: (path, options) => fsMkdir(path, options),
    writeFile: async (path, data, options) => { if (path !== file) events.push('store:write-temp'); return await fsWriteFile(path, data, options) },
    rename: async (from, to) => { events.push('store:rename'); return await fsRename(from, to) },
    rm: (path, options) => fsRm(path, options),
    readFileBytes: path => fsReadFile(path),
    lstat: path => fsLstat(path),
    openExclusive: async (path, mode) => {
      events.push('store:backup-open')
      const handle = await fsOpen(path, 'wx', mode)
      return {
        write: async data => { events.push('store:backup-write'); return await handle.write(data) },
        sync: async () => { events.push('store:backup-sync'); return await handle.sync() },
        close: async () => { events.push('store:backup-close'); return await handle.close() },
      }
    },
  }
  // 1. Grouping ON, no H: backup -> create journal write/rename -> create RPC (thread/start), success binding+placement.
  {
    const server = makeServer()
    const originalRequest = server.request.bind(server)
    const originalDetached = server.requestDetached.bind(server)
    server.request = async (method, params) => { events.push(`rpc:${method}`); return await originalRequest(method, params) }
    server.requestDetached = (method, params) => { events.push(`detached:${method}`); return originalDetached(method, params) }
    const managed = await makeManagedAdapter(server, { file, scope: 'DSH', io })
    const loaded = managed.loaded
    const warningsBefore = managed.warnings.length
    await turn(managed.adapter, [user('hello')], 'managed-v1-session')
    const backupBytes = await fsReadFile(backup)
    const doc = JSON.parse(await fsReadFile(file, 'utf8'))
    const backupClose = events.indexOf('store:backup-close')
    const firstRename = events.indexOf('store:rename')
    const firstCreate = events.indexOf('detached:threadSection/create')
    check(loaded.storeReadable && loaded.storeDiagnostic === 'legacy-v1-pending' && backupBytes.equals(original)
      && backupClose >= 0 && firstRename >= 0 && firstCreate >= 0 && firstRename > backupClose && firstCreate > firstRename
      && server.calls.filter(c => c.method === 'thread/resume' || c.method === 'thread/delete').length === 0
      && server.calls.every(c => c.params?.threadId !== 'old-managed-thread')
      && doc.v === 2 && doc.bindings['managed-v1-session']?.threadId !== 'old-managed-thread'
      && managed.store.getPlacement('managed-v1-session')?.status === 'active'
      && managed.warnings.length === warningsBefore,
    'managed v1 group-on no-H: backup, then journal create write/rename, then section create RPC; v2 binding+placement commit',
    JSON.stringify({ events, backupClose: events.indexOf('store:backup-close'), firstRename: events.indexOf('store:rename'), firstCreate: events.indexOf('detached:threadSection/create'), backups: backupBytes.length, binding: doc.bindings['managed-v1-session'], placement: managed.store.getPlacement('managed-v1-session')?.status, warnings: managed.warnings }))
    managed.store.close()
    // 2. Grouping OFF first turn failure: zero writes/zero backup, no binding, one error finish only.
    rmSync(file, { force: true }); rmSync(backup, { force: true }); writeFileSync(file, originalText, { mode: 0o600 })
    const failServer = makeServer(); failServer.failTurns = 1
    const failManaged = await makeManagedAdapter(failServer, { file, scope: '', io: undefined })
    let failReason
  try { failReason = await turn(failManaged.adapter, [user('hello')], 'managed-v1-fail') } catch (error) { failReason = error?.failure?.code === 'SERVER' ? 'error' : error?.code }
    check(failReason === 'error' && !existsSync(backup)
      && (await fsReadFile(file)).equals(original) && Object.keys(failManaged.store.getBindings()).length === 0
      && failServer.calls.filter(c => c.method === 'turn/start').length === 1,
    'grouping-off v1 first turn failure: zero persistence write/backup, no committed binding, single error finish',
    JSON.stringify({ failReason, backup: existsSync(backup), fileEqual: (await fsReadFile(file)).equals(original), fileText: (await fsReadFile(file, 'utf8')).slice(0,100), originalText: original.toString('utf8').slice(0,100), stored: failManaged.store.getBindings(), calls: failServer.calls.map(c => c.method), pending: failManaged.store.getInFlight(), placement: failManaged.store.getPlacement('managed-v1-fail') }))
    failManaged.store.close()
  }
  // 3. Backup failure blocks create RPC entirely (no thread/start/turn/start), original/backup untouched, store fenced.
  {
    rmSync(file, { force: true }); rmSync(backup, { force: true }); writeFileSync(file, originalText, { mode: 0o600 })
    await fsWriteFile(backup, 'conflicting backup', { mode: 0o600 })
    const conflictBefore = await fsReadFile(backup)
    const server = makeServer()
    const managed = await makeManagedAdapter(server, { file, scope: 'DSH' })
    let threw
    try { await turn(managed.adapter, [user('hello')], 'managed-v1-conflict') } catch (error) { threw = error }
    check(threw !== undefined || managed.store.getMigrationFailure() !== undefined,
      'backup conflict prevents managed first write', String(threw?.message ?? managed.store.getMigrationFailure()))
    check(managed.store.getMigrationFailure()?.includes('legacy v1 migration failed') === true
      && server.calls.filter(c => c.method === 'turn/start' || c.method === 'thread/section/move' || c.method === 'threadSection/create').length === 0
      && (await fsReadFile(file)).equals(original) && (await fsReadFile(backup)).equals(conflictBefore),
    'backup conflict fences migration before any create/move RPC and preserves original/conflicting backup',
    JSON.stringify({ failure: managed.store.getMigrationFailure(), calls: server.calls.map(c => c.method) }))
    managed.store.close()
  }
  // 4. Existing H: backup -> stage journal persisted -> move RPC; first journal content is stage op.
  {
    rmSync(file, { force: true }); rmSync(backup, { force: true }); writeFileSync(file, originalText, { mode: 0o600 })
    const server = makeServer()
    server.sections.push({ id: 'sec-s', name: 'DSH', appearance: null }, { id: 'sec-h', name: 'DSH · 历史', appearance: null })
    const ev4 = []; const docsWritten = []
    const io4 = {
      readFile: (path, encoding) => fsReadFile(path, encoding), mkdir: (path, options) => fsMkdir(path, options),
      writeFile: async (path, data, options) => { if (path !== file) { ev4.push('write-temp'); try { docsWritten.push(JSON.parse(data)) } catch {} } return await fsWriteFile(path, data, options) },
      rename: async (from, to) => { ev4.push('rename'); return await fsRename(from, to) },
      rm: (path, options) => fsRm(path, options), readFileBytes: path => fsReadFile(path), lstat: path => fsLstat(path),
      openExclusive: async (path, mode) => { ev4.push('backup-open'); const h = await fsOpen(path, 'wx', mode); return { write: async d => { ev4.push('backup-write'); return await h.write(d) }, sync: async () => { ev4.push('backup-sync'); return await h.sync() }, close: async () => { ev4.push('backup-close'); return await h.close() } } },
    }
    const origDetached = server.requestDetached.bind(server)
    server.requestDetached = (method, params) => { if (method === 'thread/section/move' || method === 'threadSection/create') ev4.push(`detached:${method}`); return origDetached(method, params) }
    const managed = await makeManagedAdapter(server, { file, scope: 'DSH', io: io4 })
    await turn(managed.adapter, [user('hello')], 'managed-v1-stage')
    const backupClose4 = ev4.indexOf('backup-close'); const firstRename4 = ev4.indexOf('rename'); const firstMove4 = ev4.indexOf('detached:thread/section/move')
    const firstDoc = docsWritten[0]
    const stageEntry = firstDoc?.placement?.inFlight?.find(op => op.kind === 'move' && op.purpose === 'stage')
    const moveCalls = server.calls.filter(c => c.method === 'thread/section/move')
    check(backupClose4 >= 0 && firstRename4 > backupClose4 && firstMove4 > firstRename4
      && firstDoc?.v === 2 && stageEntry !== undefined && stageEntry.threadId === 'thread-1' && stageEntry.targetSectionId === 'sec-h'
      && moveCalls.some(c => c.params?.sectionId === 'sec-h')
      && (await fsReadFile(backup)).equals(original),
    'managed v1 existing-H: backup complete, first journal contains stage op, persistent write precedes move to H',
    JSON.stringify({ ev4, firstDoc: firstDoc?.placement, moveCalls: moveCalls.map(c => c.params) }))
    managed.store.close()
  }
  // 5. First-turn cancellation: no successful binding, no promotion/delete, original v1 or valid backup recoverable.
  {
    rmSync(file, { force: true }); rmSync(backup, { force: true }); writeFileSync(file, originalText, { mode: 0o600 })
    const server = makeServer(); server.holdTurnForAbort = true
    const managed = await makeManagedAdapter(server, { file, scope: '' })
    const controller = new AbortController(); let abortError
    const draining = (async () => {
      try {
        for await (const chunk of managed.adapter.stream({
          model: 'gpt-6.3-astra', messages: [user('base'), user('cancel')], sessionId: 'managed-v1-cancel', signal: controller.signal,
        })) { if (chunk.type === 'text-delta') controller.abort() }
      } catch (error) { abortError = error }
    })()
    // Signed 17B: cancellation must be triggered after dispatch, not by early Work text.
    await new Promise(resolve => { setTimeout(resolve, 30) })
    controller.abort()
    await draining
    await new Promise(resolve => setTimeout(resolve, 40))
    const backupExists = existsSync(backup)
    const backupOk = !backupExists || (await fsReadFile(backup)).equals(original)
    const reload = new BindingStore({ filePath: file, timeoutMs: 500 }); const reloaded = await reload.load()
    check(abortError?.code === 'ABORTED' && Object.keys(managed.store.getBindings()).length === 0
      && (await fsReadFile(file)).equals(original) && backupOk && reloaded.storeReadable && reloaded.storeDiagnostic === 'legacy-v1-pending'
      && server.calls.every(c => c.method !== 'thread/delete' && c.method !== 'thread/section/move' && c.method !== 'threadSection/create'),
    'managed v1 first-turn cancellation leaves no committed binding, no promotion/delete and original v1 recoverable',
    JSON.stringify({ code: abortError?.code, backupExists, calls: server.calls.map(c => c.method), reloaded }))
    managed.store.close(); reload.close()
  }
  // 6. Grouping off: finish already delivered, first migration failure publishes no binding and fences permanently with exactly one finish.
  {
    rmSync(file, { force: true }); rmSync(backup, { force: true }); writeFileSync(file, originalText, { mode: 0o600 })
    await fsWriteFile(backup, 'conflicting backup', { mode: 0o600 })
    const conflictBefore = await fsReadFile(backup)
    const server = makeServer()
    const managed = await makeManagedAdapter(server, { file, scope: '' })
    const store = managed.store; const warnings = managed.warnings; const adapter = managed.adapter
    const chunks = []; let streamError
    try {
      for await (const chunk of adapter.stream({ model: 'gpt-6.3-astra', messages: [user('hello')], sessionId: 'managed-v1-finish-fail' })) chunks.push(chunk)
    } catch (error) { streamError = error }
    const finishes = chunks.filter(c => c.type === 'finish')
    const text = chunks.filter(c => c.type === 'text-delta').map(c => c.text).join('')
    check(streamError === undefined && finishes.length === 1 && finishes[0].reason?.kind === 'stop' && text === 'ok'
      && Object.keys(store.getBindings()).length === 0 && store.getMigrationFailure()?.includes('legacy v1 migration failed') === true
      && !store.isReadable() && (await fsReadFile(file)).equals(original) && (await fsReadFile(backup)).equals(conflictBefore)
      && server.calls.every(c => c.method !== 'thread/delete' && c.method !== 'thread/section/move'),
    'grouping-off first migration failure after body+stop delivered: exactly one finish, no published binding, permanent fence, original/backup kept',
    JSON.stringify({ finishes, text, streamError: streamError?.message, stored: store.getBindings(), failure: store.getMigrationFailure(), warnings }))
    store.close()
  }
  rmSync(file, { force: true }); rmSync(backup, { force: true })
}

check(finishViolations.length === 0,
  'global single-finish invariant: every successful 9d turn emitted exactly one finish chunk',
  JSON.stringify(finishViolations))

rmSync(FILE, { force: true })
rmSync(MANAGED_FILE, { force: true })
cleanupTestRoot()
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
