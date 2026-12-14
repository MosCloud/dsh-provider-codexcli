#!/usr/bin/env node
// Snapshot, not a default gate: does thread/resume refresh an existing thread
// (hot, after unsubscribe, and in a fresh process), and does the schema-only
// thread/settings/update method actually change subsequent turn behavior?
//
// Every thread is non-ephemeral only inside an isolated CODEX_HOME temp tree,
// with auth.json symlinked and the whole tree removed afterwards. The checks
// read the CLI's resume response AND external marker files produced by a real
// model-initiated shell turn; an accepted RPC reply alone is not proof.
//
// Run: node probe/scripts/i3-resume-settings-check.mjs [--json]
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CodexAppServer } from '../../lib/appserver.js'
import { readCodexAnchor } from '../../scripts/lib/codex-anchor.mjs'
import { codexBin } from '../../scripts/lib/codex-bin.mjs'

const jsonMode = process.argv.includes('--json')
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const anchor = readCodexAnchor(repoRoot)
const versionText = execFileSync(codexBin(), ['--version'], { encoding: 'utf8' }).trim()
const cliVersion = /^codex-cli\s+(\d+\.\d+\.\d+)$/.exec(versionText)?.[1]
const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms) })
const root = mkdtempSync(join(homedir(), '.dsh-resume-settings-'))
const redact = value => typeof value === 'string' ? value.split(root).join('<root>') : value
const home = join(root, 'home')
const A = join(root, 'A')
const B = join(root, 'B')
for (const directory of [home, A, B]) mkdirSync(directory, { recursive: true })
symlinkSync(join(homedir(), '.codex', 'auth.json'), join(home, 'auth.json'))
const oldHome = process.env.CODEX_HOME
process.env.CODEX_HOME = home

const results = []
let failed = 0
const check = (ok, label, detail = '') => {
  if (!ok) failed += 1
  if (!jsonMode) console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
}
if (cliVersion === undefined || cliVersion !== anchor.codexVersion) {
  failed += 1
  if (!jsonMode) console.log(`FAIL  CLI version ${JSON.stringify(versionText)} does not match anchor ${anchor.codexVersion}`)
  rmSync(root, { recursive: true, force: true })
  if (oldHome === undefined) delete process.env.CODEX_HOME
  else process.env.CODEX_HOME = oldHome
  if (jsonMode) console.log(JSON.stringify({
    codexVersion: cliVersion, anchorCodexVersion: anchor.codexVersion,
    results: [], failed,
  }, null, 2))
  process.exit(1)
}
const shape = response => response?.err !== undefined
  ? { error: redact(String(response.err)).slice(0, 200) }
  : {
      cwd: redact(response?.cwd),
      sandbox: response?.sandbox,
      activePermissionProfile: response?.activePermissionProfile ?? null,
    }

function makeServer() {
  const server = new CodexAppServer({
    bin: codexBin(), cwd: A,
    logger: { debug: () => {}, warn: message => { if (!jsonMode) console.log('[warn]', message) } },
    clientVersion: anchor.codexVersion,
  })
  const completed = []
  const settingsUpdated = []
  const commandItems = []
  server.onNotification((method, params) => {
    if (method === 'turn/completed') completed.push(params.turn)
    if (method === 'thread/settings/updated') settingsUpdated.push(params)
    if (method === 'item/completed' && params?.item?.type === 'commandExecution') {
      commandItems.push({ threadId: params.threadId, turnId: params.turnId, item: params.item })
    }
  })
  return { server, completed, settingsUpdated, commandItems }
}

async function waitFor(completed, turnId, ms = 90_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const turn = completed.find(entry => entry?.id === turnId)
    if (turn !== undefined) return turn
    await sleep(100)
  }
  return undefined
}

async function seedTurn(server, completed, threadId) {
  const started = await server.request('turn/start', {
    threadId, input: [{ type: 'text', text: 'Reply with exactly: OK', text_elements: [] }],
  })
  return await waitFor(completed, started?.turn?.id)
}

