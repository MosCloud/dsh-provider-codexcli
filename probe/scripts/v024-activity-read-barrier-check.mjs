#!/usr/bin/env node
import { AgentActivityStore } from '../../lib/agent-activity-store.js'; import { AgentActivityRemote } from '../../lib/agent-activity-remote.js'; import { Context } from '@deepseek-ai/cordis'
let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const sleep = ms => new Promise(r => setTimeout(r, ms))
function makeDomain() {
  const rows = new Map(); const holds = []; let rejectNext = 0
  const domain = { table: () => ({ entries: () => rows.entries(), put: async (k, v) => {
    const idx = holds.findIndex(h => !h.used && h.key === k)
    if (idx >= 0) { const h = holds[idx]; h.used = true; h.enter(); await h.gate }
    if (rejectNext > 0) { rejectNext -= 1; throw new Error('injected activity put failure') }
    rows.set(k, v)
  } }) }
  return { domain, rows, hold(key) { let enterRes, releaseRes; const entered = new Promise(r => { enterRes = r }); const gate = new Promise(r => { releaseRes = r }); holds.push({ key, used: false, enter: () => enterRes(), gate }); return { entered, release: () => releaseRes() } }, rejectNextPut() { rejectNext = 1 } }
}
const id = (sessionId, codexTurnId = 'u') => ({ sessionId, turn: 1, codexThreadId: 'th', codexTurnId })
const step = (sessionId, item, state = 'running') => ({ ...id(sessionId), at: 10, step: { id: item, kind: 'command', label: 'echo', state, startedAt: 10 } })
const raced = (promise, ms = 40) => Promise.race([promise.then(() => 'resolved'), sleep(ms).then(() => 'waiting')])
try {
  const d = makeDomain(); const store = new AgentActivityStore(d.domain)
  await store.startTurn({ ...id('A'), startedAt: 1 }); await store.startTurn({ ...id('B'), startedAt: 1 })
  // Real map, count keyed lookups and fail any history iteration even at one turn.
  for (const size of [1, 3, 1000]) {
    const sample = new AgentActivityStore(makeDomain().domain)
    for (let turn = 1; turn <= size; turn++) await sample.startTurn({ ...id('many'), turn, startedAt: turn })
    const records = sample.records
    let gets = 0
    records.get = key => { gets++; return Map.prototype.get.call(records, key) }
    records[Symbol.iterator] = records.values = records.entries = records.forEach = () => { throw Error('unexpected history scan') }
    const first = sample.readTurn('many', size)
    first.turns[0].steps.push({})
    const next = sample.readTurn('many', size)
    check(gets === 2 && next.turns.length === 1 && next.turns[0].turn === size && next.turns[0].steps.length === 0,
      'single-turn read uses one map lookup and returns an isolated record; history ' + size)
  }
  // B blocked; A with no pending returns immediately.
  const hb = d.hold('B:1'); const pfB = store.finishTurn({ ...id('B'), state: 'completed', at: 2 }); await hb.entered
  check(await raced(store.captureReadBarrier('A')) === 'resolved', 'A read barrier resolves immediately while B session write is blocked')
  hb.release(); await pfB
  // A own finish blocked: barrier must wait until commit.
  const ha = d.hold('A:1'); const pfA = store.finishTurn({ ...id('A'), state: 'completed', at: 3 }); await ha.entered
  let aRead = false; const barA = store.captureReadBarrier('A').then(() => { aRead = true }); await sleep(15)
  check(aRead === false, 'A read barrier waits for its own pending finish')
  ha.release(); await pfA; await barA; const rowA = store.readSession('A').turns[0]
  check(aRead === true && rowA.state === 'completed', 'released A finish makes barrier resolve and committed completed state visible')
  // Read capture seals current batch; later same-A step becomes independent batch, not appended to captured one.
  const d2 = makeDomain(); const s2 = new AgentActivityStore(d2.domain); await s2.startTurn({ ...id('A'), startedAt: 1 })
  const h1 = d2.hold('A:1'); const p1 = s2.applyStep(step('A', 'a1')); await h1.entered
  const captured = s2.captureReadBarrier('A'); const h2 = d2.hold('A:1'); const p2 = s2.applyStep(step('A', 'a2')); await sleep(5)
  h1.release(); await p1; const oldRead = await raced(captured, 80); const mid = s2.readSession('A').turns[0]?.steps.map(x => x.id).join(',')
  h2.release(); await p2; const end = s2.readSession('A').turns[0]?.steps.map(x => x.id).join(',')
  check(oldRead === 'resolved' && mid === 'a1' && end === 'a1,a2', 'captured read waits old batch only; later same-identity step forms a separate batch and does not extend/alter it', JSON.stringify({ oldRead, mid, end }))
  // Write failure does not hang barrier/read.
  const d3 = makeDomain(); const s3 = new AgentActivityStore(d3.domain); await s3.startTurn({ ...id('F'), startedAt: 1 }); d3.rejectNextPut(); const failedWrite = s3.applyStep(step('F', 'x'))
  const settledFail = await failedWrite.then(() => 'resolved', () => 'rejected'); const afterFail = await raced(s3.captureReadBarrier('F'))
  check(settledFail === 'rejected' && afterFail === 'resolved' && s3.readSession('F').turns[0]?.steps.length === 0, 'failed session write settles tail; barrier/read resolves to last committed view without hanging')
  // Out-of-order turns and deep-copy isolation.
  const d4 = makeDomain(); const s4 = new AgentActivityStore(d4.domain); await s4.startTurn({ ...id('O'), turn: 10, codexTurnId: 'u10', startedAt: 1 }).catch(() => {}); await s4.startTurn({ sessionId: 'O', turn: 10, codexThreadId: 'th', codexTurnId: 'u10', startedAt: 1 }); await s4.startTurn({ sessionId: 'O', turn: 2, codexThreadId: 'th', codexTurnId: 'u2', startedAt: 1 }); const view = s4.readSession('O'); view.turns[0].state = 'tampered'; const again = s4.readSession('O')
  check(again.turns.map(t => t.turn).join(',') === '2,10' && again.turns[0].state === 'running', 'readSession orders turns numerically and returns deep copies unaffected by caller mutation')
  // Remote.read waits only the session tail and cancellation exits while write gate remains held.
  {
    const d5 = makeDomain(); const s5 = new AgentActivityStore(d5.domain); await s5.startTurn({ ...id('R'), startedAt: 1 })
    const remote = new AgentActivityRemote(new Context(), () => s5)
    const hold = d5.hold('R:1'); const writing = s5.applyStep(step('R', 'r1')); await hold.entered
    const ac = new AbortController(); let cancelResult = 'waiting'; const reading = remote.read({ sessionId: 'R' }, ac.signal).then(() => { cancelResult = 'resolved' }, error => { cancelResult = error?.name === 'AbortError' || error?.code === 'ABORTED' || error?.name === 'DOMException' ? 'aborted' : String(error?.code ?? error?.name ?? error) })
    await sleep(10); ac.abort(); await Promise.race([reading, sleep(50)])
    check(cancelResult === 'aborted', 'Remote.read cancellation exits while session write gate is still held', String(cancelResult))
    hold.release(); await writing
    const after = await remote.read({ sessionId: 'R' })
    check(after.available === true && after.turns[0]?.steps.some(step => step.id === 'r1'), 'after cancellation write continues and later Remote.read sees committed step')
  }
  // Remote.read freezes the validated sessionId across the wait even if caller mutates request.
  {
    const d6 = makeDomain(); const s6 = new AgentActivityStore(d6.domain); await s6.startTurn({ ...id('FZ1'), startedAt: 1 }); await s6.startTurn({ ...id('FZ2'), startedAt: 1 })
    const remote6 = new AgentActivityRemote(new Context(), () => s6); const hold6 = d6.hold('FZ1:1'); const finishing = s6.finishTurn({ ...id('FZ1'), state: 'completed', at: 2 }); await hold6.entered
    const req = { sessionId: 'FZ1' }; const reading = remote6.read(req); req.sessionId = 'FZ2'; hold6.release(); await finishing; const view = await reading
    check(view.available === true && view.turns.length === 1 && view.turns[0].sessionId === 'FZ1' && view.turns[0].state === 'completed', 'Remote.read captures sessionId before await; later request mutation cannot switch read target or barrier', JSON.stringify(view))
  }
  // True seal negative control: B held behind A1 queued-not-started; Remote.read(A) seals A1 batch; later A2 joins no batch.
  {
    const d7 = makeDomain(); const s7 = new AgentActivityStore(d7.domain); await s7.startTurn({ ...id('A'), startedAt: 1 }); await s7.startTurn({ ...id('B'), startedAt: 1 })
    const remote7 = new AgentActivityRemote(new Context(), () => s7)
    const hB = d7.hold('B:1'); const pB = s7.finishTurn({ ...id('B'), state: 'completed', at: 2 }); await hB.entered
    const hA1 = d7.hold('A:1'); const hA2 = d7.hold('A:1')
    const pA1 = s7.applyStep(step('A', 'a1'))
    const firstReadP = remote7.read({ sessionId: 'A' })
    const pA2 = s7.applyStep(step('A', 'a2'))
    hB.release(); await pB; await hA1.entered
    let firstSettled = false; void firstReadP.then(() => { firstSettled = true }); await sleep(10)
    const whileA1Held = firstSettled
    hA1.release(); await pA1; await hA2.entered; const first = await firstReadP
    const atFirst = s7.readSession('A').turns[0]?.steps.map(x => x.id).join(',')
    let secondSettled = false; const secondReadP = remote7.read({ sessionId: 'A' }).then(v => { secondSettled = true; return v }); await sleep(10); const whileA2Held = secondSettled
    hA2.release(); await pA2; const second = await secondReadP
    check(whileA1Held === false && first.turns[0]?.steps.map(x => x.id).join(',') === 'a1' && atFirst === 'a1' && whileA2Held === false && second.turns[0]?.steps.map(x => x.id).join(',') === 'a1,a2',
      'Remote.read seals batch while A1 only queued behind B; later A2 forms new batch: first read sees a1 while A2 held, second read waits A2 and sees a1,a2', JSON.stringify({ whileA1Held, atFirst, whileA2Held, secondSteps: second.turns[0]?.steps.map(x => x.id) }))
  }
} catch (error) { failed += 1; console.log('FAIL  unexpected', error?.stack ?? error) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
