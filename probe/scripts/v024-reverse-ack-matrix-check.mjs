#!/usr/bin/env node
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CodexAppServer } from '../../lib/appserver.js'
import { ModelCatalog } from '../../lib/catalog.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const sleep = ms => new Promise(r => setTimeout(r, ms)); const fake = join(process.cwd(), 'probe/scripts/lib/reverse-cross-fake-cli.mjs'); const T = mkdtempSync(join(tmpdir(), 'v024-cross-')); const releaseB = join(T, 'release-b')
async function make(mode, id) {
  const log = join(T, `${mode}.log`); process.env.V024_CROSS_MODE = mode; process.env.V024_CROSS_LOG = log; process.env.V024_CROSS_RELEASE_B = releaseB; try { rmSync(releaseB, { force: true }) } catch {}; const isolated = []
  const server = new CodexAppServer({ bin: fake, cwd: T, clientVersion: '0.179.0', logger: { debug() {}, warn() {} }, isolationTimings: { drainGraceMs: 80, hardLimitMs: 700 }, onIsolated: r => isolated.push(r) })
  const catalog = new ModelCatalog(() => ({ instanceId: id, configuredBin: fake, sourceEpoch: 1, server, routes: [{ provider: 'codex-cli-work', mode: 'chat' }] }), () => 60_000, { sharedBudgetMs: () => 1500, defaultWaitMs: () => 500 })
  const runtime = { cwd: () => T, idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => ['approved-model'], ensureServer: async () => server, serverStopNotice: () => undefined, sessionRole: () => 'ordinary', sessionSurface: () => ({ mode: 'read-only', cwd: T }) }
  const adapter = new CodexChatAdapter({ provider: 'codex-cli-work', displayName: 'chat', serviceTier: 'default', mode: 'chat' }, () => server, catalog, runtime, 180, { warn() {}, debug() {} })
  await server.start(); const rows = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
  return { server, adapter, rows, isolated, log }
}
const collect = async (adapter, sessionId) => { let finish, error, text = ''; let finishCount = 0; try { for await (const chunk of adapter.stream({ model: 'approved-model', sessionId, messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] })) { if (chunk.type === 'text-delta') text += chunk.text; if (chunk.type === 'finish') { finishCount += 1; finish = chunk.reason?.kind } } } catch (e) { error = e?.code ?? e?.message } return { finish, finishCount, error, text } }
try {
  // Arm 1: reverse request BEFORE turn/start ACK; client declines, fake continues to successful terminal.
  { const m = await make('beforeAckSuccess', 'arm1'); const r = await collect(m.adapter, 's-before'); const rows = m.rows(); const rr = rows.filter(x => x.kind === 'reverse-response'); const binding = m.adapter.exportBindings()['s-before']
    check(r.error === undefined && r.finish === 'stop' && r.finishCount === 1 && r.text === 'PONG' && rows.filter(x => x.kind === 'turn-start').length === 1 && rr.length === 1 && rr[0].id === 900 && rr[0].result?.decision === 'decline' && rows.some(x => x.kind === 'continue-after-reverse' && x.hasResult === true) && binding !== undefined && rows.filter(x => x.kind === 'turn-start').length === 1,
      'before-ACK reverse request answered once with valid decline, then turn succeeds once and commits binding', JSON.stringify({ r, rr, binding })); await m.server.stop() }
  // Arm 2: reverse request AFTER turn/start ACK, then child reports failed terminal.
  { const m = await make('afterAckFailed', 'arm2'); const r = await collect(m.adapter, 's-failed'); const rows = m.rows(); const rr = rows.filter(x => x.kind === 'reverse-response'); const bindings = m.adapter.exportBindings()
    check(r.error !== undefined && r.finish !== 'stop' && r.finishCount <= 1 && r.text === '' && rows.filter(x => x.kind === 'turn-start').length === 1 && rr.length === 1 && rr[0].id === 901 && rr[0].result?.decision === 'decline' && rows.some(x => x.kind === 'continue-after-reverse' && x.hasError === false) && bindings['s-failed'] === undefined,
      'after-ACK reverse request answered once, failed child terminal yields one failure and no committed binding', JSON.stringify({ r, rr, bindings })); await m.server.stop() }
  // Arm 3: pre-ACK reverse + silent A. B is acknowledged by distinct t2 and remains in progress until A isolation is observed.
  { const m = await make('beforeAckSilent', 'arm3'); const aP = collect(m.adapter, 's-silent-a'); for (let i = 0; i < 100 && !m.rows().some(x => x.kind === 'reverse-request' && x.id === 902); i += 1) await sleep(5); const bP = collect(m.adapter, 's-silent-b'); for (let i = 0; i < 100 && !m.rows().some(x => x.kind === 'b-acked'); i += 1) await sleep(5)
    const a = await aP; const atIsolation = m.rows(); const bWasPending = atIsolation.some(x => x.kind === 'b-acked') && !atIsolation.some(x => x.kind === 'b-complete') && m.isolated.some(r => /acknowledgement timed out/.test(r)); writeFileSync(releaseB, 'go'); const b = await bP; await sleep(30); const rows = m.rows(); const rr = rows.filter(x => x.kind === 'reverse-response'); const bindings = m.adapter.exportBindings(); const threads = rows.filter(x => x.kind === 'thread-start').map(x => x.threadId)
    check(a.error === 'TIMEOUT' && a.finish !== 'stop' && a.finishCount <= 1 && b.error === undefined && b.finish === 'stop' && b.finishCount === 1 && b.text === 'PONG' && threads.length === 2 && threads[0] !== threads[1] && atIsolation.some(x => x.kind === 'turn-start' && x.threadId === threads[1]) && bWasPending && rows.filter(x => x.kind === 'turn-start').length === 2 && rr.length === 1 && rr[0].id === 902 && rr[0].result?.decision === 'decline' && bindings['s-silent-a'] === undefined && bindings['s-silent-b'] !== undefined && bindings['s-silent-b'].threadId === threads[1] && m.server.running === true,
      'silent pre-ACK reverse arm: A TIMEOUT isolates; B (distinct thread) was ACKed and still pending at isolation, then released completes normally/commits; A no binding; 2 turns, one reverse response', JSON.stringify({ a, b, threads, atIsolation: atIsolation.map(x => x.kind + ':' + (x.threadId ?? x.id ?? '')), rr, isolated: m.isolated, bindings, running: m.server.running })); await m.server.stop() }
  // Arm 4: reverse request AFTER ACK, then peer EOF. One failed terminal + one stop notice, no binding.
  { const m = await make('afterAckEOF', 'arm4'); let notices = 0; const off = m.server.onNotification((method, params) => { if (method === 'transport/closed') notices += 1 }); const r = await collect(m.adapter, 's-eof'); await off(); const rows = m.rows(); const rr = rows.filter(x => x.kind === 'reverse-response'); const bindings = m.adapter.exportBindings()
    check(r.error !== undefined && r.finish !== 'stop' && r.finishCount <= 1 && r.text === '' && rows.filter(x => x.kind === 'turn-start').length === 1 && rr.length === 1 && rr[0].id === 903 && rr[0].result?.decision === 'decline' && rows.some(x => x.kind === 'eof-after-reverse') && notices === 1 && bindings['s-eof'] === undefined,
      'after-ACK reverse request then EOF yields one failure, exactly one transport-closed notice, no committed binding', JSON.stringify({ r, rr, notices, bindings, rows: rows.map(x => x.kind) })); await m.server.stop() }
} finally { rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
