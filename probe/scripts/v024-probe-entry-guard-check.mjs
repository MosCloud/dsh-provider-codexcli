#!/usr/bin/env node
// Step 4a (F4a) regression: direct live entries must reject before loading their
// live body or touching files/auth/processes, and the empty-route v020 fixture
// must use the repository fake CLI by absolute path.
// Offline only: no real Codex CLI, user profile, thread store or model call.
import { spawnSync } from 'node:child_process'
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const temp = mkdtempSync(join(tmpdir(), 'v024-probe-entry-guard-'))
let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}

try {
  mkdirSync(join(temp, 'bin'))
  mkdirSync(join(temp, 'home/.codex'), { recursive: true })
  mkdirSync(join(temp, 'tmp'))
  const auth = join(temp, 'home/.codex/auth.json')
  writeFileSync(auth, '{"sentinel":"untouched"}\n')
  const sentinelLog = join(temp, 'sentinel.log')
  for (const tool of ['codex', 'sqlite3']) {
    const file = join(temp, 'bin', tool)
    writeFileSync(file, `#!/bin/sh\necho "${tool} $*" >> "${sentinelLog}"\nexit 97\n`)
    chmodSync(file, 0o755)
  }

  // Instrument spawn/execFile in child Node processes only. Records the actual
  // binary, args, and inherited DSH_CODEXCLI_BINDINGS for attribution.
  const spawnPreload = join(temp, 'spawn-trace.cjs')
  writeFileSync(spawnPreload, [
    "const cp = require('node:child_process')",
    "const fs = require('node:fs')",
    'function record(kind, cmd, args, opts) {',
    '  try {',
    "    const list = Array.isArray(args) ? args : []",
    "    const options = Array.isArray(args) ? opts : args",
    "    const bindings = options && options.env && options.env.DSH_CODEXCLI_BINDINGS || process.env.DSH_CODEXCLI_BINDINGS || null",
    "    fs.appendFileSync(process.env.V024_SPAWN_TRACE, JSON.stringify({ kind, cmd: String(cmd), args: list.map(String), bindings }) + '\\n')",
    '  } catch { /* sentinel only */ }',
    '}',
    "for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {",
    '  const original = cp[name]',
    '  cp[name] = function (cmd, args, opts) {',
    '    record(name, cmd, args, opts)',
    '    return original.apply(this, arguments)',
    '  }',
    '}',
    '',
  ].join('\n'))

  // Intercept fixed-root/auth fs access and every child-process call in guard
  // children, recording and rejecting them. Ordinary Node module-loader reads
  // pass through. Proves refusal happens before cleanup/auth/spawn.
  const fsGuardPreload = join(temp, 'fs-process-guard.cjs')
  writeFileSync(fsGuardPreload, [
    "const fs = require('node:fs')",
    "const cp = require('node:child_process')",
    'const openSync = fs.openSync.bind(fs)',
    'const writeSync = fs.writeSync.bind(fs)',
    'const closeSync = fs.closeSync.bind(fs)',
    'const fixedRoot = process.env.V024_FIXED_ROOT || "/tmp/codexhome-filing"',
    'function record(kind, detail) {',
    '  try {',
    '    const fd = openSync(process.env.V024_GUARD_TRACE, "a")',
    '    writeSync(fd, JSON.stringify({ kind, detail }) + "\\n")',
    '    closeSync(fd)',
    '  } catch {}',
    '}',
    'for (const name of Object.keys(fs)) {',
    '  if (typeof fs[name] !== "function" || ["openSync", "writeSync", "closeSync"].includes(name)) continue',
    '  const original = fs[name]',
    '  fs[name] = function (...args) {',
    '    const paths = args.map(arg => typeof arg === "string" ? arg : (arg instanceof URL ? arg.pathname : null)).filter(Boolean)',
    '    const forbidden = paths.some(p => p === fixedRoot || p.startsWith(fixedRoot + "/") || p.endsWith("auth.json") || p.includes("/.codex/"))',
    '    if (forbidden) {',
    '      record("fs." + name, { paths, fixedRoot, auth: paths.some(p => p.endsWith("auth.json") || p.includes("/.codex/")) })',
    '      throw new Error("blocked fs call: " + name)',
    '    }',
    '    return original.apply(this, args)',
    '  }',
    '}',
    'for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"]) {',
    '  if (typeof cp[name] !== "function") continue',
    '  cp[name] = function (cmd, args) {',
    '    record("process." + name, { cmd: String(cmd), args: Array.isArray(args) ? args.map(String) : [] })',
    '    throw new Error("blocked process call: " + name)',
    '  }',
    '}',
    '',
  ].join('\n'))

  // Shared helper: run a temp script under the fs/process-deny preload and
  // return its observed trace. Negative precheck uses a synthetic fixed root
  // only; it never touches the real /tmp/codexhome-filing path.
  const runWithFsGuard = (script, guardTrace, fixedRoot) => {
    const env = {
      PATH: [join(temp, 'bin'), dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
      HOME: join(temp, 'home'),
      DSH_HOME: join(temp, 'dsh-home'),
      CODEX_HOME: join(temp, 'codex-home'),
      DSH_CODEXCLI_BINDINGS: join(temp, 'bindings.json'),
      TMPDIR: join(temp, 'tmp'),
      SENTINEL_LOG: sentinelLog,
      V024_GUARD_TRACE: guardTrace,
      V024_FIXED_ROOT: fixedRoot,
      V024_AUTH_SENTINEL: auth,
      NODE_OPTIONS: `--require=${fsGuardPreload}`,
    }
    const result = spawnSync(process.execPath, [script], { cwd: temp, env, encoding: 'utf8', timeout: 10_000 })
    const events = existsSync(guardTrace)
      ? readFileSync(guardTrace, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
      : []
    return { result, events }
  }

  // Instrumentation self-check on a synthetic fixed root: if the preload failed
  // to intercept ESM named imports, only this temp directory could be removed.
  const syntheticRoot = join(temp, 'synthetic-fixed-root')
  mkdirSync(syntheticRoot, { recursive: true })
  writeFileSync(join(syntheticRoot, 'sentinel.txt'), 'keep')
  const negativeScript = join(temp, 'negative-guard.mjs')
  writeFileSync(negativeScript, [
    "import { rmSync, readFileSync, symlinkSync } from 'node:fs'",
    "import { spawnSync } from 'node:child_process'",
    'const attempts = [',
    '  () => rmSync(process.env.V024_FIXED_ROOT, { recursive: true, force: true }),',
    '  () => readFileSync(process.env.V024_AUTH_SENTINEL, "utf8"),',
    '  () => symlinkSync(process.env.V024_AUTH_SENTINEL, process.env.V024_AUTH_SENTINEL + ".link"),',
    '  () => spawnSync("codex", ["--version"]),',
    ']',
    'let blocked = 0',
    'for (const attempt of attempts) { try { attempt() } catch { blocked += 1 } }',
    'console.log(`blocked ${blocked}/4`)',
    '',
  ].join('\n'))
  const neg = runWithFsGuard(negativeScript, join(temp, 'neg-guard.jsonl'), syntheticRoot)
  const negKinds = neg.events.map(event => event.kind).sort()
  check(neg.result.status === 0 && (neg.result.stdout ?? '').includes('blocked 4/4')
    && existsSync(join(syntheticRoot, 'sentinel.txt'))
    && negKinds.includes('fs.rmSync') && negKinds.includes('fs.readFileSync')
    && negKinds.includes('fs.symlinkSync') && negKinds.includes('process.spawnSync'),
  'fs/process guard instrumentation detects blocked accesses without touching real fixed path or auth',
  JSON.stringify({ stdout: neg.result.stdout, stderr: neg.result.stderr, events: neg.events, syntheticStillExists: existsSync(join(syntheticRoot, 'sentinel.txt')) }))

  // 1. Direct 9a/g0 entries. Copy them into a root with NO lib/ directory so a
  // relative import would fail there; reaching the live body would fail before
  // the expected argument/disabled exit code.
  const guardRoot = join(temp, 'guard-root')
  mkdirSync(join(guardRoot, 'probe/scripts/lib'), { recursive: true })
  for (const helper of ['live-probe-contract.mjs', 'tool-diagnostics.mjs']) copyFileSync(join(root, 'probe/scripts/lib', helper), join(guardRoot, 'probe/scripts/lib', helper))
  const entries = [
    ['9a-thread-filing-check.mjs', '9a'],
    ['g0-settings-live-check.mjs', 'g0'],
  ]
  const cases = [
    { args: ['--help'], status: 0, out: 'Usage:' },
    { args: ['-h'], status: 0, out: 'Usage:' },
    { args: [], status: 2, err: 'explicit --live' },
    { args: ['--unknown'], status: 2, err: 'invalid argument: --unknown' },
    { args: ['--live', '--help'], status: 2, err: 'invalid argument: --help' },
    { args: ['--live', '--live'], status: 2, err: 'duplicate --live' },
    { args: ['--live', '--unknown'], status: 2, err: 'invalid argument: --unknown' },
    { args: ['--live=x'], status: 2, err: 'invalid argument: --live=x' },
    { args: ['--live'], status: 2, err: 'requires --authorized-by' },
  ]
  let guardEventTotal = 0
  for (const [file, label] of entries) {
    const copied = join(guardRoot, 'probe/scripts', file)
    copyFileSync(join(root, 'probe/scripts', file), copied)
    for (let index = 0; index < cases.length; index += 1) {
      const item = cases[index]
      const trace = join(temp, `guard-${label}-${index}.jsonl`)
      const env = {
        PATH: [join(temp, 'bin'), dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
        HOME: join(temp, 'home'),
        DSH_HOME: join(temp, 'dsh-home'),
        CODEX_HOME: join(temp, 'codex-home'),
        DSH_CODEXCLI_BINDINGS: join(temp, 'bindings.json'),
        TMPDIR: join(temp, 'tmp'),
        SENTINEL_LOG: sentinelLog,
        V024_GUARD_TRACE: trace,
        V024_FIXED_ROOT: '/tmp/codexhome-filing',
        V024_AUTH_SENTINEL: auth,
        NODE_OPTIONS: `--require=${fsGuardPreload}`,
      }
      const result = spawnSync(process.execPath, [copied, ...item.args], {
        cwd: guardRoot, env, encoding: 'utf8', timeout: 10_000,
      })
      const events = existsSync(trace)
        ? readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
        : []
      guardEventTotal += events.length
      const labelArgs = item.args.length === 0 ? '(none)' : item.args.join(' ')
      check(events.length === 0 && result.status === item.status, `${label} ${labelArgs} exits ${item.status} before fs/auth/process access`,
        JSON.stringify({ status: result.status, signal: result.signal, events: events.map(event => event.kind), stderr: result.stderr?.trim().slice(0, 100) }))
      if (item.out !== undefined) check((result.stdout ?? '').includes(item.out), `${label} ${labelArgs} prints usage`)
      if (item.err !== undefined) check((result.stderr ?? '').includes(item.err), `${label} ${labelArgs} explains refusal`)
    }
  }
  check(guardEventTotal === 0, 'guard matrix produced zero fs/auth/process interception events', `-> ${guardEventTotal}`)
  check(!existsSync(sentinelLog), 'guard refusals spawned no codex/sqlite3 sentinel')
  check(readFileSync(auth, 'utf8') === '{"sentinel":"untouched"}\n', 'guard refusals did not touch the isolated auth sentinel')
  check(existsSync(join(temp, 'tmp')) && readdirSync(join(temp, 'tmp')).length === 0, 'guard refusals created no TMPDIR artifacts')
  check(!existsSync(join(temp, 'bindings.json')), 'guard refusals wrote no binding file')

  // 2. Empty-route v020 fixture must call the repository fake CLI via its exact
  // absolute path, not a bare `codex` from PATH. --version is attributable via
  // the fixture's temporary DSH_CODEXCLI_BINDINGS; the async app-server start
  // can happen after that fixture restores env, so overall spawn records prove
  // the absolute fake CLI is used for all required app-server starts.
  const spawnTrace = join(temp, 'spawn.jsonl')
  const codexTrace = join(temp, 'codex.jsonl')
  const v020Env = {
    PATH: [join(temp, 'bin'), dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
    HOME: join(temp, 'home'),
    DSH_HOME: join(temp, 'dsh-home'),
    CODEX_HOME: join(temp, 'codex-home'),
    DSH_CODEXCLI_BINDINGS: join(temp, 'bindings.json'),
    TMPDIR: join(temp, 'tmp'),
    SENTINEL_LOG: sentinelLog,
    NODE_OPTIONS: `--require=${spawnPreload}`,
    V024_SPAWN_TRACE: spawnTrace,
    V020_CODEX_TRACE: codexTrace,
  }
  const v020 = spawnSync(process.execPath, [join(root, 'probe/scripts/v020-agent-route-check.mjs')], {
    cwd: root, env: v020Env, encoding: 'utf8', timeout: 120_000,
  })
  const passLines = (v020.stdout ?? '').split('\n').filter(line => line.startsWith('PASS  ')).length
  const failLines = (v020.stdout ?? '').split('\n').filter(line => line.startsWith('FAIL  ')).length
  check(v020.status === 0 && failLines === 0 && passLines > 0, 'v020 route check passes with zero FAIL lines',
    JSON.stringify({ status: v020.status, passLines, failLines, stderr: v020.stderr?.trim().slice(0, 200) }))
  check(!existsSync(sentinelLog), 'v020 made no bare-PATH codex/sqlite3 call')
  const records = existsSync(spawnTrace)
    ? readFileSync(spawnTrace, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    : []
  const fakeCli = join(root, 'probe/scripts/v020-fake-codex.mjs')
  const emptyRecords = records.filter(row => String(row.bindings ?? '').includes('v020-empty-routes-'))
  check(records.length > 0 && records.every(row => row.cmd === fakeCli),
    'v020 spawned only the exact absolute repository fake CLI (never bare codex)',
    JSON.stringify({ spawnCount: records.length, unexpected: records.filter(row => row.cmd !== fakeCli).map(row => row.cmd) }))
  check(emptyRecords.length === 0,
    'Step12 zero-route fixture performs zero fake CLI starts under no-prewarm (no --version/app-server probe)',
    JSON.stringify({ emptySpawnCount: emptyRecords.length }))
  const routedRecords = records.filter(row => !String(row.bindings ?? '').includes('v020-empty-routes-'))
  check(routedRecords.length > 0 && routedRecords.every(row => row.cmd === fakeCli) && routedRecords.some(row => row.args.includes('app-server')),
    'routed fixtures still prove the exact absolute fake CLI is invoked for required app-server starts',
    JSON.stringify({ routedSpawnCount: routedRecords.length, cmds: [...new Set(routedRecords.map(row => row.cmd))] }))
  check(records.some(row => row.args.includes('app-server')), 'v020 required app-server starts used the exact fake CLI')
  check(existsSync(codexTrace) && readFileSync(codexTrace, 'utf8').trim().length > 0,
    'fake CLI protocol trace is non-empty')
} finally {
  rmSync(temp, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
