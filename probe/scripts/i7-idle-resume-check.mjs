#!/usr/bin/env node
// Focused live probe for idle resume against a real Codex CLI.
//
// Two small turns run in a temporary CODEX_HOME with a private auth copy. The
// second turn forces the idle path, so it must call thread/resume, verify the
// latest completed turn through thread/turns/list, and append to the same
// thread instead of starting a fresh one. `--live` is required: without it this
// script neither starts the CLI nor consumes model quota.
//
// Run: node probe/scripts/i7-idle-resume-check.mjs --live
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { CodexAppServer } from '../../lib/appserver.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { turnEnvironmentPreface } from '../../lib/request-projection.js'
import { codexBin, codexCliVersion } from '../../scripts/lib/codex-bin.mjs'
import { createIsolatedCodexHome } from '../../scripts/lib/codex-probe-home.mjs'
import { readCatalogPages, selectFirstVisibleModel, TurnBudget, guardTurnRequests } from './lib/live-model-selection.mjs'
import { preflightLiveStart, PreflightError } from './lib/live-probe-contract.mjs'

const CWD = resolve(import.meta.dirname, '..', '..')
const USAGE = `Usage:
  node probe/scripts/i7-idle-resume-check.mjs --live --authorized-by ID --budget-turns N   explicit-source turns (requires DSH_CODEXCLI_PROBE_SOURCE_HOME and absolute CODEX_BIN)`
const sleep = ms => new Promise(resolveSleep => { setTimeout(resolveSleep, ms) })

const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) {
  console.log(USAGE)
  process.exit(0)
}
if (args.length === 0) {
  console.log(USAGE)
  process.exit(0)
}
if (args.includes('--live')) {
  try { await live(args) } catch (error) { if (error instanceof PreflightError) { console.error(`live preflight refused: ${error.message}`); process.exitCode = 2 } else throw error }
} else {
  console.error(`invalid arguments: ${args.join(' ')}\n\n${USAGE}`); process.exitCode = 2
}

