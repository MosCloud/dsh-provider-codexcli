#!/usr/bin/env node
// Does one DSH session stay one codex thread?
//
// The defect: an idle binding used to be dropped, so the next turn started a second
// thread — a second conversation in the Codex app, and a cold full-transcript turn that
// loses the prompt prefix. The fix keeps the binding and resumes it, falling back to a
// new thread when the old one is gone.
//
// Every assertion reads what the adapter actually put on the wire (`turn/start`'s input)
// and what it recorded in the binding, because a resume that "succeeded" while the turn
// carried the wrong payload looks exactly like a working one from the outside.
//
// Run: node probe/scripts/9c-resume-binding-check.mjs
import { CodexChatAdapter } from '../../lib/adapter.js'
import { turnEnvironmentPreface } from '../../lib/request-projection.js'
import { validateNotification, validateRequest, validateResponse } from '../../scripts/lib/codex-schema.mjs'
import { threadResumeResponse, threadStartResponse } from '../../scripts/lib/codex-fixtures.mjs'

let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}

/**
 * A server that records what it was asked and answers from a script.
 *
 * `resumeFails` makes `thread/resume` reject the way a deleted thread does; everything
 * else answers with the shape the adapter expects.
 */
function makeServer({ resumeFails = false } = {}) {
  let seq = 0
  const calls = []
  const threads = new Set()
  const listeners = []
  const emit = (method, params) => { for (const listener of listeners) listener(method, params) }
  const latestByThread = new Map()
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
        threads.add(id)
        return checkedResponse(method, threadStartResponse(id, {
          ephemeral: params.ephemeral === true,
        }))
      }
      if (method === 'thread/resume') {
        if (resumeFails) throw new Error(`thread not found: ${params.threadId}`)
        if (!threads.has(params.threadId)) throw new Error(`thread not found: ${params.threadId}`)
        return checkedResponse(method, threadResumeResponse(params.threadId, { ephemeral: false }))
      }
      if (method === 'thread/delete') {
        threads.delete(params.threadId)
        latestByThread.delete(params.threadId)
        return checkedResponse(method, {})
      }
      if (method === 'thread/turns/list') {
        const latest = latestByThread.get(params.threadId)
        return checkedResponse(method, {
          data: latest === undefined ? [] : [{ id: latest.id, status: latest.status, items: [] }],
        })
      }
      if (method === 'turn/start') {
        const turnId = `turn-${calls.length}`
        // Answer on the next macrotask, once the adapter is listening: the stream ends
        // when the notification arrives, not when the request returns.
        setTimeout(() => {
          emit('item/agentMessage/delta', { threadId: params.threadId, turnId, itemId: 'item-1', delta: 'ok' })
          latestByThread.set(params.threadId, { id: turnId, status: 'completed' })
          emit('turn/completed', { threadId: params.threadId, turn: { id: turnId, status: 'completed', items: [] } })
        }, 0)
        return checkedResponse(method, { turn: { id: turnId, status: 'inProgress', items: [] } })
      }
      if (method === 'threadSection/list') return checkedResponse(method, { data: [] })
      if (method === 'threadSection/create') return checkedResponse(method, { section: { id: 'section-1', name: 'DSH' } })
      if (method === 'thread/section/move') return checkedResponse(method, {})
      return {}
    },
  }
  return server
}

/** One adapter over a stub child, with the knobs this check needs. */
function makeAdapter(server, { idleRecycleMs = 1_000, maxThreads = 8, threadSection = '' } = {}) {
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
    },
    30_000,
    { warn: () => {}, debug: () => {} },
  )
}

const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
const assistant = text => ({ role: 'assistant', content: [{ type: 'text', text }] })

/** Drain one turn; the stub answers immediately. */
async function turn(adapter, messages, sessionId) {
  for await (const _chunk of adapter.stream({ model: 'gpt-6.3-astra', messages, sessionId })) { /* drain */ }
}

const turnsStarted = server => server.calls.filter(call => call.method === 'turn/start')
const threadStarts = server => server.calls.filter(call => call.method === 'thread/start')
const resumes = server => server.calls.filter(call => call.method === 'thread/resume')
const deletes = server => server.calls.filter(call => call.method === 'thread/delete')
const inputOf = call => call.params?.input?.[0]?.text ?? ''
const ENV = body => `${turnEnvironmentPreface({ mode: 'read-only', cwd: '/tmp' })}\n\n${body}`

