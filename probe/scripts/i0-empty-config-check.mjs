#!/usr/bin/env node
// What executable does a blank `codexBin` setting resolve to?
//
// The old probe grepped client.js and index.ts for source shapes; that could stay
// green with dead code or a comment. The client save path is exercised in
// d0-client-render-smoke, and the settings-live probe starts a real child with a
// whitespace-only configured binary. This checks the compiled resolver itself for
// missing, empty, whitespace, and real paths.
//
// Run: node probe/scripts/i0-empty-config-check.mjs
import { resolveCodexBin } from '../../lib/index.js'

let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}

check(resolveCodexBin(undefined) === 'codex', 'an unset binary uses codex from PATH',
  resolveCodexBin(undefined))
check(resolveCodexBin('') === 'codex', 'an empty binary uses codex from PATH', resolveCodexBin(''))
check(resolveCodexBin('   \t') === 'codex', 'a whitespace-only binary uses codex from PATH',
  JSON.stringify(resolveCodexBin('   \t')))
check(resolveCodexBin('  /opt/bin/codex  ') === '/opt/bin/codex',
  'a real configured path is trimmed, not treated as blank', resolveCodexBin('  /opt/bin/codex  '))

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
