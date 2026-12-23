#!/usr/bin/env node
import { mkdtempSync, rmSync } from 'node:fs'; import { isDeepStrictEqual } from 'node:util'; import { tmpdir } from 'node:os'; import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'; import * as storageJson from '@deepseek-ai/dsh-storage-json'; import Storage from '@deepseek-ai/dsh-storage'; import * as storageDomain from '@deepseek-ai/dsh-storage-domain'
import { createActivityTurn, reduceActivityStep, finishActivityTurn } from '../../lib/agent-activity.js'; import { AgentActivityStore, agentActivityDomain } from '../../lib/agent-activity-store.js'
let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const dir = mkdtempSync(join(tmpdir(), 'v024-activity-batch-'))
async function boot() { const ctx = new Context(); await ctx.plugin(Storage); await ctx.plugin(storageJson, { root: dir }); await ctx.plugin(storageDomain, { backend: 'json' }); const domain = await ctx.storageDomain.open(agentActivityDomain); return { ctx, domain } }
function instrument(domain) { const orig = domain.table.bind(domain); const counts = { put: 0 }; let failNext = 0; let holdArmed = false; let enterResolve; let releaseResolve
  const tool = { counts, failOnce: () => { failNext = 1 }, armHold: () => { holdArmed = true; const entered = new Promise(r => { enterResolve = r }); const gate = new Promise(r => { releaseResolve = r }); tool.activeGate = gate; return { entered, release: () => releaseResolve() } } }
  domain.table = name => { const base = orig(name); return { entries: () => base.entries(), put: async (k, v) => { counts.put += 1; if (failNext > 0) { failNext -= 1; throw new Error('injected put failure') } await base.put(k, v); if (holdArmed) { holdArmed = false; enterResolve(); await tool.activeGate } } } }; return tool }
