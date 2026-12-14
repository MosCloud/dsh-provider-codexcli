#!/usr/bin/env node
// Do the bindings survive a restart, and is a restored one still trusted correctly?
//
// Two things are checked that the in-process suite cannot see: that a binding written by
// one process is adopted by the next (so one session stays one codex thread across a
// restart), and that a restored counter is corrected against the thread instead of being
// trusted — a wrong count silently duplicates or drops history.
//
// Run: node probe/scripts/9d-binding-persistence-check.mjs
import { CodexChatAdapter } from '../../lib/adapter.js'
import { bindingsPath, loadBindings, saveBindings } from '../../lib/bindings.js'
import { rmSync, writeFileSync } from 'node:fs'

const FILE = '/tmp/codexcli-bindings-check.json'
process.env.DSH_CODEXCLI_BINDINGS = FILE

let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}

/** A stub child that can answer `thread/turns/list` with a fixed history size. */
function makeServer({ resumeFails = false, threadUserMessages = 1, pageSize = 0 } = {}) {
  let seq = 0
  const calls = []
  const listeners = []
  const emit = (method, params) => { for (const listener of listeners) listener(method, params) }
  return {
    running: true,
    userAgent: 'stub/0.0.0',
    calls,
    onNotification(handler) {
      listeners.push(handler)
      return () => { const at = listeners.indexOf(handler); if (at >= 0) listeners.splice(at, 1) }
    },
    async request(method, params) {
      calls.push({ method, params })
      if (method === 'thread/start') { seq += 1; return { thread: { id: `thread-${seq}` } } }
      if (method === 'thread/resume') {
        if (resumeFails) throw new Error(`thread not found: ${params.threadId}`)
        return { thread: { id: params.threadId } }
      }
      if (method === 'thread/turns/list') {
        // `pageSize > 0` models a paged listing: the history is split across turns and a
        // cursor walks them. A reader that stops at the first page undercounts, and the
        // next turn then resends messages the thread already holds.
        const size = pageSize > 0 ? pageSize : threadUserMessages
        // The real cursor is an opaque string; the fixture must not hand back a number,
        // or it would pass a check the wire never satisfies.
        const cursor = params.cursor === undefined ? 0 : Number(params.cursor)
        const slice = Array.from({ length: Math.max(0, Math.min(size, threadUserMessages - cursor)) },
          () => ({ type: 'userMessage' }))
        const next = cursor + size < threadUserMessages ? String(cursor + size) : null
        return { data: [{ items: slice }], nextCursor: next }
      }
      if (method === 'turn/start') {
        const turnId = `turn-${calls.length}`
        setTimeout(() => {
          emit('item/agentMessage/delta', { threadId: params.threadId, turnId, delta: 'ok' })
          emit('turn/completed', { threadId: params.threadId, turnId, turn: { id: turnId, status: 'completed', items: [] } })
        }, 0)
        return { turn: { id: turnId } }
      }
      return {}
    },
  }
}

