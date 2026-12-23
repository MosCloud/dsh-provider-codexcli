// What text a thread receives, and when.
//
// Three ways this went wrong, none of them visible without a fake child:
//   * the sent-message counter advanced before the turn was accepted, so a
//     rejected request consumed the message and the replayed attempt had nothing
//     left to send;
//   * a history with no *new* user message produced an empty prompt, which the
//     adapter filled with a lone "." — a question the reader never asked;
//   * the same message was appended to the thread again on a retry, leaving the
//     CLI with a user turn the session log knows nothing about.
//
// The rule the probe pins: a thread carries exactly the history the session has.
// Fresh text is appended; when there is nothing fresh (retry, regenerate, edit,
// compaction) the thread is rebuilt from the transcript instead.
import { statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateNotification, validateRequest, validateResponse } from '../../scripts/lib/codex-schema.mjs'
import { threadStartResponse } from '../../scripts/lib/codex-fixtures.mjs'
import { turnEnvironmentPreface } from '../../lib/request-projection.js'

// The probe drives the *built* adapter, so a stale `lib/` would happily pass while
// the source says something else. Refuse to run in that state.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
if (statSync(join(root, 'src/adapter.ts')).mtimeMs > statSync(join(root, 'lib/adapter.js')).mtimeMs) {
  console.log('FAIL  lib/adapter.js is older than src/adapter.ts — run the build first')
  process.exit(1)
}

const { CodexChatAdapter, DEFAULT_IDLE_TIMEOUT_MS } = await import('../../lib/adapter.js')

/** One codex child's request surface, reduced to what the adapter uses. */
class FakeServer {
  constructor() {
    this.turns = []
    this.threads = 0
    this.rejectTurns = 0
    this.failTurns = 0
    this.errorNoticeTurns = 0
    this.silentTurns = 0
    this.deleted = []
    this.rejectThreadStarts = 0
    this.running = true
    this.threadStartDelay = 0
    this.threadStarts = []
    this.hangTurns = 0
    this.malformedTurns = 0
    this.stuckTurns = 0
    this.stuckTurnDelay = 0
    this.waitForInterrupt = false
    this.completeOnInterrupt = false
    this.stops = 0
    this.interrupts = []
    this.handlers = new Set()
    this.latestByThread = new Map()
  }

  onNotification(handler) {
    const checked = (method, params) => {
      const invalid = validateNotification(method, params)
      if (invalid.length > 0) {
        failed += 1
        console.log(`FAIL  schema-invalid notification ${method}: ${invalid.join('; ')}`)
      }
      handler(method, params)
    }
    this.handlers.add(checked)
    return () => { this.handlers.delete(checked) }
  }

  emit(method, params) {
    for (const handler of [...this.handlers]) handler(method, params)
  }

  async stop() {
    this.stops += 1
  }

  async request(method, params, signal) {
    const invalid = validateRequest(method, params)
    if (invalid.length > 0) {
      failed += 1
      console.log(`FAIL  schema-invalid request ${method}: ${invalid.join('; ')}`)
    }
    if (method === 'thread/start') {
      if (this.rejectThreadStarts > 0) {
        this.rejectThreadStarts -= 1
        throw new Error('thread/start rejected')
      }
      if (this.threadStartDelay > 0) {
        await new Promise(resolve => { setTimeout(resolve, this.threadStartDelay) })
      }
      this.threads += 1
      this.threadStarts.push(params.model)
      return checkedResponse(method, threadStartResponse(`thread-${this.threads}`, {
        ephemeral: params.ephemeral === true,
      }))
    }
    if (method === 'turn/interrupt') {
      this.interrupts.push({ threadId: params.threadId, turnId: params.turnId })
      if (this.completeOnInterrupt) {
        setTimeout(() => {
          this.emit('item/agentMessage/delta', { threadId: params.threadId, turnId: params.turnId, itemId: 'item-1', delta: 'late' })
          this.emit('turn/completed', {
            threadId: params.threadId,
            turn: { id: params.turnId, status: 'completed', items: [] },
          })
        }, 0)
      }
      return checkedResponse(method, {})
    }
    if (method === 'thread/delete') {
      this.deleted.push(params.threadId)
      return checkedResponse(method, {})
    }
    if (method === 'thread/turns/list') {
      const latest = this.latestByThread.get(params.threadId)
      return checkedResponse(method, {
        data: latest === undefined ? [] : [{ id: latest.id, status: latest.status, items: [] }],
      })
    }
    if (method === 'turn/start') {
      if (this.rejectTurns > 0) {
        this.rejectTurns -= 1
        throw new Error('turn rejected by the child')
      }
      if (this.hangTurns > 0) {
        this.hangTurns -= 1
        // Accept the write and never answer: the shape that used to park a turn forever.
        this.turns.push({ threadId: params.threadId, text: inputText(params), model: params.model, hung: true })
        return await new Promise(() => {})
      }
      if (this.stuckTurns > 0) {
        this.stuckTurns -= 1
        const turnId = `turn-${this.turns.length + 1}`
        this.turns.push({ threadId: params.threadId, text: inputText(params), turnId })
        if (this.stuckTurnDelay > 0) {
          const delay = this.stuckTurnDelay
          return await new Promise(resolve => { setTimeout(() => { resolve(startResponse(turnId)) }, delay) })
        }
        return await new Promise(() => {})
      }
      if (this.malformedTurns > 0) {
        this.malformedTurns -= 1
        this.turns.push({ threadId: params.threadId, text: inputText(params) })
        return null
      }
      const turnId = `turn-${this.turns.length + 1}`
      const text = inputText(params)
      this.turns.push({ threadId: params.threadId, turnId, text, effort: params.effort, model: params.model, cwd: params.cwd })
      const failing = this.failTurns > 0
      if (failing) this.failTurns -= 1
      const errorNotice = this.errorNoticeTurns > 0
      if (errorNotice) this.errorNoticeTurns -= 1
      const silent = this.silentTurns > 0
      if (silent) this.silentTurns -= 1
      if (silent) return startResponse(turnId)
      const waitForInterrupt = this.waitForInterrupt
      if (waitForInterrupt) this.waitForInterrupt = false
      // The real child answers out of band. A macrotask is required, not a
      // microtask: the adapter only subscribes once the first block-start has been
      // pulled, so an earlier frame would be delivered to nobody.
      if (!waitForInterrupt) setTimeout(() => {
        // A failing turn still emits a delta first: part of an answer may have been
        // streamed before the turn died.
        this.emit('item/agentMessage/delta', { threadId: params.threadId, turnId, itemId: 'item-1', delta: failing ? 'hal' : 'ok' })
        this.latestByThread.set(params.threadId, { id: turnId, status: failing ? 'failed' : 'completed' })
        if (errorNotice) {
          this.emit('error', {
            threadId: params.threadId, turnId, willRetry: false, error: { message: 'transport died' },
          })
        }
        if (!errorNotice) {
          this.emit('turn/completed', {
            threadId: params.threadId,
            turn: failing
              ? { id: turnId, status: 'failed', error: { message: 'upstream' }, items: [] }
              : { id: turnId, status: 'completed', items: [] },
          })
        }
      }, 0)
      return startResponse(turnId)
    }
    return {}
  }
}

