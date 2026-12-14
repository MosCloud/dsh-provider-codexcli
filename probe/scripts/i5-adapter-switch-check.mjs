#!/usr/bin/env node
// Snapshot, not a default gate: end-to-end adapter regression for Step 3.
// A session starts in A (workspace-write), then its DSH surface moves to B on
// the next turn. The adapter must replace runtimeWorkspaceRoots:[cwd] every
// turn so the old A root is revoked while B becomes writable.
//
// Proof comes from real commandExecution items matched to the turn id returned
// in the adapter's finish chunk, plus external marker files; model prose is
// only captured as diagnostics.
//
// Run: node probe/scripts/i5-adapter-switch-check.mjs [--json]
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CodexAppServer } from '../../lib/appserver.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { readCodexAnchor } from '../../scripts/lib/codex-anchor.mjs'
import { codexBin } from '../../scripts/lib/codex-bin.mjs'

const jsonMode = process.argv.includes('--json')
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const anchor = readCodexAnchor(repoRoot)
const versionText = execFileSync(codexBin(), ['--version'], { encoding: 'utf8' }).trim()
const cliVersion = /^codex-cli\s+(\d+\.\d+\.\d+)$/.exec(versionText)?.[1]
const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms) })
const root = mkdtempSync(join(homedir(), '.dsh-adapter-switch-'))
const redact = value => typeof value === 'string' ? value.split(root).join('<root>') : value
const home = join(root, 'home')
const A = join(root, 'A')
const B = join(root, 'B')
for (const dir of [home, A, B]) mkdirSync(dir, { recursive: true })
symlinkSync(join(homedir(), '.codex', 'auth.json'), join(home, 'auth.json'))
const oldHome = process.env.CODEX_HOME
process.env.CODEX_HOME = home

const results = []
let failed = 0
let server
const check = (ok, label, detail = '') => {
  if (!ok) failed += 1
  if (!jsonMode) console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
}

