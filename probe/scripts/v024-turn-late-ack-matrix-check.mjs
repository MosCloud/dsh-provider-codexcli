#!/usr/bin/env node
// Real CodexAppServer + fake CLI transport matrix for late turn/start ACK (B9).
// Default timings are production timings (10s caller deadline, 90s isolation hard
// limit, 101s healthy B completion). No real model or CLI is called.
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CodexAppServer } from '../../lib/appserver.js'
import { CodexChatAdapter } from '../../lib/adapter.js'

const args = process.argv.slice(2)
const selectedArg = args.find(arg => arg.startsWith('--arms='))
const selected = selectedArg === undefined ? undefined : new Set(selectedArg.slice('--arms='.length).split(',').filter(Boolean))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let failures = 0
let checks = 0
const check = (ok, label, detail = '') => {
  checks += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}
let unhandled = 0
process.on('unhandledRejection', () => { unhandled += 1 })

const ARMS = [
  { name: 'control11', ackMs: 11000, abortAtMs: undefined, bCompleteMs: 101000 },
  { name: 'main62', ackMs: 62000, abortAtMs: undefined, bCompleteMs: 101000 },
  { name: 'cancel1_62', ackMs: 62000, abortAtMs: 1000, bCompleteMs: 101000 },
  { name: 'noAck', ackMs: null, abortAtMs: undefined, bCompleteMs: 101000, hardStop: true },
  { name: 'terminalBeforeAck', ackMs: 62000, terminalBeforeAckMs: 12000, abortAtMs: undefined, bCompleteMs: 101000 },
  { name: 'processExit', ackMs: 62000, exitAtMs: 13000, abortAtMs: undefined, bCompleteMs: 101000, exitExpected: true },
]

function fakeCliSource(config, trace) {
  return `#!/usr/bin/env node
import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
const cfg = ${JSON.stringify(config)}
const tracePath = ${JSON.stringify(trace)}
const trace = value => appendFileSync(tracePath, JSON.stringify({ ...value, t: Date.now() }) + '\\n')
let n = 0
let ping
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n')
for await (const line of createInterface({ input: process.stdin })) {
  let m
  try { m = JSON.parse(line) } catch { continue }
  const { id, method, params = {} } = m
  if (typeof method !== 'string') continue
  if (method === 'initialize') { send({ id, result: { userAgent: 'fake' } }); continue }
  if (method === 'thread/start') {
    const threadId = ++n === 1 ? 'A' : 'B'
    trace({ type: 'thread-start', threadId })
    send({ id, result: { thread: { id: threadId } } })
    continue
  }
  if (method === 'turn/start') {
    const threadId = params.threadId
    const turnId = threadId + '-turn'
    trace({ type: 'turn-start', threadId, turnId })
    if (threadId === 'A') {
      if (cfg.exitAtMs !== undefined) {
        setTimeout(() => { trace({ type: 'exit', threadId }); process.exit(0) }, cfg.exitAtMs)
      }
      if (cfg.terminalBeforeAckMs !== undefined) {
        setTimeout(() => {
          trace({ type: 'terminal', threadId, turnId, status: 'completed' })
          send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [] } } })
        }, cfg.terminalBeforeAckMs)
      }
      if (cfg.ackMs === null) {
        trace({ type: 'ack-never', threadId })
      } else {
        setTimeout(() => {
          trace({ type: 'ack', threadId, turnId })
          send({ id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } })
        }, cfg.ackMs)
      }
    } else {
      trace({ type: 'ack', threadId, turnId })
      send({ id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } })
      let done = false
      ping = setInterval(() => {
        if (done) return
        send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'ping', delta: '.' } })
      }, 2000)
      ping.unref?.()
      setTimeout(() => {
        if (done) return
        done = true
        clearInterval(ping)
        trace({ type: 'terminal', threadId, turnId, status: 'completed' })
        send({ method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', id: 'm', text: 'ok', phase: 'final_answer' } } })
        send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [] } } })
      }, cfg.bCompleteMs)
    }
    continue
  }
  if (method === 'turn/interrupt') {
    const { threadId, turnId } = params
    trace({ type: 'interrupt', threadId, turnId })
    send({ id, result: {} })
    if (threadId === 'A') {
      trace({ type: 'terminal', threadId, turnId, status: 'interrupted' })
      send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'interrupted', items: [] } } })
    }
    continue
  }
  send({ id, error: { code: -32601, message: 'unsupported ' + method } })
}
`
}

