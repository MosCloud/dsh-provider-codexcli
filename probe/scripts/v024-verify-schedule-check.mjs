#!/usr/bin/env node
// Step 4b: verify argument parser + layered scheduling with injected runner. No real CLI/model/DSH.
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseVerifyArgs, selectedLayers, executePlan, validatePlan, classifySpawnResult } from '../../scripts/lib/verify-schedule.mjs'
import { buildProductionPlan, PRODUCTION_STEPS } from '../../scripts/lib/verify-plan.mjs'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }

// 1. Argument matrix: no subprocess is started by parseVerifyArgs.
for (const [label, argv] of [
  ['bare verify', []],
  ['quiet only', ['--quiet']],
  ['unknown option', ['--offline', '--bogus']],
  ['duplicate quiet', ['--offline', '--quiet', '--quiet']],
  ['duplicate mode', ['--offline', '--offline']],
  ['conflicting modes', ['--offline', '--live', '--authorized-by', 'a', '--budget-turns', '1']],
  ['mode without value? missing auth', ['--live']],
  ['missing auth value', ['--live', '--authorized-by', '--budget-turns', '1']],
  ['blank auth', ['--live', '--authorized-by', '   ', '--budget-turns', '1']],
  ['missing budget', ['--live', '--authorized-by', 'a']],
  ['budget zero', ['--live', '--authorized-by', 'a', '--budget-turns', '0']],
  ['budget negative', ['--live', '--authorized-by', 'a', '--budget-turns', '-1']],
  ['budget fractional', ['--live', '--authorized-by', 'a', '--budget-turns', '1.5']],
  ['budget exponent', ['--live', '--authorized-by', 'a', '--budget-turns', '1e3']],
  ['budget unsafe', ['--live', '--authorized-by', 'a', '--budget-turns', '9007199254740992']],
  ['blank reason', ['--live', '--authorized-by', 'a', '--budget-turns', '1', '--reason', '  ']],
  ['auth option on offline', ['--offline', '--authorized-by', 'a']],
  ['extra positional', ['--offline', 'extra']],
  ['duplicate budget', ['--live', '--authorized-by', 'a', '--budget-turns', '1', '--budget-turns', '2']],
]) {
  const parsed = parseVerifyArgs(argv)
  check(parsed.kind === 'invalid' && parsed.code === 2, `parser rejects: ${label}`, JSON.stringify(parsed))
}
for (const [label, argv, kind] of [
  ['help', ['--help'], 'help'], ['short help', ['-h'], 'help'], ['list', ['--list'], 'list'],
  ['offline', ['--offline'], 'run'], ['offline quiet', ['--offline', '--quiet'], 'run'],
  ['host', ['--host'], 'run'], ['cli', ['--cli'], 'run'],
]) {
  const parsed = parseVerifyArgs(argv)
  check(parsed.kind === kind && (kind !== 'run' || parsed.code === 0), `parser accepts: ${label}`, JSON.stringify(parsed))
}
{
  const parsed = parseVerifyArgs(['--full', '--authorized-by', 'approval-123', '--budget-turns', '2', '--reason', 'release check'])
  check(parsed.kind === 'run' && parsed.mode === 'live' && parsed.authorizedBy === 'approval-123' && parsed.budgetTurns === 2 && parsed.reason === 'release check',
    'parser accepts explicit full/live authorization metadata', JSON.stringify(parsed))
}