// --- 1. an idle binding is resumed, not replaced ---------------------------------
{
  const server = makeServer()
  const adapter = makeAdapter(server, { idleRecycleMs: 50 })
  await turn(adapter, [user('first question')], 'session-idle')
  await turn(adapter, [user('first question'), assistant('ok'), user('second question')], 'session-idle')
  // Idle past the window: the binding must survive as detached, not be dropped.
  await new Promise(resolve => setTimeout(resolve, 120))
  await turn(adapter, [
    user('first question'), assistant('ok'),
    user('second question'), assistant('ok'),
    user('third question'),
  ], 'session-idle')

  const starts = threadStarts(server)
  const resumed = resumes(server)
  const turns = turnsStarted(server)
  check(starts.length === 1, 'one thread for the whole session', `${starts.length} thread/start`)
  check(resumed.length === 1, 'the idle binding was resumed', `${resumed.length} thread/resume`)
  check(resumed[0]?.params?.excludeTurns === true, 'resume does not pull the history back')
  check(turns.length === 3, 'all three turns ran', `${turns.length}`)
  check(new Set(turns.map(call => call.params.threadId)).size === 1, 'every turn used the same thread',
    [...new Set(turns.map(call => call.params.threadId))].join(', '))
  check(inputOf(turns[2]) === ENV('third question'), 'the resumed turn carried only the new question',
    JSON.stringify(inputOf(turns[2]).slice(0, 60)))
  check(deletes(server).length === 0, 'nothing was deleted')
}

// --- 2. a thread that cannot be resumed falls back to a fresh one -----------------
{
  const server = makeServer({ resumeFails: true })
  const adapter = makeAdapter(server, { idleRecycleMs: 50 })
  await turn(adapter, [user('first question')], 'session-gone')
  await new Promise(resolve => setTimeout(resolve, 120))
  await turn(adapter, [user('first question'), assistant('ok'), user('second question')], 'session-gone')

  const starts = threadStarts(server)
  const turns = turnsStarted(server)
  check(resumes(server).length === 1, 'a resume was attempted first', `${resumes(server).length}`)
  check(starts.length === 2, 'the fallback started a second thread', `${starts.length} thread/start`)
  check(turns.length === 2, 'both turns ran', `${turns.length}`)
  check(turns[1]?.params.threadId === 'thread-2', 'the fallback turn used the new thread', String(turns[1]?.params.threadId))
  // The one thing that must never regress: the new thread gets the whole transcript,
  // not the increment the old binding had earned.
  check(inputOf(turns[1]).includes("Assistant: ok"), 'the fresh thread received the whole transcript',
    JSON.stringify(inputOf(turns[1]).slice(0, 70)))
  check(deletes(server).length === 0, 'the old thread was not deleted — it is the reader\'s conversation')
}

// --- 3. the binding map stays bounded, oldest first -------------------------------
{
  const server = makeServer()
  const adapter = makeAdapter(server, { idleRecycleMs: 50, maxThreads: 2 })
  for (const name of ['a', 'b']) await turn(adapter, [user(`question ${name}`)], `session-${name}`)
  await new Promise(resolve => setTimeout(resolve, 80))
  // A third session pushes the map over its ceiling; the sweep runs on the next lookup.
  await turn(adapter, [user('question c')], 'session-c')
  await turn(adapter, [user('question c'), assistant('ok'), user('again c')], 'session-c')

  const bound = () => adapter.threads?.size ?? -1
  check(bound() <= 2, 'the binding map never exceeds maxThreads', `${bound()}`)
  // "a" was the oldest and the sweep is not allowed to evict the session it is running
  // for, so coming back to "a" has to start a thread rather than resume one.
  const before = resumes(server).length
  await turn(adapter, [user('question a'), assistant('ok'), user('again a')], 'session-a')
  check(resumes(server).length === before, 'the evicted binding did not resume',
    `${resumes(server).length - before} resume(s)`)
  check(threadStarts(server).length === 4, 'the evicted session started a fresh thread',
    `${threadStarts(server).length}`)
  const input = inputOf(turnsStarted(server).at(-1))
  check(input.includes('Assistant: ok'), 'and it received the whole transcript', JSON.stringify(input.slice(0, 50)))
}

// --- 4. a turn in flight is never evicted ----------------------------------------
//
// The sweep only runs on a lookup, so this needs a third session to force one *after*
// the map is over its ceiling. Two sessions are not enough: the sweep would never reach
// the victim-selection loop and the assertion would pass on a broken build.
{
  const server = makeServer()
  const adapter = makeAdapter(server, { idleRecycleMs: 1, maxThreads: 1 })
  const slow = adapter.stream({ model: 'gpt-6.3-astra', messages: [user('slow question')], sessionId: 'session-slow' })
  await slow.next()
  // "other" fills the map past the ceiling; "third" is the lookup that runs the sweep
  // while "slow" is still mid-turn and has the oldest lastUsed of the three.
  await turn(adapter, [user('other question')], 'session-other')
  await turn(adapter, [user('third question')], 'session-third')
  const slowStillBound = adapter.threads?.has('session-slow') === true
  await slow.return(undefined)
  check(slowStillBound, 'a session mid-turn keeps its binding', String(adapter.threads?.has('session-slow')))
  // `maxThreads` is a soft ceiling: the sweep runs before the new thread is added, so one
  // extra entry is the expected transient, not a leak.
  check((adapter.threads?.size ?? 99) <= 2, 'and the map stays within one of the ceiling',
    `${adapter.threads?.size}`)
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