async function live(args) {
  const preflight = preflightLiveStart(args, { requireAuth: true })
  if (preflight.budgetTurns < 2) throw new PreflightError('i7 requires --budget-turns >= 2 (two-turn sequence) before any CLI start')
  const probeHome = createIsolatedCodexHome('codex-cli-i7-', preflight.sourceHome)
  const originalEnv = { ...process.env }
  const allowEnv = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_[A-Z_]+|TMPDIR|TEMP|TMP|V024_[A-Z0-9_]+)$/
  for (const key of Object.keys(process.env)) if (!allowEnv.test(key)) delete process.env[key]
  process.env.CODEX_HOME = probeHome.home
  process.env.HOME = probeHome.home
  const bin = preflight.codexBin
  // Version child starts only after the whitelisted isolated HOME/CODEX_HOME environment is established.
  let version
  try { version = codexCliVersion(bin) } catch (error) {
    probeHome.cleanup()
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, originalEnv)
    throw error
  }
  console.log(`cli: codex-cli ${version}`)
  const work = resolve(probeHome.home, 'work')
  mkdirSync(work)

  let server
  let failures = 0
  let runError
  const check = (ok, label, detail = '') => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
    if (!ok) failures += 1
  }

  try {
    server = new CodexAppServer({ bin, cwd: work, clientVersion: version })
    const calls = []
    let turnStartDispatches = 0
    let listSucceeded = false
    let appendStartedAfterListCompleted = false
    let gateThreadId; let gateTurnId; let firstResumeOk = false; let firstListMatches = false; let gateTurnVerified = false
    const originalRequest = server.request.bind(server)
    const originalDetached = typeof server.requestDetached === 'function' ? server.requestDetached.bind(server) : undefined
    const preDispatch = (method, params) => {
      if (method === 'thread/start' && gateThreadId !== undefined) throw new Error('pre-dispatch gate refused a replacement thread/start after the first thread was created')
      if (method === 'turn/start') {
        if (turnStartDispatches >= 1) {
          if (!(gateTurnVerified && firstResumeOk && firstListMatches && typeof gateThreadId === 'string' && params?.threadId === gateThreadId)) throw new Error('pre-dispatch gate refused second turn/start: first turn/resume/turns-list evidence missing or mismatched')
        }
        turnStartDispatches += 1
        if (turnStartDispatches === 2) appendStartedAfterListCompleted = listSucceeded && firstListMatches
      }
      const call = { method, params, result: undefined }
      calls.push(call)
      return call
    }
    const observeResult = (call, result) => {
      call.result = result
      const { method, params } = call
      if (method === 'thread/start' && gateThreadId === undefined) gateThreadId = result?.thread?.id
      if (method === 'turn/start' && gateTurnId === undefined) gateTurnId = result?.turn?.id
      if (method === 'thread/resume') firstResumeOk = params?.threadId === gateThreadId && result?.thread?.id === gateThreadId
      if (method === 'thread/turns/list') {
        listSucceeded = true
        const latest = Array.isArray(result?.data) ? result.data[0] : undefined
        firstListMatches = params?.threadId === gateThreadId && typeof gateTurnId === 'string' && latest?.id === gateTurnId && latest?.status === 'completed'
      }
    }
    server.request = async (method, params, signal, timeoutMs) => {
      const call = preDispatch(method, params)
      call.result = await originalRequest(method, params, signal, timeoutMs)
      observeResult(call, call.result)
      return call.result
    }
    if (originalDetached !== undefined) {
      server.requestDetached = (method, params, signal) => {
        const call = preDispatch(method, params)
        const handle = originalDetached(method, params, signal)
        if (handle?.state !== 'sent') return handle
        const terminal = handle.terminal.then(value => {
          if (value?.kind === 'response') observeResult(call, value.value)
          return value
        })
        return { ...handle, terminal }
      }
    }
    await server.start()
    check(server.running === true, 'app-server started', 'fields=userAgent,codexHome,platformFamily,platformOs')

    const paged = await readCatalogPages(async (cursor, info) => await server.request('model/list', cursor === undefined ? {} : { cursor }, undefined, info.remainingMs), { maxPages: 20, budgetMs: 6000 })
    const selectedModel = selectFirstVisibleModel(paged.rows)
    const model = selectedModel.model
    console.log(`model: ${model}`)
    const turnBudget = new TurnBudget(2) // hard cap: i7 sequence never permits a third turn/start even with larger requested budget
    guardTurnRequests(server, turnBudget)

    const runtime = {
      cwd: () => work,
      idleRecycleMs: () => 1,
      maxThreads: () => 8,
      enabledModels: () => [],
      sessionSurface: () => ({ mode: 'read-only', cwd: work }),
      ensureServer: async () => server,
      serverStopNotice: () => undefined,
    }
    const adapter = new CodexChatAdapter(
      { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
      () => server,
      {},
      runtime,
      60_000,
      { warn: message => console.log('[warn]', message) },
    )
    const sessionId = 'idle-resume-check'
    async function turn(messages) {
      let text = ''
      let finish
      for await (const chunk of adapter.stream({ model, messages, sessionId })) {
        if (chunk.type === 'text-delta' || chunk.type === 'text') {
          text += typeof chunk.text === 'string' ? chunk.text : ''
        }
        if (chunk.type === 'finish') finish = chunk.reason
      }
      return { text, finish }
    }

    const firstUser = { role: 'user', content: [{ type: 'text', text: 'Reply with exactly: PONG1' }] }
    const first = await turn([firstUser])
    check(first.finish?.kind === 'stop', 'turn 1 ended normally', String(first.finish?.kind))
    check(first.text.trim() === 'PONG1', 'turn 1 returned the exact requested text', JSON.stringify(first.text.trim().slice(0, 60)))
    gateTurnVerified = first.finish?.kind === 'stop' && first.text.trim() === 'PONG1'
    let second
    if (gateTurnVerified) {
      await sleep(25)
      second = await turn([
        firstUser,
        { role: 'assistant', content: [{ type: 'text', text: first.text }] },
        { role: 'user', content: [{ type: 'text', text: 'Reply with exactly: PONG2' }] },
      ])
      check(second.finish?.kind === 'stop', 'turn 2 ended normally', String(second.finish?.kind))
      check(second.text.trim() === 'PONG2', 'turn 2 returned the exact requested text', JSON.stringify(second.text.trim().slice(0, 60)))
    } else {
      console.log('SKIP second turn: first turn did not end normally with exact PONG1')
    }

    const starts = calls.filter(call => call.method === 'thread/start')
    const resumes = calls.filter(call => call.method === 'thread/resume')
    const lists = calls.filter(call => call.method === 'thread/turns/list')
    const turnStarts = calls.filter(call => call.method === 'turn/start')
    const startedThreadId = starts[0]?.result?.thread?.id
    const firstTurnId = turnStarts[0]?.result?.turn?.id
    const secondTurnId = turnStarts[1]?.result?.turn?.id
    const listed = lists[0]?.result
    const latestListed = Array.isArray(listed?.data) ? listed.data[0] : undefined
    const expectedSequence = [
      ...Array.from({ length: paged.pageCount }, () => 'model/list'),
      'thread/start', 'turn/start',
      'thread/resume', 'thread/turns/list', 'turn/start',
    ]
    const expectedSecondInput = [{
      type: 'text',
      text: `${turnEnvironmentPreface({ mode: 'read-only', cwd: work })}\n\nReply with exactly: PONG2`,
      text_elements: [],
    }]

    console.log(`calls: ${calls.map(call => call.method).join(' -> ')}`)
    console.log(`turns/list observation: latest.id=${String(latestListed?.id ?? '-')} latest.status=${String(latestListed?.status ?? '-')} itemsRevision=${typeof listed?.itemsRevision}`)
    check(calls.map(call => call.method).join(' -> ') === expectedSequence.join(' -> '),
      'RPC order is start, resume, verified turns/list, then append',
      calls.map(call => call.method).join(' -> '))
    check(appendStartedAfterListCompleted === true,
      'the appended turn started only after turns/list had returned')
    check(starts.length === 1 && resumes.length === 1
      && typeof startedThreadId === 'string' && startedThreadId.length > 0
      && resumes[0]?.params?.threadId === startedThreadId,
    'idle turn resumed the original thread',
    `start=${starts.length} resume=${resumes.length}`)
    check(turnStarts.length === 2 && turnStarts.every(call => call.params?.threadId === startedThreadId),
      'both turn/start calls target that one thread', `${turnStarts.length} turn/start`)
    check(typeof firstTurnId === 'string' && firstTurnId.length > 0
      && typeof secondTurnId === 'string' && secondTurnId.length > 0 && secondTurnId !== firstTurnId,
    'the two turns have distinct non-empty ids')
    check(lists.length === 1 && turnStarts[1]?.params?.threadId === startedThreadId
      && lists[0]?.params?.threadId === startedThreadId
      && lists[0]?.params?.limit === 1 && lists[0]?.params?.sortDirection === 'desc'
      && latestListed?.id === firstTurnId && latestListed?.status === 'completed',
      'turns/list verified the first completed turn before appending',
      `list=${lists.length} first=${String(firstTurnId ?? '-').slice(0, 8)} listed=${String(latestListed?.id ?? '-').slice(0, 8)} status=${String(latestListed?.status ?? '-')}`)
    check(JSON.stringify(turnStarts[1]?.params?.input) === JSON.stringify(expectedSecondInput),
      'the appended turn sends only the new user message',
      JSON.stringify(turnStarts[1]?.params?.input ?? null).slice(0, 140))
  } catch (error) {
    runError = error instanceof Error ? error.stack ?? error.message : String(error)
    failures += 1
  } finally {
    await server?.stop().catch(() => {})
    probeHome.cleanup()
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, originalEnv)
  }

  if (runError !== undefined) console.log(`FAILED TO RUN IDLE-RESUME PROBE:\n${runError}`)
  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
  process.exitCode = failures === 0 ? 0 : 1
}