async function runArm(spec, root) {
  const dir = join(root, spec.name)
  mkdirSync(dir)
  const tracePath = join(dir, 'trace.jsonl')
  const bin = join(dir, 'fake-cli.mjs')
  writeFileSync(bin, fakeCliSource(spec, tracePath))
  chmodSync(bin, 0o755)
  const warnings = []
  const logger = {
    debug() {},
    warn: message => { warnings.push(String(message)) },
  }
  const server = new CodexAppServer({ bin, cwd: dir, logger, clientVersion: '0' })
  await server.start()
  const runtime = {
    cwd: () => dir,
    sessionSurface: () => ({ mode: 'read-only', cwd: dir }),
    idleRecycleMs: () => 1_000_000,
    maxThreads: () => 8,
    enabledModels: () => [],
    ensureServer: async () => server,
  }
  const adapter = new CodexChatAdapter(
    { provider: 'codex-cli-work', displayName: 'work', mode: 'chat', serviceTier: 'default' },
    () => server,
    {},
    runtime,
    1_800_000,
    logger,
  )
  const collect = async (sessionId, signal) => {
    const startedAt = Date.now()
    let finish, errorCode, errorMessage, text = ''
    const chunks = []
    try {
      for await (const chunk of adapter.stream({
        model: 'a', sessionId, signal,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'GO' }] }],
      })) {
        chunks.push(chunk.type)
        if (chunk.type === 'text-delta') text += chunk.text
        if (chunk.type === 'finish') finish = chunk.reason?.kind
      }
    } catch (error) {
      errorCode = error?.code
      errorMessage = error?.message
    }
    return { finish, errorCode, errorMessage, text, chunks, elapsed: Date.now() - startedAt }
  }
  const ac = new AbortController()
  const aPromise = collect('a', ac.signal)
  await sleep(100)
  const bPromise = collect('b', undefined)
  if (spec.abortAtMs !== undefined) setTimeout(() => ac.abort(), spec.abortAtMs)
  const [a, b] = await Promise.all([aPromise, bPromise])
  if (spec.hardStop === true) {
    const until = Date.now() + 3000
    while (!server.processTerminated && Date.now() < until) await sleep(20)
  } else if (spec.exitExpected === true) {
    const until = Date.now() + 3000
    while (!server.processTerminated && Date.now() < until) await sleep(20)
  } else if (spec.abortAtMs === undefined) {
    // The isolated server must reclaim after healthy B finishes.
    await Promise.race([server.waitForTermination(), sleep(2000)])
  }
  const stillRunning = server.running
  const terminated = server.processTerminated
  const notice = server.closureNotice
  const cleanupsAfter = server.lateCleanups?.size ?? -1
  const waitersAfter = server.terminatedWaiters?.size ?? -1
  if (server.running || !terminated) await server.stop().catch(() => {})
  else await server.stop().catch(() => {})
  const trace = existsSync(tracePath)
    ? readFileSync(tracePath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    : []
  return { spec, a, b, trace, warnings, stillRunning, terminated, notice, cleanupsAfter, waitersAfter }
}

function traceCount(trace, predicate) { return trace.filter(predicate).length }

