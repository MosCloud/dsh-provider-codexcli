#!/usr/bin/env node
/**
 * Minimal upgrade verification entry point. It orchestrates existing probes,
 * it does not duplicate their assertions.
 *
 *   default : L0 static candidate audit + L1 real handshake/model.list (no model inference)
 *   --live  : also runs the L2 one-turn isolated 9b probe (explicit model usage)
 *
 * Focused resume/policy probes are intentionally selected manually from the
 * risk matrix in docs/CODEX-UPGRADE.md rather than hidden behind flags here.
 */
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HELP = `Usage:
  npm run upgrade:check                L0 static audit + L1 real handshake (no model inference)
  npm run upgrade:check -- --live      also runs one real turn in isolated CODEX_HOME (--live uses quota)
  CODEX_BIN=/path/to/codex npm run upgrade:check`

const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) {
  console.log(HELP)
  process.exit(0)
}
const unknown = args.filter(arg => arg !== '--live')
if (unknown.length > 0) {
  console.error(`unknown argument: ${unknown.join(' ')}\n\n${HELP}`)
  process.exit(2)
}
const live = args.includes('--live')
const steps = [
  { label: 'L0 static candidate audit', args: ['scripts/codex-upgrade-audit.mjs'] },
  { label: 'L1 real handshake, no model inference', args: ['probe/scripts/b0-smoke-m0.mjs'] },
]
if (live) steps.push({ label: 'L2 one real turn, isolated CODEX_HOME', args: ['probe/scripts/9b-upgrade-compat-check.mjs', '--live'] })

console.log(`Codex upgrade check (${live ? 'L0 + L1 + L2 live' : 'L0 + L1, no model inference'})`)
for (const step of steps) {
  console.log(`\n=== ${step.label} ===`)
  const result = spawnSync(process.execPath, step.args, { cwd: root, stdio: 'inherit', env: process.env })
  if (result.error !== undefined) {
    console.error(`could not run ${step.label}: ${result.error.message}`)
    process.exit(2)
  }
  if (result.status !== 0) {
    console.error(`\nUPGRADE CHECK FAILED at ${step.label} (exit ${result.status ?? 'signal'})`)
    process.exit(result.status ?? 1)
  }
}
console.log(`\nUPGRADE CHECK PASS (${live ? 'L0 + L1 + L2' : 'L0 + L1'})`)
