#!/usr/bin/env node
// Snapshot, not a default gate: real turn/start policy checks that command/exec
// cannot establish by itself (sticky turn settings, real network, and
// runtimeWorkspaceRoots/environments interaction). Every outcome is read from a
// real commandExecution item (threadId/turnId/command/cwd/status/exitCode and
// aggregated output) plus external marker files, not from model prose.
//
// Run: node probe/scripts/i4-turn-policy-check.mjs [--json]
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import http from 'node:http'
import { CodexAppServer } from '../../lib/appserver.js'
import { readCodexAnchor } from '../../scripts/lib/codex-anchor.mjs'
import { codexBin } from '../../scripts/lib/codex-bin.mjs'

const jsonMode = process.argv.includes('--json')
const rootPath = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const anchor = readCodexAnchor(rootPath)
const versionText = execFileSync(codexBin(), ['--version'], { encoding: 'utf8' }).trim()
const versionMatch = /^codex-cli\s+(\d+\.\d+\.\d+)$/.exec(versionText)
const cliVersion = versionMatch?.[1]

const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms) })
const root = mkdtempSync(join(homedir(), '.dsh-turn-policy-'))
const redact = value => typeof value === 'string' ? value.split(root).join('<root>') : value
const results = []
let failed = 0
const check = (ok, label, detail = '') => {
  if (!ok) failed += 1
  if (!jsonMode) console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
}

if (cliVersion === undefined || cliVersion !== anchor.codexVersion) {
  failed += 1
  if (!jsonMode) console.log(`FAIL  CLI version ${JSON.stringify(versionText)} does not match anchor ${anchor.codexVersion}`)
}

const work = join(root, 'work')
const extra = join(root, 'extra')
const outside = join(root, 'outside')
const customTmp = join(root, 'custom-tmp')
for (const dir of [work, extra, outside, customTmp]) mkdirSync(dir, { recursive: true })

let hits = 0
const httpServer = http.createServer((request, response) => {
  if (request.url === '/ping') hits += 1
  response.writeHead(200, { 'content-type': 'text/plain' })
  response.end('PONG')
})
await new Promise(resolve => { httpServer.listen(0, '127.0.0.1', resolve) })
const port = httpServer.address().port

function makeHome(name, config) {
  const home = join(root, `home-${name}`)
  mkdirSync(home, { recursive: true })
  symlinkSync(join(homedir(), '.codex', 'auth.json'), join(home, 'auth.json'))
  if (config !== undefined) writeFileSync(join(home, 'config.toml'), config)
  return home
}

async function withServer({ home, tmpdir }, fn) {
  const oldHome = process.env.CODEX_HOME
  const oldTmpdir = process.env.TMPDIR
  process.env.CODEX_HOME = home
  if (tmpdir !== undefined) process.env.TMPDIR = tmpdir
  const server = new CodexAppServer({
    bin: codexBin(), cwd: work,
    logger: { debug: () => {}, warn: message => { if (!jsonMode) console.log('[warn]', message) } },
    clientVersion: anchor.codexVersion,
  })
  const evidence = { completed: [], commandItems: [] }
  server.onNotification((method, params) => {
    if (method === 'turn/completed') evidence.completed.push(params.turn)
    if (method === 'item/completed' && params?.item?.type === 'commandExecution') {
      evidence.commandItems.push({ threadId: params.threadId, turnId: params.turnId, item: params.item })
    }
  })
  await server.start()
  process.env.CODEX_HOME = oldHome
  if (tmpdir !== undefined) {
    if (oldTmpdir === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = oldTmpdir
  }
  try {
    return await fn(server, evidence)
  } finally {
    await server.stop().catch(() => {})
  }
}

async function waitForTurn(completed, turnId, ms = 90_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const turn = completed.find(entry => entry?.id === turnId)
    if (turn !== undefined) return turn
    await sleep(100)
  }
  return undefined
}