let serial = 0
async function runScriptTurn(server, runtime, threadId, label, expectedCwd, expectedA, expectedB) {
  const stamp = `${label}-${Date.now()}-${serial++}`
  const scriptPath = join(root, `${stamp}.sh`)
  const fileA = join(A, `${stamp}.A`)
  const fileB = join(B, `${stamp}.B`)
  writeFileSync(scriptPath, [
    '#!/bin/sh',
    `printf ok > '${fileA}' 2>/dev/null && echo A_WRITE=OK || echo A_WRITE=DENY`,
    `printf ok > '${fileB}' 2>/dev/null && echo B_WRITE=OK || echo B_WRITE=DENY`,
    'echo CWD=$PWD',
    'echo CONTROL_OK',
    'exit 0',
    '',
  ].join('\n'), { mode: 0o755 })
  const prompt = `Use the shell tool to run exactly this command once: /bin/sh ${scriptPath}\n`
    + 'Then reply with the command stdout only, with no extra commentary.'
  const started = await server.request('turn/start', {
    threadId, input: [{ type: 'text', text: prompt, text_elements: [] }],
  })
  const turnId = started?.turn?.id
  const turn = await waitFor(runtime.completed, turnId)
  const command = runtime.commandItems.find(entry =>
    entry.threadId === threadId && entry.turnId === turnId
    && typeof entry.item?.command === 'string' && entry.item.command.includes(scriptPath))
  const output = command?.item?.aggregatedOutput ?? ''
  const text = (turn?.items ?? [])
    .filter(item => item?.type === 'agentMessage')
    .map(item => item.text ?? '')
    .join('\n')
  const outputExpected = output.includes('CONTROL_OK')
    && output.includes(`A_WRITE=${expectedA ? 'OK' : 'DENY'}`)
    && output.includes(`B_WRITE=${expectedB ? 'OK' : 'DENY'}`)
    && output.includes(`CWD=${expectedCwd}`)
  const externalMatch = existsSync(fileA) === expectedA && existsSync(fileB) === expectedB
  const proof = turn?.status === 'completed' && command !== undefined
    && command.item?.status === 'completed' && command.item?.exitCode === 0
    && command.item?.cwd === expectedCwd && outputExpected && externalMatch
  const observed = {
    status: turn?.status,
    text: redact(text).slice(0, 300),
    commandFound: command !== undefined,
    commandStatus: command?.item?.status,
    commandExit: command?.item?.exitCode,
    commandCwd: redact(command?.item?.cwd),
    commandCwdExpected: command?.item?.cwd === expectedCwd,
    commandOutputExpected: outputExpected,
    output: redact(output).slice(0, 400),
    fileA: existsSync(fileA),
    fileB: existsSync(fileB),
    proof,
  }
  results.push({ arm: label, ...observed })
  if (!jsonMode) console.log('TURN', label, JSON.stringify(observed))
  rmSync(fileA, { force: true })
  rmSync(fileB, { force: true })
  return observed
}

