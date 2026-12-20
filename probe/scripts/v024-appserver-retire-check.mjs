#!/usr/bin/env node
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CodexAppServer } from '../../lib/appserver.js'
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const T = mkdtempSync(join(tmpdir(), 'v024-retire-'))
const bin = join(T, 'fake-app-server.mjs')
writeFileSync(bin, `#!/usr/bin/env node
import readline from 'node:readline'
const mode = process.env.FAKE_MODE
let listN = 0
const held = []
if (mode === 'ignore-term') { process.on('SIGTERM', () => {}); setInterval(() => {}, 1000) }
const send = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', line => {
  let m; try { m = JSON.parse(line) } catch { return }
  if (m.id === undefined) return
  if (mode === 'all-read-hang' && ['model/list', 'thread/list', 'thread/turns/list', 'threadSection/list'].includes(m.method)) { if (m.params?.release !== true) return; send({ id: m.id, result: { data: [] } }); return }
  if (mode === 'write-hang') { if (m.method === 'review/stall' || m.method === 'turn/start') { held.push(m.id); return } if (m.method === 'release') { for (const hid of held.splice(0)) send({ id: hid, result: { ok: true } }); send({ id: m.id, result: { ok: true } }); return } }
  if (m.method === 'model/list' && mode === 'list-hang-first') { if (m.params?.fresh !== true) return; send({ id: m.id, result: { data: [{ id: 'x' }] } }); return }
  if (m.method === 'initialize') { if (mode === 'eof-on-init') { process.stdout.end(); setInterval(() => {}, 1000); return } send({ id: m.id, result: { userAgent: 'fake/1' } }); return }
  if (mode === 'eof-inflight') { process.stdout.end(); setInterval(() => {}, 1000); return }
  if (mode === 'exit-on-request') { process.exit(0) }
  if (mode === 'exit-after-response') { send({ id: m.id, result: { ok: true } }); process.exit(0); return }
  if (mode === 'hang' || mode === 'ignore-term') return
  send({ id: m.id, result: { ok: true } })
})
`)
chmodSync(bin, 0o755)
const mk = mode => { process.env.FAKE_MODE = mode; return new CodexAppServer({ bin, cwd: T, logger: { warn() {}, debug() {} }, clientVersion: 'probe' }) }
try {
  {
    const srv = mk('eof-inflight'); await srv.start()
    check(srv.running && srv.accepting, 'fake app-server starts and accepts')
    let closedNotices = 0; srv.onNotification(method => { if (method === 'transport/closed') closedNotices += 1 })
    const controller = new AbortController(); const pending = srv.request('model/list', {}, controller.signal, 5000).then(() => 'resolved', e => e?.code ?? e?.message)
    const outcome = await Promise.race([pending, new Promise(r => setTimeout(() => r('waiting'), 500))])
    check(outcome !== 'waiting' && outcome !== 'resolved' && srv.running === false && srv.accepting === false && srv.processTerminated === false, 'stdout EOF ends in-flight request quickly, stops accepting, child process still alive', JSON.stringify({ outcome, running: srv.running, accepting: srv.accepting, terminated: srv.processTerminated }))
    await srv.stop(); await new Promise(r => setTimeout(r, 40)); check(srv.processTerminated === true && closedNotices === 1, 'stop after EOF confirms child termination and closure notice exactly once', JSON.stringify({ closedNotices, terminated: srv.processTerminated }))
  }
  {
    const srv = mk('exit-after-response'); await srv.start()
    const outcome = await srv.request('model/list', {}, undefined, 1500).then(v => v, e => ({ error: e?.code ?? e?.message }))
    await new Promise(r => setTimeout(r, 80))
    check(outcome?.ok === true && srv.processTerminated === true && srv.accepting === false, 'final complete response frame followed immediately by exit is still delivered', JSON.stringify({ outcome, terminated: srv.processTerminated }))
    await srv.stop()
  }
  {
    const srv = mk('eof-on-init')
    const outcome = await Promise.race([srv.start().then(() => 'resolved', e => e?.code ?? e?.message), new Promise(r => setTimeout(() => r('waiting'), 600))])
    check(outcome !== 'waiting' && outcome !== 'resolved' && !srv.running && !srv.accepting, 'EOF during initialize fails start promptly and never marks alive', JSON.stringify({ outcome, running: srv.running, accepting: srv.accepting }))
    await srv.stop()
  }
  {
    const srv = new CodexAppServer({ bin: join(T, 'missing-bin.mjs'), cwd: T, logger: { warn() {}, debug() {} }, clientVersion: 'probe' })
    const outcome = await Promise.race([srv.start().then(() => 'resolved', e => e?.code ?? e?.message), new Promise(r => setTimeout(() => r('waiting'), 800))])
    check(outcome === 'INVALID_CONFIG' && !srv.running && !srv.accepting, 'missing binary reports INVALID_CONFIG and leaves server non-running', JSON.stringify({ outcome }))
  }
  {
    process.env.FAKE_MODE = 'ignore-term'
    const srv = new CodexAppServer({ bin, cwd: T, logger: { warn() {}, debug() {} }, clientVersion: 'probe', stopTimings: { termMs: 40, killMs: 120, waitMs: 20 } })
    await srv.start()
    const started = Date.now(); const stopped = await srv.stop(); const elapsed = Date.now() - started
    const termAtReturn = srv.processTerminated
    const finalized = await Promise.race([srv.waitForTermination().then(() => true), new Promise(r => setTimeout(() => r(false), 500))])
    check(elapsed < 100 && termAtReturn === false && finalized === true && srv.processTerminated === true, 'stop wait limit returns while child still alive without false termination; real exit confirms later', JSON.stringify({ elapsed, termAtReturn, finalized }))
  }
  {
    const srv = mk('exit-on-request'); await srv.start()
    let notices = 0; srv.onNotification(method => { if (method === 'transport/closed') notices += 1 })
    const outcome = await srv.request('model/list', {}, undefined, 1000).then(() => 'resolved', e => e?.code ?? e?.message)
    await new Promise(r => setTimeout(r, 60))
    check(outcome !== 'resolved' && srv.processTerminated === true && !srv.accepting && !srv.running && notices === 1, 'child exit without response confirms terminated and announces closure once', JSON.stringify({ outcome, notices, terminated: srv.processTerminated }))
    await srv.stop()
  }
  {
    process.env.FAKE_MODE = 'ignore-term'
    const srv = new CodexAppServer({ bin, cwd: T, logger: { warn() {}, debug() {} }, clientVersion: 'probe', stopTimings: { termMs: 40, killMs: 120, waitMs: 20 } })
    await srv.start(); let inner
    srv.onNotification(method => { if (method === 'transport/closed') inner = srv.stop() })
    const outer = srv.stop(); await outer
    check(inner === outer, 'stop reentered from synchronous closure callback returns same shared promise', JSON.stringify({ same: inner === outer }))
    await srv.waitForTermination()
  }
  {
    process.env.FAKE_MODE = 'ignore-term'
    const srv = new CodexAppServer({ bin, cwd: T, logger: { warn() {}, debug() {} }, clientVersion: 'probe', stopTimings: { termMs: 40, killMs: 120, waitMs: 20 } })
    await srv.start()
    const detached = srv.requestDetached('model/list', {})
    await srv.stop()
    const resolvedAtReturn = await Promise.race([detached.serverTerminated.then(() => true), new Promise(r => setTimeout(() => r(false), 30))])
    const terminatedAtReturn = srv.processTerminated
    const resolvedAfterExit = await Promise.race([detached.serverTerminated.then(() => true), new Promise(r => setTimeout(() => r(false), 500))])
    check(detached.state === 'sent' && resolvedAtReturn === false && terminatedAtReturn === false && resolvedAfterExit === true && srv.processTerminated === true,
      'detached write fence stays pending when bounded stop returns before real exit, then resolves only after exit', JSON.stringify({ state: detached.state, resolvedAtReturn, terminatedAtReturn, resolvedAfterExit }))
  }
  {
    process.env.FAKE_MODE = 'hang'; const isoEvents = []
    const srv = new CodexAppServer({ bin, cwd: T, logger: { warn() {}, debug() {} }, clientVersion: 'probe', stopTimings: { termMs: 50, killMs: 100, waitMs: 40 }, isolationTimings: { drainGraceMs: 30, hardLimitMs: 500 }, onIsolated: reason => isoEvents.push(reason) })
    await srv.start(); const releaseB = srv.tryAcquireExecution(); const releaseCleanup = srv.retainLateCleanup()
    check(releaseB !== undefined && srv.accepting, 'instance admits an execution lease before isolation')
    srv.isolate('turn/start acknowledgement timed out'); srv.isolate('duplicate isolation reason')
    check(isoEvents.length === 1 && isoEvents[0] === 'turn/start acknowledgement timed out', 'onIsolated fires synchronously exactly once on first isolation')
    check(!srv.accepting && srv.running && srv.tryAcquireExecution() === undefined, 'isolate closes admission but keeps admitted instance communicable')
    await new Promise(r => setTimeout(r, 50))
    check(srv.running && !srv.processTerminated, 'drain grace expiry does not kill process while admitted lease remains')
    releaseB?.(); await new Promise(r => setTimeout(r, 40))
    check(srv.running && !srv.processTerminated, 'pending late correlation cleanup keeps isolated instance alive after last lease release')
    releaseCleanup(); await Promise.race([srv.waitForTermination(), new Promise(r => setTimeout(r, 400))])
    check(srv.processTerminated === true && srv.running === false, 'releasing last cleanup record recycles isolated instance')
  }
  {
    process.env.FAKE_MODE = 'hang'
    const srv = new CodexAppServer({ bin, cwd: T, logger: { warn() {}, debug() {} }, clientVersion: 'probe', stopTimings: { termMs: 20, killMs: 40, waitMs: 80 }, isolationTimings: { drainGraceMs: 20, hardLimitMs: 50 } })
    await srv.start(); const releaseB = srv.tryAcquireExecution(); srv.retainLateCleanup(); srv.isolate('timed out')
    await new Promise(r => setTimeout(r, 150))
    check(srv.processTerminated === true && srv.running === false, 'non-renewable hard limit force-recycles isolated instance even with admitted lease remaining', JSON.stringify({ terminated: srv.processTerminated, running: srv.running }))
    check(String(srv.closureNotice ?? '').includes('isolation limit') && String(srv.closureNotice ?? '').includes('check for changes before retrying'), 'hard-limit recycle exposes explicit shared-process isolation failure reason', String(srv.closureNotice))
    releaseB?.()
  }
  {
    process.env.FAKE_MODE = 'hang'
    const srv = new CodexAppServer({ bin, cwd: T, logger: { warn() {}, debug() {} }, clientVersion: 'probe', stopTimings: { termMs: 20, killMs: 40, waitMs: 60 }, isolationTimings: { drainGraceMs: 20, hardLimitMs: 50 } })
    await srv.start(); const releaseB = srv.tryAcquireExecution(); srv.isolate('first timeout')
    await new Promise(r => setTimeout(r, 85)); const aliveAfterHard = srv.running
    srv.retainLateCleanup()
    await new Promise(r => setTimeout(r, 30))
    check(aliveAfterHard && srv.closureNotice?.includes('isolation limit'), 'newly registered unresolved cleanup after hard deadline immediately triggers controlled hard recycle')
    await new Promise(r => setTimeout(r, 120))
    check(srv.processTerminated === true && srv.closureNotice?.includes('isolation limit'), 'late cleanup hard recycle completes with explicit isolation-limit reason', JSON.stringify({ terminated: srv.processTerminated, reason: srv.closureNotice }))
    releaseB?.()
  }
  {
    const srv = mk('list-hang-first'); await srv.start()
    const errors = []
    for (let i = 0; i < 5; i += 1) {
      const outcome = await Promise.race([srv.request('model/list', {}, undefined, 20).then(() => 'resolved', e => e?.code ?? e?.message), new Promise(r => setTimeout(() => r('waiting'), 200))])
      errors.push(outcome)
      const pendingNow = srv.transport?.pending?.size ?? -1
      if (pendingNow !== 0) errors.push(`pending=${pendingNow}`)
    }
    const fresh = await srv.request('model/list', { fresh: true }, undefined, 500).then(v => v?.data?.[0]?.id, e => e?.code ?? e?.message)
    check(errors.every(x => x === 'TIMEOUT') && fresh === 'x' && srv.running, 'five short model/list timeouts each return with SDK pending=0 and leave server usable for a fresh correlated read', JSON.stringify({ errors, fresh }))
    const ac = new AbortController(); ac.abort()
    const pre = await srv.request('model/list', {}, ac.signal, 500).then(() => 'resolved', e => e?.code ?? e?.message)
    check(pre === 'ABORTED', 'pre-aborted allowlisted read reports ABORTED without sending', String(pre))
    await srv.stop()
  }
  {
    const srv = mk('all-read-hang'); await srv.start()
    const reads = ['model/list', 'thread/list', 'thread/turns/list', 'threadSection/list']
    const outcomes = []
    for (const method of reads) {
      const outcome = await srv.request(method, {}, undefined, 20).then(() => 'resolved', e => e?.code ?? e?.message)
      outcomes.push({ method, outcome, pending: srv.transport?.pending?.size ?? -1 })
      const fresh = await srv.request(method, { release: true }, undefined, 400).then(v => JSON.stringify(v), e => e?.code ?? e?.message)
      outcomes[outcomes.length - 1].fresh = fresh
    }
    check(outcomes.every(x => x.outcome === 'TIMEOUT' && x.pending === 0 && x.fresh === '{"data":[]}'), 'all four allowlisted reads timeout with SDK pending=0 and a fresh correlated call succeeds', JSON.stringify(outcomes))
    await srv.stop()
  }
  {
    const srv = mk('write-hang'); await srv.start()
    const w1 = await srv.request('review/stall', {}, undefined, 20).then(() => 'resolved', e => e?.code ?? e?.message)
    const p1 = srv.transport?.pending?.size ?? -1
    const w2 = await srv.request('turn/start', {}, undefined, 20).then(() => 'resolved', e => e?.code ?? e?.message)
    const p2 = srv.transport?.pending?.size ?? -1
    await srv.request('release', {}, undefined, 400).catch(() => {})
    await new Promise(r => setTimeout(r, 30))
    const pAfter = srv.transport?.pending?.size ?? -1
    check(w1 === 'TIMEOUT' && w2 === 'TIMEOUT' && p1 === 1 && p2 === 2 && pAfter === 0,
      'unknown method and turn/start are not abandoned by local timeout; late responses drain pending to baseline', JSON.stringify({ w1, w2, p1, p2, pAfter }))
    await srv.stop()
  }
  {
    const srv = mk('write-hang'); await srv.start()
    const detached = srv.requestDetached('turn/start', {})
    const pendingBefore = srv.transport?.pending?.size ?? -1
    const waitersBefore = srv.terminatedWaiters?.size ?? -1
    let abandoned = typeof detached.abandon === 'function'
    if (detached.state === 'sent') {
      detached.abandon(); detached.abandon()
    } else abandoned = false
    const outcome = await Promise.race([
      detached.state === 'sent' ? detached.terminal : Promise.resolve({ kind: 'not_sent' }),
      new Promise(r => setTimeout(() => r({ kind: 'timeout' }), 200)),
    ])
    const pendingAfter = srv.transport?.pending?.size ?? -1
    const waitersAfter = srv.terminatedWaiters?.size ?? -1
    check(abandoned && pendingBefore === 1 && waitersBefore === 1 && outcome.kind === 'transport_error'
      && pendingAfter === 0 && waitersAfter === 0 && srv.running === true,
    'detached abandon is idempotent, aborts the pending transport waiter and cancels termination observation without killing the server',
    JSON.stringify({ state: detached.state, pendingBefore, pendingAfter, waitersBefore, waitersAfter, outcome: outcome.kind, running: srv.running }))
    const released = await srv.request('release', {}, undefined, 500).then(v => v?.ok, e => e?.code ?? e?.message)
    check(released === true && (srv.transport?.pending?.size ?? -1) === 0, 'late response after detached abandon is ignored and server remains usable', JSON.stringify({ released, pending: srv.transport?.pending?.size }))
    await srv.stop()
  }
  {
    const srv = mk('write-hang'); await srv.start()
    const ac = new AbortController(); ac.abort()
    const detached = srv.requestDetached('turn/start', {}, ac.signal)
    const outcome = detached.state === 'sent'
      ? await Promise.race([detached.terminal, new Promise(r => setTimeout(() => r({ kind: 'timeout' }), 200))])
      : { kind: 'not_sent' }
    const pending = srv.transport?.pending?.size ?? -1
    if (detached.state === 'sent') detached.abandon()
    check(outcome.kind === 'transport_error' && pending === 0, 'pre-aborted external signal still rejects detached request without pending leak', JSON.stringify({ outcome: outcome.kind, pending }))
    await srv.stop()
  }
  {
    const quoted = { bin, cwd: T, logger: { warn() {}, debug() {} }, clientVersion: 'probe' }
    const custom = new CodexAppServer({ ...quoted, isolationTimings: { hardLimitMs: 1234 } })
    const defaults = new CodexAppServer(quoted)
    check(custom.lateTurnBoundMs === 1234 && defaults.lateTurnBoundMs === 90_000,
      'lateTurnBoundMs reports configured isolation hard limit and defaults to 90s', JSON.stringify({ custom: custom.lateTurnBoundMs, defaults: defaults.lateTurnBoundMs }))
  }
  {
    const srv = mk('hang'); await srv.start()
    const p1 = srv.stop(); const p2 = srv.stop()
    check(p1 === p2 && !srv.accepting && !srv.running, 'repeated stop returns same bounded promise and stops accepting immediately')
    await Promise.race([p1, new Promise(r => setTimeout(() => r('timeout'), 2500))])
    check(srv.processTerminated === true, 'repeated stop confirms real exit', JSON.stringify({ terminated: srv.processTerminated }))
  }
} finally { rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
