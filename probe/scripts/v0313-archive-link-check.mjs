#!/usr/bin/env node
// v0.3.13 S1: DSH archive / restore linkage for managed Codex threads.
// Offline only: real plugin modules + real DSH storageDomain on temp dirs, fake
// Codex app-server RPC and fake host registry/catalog. No CLI/model/network.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import * as storageJson from '@deepseek-ai/dsh-storage-json'
import Storage from '@deepseek-ai/dsh-storage'
import * as storageDomain from '@deepseek-ai/dsh-storage-domain'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const { ArchiveLinker, ArchiveLinkStore, archiveLinkDomain } = await import('../../lib/archive-link.js')
const { BindingStore } = await import('../../lib/binding-store.js')
const { SessionCoordinator } = await import('../../lib/session-coordinator.js')
const { PlacementManager } = await import('../../lib/placement-manager.js')
const { CodexChatAdapter } = await import('../../lib/adapter.js')

let failed = 0
async function scenario(name, run) {
  try {
    await run()
    console.log('PASS v0.3.13 archive: ' + name)
  } catch (error) {
    failed += 1
    console.error('FAIL v0.3.13 archive: ' + name + '\n' + (error?.stack || error?.message || String(error)))
  }
}
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms))
function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
const assistant = text => ({ role: 'assistant', content: [{ type: 'text', text }] })
const SECTION = { id: 'sec-dsh', name: 'DSH' }
const OTHER_SECTION = { id: 'sec-other', name: 'Other' }

/** In-process Codex app-server fixture with real thread listings and archived state. */
class FakeCodex {
  constructor() {
    this.running = true
    this.requests = []
    this.handlers = new Set()
    this.threads = new Map()
    this.threadsStarted = []
    this.turnLog = []
    this.seq = 0
    this.turnSeq = 0
    this.failArchive = new Map()
    this.failUnarchive = new Map()
    this.beforeArchive = async () => {}
    this.beforeUnarchive = async () => {}
    this.answer = 'ok'
  }

  onNotification(handler) { this.handlers.add(handler); return () => { this.handlers.delete(handler) } }
  onReverseRequest() { return () => {} }
  emit(method, params) { for (const handler of [...this.handlers]) handler(method, params) }
  addThread(options = {}) {
    const id = options.id ?? `th-${++this.seq}`
    const turns = options.turns ?? (options.lastTurnId === undefined ? [] : [{ id: options.lastTurnId, status: 'completed' }])
    const thread = {
      id, archived: options.archived === true, loaded: options.loaded !== false,
      statusType: options.statusType ?? (options.archived === true ? 'notLoaded' : 'idle'),
      ephemeral: options.ephemeral === true,
      section: options.section === undefined ? SECTION : options.section,
      turns,
    }
    this.threads.set(id, thread)
    return thread
  }
  calls(method) { return this.requests.filter(entry => entry.method === method) }
  threadCalls(method) { return this.calls(method).map(entry => entry.params.threadId) }
  methods() { return this.requests.map(entry => entry.method) }

  async request(method, params = {}) {
    this.requests.push({ method, params })
    if (method === 'thread/list') {
      const wanted = Array.isArray(params.includedThreadIds) ? params.includedThreadIds : []
      const archived = params.archived === true
      const data = []
      for (const thread of this.threads.values()) {
        if (!wanted.includes(thread.id) || thread.archived !== archived) continue
        data.push({
          id: thread.id, ephemeral: thread.ephemeral, status: { type: thread.statusType },
          section: thread.section === null ? null : { id: thread.section.id, name: thread.section.name },
        })
      }
      return { data, nextCursor: null }
    }
    if (method === 'thread/turns/list') {
      const thread = this.threads.get(params.threadId)
      if (thread === undefined) throw new Error('thread/turns/list failed: -32600 thread not found: ' + params.threadId)
      let rows = [...thread.turns]
      if (params.sortDirection === 'desc') rows.reverse()
      const limit = typeof params.limit === 'number' ? params.limit : rows.length
      return { data: rows.slice(0, limit).map(turn => ({ id: turn.id, status: turn.status })) }
    }
    if (method === 'thread/start') {
      const id = `th-${++this.seq}`
      this.threadsStarted.push(id)
      this.threads.set(id, {
        id, archived: false, loaded: true, statusType: 'idle', ephemeral: params.ephemeral === true,
        section: params.ephemeral === true ? null : SECTION, turns: [],
      })
      return { thread: { id }, activePermissionProfile: null, modelProvider: 'probe', cwd: '/tmp' }
    }
    if (method === 'thread/resume') {
      const thread = this.threads.get(params.threadId)
      if (thread === undefined) throw new Error('thread/resume failed: -32600 thread not found: ' + params.threadId)
      if (thread.archived) throw new Error('thread/resume failed: -32600 session ' + params.threadId + ' is archived. Run `codex unarchive ' + params.threadId + '` to unarchive it first.')
      thread.loaded = true
      thread.statusType = 'idle'
      return { thread: { id: thread.id, name: null }, activePermissionProfile: null, modelProvider: 'probe', cwd: '/tmp' }
    }
    if (method === 'thread/archive') {
      await this.beforeArchive(params.threadId)
      const failure = this.failArchive.get(params.threadId)
      if (failure !== undefined) throw new Error(failure)
      const thread = this.threads.get(params.threadId)
      if (thread === undefined || thread.archived) throw new Error('thread/archive failed: -32600 no rollout found for thread id ' + params.threadId)
      thread.archived = true
      thread.loaded = false
      thread.statusType = 'notLoaded'
      return {}
    }
    if (method === 'thread/unarchive') {
      await this.beforeUnarchive(params.threadId)
      const failure = this.failUnarchive.get(params.threadId)
      if (failure !== undefined) throw new Error(failure)
      const thread = this.threads.get(params.threadId)
      if (thread === undefined || !thread.archived) throw new Error('thread/unarchive failed: -32600 no archived rollout found for thread id ' + params.threadId)
      // Real CLI 0.180.0: unarchive only restores rollout files; the thread is
      // not loaded again. turn/start before thread/resume fails thread not found.
      thread.archived = false
      thread.loaded = false
      thread.statusType = 'notLoaded'
      return { thread: { id: thread.id } }
    }
    if (method === 'turn/start') {
      const thread = this.threads.get(params.threadId)
      if (thread === undefined || thread.archived || !thread.loaded) {
        throw new Error('turn/start failed: -32600 ' + (thread?.archived ? 'session ' + params.threadId + ' is archived' : 'thread not found: ' + params.threadId))
      }
      const id = `turn-${++this.turnSeq}`
      const inputText = Array.isArray(params.input)
        ? params.input.map(part => typeof part?.text === 'string' ? part.text : '').join('\n') : ''
      thread.statusType = 'active'
      const entry = { threadId: params.threadId, turnId: id, inputText }
      this.turnLog.push(entry)
      setTimeout(() => {
        const itemId = `item-${id}`
        thread.turns.push({ id, status: 'completed' })
        thread.statusType = 'idle'
        this.emit('item/agentMessage/delta', { threadId: params.threadId, turnId: id, itemId, delta: this.answer })
        this.emit('item/completed', {
          threadId: params.threadId, turnId: id, completedAtMs: Date.now(),
          item: { type: 'agentMessage', id: itemId, text: this.answer, phase: 'final_answer' },
        })
        this.emit('turn/completed', { threadId: params.threadId, turn: { id, status: 'completed', items: [] } })
      }, 0)
      return { turn: { id, status: 'inProgress', items: [] } }
    }
    if (method === 'turn/interrupt' || method === 'thread/name/set' || method === 'thread/readState/update') return {}
    if (method === 'thread/delete') throw new Error('thread/delete must never be called')
    throw new Error(`unexpected fake RPC ${method}`)
  }
}

function makeBinding(threadId, lastTurnId, overrides = {}) {
  return {
    threadId,
    frontierMessageCount: 0,
    frontierDigest: 'a'.repeat(64),
    lastAnswerDigest: 'b'.repeat(64),
    lastTurnId,
    lastUsed: 1000,
    ...overrides,
  }
}