function inputText(params) {
  const input = Array.isArray(params.input) ? params.input : []
  return input.map(part => (typeof part?.text === 'string' ? part.text : '')).join('')
}

const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
const assistant = (text = 'ok') => ({ role: 'assistant', content: [{ type: 'text', text }] })
const system = text => ({ role: 'system', content: [{ type: 'text', text }] })
const ENV = body => `${turnEnvironmentPreface({ mode: 'read-only', cwd: '/tmp' })}\n\n${body}`

function startResponse(turnId) {
  const value = { turn: { id: turnId, status: 'inProgress', items: [] } }
  return checkedResponse('turn/start', value)
}

function checkedResponse(method, value) {
  const invalid = validateResponse(method, value)
  if (invalid.length > 0) {
    failed += 1
    console.log(`FAIL  schema-invalid ${method} response: ${invalid.join('; ')}`)
  }
  return value
}

/** Flipped by the scenario that exercises the stop notice. */
let stopNotice

/** Flipped by the scenario that changes the working directory mid-conversation. */
let workingDirectory = '/tmp'

const runtime = {
  cwd: () => workingDirectory,
  idleRecycleMs: () => 600_000,
  maxThreads: () => 8,
  enabledModels: () => [],
  sessionSurface: () => ({ mode: 'read-only', cwd: workingDirectory }),
  // The route starts its own child; the fake one is always "running".
  ensureServer: async () => server,
  // Reported alongside a turn that dies without a terminal frame.
  serverStopNotice: () => stopNotice,
}