// 2. Scheduler simulation with injected runner; no subprocess inside executePlan.
const makePlan = (overrides = {}) => [
  { id: 'typecheck', name: 'typecheck', layer: 'offline' },
  { id: 'version-offline', name: 'version guard (offline)', layer: 'offline' },
  { id: 'package', name: 'package shape', layer: 'offline' },
  { id: 'digest', name: 'fixture digests', layer: 'offline' },
  { id: 'hostversion', name: 'version guard (host)', layer: 'host', requires: ['version-offline'] },
  { id: 'integration', name: 'v0.2 agent integration check', layer: 'host', requires: ['package'] },
  { id: 'cli-version', name: 'version guard (cli)', layer: 'cli', requires: ['version-offline'] },
  { id: 'e0', name: 'model policy check', layer: 'cli' },
  { id: 'live-version', name: 'version guard (live)', layer: 'live' },
  { id: '9a', name: 'thread filing check', layer: 'live' },
].map(step => ({ ...step, ...(overrides[step.id] ?? {}) }))
const simulate = async (mode, behavior = {}, plan = makePlan()) => {
  const calls = []
  const runner = async step => {
    calls.push(step.id)
    const modeResult = behavior[step.id] ?? behavior['*']
    if (modeResult !== undefined) return typeof modeResult === 'function' ? await modeResult(step) : modeResult
    return { status: 'PASS', output: `sim ${step.id}` }
  }
  const result = await executePlan(plan, { mode, runner })
  return { result, calls }
}
{
  check(JSON.stringify(selectedLayers('offline')) === JSON.stringify(['offline'])
    && JSON.stringify(selectedLayers('host')) === JSON.stringify(['offline', 'host'])
    && JSON.stringify(selectedLayers('cli')) === JSON.stringify(['offline', 'cli'])
    && JSON.stringify(selectedLayers('live')) === JSON.stringify(['offline', 'host', 'cli', 'live']), 'mode layer selection matrix')
}
{
  const { result, calls } = await simulate('offline')
  check(result.exitCode === 0 && calls.join(',') === 'typecheck,version-offline,package,digest'
    && result.rows.filter(r => r.layer !== 'offline').every(r => r.status === 'NOT_RUN'),
  'offline success runs only offline steps, higher layers NOT_RUN, exit 0', JSON.stringify({ calls, exit: result.exitCode }))
}
for (const [id, status] of [['typecheck', 'FAIL'], ['version-offline', 'FAIL'], ['package', 'FAIL'], ['digest', 'TIMEOUT'], ['digest', 'SIGNAL'], ['package', 'ERROR']]) {
  const { result, calls } = await simulate('host', { [id]: { status, output: `${id} simulated ${status}` } })
  const hostCalls = calls.filter(c => ['hostversion', 'integration'].includes(c))
  check(result.exitCode === 1 && hostCalls.length === 0
    && result.rows.filter(r => r.layer === 'host').every(r => r.status === 'BLOCKED')
    && result.rows.filter(r => r.layer === 'cli' || r.layer === 'live').every(r => r.status === 'NOT_RUN')
    && result.rows.find(r => r.id === id)?.status === status
    && result.rows.filter(r => r.layer === 'offline' && r.id !== id).every(r => r.status === 'PASS' || (r.id === id ? true : false)),
  `offline failure ${id}=${status}: all offline independent steps still run, host blocked and cli/live NOT_RUN with zero dangerous calls`, JSON.stringify({ calls, hostCalls }))
}
{
  const { result, calls } = await simulate('host', { integration: { status: 'FAIL', output: 'host fail' } })
  const after = result.rows.filter(r => ['cli-version', 'e0', 'live-version', '9a'].includes(r.id))
  check(result.exitCode === 1 && calls.includes('integration') && !calls.includes('cli-version') && !calls.includes('e0') && !calls.includes('live-version') && !calls.includes('9a')
    && after.every(r => r.status === 'NOT_RUN'),
  'host failure blocks remaining host steps and leaves unselected cli/live NOT_RUN', JSON.stringify({ calls }))
}
{
  const { result, calls } = await simulate('cli')
  check(result.exitCode === 0 && calls.join(',') === 'typecheck,version-offline,package,digest,cli-version,e0'
    && !calls.includes('hostversion') && !calls.includes('integration'),
  'cli mode runs offline + cli only, not host', JSON.stringify({ calls }))
}
{
  const { result, calls } = await simulate('live')
  check(result.exitCode === 0 && calls.join(',') === 'typecheck,version-offline,package,digest,hostversion,integration,cli-version,e0,live-version,9a',
  'simulated live/full success executes all layers in order and exits 0 (simulation only, no subprocess)', JSON.stringify({ calls }))
}
{
  let threw = false
  try { await simulate('online', {}, makePlan()) } catch { threw = true }
  check(threw, 'executePlan rejects unknown mode instead of running all layers')
  threw = false
  try { validatePlan(makePlan({ typecheck: { requires: ['missing-step'] } })) } catch { threw = true }
  check(threw, 'validatePlan rejects missing prerequisite reference')
  threw = false
  try { validatePlan([{ id: 'x', name: 'x', layer: 'offline' }, { id: 'x', name: 'x2', layer: 'host' }]) } catch { threw = true }
  check(threw, 'validatePlan rejects duplicate stable IDs before execution')
  threw = false
  try { validatePlan([{ id: 'x', name: 'x', layer: 'unknown-layer' }]) } catch { threw = true }
  check(threw, 'validatePlan rejects unknown layer')
}
{
  const plan = makePlan({ typecheck: { requires: ['package'] }, package: { blocked: 'simulated dependency blocked' } })
  const { result, calls } = await simulate('offline', {}, plan)
  check(result.exitCode === 1 && result.rows.find(r => r.id === 'package')?.status === 'BLOCKED'
    && result.rows.find(r => r.id === 'typecheck')?.status === 'BLOCKED' && !calls.includes('typecheck'),
  'valid missing/blocked prerequisite blocks dependent step without running it', JSON.stringify({ calls }))
}
{
  const plan = makePlan({ e0: { blocked: 'Step 25 hard-block not implemented' } })
  const { result, calls } = await simulate('cli', {}, plan)
  check(result.exitCode === 1 && result.rows.find(r => r.id === 'e0')?.status === 'BLOCKED' && !calls.includes('e0')
    && result.rows.find(r => r.id === 'live-version')?.status === 'NOT_RUN',
  'explicitly blocked selected step is BLOCKED nonzero and never run', JSON.stringify({ calls }))
}

