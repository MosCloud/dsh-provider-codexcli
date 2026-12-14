#!/usr/bin/env node
// Snapshot, not a default gate: real `apply()` lifecycle persistence checks.
//
// Uses the real plugin entry, real Codex CLI turns and a temporary bindings file.
// Proves commits update the cumulative in-memory record synchronously, so:
//  1) maxThreads=1 A1→B1→B2 before any flush still persists both sessions;
//  2) two adapters imported the same old record do not let the stale adapter
//     overwrite the session another adapter just committed.
//
// Run: node probe/scripts/i6-apply-persistence-check.mjs [--json]
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { writeFile as writeFileAsync } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../../lib/index.js'
import { readCodexAnchor } from '../../scripts/lib/codex-anchor.mjs'
import { codexBin } from '../../scripts/lib/codex-bin.mjs'

const jsonMode = process.argv.includes('--json')
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const anchor = readCodexAnchor(repoRoot)
const versionText = execFileSync(codexBin(), ['--version'], { encoding: 'utf8' }).trim()
const cliVersion = /^codex-cli\s+(\d+\.\d+\.\d+)$/.exec(versionText)?.[1]
const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms) })
const root = mkdtempSync(join(homedir(), '.dsh-apply-persist-'))
const redact = value => typeof value === 'string' ? value.split(root).join('<root>') : value
const home = join(root, 'home')
const work = join(root, 'work')
mkdirSync(home, { recursive: true })
mkdirSync(work, { recursive: true })
symlinkSync(join(homedir(), '.codex', 'auth.json'), join(home, 'auth.json'))
const oldHome = process.env.CODEX_HOME
const oldBindings = process.env.DSH_CODEXCLI_BINDINGS
process.env.CODEX_HOME = home

const results = []
let failed = 0
const check = (ok, label, detail = '') => {
  if (!ok) failed += 1
  if (!jsonMode) console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
}

function mount(bindingsFile, maxThreads, routes, bin = codexBin()) {
  process.env.DSH_CODEXCLI_BINDINGS = bindingsFile
  const logs = []
  const adapters = []
  const disposers = []
  const handlers = new Map()
  const config = {
    codexBin: { get: () => bin },
    cwd: { get: () => work },
    modelCacheTtlMinutes: { get: () => 60 },
    idleRecycleMinutes: { get: () => 60 },
    maxThreads: { get: () => maxThreads },
    models: { get: () => ['gpt-6.3-astra'] },
    threadSection: { get: () => '' },
    refreshToken: { get: () => 0 },
    routes: { get: () => routes },
  }
  const ctx = {
    fiber: { entry: { options: { id: 'llm-codex-cli' } } },
    inject: (_names, callback) => {
      callback({
        effect: fn => { const disposer = fn(); disposers.push(disposer); return disposer },
        settings: { configure: () => {} },
        sessions: { get: id => ({ id }) },
        get: name => name === 'sandboxPolicy'
          ? { resolve: () => ({ mode: 'read-only', workspaceRoot: work }) }
          : undefined,
      })
    },
    effect: (fn) => {
      const disposer = fn()
      disposers.push(() => { if (typeof disposer === 'function') disposer() })
      return disposer
    },
    on: (event, handler) => { handlers.set(event, handler) },
    logger: {
      debug: message => logs.push(`debug: ${String(message)}`),
      info: message => logs.push(`info: ${String(message)}`),
      warn: message => logs.push(`warn: ${String(message)}`),
      error: message => logs.push(`error: ${String(message)}`),
    },
    llm: {
      registerAdapter: (_providers, adapter) => { adapters.push(adapter); return () => {} },
      registerConfigurableProviders: () => () => {},
    },
  }
  apply(ctx, config)
  let disposed = false
  const dispose = async () => {
    if (disposed) return
    disposed = true
    for (const disposer of disposers.reverse()) {
      if (typeof disposer === 'function') await disposer()
    }
    await sleep(350)
  }
  return { adapters, dispose, logs }
}

