#!/usr/bin/env node
// Keep the upgrade tooling runnable without invoking a model. This catches the
// rot that previously left 9b with a misplaced shebang and stale adapter setup:
// help paths must import successfully and 9b's no-inference self-test must pass.
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const commands = [
  ['smoke syntax', ['--check', 'probe/scripts/b0-smoke-m0.mjs']],
  ['audit help', ['scripts/codex-upgrade-audit.mjs', '--help']],
  ['upgrade check help', ['scripts/codex-upgrade-check.mjs', '--help']],
  ['idle-resume probe help', ['probe/scripts/i7-idle-resume-check.mjs', '--help']],
  ['9b self-test', ['probe/scripts/9b-upgrade-compat-check.mjs', '--self-test']],
]
let failed = 0
for (const [label, args] of commands) {
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', env: process.env })
  const ok = result.status === 0
  console.log(`${ok ? 'PASS' : 'FAIL'}  upgrade tool ${label}`)
  if (!ok) {
    failed += 1
    if (result.error !== undefined) console.log(`  ${result.error.message}`)
    for (const line of `${result.stdout ?? ''}${result.stderr ?? ''}`.trim().split('\n').slice(-30)) {
      if (line !== '') console.log(`  ${line}`)
    }
  }
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