function makeAdapter(server, { idleRecycleMs = 50 } = {}) {
  return new CodexChatAdapter(
    { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
    () => server,
    {},
    {
      cwd: () => '/tmp',
      idleRecycleMs: () => idleRecycleMs,
      maxThreads: () => 32,
      enabledModels: () => [],
      threadSection: () => '',
      ensureServer: async () => server,
      serverStopNotice: () => undefined,
    },
    30_000,
    { warn: () => {}, debug: () => {} },
  )
}

const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
const assistant = text => ({ role: 'assistant', content: [{ type: 'text', text }] })
const turn = async (adapter, messages, sessionId) => {
  for await (const _chunk of adapter.stream({ model: 'gpt-6.3-astra', messages, sessionId })) { /* drain */ }
}
const methodCalls = (server, method) => server.calls.filter(call => call.method === method)
const inputOf = call => call.params?.input?.[0]?.text ?? ''

// --- 1. a binding written by one process is adopted by the next -------------------
{
  rmSync(FILE, { force: true })
  const first = makeServer()
  const a = makeAdapter(first)
  await turn(a, [user('q1')], 'session-persist')
  await saveBindings(a.exportBindings())
  const stored = await loadBindings()
  check(Object.keys(stored).length === 1, 'the binding reached the file', `${Object.keys(stored).length} record(s)`)
  check(stored['session-persist']?.threadId === 'thread-1', 'it names the thread that was used',
    stored['session-persist']?.threadId ?? 'none')

  // A second process: fresh adapter, same file.
  const second = makeServer()
  const b = makeAdapter(second)
  b.importBindings(await loadBindings())
  await turn(b, [user('q1'), assistant('a1'), user('q2')], 'session-persist')
  check(methodCalls(second, 'thread/start').length === 0, 'a restart does not start a second thread',
    `${methodCalls(second, 'thread/start').length} thread/start`)
  check(methodCalls(second, 'thread/resume').length === 1, 'it resumes the stored thread',
    `${methodCalls(second, 'thread/resume').length}`)
  check(inputOf(methodCalls(second, 'turn/start')[0]) === 'q2', 'and sends only the new question',
    JSON.stringify(inputOf(methodCalls(second, 'turn/start')[0])))
}

// --- 2. a restored counter is corrected against the thread -------------------------
{
  rmSync(FILE, { force: true })
  // The file claims one message was sent; the thread actually holds three.
  writeFileSync(FILE, JSON.stringify({ v: 1, bindings: {
    'session-stale': { threadId: 'thread-x', sentUserMessages: 1, awaitingFirstTurn: false, lastUsed: Date.now() - 5_000 },
  } }))
  const server = makeServer({ threadUserMessages: 3, pageSize: 2 })
  const adapter = makeAdapter(server)
  adapter.importBindings(await loadBindings())
  // Four user messages in the session, three already in the thread: the fourth is what
  // the corrected count has to produce.
  await turn(adapter, [
    user('q1'), assistant('a1'), user('q2'), assistant('a2'), user('q3'), assistant('a3'), user('q4'),
  ], 'session-stale')

  const listings = methodCalls(server, 'thread/turns/list')
  check(listings.length === 2, 'every page of the history was read', `${listings.length} page(s)`)
  check(listings.every(call => call.params?.itemsView === 'full'), 'each page asked for the full view')
  const sent = inputOf(methodCalls(server, 'turn/start')[0])
  check(sent === 'q4', 'the turn carried what the thread had not seen', JSON.stringify(sent))
  check(methodCalls(server, 'thread/start').length === 0, 'the thread was kept, not replaced')
}

// --- 3. a stale record is dropped, a broken one is ignored ------------------------
{
  rmSync(FILE, { force: true })
  writeFileSync(FILE, JSON.stringify({ v: 1, bindings: {
    'session-old': { threadId: 'thread-old', sentUserMessages: 1, awaitingFirstTurn: false, lastUsed: Date.now() - 30 * 24 * 60 * 60 * 1000 },
  } }))
  check(Object.keys(await loadBindings()).length === 0, 'a month-old binding is dropped')

  writeFileSync(FILE, '{ this is not json')
  check(Object.keys(await loadBindings()).length === 0, 'a corrupt file is ignored, not thrown')
}

// --- 4. a restored binding whose thread is gone still falls back -------------------
{
  rmSync(FILE, { force: true })
  writeFileSync(FILE, JSON.stringify({ v: 1, bindings: {
    'session-dead': { threadId: 'thread-gone', sentUserMessages: 1, awaitingFirstTurn: false, lastUsed: Date.now() - 5_000 },
  } }))
  const server = makeServer({ resumeFails: true })
  const adapter = makeAdapter(server)
  adapter.importBindings(await loadBindings())
  await turn(adapter, [user('q1'), assistant('a1'), user('q2')], 'session-dead')
  check(methodCalls(server, 'thread/start').length === 1, 'a dead thread is replaced', `${methodCalls(server, 'thread/start').length}`)
  check(inputOf(methodCalls(server, 'turn/start')[0]).includes('a1'), 'and the replacement gets the whole transcript')
  check(methodCalls(server, 'thread/delete').length === 0, 'the old thread is left alone')
}

rmSync(FILE, { force: true })
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