function makeAdapter(server, idleTimeoutMs = 2_000, extraRuntime = {}) {
  return new CodexChatAdapter(
    { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
    () => server,
    /** The catalogue is not consulted on this path. */
    {},
    { ...runtime, ...extraRuntime },
    // A short idle window: a probe that hangs must fail in seconds, not minutes.
    // The poll window is capped by it (`Math.min(5_000, idleTimeoutMs)`), so the
    // timeout path costs a fraction of a second rather than five.
    idleTimeoutMs,
    { warn: message => console.log('[warn]', message) },
  )
}

/** Drain one turn and report how it ended; a rejected turn throws. */
async function turn(adapter, messages, sessionId, extra = {}) {
  let reason
  for await (const chunk of adapter.stream({ model: 'gpt-6.3-astra', messages, sessionId, ...extra })) {
    if (chunk.type === 'finish') reason = chunk.reason
  }
  return reason?.kind
}

let failed = 0
const check = (ok, label, detail) => {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(36)} ${detail}`)
}

const server = new FakeServer()
const adapter = makeAdapter(server)
const S = 'session-1'

/** The turn that landed last, and what it was told. */
const last = () => server.turns.at(-1)

// 1. A fresh thread has no history, so the transcript goes in one turn.
await turn(adapter, [system('be brief'), user('hello')], S)
check(last()?.text === ENV('User: hello') && last()?.threadId === 'thread-1',
  'first turn carries the transcript', `-> ${JSON.stringify(last())}`)

// 2. A retry repeats the history: nothing is fresh, so the thread is rebuilt
//    instead of receiving the same question twice.
await turn(adapter, [system('be brief'), user('hello')], S)
check(last()?.threadId === 'thread-2' && last()?.text === ENV('User: hello'),
  'a retry rebuilds the thread', `-> ${JSON.stringify(last())}`)

// 3. An appended message is appended, and nothing else is.
await turn(adapter, [system('be brief'), user('hello'), assistant(), user('second')], S)
// The model goes with every turn, not only when it changes: a sticky override that is
// only sent on change would leave a thread on the wrong model after one missed turn.
check(last()?.threadId === 'thread-2' && last()?.text === ENV('second') && last()?.model === 'gpt-6.3-astra',
  'an unchanged model is still sent', `-> ${JSON.stringify(last())}`)

// 4. A rejected turn must not consume the message: the replayed attempt still has
//    it, and it goes into the same thread (the child never accepted it).
server.rejectTurns = 1
let rejected = false
try {
  await turn(adapter, [system('be brief'), user('hello'), assistant(), user('second'), assistant(), user('third')], S)
} catch {
  rejected = true
}
check(rejected, 'a rejected turn surfaces as a failure', `-> ${rejected ? 'threw' : 'silently continued'}`)
await turn(adapter, [system('be brief'), user('hello'), assistant(), user('second'), assistant(), user('third')], S)
check(last()?.text === ENV('User: hello\n\nAssistant: ok\n\nUser: second\n\nAssistant: ok\n\nUser: third')
  && last()?.threadId === 'thread-3',
  'the retry still has the message', `-> ${JSON.stringify(last())}`)

// 4b. A rebuild abandons the old thread in the local binding, but v0.1.1 never
//     deletes or archives it automatically. Failed/rejected candidates also remain
//     untouched; only explicit presentation retirement (with manager) may move old
//     committed threads, and retirement never deletes.
check(server.deleted.length === 0,
  'no abandoned thread is deleted automatically', `-> ${JSON.stringify(server.deleted)}`)

// 5. A shorter history (compaction) no longer matches the thread: rebuild.
await turn(adapter, [system('be brief'), user('hello')], S)
check(last()?.threadId === 'thread-4' && last()?.text === ENV('User: hello'),
  'a compacted history rebuilds the thread', `-> ${JSON.stringify(last())}`)
check(server.deleted.length === 0 && !server.deleted.includes('thread-3'),
  'compacted/abandoned thread is not deleted', `-> ${JSON.stringify(server.deleted)}`)

// 6. Several fresh messages are joined in one turn.
await turn(adapter, [system('be brief'), user('hello'), assistant(), user('a'), user('b')], S)
check(last()?.text === ENV('a\n\nb') && last()?.threadId === 'thread-4',
  'every fresh message is sent', `-> ${JSON.stringify(last())}`)

// 7. A turn the child accepted and then failed. A later explicit user retry must not
//    append a second copy of the same question. (Provider automatic retries are zero
//    on every route; the adapter still guards any explicit resubmission.)
server.failTurns = 1
const failedMessages = [system('be brief'), user('hello'), assistant(), user('a'), user('b'), assistant(), user('c')]
let failedKind
// Signed 17B: buffered partial text is not delivered on a failed Work turn; the adapter throws SERVER.
try { failedKind = await turn(adapter, failedMessages, S) } catch (error) { failedKind = error?.failure?.code === 'SERVER' ? 'error' : error?.code }
check(failedKind === 'error', 'a failed turn reports an error finish', `-> ${failedKind}`)
await turn(adapter, failedMessages, S)
check(last()?.threadId === 'thread-5'
  && last()?.text === ENV('User: hello\n\nAssistant: ok\n\nUser: a\n\nUser: b\n\nAssistant: ok\n\nUser: c'),
  'the retry after a failed turn rebuilds', `-> ${JSON.stringify(last())}`)

// 8. No thread may ever receive the same text twice, and no turn may carry ".".
const perThread = new Map()
for (const entry of server.turns) perThread.set(entry.threadId, [...(perThread.get(entry.threadId) ?? []), entry.text])
const duplicated = [...perThread.entries()].filter(([, texts]) => new Set(texts).size !== texts.length)
check(duplicated.length === 0, 'no thread receives the same turn twice', `-> ${JSON.stringify(duplicated)}`)
const dots = server.turns.filter(entry => entry.text === '.')
check(dots.length === 0, 'no turn ever carries a lone dot', `-> ${dots.length} dots`)

// 9. A request with no user message is refused, not turned into a placeholder.
const noUser = makeAdapter(server)
let noUserError
try {
  await turn(noUser, [system('be brief')], 'session-2')
} catch (error) {
  noUserError = error
}
check(noUserError?.code === 'INVALID_REQUEST', 'no user message is refused', `-> ${noUserError?.code ?? 'no error'}`)

// 10. A malformed image reference is refused. The old malformed fixture must stay
//     rejected even after valid host references become projectable.
const attachmentOnly = makeAdapter(server)
let attachmentError
try {
  await turn(attachmentOnly, [{ role: 'user', content: [{ type: 'image', attachment: { id: 'img-1' } }] }], 'session-3')
} catch (error) {
  attachmentError = error
}
check(attachmentError?.code === 'INVALID_REQUEST' && /invalid image attachment reference/.test(String(attachmentError?.message)),
  'a malformed image attachment is refused', `-> ${attachmentError?.code ?? 'no error'}`)

// 10a. Valid host image references need an attachment reader and image capability.
//      Without one, pure-image, mixed, and historical user-image requests fail before turn/start.
//      A fresh candidate thread may already be opened before the historical rebuild is planned.
const legalImage = (hex = '1'.repeat(64)) => ({
  attachmentId: `sha256:${hex}`,
  mediaType: 'image/png',
  width: 320,
  height: 180,
  bytes: 3427,
})
for (const [label, messages] of [
  ['pure image', [{ role: 'user', content: [{ type: 'image', attachment: legalImage() }] }]],
  ['mixed image and text', [{ role: 'user', content: [{ type: 'image', attachment: legalImage() }, { type: 'text', text: 'what is this?' }] }]],
  ['historical image with text follow-up', [
    { role: 'user', content: [{ type: 'image', attachment: legalImage() }] },
    { role: 'assistant', content: [{ type: 'text', text: 'seen' }] },
    { role: 'user', content: [{ type: 'text', text: 'follow-up' }] },
  ]],
]) {
  const probeAdapter = makeAdapter(server)
  const turnsBefore = server.turns.length
  let imageError
  try {
    await turn(probeAdapter, messages, `session-3-${label.replaceAll(' ', '-')}`)
  } catch (error) {
    imageError = error
  }
  check(imageError?.code === 'INVALID_REQUEST' && /image attachments are unavailable/.test(String(imageError?.message))
    && server.turns.length === turnsBefore && Object.keys(probeAdapter.exportBindings()).length === 0,
  `the route withholds ${label} turn and binding without a reader`, `-> ${imageError?.code ?? 'no error'}, turns ${turnsBefore}->${server.turns.length}`)
}

// 10a-tool. Historical tool results may contain images (for example document_render).
//           They are omitted as text markers and must not block a pure-text follow-up.
{
  const probeAdapter = makeAdapter(server)
  let toolReason
  let toolFailure
  try {
    toolReason = await turn(probeAdapter, [
      user('render the document'),
      {
        role: 'tool', toolCallId: 'call-doc-ok', isError: false,
        content: [
          { type: 'text', text: 'Rendered 1 image of /doc/example.pdf (1 in the document) at 144 DPI with local renderer.' },
          { type: 'text', text: 'Page 1: 320x180 px' },
          { type: 'image', attachment: legalImage('2'.repeat(64)) },
        ],
      },
      { role: 'assistant', content: [{ type: 'text', text: 'rendered' }] },
      user('now describe the text'),
    ], 'session-tool-image')
  } catch (error) {
    toolFailure = error
  }
  const toolText = last()?.text ?? ''
  check(toolFailure === undefined && toolReason === 'stop'
    && toolText.includes('[image omitted because this model accepts text only; attachment sha256:22222222]')
    && toolText.includes('User: now describe the text'),
  'tool history image is omitted as a text marker without blocking a text follow-up',
  `-> ${toolFailure?.code ?? toolReason ?? 'no result'}`)
}

// 10b. Auxiliary requests with images are refused too, not silently reduced to their text.
{
  const probeAdapter = makeAdapter(server)
  const turnsBefore = server.turns.length
  let auxiliaryImageError
  try {
    await turn(probeAdapter, [{ role: 'user', content: [
      { type: 'image', attachment: legalImage() },
      { type: 'text', text: 'title request' },
    ] }], 'session-3-aux', { purpose: 'session-title' })
  } catch (error) {
    auxiliaryImageError = error
  }
  check(auxiliaryImageError?.code === 'INVALID_REQUEST'
    && /not supported in auxiliary requests/.test(String(auxiliaryImageError?.message))
    && server.turns.length === turnsBefore,
  'the route refuses images in auxiliary requests before RPC', `-> ${auxiliaryImageError?.code ?? 'no error'}`)
}

// 11. Without a session id the thread is stateless and gets the flattened history.
const stateless = makeAdapter(server)
await turn(stateless, [system('be brief'), user('hello'), user('second')], undefined)
check(last()?.text === ENV('User: hello\n\nUser: second'),
  'a stateless turn carries the transcript', `-> ${JSON.stringify(last()?.text)}`)

// 11b. Two streams for one session must not both rebuild: the second is refused
//      instead of silently splitting the answer across two threads.
const busy = makeAdapter(server)
const first = busy.stream({ model: 'gpt-6.3-astra', messages: [user('hello')], sessionId: 'session-5' })
await first.next()
let busyError
try {
  await turn(busy, [user('hello')], 'session-5')
} catch (error) {
  busyError = error
}
check(busyError?.code === 'INVALID_REQUEST' && /already running/.test(String(busyError?.message)),
  'a second stream for one session is refused', `-> ${busyError?.code ?? 'no error'}`)
await first.return(undefined)
// The lock must be released when the first stream ends.
const afterLock = await turn(busy, [user('hello')], 'session-5')
check(afterLock === 'stop', 'the session lock is released', `-> ${afterLock}`)

// 11b2. A rebuild that cannot open its replacement must leave the session on the
//       thread it already had. Abandoning the old bookkeeping first would quietly
//       demote every later turn to the stateless transcript path.
const survives = makeAdapter(server)
await turn(survives, [user('alpha')], 'session-8')
const beforeFail = server.threads
server.rejectThreadStarts = 1
let openFailed = false
try {
  await turn(survives, [user('alpha')], 'session-8')
} catch {
  openFailed = true
}
check(openFailed && server.threads === beforeFail, 'a failed rebuild keeps the old thread',
  `-> ${openFailed ? 'threw' : 'did not throw'}, threads ${beforeFail} -> ${server.threads}`)
await turn(survives, [user('alpha')], 'session-8')
check(server.threads === beforeFail + 1, 'the next retry rebuilds normally', `-> threads ${server.threads}`)

// 11b3. A rebuild whose *turn* is rejected must not have deleted the old rollout:
//       the replacement never took the conversation.
const keepOld = makeAdapter(server)
await turn(keepOld, [user('alpha')], 'session-9')
const oldThread = last()?.threadId
const deletedBefore = server.deleted.length
server.rejectTurns = 1
try {
  await turn(keepOld, [user('alpha')], 'session-9')
} catch { /* the rebuild is attempted, then its turn is rejected */ }
check(!server.deleted.includes(oldThread) && server.deleted.length === deletedBefore,
  'a rejected rebuild keeps the old rollout', `-> deleted ${JSON.stringify(server.deleted)}`)
await turn(keepOld, [user('alpha')], 'session-9')
check(last()?.threadId !== oldThread && last()?.text === ENV('User: alpha'),
  'the next attempt rebuilds cleanly', `-> ${JSON.stringify(last())}`)

// 11c. A rejected FIRST turn must be retried with the transcript, not with the user
//      texts alone: the thread has accepted nothing, so nothing is "already sent".
const history = [system('be brief'), user('what is 1+1?'), { role: 'assistant', content: [{ type: 'text', text: '2' }] }, user('and 2+2?')]
const freshThread = makeAdapter(server)
server.rejectTurns = 1
let firstRejected = false
try {
  await turn(freshThread, history, 'session-6')
} catch {
  firstRejected = true
}
check(firstRejected, 'a rejected first turn surfaces', `-> ${firstRejected ? 'threw' : 'silently continued'}`)
await turn(freshThread, history, 'session-6')
const firstRetry = last()?.text ?? ''
check(firstRetry.includes('Assistant: 2') && firstRetry.includes('User: and 2+2?'),
  'the first-turn retry carries the history', `-> ${JSON.stringify(firstRetry)}`)

// 11d. The same after a rebuild: the replacement thread has also accepted nothing.
const rebuilt = makeAdapter(server)
await turn(rebuilt, [user('hello'), { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }], 'session-7')
server.rejectTurns = 1
try {
  await turn(rebuilt, [user('hello'), { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }], 'session-7')
} catch { /* the rebuild is attempted first, then rejected */ }
await turn(rebuilt, [user('hello'), { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }], 'session-7')
const rebuiltRetry = last()?.text ?? ''
check(rebuiltRetry.includes('Assistant: ok'), 'a rebuild retry carries the history', `-> ${JSON.stringify(rebuiltRetry)}`)

// 11e. Every way a turn can fail must end in a rebuild, not in a duplicate turn.
const paths = [
  { label: 'failed turn (SERVER)', arm: () => { server.failTurns = 1 } },
  { label: 'no activity (TIMEOUT)', arm: () => { server.silentTurns = 1 }, idleTimeoutMs: 150 },
  { label: 'error notice (TRANSPORT)', arm: () => { server.errorNoticeTurns = 1 } },
]
for (const [index, path] of paths.entries()) {
  const failingPath = makeAdapter(server, path.idleTimeoutMs)
  const messages = [user('one'), user('two')]
  const session = `session-path-${index}`
  const turnsBefore = server.turns.length
  path.arm()
  let surfaced = false
  const startedAt = Date.now()
  try {
    const kind = await turn(failingPath, messages, session)
    surfaced = kind === 'error'
  } catch {
    surfaced = true
  }
  const elapsed = Date.now() - startedAt
  if (path.idleTimeoutMs !== undefined) {
    // The poll window is capped by the idle deadline; without that cap this waits a
    // full five seconds. Two seconds is a generous margin around a 150 ms budget.
    check(elapsed < 2_000, `${path.label} respects its idle deadline`, `-> ${elapsed} ms`)
  }
  const failedTurn = server.turns[turnsBefore]
  check(surfaced, `${path.label} surfaces`, `-> ${surfaced ? 'reported' : 'silently continued'}`)
  // Retry the same history: a rebuild is only proven by a *different* thread that
  // receives the whole transcript. Counting `thread/start` calls would pass even if
  // nothing was rebuilt, because the failing attempt opens a thread too.
  await turn(failingPath, messages, session)
  const retry = last()
  check(retry.threadId !== failedTurn?.threadId && retry.text === ENV('User: one\n\nUser: two'),
    `${path.label} retry rebuilds`, `-> ${JSON.stringify(retry)}`)
  const sessionTexts = server.turns.filter(entry => entry.threadId === failedTurn?.threadId).map(entry => entry.text)
  check(new Set(sessionTexts).size === sessionTexts.length, `${path.label} leaves no duplicate`,
    `-> ${JSON.stringify(sessionTexts)}`)
}

// 11f. Bounded work: one rebuild per attempt, never more. A regression that rebuilt
//      twice per retry would triple the cost of a flaky CLI without failing anything
//      else, so the count itself is asserted.
const bounded = makeAdapter(server)
const boundedMessages = [user('one'), user('two')]
await turn(bounded, boundedMessages, 'session-bounded')
const threadsBefore = server.threads
const deletionsBefore = server.deleted.length
server.failTurns = 3
for (let attempt = 0; attempt < 3; attempt += 1) {
  try {
    await turn(bounded, boundedMessages, 'session-bounded')
  } catch { /* each attempt fails on purpose */ }
}
check(server.threads - threadsBefore === 3 && server.deleted.length - deletionsBefore === 0,
  'each failed attempt rebuilds without deleting',
  `-> +${server.threads - threadsBefore} threads, +${server.deleted.length - deletionsBefore} deletes`)
await turn(bounded, boundedMessages, 'session-bounded')
check(server.threads - threadsBefore === 4 && server.deleted.length - deletionsBefore === 0,
  'recovery leaves the superseded thread in place (no automatic delete)',
  `-> +${server.threads - threadsBefore} threads, +${server.deleted.length - deletionsBefore} deletes`)

// 11g. A turn that dies without a terminal frame carries the reason the child was
//      swapped: an anonymous transport failure on a turn the reader started before
//      the save reads as their own request failing for no reason.
stopNotice = 'the codex binary changed to "other", so this turn was cancelled'
const noticed = makeAdapter(server)
server.errorNoticeTurns = 1
let noticedError
try {
  await turn(noticed, [user('one')], 'session-notice')
} catch (error) {
  noticedError = error
}
check(String(noticedError?.message).includes('the codex binary changed to "other"'),
  'a failed turn says why the child went away', `-> ${noticedError?.message ?? 'no error'}`)
// The same notice on the other way a turn can die: the child goes quiet instead of
// reporting an error. To the reader both mean "my turn stopped".
const silentNoticed = makeAdapter(server, 150)
server.silentTurns = 1
let silentNoticedError
try {
  await turn(silentNoticed, [user('one')], 'session-notice-2')
} catch (error) {
  silentNoticedError = error
}
const silenceExplained = /no activity/.test(String(silentNoticedError?.message))
  && String(silentNoticedError?.message).includes('the codex binary changed to "other"')
check(silenceExplained, 'a timed-out turn says why the child went away', `-> ${silentNoticedError?.message ?? 'no error'}`)
stopNotice = undefined

// 11h. A child that stops mid-turn must end the turn immediately. Without the closure
//      notice the subscribers are silently dropped and the turn waits out its idle
//      budget — three minutes of spinner for something that already happened.
{
  const midTurn = makeAdapter(server, 30_000)
  server.silentTurns = 1
  const startedAt = Date.now()
  const inflight = (async () => {
    for await (const _ of midTurn.stream({
      model: 'gpt-6.3-astra',
      messages: [user('one')],
      sessionId: 'session-closure',
    })) { /* nothing should arrive */ }
    return undefined
  })()
  await new Promise(resolve => { setTimeout(resolve, 60) })
  server.emit('transport/closed', { reason: 'the app-server was stopped' })
  let closureError
  try {
    await inflight
  } catch (error) {
    closureError = error
  }
  const elapsed = Date.now() - startedAt
  check(/the app-server was stopped/.test(String(closureError?.message)) && elapsed < 1_000,
    'a stopped child ends the turn at once', `-> ${elapsed} ms, ${closureError?.message ?? 'no error'}`)
}

// 11i. Without a stop notice the timeout must still be a clean TIMEOUT: the notice is
//      optional, so a runtime that predates it cannot turn the error into a TypeError.
{
  const plain = new CodexChatAdapter(
    { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
    () => server,
    {},
    {
      cwd: () => '/tmp',
      idleRecycleMs: () => 600_000,
      maxThreads: () => 8,
      enabledModels: () => [],
      sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }),
      ensureServer: async () => server,
    },
    150,
    { warn: () => {} },
  )
  server.silentTurns = 1
  let plainError
  try {
    for await (const _ of plain.stream({ model: 'gpt-6.3-astra', messages: [user('one')], sessionId: 'session-plain' })) { /* nothing */ }
  } catch (error) {
    plainError = error
  }
  check(plainError?.code === 'TIMEOUT', 'a runtime without a notice still times out cleanly', `-> ${plainError?.code ?? 'no error'}`)
}

// 12. Reasoning effort still reaches the child on a normal turn.
const effortAdapter = makeAdapter(server)
for await (const _ of effortAdapter.stream({
  model: 'gpt-6.3-astra',
  messages: [user('hello')],
  sessionId: 'session-4',
  reasoningEffort: 'high',
})) { /* drain */ }
check(last()?.effort === 'high', 'reasoning effort still forwarded', `-> ${JSON.stringify(last()?.effort)}`)

// 11j. The child can disappear while an RPC is in flight. Nothing may be recorded or
//      deleted afterwards: a reload or a crash between request and reply used to leave a
//      thread in the map and a delete aimed at a dead transport.
{
  const vanishing = makeAdapter(server)
  server.running = true
  server.threadStartDelay = 120
  const pendingTurn = (async () => {
    for await (const _ of vanishing.stream({
      model: 'gpt-6.3-astra',
      messages: [user('one')],
      sessionId: 'session-vanish',
    })) { /* nothing should arrive */ }
  })()
  await new Promise(resolve => { setTimeout(resolve, 40) })
  server.running = false
  server.emit('transport/closed', { reason: 'the app-server was stopped' })
  let vanishError
  try {
    await pendingTurn
  } catch (error) {
    vanishError = error
  }
  check(vanishError?.code === 'TRANSPORT' && /app-server was stopped/.test(String(vanishError?.message)),
    'a reply after the child went away is refused', `-> ${vanishError?.code ?? 'no error'}`)
  // Nothing may be remembered for a thread that never became usable.
  const recorded = vanishing.threads.size
  server.running = true
  server.threadStartDelay = 0
  check(recorded === 0, 'no thread is recorded when the child vanished', `-> ${recorded} entr(ies)`)
}

// 12b. A new thread is opened with the model too: a rebuild must not lose it.
check(server.threadStarts.length > 0 && server.threadStarts.every(model => model === 'gpt-6.3-astra'),
  'a new thread is opened with the model', `-> ${JSON.stringify(server.threadStarts)}`)

// 12c. The working directory is per turn too: it is a live setting, so a change must
//      reach a conversation that is already open.
{
  const moving = makeAdapter(server)
  const first = [user('one')]
  for await (const _ of moving.stream({ model: 'gpt-6.3-astra', messages: first, sessionId: 'session-cwd' })) { /* drain */ }
  const firstCwd = last()?.cwd
  workingDirectory = '/tmp/other'
  const second = [user('one'), assistant(), user('two')]
  for await (const _ of moving.stream({ model: 'gpt-6.3-astra', messages: second, sessionId: 'session-cwd' })) { /* drain */ }
  const movedCwd = last()?.cwd
  workingDirectory = '/tmp'
  const third = [user('one'), assistant(), user('two'), assistant(), user('three')]
  for await (const _ of moving.stream({ model: 'gpt-6.3-astra', messages: third, sessionId: 'session-cwd' })) { /* drain */ }
  const backCwd = last()?.cwd
  check(firstCwd === '/tmp' && movedCwd === '/tmp/other' && backCwd === '/tmp',
    'a mid-conversation cwd change takes effect', `-> ${JSON.stringify([firstCwd, movedCwd, backCwd])}`)
}

// 13. The model is per turn, not per thread: a conversation that changes model must
//     answer with the new one on the next turn, and switch back just as readily.
{
  const switching = makeAdapter(server)
  const messages = [user('one')]
  for await (const _ of switching.stream({ model: 'model-a', messages, sessionId: 'session-switch' })) { /* drain */ }
  const firstModel = last()?.model
  const secondMessages = [user('one'), assistant(), user('two')]
  for await (const _ of switching.stream({ model: 'model-b', messages: secondMessages, sessionId: 'session-switch' })) { /* drain */ }
  const switched = last()?.model
  const thirdMessages = [user('one'), assistant(), user('two'), assistant(), user('three')]
  for await (const _ of switching.stream({ model: 'model-a', messages: thirdMessages, sessionId: 'session-switch' })) { /* drain */ }
  const backAgain = last()?.model
  check(firstModel === 'model-a' && switched === 'model-b' && backAgain === 'model-a',
    'a mid-conversation model switch takes effect',
    `-> ${JSON.stringify([firstModel, switched, backAgain])}`)
  check(new Set(server.turns.slice(-3).map(entry => entry.threadId)).size === 1,
    'the switch happens on the same thread',
    `-> ${JSON.stringify(server.turns.slice(-3).map(entry => entry.threadId))}`)
}

// 14. A turn nobody is reading costs money. When the consumer drops the stream the turn
//     must be stopped — exactly once, with the turn it was actually running.
{
  const abandoned = makeAdapter(server)
  server.interrupts.length = 0
  server.silentTurns = 1
  const generator = abandoned.stream({ model: 'gpt-6.3-astra', messages: [user('one')], sessionId: 'session-abandon' })
  // Signed 17B: no early Work block is emitted; abandon after the turn has been dispatched.
  const pendingFirst = generator.next()
  await new Promise(resolve => { setTimeout(resolve, 30) })
  await generator.return(undefined)
  await pendingFirst.catch(() => {})
  await new Promise(resolve => { setTimeout(resolve, 50) })
  check(server.interrupts.length === 1 && typeof server.interrupts[0]?.turnId === 'string',
    'an abandoned turn is interrupted once', `-> ${JSON.stringify(server.interrupts)}`)
  const duplicate = server.interrupts.length !== 1
  check(!duplicate, 'no second interrupt for one abandon', `-> ${server.interrupts.length}`)

  // A turn that finished on its own must not be interrupted at all.
  server.interrupts.length = 0
  await turn(abandoned, [user('two')], 'session-abandon-2')
  check(server.interrupts.length === 0, 'a finished turn is not interrupted', `-> ${server.interrupts.length}`)

  // An explicit abort interrupts once, not twice (the abort path and the cleanup both see it).
  server.interrupts.length = 0
  server.silentTurns = 1
  const controller = new AbortController()
  const aborted = abandoned.stream({
    model: 'gpt-6.3-astra',
    messages: [user('three')],
    sessionId: 'session-abort',
    signal: controller.signal,
  })
  // Signed 17B: Work publishes no early text, so trigger abort after the turn is dispatched.
  const draining = (async () => {
    try { for await (const _ of aborted) { /* drain whatever is left */ } } catch { /* aborting is the point */ }
  })()
  await new Promise(resolve => { setTimeout(resolve, 30) })
  controller.abort()
  await draining
  await new Promise(resolve => { setTimeout(resolve, 50) })
  check(server.interrupts.length === 1, 'an abort interrupts exactly once', `-> ${server.interrupts.length}`)
}

// 15. A consumer that leaves before the finish does not commit the history. The
//     next turn must rebuild from the whole transcript, not append to a turn whose
//     delivery was never completed.
{
  const interrupted = makeAdapter(server)
  server.silentTurns = 1
  const first = interrupted.stream({
    model: 'gpt-6.3-astra',
    messages: [user('one')],
    sessionId: 'session-uncommitted',
  })
  const pendingFirst = first.next()
  await new Promise(resolve => { setTimeout(resolve, 30) })
  const firstThread = server.turns.at(-1)?.threadId
  await first.return(undefined)
  await pendingFirst.catch(() => {})
  await turn(interrupted, [user('one'), user('two')], 'session-uncommitted')
  check(last()?.threadId !== firstThread && last()?.text === ENV('User: one\n\nUser: two'),
    'a turn left before finish rebuilds instead of appending',
    `-> thread ${last()?.threadId}, text ${JSON.stringify(last()?.text)}`)
}

// 16. A cancel is not a success just because the CLI still reports completed. The
//     interrupt may race with the turn, and the committed binding/old thread must
//     survive an aborted replacement.
{
  const controller = new AbortController()
  let commits = 0
  const cancelling = makeAdapter(server, 5_000, { onBindingChanged: () => { commits += 1 } })
  const messages = [user('base')]
  await turn(cancelling, messages, 'session-cancel-complete')
  const oldThread = last()?.threadId
  const commitsAfterFirst = commits
  server.waitForInterrupt = true
  server.completeOnInterrupt = true
  const iterator = cancelling.stream({
    model: 'gpt-6.3-astra',
    messages,
    sessionId: 'session-cancel-complete',
    signal: controller.signal,
  })
  // Signed 17B: Work has no early block to wait for; abort after the turn is dispatched.
  const pendingFirst = iterator.next()
  await new Promise(resolve => { setTimeout(resolve, 30) })
  controller.abort()
  let abortError
  try {
    await pendingFirst
    while (!(await iterator.next()).done) { /* drain until the abort settles */ }
  } catch (error) {
    abortError = error
  }
  server.completeOnInterrupt = false
  check(abortError?.code === 'ABORTED',
    'a cancel followed by a completed frame still ends as aborted',
    `-> ${abortError?.code ?? 'no error'}`)
  const state = cancelling.threads.get('session-cancel-complete')
  check(commits === commitsAfterFirst && !server.deleted.includes(oldThread),
    'an aborted replacement does not commit or delete the old thread',
    `-> commits ${commits}, deleted ${JSON.stringify(server.deleted)}`)
  check(state?.dirty === true
    && cancelling.exportBindings()['session-cancel-complete']?.threadId === oldThread,
    'the failed candidate is not exported over the committed binding',
    `-> dirty ${state?.dirty}, exported ${cancelling.exportBindings()['session-cancel-complete']?.threadId}`)
}

// 17. Cancel between yielding finish and the consumer pulling the generator to done.
//     The commit check sits after that yield, so it must re-read the signal.
{
  const controller = new AbortController()
  let commits = 0
  const atFinish = makeAdapter(server, 5_000, { onBindingChanged: () => { commits += 1 } })
  const messages = [user('one')]
  await turn(atFinish, messages, 'session-cancel-finish')
  const oldThread = last()?.threadId
  const commitsAfterFirst = commits
  const iterator = atFinish.stream({
    model: 'gpt-6.3-astra',
    messages,
    sessionId: 'session-cancel-finish',
    signal: controller.signal,
  })
  let finishKind
  while (true) {
    const step = await iterator.next()
    if (step.done) break
    if (step.value?.type === 'finish') {
      finishKind = step.value.reason.kind
      controller.abort()
    }
  }
  const state = atFinish.threads.get('session-cancel-finish')
  check(finishKind === 'stop' && commits === commitsAfterFirst && !server.deleted.includes(oldThread),
    'an abort after the finish yield does not commit or delete',
    `-> finish ${finishKind}, commits ${commits}, deleted ${JSON.stringify(server.deleted)}`)
  check(state?.dirty === true
    && atFinish.exportBindings()['session-cancel-finish']?.threadId === oldThread,
    'the snapshot from before the cancelled finish remains exported',
    `-> dirty ${state?.dirty}, exported ${atFinish.exportBindings()['session-cancel-finish']?.threadId}`)
}

// 18. A shared child: A cancels while turn/start never answers. A must end in
//     bounded time without stopping the child, and B must keep working. If the
//     answer arrives late, its turn is interrupted by the id that finally comes.
{
  const stopsBefore = server.stops
  const adapterA = makeAdapter(server, 200)
  const controllerA = new AbortController()
  server.stuckTurns = 1
  server.stuckTurnDelay = 0
  let aSettled = false
  const runA = (async () => {
    try {
      for await (const _ of adapterA.stream({
        model: 'gpt-6.3-astra', messages: [user('a')], sessionId: 'session-a-stuck',
        signal: controllerA.signal,
      })) { /* no chunk should arrive */ }
    } catch (error) { return error }
  })().finally(() => { aSettled = true })
  await new Promise(resolve => { setTimeout(resolve, 20) })
  const adapterB = makeAdapter(server, 2_000)
  const resultB = await turn(adapterB, [user('b')], 'session-b-live')
  check(resultB === 'stop' && server.stops === stopsBefore && aSettled === false,
    'another session keeps working while the cancelled start is pending',
    `-> ${resultB}, stops ${server.stops - stopsBefore}, A settled ${aSettled}`)
  controllerA.abort()
  const errorA = await runA
  check(errorA?.code === 'ABORTED' && server.stops === stopsBefore,
    'a cancelled unknown turn id does not stop the shared child',
    `-> ${errorA?.code ?? 'no error'}, stops ${server.stops - stopsBefore}`)

  const adapterC = makeAdapter(server, 100)
  const controllerC = new AbortController()
  server.stuckTurns = 1
  server.stuckTurnDelay = 150
  const runC = (async () => {
    try {
      for await (const _ of adapterC.stream({
        model: 'gpt-6.3-astra', messages: [user('c')], sessionId: 'session-c-late',
        signal: controllerC.signal,
      })) { /* no chunk should arrive */ }
    } catch (error) { return error }
  })()
  await new Promise(resolve => { setTimeout(resolve, 20) })
  controllerC.abort()
  const errorC = await runC
  const lateId = server.turns.at(-1)?.turnId
  await new Promise(resolve => { setTimeout(resolve, 120) })
  server.stuckTurnDelay = 0
  check(errorC?.code === 'ABORTED' && server.stops === stopsBefore
    && server.interrupts.some(entry => entry.turnId === lateId),
    'a late answer to a cancelled turn/start is interrupted by its id',
    `-> ${errorC?.code ?? 'no error'}, late ${String(lateId)}, interrupts ${JSON.stringify(server.interrupts.slice(-2))}`)
}

// 19. A malformed turn/start reply may mean the CLI accepted a turn whose id we
//     never learned. The next attempt must rebuild, not append to that thread.
{
  const malformed = makeAdapter(server)
  await turn(malformed, [user('one')], 'session-malformed')
  const oldThread = last()?.threadId
  server.malformedTurns = 1
  let malformedError
  try {
    await turn(malformed, [user('one'), assistant(), user('two')], 'session-malformed')
  } catch (error) {
    malformedError = error
  }
  check(malformedError?.code === 'MALFORMED_RESPONSE'
    && malformed.threads.get('session-malformed')?.dirty === true,
    'a malformed turn reply marks the binding dirty',
    `-> ${malformedError?.code ?? 'no error'}, dirty ${malformed.threads.get('session-malformed')?.dirty}`)
  await turn(malformed, [user('one'), assistant(), user('two')], 'session-malformed')
  check(last()?.threadId !== oldThread && last()?.text === ENV('User: one\n\nAssistant: ok\n\nUser: two')
    && !server.deleted.includes(oldThread),
    'the next attempt after a malformed reply rebuilds from the transcript',
    `-> thread ${last()?.threadId}, old deleted ${server.deleted.includes(oldThread)}`)
}

// 20. A dirty candidate belongs to memory only. Exporting while another session
//     commits (or while the plugin unloads) must return the last committed snapshot,
//     and omit a session that has never committed.
{
  let persisted = 0
  const isolated = makeAdapter(server, 2_000, { onBindingChanged: () => { persisted += 1 } })
  await turn(isolated, [user('a1')], 'session-export-a')
  const aThread = last()?.threadId
  const persistedAfterFirst = persisted
  server.failTurns = 1
  let failedKind
  try { failedKind = await turn(isolated, [user('a1')], 'session-export-a') } catch (error) { failedKind = error?.failure?.code === 'SERVER' ? 'error' : error?.code }
  check(failedKind === 'error' && !server.deleted.includes(aThread) && persisted === persistedAfterFirst,
    'a failed replacement keeps the committed old thread',
    `-> ${failedKind}, deleted ${JSON.stringify(server.deleted)}, notifications ${persisted}`)
  await turn(isolated, [user('b1')], 'session-export-b')
  const exported = isolated.exportBindings()
  check(exported['session-export-a']?.threadId === aThread
    && exported['session-export-a']?.frontierMessageCount === 1
    && /^[0-9a-f]{64}$/.test(exported['session-export-a']?.frontierDigest ?? '')
    && /^[0-9a-f]{64}$/.test(exported['session-export-a']?.lastAnswerDigest ?? '')
    && typeof exported['session-export-a']?.lastTurnId === 'string',
    'another session saving does not export the dirty candidate',
    `-> ${JSON.stringify(exported['session-export-a'])}`)
  server.failTurns = 1
  try { await turn(isolated, [user('c1')], 'session-export-c') } catch (error) { if (error?.failure?.code !== 'SERVER') throw error }
  check(isolated.exportBindings()['session-export-c'] === undefined && persisted === persistedAfterFirst + 1,
    'a session that never committed is omitted from unload export',
    `-> ${JSON.stringify(isolated.exportBindings()['session-export-c'])}, notifications ${persisted}`)
  server.failTurns = 1
  try { await turn(isolated, [user('c1')], 'session-export-c') } catch (error) { if (error?.failure?.code !== 'SERVER') throw error }
  check(isolated.exportBindings()['session-export-c'] === undefined && persisted === persistedAfterFirst + 1,
    'consecutive failures never promote a candidate to committed',
    `-> ${JSON.stringify(isolated.exportBindings()['session-export-c'])}, notifications ${persisted}`)
}

check(DEFAULT_IDLE_TIMEOUT_MS === 1_800_000,
  'default idle timeout allows 30 minutes between turn events',
  `-> ${DEFAULT_IDLE_TIMEOUT_MS} ms`)
const defaultBudgetAdapter = new CodexChatAdapter(
  { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
  () => server,
  {},
  runtime,
)
check(defaultBudgetAdapter.idleBudgetMs === 1_800_000,
  'adapter default constructor uses 30-minute idle budget',
  `-> ${defaultBudgetAdapter.idleBudgetMs} ms`)

console.log(failed === 0 ? 'ALL PASS' : `${failed} CHECK(S) FAILED`)
process.exitCode = failed === 0 ? 0 : 1
