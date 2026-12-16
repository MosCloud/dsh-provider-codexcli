#!/usr/bin/env node
// Snapshot, not a default gate: what the real codex app-server does when a
// caller has not yet received the turn id from turn/start, and whether one
// session's cancellation leaves the shared child usable for another.
//
// The adapter never relies on an interrupt without a turn id; it keeps the
// turn/start response correlation and interrupts a late answer by its id.
// This records the protocol facts behind that choice and the recovery of a
// second thread on the same child. Uses an isolated CODEX_HOME with only an
// auth.json symlink, and ephemeral threads, so no reader conversation is
// modified.
//
// The adapter's late cleanup is bounded by the app-server request cap (60s).
// If the CLI never answers turn/start at all, this proves only that local
// waiting is bounded and other sessions survive; it cannot prove the remote
// execution has stopped. The missing-id and wrong-id cases must be protocol
// rejections, not transport timeouts.
//
// Run: node probe/scripts/i1-abort-cleanup-check.mjs
import { mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { JsonRpcResponseError } from '@deepseek-ai/dsh-sdk-protocol'
import { CodexAppServer } from '../../lib/appserver.js'
import { codexBin } from '../../scripts/lib/codex-bin.mjs'
import { readCodexAnchor } from '../../scripts/lib/codex-anchor.mjs'

let failed = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failed += 1
}
const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms) })

const home = `/tmp/codexcli-abort-probe-${process.pid}`
rmSync(home, { recursive: true, force: true })
mkdirSync(home, { recursive: true })
symlinkSync(join(homedir(), '.codex', 'auth.json'), join(home, 'auth.json'))
process.env.CODEX_HOME = home

const logger = { debug: () => {}, warn: message => { console.log('[warn]', message) } }
const server = new CodexAppServer({
  bin: codexBin(), cwd: '/tmp', logger,
  clientVersion: readCodexAnchor(resolve(import.meta.dirname, '../..')).codexVersion,
})
const completions = []
server.onNotification((method, params) => {
  if (method === 'turn/completed') completions.push(params)
})

const waitForTurn = async (turnId, ms = 10_000) => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const found = completions.find(entry => entry?.turn?.id === turnId)
    if (found !== undefined) return found
    await sleep(50)
  }
  return undefined
}

try {
  await server.start()
  check(server.running === true, 'the real child started', server.userAgent ?? '')

  const firstThread = await server.request('thread/start', {
    cwd: '/tmp', sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true,
  })
  const threadId = firstThread?.thread?.id
  check(typeof threadId === 'string' && threadId.length > 0, 'a first thread was created')

  // Do not wait for the response before trying to cancel: the caller does not
  // know the turn id yet. The transport still receives the response, and the
  // adapter's late-response cleanup uses the id from it.
  const pendingStart = server.request('turn/start', {
    threadId,
    input: [{
      type: 'text',
      text: 'Use the shell tool to run `sleep 20`, then reply exactly DONE.',
      text_elements: [],
    }],
    cwd: '/tmp',
  })

  const missingId = await server.request('turn/interrupt', { threadId }, undefined, 5_000)
    .then(result => ({ accepted: true, result }))
    .catch(error => ({
      accepted: false,
      protocol: error instanceof JsonRpcResponseError,
      error: error instanceof Error ? error.message : String(error),
    }))
  check(missingId.accepted === false && missingId.protocol === true
    && /missing field `turnId`/.test(missingId.error ?? ''),
    'turn/interrupt without a turn id is refused while the turn runs',
    JSON.stringify(missingId.error ?? missingId.result).slice(0, 180))

  const started = await pendingStart
  const turnId = started?.turn?.id
  check(typeof turnId === 'string' && turnId.length > 0, 'the late response still names the turn', String(turnId))

  const wrongId = await server.request('turn/interrupt', { threadId, turnId: 'not-this-turn' }, undefined, 5_000)
    .then(result => ({ accepted: true, result }))
    .catch(error => ({
      accepted: false,
      protocol: error instanceof JsonRpcResponseError,
      error: error instanceof Error ? error.message : String(error),
    }))
  check(wrongId.accepted === false && wrongId.protocol === true
    && /expected active turn id/.test(wrongId.error ?? ''),
    'an interrupt with the wrong turn id is refused',
    JSON.stringify(wrongId.error ?? wrongId.result).slice(0, 180))

  const correct = await server.request('turn/interrupt', { threadId, turnId }, undefined, 5_000)
    .then(result => ({ accepted: true, result }))
    .catch(error => ({ accepted: false, error: error instanceof Error ? error.message : String(error) }))
  check(correct.accepted === true, 'the late id can interrupt the accepted turn', JSON.stringify(correct.result))
  const terminal = await waitForTurn(turnId)
  check(terminal?.turn?.status === 'interrupted',
    'the interrupted turn reaches a terminal frame',
    JSON.stringify(terminal?.turn?.status ?? 'none'))

  // A different session/thread on the same child must remain usable.
  const secondThread = await server.request('thread/start', {
    cwd: '/tmp', sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true,
  })
  const secondId = secondThread?.thread?.id
  const secondStart = await server.request('turn/start', {
    threadId: secondId,
    input: [{ type: 'text', text: 'Reply with exactly: ABORT_CLEANUP_OK', text_elements: [] }],
    cwd: '/tmp',
  }, undefined, 10_000)
  const secondTurnId = secondStart?.turn?.id
  const secondTerminal = await waitForTurn(secondTurnId, 30_000)
  check(secondTerminal?.turn?.status === 'completed',
    'another thread on the same child still completes',
    JSON.stringify(secondTerminal?.turn?.status ?? 'none'))
  check(server.running === true, 'the shared child is still running')
} catch (error) {
  console.log('FAIL  the real cleanup probe threw:', error instanceof Error ? error.message : String(error))
  failed += 1
} finally {
  await server.stop().catch(() => {})
  rmSync(home, { recursive: true, force: true })
}

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