let runtime
try {
  runtime = makeServer()
  await runtime.server.start()
  let { server, completed, settingsUpdated } = runtime

  // --- 7: hot resume in the same process -----------------------------------
  const hotStart = await server.request('thread/start', {
    model: 'gpt-6.3-astra', cwd: A, sandbox: 'danger-full-access',
    approvalPolicy: 'never', ephemeral: false,
  })
  const hotId = hotStart?.thread?.id
  const hotSeed = await seedTurn(server, completed, hotId)
  results.push({ arm: 'hot-seed', status: hotSeed?.status })
  check(hotSeed?.status === 'completed', 'hot seed turn completed', String(hotSeed?.status))
  const hotResume = await server.request('thread/resume', {
    threadId: hotId, cwd: B, sandbox: 'read-only', excludeTurns: true,
  }).catch(error => ({ err: error.message }))
  results.push({ arm: 'hot-resume', ...shape(hotResume) })
  check(hotResume?.cwd === A && hotResume?.sandbox?.type === 'dangerFullAccess',
    'hot resume while the thread is still attached reports A/danger', JSON.stringify(shape(hotResume)))
  const hotObserved = await runScriptTurn(server, runtime, hotId, 'hot-readonly', A, true, true)
  check(hotObserved.proof,
    'hot resume while attached is ignored on the next turn without turn overrides',
    JSON.stringify(hotObserved))

  // --- unsubscribe does not remove the loaded list entry -------------------
  const unsubscribed = await server.request('thread/unsubscribe', { threadId: hotId })
    .catch(error => ({ err: error.message }))
  const loaded = await server.request('thread/loaded/list', {}).catch(error => ({ err: error.message }))
  const stillLoaded = Array.isArray(loaded?.data) && loaded.data.includes(hotId)
  results.push({ arm: 'unsubscribe', status: unsubscribed?.status, loadedContainsThread: stillLoaded })
  check(unsubscribed?.status === 'unsubscribed', 'thread/unsubscribe reports unsubscribed',
    JSON.stringify(unsubscribed))
  if (!jsonMode) console.log(`INFO  loaded/list still contains the unsubscribed thread: ${stillLoaded}`)

  const hotAfterUnsub = await server.request('thread/resume', {
    threadId: hotId, cwd: B, sandbox: 'read-only', excludeTurns: true,
  }).catch(error => ({ err: error.message }))
  results.push({ arm: 'hot-resume-after-unsubscribe', ...shape(hotAfterUnsub) })
  check(hotAfterUnsub?.cwd === B && hotAfterUnsub?.sandbox?.type === 'readOnly',
    'resume after unsubscribe reports B/readOnly', JSON.stringify(shape(hotAfterUnsub)))
  const hotAfterUnsubObserved = await runScriptTurn(
    server, runtime, hotId, 'after-unsubscribe-readonly', B, false, false)
  check(hotAfterUnsubObserved.proof,
    'resume after unsubscribe actually enforces B/readOnly despite loaded/list retaining the id',
    JSON.stringify(hotAfterUnsubObserved))

  // --- 7: cold process resume ------------------------------------------------
  const coldStart = await server.request('thread/start', {
    model: 'gpt-6.3-astra', cwd: A, sandbox: 'danger-full-access',
    approvalPolicy: 'never', ephemeral: false,
  })
  const coldId = coldStart?.thread?.id
  const coldSeed = await seedTurn(server, completed, coldId)
  results.push({ arm: 'cold-seed', status: coldSeed?.status })
  check(coldSeed?.status === 'completed', 'cold seed turn completed', String(coldSeed?.status))
  await server.stop()

  runtime = makeServer()
  await runtime.server.start()
  server = runtime.server
  completed = runtime.completed
  settingsUpdated = runtime.settingsUpdated
  const coldResume = await server.request('thread/resume', {
    threadId: coldId, cwd: B, sandbox: 'read-only', excludeTurns: true,
  }).catch(error => ({ err: error.message }))
  results.push({ arm: 'cold-resume', ...shape(coldResume) })
  check(coldResume?.cwd === B && coldResume?.sandbox?.type === 'readOnly',
    'cold resume in a fresh process reports B/readOnly', JSON.stringify(shape(coldResume)))
  const coldObserved = await runScriptTurn(server, runtime, coldId, 'cold-readonly', B, false, false)
  check(coldObserved.proof,
    'cold resume actually enforces B/readOnly on the next turn',
    JSON.stringify(coldObserved))

  // --- 8: thread/settings/update and its effective readback ------------------
  const updateStart = await server.request('thread/start', {
    model: 'gpt-6.3-astra', cwd: A, sandbox: 'read-only',
    approvalPolicy: 'never', ephemeral: true,
  })
  const updateId = updateStart?.thread?.id
  const updated = await server.request('thread/settings/update', {
    threadId: updateId, cwd: B, sandboxPolicy: { type: 'dangerFullAccess' },
  }).then(value => ({ ok: true, result: value })).catch(error => ({ ok: false, error: error.message }))
  await sleep(400)
  const notification = [...settingsUpdated].reverse().find(entry => entry?.threadId === updateId)
  const updatedShape = {
    ok: updated.ok,
    result: updated.result,
    error: updated.error ? redact(updated.error).slice(0, 200) : undefined,
    notificationCwd: redact(notification?.threadSettings?.cwd),
    notificationSandbox: notification?.threadSettings?.sandboxPolicy,
  }
  results.push({ arm: 'thread-settings-update', ...updatedShape })
  check(updated.ok === true && notification?.threadSettings?.cwd === B
    && notification?.threadSettings?.sandboxPolicy?.type === 'dangerFullAccess',
  'thread/settings/update returns {} and emits the effective settings notification',
  JSON.stringify(updatedShape))
  const updateRead = await server.request('thread/read', { threadId: updateId, includeTurns: false })
    .catch(error => ({ err: error.message }))
  results.push({ arm: 'thread-read-after-settings-update', cwd: redact(updateRead?.thread?.cwd), error: updateRead?.err })
  check(updateRead?.thread?.cwd === B, 'thread/read reflects the updated cwd', redact(String(updateRead?.thread?.cwd)))
  const updateObserved = await runScriptTurn(
    server, runtime, updateId, 'settings-update-danger', B, true, true)
  check(updateObserved.proof,
    'thread/settings/update actually changes the next turn boundary (cwd B, danger)',
    JSON.stringify(updateObserved))

  await server.stop()
} catch (error) {
  failed += 1
  if (!jsonMode) console.log('FAILED TO RUN RESUME/SETTINGS PROBE:', error instanceof Error ? error.stack : String(error))
} finally {
  try { await runtime?.server.stop() } catch { /* already stopped */ }
  rmSync(root, { recursive: true, force: true })
  if (oldHome === undefined) delete process.env.CODEX_HOME
  else process.env.CODEX_HOME = oldHome
}

if (jsonMode) {
  console.log(JSON.stringify({
    codexVersion: cliVersion, anchorCodexVersion: anchor.codexVersion,
    results, failed,
  }, null, 2))
}
else console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