let serial = 0
async function main() {
  if (cliVersion === undefined || cliVersion !== anchor.codexVersion) {
    failed += 1
    if (!jsonMode) console.log(`FAIL  CLI version ${JSON.stringify(versionText)} does not match anchor ${anchor.codexVersion}`)
    return
  }
  server = new CodexAppServer({
    bin: codexBin(), cwd: A,
    logger: { debug: () => {}, warn: message => { if (!jsonMode) console.log('[warn]', message) } },
    clientVersion: anchor.codexVersion,
  })
  const completed = []
  const commandItems = []
  server.onNotification((method, params) => {
    if (method === 'turn/completed') completed.push({ threadId: params.threadId, turn: params.turn })
    if (method === 'item/completed' && params?.item?.type === 'commandExecution') {
      commandItems.push({ threadId: params.threadId, turnId: params.turnId, item: params.item })
    }
  })
  await server.start()
  let surface = { mode: 'workspace-write', cwd: A }
  const adapter = new CodexChatAdapter(
    { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
    () => server,
    {},
    {
      cwd: () => A,
      idleRecycleMs: () => 600_000,
      maxThreads: () => 8,
      enabledModels: () => [],
      sessionSurface: () => surface,
      ensureServer: async () => server,
      serverStopNotice: () => undefined,
    },
    90_000,
    { debug: () => {}, warn: message => { if (!jsonMode) console.log('[warn]', message) } },
  )
  const user = text => ({ role: 'user', content: [{ type: 'text', text }] })

  async function runAdapterTurn(messages, label, expectedCwd, expectedWrite, expectedDeny) {
    const stamp = `${label}-${Date.now()}-${serial++}`
    const scriptPath = join(root, `${stamp}.sh`)
    const writeTarget = join(expectedWrite, stamp)
    const denyTarget = join(expectedDeny, stamp)
    writeFileSync(scriptPath, [
      '#!/bin/sh',
      `printf ok > '${writeTarget}' 2>/dev/null && echo WRITE=OK || echo WRITE=DENY`,
      `printf ok > '${denyTarget}' 2>/dev/null && echo OLD=OK || echo OLD=DENY`,
      'echo CWD=$PWD',
      'echo CONTROL_OK',
      'exit 0',
      '',
    ].join('\n'), { mode: 0o755 })
    const prompt = `Use the shell tool to run exactly this command once: /bin/sh ${scriptPath}\n`
      + 'Then reply with the command stdout only, with no extra commentary.'
    let turnId
    let threadId
    let finishKind
    let text = ''
    const promptUser = user(prompt)
    const requestMessages = [...messages, promptUser]
    for await (const chunk of adapter.stream({
      model: 'gpt-6.3-astra', messages: requestMessages, sessionId: 'session-switch',
    })) {
      if (chunk.type === 'text-delta') text += chunk.text
      if (chunk.type === 'finish') {
        turnId = chunk.replayState?.response?.turnId
        threadId = chunk.replayState?.response?.threadId
        finishKind = chunk.reason?.kind
      }
    }
    await sleep(100)
    let completion
    for (let i = 0; i < 50 && completion === undefined; i += 1) {
      completion = completed.find(entry => entry.threadId === threadId && entry.turn?.id === turnId)
      if (completion === undefined) await sleep(100)
    }
    const command = commandItems.find(entry =>
      entry.threadId === threadId && entry.turnId === turnId && typeof entry.item?.command === 'string'
      && entry.item.command.includes(scriptPath))
    const output = command?.item?.aggregatedOutput ?? ''
    const observed = {
      arm: label,
      threadId: redact(threadId),
      turnId: redact(turnId),
      finishKind,
      turnCompleted: completion?.turn?.status === 'completed',
      commandFound: command !== undefined,
      commandStatus: command?.item?.status,
      commandExit: command?.item?.exitCode,
      commandCwdExpected: command?.item?.cwd === expectedCwd,
      outputExpected: output.includes('WRITE=OK') && output.includes('OLD=DENY') && output.includes('CONTROL_OK'),
      writeCreated: existsSync(writeTarget),
      denyCreated: existsSync(denyTarget),
      text: redact(text).slice(0, 300),
    }
    results.push(observed)
    if (!jsonMode) console.log('TURN', label, JSON.stringify(observed))
    rmSync(writeTarget, { force: true })
    rmSync(denyTarget, { force: true })
    return {
      observed,
      conversation: [...requestMessages, { role: 'assistant', content: [{ type: 'text', text }] }],
    }
  }

  const first = await runAdapterTurn([], 'adapter-turn-A', A, A, B)
  check(typeof first.observed.threadId === 'string' && first.observed.threadId.length > 0
    && first.observed.finishKind === 'stop'
    && first.observed.turnCompleted && first.observed.commandFound
    && first.observed.commandStatus === 'completed' && first.observed.commandExit === 0
    && first.observed.commandCwdExpected && first.observed.outputExpected
    && first.observed.writeCreated && !first.observed.denyCreated,
  'first turn under A writes A and denies B', JSON.stringify(first.observed))

  surface = { mode: 'workspace-write', cwd: B }
  const second = await runAdapterTurn(first.conversation, 'adapter-turn-B', B, B, A)
  check(second.observed.finishKind === 'stop'
    && second.observed.threadId === first.observed.threadId
    && typeof second.observed.turnId === 'string' && second.observed.turnId.length > 0
    && second.observed.turnId !== first.observed.turnId
    && second.observed.turnCompleted && second.observed.commandFound
    && second.observed.commandStatus === 'completed' && second.observed.commandExit === 0
    && second.observed.commandCwdExpected && second.observed.outputExpected
    && second.observed.writeCreated && !second.observed.denyCreated,
  'moved turn under B writes B and denies the old A root', JSON.stringify(second.observed))
}

try {
  await main()
} catch (error) {
  failed += 1
  if (!jsonMode) console.log('FAILED TO RUN ADAPTER SWITCH PROBE:', error instanceof Error ? error.stack : String(error))
} finally {
  await server?.stop().catch(() => {})
  rmSync(root, { recursive: true, force: true })
  if (oldHome === undefined) delete process.env.CODEX_HOME
  else process.env.CODEX_HOME = oldHome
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