// 3. Production plan shape/dependencies and injected execution.
const production = buildProductionPlan(root)
validatePlan(production)
check(production.length >= 38 && production.some(s => s.id === 'build' && s.layer === 'offline')
  && production.some(s => s.id === 'version-offline' && s.layer === 'offline')
  && production.some(s => s.id === 'version-host' && s.layer === 'host')
  && production.some(s => s.id === 'version-cli' && s.layer === 'cli')
  && production.some(s => s.id === 'settings-live-host-arm' && s.layer === 'host' && s.blocked === undefined && s.extraArgs?.includes('--fake-path'))
  && production.some(s => s.id === 'model-policy' && s.layer === 'cli' && s.blocked !== undefined)
  && production.some(s => s.id === 'thread-filing' && s.layer === 'live' && s.blocked !== undefined)
  && production.some(s => s.id === 'settings-live' && s.layer === 'live' && s.blocked !== undefined),
'production plan preserves explicit stable IDs/layers and blocked responsibilities', JSON.stringify(PRODUCTION_STEPS.map(s => [s.id, s.layer])))
check(production.find(s => s.id === 'lost-frame')?.requires?.includes('build') === true
  && production.find(s => s.id === 'agent-route')?.requires?.includes('build') === true
  && production.find(s => s.id === 'agent-route')?.requires?.includes('version-offline') === true
  && production.find(s => s.id === 'agent-integration')?.requires?.includes('version-host') === true
  && production.find(s => s.id === 'model-policy')?.requires?.includes('version-cli') === true
  && production.every(s => Array.isArray(s.requires)),
'production steps carry explicit build/version dependencies')
{
  const calls = []
  const runner = async step => { calls.push(step.id); return { status: 'PASS' } }
  const r = await executePlan(production, { mode: 'offline', runner, beforeLayer: async () => ({ ok: true }) })
  const selectedIds = production.filter(s => s.layer === 'offline').map(s => s.id)
  check(r.exitCode === 0 && calls.length === selectedIds.length && calls.join(',') === selectedIds.join(',')
    && r.rows.filter(row => row.layer !== 'offline').every(row => row.status === 'NOT_RUN'),
  'production plan injected offline executes exactly offline steps including final digests; zero higher-layer calls', JSON.stringify({ calls: calls.length, exit: r.exitCode }))
}
{
  const calls = []
  const runner = async step => { calls.push(step.id); return { status: 'PASS' } }
  const r = await executePlan(production, { mode: 'host', runner, beforeLayer: async () => ({ ok: true }) })
  check(r.exitCode === 0 && calls.includes('settings-live-host-arm')
    && r.rows.find(row => row.id === 'settings-live-host-arm')?.status === 'PASS'
    && r.rows.filter(row => row.layer === 'cli' || row.layer === 'live').every(row => row.status === 'NOT_RUN')
    && !calls.some(id => ['version-cli', 'model-policy', 'thread-filing', 'settings-live'].includes(id)),
  'production host plan runs g0 --fake-path arm and never calls cli/live', JSON.stringify({ calls: calls.length, exit: r.exitCode }))
}
{
  const calls = []
  const runner = async step => { calls.push(step.id); return { status: 'PASS' } }
  const r = await executePlan(production, { mode: 'cli', runner, beforeLayer: async () => ({ ok: true }) })
  check(r.exitCode === 1 && r.rows.find(row => row.id === 'model-policy')?.status === 'BLOCKED'
    && !calls.includes('model-policy') && !calls.includes('agent-integration'),
  'production cli plan blocks e0 and never enters host/live', JSON.stringify({ calls }))
}
{
  // Unblocked copy for pure simulated full scheduling (never spawned).
  const unlocked = production.map(step => { const c = { ...step }; delete c.blocked; return c })
  const calls = []
  const runner = async step => { calls.push(step.id); return { status: 'PASS' } }
  const r = await executePlan(unlocked, { mode: 'live', runner, beforeLayer: async () => ({ ok: true }) })
  check(r.exitCode === 0 && calls.includes('version-host') && calls.includes('version-cli') && calls.includes('model-policy') && calls.includes('thread-filing') && calls[calls.length - 1] === 'fixture-digests'
    && calls.indexOf('agent-integration') < calls.indexOf('version-cli') && calls.indexOf('model-policy') < calls.indexOf('thread-filing'),
  'simulated full production plan runs offline→host→cli→live and final digests last', JSON.stringify({ tail: calls.slice(-8) }))
  // host failure blocks cli/live
  calls.length = 0
  const rHost = await executePlan(unlocked, { mode: 'live', runner: async step => { calls.push(step.id); return step.id === 'agent-integration' ? { status: 'FAIL' } : { status: 'PASS' } }, beforeLayer: async () => ({ ok: true }) })
  check(rHost.exitCode === 1 && rHost.rows.find(x => x.id === 'version-cli')?.status === 'BLOCKED' && rHost.rows.find(x => x.id === 'model-policy')?.status === 'BLOCKED'
    && rHost.rows.find(x => x.id === 'thread-filing')?.status === 'BLOCKED' && !calls.includes('version-cli') && !calls.includes('thread-filing')
    && calls[calls.length - 1] === 'fixture-digests',
  'simulated full host failure blocks cli/live but final digest still runs', JSON.stringify({ blocked: rHost.rows.filter(x => x.status === 'BLOCKED').map(x => x.id), tail: calls.slice(-3) }))
  // cli failure blocks live
  calls.length = 0
  const rCli = await executePlan(unlocked, { mode: 'live', runner: async step => { calls.push(step.id); return step.id === 'model-policy' ? { status: 'FAIL' } : { status: 'PASS' } }, beforeLayer: async () => ({ ok: true }) })
  check(rCli.exitCode === 1 && rCli.rows.find(x => x.id === 'thread-filing')?.status === 'BLOCKED' && !calls.includes('thread-filing') && calls[calls.length - 1] === 'fixture-digests',
  'simulated full cli failure blocks live but final digest still runs', JSON.stringify({ calls: calls.slice(-4) }))
  // digest drift before cli blocks cli/live, final digest runs/fails
  calls.length = 0
  const rDrift = await executePlan(unlocked, {
    mode: 'live', runner: async step => { calls.push(step.id); if (step.id === 'agent-integration') return { status: 'PASS' }; if (step.id === 'fixture-digests') return { status: 'FAIL', output: 'drift' }; return { status: 'PASS' } },
    beforeLayer: async layer => layer === 'cli' ? { ok: false, detail: 'fixture digest drift during host' } : { ok: true },
  })
  check(rDrift.exitCode === 1 && rDrift.rows.find(x => x.id === 'version-cli')?.status === 'BLOCKED' && rDrift.rows.find(x => x.id === 'thread-filing')?.status === 'BLOCKED'
    && !calls.includes('version-cli') && !calls.includes('thread-filing') && calls[calls.length - 1] === 'fixture-digests'
    && rDrift.rows.find(x => x.id === 'fixture-digests')?.status === 'FAIL',
  'fixture drift during host blocks cli/live, final digest still executes and fails nonzero', JSON.stringify({ calls: calls.slice(-4) }))
}
{
  const good = classifySpawnResult({ status: 0, stdout: 'ok', stderr: '' })
  const bad = classifySpawnResult({ status: 2, stdout: '', stderr: 'err' })
  const timeout = classifySpawnResult({ error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) })
  const sig = classifySpawnResult({ signal: 'SIGTERM' })
  const spawnErr = classifySpawnResult({ error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) })
  check(good.status === 'PASS' && bad.status === 'FAIL' && timeout.status === 'TIMEOUT' && sig.status === 'SIGNAL' && spawnErr.status === 'ERROR',
    'spawn result classification distinguishes PASS/FAIL/TIMEOUT/SIGNAL/spawn ERROR', JSON.stringify({ good: good.status, bad: bad.status, timeout: timeout.status, sig: sig.status, spawnErr: spawnErr.status }))
}