const root = mkdtempSync(join(tmpdir(), 'v024-late-ack-matrix-'))
try {
  const arms = ARMS.filter(arm => selected === undefined || selected.has(arm.name))
  if (arms.length === 0) throw new Error('no matching arms')
  console.log(`arms: ${arms.map(arm => arm.name).join(', ')} (production timings; parallel, about 105s)`)
  const results = await Promise.all(arms.map(arm => runArm(arm, root)))
  for (const result of results) {
    const { spec, a, b, trace, warnings, stillRunning, terminated, notice, cleanupsAfter, waitersAfter } = result
    const label = spec.name
    const aTurns = traceCount(trace, row => row.type === 'turn-start' && row.threadId === 'A')
    const bTurns = traceCount(trace, row => row.type === 'turn-start' && row.threadId === 'B')
    const aInterrupts = traceCount(trace, row => row.type === 'interrupt' && row.threadId === 'A')
    const aAcks = traceCount(trace, row => row.type === 'ack' && row.threadId === 'A')
    const noReplay = aTurns === 1 && bTurns === 1
    const bHealthy = spec.hardStop === true || spec.exitExpected === true
      ? true
      : b.finish === 'stop' && b.text === 'ok' && b.errorCode === undefined
    const aFailed = a.errorCode === (spec.abortAtMs === undefined ? 'TIMEOUT' : 'ABORTED')
      && a.finish === undefined && !a.chunks.includes('finish') && !a.chunks.includes('block-end')
    if (spec.hardStop === true) {
      check(aFailed && b.errorCode === 'TRANSPORT' && String(b.errorMessage ?? '').includes('isolation limit')
        && aInterrupts === 0 && noReplay && terminated === true && String(notice ?? '').includes('isolation limit')
        && cleanupsAfter === 0 && waitersAfter === 0 && unhandled === 0,
      `${label}: permanent no-ACK keeps hard upper bound, retires shared child once, releases observation on termination, no replay/commit`,
      JSON.stringify({ a: { code: a.errorCode, elapsed: a.elapsed, chunks: a.chunks }, b: { code: b.errorCode, elapsed: b.elapsed, message: String(b.errorMessage ?? '').slice(0, 120) }, aTurns, bTurns, aInterrupts, terminated, notice, cleanupsAfter, waitersAfter, unhandled }))
      continue
    }
    if (spec.exitExpected === true) {
      check(aFailed && b.errorCode === 'TRANSPORT' && aInterrupts === 0 && noReplay && terminated === true
        && cleanupsAfter === 0 && waitersAfter === 0 && unhandled === 0,
      `${label}: process exit before ACK releases detach observers without interrupt or unhandled rejection; no replay`,
      JSON.stringify({ a: { code: a.errorCode, elapsed: a.elapsed }, b: { code: b.errorCode, elapsed: b.elapsed, message: String(b.errorMessage ?? '').slice(0, 120) }, aTurns, bTurns, aInterrupts, terminated, notice, cleanupsAfter, waitersAfter, unhandled }))
      continue
    }
    const expectedInterrupts = spec.terminalBeforeAckMs !== undefined ? 0 : 1
    const traceOrderOk = spec.terminalBeforeAckMs === undefined
      ? true
      : trace.findIndex(row => row.type === 'terminal' && row.threadId === 'A' && row.status === 'completed')
        < trace.findIndex(row => row.type === 'ack' && row.threadId === 'A')
    const isolated = spec.abortAtMs === undefined
    const isolationOk = isolated
      ? terminated === true && stillRunning === false && !String(notice ?? '').includes('isolation limit')
      : stillRunning === true && terminated === false
    check(aFailed && bHealthy && noReplay && aInterrupts === expectedInterrupts
      && (spec.terminalBeforeAckMs === undefined || aAcks === 1)
      && traceOrderOk && cleanupsAfter === 0 && waitersAfter === 0 && (spec.terminalBeforeAckMs === undefined || warnings.some(w => w.includes('buffered matching terminal')))
      && isolationOk && b.elapsed >= 100_000 && unhandled === 0,
    `${label}: A late ACK handled exactly once, B completes healthy at ~101s past hard limit without replay/commit`,
    JSON.stringify({ a: { code: a.errorCode, elapsed: a.elapsed, chunks: a.chunks }, b: { finish: b.finish, text: b.text, elapsed: b.elapsed, code: b.errorCode }, aTurns, bTurns, aAcks, aInterrupts, traceOrderOk, isolated, terminated, stillRunning, notice, cleanupsAfter, waitersAfter, warnings: warnings.slice(-3), unhandled }))
  }
  console.log(failures === 0 ? `\nALL PASS (${checks} checks)` : `\n${failures}/${checks} FAILED`)
  process.exitCode = failures === 0 ? 0 : 1
} finally {
  rmSync(root, { recursive: true, force: true })
}
