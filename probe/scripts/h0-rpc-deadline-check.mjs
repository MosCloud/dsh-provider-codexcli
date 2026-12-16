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

const server = new SilentServer()
const runtime = {
  cwd: () => '/tmp',
  idleRecycleMs: () => 600_000,
  maxThreads: () => 8,
  enabledModels: () => [],
  sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }),
  // The plugin restarts a stopped child; the fake models that by reviving itself.
  ensureServer: async () => { server.running = true; return server },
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
server.hangNextTurn = true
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

// The lock must be free again: one hung request must not make the session unusable.
const second = []
for await (const chunk of adapter.stream({ model: 'gpt-6.3-astra', messages: [user('one'), user('two')], sessionId: session })) {
  second.push(chunk.type)
}
check(second.includes('finish'), 'the session is usable after the deadline', `-> ${JSON.stringify(second)}`)

// The thread is forgotten too: a child that answers late could still accept the orphan
// turn into it, and the next request must not be folded into that.
check(server.calls.filter(call => call === 'thread/start').length === 2,
  'a timed-out turn forgets its thread', `-> ${server.calls.filter(call => call === 'thread/start').length} thread/start call(s)`)

// A hung child still reports running, so nothing else replaces it. Stopping it is what
// actually ends the work: an interrupt could arrive before the late turn is accepted.
check(server.stopped === 1, 'a timed-out control call stops the child', `-> ${server.stopped ?? 0} stop(s)`)

// 3. The unified request bound itself, without spawning anything: a transport wired to
//    pipes nobody writes to never answers, which is exactly the shape being guarded.
{
  const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
  const transport = new JsonRpcLineTransport(new PassThrough(), new PassThrough())
  const server = new CodexAppServer({ bin: 'unused', cwd: '/tmp', logger: quiet, clientVersion: '0' })
  Object.assign(server, { transport })
  let boundError
  const startedAt = Date.now()
  try {
    await server.request('initialize', {}, undefined, 60)
  } catch (error) {
    boundError = error
  }
  const elapsed = Date.now() - startedAt
  check(boundError?.code === 'TIMEOUT' && elapsed < 1_000, 'every request is bounded and named',
    `-> ${elapsed} ms, ${boundError?.code ?? 'no error'}`)
  check(server.running === false, 'a request timeout leaves no live instance', `-> running ${server.running}`)
  await server.stop().catch(() => {})
}

console.log(failed === 0 ? 'ALL PASS' : `${failed} CHECK(S) FAILED`)
process.exitCode = failed === 0 ? 0 : 1