function makePlacement(binding, overrides = {}) {
  const scope = {
    sectionName: 'DSH', historyName: 'DSH · 历史', sectionId: SECTION.id, historySectionId: null,
  }
  return {
    generation: 1, revision: 1, status: 'active', scope,
    target: { generation: 1, threadId: binding.threadId, lastTurnId: binding.lastTurnId },
    confirmedCurrent: {
      generation: 1, threadId: binding.threadId, lastTurnId: binding.lastTurnId, sectionId: SECTION.id,
    },
    pendingPromotion: null, pendingRetirements: [], unresolved: [],
    ...overrides,
  }
}

/** Write a real v2 binding + placement document accepted by BindingStore.load. */
function writeBindingStore(file, entries) {
  const bindings = {}
  const sessions = {}
  for (const entry of entries) {
    const binding = entry.binding ?? makeBinding(entry.threadId, entry.lastTurnId)
    bindings[entry.sessionId] = binding
    if (entry.noPlacement === true) continue
    sessions[entry.sessionId] = entry.placement ?? makePlacement(binding, entry.placementOverrides)
  }
  const placement = {
    version: 1, revision: 1, sessions, inactive: {}, inFlight: entries.flatMap(entry => entry.inFlight ?? []),
  }
  writeFileSync(file, `${JSON.stringify({ v: 2, bindings, placement }, null, 2)}\n`)
}

async function openBindings(dir, entries) {
  const file = join(dir, 'bindings.json')
  if (entries !== undefined) writeBindingStore(file, entries)
  const store = new BindingStore({ filePath: file })
  const loaded = await store.load()
  assert.equal(loaded.storeReadable, true, 'fixture binding store is readable')
  assert.ok(loaded.placementStatus === 'valid' || loaded.placementStatus === 'missing', `fixture placement ${loaded.placementStatus}`)
  const coordinator = new SessionCoordinator(store)
  const placement = new PlacementManager({ store, coordinator, logger: { warn: () => {}, debug: () => {} } })
  return { file, store, coordinator, placement }
}

async function openRecords(dir, subdir = 'domain') {
  const storageRoot = join(dir, subdir)
  mkdirSync(storageRoot, { recursive: true })
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: storageRoot })
  await ctx.plugin(storageDomain, { backend: 'json' })
  const domain = await ctx.storageDomain.open(archiveLinkDomain)
  return { ctx, domain, store: new ArchiveLinkStore(domain), storageRoot }
}

function makeHost() {
  const state = {
    sessions: new Map(),
    live: new Set(),
    archived: new Set(),
    descendants: new Map(),
    agentStatuses: new Map(),
    section: { name: 'DSH', usable: true },
    storedError: null,
    descendantsError: null,
  }
  const host = {
    liveHeader: id => state.live.has(id) ? state.sessions.get(id) : undefined,
    storedHeader: async id => {
      if (state.storedError !== null) throw state.storedError
      return state.sessions.get(id)
    },
    descendants: async rootId => {
      if (state.descendantsError !== null) throw state.descendantsError
      return state.descendants.get(rootId) ?? []
    },
    archivedSessionIds: () => [...state.archived],
    agentStatus: id => state.agentStatuses.get(id),
    sectionState: () => ({ ...state.section }),
  }
  return { state, host }
}

function addSession(state, id, header = {}) {
  state.sessions.set(id, header)
  state.live.add(id)
}

function makeLogger() {
  const warnings = []
  const debugs = []
  return { warnings, debugs, logger: { warn: message => warnings.push(message), debug: message => debugs.push(message) } }
}

function threadRow(state, sessionId, parentId, depth = 1) {
  return { kind: 'child', id: sessionId, parentId, depth, mode: 'continuable', activity: 'inactive' }
}

function makeLinker({ host, bindings, records, server, adapters = [], recordsProvider, ensureError = null, logger }) {
  const log = logger ?? makeLogger()
  let ensureCalls = 0
  const linker = new ArchiveLinker({
    store: bindings.store,
    coordinator: bindings.coordinator,
    placement: bindings.placement,
    adapters: () => adapters,
    ensureServer: async () => {
      ensureCalls += 1
      if (ensureError !== null) throw ensureError
      return server
    },
    records: recordsProvider ?? (async () => records?.store),
    host,
    logger: log.logger,
  })
  return { linker, logger: log, ensureCalls: () => ensureCalls }
}

/**
 * Seed one managed thread for the common cases. Each session maps to one fake
 * Codex thread with the same id, one completed last turn, live in SECTION.
 */
function seedManaged(server, bindings, entries, state) {
  for (const entry of entries) {
    const threadId = entry.threadId ?? entry.sessionId
    const lastTurnId = entry.lastTurnId ?? `turn-${entry.sessionId}`
    entry.threadId = threadId
    entry.lastTurnId = lastTurnId
    if (entry.addThread !== false) {
      server.addThread({
        id: threadId, lastTurnId,
        archived: entry.alreadyArchived === true,
        statusType: entry.statusType,
        section: entry.section === undefined ? SECTION : entry.section,
        ephemeral: entry.ephemeral === true,
      })
    }
  }
  void bindings
  void state
}

const MODEL = 'gpt-6.3-astra'
function standaloneAdapter(server) {
  const runtime = {
    cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => [],
    sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }), sessionRole: () => 'ordinary',
    ensureServer: async () => server, serverStopNotice: () => undefined,
  }
  return new CodexChatAdapter(
    { provider: 'codex-cli', displayName: 'probe', serviceTier: 'default', mode: 'chat' },
    () => server, {}, runtime, 2_000, { warn: () => {}, debug: () => {} },
  )
}
async function drainAdapter(adapter, sessionId, messages) {
  let finish
  for await (const chunk of adapter.stream({ model: MODEL, reasoningEffort: 'low', messages, sessionId })) {
    if (chunk.type === 'finish') finish = chunk.reason
  }
  return finish
}

