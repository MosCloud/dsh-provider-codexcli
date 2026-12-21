#!/usr/bin/env node
// Isolated 9a fake-CLI + real temporary SQLite entry matrix (no real CLI/model).
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const sleep = ms => new Promise(r => setTimeout(r, ms)); const repo = process.cwd(); const moduleUrl = pathToFileURL(join(repo, 'probe/scripts/lib/9a-filing-live-run.mjs')).href
const base = mkdtempSync(join(tmpdir(), 'v024-9a-entry-')); const binDir = join(base, 'bin'); mkdirSync(binDir); symlinkSync(process.execPath, join(binDir, 'node'))
function arm(name, control = {}) {
  const dir = join(base, name); mkdirSync(dir); const source = join(dir, 'source'); mkdirSync(source)
  writeFileSync(join(source, 'auth.json'), `{"synthetic":"${name}"}\n`); writeFileSync(join(source, 'sentinel'), `keep-${name}`)
  const controlFile = join(dir, 'control.json'); const trace = join(dir, 'trace.log'); const merged = { fixture: 'v024-9a-fake-cli', ...control, trace }; writeFileSync(controlFile, JSON.stringify(merged))
  const wrapper = join(dir, 'wrapper.mjs')
  writeFileSync(wrapper, `import { runFilingLive } from ${JSON.stringify(moduleUrl)}\ntry { const ok=await runFilingLive({ sourceHome:${JSON.stringify(source)}, authMaterial:${JSON.stringify(join(source, 'auth.json'))}, codexBin:${JSON.stringify(join(repo, 'probe/scripts/lib/9a-fake-cli.mjs'))}, tools:{sqlite3:'/usr/bin/sqlite3',zstd:'/opt/homebrew/bin/zstd'}, model:${JSON.stringify(control.model ?? 'approved-model')}, effort:${JSON.stringify(control.effort ?? 'low')}, budgetTurns:${control.budgetTurns ?? 3} }); process.exit(ok?0:1) } catch(e){ console.error('WRAPPER_ERR', e?.message??e); process.exit(1) }\n`)
  const child = spawn(process.execPath, [wrapper], { env: { PATH: `${binDir}:/usr/bin:/bin`, HOME: dir, TMPDIR: tmpdir(), V024_9A_CONTROL: controlFile }, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''; let stderr = ''; child.stdout.on('data', c => { stdout += c }); child.stderr.on('data', c => { stderr += c })
  const done = new Promise(resolve => child.on('exit', code => resolve({
    name, dir, source, code, stdout, stderr,
    trace: () => existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [],
    sentinel: existsSync(join(source, 'sentinel')) ? readFileSync(join(source, 'sentinel'), 'utf8') : null,
  })))
  return done
}
try {
  // Fake CLI boundary protection: no control / wrong isolated CODEX_HOME refuses before any SQLite open/write.
  { const badHome = join(base, 'unapproved'); mkdirSync(badHome); const fake = join(repo, 'probe/scripts/lib/9a-fake-cli.mjs')
    const noControl = spawnSync(process.execPath, [fake, '--help'], { env: { PATH: `${binDir}:/usr/bin:/bin`, HOME: base, CODEX_HOME: badHome }, encoding: 'utf8' })
    const ctrl = join(base, 'badcontrol.json'); writeFileSync(ctrl, JSON.stringify({ fixture: 'wrong' }))
    const wrongControl = spawnSync(process.execPath, [fake, '--help'], { env: { PATH: `${binDir}:/usr/bin:/bin`, HOME: base, CODEX_HOME: badHome, V024_9A_CONTROL: ctrl }, encoding: 'utf8' })
    const wrongHomeCtrl = join(base, 'wronghome.json'); writeFileSync(wrongHomeCtrl, JSON.stringify({ fixture: 'v024-9a-fake-cli' }))
    const wrongHome = spawnSync(process.execPath, [fake, '--version'], { env: { PATH: `${binDir}:/usr/bin:/bin`, HOME: base, CODEX_HOME: badHome, V024_9A_CONTROL: wrongHomeCtrl }, encoding: 'utf8' })
    check(noControl.status === 2 && wrongControl.status === 2 && wrongHome.status === 2 && !existsSync(join(badHome, 'state_5.sqlite')) && /refused/.test(noControl.stderr + wrongControl.stderr + wrongHome.stderr), 'fake CLI refuses missing/wrong control or unapproved CODEX_HOME before any SQLite write', JSON.stringify({ rc: [noControl.status, wrongControl.status, wrongHome.status], db: existsSync(join(badHome, 'state_5.sqlite')) }))
  }
  const approvedRow = { id: 'approved-model', model: 'approved-model', displayName: 'Approved', hidden: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }
  const normal = await arm('normal', { pages: [{ data: [], nextCursor: 'p1' }, { data: [approvedRow], nextCursor: null }] })
  let rows = normal.trace(); const turnRows = rows.filter(r => r.kind === 'turn-start'); const threadRows = rows.filter(r => r.kind === 'thread-start')
  check(normal.code === 0 && /ALL PASS/.test(normal.stdout) && threadRows.length === 3 && turnRows.length === 3 && new Set(threadRows.map(r => r.threadId)).size === 3, 'normal three-turn fake CLI/SQLite: exit 0, ALL PASS, exactly 3 distinct thread starts and 3 turn/start dispatches', JSON.stringify({ code: normal.code, threads: threadRows.map(r => r.threadId), turns: turnRows.length, stderr: normal.stderr.trim().slice(0, 200) }))
  check(normal.trace().every(r => r.home?.includes('/v024-9a-filing-') && r.home?.endsWith('/home') && r.codexHome?.endsWith('/codex-home')) && normal.sentinel === 'keep-normal', 'all three fake instances record isolated HOME/CODEX_HOME paths; source sentinel untouched')
  const metas = rows.filter(r => r.kind === 'initialize-meta'); const thRows = rows.filter(r => r.kind === 'thread-start')
  const pids = [...new Set(thRows.map(r => r.pid))]
  const selectionFirst = pids.every(pid => { const seq = rows.filter(r => r.pid === pid); const firstThread = seq.findIndex(r => r.kind === 'thread-start'); const firstTurn = seq.findIndex(r => r.kind === 'turn-start'); const modelPages = seq.map((r, i) => r.method === 'model/list' ? i : -1).filter(i => i >= 0); return firstThread > 0 && firstTurn > firstThread && modelPages.some(i => i < firstThread) })
  const metadataOk = metas.length >= pids.length && pids.every(pid => metas.some(r => r.pid === pid && r.clientVersion === '0.179.0')) && thRows.every(r => r.model === 'approved-model') && turnRows.every(r => r.model === 'approved-model' && r.effort === 'low')
  const expectedHash = createHash('sha256').update('{"synthetic":"normal"}\n').digest('hex'); const iso = rows.filter(r => r.kind === 'isolated-auth')
  check(selectionFirst && metadataOk && iso.length === pids.length && iso.every(r => r.authHash === expectedHash), 'each instance completed catalogue selection before thread/turn; initialize version, thread/turn model and effort exact; isolated auth copy hash matches approved source without printing content', JSON.stringify({ pids, metas, iso: iso.map(r => r.authHash), expectedHash }))
  // Incomplete/hidden selection: zero thread/start and zero turn/start.
  for (const [label, control] of [
    ['hidden', { models: [{ id: 'approved-model', model: 'approved-model', displayName: 'Approved', hidden: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }] }],
    ['incomplete page', { pages: [{ data: [{ id: 'approved-model', model: 'approved-model', displayName: 'Approved', hidden: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }], nextCursor: 'p1' }, { data: [], nextCursor: 'p2' }] }],
    ['effort mismatch', { models: [{ id: 'approved-model', model: 'approved-model', displayName: 'Approved', hidden: false, defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }] }],
  ]) { const r = await arm('neg-' + label.replace(/ /g, '-'), control); const t = r.trace(); check(r.code === 1 && /selection|not available|hidden|effort|incomplete|cursor|conflicting|malformed/i.test(r.stderr) && t.filter(x => x.kind === 'thread-start' || x.kind === 'turn-start').length === 0, `selection negative (${label}): exit 1 with zero thread/start and zero turn/start`, JSON.stringify({ code: r.code, err: r.stderr.trim().slice(0, 220), dispatch: t.filter(x => x.kind === 'turn-start' || x.kind === 'thread-start').length })) }
  // First turn RPC failure: immediate exit 1 and no second dispatch.
  { const r = await arm('turn-fail', { failTurn: true }); const turns = r.trace().filter(x => x.kind === 'turn-start').length; check(r.code === 1 && turns === 1 && /injected turn failure/i.test(r.stdout + r.stderr), 'first turn RPC failure hits injected error, stops immediately with exactly one turn/start dispatch', JSON.stringify({ code: r.code, turns, err: r.stderr.trim().slice(0, 220) })) }
  // Over-budget third turn/start is refused before transport; actual fake-CLI turn/start trace stays at budget.
  { const r = await arm('over-budget', { budgetTurns: 2 }); const turns = r.trace().filter(x => x.kind === 'turn-start').length; check(r.code === 1 && turns === 2 && /turn budget exhausted \(2\/2 real turn\/start dispatches\)/.test(r.stdout + r.stderr), 'third turn/start over budget is refused pre-dispatch with actual fake-CLI turn/start count unchanged at 2', JSON.stringify({ code: r.code, turns, err: (r.stdout + r.stderr).trim().slice(-260) })) }
  // DB identity mismatch on first turn: assertion throws before second turn.
  { const r = await arm('db-mismatch', { mismatchDb: true }); const turns = r.trace().filter(x => x.kind === 'turn-start').length; check(r.code === 1 && turns === 1 && /one thread reached|FAIL/.test(r.stdout + r.stderr), 'first-turn DB identity mismatch fails immediately, exactly one dispatch, never enters turn two', JSON.stringify({ code: r.code, turns, out: (r.stdout + r.stderr).trim().slice(-220) })) }
  // Shared runner request wrapper: fourth real-path turn/start is refused before transport (raw request calls stay 3).
  { const { TurnBudget, guardTurnRequests } = await import('./lib/live-model-selection.mjs'); const b = new TurnBudget(3); let rawCalls = 0; let nonTurn = 0; const fakeServer = { async request(method) { if (method === 'turn/start') rawCalls += 1; else nonTurn += 1; return {} } }; guardTurnRequests(fakeServer, b); for (let i = 0; i < 3; i += 1) await fakeServer.request('turn/start', {}); await fakeServer.request('model/list', {}); let fourth = 'allowed'; try { await fakeServer.request('turn/start', {}) } catch (e) { fourth = e.message }; check(/exhausted/.test(fourth) && b.dispatched === 3 && rawCalls === 3 && nonTurn === 1, 'shared runner request guard refuses fourth turn/start before transport with count/raw calls unchanged', JSON.stringify({ fourth, dispatched: b.dispatched, rawCalls, nonTurn })) }
  // A/B concurrent isolated subprocesses: no source/home/root crosstalk; both complete; sentinels stay.
  const beforeRoots = new Set(readdirSync(tmpdir()).filter(n => n.startsWith('v024-9a-filing-')))
  const [a, b] = await Promise.all([arm('conc-A', { trace: undefined }), arm('conc-B', { trace: undefined })])
  const roots = readdirSync(tmpdir()).filter(n => n.startsWith('v024-9a-filing-') && !beforeRoots.has(n))
  const ra = a.trace(); const rb = b.trace(); const ha = new Set(ra.map(x => x.codexHome)); const hb = new Set(rb.map(x => x.codexHome))
  const hashOf = name => createHash('sha256').update(`{"synthetic":"${name}"}\n`).digest('hex')
  const sourceOk = (rows2, name) => rows2.filter(r => r.kind === 'isolated-auth').length >= 1 && rows2.filter(r => r.kind === 'isolated-auth').every(r => r.authHash === hashOf(name))
  const metaOk = (rows2, name) => rows2.filter(r => r.kind === 'thread-start').every(r => r.model === 'approved-model') && rows2.filter(r => r.kind === 'turn-start').every(r => r.model === 'approved-model' && r.effort === 'low') && rows2.filter(r => r.kind === 'initialize-meta').length >= 1
  check(a.code === 0 && b.code === 0 && /ALL PASS/.test(a.stdout) && /ALL PASS/.test(b.stdout) && ha.size === 1 && hb.size === 1 && [...ha][0] !== [...hb][0] && ![...ha].some(h => hb.has(h)) && roots.length === 0 && a.sentinel === 'keep-conc-A' && b.sentinel === 'keep-conc-B' && sourceOk(ra, 'conc-A') && sourceOk(rb, 'conc-B') && metaOk(ra) && metaOk(rb), 'concurrent A/B subprocess batches receive their own distinct synthetic auth copies and exact model/effort metadata, disjoint homes/sources, clean own roots, sentinels intact', JSON.stringify({ a: a.code, b: b.code, ha: [...ha], hb: [...hb], roots, hashA: hashOf('conc-A'), hashB: hashOf('conc-B') }))
} finally { rmSync(base, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
