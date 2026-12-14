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

// The probe drives the *built* adapter, so a stale `lib/` would happily pass while
// the source says something else. Refuse to run in that state.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
if (statSync(join(root, 'src/adapter.ts')).mtimeMs > statSync(join(root, 'lib/adapter.js')).mtimeMs) {
  console.log('FAIL  lib/adapter.js is older than src/adapter.ts — run the build first')
  process.exit(1)
}

const { CodexChatAdapter } = await import('../../lib/adapter.js')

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
    this.interrupts = []
    this.handlers = new Set()
  }

  onNotification(handler) {
    this.handlers.add(handler)
    return () => { this.handlers.delete(handler) }
  }

  emit(method, params) {
    for (const handler of [...this.handlers]) handler(method, params)
  }

  async request(method, params, signal) {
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
      return { thread: { id: `thread-${this.threads}` } }
    }
    if (method === 'turn/interrupt') {
      this.interrupts.push({ threadId: params.threadId, turnId: params.turnId })
      return {}
    }
    if (method === 'thread/delete') {
      this.deleted.push(params.threadId)
      return {}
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
        // The real transport rejects on abort; the fake must too, or this scenario would
        // hang the probe instead of testing the deadline.
        console.log('DEBUG hang: signal?', signal !== undefined, signal?.constructor?.name)
        const watch = setInterval(() => { console.log('DEBUG tick aborted?', signal?.aborted, Date.now() % 100000) }, 200)
        setTimeout(() => clearInterval(watch), 2000)
        return await new Promise((_, reject) => {
          signal?.addEventListener('abort', () => { console.log('DEBUG deadline fired'); reject(new Error('aborted by the deadline')) }, { once: true })
        })
      }
      const turnId = `turn-${this.turns.length + 1}`
      const text = inputText(params)
      this.turns.push({ threadId: params.threadId, text, effort: params.effort, model: params.model, cwd: params.cwd })
      const failing = this.failTurns > 0
      if (failing) this.failTurns -= 1
      const errorNotice = this.errorNoticeTurns > 0
      if (errorNotice) this.errorNoticeTurns -= 1
      const silent = this.silentTurns > 0
      if (silent) this.silentTurns -= 1
      if (silent) return { turn: { id: turnId } }
      // The real child answers out of band. A macrotask is required, not a
      // microtask: the adapter only subscribes once the first block-start has been
      // pulled, so an earlier frame would be delivered to nobody.
      setTimeout(() => {
        // A failing turn still emits a delta first: part of an answer may have been
        // streamed before the turn died.
        this.emit('item/agentMessage/delta', { threadId: params.threadId, turnId, delta: failing ? 'hal' : 'ok' })
        if (errorNotice) this.emit('error', { threadId: params.threadId, turnId, message: 'transport died' })
        if (!errorNotice) {
          this.emit('turn/completed', {
            threadId: params.threadId,
            turnId,
            turn: failing
              ? { id: turnId, status: 'failed', error: { message: 'upstream' }, items: [] }
              : { id: turnId, status: 'completed', items: [] },
          })
        }
      }, 0)
      return { turn: { id: turnId } }
    }
    return {}
  }
}

function inputText(params) {
  const input = Array.isArray(params.input) ? params.input : []
  return input.map(part => (typeof part?.text === 'string' ? part.text : '')).join('')
}

const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
const system = text => ({ role: 'system', content: [{ type: 'text', text }] })

/** Flipped by the scenario that exercises the stop notice. */
let stopNotice

/** Flipped by the scenario that changes the working directory mid-conversation. */
let workingDirectory = '/tmp'

const runtime = {
  cwd: () => workingDirectory,
  idleRecycleMs: () => 600_000,
  maxThreads: () => 8,
  enabledModels: () => [],
  // The route starts its own child; the fake one is always "running".
  ensureServer: async () => server,
  // Reported alongside a turn that dies without a terminal frame.
  serverStopNotice: () => stopNotice,
}

