#!/usr/bin/env node
/**
 * Layered verification gate (Step 4b).
 * Bare calls are refused; choose --offline, --host, --cli, or explicitly authorized --live/--full.
 * No heavy/TS imports at module load so --help/--list/invalid args start zero children.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseVerifyArgs, executePlan, validatePlan, modeHelp, classifySpawnResult } from './lib/verify-schedule.mjs'
import { buildProductionPlan, PRODUCTION_STEPS } from './lib/verify-plan.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const parsed = parseVerifyArgs(process.argv.slice(2))
if (parsed.kind === 'help') { console.log(modeHelp()); process.exit(0) }
if (parsed.kind === 'invalid') {
  console.error(`verify: ${parsed.error}`)
  console.error('Migration: bare verify and bare --quiet are no longer valid. Use `npm run verify -- --offline` for offline checks, `--help` for modes, or `--live --authorized-by <id> --budget-turns <N>` when authorized.')
  process.exit(parsed.code ?? 2)
}

const plan = buildProductionPlan(root)
try { validatePlan(plan) } catch (error) {
  console.error(`verify: internal plan error: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(2)
}
const responsibilityList = [
  ...PRODUCTION_STEPS.map((step, index) => `  #${String(index + 1).padStart(2)} ${String(step.id).padEnd(28)} ${step.name.padEnd(38)} ${step.layer}${step.blocked ? ' BLOCKED' : ''}${step.requires?.length ? ` deps=${step.requires.join(',')}` : ''}`),
  `  #${PRODUCTION_STEPS.find(step => step.final === true || step.id === 'fixture-digests')?.id ?? 'fixture-digests'} (final: ${PRODUCTION_STEPS.find(step => step.final === true || step.id === 'fixture-digests')?.name ?? 'fixture digests'}) is the final always-run check; NOT_RUN/BLOCKED are not PASS`,
]
if (parsed.kind === 'list') {
  console.log(modeHelp())
  console.log('\nStep responsibilities (stable IDs, explicit layers/dependencies; original 38 responsibilities preserved):')
  for (const line of responsibilityList) console.log(line)
  process.exit(0)
}
if (parsed.mode === 'live') {
  console.log('FULL BLOCKED: real live/full execution stays blocked until shared model-selection gates and explicit authorized host/CLI prerequisites are wired (Step 29); this run only validates authorization metadata.')
  console.log(JSON.stringify({ authorizedBy: parsed.authorizedBy, budgetTurns: parsed.budgetTurns, ...(parsed.reason === undefined ? {} : { reason: parsed.reason }) }))
  process.exit(1)
}

const quiet = parsed.quiet === true
const DIGEST_TARGETS = ['client.js', 'probe/scripts/d0-client-render-smoke.mjs', 'probe/scripts/d0-inject-check.mjs']
const digestOf = file => createHash('sha256').update(readFileSync(join(root, file))).digest('hex').slice(0, 12)
const snapshotDigests = () => {
  const map = {}
  for (const target of DIGEST_TARGETS) { try { map[target] = digestOf(target) } catch { map[target] = 'missing' } }
  return map
}
const digestsAtStart = snapshotDigests()
const checkDigests = () => {
  const now = snapshotDigests()
  const moved = DIGEST_TARGETS.filter(file => now[file] !== digestsAtStart[file])
  return { ok: moved.length === 0, moved, now }
}
const digestLines = now => DIGEST_TARGETS.map(file => `${file.padEnd(42)} ${String(digestsAtStart[file] ?? 'missing').padEnd(14)} -> ${now[file]}`).join('\n')

function runRemovedSweep() {
  const REMOVED_NAMES = ['preferredEffort', 'holdSettleMs', 'hiddenModels', 'knownModels', 'syncLeftOpen']
  const SWEEP_TARGETS = ['client.js', 'cordis.patch.yml', 'src', 'probe/scripts', 'docs/DETAIL.md', 'docs/DETAIL_EN.md']
  const hits = []
  const walk = target => {
    const resolved = join(root, target)
    const stat = statSync(resolved, { throwIfNoEntry: false })
    if (stat === undefined) return
    if (stat.isDirectory()) { for (const entry of readdirSync(resolved)) walk(join(target, entry)); return }
    if (!/\.(js|mjs|ts|yml|md)$/.test(target)) return
    const body = readFileSync(resolved, 'utf8')
    for (const name of REMOVED_NAMES) if (body.includes(name)) hits.push(`${target}: ${name}`)
  }
  for (const target of SWEEP_TARGETS) walk(target)
  return { ok: hits.length === 0, output: hits.length === 0 ? `no removed names in ${SWEEP_TARGETS.join(', ')}` : hits.join('\n') }
}

async function runPackageShape(temp) {
  const { packAndCheck } = await import('./lib/package-shape.mjs')
  const packTemp = join(temp, 'package-gate')
  mkdirSync(packTemp, { recursive: true })
  try {
    const env = isolatedEnv('offline', temp)
    const expectedVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
    const result = packAndCheck({ root, outDir: join(packTemp, 'out'), tgzDir: join(packTemp, 'tgz'), expectedVersion, env })
    let releaseOk = false
    let releaseLines = []
    if (result.ok) {
      try {
        const { runReleaseUpdateChecks } = await import('../probe/scripts/v0310-release-update-check.mjs')
        const release = await runReleaseUpdateChecks({ root, result, workDir: join(temp, 'release-update') })
        releaseOk = release.failed === 0
        releaseLines = release.lines
      } catch (error) { releaseLines = [`FAIL release/update regression: ${error instanceof Error ? error.message : String(error)}`] }
    }
    const ok = result.ok && releaseOk
    return {
      status: ok ? 'PASS' : 'FAIL',
      output: [`package shape ${result.ok ? 'PASS' : 'FAIL'}: ${result.files.length} files, ${result.libJs.length} compiled lib JS, sha256 ${result.tgzSha256}`,
        ...result.errors.map(error => `  ${error.code}: ${error.detail}`), ...releaseLines].join('\n'),
    }
  } catch (error) { return { status: 'FAIL', output: `FAIL: package gate could not run: ${error instanceof Error ? error.message : String(error)}` } }
}

const isolatedEnv = (layer, temp) => {
  const home = join(temp, 'home'); const tmp = join(temp, 'tmp'); const dsh = join(temp, 'dsh'); const codex = join(temp, 'codex')
  return {
    ...process.env,
    HOME: home, TMPDIR: tmp, DSH_HOME: dsh, CODEX_HOME: codex,
    DSH_CODEXCLI_BINDINGS: join(temp, 'bindings.json'), npm_config_cache: join(temp, 'npm-cache'),
    npm_config_userconfig: join(temp, 'empty-npmrc'), npm_config_globalconfig: join(temp, 'empty-global-npmrc'),
    npm_config_offline: 'true', DSH_TELEMETRY_MODE: 'DISABLED',
  }
}

// Synchronous helpers for isolated step dirs.
function prepareTemp(temp) {
  for (const sub of ['home', 'tmp', 'dsh', 'codex', 'npm-cache']) mkdirSync(join(temp, sub), { recursive: true })
  writeFileSync(join(temp, 'empty-npmrc'), '')
  writeFileSync(join(temp, 'empty-global-npmrc'), '')
}
const runDefault = async step => {
  if (step.kind === 'blocked-host') return { status: 'BLOCKED', detail: step.blocked }
  if (step.kind === 'removed-sweep') { const out = runRemovedSweep(); return { status: out.ok ? 'PASS' : 'FAIL', output: out.output } }
  if (step.kind === 'digest') {
    const check = checkDigests()
    return { status: check.ok ? 'PASS' : 'FAIL', output: digestLines(check.now) + (check.ok ? '' : `\n  changed while the gate ran: ${check.moved.join(', ')}`) }
  }
  const temp = mkdtempSync(join(tmpdir(), 'dsh-verify-step-'))
  try {
    prepareTemp(temp)
    if (step.kind === 'package-shape') return await runPackageShape(temp)
    const timeout = step.layer === 'offline' ? 180_000 : step.layer === 'host' ? 240_000 : 600_000
    const result = spawnSync(step.command, step.args, { cwd: root, encoding: 'utf8', env: isolatedEnv(step.layer, temp), timeout })
    return classifySpawnResult(result)
  } finally { rmSync(temp, { recursive: true, force: true }) }
}
const runner = async (step, context) => await runDefault(step, context)

const schedule = await executePlan(plan, {
  mode: parsed.mode,
  runner,
  beforeLayer: async layer => {
    const check = checkDigests()
    return { ok: check.ok, detail: check.ok ? '' : `fixture digest drift before ${layer}: ${check.moved.join(', ')}` }
  },
  onResult(row) {
    if (!quiet || row.status !== 'PASS' || row.kind === 'digest') {
      const icon = row.status === 'PASS' ? '✅' : row.status === 'NOT_RUN' ? '○' : row.status === 'BLOCKED' ? '⛔' : '❌'
      console.log(`${icon}  ${row.name.padEnd(40)} ${row.status.padEnd(8)} ${row.elapsed ?? 0} ms${row.detail ? `  ${row.detail}` : ''}`)
      if (row.status === 'PASS' && row.kind !== 'digest' && row.output) {
        // Keep quiet output terse for ordinary passing probes.
      } else if (row.output) console.log(row.output.trim().split('\n').slice(0, 80).join('\n'))
    }
  },
})

console.log('\n──────── verify summary ────────')
for (const row of schedule.rows) {
  const icon = row.status === 'PASS' ? '✅' : row.status === 'NOT_RUN' ? '○' : row.status === 'BLOCKED' ? '⛔' : '❌'
  console.log(`${icon}  ${row.name.padEnd(40)} ${row.status.padEnd(8)} ${String(row.elapsed ?? 0).padStart(6)} ms${row.detail ? `  ${row.detail}` : ''}`)
}
const notRun = schedule.rows.filter(row => row.status === 'NOT_RUN')
if (notRun.length > 0) console.log(`NOT_RUN (${notRun.length}): ${notRun.map(row => row.name).join(', ')}`)
const blocked = schedule.rows.filter(row => row.status === 'BLOCKED')
if (blocked.length > 0) console.log(`BLOCKED (${blocked.length}): ${blocked.map(row => row.name).join(', ')}`)
const failed = schedule.rows.filter(row => ['FAIL', 'ERROR', 'TIMEOUT', 'SIGNAL'].includes(row.status))
const finalLabel = parsed.mode === 'offline' ? 'OFFLINE' : parsed.mode === 'host' ? 'HOST' : parsed.mode === 'cli' ? 'CLI' : 'FULL'
if (blocked.length > 0 || failed.length > 0) console.log(`\n${finalLabel} ${blocked.length > 0 ? 'BLOCKED' : 'FAILED'}`)
else console.log(`\n${finalLabel} PASS`)
if (parsed.mode === 'live') {
  console.log('Live/full request recorded (audit metadata only):', JSON.stringify({ authorizedBy: parsed.authorizedBy, budgetTurns: parsed.budgetTurns, ...(parsed.reason === undefined ? {} : { reason: parsed.reason }) }))
  console.log('Full execution remains blocked until shared model-selection gates and explicit authorized host/CLI prerequisites are wired (Step 29).')
}
process.exitCode = schedule.exitCode