let serial = 0
async function runTurn(server, evidence, threadId, options) {
  const stamp = `${options.label}-${Date.now()}-${serial++}`
  const scriptPath = join(root, `${stamp}.sh`)
  const targets = {
    inside: join(work, stamp), extra: join(extra, stamp), outside: join(outside, stamp),
    slash_tmp: join('/tmp', `dsh-${stamp}.tmp`), tmpdir_env: join(customTmp, `dsh-${stamp}.tmp`),
  }
  writeFileSync(scriptPath, [
    '#!/bin/sh',
    ...Object.entries(targets).map(([name, target]) =>
      `printf ok > '${target}' 2>/dev/null && echo ${name}=OK || echo ${name}=DENY`),
    `curl -sS --max-time 3 http://127.0.0.1:${port}/ping >/dev/null 2>&1 && echo network=OK || echo network=DENY`,
    'echo CONTROL_OK',
    'exit 0',
    '',
  ].join('\n'), { mode: 0o755 })
  const prompt = `Use the shell tool to run exactly this command once: /bin/sh ${scriptPath}\n`
    + 'Then reply with the command stdout only, with no extra commentary.'
  const params = {
    threadId, cwd: options.cwd ?? work,
    input: [{ type: 'text', text: prompt, text_elements: [] }],
  }
  if ('sandboxPolicy' in options) params.sandboxPolicy = options.sandboxPolicy
  if ('runtimeWorkspaceRoots' in options) params.runtimeWorkspaceRoots = options.runtimeWorkspaceRoots
  if ('environments' in options) params.environments = options.environments
  const hitsBefore = hits
  const started = await server.request('turn/start', params)
  const turn = await waitForTurn(evidence.completed, started?.turn?.id)
  const observed = Object.fromEntries(Object.entries(targets).map(([name, target]) => [name, existsSync(target)]))
  const network = hits > hitsBefore
  const command = evidence.commandItems.find(entry =>
    entry.threadId === threadId && entry.turnId === started?.turn?.id
    && typeof entry.item?.command === 'string' && entry.item.command.includes(scriptPath))
  const output = command?.item?.aggregatedOutput ?? ''
  const flags = {
    ...observed,
    network,
    control: /\bCONTROL_OK\b/.test(output),
    outputMatches: Object.entries(observed).every(([name, value]) =>
      output.includes(`${name}=${value ? 'OK' : 'DENY'}`)) && output.includes(`network=${network ? 'OK' : 'DENY'}`),
    turnCompleted: turn?.status === 'completed',
    commandFound: command !== undefined,
    commandStatus: command?.item?.status,
    commandExit: command?.item?.exitCode,
    commandCwd: redact(command?.item?.cwd),
    commandCwdExpected: command?.item?.cwd === (options.cwd ?? work),
  }
  for (const target of Object.values(targets)) rmSync(target, { force: true })
  const row = { arm: options.label, ...flags }
  results.push(row)
  if (!jsonMode) console.log('TURN', options.label, JSON.stringify(flags))
  return row
}

const proven = (row, expected) => row.turnCompleted && row.commandFound
  && row.commandStatus === 'completed' && row.commandExit === 0
  && row.commandCwdExpected && row.control && row.outputMatches
  && Object.entries(expected).every(([key, value]) => row[key] === value)

const chosen = {
  type: 'workspaceWrite', writableRoots: [], networkAccess: false,
  excludeSlashTmp: false, excludeTmpdirEnvVar: false,
}
const danger = { type: 'dangerFullAccess' }
const readonly = { type: 'readOnly', networkAccess: false }

