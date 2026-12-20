// One RPC that never answers must not park a turn.
//
// The transport settles only on a response, an abort, or a broken pipe. A child that
// accepts `turn/start` and then goes quiet would otherwise hold the turn — and the
// cleanup that stops an abandoned turn — forever, with the session lock held too.
// The adapter therefore bounds both control calls with a deadline; this checks that the
// deadline is real and that the session is usable afterwards.
import { statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PassThrough } from 'node:stream'
import { EventEmitter } from 'node:events'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { CodexAppServer } from '../../lib/appserver.js'
import { validateNotification, validateRequest, validateResponse } from '../../scripts/lib/codex-schema.mjs'
import { threadStartResponse } from '../../scripts/lib/codex-fixtures.mjs'
import { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
if (statSync(join(root, 'src/adapter.ts')).mtimeMs > statSync(join(root, 'lib/adapter.js')).mtimeMs) {
  console.log('FAIL  lib/adapter.js is older than src/adapter.ts — run the build first')
  process.exit(1)
}

let failed = 0
const check = (ok, label, detail) => {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(44)} ${detail}`)
}

const user = text => ({ role: 'user', content: [{ type: 'text', text }] })

class SilentServer {
  constructor() {
    this.running = true
    this.accepting = true
    this.isolated = 0
    this.isolationReason = undefined
    this.hangNextTurn = false
    this.turns = []
    this.calls = []
    this.interrupts = []
    this.handlers = new Set()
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

  async stop() {
    this.stopped = (this.stopped ?? 0) + 1
    this.running = false
    this.accepting = false
  }

  isolate(reason) {
    this.isolated += 1
    this.accepting = false
    this.isolationReason = reason
  }

  emit(method, params) {
    for (const handler of [...this.handlers]) handler(method, params)
  }

  async request(method, params, signal) {
    this.calls.push(method)
    const invalid = validateRequest(method, params)
    if (invalid.length > 0) {
      failed += 1
      console.log(`FAIL  schema-invalid request ${method}: ${invalid.join('; ')}`)
    }
    if (method === 'thread/interrupt') return {}
    if (method === 'turn/interrupt') {
      this.interrupts.push({ threadId: params.threadId, turnId: params.turnId })
      return {}
    }
    if (method === 'thread/start') {
      this.threadCount = (this.threadCount ?? 0) + 1
      const result = threadStartResponse(`thread-${this.threadCount}`, {
        ephemeral: params.ephemeral === true,
      })
      const invalidResponse = validateResponse('thread/start', result)
      if (invalidResponse.length > 0) {
        failed += 1
        console.log(`FAIL  schema-invalid thread/start response: ${invalidResponse.join('; ')}`)
      }
      return result
    }
    if (method === 'turn/start') {
      if (this.hangNextTurn) {
        this.hangNextTurn = false
        this.turns.push({ text: (params.input ?? []).map(part => part?.text ?? '').join(''), hung: true })
        // Exactly the shape that used to park a turn: the write is accepted, the reply
        // never comes, and only the signal can end the wait.
        return await new Promise((_, reject) => {
          signal?.addEventListener('abort', () => { reject(new Error('the child never answered')) }, { once: true })
        })
      }
      this.turns.push({ text: (params.input ?? []).map(part => part?.text ?? '').join('') })
      setTimeout(() => {
        this.emit('item/agentMessage/delta', { threadId: params.threadId, turnId: 'turn-ok', itemId: 'item-1', delta: 'ok' })
        this.emit('turn/completed', { threadId: params.threadId, turn: { id: 'turn-ok', status: 'completed', items: [] } })
      }, 0)
      const result = { turn: { id: 'turn-ok', status: 'inProgress', items: [] } }
      const invalidResponse = validateResponse('turn/start', result)
      if (invalidResponse.length > 0) {
        failed += 1
        console.log(`FAIL  schema-invalid turn/start response: ${invalidResponse.join('; ')}`)
      }
      return result
    }
    return {}
  }
}

let server = new SilentServer()
const runtime = {
  cwd: () => '/tmp',
  idleRecycleMs: () => 600_000,
  maxThreads: () => 8,
  enabledModels: () => [],
  sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }),
  // A fresh fake instance serves after the first one is isolated; never revive the isolated instance.
  ensureServer: async () => server,
}
const adapter = new CodexChatAdapter(
  { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
  () => server,
  {},
  runtime,
  // The idle budget is the deadline's ceiling: 250 ms here, 30 s capped in production.
  250,
  { warn: () => {} },
)

const session = 'deadline-session'
const firstServer = server
firstServer.hangNextTurn = true
const startedAt = Date.now()
let error
try {
  for await (const _ of adapter.stream({ model: 'gpt-6.3-astra', messages: [user('one')], sessionId: session })) {
    /* the turn must not arrive */
  }
} catch (caught) {
  error = caught
}
const elapsed = Date.now() - startedAt
check(error !== undefined && elapsed < 3_000, 'an unanswered turn/start does not park the turn',
  `-> ${elapsed} ms, ${error?.message ?? 'no error'}`)

check(error?.code === 'TIMEOUT', 'hung turn/start reports the bounded TIMEOUT error', `-> ${error?.code ?? 'none'}`)
// Shared child is isolated (not killed) so other admitted work drains; this turn stays unknown and is not replayed.
check(firstServer.isolated === 1 && (firstServer.stopped ?? 0) === 0 && firstServer.accepting === false && firstServer.turns.filter(t => t.hung === true).length === 1
  && firstServer.calls.filter(call => call === 'turn/start').length === 1,
  'a timed-out ordinary turn isolates the shared child once without stopping or replaying it',
  `-> isolated=${firstServer.isolated ?? 0} stopped=${firstServer.stopped ?? 0} turns=${firstServer.turns.length}`)

// The session lock must be free again on a fresh instance; the isolated instance is not revived.
server = new SilentServer()
const replacement = server
const second = []
for await (const chunk of adapter.stream({ model: 'gpt-6.3-astra', messages: [user('one'), user('two')], sessionId: session })) {
  second.push(chunk.type)
}
check(second.includes('finish') && replacement.calls.includes('thread/start') && replacement.calls.includes('turn/start'),
  'the session is usable on a fresh child after the deadline', `-> ${JSON.stringify(second)}`)

// The thread is forgotten too: the replacement starts its own thread; the hung turn was never replayed on it.
check(firstServer.calls.filter(call => call === 'thread/start').length === 1 && replacement.calls.filter(call => call === 'thread/start').length === 1
  && firstServer.calls.filter(call => call === 'turn/start').length === 1 && replacement.calls.filter(call => call === 'turn/start').length === 1,
  'a timed-out turn forgets its thread; replacement starts fresh without replay',
  `-> old thread/start=${firstServer.calls.filter(call => call === 'thread/start').length}, new thread/start=${replacement.calls.filter(call => call === 'thread/start').length}`)

// 3. The unified request bound has two distinct contracts: a not-running server never sends;
//    a running server with silent non-allowlisted request is bounded/named while still alive.
{
  const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
  const stoppedServer = new CodexAppServer({ bin: 'unused', cwd: '/tmp', logger: quiet, clientVersion: '0' })
  let notRunningError; const notRunningStart = Date.now()
  try { await stoppedServer.request('test/guarded', {}, undefined, 60) } catch (error) { notRunningError = error }
  check(notRunningError !== undefined && /not running/.test(String(notRunningError.message)) && Date.now() - notRunningStart < 50,
    'a not-running AppServer rejects immediately before transport', `-> ${Date.now() - notRunningStart} ms, ${notRunningError?.message ?? 'no error'}`)
}
{
  const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
  const transport = new JsonRpcLineTransport(new PassThrough(), new PassThrough())
  const runningServer = new CodexAppServer({ bin: 'unused', cwd: '/tmp', logger: quiet, clientVersion: '0', stopTimings: { termMs: 5, killMs: 10, waitMs: 100 } })
  const child = new EventEmitter(); child.exitCode = null; child.signalCode = null
  child.stdin = { end() { queueMicrotask(() => { if (child.exitCode === null) { child.exitCode = 0; child.emit('exit', 0, null) } }) } }
  child.kill = () => {}
  Object.assign(runningServer, { transport, alive: true, child })
  let boundError
  const startedAt = Date.now()
  try { await runningServer.request('test/guarded', {}, undefined, 60) } catch (error) { boundError = error }
  const elapsed = Date.now() - startedAt
  check(boundError?.code === 'TIMEOUT' && /test\/guarded/.test(String(boundError.message)) && elapsed >= 40 && elapsed < 1_000 && runningServer.running === true,
    'running server bounds and names a silent non-allowlisted request without declaring the child dead',
    `-> ${elapsed} ms, ${boundError?.code ?? 'no error'}, running=${runningServer.running}`)
  await runningServer.stop().catch(() => {})
  check(runningServer.running === false, 'explicit stop after the bounded request leaves no live instance', `-> running ${runningServer.running}`)
}

console.log(failed === 0 ? 'ALL PASS' : `${failed} CHECK(S) FAILED`)
process.exitCode = failed === 0 ? 0 : 1