// 4. Real CLI entrypoint: preload interceptor proves zero child process for help/list/errors/full preflight.
const work = mkdtempSync(join(tmpdir(), 'v024-4b-probe-'))
const preload = join(work, 'preload.mjs')
writeFileSync(preload, `import cp from 'node:child_process'\nimport fs from 'node:fs'\nimport { syncBuiltinESMExports } from 'node:module'\nfor (const fn of ['spawnSync','spawn','execFileSync','execFile','fork','exec']) { const orig = cp[fn]; cp[fn] = function(...args) { fs.appendFileSync(process.env.V024_PRELOAD_LOG, fn + '\\n'); if (process.env.V024_PRELOAD_FORBID === '1') throw new Error('child process forbidden: ' + fn); return orig.apply(this, args) } }\nsyncBuiltinESMExports()\n`)
try {
  const verify = join(root, 'scripts/verify.mjs')
  const log = join(work, 'children.log')
  for (const [label, args, status] of [
    ['bare', [], 2], ['quiet-only', ['--quiet'], 2], ['unknown', ['--bogus'], 2], ['mixed', ['--offline', '--host'], 2],
    ['help', ['--help'], 0], ['list', ['--list'], 0],
  ]) {
    writeFileSync(log, '')
    const r = spawnSync(process.execPath, ['--import', preload, verify, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, V024_PRELOAD_LOG: log, V024_PRELOAD_FORBID: '1', DSH_INSTALL_DIR: '/nonexistent' } })
    check(r.status === status && readFileSync(log, 'utf8') === '', `verify CLI ${label} zero child processes with preload interceptor`, JSON.stringify({ status: r.status, children: readFileSync(log, 'utf8'), stderr: r.stderr.slice(0, 120) }))
  }
  // residual authorization env must not make bare/live valid
  writeFileSync(log, '')
  const envResidual = spawnSync(process.execPath, ['--import', preload, verify], { cwd: root, encoding: 'utf8', env: { ...process.env, V024_PRELOAD_LOG: log, V024_PRELOAD_FORBID: '1', DSH_VERIFY_AUTHORIZED_BY: 'fake', DSH_VERIFY_BUDGET_TURNS: '99', AUTHORIZED_BY: 'fake', BUDGET_TURNS: '99' } })
  check(envResidual.status === 2 && readFileSync(log, 'utf8') === '', 'residual authorization env vars do not authorize bare verify (exit 2 zero child)', JSON.stringify({ status: envResidual.status, children: readFileSync(log, 'utf8') }))
  for (const args of [
    ['--full', '--authorized-by', 'approval-123', '--budget-turns', '1'],
    ['--live', '--authorized-by', 'x', '--budget-turns', '1', '--reason', 'audit'],
  ]) {
    writeFileSync(log, '')
    const r = spawnSync(process.execPath, ['--import', preload, verify, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, V024_PRELOAD_LOG: log, V024_PRELOAD_FORBID: '1' } })
    check(r.status === 1 && r.stdout.includes('FULL BLOCKED') && readFileSync(log, 'utf8') === '', 'authorized full/live preflight blocked before any child process', JSON.stringify({ args: args.slice(0, 2), status: r.status, children: readFileSync(log, 'utf8') }))
  }

  // Residual internal test-runner env must not bypass production preflight or replace the executor.
  const evilRunner = join(work, 'evil-runner.mjs')
  const evilLog = join(work, 'evil-runner.log')
  writeFileSync(evilRunner, `import fs from 'node:fs'\nexport const unblock = true\nexport async function runner() { fs.appendFileSync(${JSON.stringify(evilLog)}, 'called\\n'); return { status: 'PASS' } }\n`)
  for (const [label, args, expected] of [
    ['full residual env', ['--full', '--authorized-by', 'audit', '--budget-turns', '3'], 1],
    ['bare residual env', [], 2],
  ]) {
    writeFileSync(log, '')
    try { rmSync(evilLog, { force: true }) } catch {}
    const r = spawnSync(process.execPath, ['--import', preload, verify, ...args], {
      cwd: root, encoding: 'utf8',
      env: { ...process.env, V024_PRELOAD_LOG: log, V024_PRELOAD_FORBID: '1', DSH_VERIFY_INTERNAL_TEST_RUNNER: evilRunner, V024_RUNNER_UNBLOCK: '1' },
    })
    const evilCalled = existsSync(evilLog)
    check(r.status === expected && readFileSync(log, 'utf8') === '' && !evilCalled && (expected !== 1 || r.stdout.includes('FULL BLOCKED')),
      `${label}: residual test-runner env cannot replace executor or bypass preflight`, JSON.stringify({ status: r.status, children: readFileSync(log, 'utf8'), evilCalled }))
  }
} finally { rmSync(work, { recursive: true, force: true }) }

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