const identity = { sessionId: 's-burst', turn: 1, codexThreadId: 'th', codexTurnId: 'u1' }
const ev = i => ({ id: `c-${i}`, kind: 'command', label: `echo ${i}`, state: i % 2 === 0 ? 'running' : 'completed', startedAt: 10 + i, ...(i % 2 === 1 ? { completedAt: 100 + i } : {}) })
const events = Array.from({ length: 18 }, (_, i) => ({ ...identity, at: 1000 + i, step: ev(i) }))
let expected = createActivityTurn({ ...identity, startedAt: 1000 })
for (const e of events) expected = reduceActivityStep(expected, e.step, e.at)
expected = finishActivityTurn(expected, 'completed', 2000)
try {
  {
    const { ctx, domain } = await boot(); const tool = instrument(domain); const store = new AgentActivityStore(domain)
    await store.startTurn({ ...identity, startedAt: 1000 })
    const pending = events.map(e => store.applyStep(e))
    const finishing = store.finishTurn({ ...identity, state: 'completed', at: 2000 }); await Promise.all([...pending, finishing])
    check(tool.counts.put === 3, '18 same-tick valid events + start + finish perform exactly 3 real table.put', JSON.stringify(tool.counts))
    const view = store.readSession('s-burst'); check(view.turns.length === 1 && isDeepStrictEqual(view.turns[0], expected), 'burst batch deep-equals sequential expected state (steps/order/time/omitted/terminal)', JSON.stringify(view.turns[0]))
    await ctx.fiber.dispose()
    const second = await boot(); const reopened = new AgentActivityStore(second.domain); const view2 = reopened.readSession('s-burst')
    check(isDeepStrictEqual(view2.turns[0], expected), 'reopen after burst reads identical persisted summary'); await second.ctx.fiber.dispose()
  }
  {
    // Flush seals only already-open batch; later same-identity event goes to a later batch.
    const { ctx, domain } = await boot(); const tool = instrument(domain); const store = new AgentActivityStore(domain); const id2 = { sessionId: 's-flush', turn: 1, codexThreadId: 'th', codexTurnId: 'u' }
    await store.startTurn({ ...id2, startedAt: 1 })
    const e1 = { id: 'a', kind: 'command', label: 'echo', state: 'running', startedAt: 2 }; const e2 = { id: 'b', kind: 'command', label: 'echo', state: 'running', startedAt: 3 }; const e3 = { id: 'c', kind: 'command', label: 'echo', state: 'running', startedAt: 4 }
    const p1 = store.applyStep({ ...id2, at: 2, step: e1 }); const p2 = store.applyStep({ ...id2, at: 3, step: e2 })
    let putsWhenFlushed = -1; const flush = store.flush().then(() => { putsWhenFlushed = tool.counts.put }); const p3 = store.applyStep({ ...id2, at: 4, step: e3 })
    await Promise.all([p1, p2, p3]); await flush; const afterAll = store.readSession('s-flush').turns[0]
    check(putsWhenFlushed === 2 && afterAll.steps.map(s => s.id).join(',') === 'a,b,c' && tool.counts.put === 3, 'flush resolves after sealed batch only; later same-identity event runs as an independent second batch', JSON.stringify({ putsWhenFlushed, afterAll, counts: tool.counts }))
    await ctx.fiber.dispose()
  }
  {
    // Invalid event rejects alone; valid neighbors and finish survive and persist.
    const { ctx, domain } = await boot(); const tool = instrument(domain); const store = new AgentActivityStore(domain); const id3 = { sessionId: 's-bad', turn: 1, codexThreadId: 'th', codexTurnId: 'u' }
    await store.startTurn({ ...id3, startedAt: 1 })
    const good1 = store.applyStep({ ...id3, at: 2, step: { id: 'g1', kind: 'command', label: 'echo', state: 'running', startedAt: 2 } })
    const bad = store.applyStep({ ...id3, at: 3, step: { id: 'bad', kind: 'not-a-kind', label: 'x', state: 'running', startedAt: 3 } })
    const good2 = store.applyStep({ ...id3, at: 4, step: { id: 'g2', kind: 'fileChange', label: '1 file changed', state: 'completed', startedAt: 4, completedAt: 5 } })
    const fin = store.finishTurn({ ...id3, state: 'completed', at: 6 }); const results = await Promise.allSettled([good1, bad, good2, fin])
    const row = store.readSession('s-bad').turns[0]
    check(results[0].status === 'fulfilled' && results[1].status === 'rejected' && results[2].status === 'fulfilled' && results[3].status === 'fulfilled' && row.state === 'completed' && row.steps.map(s => s.id).join(',') === 'g1,g2' && tool.counts.put === 3,
      'invalid single event rejects alone while valid neighbors and finish persist', JSON.stringify({ statuses: results.map(r => r.status), row, counts: tool.counts }))
    await ctx.fiber.dispose()
  }
  {
    // Step batch put failure publishes nothing; finish runs on last checkpoint and another session still works.
    const { ctx, domain } = await boot(); const tool = instrument(domain); const store = new AgentActivityStore(domain); const id4 = { sessionId: 's-fail', turn: 1, codexThreadId: 'th', codexTurnId: 'u' }
    await store.startTurn({ ...id4, startedAt: 1 }); tool.failOnce()
    const f1 = store.applyStep({ ...id4, at: 2, step: { id: 'lost', kind: 'command', label: 'echo', state: 'running', startedAt: 2 } }); const f2 = store.applyStep({ ...id4, at: 3, step: { id: 'lost2', kind: 'command', label: 'echo', state: 'completed', startedAt: 2, completedAt: 3 } })
    const fin = store.finishTurn({ ...id4, state: 'failed', at: 4 }); const settled = await Promise.allSettled([f1, f2, fin]); const row = store.readSession('s-fail').turns[0]
    check(settled[0].status === 'rejected' && settled[1].status === 'rejected' && settled[2].status === 'fulfilled' && row.state === 'failed' && row.steps.length === 0 && tool.counts.put === 3,
      'failed step batch rejects its events, publishes no partial steps, later finish and terminal checkpoint still succeed', JSON.stringify({ statuses: settled.map(s => s.status), row, counts: tool.counts }))
    const other = { sessionId: 's-other', turn: 1, codexThreadId: 'th2', codexTurnId: 'u2' }
    await store.startTurn({ ...other, startedAt: 1 }); const o1 = store.applyStep({ ...other, at: 2, step: { id: 'ok', kind: 'command', label: 'echo', state: 'running', startedAt: 2 } }); await store.finishTurn({ ...other, state: 'completed', at: 3 }); await o1
    check(store.readSession('s-other').turns[0].steps.length === 1 && tool.counts.put === 6, 'ordinary put failure does not poison queue for other sessions', JSON.stringify(tool.counts))
    await ctx.fiber.dispose()
  }
  {
    // A→B→A identity switches in one tick must not cross-merge; stale identity B writes nothing.
    const { ctx, domain } = await boot(); const tool = instrument(domain); const store = new AgentActivityStore(domain)
    const base = { sessionId: 's-switch', turn: 1 }
    await store.startTurn({ ...base, codexThreadId: 'th', codexTurnId: 'A', startedAt: 1 })
    const pA1 = store.applyStep({ ...base, codexThreadId: 'th', codexTurnId: 'A', at: 2, step: { id: 'a1', kind: 'command', label: 'echo', state: 'running', startedAt: 2 } })
    const pB = store.applyStep({ ...base, codexThreadId: 'th', codexTurnId: 'B', at: 3, step: { id: 'b1', kind: 'command', label: 'echo', state: 'running', startedAt: 3 } })
    const pA2 = store.applyStep({ ...base, codexThreadId: 'th', codexTurnId: 'A', at: 4, step: { id: 'a2', kind: 'command', label: 'echo', state: 'running', startedAt: 4 } })
    await Promise.all([pA1, pB, pA2]); const row = store.readSession('s-switch').turns[0]
    check(row.codexTurnId === 'A' && row.steps.map(s => s.id).join(',') === 'a1,a2' && tool.counts.put === 3, 'A→B→A same-tick identity switches split batches; B identity writes nothing into A record', JSON.stringify({ row, counts: tool.counts }))
    await ctx.fiber.dispose()
  }
  {
    // 603 distinct paired IDs in one batch: 50 steps kept, 553 omitted, schema/byte budget valid.
    const { ctx, domain } = await boot(); const tool = instrument(domain); const store = new AgentActivityStore(domain); const id = { sessionId: 's-big', turn: 1, codexThreadId: 'th', codexTurnId: 'u' }
    await store.startTurn({ ...id, startedAt: 1 })
    const pending = []
    for (let i = 0; i < 603; i += 1) {
      pending.push(store.applyStep({ ...id, at: 10 + i * 2, step: { id: `u-${i}`, kind: 'command', label: 'echo', state: 'running', startedAt: 10 + i * 2 } }))
      pending.push(store.applyStep({ ...id, at: 11 + i * 2, step: { id: `u-${i}`, kind: 'command', label: 'echo', state: 'completed', startedAt: 10 + i * 2, completedAt: 11 + i * 2 } }))
    }
    await Promise.all(pending); const row = store.readSession('s-big').turns[0]
    check(row.steps.length === 50 && row.omittedSteps === 553 && row.steps.every(step => step.state === 'completed') && tool.counts.put === 2, '603 paired IDs in one batch keep 50 steps / 553 omitted and one batched put (plus start)', JSON.stringify({ steps: row.steps.length, omitted: row.omittedSteps, counts: tool.counts }))
    await ctx.fiber.dispose()
  }
  {
    // Partly running window: batch rollback must undo eviction as well as omission tracking.
    const { ctx, domain } = await boot()
    const tool = instrument(domain)
    const store = new AgentActivityStore(domain)
    const key = { ...identity, sessionId: 'rolling' }
    const put = (i, state) => store.applyStep({ ...key, at: 10 + i, step: { id: String(i), kind: 'command', label: 'echo', state } })
    const read = () => store.readSession(key.sessionId).turns[0]
    await store.startTurn({ ...key, startedAt: 1 })
    await Promise.all(Array.from({ length: 50 }, (_, i) => put(i, i === 1 ? 'completed' : 'running')))
    const before = read()
    tool.failOnce()
    const failedWrite = await Promise.allSettled([put(50, 'running'), put(50, 'failed')])
    check(failedWrite.every(x => x.status === 'rejected') && isDeepStrictEqual(read(), before),
      'failed rolling batch leaves the full committed window untouched')
    await put(50, 'running')
    await put(50, 'failed')
    const writes = tool.counts.put
    await Promise.all([put(1, 'running'), put(1, 'completed'), put(50, 'completed')])
    const row = read()
    check(row.steps.length === 50 && row.omittedSteps === 1 && row.steps[0].id === '0'
      && row.steps[1].id === '2' && row.steps.at(-1).id === '50' && row.steps.at(-1).state === 'failed'
      && writes === tool.counts.put, 'retry evicts earliest settled only; cross-batch replays have zero writes')
    await ctx.fiber.dispose()
  }
  {
    // First write / final write ordinary failures reject without poison; same ID retry and finish retry succeed.
    const { ctx, domain } = await boot(); const tool = instrument(domain); const store = new AgentActivityStore(domain); const id = { sessionId: 's-retry', turn: 1, codexThreadId: 'th', codexTurnId: 'u' }
    tool.failOnce(); let startFailed = false; try { await store.startTurn({ ...id, startedAt: 1 }) } catch { startFailed = true }
    check(startFailed && store.readSession('s-retry').turns.length === 0, 'first write failure rejects start and publishes no record')
    await store.startTurn({ ...id, startedAt: 1 }); check(store.readSession('s-retry').turns.length === 1, 'same identity start retry succeeds after ordinary failure')
    tool.failOnce(); let finishFailed = false; try { await store.finishTurn({ ...id, state: 'completed', at: 5 }) } catch { finishFailed = true }
    const stillRunning = store.readSession('s-retry').turns[0]?.state === 'running'
    await store.finishTurn({ ...id, state: 'completed', at: 5 }); const done = store.readSession('s-retry').turns[0]?.state === 'completed'
    check(finishFailed && stillRunning && done && tool.counts.put === 4, 'final write failure leaves last running checkpoint; same finish retry persists completed', JSON.stringify({ finishFailed, stillRunning, done, counts: tool.counts }))
    await ctx.fiber.dispose()
  }
  {
    // Per-event await control: same semantics as burst, with one put per effective event (18 + start + finish).
    const { ctx, domain } = await boot(); const tool = instrument(domain); const store = new AgentActivityStore(domain); const id = { sessionId: 's-seq', turn: 1, codexThreadId: 'th', codexTurnId: 'u1' }
    await store.startTurn({ ...id, startedAt: 1000 })
    for (const e of events) await store.applyStep({ ...id, at: e.at, step: e.step })
    await store.finishTurn({ ...id, state: 'completed', at: 2000 })
    const row = store.readSession('s-seq').turns[0]
    check(tool.counts.put === 20 && isDeepStrictEqual(row, { ...expected, sessionId: 's-seq' }), 'per-event await control performs 20 puts and matches burst final state exactly', JSON.stringify({ puts: tool.counts.put }))
    await ctx.fiber.dispose()
  }
  {
    // Prior batch I/O held: already-executing batch cannot absorb later events; later events form a second batch.
    const { ctx, domain } = await boot(); const tool = instrument(domain); const store = new AgentActivityStore(domain); const id = { sessionId: 's-held-batch', turn: 1, codexThreadId: 'th', codexTurnId: 'u' }
    await store.startTurn({ ...id, startedAt: 1 })
    const held = tool.armHold(); const step = n => ({ ...id, at: 10 + n, step: { id: `h-${n}`, kind: 'command', label: 'echo', state: 'running', startedAt: 10 + n } })
    const p1 = store.applyStep(step(1)); const p2 = store.applyStep(step(2)); await held.entered
    const p3 = store.applyStep(step(3)); const p4 = store.applyStep(step(4)); await new Promise(r => setTimeout(r, 15))
    const whileHeld = tool.counts.put; held.release(); await Promise.all([p1, p2, p3, p4]); await store.finishTurn({ ...id, state: 'completed', at: 100 })
    const row = store.readSession('s-held-batch').turns[0]
    check(whileHeld === 2 && tool.counts.put === 4 && row.steps.map(s => s.id).join(',') === 'h-1,h-2,h-3,h-4', 'held executing batch stays immutable; later same-identity events form independent second batch (4 total puts incl start/finish)', JSON.stringify({ whileHeld, counts: tool.counts, steps: row.steps.map(s => s.id) }))
    await ctx.fiber.dispose()
  }
  {
    // No-change events (duplicate completed, late running, repeated omitted) must perform zero writes.
    const { ctx, domain } = await boot(); const tool = instrument(domain); const store = new AgentActivityStore(domain); const id = { sessionId: 's-noop', turn: 1, codexThreadId: 'th', codexTurnId: 'u' }
    await store.startTurn({ ...id, startedAt: 1 })
    await store.applyStep({ ...id, at: 2, step: { id: 'n1', kind: 'command', label: 'echo', state: 'running', startedAt: 2 } })
    await store.applyStep({ ...id, at: 3, step: { id: 'n1', kind: 'command', label: 'echo', state: 'completed', startedAt: 2, completedAt: 3 } })
    const beforeNoop = tool.counts.put; const beforeRow = JSON.stringify(store.readSession('s-noop').turns[0])
    const noop = [store.applyStep({ ...id, at: 4, step: { id: 'n1', kind: 'command', label: 'echo', state: 'completed', startedAt: 2, completedAt: 4 } }), store.applyStep({ ...id, at: 5, step: { id: 'n1', kind: 'command', label: 'echo', state: 'running', startedAt: 5 } })]
    await Promise.all(noop); const afterNoop = tool.counts.put
    for (let i = 0; i < 50; i += 1) await store.applyStep({ ...id, at: 10 + i, step: { id: `fill-${i}`, kind: 'command', label: 'echo', state: 'running', startedAt: 10 + i } })
    const s1 = store.applyStep({ ...id, at: 100, step: { id: 'over', kind: 'command', label: 'echo', state: 'running', startedAt: 100 } }); const s2 = store.applyStep({ ...id, at: 101, step: { id: 'over', kind: 'command', label: 'echo', state: 'completed', startedAt: 100, completedAt: 101 } }); await Promise.all([s1, s2])
    const beforeOmitted = tool.counts.put; const overAgain = [store.applyStep({ ...id, at: 102, step: { id: 'over', kind: 'command', label: 'echo', state: 'running', startedAt: 102 } }), store.applyStep({ ...id, at: 103, step: { id: 'over', kind: 'command', label: 'echo', state: 'completed', startedAt: 102, completedAt: 103 } })]
    await Promise.all(overAgain); const row = store.readSession('s-noop').turns[0]
    check(afterNoop === beforeNoop && tool.counts.put === beforeOmitted && beforeOmitted > beforeNoop && row.omittedSteps === 2, 'duplicate completed, late running and repeated omitted pair perform zero additional puts', JSON.stringify({ beforeNoop, afterNoop, beforeOmitted, after: tool.counts.put, omitted: row.omittedSteps }))
    await ctx.fiber.dispose()
  }
  {
    // Reopen semantics after write failures: first-write leaves no record; failed step batch keeps prior running checkpoint;
    // failed final write reopens as unknown; failed omitted batch does not poison omittedSeen for same-ID retry.
    const d = mkdtempSync(join(tmpdir(), 'v024-activity-reopen-')); const bootAt = async () => { const ctx = new Context(); await ctx.plugin(Storage); await ctx.plugin(storageJson, { root: d }); await ctx.plugin(storageDomain, { backend: 'json' }); const domain = await ctx.storageDomain.open(agentActivityDomain); return { ctx, domain } }
    try {
      {
        const { ctx, domain } = await bootAt(); const tool = instrument(domain); const store = new AgentActivityStore(domain); const id = { sessionId: 's-first-fail', turn: 1, codexThreadId: 'th', codexTurnId: 'u' }
        tool.failOnce(); let rejected = false; try { await store.startTurn({ ...id, startedAt: 1 }) } catch { rejected = true }; await ctx.fiber.dispose()
        const again = await bootAt(); const re = new AgentActivityStore(again.domain); check(rejected && re.readSession('s-first-fail').turns.length === 0, 'first-write failure reopen has no persisted record'); await again.ctx.fiber.dispose()
      }
      {
        const { ctx, domain } = await bootAt(); const tool = instrument(domain); const store = new AgentActivityStore(domain); const id = { sessionId: 's-batch-reopen', turn: 1, codexThreadId: 'th', codexTurnId: 'u' }
        await store.startTurn({ ...id, startedAt: 1 }); tool.failOnce(); const bad = [store.applyStep({ ...id, at: 2, step: { id: 'lost', kind: 'command', label: 'echo', state: 'running', startedAt: 2 } })]; const settled = await Promise.allSettled(bad); await ctx.fiber.dispose()
        const again = await bootAt(); const re = new AgentActivityStore(again.domain); const row = re.readSession('s-batch-reopen').turns[0]
        check(settled[0].status === 'rejected' && row?.state === 'unknown' && row.steps.length === 0, 'failed step batch reopens prior start checkpoint as unknown with zero steps (no partial steps)', JSON.stringify(row)); await again.ctx.fiber.dispose()
      }
      {
        const { ctx, domain } = await bootAt(); const tool = instrument(domain); const store = new AgentActivityStore(domain); const id = { sessionId: 's-final-fail', turn: 1, codexThreadId: 'th', codexTurnId: 'u' }
        await store.startTurn({ ...id, startedAt: 1 }); tool.failOnce(); let rejected = false; try { await store.finishTurn({ ...id, state: 'completed', at: 3 }) } catch { rejected = true }; await ctx.fiber.dispose()
        const again = await bootAt(); const re = new AgentActivityStore(again.domain); const row = re.readSession('s-final-fail').turns[0]
        check(rejected && row?.state === 'unknown', 'failed final write reopens prior running checkpoint as unknown (no fabricated completion)', JSON.stringify(row)); await again.ctx.fiber.dispose()
      }
      {
        const { ctx, domain } = await bootAt(); const tool = instrument(domain); const store = new AgentActivityStore(domain); const id = { sessionId: 's-omitted-fail', turn: 1, codexThreadId: 'th', codexTurnId: 'u' }
        await store.startTurn({ ...id, startedAt: 1 })
        await Promise.all(Array.from({ length: 50 }, (_, i) => store.applyStep({ ...id, at: 10 + i, step: { id: `f-${i}`, kind: 'command', label: 'echo', state: 'running', startedAt: 10 + i } })))
        tool.failOnce(); const firstTry = [store.applyStep({ ...id, at: 100, step: { id: 'over', kind: 'command', label: 'echo', state: 'running', startedAt: 100 } }), store.applyStep({ ...id, at: 101, step: { id: 'over', kind: 'command', label: 'echo', state: 'completed', startedAt: 100, completedAt: 101 } })]
        const firstSettled = await Promise.allSettled(firstTry); const afterFail = store.readSession('s-omitted-fail').turns[0]
        const retry = [store.applyStep({ ...id, at: 102, step: { id: 'over', kind: 'command', label: 'echo', state: 'running', startedAt: 102 } }), store.applyStep({ ...id, at: 103, step: { id: 'over', kind: 'command', label: 'echo', state: 'completed', startedAt: 102, completedAt: 103 } })]
        await Promise.all(retry); const afterRetry = store.readSession('s-omitted-fail').turns[0]
        check(firstSettled.every(r => r.status === 'rejected') && afterFail.omittedSteps === 0 && afterRetry.omittedSteps === 1 && afterRetry.steps.length === 50, 'failed omitted batch publishes no omittedSeen; same omitted ID retry counts exactly once', JSON.stringify({ statuses: firstSettled.map(r => r.status), before: afterFail.omittedSteps, after: afterRetry.omittedSteps }))
        await ctx.fiber.dispose()
      }
    } finally { rmSync(d, { recursive: true, force: true }) }
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