function makeAdapter(server, idleTimeoutMs = 2_000) {
  return new CodexChatAdapter(
    { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
    () => server,
    /** The catalogue is not consulted on this path. */
    {},
    runtime,
    // A short idle window: a probe that hangs must fail in seconds, not minutes.
    // The poll window is capped by it (`Math.min(5_000, idleTimeoutMs)`), so the
    // timeout path costs a fraction of a second rather than five.
    idleTimeoutMs,
    { warn: message => console.log('[warn]', message) },
  )
}

/** Drain one turn and report how it ended; a rejected turn throws. */
async function turn(adapter, messages, sessionId) {
  let reason
  for await (const chunk of adapter.stream({ model: 'gpt-6.3-astra', messages, sessionId })) {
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
check(last()?.text === 'User: hello' && last()?.threadId === 'thread-1',
  'first turn carries the transcript', `-> ${JSON.stringify(last())}`)

// 2. A retry repeats the history: nothing is fresh, so the thread is rebuilt
//    instead of receiving the same question twice.
await turn(adapter, [system('be brief'), user('hello')], S)
check(last()?.threadId === 'thread-2' && last()?.text === 'User: hello',
  'a retry rebuilds the thread', `-> ${JSON.stringify(last())}`)

// 3. An appended message is appended, and nothing else is.
await turn(adapter, [system('be brief'), user('hello'), user('second')], S)
// The model goes with every turn, not only when it changes: a sticky override that is
// only sent on change would leave a thread on the wrong model after one missed turn.
check(last()?.threadId === 'thread-2' && last()?.text === 'second' && last()?.model === 'gpt-6.3-astra',
  'an unchanged model is still sent', `-> ${JSON.stringify(last())}`)

// 4. A rejected turn must not consume the message: the replayed attempt still has
//    it, and it goes into the same thread (the child never accepted it).
server.rejectTurns = 1
let rejected = false
try {
  await turn(adapter, [system('be brief'), user('hello'), user('second'), user('third')], S)
} catch {
  rejected = true
}
check(rejected, 'a rejected turn surfaces as a failure', `-> ${rejected ? 'threw' : 'silently continued'}`)
await turn(adapter, [system('be brief'), user('hello'), user('second'), user('third')], S)
check(last()?.text === 'third' && last()?.threadId === 'thread-2',
  'the retry still has the message', `-> ${JSON.stringify(last())}`)

// 4b. A rebuild abandons the old thread, and asks for it to be deleted. The call is
//     best effort: an unsupported child must not fail the turn.
// Only the thread abandoned by the step-2 rebuild has been deleted so far: the
// rejected turn left thread-2 in place because the child never accepted it.
check(JSON.stringify(server.deleted) === JSON.stringify(['thread-1']),
  'only abandoned threads are deleted', `-> ${JSON.stringify(server.deleted)}`)

// 5. A shorter history (compaction) no longer matches the thread: rebuild.
await turn(adapter, [system('be brief'), user('hello')], S)
check(last()?.threadId === 'thread-3' && last()?.text === 'User: hello',
  'a compacted history rebuilds the thread', `-> ${JSON.stringify(last())}`)
check(server.deleted.includes('thread-2'), 'the abandoned thread is deleted', `-> ${JSON.stringify(server.deleted)}`)

// 6. Several fresh messages are joined in one turn.
await turn(adapter, [system('be brief'), user('hello'), user('a'), user('b')], S)
check(last()?.text === 'a\n\nb' && last()?.threadId === 'thread-3',
  'every fresh message is sent', `-> ${JSON.stringify(last())}`)

// 7. A turn the child accepted and then failed. The retry must not append a second
//    copy of the same question — automatic retries (SERVER/TIMEOUT/TRANSPORT) take
//    this path without any reader intent behind them.
server.failTurns = 1
const failedKind = await turn(adapter, [system('be brief'), user('hello'), user('a'), user('b'), user('c')], S)
check(failedKind === 'error', 'a failed turn reports an error finish', `-> ${failedKind}`)
await turn(adapter, [system('be brief'), user('hello'), user('a'), user('b'), user('c')], S)
check(last()?.threadId === 'thread-4' && last()?.text === 'User: hello\n\nUser: a\n\nUser: b\n\nUser: c',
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

// 10. A user message with no text (an image, a file) is refused: answering "."
//     would ask a question nobody wrote and drop the attachment in silence.
const attachmentOnly = makeAdapter(server)
let attachmentError
try {
  await turn(attachmentOnly, [{ role: 'user', content: [{ type: 'image', attachment: { id: 'img-1' } }] }], 'session-3')
} catch (error) {
  attachmentError = error
}
check(attachmentError?.code === 'INVALID_REQUEST' && /text only/.test(String(attachmentError?.message)),
  'an attachment-only message is refused', `-> ${attachmentError?.code ?? 'no error'}`)

// 11. Without a session id the thread is stateless and gets the flattened history.
const stateless = makeAdapter(server)
await turn(stateless, [system('be brief'), user('hello'), user('second')], undefined)
check(last()?.text === 'User: hello\n\nUser: second',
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
check(last()?.threadId !== oldThread && last()?.text === 'User: alpha',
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
  check(retry.threadId !== failedTurn?.threadId && retry.text === 'User: one\n\nUser: two',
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
check(server.threads - threadsBefore === 3 && server.deleted.length - deletionsBefore === 3,
  'each failed attempt rebuilds exactly once',
  `-> +${server.threads - threadsBefore} threads, +${server.deleted.length - deletionsBefore} deletes`)
await turn(bounded, boundedMessages, 'session-bounded')
check(server.threads - threadsBefore === 4 && server.deleted.length - deletionsBefore === 4,
  'the recovery rebuilds exactly once',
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
  const second = [user('one'), user('two')]
  for await (const _ of moving.stream({ model: 'gpt-6.3-astra', messages: second, sessionId: 'session-cwd' })) { /* drain */ }
  const movedCwd = last()?.cwd
  workingDirectory = '/tmp'
  const third = [user('one'), user('two'), user('three')]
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
  const secondMessages = [user('one'), user('two')]
  for await (const _ of switching.stream({ model: 'model-b', messages: secondMessages, sessionId: 'session-switch' })) { /* drain */ }
  const switched = last()?.model
  const thirdMessages = [user('one'), user('two'), user('three')]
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
  await generator.next()
  await generator.return(undefined)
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
  const reading = aborted.next()
  // Let the first chunk arrive so the turn is really open, then abort and keep reading:
  // an abort only reaches the cleanup through the stream's own loop.
  await reading
  controller.abort()
  try {
    for await (const _ of aborted) { /* drain whatever is left */ }
  } catch { /* aborting is the point */ }
  await new Promise(resolve => { setTimeout(resolve, 50) })
  check(server.interrupts.length === 1, 'an abort interrupts exactly once', `-> ${server.interrupts.length}`)
}

console.log(failed === 0 ? 'ALL PASS' : `${failed} CHECK(S) FAILED`)
process.exitCode = failed === 0 ? 0 : 1