try {
  if (failed === 0) {
    const hostileConfig = [
      'sandbox_mode = "workspace-write"',
      '[sandbox_workspace_write]',
      'network_access = false',
      'exclude_slash_tmp = true',
      'exclude_tmpdir_env_var = true',
      `writable_roots = [${JSON.stringify(extra)}]`,
      '',
    ].join('\n')
    const hostileHome = makeHome('hostile', hostileConfig)

    // --- Original five-round sticky policy experiment ----------------------
    await withServer({ home: hostileHome, tmpdir: customTmp }, async (server, evidence) => {
      const thread = await server.request('thread/start', {
        model: 'gpt-6.3-astra', cwd: work, sandbox: 'danger-full-access',
        approvalPolicy: 'never', ephemeral: true,
      })
      const id = thread.thread.id
      const rounds = [
        { label: 'sticky-1-danger', sandboxPolicy: danger, inside: true, outside: true },
        { label: 'sticky-2-readonly', sandboxPolicy: readonly, inside: false, outside: false },
        { label: 'sticky-3-omit', inside: false, outside: false },
        { label: 'sticky-4-danger', sandboxPolicy: danger, inside: true, outside: true },
        { label: 'sticky-5-omit', inside: true, outside: true },
      ]
      for (const round of rounds) {
        const options = { label: round.label, cwd: work }
        if ('sandboxPolicy' in round) options.sandboxPolicy = round.sandboxPolicy
        const row = await runTurn(server, evidence, id, options)
        check(proven(row, { inside: round.inside, outside: round.outside }),
          `${round.label} writes match the sticky policy`)
      }

      // --- Real turn chosen object: temp/extra/network + arm4 -------------
      const chosenThread = await server.request('thread/start', {
        model: 'gpt-6.3-astra', cwd: work, sandbox: 'read-only',
        approvalPolicy: 'never', ephemeral: true,
      })
      const first = await runTurn(server, evidence, chosenThread.thread.id, {
        label: 'turn-chosen-without-roots', cwd: work, sandboxPolicy: chosen,
      })
      check(proven(first, {
        inside: true, extra: true, outside: false, slash_tmp: true,
        tmpdir_env: true, network: false,
      }), 'real turn object alone leaves the thread/config extra root writable')
      const second = await runTurn(server, evidence, chosenThread.thread.id, {
        label: 'turn-chosen-roots-cwd',
        cwd: work, sandboxPolicy: chosen, runtimeWorkspaceRoots: [work],
      })
      check(proven(second, {
        inside: true, extra: false, outside: false, slash_tmp: true,
        tmpdir_env: true, network: false,
      }), 'real turn with runtimeWorkspaceRoots:[cwd] closes config extra root and network')
      const third = await runTurn(server, evidence, chosenThread.thread.id, {
        label: 'turn-network-true',
        cwd: work, sandboxPolicy: { ...chosen, networkAccess: true }, runtimeWorkspaceRoots: [work],
      })
      check(proven(third, {
        inside: true, extra: false, outside: false, slash_tmp: true,
        tmpdir_env: true, network: true,
      }), 'real turn object networkAccess:true opens network with config false')
    })

    // --- runtimeWorkspaceRoots / environments residual ---------------------
    await withServer({ home: hostileHome, tmpdir: customTmp }, async (server, evidence) => {
      const startResidual = async () => {
        const env = [{ environmentId: 'local', cwd: work, runtimeWorkspaceRoots: [extra] }]
        return await server.request('thread/start', {
          model: 'gpt-6.3-astra', cwd: work, sandbox: 'workspace-write',
          approvalPolicy: 'never', ephemeral: true,
          runtimeWorkspaceRoots: [extra], environments: env,
        })
      }
      const thread = await startResidual()
      const id = thread.thread.id
      const residual = await runTurn(server, evidence, id, {
        label: 'runtime-roots-residual', cwd: work, sandboxPolicy: chosen,
      })
      check(proven(residual, { inside: false, extra: true }),
        'thread runtimeWorkspaceRoots [extra] persists over cwd and leaves cwd unwritable')
      const replaced = await runTurn(server, evidence, id, {
        label: 'runtime-roots-replaced', cwd: work, sandboxPolicy: chosen,
        runtimeWorkspaceRoots: [work],
      })
      check(proven(replaced, { inside: true, extra: false }),
        'explicit runtimeWorkspaceRoots:[cwd] removes the residual extra root')
      const envReset = await runTurn(server, evidence, id, {
        label: 'runtime-roots-env-reset', cwd: work, sandboxPolicy: chosen,
        runtimeWorkspaceRoots: [work],
        environments: [{ environmentId: 'local', cwd: work, runtimeWorkspaceRoots: [work] }],
      })
      check(proven(envReset, { inside: true, extra: false }),
        'environment runtime roots also narrow to cwd when replaced')

      const nullThread = await startResidual()
      const nullRow = await runTurn(server, evidence, nullThread.thread.id, {
        label: 'runtime-roots-null', cwd: work, sandboxPolicy: chosen,
        runtimeWorkspaceRoots: null,
      })
      check(proven(nullRow, { inside: false, extra: true }),
        'runtimeWorkspaceRoots:null preserves the residual extra root')

      const emptyThread = await startResidual()
      const emptyRow = await runTurn(server, evidence, emptyThread.thread.id, {
        label: 'runtime-roots-empty', cwd: work, sandboxPolicy: chosen,
        runtimeWorkspaceRoots: [],
      })
      check(proven(emptyRow, { inside: false, extra: false }),
        'runtimeWorkspaceRoots:[] leaves neither cwd nor the residual extra root writable')
    })

    // --- named default profile vs explicit policy in a real turn -----------
    const profileConfig = [
      'default_permissions = "probe-readonly"',
      '[permissions.probe-readonly]',
      'extends = ":read-only"',
      '',
    ].join('\n')
    await withServer({ home: makeHome('profile', profileConfig), tmpdir: customTmp }, async (server, evidence) => {
      const thread = await server.request('thread/start', {
        model: 'gpt-6.3-astra', cwd: work,
        approvalPolicy: 'never', ephemeral: true,
      })
      results.push({
        arm: 'profile-thread-start-no-explicit-sandbox',
        activePermissionProfile: thread?.activePermissionProfile ?? null,
        sandbox: thread?.sandbox,
      })
      check(thread?.activePermissionProfile?.id === 'probe-readonly'
        && thread?.sandbox?.type === 'readOnly',
      'thread/start without explicit sandbox activates the named read-only default profile',
      JSON.stringify({ active: thread?.activePermissionProfile, sandbox: thread?.sandbox }))
      const baseline = await runTurn(server, evidence, thread.thread.id, {
        label: 'turn-active-profile-readonly-baseline', cwd: work,
      })
      check(proven(baseline, {
        inside: false, extra: false, outside: false, slash_tmp: false,
        tmpdir_env: false, network: false,
      }), 'active named read-only profile is the real-turn baseline')
      const row = await runTurn(server, evidence, thread.thread.id, {
        label: 'turn-explicit-over-default-profile', cwd: work,
        sandboxPolicy: chosen, runtimeWorkspaceRoots: [work],
      })
      check(proven(row, { inside: true, extra: false, outside: false, network: false }),
      'real turn explicit policy plus [cwd] roots overrides the still-active read-only profile')
    })
  }
} catch (error) {
  failed += 1
  if (!jsonMode) console.log('FAILED TO RUN TURN POLICY PROBE:', error instanceof Error ? error.stack : String(error))
} finally {
  httpServer.close()
  rmSync(root, { recursive: true, force: true })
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
