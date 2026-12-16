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

const CWD = resolve(import.meta.dirname, '..', '..')
const USAGE = `Usage:
  node probe/scripts/i7-idle-resume-check.mjs --live   two real turns in a temporary CODEX_HOME`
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
const unknown = args.filter(arg => arg !== '--live')
if (unknown.length > 0) {
  console.error(`invalid arguments: ${unknown.join(' ')}\n\n${USAGE}`)
  process.exitCode = 2
} else if (args.includes('--live')) {
  await live()
}

async function live() {
  const bin = codexBin()
  const version = codexCliVersion(bin)
  console.log(`cli: codex-cli ${version}`)
  const probeHome = createIsolatedCodexHome('codex-cli-i7-')
  const work = resolve(probeHome.home, 'work')
  mkdirSync(work)
  const originalHome = process.env.CODEX_HOME
  process.env.CODEX_HOME = probeHome.home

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
    const originalRequest = server.request.bind(server)
    server.request = async (method, params, signal, timeoutMs) => {
      if (method === 'turn/start') {
        turnStartDispatches += 1
        if (turnStartDispatches === 2) appendStartedAfterListCompleted = listSucceeded
      }
      const call = { method, params, result: undefined }
      calls.push(call)
      call.result = await originalRequest(method, params, signal, timeoutMs)
      if (method === 'thread/turns/list') listSucceeded = true
      return call.result
    }
    await server.start()
    check(server.running === true, 'app-server started', server.userAgent ?? '')

    const raw = await server.request('model/list', {})
    const rows = Array.isArray(raw?.data) ? raw.data : []
    const model = (rows.find(row => row?.hidden !== true && typeof row?.model === 'string')
      ?? rows.find(row => typeof row?.model === 'string'))?.model
    if (typeof model !== 'string' || model.length === 0) throw new Error('model/list returned no usable model')
    console.log(`model: ${model}`)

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

    await sleep(25)
    const second = await turn([
      firstUser,
      { role: 'assistant', content: [{ type: 'text', text: first.text }] },
      { role: 'user', content: [{ type: 'text', text: 'Reply with exactly: PONG2' }] },
    ])
    check(second.finish?.kind === 'stop', 'turn 2 ended normally', String(second.finish?.kind))
    check(second.text.trim() === 'PONG2', 'turn 2 returned the exact requested text', JSON.stringify(second.text.trim().slice(0, 60)))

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
      'model/list', 'thread/start', 'turn/start',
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
    if (originalHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = originalHome
    probeHome.cleanup()
  }

  if (runError !== undefined) console.log(`FAILED TO RUN IDLE-RESUME PROBE:\n${runError}`)
  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
  process.exitCode = failures === 0 ? 0 : 1
}
