#!/usr/bin/env node
/** Structured upgrade orchestrator: stage results travel via dedicated JSON files, never human logs. */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assembleUpgradeResult, exitCodeForResult, formatUpgradeSummary, makeStage, readStageResult } from './lib/upgrade-result.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HELP = `Usage:
  npm run upgrade:check                L0 static audit + L1 handshake (no model inference)
  npm run upgrade:check -- --live      currently refused before spawning any child (Step29 selection/protocol wiring pending)
  CODEX_BIN=/path/to/codex npm run upgrade:check

Structured stage results distinguish PASS / PASS_WITH_REVIEW / FAIL / ERROR / NOT_RUN.
Fixture or incomplete evidence never promotes; REVIEW is never printed as bare PASS.`
const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) { console.log(HELP); process.exit(0) }
const unknown = args.filter(arg => arg !== '--live')
if (unknown.length > 0) { console.error(`unknown argument: ${unknown.join(' ')}\n\n${HELP}`); process.exit(2) }
const live = args.includes('--live')
if (live) {
  console.error('L2 live stage wiring is not available in 28A; refusing --live before starting any child process (pending Step 29 selection gate).')
  process.exit(2)
}
const steps = [
  { stage: 'L0', label: 'L0 static candidate audit', args: ['scripts/codex-upgrade-audit.mjs'] },
  { stage: 'L1', label: 'L1 handshake, no model inference', args: ['probe/scripts/b0-smoke-m0.mjs'] },
]
if (live) steps.push({ stage: 'L2', label: 'L2 one isolated turn', args: ['probe/scripts/9b-upgrade-compat-check.mjs', '--live'] })
const dir = mkdtempSync(join(tmpdir(), 'upgrade-check-stages-'))
const candidateRoot = mkdtempSync(join(tmpdir(), 'upgrade-candidate-'))
const digestTree = root => { const hash = createHash('sha256'); const walk = (d, prefix) => { for (const name of readdirSync(d).sort()) { const p = join(d, name), rel = prefix ? `${prefix}/${name}` : name; if (statSync(p).isDirectory()) walk(p, rel); else { hash.update(rel); hash.update('\0'); hash.update(readFileSync(p)) } } }; walk(root, ''); return hash.digest('hex') }
let candidateDigest
let candidateVersion
const stages = { L0: makeStage({ status: 'NOT_RUN' }), L1: makeStage({ status: 'NOT_RUN' }), L2: makeStage({ status: 'NOT_RUN' }), L3: makeStage({ status: 'NOT_RUN' }) }
let terminal = false; let fatalCode = 0
try {
  console.log(`Codex upgrade check (${live ? 'L0 + L1 + L2 live' : 'L0 + L1, no model inference'})`)
  for (const step of steps) {
    console.log(`\n=== ${step.label} ===`)
    const file = join(dir, `${step.stage}.json`)
    if (step.stage === 'L1' && candidateDigest !== undefined && digestTree(candidateRoot) !== candidateDigest) { stages[step.stage] = makeStage({ status: 'ERROR', source: 'unknown', error: 'candidate schema tree changed between L0 and L1', exitCode: 2 }); terminal = true; fatalCode = 2; break }
    const env = { ...process.env, DSH_UPGRADE_STAGE_RESULT: file, DSH_UPGRADE_CANDIDATE_ROOT: candidateRoot, ...(step.stage === 'L1' ? { DSH_UPGRADE_CANDIDATE_SCHEMA_DIR: join(candidateRoot, 'codex-schema'), ...(typeof candidateVersion === 'string' ? { DSH_UPGRADE_EXPECTED_VERSION: candidateVersion } : {}) } : {}), ...(process.env.DSH_UPGRADE_FIXTURE === '1' ? { DSH_UPGRADE_FIXTURE: '1' } : {}) }
    const result = spawnSync(process.execPath, step.args, { cwd: root, stdio: 'inherit', env })
    if (result.error !== undefined) {
      stages[step.stage] = makeStage({ status: 'ERROR', source: 'unknown', error: `spawn failed: ${result.error.message}`, exitCode: 2 })
      terminal = true; fatalCode = 2; break
    }
    try {
      const parsedStage = readStageResult(file)
      if (step.stage === 'L0' && result.status === 0) {
        candidateDigest = digestTree(candidateRoot); candidateVersion = parsedStage.candidateVersion
        if (typeof candidateVersion !== 'string' || candidateVersion.length === 0) { stages[step.stage] = makeStage({ status: 'ERROR', source: parsedStage.source, error: 'L0 result omitted candidateVersion', exitCode: 2 }); terminal = true; fatalCode = 2; break }
      }
      stages[step.stage] = parsedStage
      const stageStatus = stages[step.stage].status
      if (stageStatus === 'NOT_RUN') {
        stages[step.stage] = makeStage({ ...stages[step.stage], status: 'ERROR', exitCode: 2, error: 'executed child returned NOT_RUN' })
      } else {
        const expectedExit = stageStatus === 'FAIL' ? 1 : stageStatus === 'ERROR' ? 2 : 0
        if (result.status !== expectedExit) {
          stages[step.stage] = makeStage({ ...stages[step.stage], status: 'ERROR', exitCode: 2, error: `stage status ${stageStatus} contradicts process exit ${String(result.status)}` })
        }
      }
      if (step.stage === 'L1' && stages[step.stage].status !== 'ERROR') {
        if (stages[step.stage].candidateVersion !== candidateVersion) { stages[step.stage] = makeStage({ status: 'ERROR', source: stages[step.stage].source, candidateVersion: stages[step.stage].candidateVersion, exitCode: 2, error: `L1 version ${String(stages[step.stage].candidateVersion)} differs from L0 candidate version ${String(candidateVersion)}` }) }
        if (digestTree(candidateRoot) !== candidateDigest) { stages[step.stage] = makeStage({ status: 'ERROR', source: stages[step.stage].source, exitCode: 2, error: 'candidate schema tree changed during L1' }) }
      }
      if (stages[step.stage].status === 'ERROR') { terminal = true; fatalCode = 2; break }
      if (stages[step.stage].status === 'FAIL') { terminal = true; fatalCode = 1; break }
    } catch (error) {
      stages[step.stage] = makeStage({ status: 'ERROR', source: 'unknown', error: error instanceof Error ? error.message : String(error), exitCode: 2 })
      terminal = true; fatalCode = 2; break
    }
  }
  const combined = assembleUpgradeResult({ stages, requiredStages: live ? ['L0', 'L1', 'L2'] : ['L0', 'L1', 'L2'] })
  console.log('\n' + formatUpgradeSummary(combined))
  const code = terminal ? (fatalCode === 1 ? 1 : 2) : exitCodeForResult(combined)
  process.exitCode = code
} finally { rmSync(dir, { recursive: true, force: true }); rmSync(candidateRoot, { recursive: true, force: true }) }
