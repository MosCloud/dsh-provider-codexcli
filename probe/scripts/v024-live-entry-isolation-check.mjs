#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { TurnBudget } from './lib/live-model-selection.mjs'
let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const T = mkdtempSync(join(tmpdir(), 'v024-entry-iso-')); const source = join(T, 'source'); mkdirSync(source); writeFileSync(join(source, 'auth.json'), '{"synthetic":true}\n')
const fake = join(process.cwd(), 'probe/scripts/lib/compat-fake-cli.mjs')
function run(name, script, extraArgs, control) { const ctl = join(T, name + '.json'); const trace = join(T, name + '.trace'); writeFileSync(ctl, JSON.stringify({ fixture: 'v024-9a-fake-cli', syntheticSource: true, trace, ...control })); const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: T, UNRELATED_SECRET: 'MUST_NOT_LEAK', DSH_CODEXCLI_PROBE_SOURCE_HOME: source, CODEX_BIN: fake, V024_COMPAT_FAKE_ROOT: T, V024_9A_CONTROL: ctl }; const r = spawnSync(process.execPath, [join(process.cwd(), 'probe/scripts', script), '--live', '--authorized-by', 'fixture', '--budget-turns', ...extraArgs], { cwd: process.cwd(), encoding: 'utf8', env, timeout: 30_000 }); const records = existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []; return { ...r, records } }
const row = { id: 'm2', model: 'm2', displayName: 'Second', hidden: false, defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }
try {
  const b = run('9b', '9b-upgrade-compat-check.mjs', ['1'], {}); const invB = b.records.filter(r => r.kind === 'invoke'); check(b.status === 0 && /PASS/.test(b.stdout) && /ALL PASS/.test(b.stdout) && invB.length >= 2 && invB.every(r => r.home.startsWith(T) && r.codexHome.startsWith(T) && r.home !== source && r.codexHome !== source && !r.envKeys.includes('UNRELATED_SECRET')), '9b version and app-server children inherit whitelisted isolated HOME/CODEX_HOME only; unrelated parent secret absent', JSON.stringify(invB.map(r => ({ homeIsolated: r.home.startsWith(T), codexIsolated: r.codexHome.startsWith(T), secret: r.envKeys.includes('UNRELATED_SECRET') }))))
  const explicitModels = [
    { id: 'm1', model: 'm1', displayName: 'First', hidden: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] },
    { id: 'm2', model: 'm2', displayName: 'Second', hidden: false, defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] },
  ]
  const explicit = run('9bExplicit', '9b-upgrade-compat-check.mjs', ['1', '--model', 'm2', '--effort', 'low'], { models: explicitModels })
  const explicitTurns = explicit.records.filter(r => r.kind === 'turn-start')
  check(explicit.status === 0 && /ALL PASS/.test(explicit.stdout) && explicitTurns.length === 1 && explicitTurns[0].model === 'm2' && explicitTurns[0].effort === 'low' && /model: m2 effort: low/.test(explicit.stdout),
    '9b explicit non-first model and non-default effort reaches exactly one turn/start with actual model/effort', JSON.stringify({ status: explicit.status, turns: explicitTurns }))
  for (const [tag, args, pattern] of [
    ['missingModel', ['1', '--effort', 'low'], /requires an explicit --model/],
    ['missingEffort', ['1', '--model', 'm2'], /requires an explicit --effort/],
  ]) {
    const missing = run(`9b-${tag}`, '9b-upgrade-compat-check.mjs', args, { models: explicitModels })
    check(missing.status === 2 && missing.records.length === 0 && pattern.test(missing.stderr), `9b explicit selection with ${tag} refuses before any child/turn`, JSON.stringify({ status: missing.status, records: missing.records.length }))
  }
  for (const [tag, model, effort, pattern] of [
    ['unknownModel', 'no-such-model', 'low', /not available/],
    ['unsupportedEffort', 'm2', 'max', /not supported/],
  ]) {
    const rejected = run(`9b-${tag}`, '9b-upgrade-compat-check.mjs', ['1', '--model', model, '--effort', effort], { models: explicitModels })
    const dispatches = rejected.records.filter(r => r.kind === 'turn-start')
    check(rejected.status !== 0 && dispatches.length === 0 && pattern.test(rejected.stdout + rejected.stderr) && !/ALL PASS/.test(rejected.stdout),
      `9b explicit ${tag} is rejected before any turn/start dispatch`, JSON.stringify({ status: rejected.status, dispatches: dispatches.length, tail: (rejected.stdout + rejected.stderr).slice(-220) }))
  }
  const i = run('i7', 'i7-idle-resume-check.mjs', ['2'], { pages: [{ data: [], nextCursor: 'p1' }, { data: [row], nextCursor: null }] }); const invI = i.records.filter(r => r.kind === 'invoke'); const turnsI = i.records.filter(r => r.method === 'turn/start'); const pages = i.records.filter(r => r.method === 'model/list'); check(i.status === 0 && /ALL PASS/.test(i.stdout) && turnsI.length === 2 && pages.length === 2 && invI.every(r => r.home.startsWith(T) && r.codexHome.startsWith(T) && !r.envKeys.includes('UNRELATED_SECRET')), 'i7 isolated version+server children, empty first page then visible second page, exactly 2 model/list and 2 turn/start', JSON.stringify({ invoke: invI.length, pages: pages.length, turns: turnsI.length }))
  const b1 = run('budget1', 'i7-idle-resume-check.mjs', ['1'], {}); check(b1.status === 2 && b1.records.length === 0 && /budget-turns >= 2/.test(b1.stderr), 'i7 budget 1 is refused at preflight rc2 with zero child process invocation (updated from old rc1 evidence)')
  const b3 = run('budget3', 'i7-idle-resume-check.mjs', ['3'], {}); check(b3.status === 0 && b3.records.filter(r => r.method === 'turn/start').length === 2, 'i7 request budget 3 still dispatches at most the hard sequence cap 2')
  const budget = new TurnBudget(2); budget.consumeDispatch(); budget.consumeDispatch(); let third = false; try { budget.consumeDispatch() } catch { third = true } check(third, 'TurnBudget(2) explicitly rejects a third turn/start dispatch')
  for (const [script, tag] of [['9b-upgrade-compat-check.mjs', '9b'], ['i7-idle-resume-check.mjs', 'i7']]) for (const [kind, control] of [['nonzero', { versionFail: true }], ['malformed', { versionOutput: 'not-a-version' }]]) { const r = run(`${tag}-${kind}`, script, tag === '9b' ? ['1'] : ['2'], control); const leftovers = readdirSync(T).filter(name => name.startsWith(tag === '9b' ? 'codex-cli-9b-' : 'codex-cli-i7-')); check(r.status !== 0 && r.records.some(x => x.kind === 'invoke' && x.argv.includes('--version')) && leftovers.length === 0, `${tag} --version ${kind} failure cleans temporary isolated home/auth and leaves no temp directory behind`, JSON.stringify({ status: r.status, leftovers })) }
  { const r = spawnSync(process.execPath, [join(process.cwd(), 'probe/scripts/9b-upgrade-compat-check.mjs'), '--self-test'], { cwd: process.cwd(), encoding: 'utf8', env: { PATH: process.env.PATH, HOME: source, CODEX_HOME: source }, timeout: 30_000 }); check(r.status === 0 && /PASS  self-test: empty answer is rejected/.test(r.stdout) && /PASS  self-test: non-empty wrong answer is rejected/.test(r.stdout), '9b self-test passes with exact COMPAT_OK label and rejects non-empty wrong answer', (r.stdout + r.stderr).slice(-500)) }
  const f = run('failList', 'i7-idle-resume-check.mjs', ['2'], { failTurnsList: true }); check(f.status === 1 && f.records.filter(r => r.method === 'turn/start').length === 1 && f.records.filter(r => r.method === 'thread/start').length === 1 && /pre-dispatch gate/.test(f.stdout + f.stderr), 'i7 turns/list failure creates one thread and dispatches only first turn (no replacement thread or second turn)', JSON.stringify({ turns: f.records.filter(r => r.method === 'turn/start').length, threads: f.records.filter(r => r.method === 'thread/start').length }))
} finally { rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
