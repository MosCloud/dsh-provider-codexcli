#!/usr/bin/env node
// Does a successfully completed managed turn actually land in the configured S?
//
// Real CLI / model turns remain explicitly BLOCKED at this production entry until
// the shared U3c model-selection gate is wired (Step 29). Direct invocation never
// imports lib or touches user state; isolated fake-process tests call the exported
// implementation in ./lib/9a-filing-live-run.mjs with synthetic approved sources.
import { preflightLiveStart, PreflightError } from './lib/live-probe-contract.mjs'

const USAGE = `Usage:
  node probe/scripts/9a-thread-filing-check.mjs --help
  node probe/scripts/9a-thread-filing-check.mjs --live --authorized-by <id> --budget-turns 3 --model <approved-model> --effort <approved-effort>
    (BLOCKED pending shared U3c selection gate; preflight is fail-closed and no CLI is started)`

const args = process.argv.slice(2)
if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) { console.log(USAGE); process.exit(0) }
let preflight
try { preflight = preflightLiveStart(args, { allowModel: true, tools: ['sqlite3', 'zstd'], requireAuth: true }) } catch (error) {
  if (error instanceof PreflightError) { console.error(`preflight refused: ${error.message}`); process.exit(2) }
  throw error
}
if (preflight.help === true) { console.log(USAGE); process.exit(0) }
if (preflight.budgetTurns < 3) { console.error('preflight refused: 9a --live requires --budget-turns 3 or more (three real turns)'); process.exit(2) }
console.error('9a live execution is BLOCKED until the shared U3c selection gate is wired (Step 29); preflight passed, no root or CLI was created.')
process.exit(2)