async function streamTurn(adapter, messages, sessionId) {
  let text = ''
  let turnId
  let threadId
  let finishKind
  for await (const chunk of adapter.stream({ model: 'gpt-6.3-astra', messages, sessionId })) {
    if (chunk.type === 'text-delta') text += chunk.text
    if (chunk.type === 'finish') {
      finishKind = chunk.reason?.kind
      turnId = chunk.replayState?.response?.turnId
      threadId = chunk.replayState?.response?.threadId
    }
  }
  return { text, turnId, threadId, finishKind }
}

const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
const assistant = text => ({ role: 'assistant', content: [{ type: 'text', text }] })
const readBindings = file => JSON.parse(readFileSync(file, 'utf8'))
let active

try {
  if (cliVersion === undefined || cliVersion !== anchor.codexVersion) {
    failed += 1
    if (!jsonMode) console.log(`FAIL  CLI version ${JSON.stringify(versionText)} does not match anchor ${anchor.codexVersion}`)
  } else {
    // --- 1. recycle before any debounce flush keeps dormant A --------------------
    const file1 = join(root, 'bindings-1.json')
    const routes1 = {
      'codex-cli-chat': { displayName: 'probe', tools: false, serviceTier: 'default' },
    }
    const realSetTimeout = globalThis.setTimeout
    const realClearTimeout = globalThis.clearTimeout
    const fakeHandles = new Set()
    const capturedTimers = []
    globalThis.setTimeout = (fn, delay, ...args) => {
      if (delay === 1_000 && typeof fn === 'function' && String(fn).includes('saveState')) {
        const handle = { unref() {}, ref() {} }
        fakeHandles.add(handle)
        capturedTimers.push({ fn, args })
        return handle
      }
      return realSetTimeout(fn, delay, ...args)
    }
    globalThis.clearTimeout = handle => {
      if (fakeHandles.delete(handle)) return
      realClearTimeout(handle)
    }
    let a
    let b1
    let b2
    let first
    let afterDispose
    try {
      first = mount(file1, 1, routes1)
      active = first
      a = await streamTurn(first.adapters[0], [user('Reply with exactly: A1')], 'session-a')
      b1 = await streamTurn(first.adapters[0], [user('Reply with exactly: B1')], 'session-b')
      b2 = await streamTurn(
        first.adapters[0],
        [user('Reply with exactly: B1'), assistant(b1.text), user('Reply with exactly: B2')],
        'session-b',
      )
      const threads = first.adapters[0].threads
      check(a.finishKind === 'stop' && b1.finishKind === 'stop' && b2.finishKind === 'stop',
        'maxThreads=1 A1→B1→B2 all complete', JSON.stringify({ a: a.finishKind, b1: b1.finishKind, b2: b2.finishKind }))
      check(capturedTimers.length === 1 && !existsSync(file1)
        && threads?.has('session-a') === false && threads?.has('session-b') === true,
      'before the first controlled flush: zero disk writes, A evicted, B live',
      JSON.stringify({ captured: capturedTimers.length, fileExists: existsSync(file1), aInMemory: threads?.has('session-a'), bInMemory: threads?.has('session-b') }))
      capturedTimers[0]?.fn(...(capturedTimers[0]?.args ?? []))
      await sleep(250)
      const firstFlush = readBindings(file1)
      check(firstFlush.v === 2 && firstFlush.bindings?.['session-a']?.threadId === a.threadId
        && firstFlush.bindings?.['session-b']?.threadId === b2.threadId
        && firstFlush.bindings?.['session-a']?.lastTurnId === a.turnId
        && firstFlush.bindings?.['session-b']?.lastTurnId === b2.turnId,
      'the first flush after A is already recycled persists both session-a and session-b',
      JSON.stringify({
        sessions: Object.keys(firstFlush.bindings ?? {}).sort(),
        aTurn: firstFlush.bindings?.['session-a']?.lastTurnId === a.turnId,
        bTurn: firstFlush.bindings?.['session-b']?.lastTurnId === b2.turnId,
      }))
      await first.dispose()
      active = undefined
      afterDispose = readBindings(file1)
      results.push({
        arm: 'apply-recycle-before-flush',
        finish: [a.finishKind, b1.finishKind, b2.finishKind],
        firstFlushSessions: Object.keys(firstFlush.bindings ?? {}).sort(),
        firstFlushA: redact(firstFlush.bindings?.['session-a']?.lastTurnId),
        firstFlushB: redact(firstFlush.bindings?.['session-b']?.lastTurnId),
        sessionsAfterDispose: Object.keys(afterDispose.bindings ?? {}).sort(),
      })
    } finally {
      globalThis.setTimeout = realSetTimeout
      globalThis.clearTimeout = realClearTimeout
    }
    check(afterDispose?.v === 2 && afterDispose.bindings?.['session-a']?.threadId === a.threadId
      && afterDispose.bindings?.['session-b']?.threadId === b2.threadId
      && afterDispose.bindings?.['session-a']?.lastTurnId === a.turnId
      && afterDispose.bindings?.['session-b']?.lastTurnId === b2.turnId,
    'real apply persists both recycled session-a and live session-b v2 records',
    JSON.stringify(Object.keys(afterDispose?.bindings ?? {}).sort()))

    // --- 2. two adapters import the old record; stale adapter cannot overwrite --
    const file2 = join(root, 'bindings-2.json')
    writeFileSync(file2, JSON.stringify(afterDispose))
    const routes2 = {
      'codex-cli-chat': { displayName: 'probe chat', tools: false, serviceTier: 'default' },
      'codex-cli-fast': { displayName: 'probe fast', tools: false, serviceTier: 'default' },
    }
    const second = mount(file2, 8, routes2)
    active = second
    check(second.adapters.length === 2, 'two route adapters were mounted',
      JSON.stringify({ adapters: second.adapters.length }))
    const updated = await streamTurn(
      second.adapters[0],
      [user('Reply with exactly: A1'), assistant(a.text), user('Reply with exactly: A2')],
      'session-a',
    )
    await second.dispose()
    active = undefined
    const finalFile = readBindings(file2)
    const finalA = finalFile.bindings?.['session-a']
    results.push({
      arm: 'apply-two-adapters-stale-snapshot',
      finish: updated.finishKind,
      updatedTurnId: redact(updated.turnId),
      persistedTurnId: redact(finalA?.lastTurnId),
      sessions: Object.keys(finalFile.bindings ?? {}).sort(),
    })
    check(updated.finishKind === 'stop' && updated.turnId !== a.turnId
      && finalA?.lastTurnId === updated.turnId && finalA?.threadId === a.threadId
      && finalFile.bindings?.['session-b']?.threadId === b2.threadId,
    'two-adapter apply keeps the newer session-a commit and the dormant session-b record',
    JSON.stringify({ updated: redact(updated.turnId), persisted: redact(finalA?.lastTurnId), sessions: Object.keys(finalFile.bindings ?? {}).sort() }))

    // --- 3. dispose before asynchronous load finishes must not write {} -------
    const fifo = join(root, 'bindings-fifo')
    execFileSync('mkfifo', [fifo])
    const third = mount(fifo, 8, routes1, join(root, 'missing-codex'))
    active = third
    await sleep(80)
    const disposing = third.dispose()
    await sleep(40)
    const writer = writeFileAsync(fifo, '{"v":2,"bindings":{}}\n')
    await writer
    await disposing
    active = undefined
    const stillFifo = lstatSync(fifo).isFIFO()
    results.push({ arm: 'apply-dispose-before-load', stillFifo })
    check(stillFifo, 'dispose before load completes skips the empty write and leaves the binding path untouched')
  }
} catch (error) {
  failed += 1
  if (!jsonMode) console.log('FAILED TO RUN APPLY PERSISTENCE PROBE:', error instanceof Error ? error.stack : String(error))
} finally {
  await active?.dispose()
  rmSync(root, { recursive: true, force: true })
  if (oldHome === undefined) delete process.env.CODEX_HOME
  else process.env.CODEX_HOME = oldHome
  if (oldBindings === undefined) delete process.env.DSH_CODEXCLI_BINDINGS
  else process.env.DSH_CODEXCLI_BINDINGS = oldBindings
}

if (jsonMode) {
  console.log(JSON.stringify({
    codexVersion: cliVersion, anchorCodexVersion: anchor.codexVersion,
    results, failed,
  }, null, 2))
} else {
  console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
}
process.exitCode = failed === 0 ? 0 : 1