// ---------------------------------------------------------------------------
// 1. One ordinary main + its direct Codex children; independent fork and an
//    unrelated root are controls. Archive and restore stay on the exact tree.
// ---------------------------------------------------------------------------
await scenario('ordinary main with Codex children: exact targets, counts, control sessions untouched', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'v0313-archive-main-'))
  const server = new FakeCodex()
  const { state, host } = makeHost()
  const entries = [
    { sessionId: 'main', threadId: 'T-main', lastTurnId: 'turn-main-1' },
    { sessionId: 'kid-a', threadId: 'T-kida', lastTurnId: 'turn-kida-1' },
    { sessionId: 'kid-b', threadId: 'T-kidb', lastTurnId: 'turn-kidb-1' },
    { sessionId: 'fork-standalone', threadId: 'T-fork', lastTurnId: 'turn-fork-1' },
    { sessionId: 'other-root', threadId: 'T-other', lastTurnId: 'turn-other-1' },
  ]
  seedManaged(server, null, entries, state)
  addSession(state, 'main', {})
  addSession(state, 'kid-a', { origin: 'subagent', parentSession: 'main' })
  addSession(state, 'kid-b', { origin: 'subagent', parentSession: 'main' })
  addSession(state, 'fork-standalone', { parentSession: 'main', isSeeded: true })
  addSession(state, 'other-root', {})
  state.descendants.set('main', [threadRow(state, 'kid-a', 'main'), threadRow(state, 'kid-b', 'main')])
  let bindings
  let records
  let made
  try {
    bindings = await openBindings(dir, entries)
    records = await openRecords(dir)
    made = makeLinker({ host, bindings, records, server, logger: makeLogger() })
    const beforeBindings = bindings.store.getBindings()
    const beforeText = JSON.stringify(beforeBindings)

    state.archived.add('main')
    made.linker.onArchived('main')
    await made.linker.idle('main')

    assert.deepEqual(server.threadCalls('thread/archive'), ['T-main', 'T-kida', 'T-kidb'], 'archive targets exactly main and its two subagent catalog children, once each')
    assert.equal(server.calls('thread/archive').length, 3)
    for (const id of ['T-main', 'T-kida', 'T-kidb']) assert.equal(server.threads.get(id).archived, true, id + ' archived')
    for (const id of ['T-fork', 'T-other']) {
      assert.equal(server.threads.get(id).archived, false, id + ' is a control and stays live')
      assert.equal(server.threadCalls('thread/archive').includes(id), false)
    }
    const rootRecord = records.store.get('main')
    assert(rootRecord !== undefined && rootRecord.version === 1 && rootRecord.rootSessionId === 'main')
    assert.deepEqual(rootRecord.links, [
      { sessionId: 'main', threadId: 'T-main' },
      { sessionId: 'kid-a', threadId: 'T-kida' },
      { sessionId: 'kid-b', threadId: 'T-kidb' },
    ], 'only successful original threads recorded, minimal fields')
    assert.equal(records.store.get('other-root'), undefined, 'unrelated root has no record')
    assert.equal(JSON.stringify(bindings.store.getBindings()), beforeText, 'bindings are not cleared or rewritten')
    assert.deepEqual(server.threadCalls('thread/delete'), [], 'never deletes threads')

    const restoring = made.linker.onUnarchiving('main')
    await restoring
    state.archived.delete('main')
    assert.deepEqual(server.threadCalls('thread/unarchive'), ['T-main', 'T-kida', 'T-kidb'], 'restore targets exactly linked threads, once each')
    assert.equal(server.calls('thread/unarchive').length, 3)
    for (const id of ['T-main', 'T-kida', 'T-kidb']) {
      const thread = server.threads.get(id)
      assert.equal(thread.archived, false, id + ' restored')
      assert.equal(thread.loaded, false, id + ' needs resume after native unarchive')
    }
    for (const id of ['T-fork', 'T-other']) assert.equal(server.threads.get(id).archived, false)
    assert.equal(records.store.get('main'), undefined, 'successful restore removes the root record')
    assert.equal(JSON.stringify(bindings.store.getBindings()), beforeText, 'restore does not clear or rewrite bindings')
    assert.equal(made.ensureCalls(), 2, 'one shared app-server request per non-empty archive/restore operation')
  } finally {
    await made?.linker.stop()
    bindings?.store.close()
    await records?.ctx.fiber.dispose().catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 2. Non-OpenAI main session (no Codex binding) with a Codex child and a
//    non-Codex child. Only the managed Codex descendant is linked.
// ---------------------------------------------------------------------------
await scenario('non-OpenAI main with only a Codex child: only managed child thread is linked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'v0313-archive-ds-'))
  const server = new FakeCodex()
  const { state, host } = makeHost()
  const entries = [{ sessionId: 'codex-child', threadId: 'T-codexchild', lastTurnId: 'turn-child-1' }]
  seedManaged(server, null, entries, state)
  addSession(state, 'flash-main', {})
  addSession(state, 'codex-child', { origin: 'subagent', parentSession: 'flash-main' })
  addSession(state, 'other-child', { origin: 'subagent', parentSession: 'flash-main' })
  state.descendants.set('flash-main', [
    threadRow(state, 'codex-child', 'flash-main'),
    threadRow(state, 'other-child', 'flash-main'),
  ])
  let bindings
  let records
  let made
  try {
    bindings = await openBindings(dir, entries)
    records = await openRecords(dir)
    made = makeLinker({ host, bindings, records, server })
    state.archived.add('flash-main')
    made.linker.onArchived('flash-main')
    await made.linker.idle('flash-main')
    assert.deepEqual(server.threadCalls('thread/archive'), ['T-codexchild'])
    assert.deepEqual(records.store.get('flash-main').links, [{ sessionId: 'codex-child', threadId: 'T-codexchild' }])
    assert.equal(server.threads.get('T-codexchild').archived, true)

    await made.linker.onUnarchiving('flash-main')
    state.archived.delete('flash-main')
    assert.deepEqual(server.threadCalls('thread/unarchive'), ['T-codexchild'])
    assert.equal(server.threads.get('T-codexchild').archived, false)
    assert.equal(records.store.get('flash-main'), undefined)
  } finally {
    await made?.linker.stop()
    bindings?.store.close()
    await records?.ctx.fiber.dispose().catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 3. Key difference: a child archived independently stays archived when the
//    parent is archived and restored; restoring the child later is its own job.
// ---------------------------------------------------------------------------
await scenario('independently archived child stays archived across parent archive/restore; its own restore works', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'v0313-archive-childfirst-'))
  const server = new FakeCodex()
  const { state, host } = makeHost()
  const entries = [
    { sessionId: 'parent', threadId: 'T-parent', lastTurnId: 'turn-parent-1' },
    { sessionId: 'child-ind', threadId: 'T-childind', lastTurnId: 'turn-ind-1' },
    { sessionId: 'child-with-kid', threadId: 'T-cwk', lastTurnId: 'turn-cwk-1' },
    { sessionId: 'grandkid', threadId: 'T-grandkid', lastTurnId: 'turn-grand-1' },
  ]
  seedManaged(server, null, entries, state)
  addSession(state, 'parent', {})
  addSession(state, 'child-ind', { origin: 'subagent', parentSession: 'parent' })
  addSession(state, 'child-with-kid', { origin: 'subagent', parentSession: 'parent' })
  addSession(state, 'grandkid', { origin: 'subagent', parentSession: 'child-with-kid' })
  state.descendants.set('parent', [
    threadRow(state, 'child-ind', 'parent'),
    threadRow(state, 'child-with-kid', 'parent'),
    threadRow(state, 'grandkid', 'child-with-kid', 2),
  ])
  let bindings
  let records
  let made
  try {
    bindings = await openBindings(dir, entries)
    records = await openRecords(dir)
    made = makeLinker({ host, bindings, records, server })

    // Child archived first.
    state.archived.add('child-ind')
    made.linker.onArchived('child-ind')
    await made.linker.idle('child-ind')
    assert.deepEqual(server.threadCalls('thread/archive'), ['T-childind'])
    assert.deepEqual(records.store.get('child-ind').links, [{ sessionId: 'child-ind', threadId: 'T-childind' }])

    // Parent archived while the child's archive mark is still present.
    state.archived.add('parent')
    made.linker.onArchived('parent')
    await made.linker.idle('parent')
    assert.deepEqual(server.threadCalls('thread/archive'), ['T-childind', 'T-parent', 'T-cwk', 'T-grandkid'], 'parent job skips the independently archived branch and adds no duplicate child archive')
    assert.deepEqual(records.store.get('parent').links, [
      { sessionId: 'parent', threadId: 'T-parent' },
      { sessionId: 'child-with-kid', threadId: 'T-cwk' },
      { sessionId: 'grandkid', threadId: 'T-grandkid' },
    ], 'parent record never claims the independently archived child')
    assert.deepEqual(records.store.get('child-ind').links, [{ sessionId: 'child-ind', threadId: 'T-childind' }], 'child record keeps its own root')

    // Restore parent: must not bring the independently archived child back.
    await made.linker.onUnarchiving('parent')
    state.archived.delete('parent')
    assert.deepEqual(server.threadCalls('thread/unarchive'), ['T-parent', 'T-cwk', 'T-grandkid'])
    assert.equal(server.threads.get('T-childind').archived, true, 'independently archived child still archived after parent restore')
    assert.equal(state.archived.has('child-ind'), true, 'DSH archive mark retained')
    assert.equal(server.threads.get('T-parent').archived, false)
    assert.equal(server.threads.get('T-cwk').archived, false)
    assert.equal(server.threads.get('T-grandkid').archived, false)
    assert.equal(records.store.get('parent'), undefined)
    assert.deepEqual(records.store.get('child-ind').links, [{ sessionId: 'child-ind', threadId: 'T-childind' }])

    // Restoring the child itself still restores its thread exactly once.
    await made.linker.onUnarchiving('child-ind')
    state.archived.delete('child-ind')
    assert.deepEqual(server.threadCalls('thread/unarchive'), ['T-parent', 'T-cwk', 'T-grandkid', 'T-childind'])
    assert.equal(server.threads.get('T-childind').archived, false)
    assert.equal(records.store.get('child-ind'), undefined)
    assert.equal(server.threadCalls('thread/delete').length, 0)
  } finally {
    await made?.linker.stop()
    bindings?.store.close()
    await records?.ctx.fiber.dispose().catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 4. Quick restore while the archive RPC is still in flight for the same root;
//    a different root and an unlinked unarchive never wait behind it.
// ---------------------------------------------------------------------------
await scenario('quick restore during in-flight archive waits only for its root; unrelated roots do not wait', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'v0313-archive-quick-'))
  const server = new FakeCodex()
  const { state, host } = makeHost()
  const entries = [
    { sessionId: 'quick', threadId: 'T-quick', lastTurnId: 'turn-quick-1' },
    { sessionId: 'qkid', threadId: 'T-qkid', lastTurnId: 'turn-qkid-1' },
    { sessionId: 'fast-root', threadId: 'T-fast', lastTurnId: 'turn-fast-1' },
  ]
  seedManaged(server, null, entries, state)
  addSession(state, 'quick', {})
  addSession(state, 'qkid', { origin: 'subagent', parentSession: 'quick' })
  addSession(state, 'fast-root', {})
  state.descendants.set('quick', [threadRow(state, 'qkid', 'quick')])
  const entered = deferred()
  const release = deferred()
  server.beforeArchive = async threadId => {
    if (threadId === 'T-quick') { entered.resolve(); await release.promise }
  }
  let bindings
  let records
  let made
  try {
    bindings = await openBindings(dir, entries)
    records = await openRecords(dir)
    made = makeLinker({ host, bindings, records, server })
    const ensureBefore = made.ensureCalls()

    // Unarchiving an unlinked root neither starts the CLI nor touches RPC.
    await made.linker.onUnarchiving('unlinked-root')
    assert.equal(made.ensureCalls(), ensureBefore, 'no CLI for unarchive with no linkage record')
    assert.equal(server.requests.length, 0, 'no RPC for unarchive with no linkage record')

    state.archived.add('quick')
    made.linker.onArchived('quick')
    await entered.promise
    assert.equal(server.threads.get('T-quick').archived, false, 'first archive RPC still held open')

    // A different root completes its own archive while quick is held.
    state.archived.add('fast-root')
    made.linker.onArchived('fast-root')
    await made.linker.idle('fast-root')
    assert.equal(server.threads.get('T-fast').archived, true, 'unrelated root archives without waiting for held RPC')
    assert.equal(records.store.get('fast-root').links.length, 1)
    assert.equal(records.store.get('quick'), undefined, 'an archive still in flight has not been recorded as successful')

    let restoreSettled = false
    const restoring = made.linker.onUnarchiving('quick').then(() => { restoreSettled = true })
    await tick(25)
    assert.equal(restoreSettled, false, 'same-root unarchiving waits for in-flight archive')
    assert.equal(server.threadCalls('thread/unarchive').length, 0, 'no unarchive before in-flight archive finishes')
    release.resolve()
    await restoring
    state.archived.delete('quick')
    await made.linker.idle('quick')

    const order = server.requests
      .filter(entry => entry.method === 'thread/archive' || entry.method === 'thread/unarchive')
      .map(entry => `${entry.method}:${entry.params.threadId}`)
    assert.deepEqual(order, [
      'thread/archive:T-quick', 'thread/archive:T-fast', 'thread/archive:T-qkid',
      'thread/unarchive:T-quick', 'thread/unarchive:T-qkid',
    ], 'fast-root archive interleaves while quick is held; quick restore only runs after the whole quick archive job finishes')
    for (const id of ['T-quick', 'T-qkid']) {
      const thread = server.threads.get(id)
      assert.equal(thread.archived, false, id + ' restored after archive settled')
      assert.equal(thread.loaded, false, id + ' marked not loaded by native unarchive')
    }
    assert.equal(server.calls('thread/archive').filter(entry => entry.params.threadId === 'T-quick').length, 1, 'archive RPC once')
    assert.equal(server.calls('thread/unarchive').filter(entry => entry.params.threadId === 'T-quick').length, 1, 'unarchive RPC once')
    assert.equal(records.store.get('quick'), undefined, 'quick record cleared after restore')
    assert.equal(server.threads.get('T-fast').archived, true, 'fast-root remains archived with its own record')
  } finally {
    release.resolve()
    await made?.linker.stop()
    bindings?.store.close()
    await records?.ctx.fiber.dispose().catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 5. Cold / new-instance restore: records live in DSH storageDomain and a new
//    plugin instance + adapter reuses the same original thread via resume.
// ---------------------------------------------------------------------------
await scenario('new instance restores from DSH storageDomain and reuses the original thread after thread/resume', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'v0313-archive-cold-'))
  const server = new FakeCodex()
  const { state, host } = makeHost()
  let bindings
  let records
  let made
  try {
    const adapterOld = standaloneAdapter(server)
    const first = await drainAdapter(adapterOld, 'cold-root', [user('OLD_HISTORY_ONLY')])
    assert.equal(first.kind, 'stop')
    const threadId = adapterOld.committedThreadId('cold-root')
    const exported = adapterOld.exportBindings()['cold-root']
    assert(threadId !== undefined && exported !== undefined && exported.threadId === threadId)
    const entries = [{ sessionId: 'cold-root', binding: exported, threadId, lastTurnId: exported.lastTurnId }]
    addSession(state, 'cold-root', {})

    bindings = await openBindings(dir, entries)
    records = await openRecords(dir)
    made = makeLinker({ host, bindings, records, server, adapters: [adapterOld] })
    state.archived.add('cold-root')
    made.linker.onArchived('cold-root')
    await made.linker.idle('cold-root')
    assert.equal(server.threads.get(threadId).archived, true)
    assert.deepEqual(records.store.get('cold-root').links, [{ sessionId: 'cold-root', threadId }])

    // Plugin instance 1 goes away while DSH keeps the archive mark and Codex
    // keeps the rollout archived.
    await made.linker.stop()
    made = undefined
    bindings.store.close()
    bindings = undefined
    await records.ctx.fiber.dispose()
    records = undefined

    // Brand-new instance reads its record from the same DSH storage root and
    // a cold adapter imports persisted bindings (restored=true).
    bindings = await openBindings(dir)
    records = await openRecords(dir)
    assert.equal(server.threads.get(threadId).archived, true, 'fake CLI stays archived across plugin restart')
    const adapterNew = standaloneAdapter(server)
    adapterNew.importBindings(bindings.store.getBindings())
    assert.equal(adapterNew.committedThreadId('cold-root'), threadId)
    made = makeLinker({ host, bindings, records, server, adapters: [adapterNew] })

    // threadSection was closed while DSH was archived: restore must skip before
    // starting the app-server and without touching the archived Codex thread.
    state.section = { name: '', usable: true }
    await made.linker.onUnarchiving('cold-root')
    assert.equal(made.ensureCalls(), 0, 'disabled threadSection skips restore before ensureServer')
    assert.equal(server.threadCalls('thread/unarchive').length, 0, 'disabled threadSection sends no thread/unarchive')
    assert.equal(server.threads.get(threadId).archived, true, 'thread stays archived while management is disabled')
    assert.deepEqual(records.store.get('cold-root')?.links, [{ sessionId: 'cold-root', threadId }], 'link is kept for a later enabled restore')
    assert(made.logger.debugs.some(line => line.includes('restore skipped cold-root: scope-changed')), 'scope skip is diagnosable')
    state.section = { name: 'DSH', usable: true }

    await made.linker.onUnarchiving('cold-root')
    state.archived.delete('cold-root')

    assert.deepEqual(server.threadCalls('thread/unarchive'), [threadId], 'cold instance restores the persisted original thread once after management is enabled again')
    assert.equal(server.threads.get(threadId).archived, false)
    assert.equal(server.threads.get(threadId).loaded, false)
    assert.equal(records.store.get('cold-root'), undefined, 'record removed after cold restore')

    const second = await drainAdapter(adapterNew, 'cold-root', [user('OLD_HISTORY_ONLY'), assistant('ok'), user('next')])
    assert.equal(second.kind, 'stop')
    assert.deepEqual(server.threadsStarted, [threadId], 'no new Codex thread for the restored session')
    assert.deepEqual(server.threadCalls('thread/resume'), [threadId], 'existing continuation path resumes the same thread exactly once')
    const thread = server.threads.get(threadId)
    assert.deepEqual(thread.turns.map(turn => turn.id), ['turn-1', 'turn-2'], 'original history plus appended turn on same thread')
    assert.equal(server.turnLog.length, 2)
    assert(server.turnLog[1].inputText.includes('next'), 'new turn reaches the original thread')
    assert(!server.turnLog[1].inputText.includes('OLD_HISTORY_ONLY'), 'restored continuation appends fresh input instead of replaying old history')
    const committed = adapterNew.exportBindings()['cold-root']
    assert(committed.threadId === threadId && committed.lastTurnId === 'turn-2', 'same thread commits the new turn')
    assert.equal(server.threadCalls('thread/delete').length, 0)
  } finally {
    await made?.linker.stop()
    bindings?.store.close()
    await records?.ctx.fiber.dispose().catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
})

async function warmRestoreSetup(label, adaptersFor) {
  const dir = mkdtempSync(join(tmpdir(), `v0313-archive-${label}-`))
  const server = new FakeCodex()
  const { state, host } = makeHost()
  const adapter = standaloneAdapter(server)
  const first = await drainAdapter(adapter, label, [user('OLD_HISTORY_ONLY')])
  assert.equal(first.kind, 'stop')
  const threadId = adapter.committedThreadId(label)
  const binding = adapter.exportBindings()[label]
  assert(threadId !== undefined && binding !== undefined)
  addSession(state, label, {})
  const entries = [{ sessionId: label, binding, threadId, lastTurnId: binding.lastTurnId }]
  const bindings = await openBindings(dir, entries)
  const records = await openRecords(dir)
  const made = makeLinker({ host, bindings, records, server, adapters: adaptersFor(adapter) })
  return { dir, server, state, adapter, threadId, bindings, records, made, label }
}

// ---------------------------------------------------------------------------
// 6. Hot restore: the same process's warm adapter cache must go back through
//    thread/resume + latest-turn verification, keeping the original binding.
// ---------------------------------------------------------------------------
await scenario('hot restore marks the warm adapter cache; next turn resumes and appends to the original thread', async () => {
  const h = await warmRestoreSetup('hot', adapter => [adapter])
  try {
    const { server, state, adapter, threadId, bindings, records, made, label } = h
    state.archived.add(label)
    made.linker.onArchived(label)
    await made.linker.idle(label)
    assert.equal(server.threads.get(threadId).archived, true)
    const exportedBefore = JSON.stringify(adapter.exportBindings())
    await made.linker.onUnarchiving(label)
    state.archived.delete(label)
    assert.equal(server.threads.get(threadId).archived, false)
    assert.equal(server.threads.get(threadId).loaded, false, 'native unarchive left the thread unloaded')
    assert.equal(adapter.committedThreadId(label), threadId, 'adapter still knows the committed original thread')
    assert.equal(JSON.stringify(adapter.exportBindings()), exportedBefore, 'binding snapshot kept untouched by restore')
    assert.equal(records.store.get(label), undefined)
    assert.equal(bindings.store.getBindings()[label].threadId, threadId)

    const finish = await drainAdapter(adapter, label, [user('OLD_HISTORY_ONLY'), assistant('ok'), user('next')])
    assert.equal(finish.kind, 'stop')
    assert.deepEqual(server.threadsStarted, [threadId], 'warm adapter did not start a replacement thread')
    assert.deepEqual(server.threadCalls('thread/resume'), [threadId], 'next turn went through existing thread/resume')
    const thread = server.threads.get(threadId)
    assert.deepEqual(thread.turns.map(turn => turn.id), ['turn-1', 'turn-2'])
    assert.equal(server.turnLog.length, 2)
    assert(server.turnLog[1].inputText.includes('next') && !server.turnLog[1].inputText.includes('OLD_HISTORY_ONLY'))
    const committed = adapter.exportBindings()[label]
    assert(committed.threadId === threadId && committed.lastTurnId === 'turn-2')
    assert.equal(server.threadCalls('thread/delete').length, 0)
  } finally {
    await h.made.linker.stop()
    h.bindings.store.close()
    await h.records.ctx.fiber.dispose().catch(() => {})
    rmSync(h.dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 7. Targeted negative control: with the resume mark missing (old wiring),
//    the same probe fails: native unarchive restored files only, so the warm
//    turn/start gets "thread not found". This proves the hot assertions bite.
// ---------------------------------------------------------------------------
await scenario('negative control: without the adapter resume mark, turn/start on the restored warm thread fails', async () => {
  const h = await warmRestoreSetup('negcontrol', () => [])
  try {
    const { server, state, adapter, threadId, records, made, label } = h
    state.archived.add(label)
    made.linker.onArchived(label)
    await made.linker.idle(label)
    await made.linker.onUnarchiving(label)
    state.archived.delete(label)
    assert.equal(server.threads.get(threadId).archived, false)
    assert.equal(server.threads.get(threadId).loaded, false)
    assert.equal(records.store.get(label), undefined, 'restore itself succeeded')
    const before = server.requests.length
    let finish
    let thrown
    try {
      finish = await drainAdapter(adapter, label, [user('OLD_HISTORY_ONLY'), assistant('ok'), user('next')])
    } catch (error) {
      thrown = error
    }
    const detail = `${thrown?.message ?? ''} ${finish?.failure?.message ?? ''} ${finish === undefined ? '' : JSON.stringify(finish)}`
    assert(/thread not found/.test(detail), 'missing resume mark must surface thread not found; got ' + detail)
    assert.equal(finish?.kind === 'stop', false, 'turn must not succeed on the unloaded thread')
    const after = server.requests.slice(before)
    assert(!after.some(entry => entry.method === 'thread/resume'), 'old wiring never resumes')
    assert.equal(server.threads.get(threadId).turns.length, 1, 'no new turn reached the unloaded thread')
    assert.equal(server.threadsStarted.length, 1)
  } finally {
    await h.made.linker.stop()
    h.bindings.store.close()
    await h.records.ctx.fiber.dispose().catch(() => {})
    rmSync(h.dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 8. Archive eligibility: only the currently confirmed managed thread in its
//    real section with the real latest completed turn, idle and provable.
// ---------------------------------------------------------------------------
await scenario('archive skips unmanaged, moved, busy, dirty, taken-over, externally archived and unconfirmed targets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'v0313-archive-eligibility-'))
  const server = new FakeCodex()
  const { state, host } = makeHost()
  const entries = [
    { sessionId: 'ext-root', threadId: 'T-ext', lastTurnId: 'turn-ext-1', alreadyArchived: true },
    { sessionId: 'moved-root', threadId: 'T-moved', lastTurnId: 'turn-moved-1', section: OTHER_SECTION },
    { sessionId: 'running-root', threadId: 'T-running', lastTurnId: 'turn-running-1' },
    { sessionId: 'dirty-root', threadId: 'T-dirty', lastTurnId: 'turn-dirty-1' },
    { sessionId: 'takeover-root', threadId: 'T-take', lastTurnId: 'turn-take-1' },
    { sessionId: 'active-root', threadId: 'T-active', lastTurnId: 'turn-active-1', statusType: 'active' },
    { sessionId: 'unconfirmed-root', threadId: 'T-unconf', lastTurnId: 'turn-unconf-1', placementOverrides: { confirmedCurrent: null } },
    { sessionId: 'suspended-root', threadId: 'T-susp', lastTurnId: 'turn-susp-1', placementOverrides: { status: 'suspended', suspendedReason: 'scope_changed', confirmedCurrent: null } },
    { sessionId: 'scope-root', threadId: 'T-scope', lastTurnId: 'turn-scope-1' },
    { sessionId: 'missing-root', threadId: 'T-missing', lastTurnId: 'turn-missing-1', addThread: false },
    { sessionId: 'ephemeral-root', threadId: 'T-eph', lastTurnId: 'turn-eph-1', ephemeral: true },
  ]
  // Ephemeral threads still have a real latest completed turn.
  seedManaged(server, null, entries, state)
  server.threads.get('T-take').turns = [{ id: 'external-advance', status: 'completed' }]
  server.addThread({ id: 'T-ext', archived: true, statusType: 'notLoaded' })
  for (const entry of entries) addSession(state, entry.sessionId, {})
  addSession(state, 'unmanaged-root', {})
  state.agentStatuses.set('running-root', 'running')
  let bindings
  let records
  let made
  try {
    bindings = await openBindings(dir, entries)
    records = await openRecords(dir)
    made = makeLinker({ host, bindings, records, server })
    bindings.coordinator.markAttemptDirty('dirty-root', 'T-dirty')

    state.archived.add('unmanaged-root')
    made.linker.onArchived('unmanaged-root')
    await made.linker.idle('unmanaged-root')
    assert.equal(made.ensureCalls(), 0, 'completely unmanaged archive never starts the app-server')
    assert.equal(server.requests.length, 0)
    assert.equal(records.store.get('unmanaged-root'), undefined)

    for (const rootId of ['ext-root', 'moved-root', 'running-root', 'dirty-root', 'takeover-root', 'active-root', 'unconfirmed-root', 'suspended-root', 'missing-root', 'ephemeral-root']) {
      state.archived.add(rootId)
      made.linker.onArchived(rootId)
      await made.linker.idle(rootId)
    }
    state.section = { name: 'OtherDSH', usable: true }
    state.archived.add('scope-root')
    made.linker.onArchived('scope-root')
    await made.linker.idle('scope-root')
    state.section = { name: 'DSH', usable: true }

    assert.deepEqual(server.threadCalls('thread/archive'), [], 'no ineligible target was archived')
    for (const rootId of ['ext-root', 'moved-root', 'running-root', 'dirty-root', 'takeover-root', 'active-root', 'unconfirmed-root', 'suspended-root', 'scope-root', 'missing-root', 'ephemeral-root']) {
      assert.equal(records.store.get(rootId), undefined, rootId + ' must not get a linkage record')
    }
    assert.equal(server.threads.get('T-ext').archived, true, 'externally archived thread left untouched')
    for (const id of ['T-moved', 'T-running', 'T-dirty', 'T-take', 'T-active', 'T-unconf', 'T-susp', 'T-scope', 'T-eph']) {
      assert.equal(server.threads.get(id).archived, false, id + ' stays live')
    }
    const debugText = made.logger.debugs.join('\n')
    for (const token of ['not-live', 'moved', 'busy', 'attempt-dirty', 'turn-mismatch', 'thread-active', 'unconfirmed', 'not-active', 'scope-changed', 'ephemeral']) {
      assert(debugText.includes(token), `diagnostic includes ${token}`)
    }
    // Only the store-managed candidates need the shared server's point reads.
    assert(made.ensureCalls() >= 1)
    assert.equal(server.threadCalls('thread/delete').length, 0)
  } finally {
    await made?.linker.stop()
    bindings?.store.close()
    await records?.ctx.fiber.dispose().catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 9. Restore only original, still-managed, still-archived threads. A single
//    moved / taken-over / failed / missing item does not block the rest.
// ---------------------------------------------------------------------------
await scenario('restore tolerates moved, taken-over, failed and missing sessions per item without touching wrong threads', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'v0313-archive-restore-safety-'))
  const server = new FakeCodex()
  const { state, host } = makeHost()
  const entries = [
    { sessionId: 'root', threadId: 'T-root', lastTurnId: 'turn-root-1' },
    { sessionId: 'child-moved', threadId: 'T-mov', lastTurnId: 'turn-mov-1' },
    { sessionId: 'child-takeover', threadId: 'T-take', lastTurnId: 'turn-take-1' },
    { sessionId: 'child-fail', threadId: 'T-fail', lastTurnId: 'turn-fail-1' },
    { sessionId: 'child-ok', threadId: 'T-ok', lastTurnId: 'turn-ok-1' },
    { sessionId: 'child-gone', threadId: 'T-gone', lastTurnId: 'turn-gone-1' },
  ]
  seedManaged(server, null, entries, state)
  addSession(state, 'root', {})
  for (const id of ['child-moved', 'child-takeover', 'child-fail', 'child-ok', 'child-gone']) addSession(state, id, { origin: 'subagent', parentSession: 'root' })
  state.descendants.set('root', ['child-moved', 'child-takeover', 'child-fail', 'child-ok', 'child-gone'].map(id => threadRow(state, id, 'root')))
  let bindings
  let records
  let made
  try {
    bindings = await openBindings(dir, entries)
    records = await openRecords(dir)
    made = makeLinker({ host, bindings, records, server })
    state.archived.add('root')
    made.linker.onArchived('root')
    await made.linker.idle('root')
    assert.equal(records.store.get('root').links.length, 6)
    assert.equal(server.threadCalls('thread/archive').length, 6)
    const bindingText = JSON.stringify(bindings.store.getBindings())

    // Manual changes after archive: moved in Codex, another client advanced the
    // thread, host unarchive fails for one, and a third-party recycle bin moved
    // the child's DSH logs away.
    server.threads.get('T-mov').section = OTHER_SECTION
    server.threads.get('T-take').turns = [{ id: 'manual-takeover', status: 'completed' }]
    server.failUnarchive.set('T-fail', 'thread/unarchive failed: -32600 simulated unarchive failure')
    state.sessions.delete('child-gone'); state.live.delete('child-gone')

    await made.linker.onUnarchiving('root')
    state.archived.delete('root')

    assert.deepEqual(server.threadCalls('thread/unarchive'), ['T-root', 'T-fail', 'T-ok'], 'only eligible archived rows are sent unarchive; failed attempt does not stop later items')
    assert.equal(server.threads.get('T-root').archived, false)
    assert.equal(server.threads.get('T-ok').archived, false)
    for (const id of ['T-mov', 'T-take', 'T-fail', 'T-gone']) assert.equal(server.threads.get(id).archived, true, id + ' is not restored by mistake')
    assert.equal(server.threads.get('T-mov').section.id, OTHER_SECTION.id, 'manually moved thread stays where the user put it')
    assert.equal(server.threads.get('T-take').turns.at(-1).id, 'manual-takeover', 'manually taken-over thread history untouched')
    const remaining = records.store.get('root')
    assert(remaining !== undefined && remaining.rootSessionId === 'root')
    assert.deepEqual(remaining.links.map(link => link.sessionId), ['child-moved', 'child-takeover', 'child-fail', 'child-gone'], 'unsuccessful items keep their minimal link for a later root cycle')
    assert(JSON.stringify(bindings.store.getBindings()) === bindingText, 'bindings untouched by partial restore')
    const warningText = made.logger.warnings.join('\n')
    assert(warningText.includes('thread unarchive failed for child-fail'), 'short actionable failure diagnostic')
    assert(warningText.includes('restore skipped child-gone: session-missing'), 'missing DSH session diagnostic')
    assert.equal(server.threadCalls('thread/delete').length, 0)
  } finally {
    await made?.linker.stop()
    bindings?.store.close()
    await records?.ctx.fiber.dispose().catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 10. A DSH unarchive cleanup action after third-party log removal must not
//     restore anything or start the CLI.
// ---------------------------------------------------------------------------
await scenario('unarchive cleanup for a root whose DSH logs were moved away restores nothing and starts no CLI', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'v0313-archive-gone-root-'))
  const server = new FakeCodex()
  const { state, host } = makeHost()
  const entries = [
    { sessionId: 'gone-root', threadId: 'T-gonr', lastTurnId: 'turn-gonr-1' },
    { sessionId: 'gone-child', threadId: 'T-gonc', lastTurnId: 'turn-gonc-1' },
  ]
  seedManaged(server, null, entries, state)
  addSession(state, 'gone-root', {})
  addSession(state, 'gone-child', { origin: 'subagent', parentSession: 'gone-root' })
  state.descendants.set('gone-root', [threadRow(state, 'gone-child', 'gone-root')])
  let bindings
  let records
  let made
  let made2
  try {
    bindings = await openBindings(dir, entries)
    records = await openRecords(dir)
    made = makeLinker({ host, bindings, records, server })
    state.archived.add('gone-root')
    made.linker.onArchived('gone-root')
    await made.linker.idle('gone-root')
    assert.equal(records.store.get('gone-root').links.length, 2)

    // Third-party recycle bin moved both DSH logs while the archive mark lingers.
    state.sessions.clear(); state.live.clear()
    const log2 = makeLogger()
    made2 = makeLinker({ host, bindings, records, server, logger: log2 })
    await made2.linker.onUnarchiving('gone-root')
    state.archived.delete('gone-root')
    assert.equal(made2.ensureCalls(), 0, 'no CLI for an unarchive cleanup without a live/stored root session')
    assert.equal(server.calls('thread/unarchive').length, 0, 'no thread is restored for a vanished root')
    for (const id of ['T-gonr', 'T-gonc']) assert.equal(server.threads.get(id).archived, true)
    assert.equal(records.store.get('gone-root').links.length, 2, 'records untouched when root cannot be proven to exist')
    assert(log2.warnings.some(line => line.includes('root-session-missing')), 'diagnostic names the missing root session')
  } finally {
    await made2?.linker.stop()
    await made?.linker.stop()
    bindings?.store.close()
    await records?.ctx.fiber.dispose().catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 11. Per-item archive failure: only successful native archives are recorded.
// ---------------------------------------------------------------------------
await scenario('archive failure on one item leaves no record for it and does not stop siblings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'v0313-archive-failure-'))
  const server = new FakeCodex()
  const { state, host } = makeHost()
  const entries = [
    { sessionId: 'f-root', threadId: 'T-froot', lastTurnId: 'turn-froot-1' },
    { sessionId: 'f-bad', threadId: 'T-fbad', lastTurnId: 'turn-fbad-1' },
    { sessionId: 'f-good', threadId: 'T-fgood', lastTurnId: 'turn-fgood-1' },
  ]
  seedManaged(server, null, entries, state)
  addSession(state, 'f-root', {})
  addSession(state, 'f-bad', { origin: 'subagent', parentSession: 'f-root' })
  addSession(state, 'f-good', { origin: 'subagent', parentSession: 'f-root' })
  state.descendants.set('f-root', [threadRow(state, 'f-bad', 'f-root'), threadRow(state, 'f-good', 'f-root')])
  server.failArchive.set('T-fbad', 'thread/archive failed: -32600 simulated archive failure')
  let bindings
  let records
  let made
  try {
    bindings = await openBindings(dir, entries)
    records = await openRecords(dir)
    made = makeLinker({ host, bindings, records, server })
    state.archived.add('f-root')
    made.linker.onArchived('f-root')
    await made.linker.idle('f-root')
    assert.deepEqual(server.threadCalls('thread/archive'), ['T-froot', 'T-fbad', 'T-fgood'], 'each eligible candidate attempted once')
    assert.equal(server.threads.get('T-froot').archived, true)
    assert.equal(server.threads.get('T-fbad').archived, false, 'failed archive stays live')
    assert.equal(server.threads.get('T-fgood').archived, true)
    assert.deepEqual(records.store.get('f-root').links, [
      { sessionId: 'f-root', threadId: 'T-froot' },
      { sessionId: 'f-good', threadId: 'T-fgood' },
    ], 'record keeps only threads whose native archive succeeded')
    assert(made.logger.warnings.some(line => line.includes('thread archive failed for f-bad')), 'failure diagnostic names the item')

    await made.linker.onUnarchiving('f-root')
    state.archived.delete('f-root')
    assert.deepEqual(server.threadCalls('thread/unarchive'), ['T-froot', 'T-fgood'], 'restore only recorded successful threads')
    assert.equal(server.threads.get('T-fbad').archived, false)
    assert.equal(records.store.get('f-root'), undefined)
  } finally {
    await made?.linker.stop()
    bindings?.store.close()
    await records?.ctx.fiber.dispose().catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 12. Storage unavailable / record write failure: no silent archive, no CLI
//     start when linkage cannot be recorded, short diagnostics.
// ---------------------------------------------------------------------------
await scenario('storage unavailable or record write failure never archives silently and reports a diagnostic', async () => {
  {
    const dir = mkdtempSync(join(tmpdir(), 'v0313-archive-nostore-'))
    const server = new FakeCodex()
    const { state, host } = makeHost()
    const entries = [{ sessionId: 's-root', threadId: 'T-sroot', lastTurnId: 'turn-sroot-1' }]
    seedManaged(server, null, entries, state)
    addSession(state, 's-root', {})
    let bindings
    let made
    try {
      bindings = await openBindings(dir, entries)
      const log = makeLogger()
      made = makeLinker({ host, bindings, server, recordsProvider: async () => undefined, logger: log })
      state.archived.add('s-root')
      made.linker.onArchived('s-root')
      await made.linker.idle('s-root')
      assert.equal(made.ensureCalls(), 0, 'no app-server when the link store is unavailable')
      assert.equal(server.requests.length, 0)
      assert.equal(server.threads.get('T-sroot').archived, false)
      assert(log.warnings.some(line => line.includes('archive link storage unavailable for s-root')))
      await made.linker.onUnarchiving('s-root')
      assert.equal(made.ensureCalls(), 0)
      assert.equal(server.requests.length, 0)
    } finally {
      await made?.linker.stop()
      bindings?.store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
  {
    const dir = mkdtempSync(join(tmpdir(), 'v0313-archive-putfail-'))
    const server = new FakeCodex()
    const { state, host } = makeHost()
    const entries = [{ sessionId: 'p-root', threadId: 'T-proot', lastTurnId: 'turn-proot-1' }]
    seedManaged(server, null, entries, state)
    addSession(state, 'p-root', {})
    let bindings
    let made
    try {
      bindings = await openBindings(dir, entries)
      const log = makeLogger()
      const failing = {
        get: () => undefined,
        put: async () => { throw new Error('simulated record write failure') },
        delete: async () => {},
      }
      made = makeLinker({ host, bindings, server, recordsProvider: async () => failing, logger: log })
      state.archived.add('p-root')
      made.linker.onArchived('p-root')
      await made.linker.idle('p-root')
      assert.deepEqual(server.threadCalls('thread/archive'), ['T-proot'], 'native archive was attempted')
      assert.deepEqual(server.threadCalls('thread/unarchive'), ['T-proot'], 'failed record write rolls back the native archive')
      assert.equal(server.threads.get('T-proot').archived, false, 'no orphan archived thread remains without a link record')
      assert(log.warnings.some(line => line.includes('record could not be saved for p-root')), 'record write failure is diagnosable')
    } finally {
      await made?.linker.stop()
      bindings?.store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
})


// ---------------------------------------------------------------------------
// 13. Real rc.5 lifecycle regression: the storageDomain service arrives AFTER
//     plugin apply (as in the installed host). The plugin must still build the
//     linker inside ctx.inject, subscribe host events and persist through the
//     real DSH storageDomain. Runs the actual plugin entry with a fake CLI.
// ---------------------------------------------------------------------------
const WIRE_FAKE_CODEX = String.raw`#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
import readline from 'node:readline'
if (process.argv.includes('--version')) { console.log('codex-cli 0.180.0'); process.exit(0) }
const trace = process.env.V0313_WIRE_TRACE
const seed = JSON.parse(process.env.V0313_WIRE_THREADS || '{}')
const threads = new Map()
for (const [id, info] of Object.entries(seed)) {
  threads.set(id, {
    id, archived: false, loaded: true, statusType: 'idle', ephemeral: false,
    section: info.sectionId ? { id: info.sectionId, name: info.sectionName || 'DSH' } : null,
    turns: (info.turns || (info.lastTurnId ? [{ id: info.lastTurnId, status: 'completed' }] : [])).map(t => ({ ...t })),
  })
}
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n')
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', line => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (message.id === undefined || typeof message.method !== 'string') return
  const { id, method, params = {} } = message
  if (trace) appendFileSync(trace, JSON.stringify({ method, params }) + '\n')
  try {
    if (method === 'initialize') return send({ id, result: { userAgent: 'codex-cli/0.180.0' } })
    if (method === 'model/list') return send({ id, result: { data: [], nextCursor: null } })
    if (method === 'thread/list') {
      const wanted = Array.isArray(params.includedThreadIds) ? params.includedThreadIds : []
      const archived = params.archived === true
      const data = []
      for (const thread of threads.values()) {
        if (!wanted.includes(thread.id) || thread.archived !== archived) continue
        data.push({ id: thread.id, ephemeral: thread.ephemeral, status: { type: thread.statusType }, section: thread.section ? { id: thread.section.id, name: thread.section.name } : null })
      }
      return send({ id, result: { data, nextCursor: null } })
    }
    if (method === 'thread/turns/list') {
      const thread = threads.get(params.threadId)
      if (!thread) throw new Error('thread not found: ' + params.threadId)
      const rows = [...thread.turns].reverse().slice(0, typeof params.limit === 'number' ? params.limit : thread.turns.length)
      return send({ id, result: { data: rows.map(turn => ({ id: turn.id, status: turn.status })) } })
    }
    if (method === 'thread/archive') {
      const thread = threads.get(params.threadId)
      if (!thread || thread.archived) throw new Error('no rollout found for thread id ' + params.threadId)
      thread.archived = true; thread.loaded = false; thread.statusType = 'notLoaded'
      return send({ id, result: {} })
    }
    if (method === 'thread/unarchive') {
      const thread = threads.get(params.threadId)
      if (!thread || !thread.archived) throw new Error('no archived rollout found for thread id ' + params.threadId)
      thread.archived = false; thread.loaded = false; thread.statusType = 'notLoaded'
      return send({ id, result: { thread: { id: thread.id } } })
    }
    if (method === 'turn/interrupt' || method === 'thread/name/set' || method === 'thread/readState/update') return send({ id, result: {} })
    throw new Error('unsupported fixture method ' + method)
  } catch (error) {
    send({ id, error: { code: -32600, message: error.message } })
  }
})
process.on('SIGTERM', () => process.exit(0))
process.on('SIGINT', () => process.exit(0))
`

await scenario('late storageDomain registration (real rc.5 order) still opens the link domain and handles host archive/restore events', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'v0313-archive-wiring-'))
  const tracePath = join(dir, 'trace.jsonl')
  const binPath = join(dir, 'fake-codex.mjs')
  const storageRoot = join(dir, 'domain')
  const bindingsFile = join(dir, 'bindings.json')
  const threadId = 'T-wire', lastTurnId = 'turn-wire-1', sessionId = 'wire-child', rootId = 'wire-root'
  mkdirSync(storageRoot, { recursive: true })
  writeFileSync(binPath, WIRE_FAKE_CODEX, { mode: 0o755 })
  writeBindingStore(bindingsFile, [{ sessionId, threadId, lastTurnId }])
  const savedEnv = { bindings: process.env.DSH_CODEXCLI_BINDINGS, trace: process.env.V0313_WIRE_TRACE, threads: process.env.V0313_WIRE_THREADS }
  process.env.DSH_CODEXCLI_BINDINGS = bindingsFile
  process.env.V0313_WIRE_TRACE = tracePath
  process.env.V0313_WIRE_THREADS = JSON.stringify({ [threadId]: { sectionId: SECTION.id, sectionName: SECTION.name, lastTurnId } })
  const ctx = new Context()
  const registered = []
  const { state } = makeHost()
  addSession(state, rootId, {})
  addSession(state, sessionId, { origin: 'subagent', parentSession: rootId })
  state.descendants.set(rootId, [threadRow(state, sessionId, rootId)])
  const readTrace = () => existsSync(tracePath) ? readFileSync(tracePath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  let disposed = false
  try {
    ctx.provide('llm', {
      registerAdapter: (providers, adapter) => { registered.push({ providers, adapter }); return () => {} },
      registerConfigurableProviders: () => () => {},
    })
    ctx.provide('sessions', { get: id => state.live.has(id) ? { header: state.sessions.get(id) } : undefined })
    ctx.provide('sessionPersistence', { stat: async id => { const header = state.sessions.get(id); return header === undefined ? undefined : { header } } })
    ctx.provide('subagents', { listDescendants: async id => state.descendants.get(id) ?? [] })
    ctx.provide('workspaceRegistry', { get archivedSessionIds() { return [...state.archived] } })
    ctx.provide('agents', { get: () => undefined })
    const { apply } = await import('../../lib/index.js')
    const getters = {
      codexBin: { get: () => binPath }, cwd: { get: () => undefined },
      modelCacheTtlMinutes: { get: () => 60 }, idleRecycleMinutes: { get: () => 10 }, maxThreads: { get: () => 8 },
      models: { get: () => [] }, threadSection: { get: () => 'DSH' }, injectThirdPartyProfile: { get: () => false },
      refreshToken: { get: () => 0 }, routes: { get: () => ({ 'codex-cli-work': { displayName: 'Work only', tools: false, serviceTier: 'default', mode: 'chat' } }) },
    }
    // At this exact moment storageDomain is NOT available, like the installed host.
    assert.equal(ctx.get('storageDomain'), undefined)
    apply(ctx, getters)
    assert.equal(registered.length, 1)
    state.archived.add(rootId)
    // The real host loads storageDomain later; ctx.inject must deliver it.
    await ctx.plugin(Storage)
    await ctx.plugin(storageJson, { root: storageRoot })
    await ctx.plugin(storageDomain, { backend: 'json' })
    let opened = false
    for (let index = 0; index < 200; index += 1) {
      if (ctx.get('storageDomain').get(archiveLinkDomain.name) !== undefined) { opened = true; break }
      await tick(10)
    }
    assert.equal(opened, true, 'archive link domain opened after the late storageDomain service arrived')
    await tick(50)

    await ctx.parallel('workspace/session-archived', { sessionId: rootId })
    let archivedCall
    for (let index = 0; index < 200; index += 1) {
      archivedCall = readTrace().find(entry => entry.method === 'thread/archive')
      if (archivedCall !== undefined) break
      await tick(10)
    }
    assert(archivedCall !== undefined && archivedCall.params.threadId === threadId, 'host archive event reached native thread/archive for the managed thread')
    // The archive follow-up is asynchronous; the root record appears after the native acknowledgement.
    const linkDomain = ctx.get('storageDomain').get(archiveLinkDomain.name)
    let stored
    for (let index = 0; index < 200; index += 1) {
      stored = linkDomain.table('roots').get(rootId)
      if (stored !== undefined) break
      await tick(10)
    }
    assert.deepEqual(stored?.links, [{ sessionId, threadId }], 'successful linkage persisted through the real DSH storageDomain')
    assert.equal(readTrace().filter(entry => entry.method === 'thread/archive' && entry.params.threadId === threadId).length, 1)

    // Host unarchiving is awaited before it removes the DSH archive mark.
    await ctx.parallel('workspace/session-unarchiving', { sessionId: rootId })
    state.archived.delete(rootId)
    assert.deepEqual(readTrace().filter(entry => entry.method === 'thread/unarchive').map(entry => entry.params.threadId), [threadId], 'host unarchiving restored the linked thread once')
    assert.equal(linkDomain.table('roots').get(rootId), undefined, 'successful restore cleared the stored root record')
  } finally {
    if (!disposed) {
      disposed = true
      await ctx.fiber.dispose().catch(() => {})
      await tick(50)
    }
    if (savedEnv.bindings === undefined) delete process.env.DSH_CODEXCLI_BINDINGS; else process.env.DSH_CODEXCLI_BINDINGS = savedEnv.bindings
    if (savedEnv.trace === undefined) delete process.env.V0313_WIRE_TRACE; else process.env.V0313_WIRE_TRACE = savedEnv.trace
    if (savedEnv.threads === undefined) delete process.env.V0313_WIRE_THREADS; else process.env.V0313_WIRE_THREADS = savedEnv.threads
    rmSync(dir, { recursive: true, force: true })
  }
})

if (failed > 0) {
  console.error(`\n${failed} v0.3.13 archive check(s) FAILED`)
  process.exitCode = 1
} else {
  console.log('\nALL PASS v0.3.13 archive link checks')
}
