#!/usr/bin/env node
import { mkdtempSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path'
const { BindingStore } = await import('../../lib/binding-store.js'); const { SessionCoordinator } = await import('../../lib/session-coordinator.js'); const { PlacementManager } = await import('../../lib/placement-manager.js')
const dir = mkdtempSync(join(tmpdir(), 'dsh-step19-')); let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const digest = 'a'.repeat(64); const now = Date.now(); const file = join(dir, 'bindings.json'); const scope = { sectionName: 'DSH', historyName: 'DSH · 历史', sectionId: 'sec-dsh', historySectionId: 'sec-hist' }
const binding = (threadId, lastTurnId) => ({ threadId, frontierMessageCount: 1, frontierDigest: digest, lastAnswerDigest: digest, lastTurnId, lastUsed: now })
const session = (threadId, lastTurnId) => ({ generation: 1, revision: 1, status: 'active', scope, target: { generation: 1, threadId, lastTurnId }, confirmedCurrent: { generation: 1, threadId, lastTurnId, sectionId: scope.sectionId }, pendingPromotion: null, pendingRetirements: [], unresolved: [] })
try {
  const store = new BindingStore({ filePath: file }); await store.load(); const coordinator = new SessionCoordinator(store); const manager = new PlacementManager({ store, coordinator, scopeName: () => '' })
  const first = await store.commitBinding({ sessionId: 's', binding: binding('thread-A', 'turn-A'), placement: session('thread-A', 'turn-A'), expectedPlacement: null })
  const before = readFileSync(file, 'utf8'); const expected = { threadId: 'thread-A', lastTurnId: 'turn-A', generation: 1, revision: 1 }
  const noted = await manager.recordUnconfirmedCandidate({ sessionId: 's', candidateThreadId: 'thread-B', expected })
  const doc = JSON.parse(readFileSync(file, 'utf8')); const recorded = doc.placement.sessions.s.unresolved.find(x => x.threadId === 'thread-B')
  check(first.ok && noted.ok && recorded?.reason === 'target_not_confirmed' && recorded?.generation === 1 && typeof recorded?.at === 'number' && doc.placement.sessions.s.generation === 1 && doc.placement.sessions.s.target.threadId === 'thread-A' && doc.bindings.s.threadId === 'thread-A',
    'records only target_not_confirmed unresolved issue for B under A generation; binding/target unchanged', JSON.stringify({ noted, recorded, session: doc.placement.sessions.s }))
  const bytesBuffer = readFileSync(file); const revisionBefore = JSON.parse(bytesBuffer.toString('utf8')).placement.sessions.s.revision; const dup = await manager.recordUnconfirmedCandidate({ sessionId: 's', candidateThreadId: 'thread-B', expected: { ...expected, revision: 2 } })
  const afterDup = readFileSync(file); check(dup.ok && Buffer.compare(afterDup, bytesBuffer) === 0 && JSON.parse(afterDup.toString('utf8')).placement.sessions.s.revision === revisionBefore && JSON.parse(afterDup.toString('utf8')).placement.sessions.s.unresolved.filter(x => x.threadId === 'thread-B').length === 1, 'duplicate callback is idempotent: bytes and revision unchanged', JSON.stringify(dup))
  const stale = await manager.recordUnconfirmedCandidate({ sessionId: 's', candidateThreadId: 'thread-C', expected })
  const same = await manager.recordUnconfirmedCandidate({ sessionId: 's', candidateThreadId: 'thread-A', expected: { ...expected, revision: 2 } })
  check(!stale.ok && stale.detail === 'managed identity changed' && !same.ok && same.detail === 'same-thread append is not a replacement candidate', 'stale identity and same-thread append record nothing', JSON.stringify({ stale, same }))
  // Candidate handoff before baseline reader: drain durable queue and close.
  const candidateFlush = await store.flush(); store.close?.()
  if (candidateFlush.ok !== true) throw new Error('candidate store flush did not complete before baseline handoff')
  // Baseline (pre-Step19) compiled store with write path: unrelated session commit must keep placement valid and issue intact.
  const baselineRoot = process.env.STEP19_BASELINE_ROOT
  if (!baselineRoot) throw new Error('STEP19_BASELINE_ROOT must point to isolated baseline cef36e0 build')
  const { BindingStore: BaselineStore } = await import(`${baselineRoot}/lib/binding-store.js`)
  const old = new BaselineStore({ filePath: file }); const oldLoaded = await old.load(); const committed = await old.commitBinding({ sessionId: 'other', binding: binding('thread-other', 'turn-other') }); const flushed = await old.flush(); old.close?.()
  const afterOld = JSON.parse(readFileSync(file, 'utf8'))
  check(oldLoaded.placementStatus === 'valid' && committed.ok === true && flushed.ok === true && afterOld.placement.sessions.s.unresolved.some(x => x.threadId === 'thread-B' && x.reason === 'target_not_confirmed' && x.generation === 1) && afterOld.placement.sessions.s.target.threadId === 'thread-A',
    'baseline pre-Step19 store loads, commits unrelated session, and preserves issue/placement under existing schema', JSON.stringify({ oldStatus: oldLoaded.placementStatus, committed, unresolved: afterOld.placement.sessions.s.unresolved }))
  // Fence observation: permanent fence warns without write; temporary fence resolved with A unchanged records.
  {
    const fileW = join(dir, 'fence-unknown.json'); const storeW = new BindingStore({ filePath: fileW }); await storeW.load()
    await storeW.commitBinding({ sessionId: 's', binding: binding('thread-A', 'turn-A'), placement: session('thread-A', 'turn-A'), expectedPlacement: null })
    const coordW = new SessionCoordinator(storeW); const mgrW = new PlacementManager({ store: storeW, coordinator: coordW, scopeName: () => '' })
    const bytesW = readFileSync(fileW); let updates = 0; const origUpdate = storeW.updatePlacement.bind(storeW); storeW.updatePlacement = async input => { updates += 1; return origUpdate(input) }
    storeW.isPersistFenced = () => true; storeW.waitForPersistFence = () => new Promise(r => setTimeout(r, 5))
    const unk = await mgrW.recordUnconfirmedCandidate({ sessionId: 's', candidateThreadId: 'thread-B', expected: { threadId: 'thread-A', lastTurnId: 'turn-A', generation: 1, revision: 1 } })
    check(unk.ok === false && String(unk.detail).includes('still unknown') && updates === 0 && Buffer.compare(readFileSync(fileW), bytesW) === 0, 'permanent/unknown fence returns bounded warning result without write or false failure record', JSON.stringify({ unk, updates }))
  }
  {
    const fileW = join(dir, 'fence-temporary.json'); const storeW = new BindingStore({ filePath: fileW }); await storeW.load()
    await storeW.commitBinding({ sessionId: 's', binding: binding('thread-A', 'turn-A'), placement: session('thread-A', 'turn-A'), expectedPlacement: null })
    const coordW = new SessionCoordinator(storeW); const mgrW = new PlacementManager({ store: storeW, coordinator: coordW, scopeName: () => '' })
    let calls = 0; storeW.isPersistFenced = () => { calls += 1; return calls === 1 }; storeW.waitForPersistFence = () => new Promise(r => setTimeout(r, 5))
    const rec = await mgrW.recordUnconfirmedCandidate({ sessionId: 's', candidateThreadId: 'thread-B', expected: { threadId: 'thread-A', lastTurnId: 'turn-A', generation: 1, revision: 1 } })
    const dW = JSON.parse(readFileSync(fileW, 'utf8')); check(rec.ok === true && calls >= 2 && dW.placement.sessions.s.unresolved.some(x => x.threadId === 'thread-B' && x.reason === 'target_not_confirmed') && dW.placement.sessions.s.target.threadId === 'thread-A', 'temporary fence resolved and A still matching allows recording B unconfirmed', JSON.stringify({ rec, calls }))
  }
  // External revision update between diagnostic validation and CAS must be preserved, not overwritten/retried.
  {
    const fileX = join(dir, 'cas-external.json'); const storeX = new BindingStore({ filePath: fileX }); await storeX.load()
    await storeX.commitBinding({ sessionId: 's', binding: binding('thread-A', 'turn-A'), placement: session('thread-A', 'turn-A'), expectedPlacement: null })
    const coordX = new SessionCoordinator(storeX); const mgrX = new PlacementManager({ store: storeX, coordinator: coordX, scopeName: () => '' })
    const origUpdate = storeX.updatePlacement.bind(storeX); let armed = true
    storeX.updatePlacement = async input => {
      if (armed) {
        armed = false
        const ext = new BindingStore({ filePath: fileX }); const l = await ext.load(); const cur = l.placement.sessions.s
        const next = JSON.parse(JSON.stringify(cur)); next.revision = cur.revision + 1; next.target.lastTurnId = 'turn-external'; next.confirmedCurrent.lastTurnId = 'turn-external'
        await ext.commitBinding({ sessionId: 's', binding: binding('thread-A', 'turn-external'), placement: next, expectedPlacement: { revision: cur.revision, generation: cur.generation } }); await ext.flush(); ext.close?.()
      }
      return origUpdate(input)
    }
    const rec = await mgrX.recordUnconfirmedCandidate({ sessionId: 's', candidateThreadId: 'thread-B', expected: { threadId: 'thread-A', lastTurnId: 'turn-A', generation: 1, revision: 1 } })
    const dX = JSON.parse(readFileSync(fileX, 'utf8')); const sessX = dX.placement.sessions.s
    check(rec.ok === false && sessX.target.lastTurnId === 'turn-external' && dX.bindings.s.lastTurnId === 'turn-external' && sessX.unresolved.filter(x => x.threadId === 'thread-B').length === 0,
      'external revision change before diagnostic CAS is preserved; candidate issue not overwritten or retried', JSON.stringify({ rec, target: sessX.target, binding: dX.bindings.s.lastTurnId, unresolved: sessX.unresolved }))
  }
  // Real adapter replacement B failure (Work and Agent): A stays managed, B recorded unconfirmed.
  {
    const { createAdapter, Fake, msg, collect } = await import('./handoff-runtime/base.mjs')
    for (const mode of ['chat', 'agent']) {
      const file2 = join(dir, `adapter-${mode}.json`); const store2 = new BindingStore({ filePath: file2 }); await store2.load()
      const first2 = await store2.commitBinding({ sessionId: 's', binding: binding('thread-A', 'turn-A'), placement: session('thread-A', 'turn-A'), expectedPlacement: null })
      const coordinator2 = new SessionCoordinator(store2); const manager2 = new PlacementManager({ store: store2, coordinator: coordinator2, scopeName: () => '' })
      const server = new Fake(); server.reply = ids => { server.emit('turn/completed', { threadId: ids.threadId, turn: { id: ids.turnId, status: 'failed', error: { message: 'boom' } } }) }
      const adapter = createAdapter(server, { sessionCoordinator: coordinator2, placementManager: manager2, bindingsReady: async () => {} }, mode)
      adapter.importBindings(JSON.parse(readFileSync(file2, 'utf8')).bindings)
      const out = await collect(adapter, { sessionId: 's', messages: [msg('first')] }); await new Promise(r => setTimeout(r, 20))
      const doc2 = JSON.parse(readFileSync(file2, 'utf8')); const sess = doc2.placement.sessions.s; const started = server.calls.find(c => c[0] === 'thread/start')
      const issues = sess.unresolved.filter(x => x.reason === 'target_not_confirmed')
      check(first2.ok && out.code === 'SERVER' && started !== undefined && issues.length === 1 && issues[0].threadId !== undefined && issues[0].threadId !== 'thread-A' && issues[0].generation === 1 && sess.target.threadId === 'thread-A' && doc2.bindings.s.threadId === 'thread-A',
        `adapter ${mode} replacement B failure keeps A binding/target and records unique unconfirmed B without success advance`, JSON.stringify({ out, started: !!started, issues, target: sess.target, binding: doc2.bindings.s }))

      {
        // Reopen after unconfirmed B, then a later replacement C succeeds; old B issue remains.
        const fileR = join(dir, `adapter-${mode}-reopen.json`); const storeR = new BindingStore({ filePath: fileR }); await storeR.load()
        await storeR.commitBinding({ sessionId: 's', binding: binding('thread-A', 'turn-A'), placement: session('thread-A', 'turn-A'), expectedPlacement: null })
        const cR1 = new SessionCoordinator(storeR); const mR1 = new PlacementManager({ store: storeR, coordinator: cR1, scopeName: () => '' })
        const sR1 = new Fake(); sR1.reply = ids => { sR1.emit('turn/completed', { threadId: ids.threadId, turn: { id: ids.turnId, status: 'failed', error: { message: 'boom' } } }) }
        const aR1 = createAdapter(sR1, { sessionCoordinator: cR1, placementManager: mR1, bindingsReady: async () => {} }, mode); aR1.importBindings(JSON.parse(readFileSync(fileR, 'utf8')).bindings)
        await collect(aR1, { sessionId: 's', messages: [msg('first')] }); await new Promise(r => setTimeout(r, 20))
        const failedDoc = JSON.parse(readFileSync(fileR, 'utf8')); const bIssue = failedDoc.placement.sessions.s.unresolved.find(x => x.reason === 'target_not_confirmed')
        const storeR2 = new BindingStore({ filePath: fileR }); const loadedR2 = await storeR2.load(); const cR2 = new SessionCoordinator(storeR2); const mR2 = new PlacementManager({ store: storeR2, coordinator: cR2, scopeName: () => '' })
        const sR2 = new Fake(); sR2.n = 10; sR2.turn = 10; const aR2 = createAdapter(sR2, { sessionCoordinator: cR2, placementManager: mR2, bindingsReady: async () => {} }, mode); aR2.importBindings(Object.fromEntries(Object.entries(loadedR2.bindings)))
        const outR = await collect(aR2, { sessionId: 's', messages: [msg('second')] }); const dR = JSON.parse(readFileSync(fileR, 'utf8')); const sR = dR.placement.sessions.s
        check(outR.finish === 'stop' && bIssue !== undefined && sR.unresolved.some(x => x.threadId === bIssue.threadId && x.reason === 'target_not_confirmed' && x.generation === 1) && sR.target.threadId === dR.bindings.s.threadId && dR.bindings.s.threadId !== 'thread-A' && new Set([bIssue.threadId, sR.target.threadId, 'thread-A']).size === 3 && sR.unresolved.filter(x => x.reason === 'target_not_confirmed').length === 1,
          `adapter ${mode} reopen then C success retains old B unconfirmed issue and advances C consistently`, JSON.stringify({ out: outR.finish, oldB: bIssue?.threadId, unresolved: sR.unresolved, target: sR.target, binding: dR.bindings.s.threadId }))
      }
      {
        const fileF = join(dir, `adapter-${mode}-first.json`); const storeF = new BindingStore({ filePath: fileF }); await storeF.load()
        const cF = new SessionCoordinator(storeF); const mF = new PlacementManager({ store: storeF, coordinator: cF, scopeName: () => '' })
        const srvF = new Fake(); srvF.reply = ids => { srvF.emit('turn/completed', { threadId: ids.threadId, turn: { id: ids.turnId, status: 'failed', error: { message: 'boom' } } }) }
        const aF = createAdapter(srvF, { sessionCoordinator: cF, placementManager: mF, bindingsReady: async () => {} }, mode)
        await collect(aF, { sessionId: 'first', messages: [msg('first')] }); await new Promise(r => setTimeout(r, 20))
        const rawF = existsSync(fileF) ? readFileSync(fileF, 'utf8') : '{}'; let count = 0; try { const dF = JSON.parse(rawF); count = Object.values(dF.placement?.sessions ?? {}).reduce((n, sess) => n + sess.unresolved.filter(x => x.reason === 'target_not_confirmed').length, 0) } catch {}
        check(count === 0, `adapter ${mode} first-ever failure with no managed A records zero replacement candidates`, String(count))
      }
      if (mode === 'chat') {
        // Diagnostic persist failure must not replace original SERVER failure or emit another terminal.
        const fileD = join(dir, 'adapter-chat-diag-fail.json'); const storeD = new BindingStore({ filePath: fileD }); await storeD.load()
        await storeD.commitBinding({ sessionId: 's', binding: binding('thread-A', 'turn-A'), placement: session('thread-A', 'turn-A'), expectedPlacement: null })
        const coordD = new SessionCoordinator(storeD); const mgrD = new PlacementManager({ store: storeD, coordinator: coordD, scopeName: () => '' })
        mgrD.store.updatePlacement = async () => ({ ok: false, code: 'timeout' })
        const srvD = new Fake(); srvD.reply = ids => { srvD.emit('turn/completed', { threadId: ids.threadId, turn: { id: ids.turnId, status: 'failed', error: { message: 'boom' } } }) }
        const adD = createAdapter(srvD, { sessionCoordinator: coordD, placementManager: mgrD, bindingsReady: async () => {} }, mode); adD.importBindings(JSON.parse(readFileSync(fileD, 'utf8')).bindings)
        const outD = await collect(adD, { sessionId: 's', messages: [msg('first')] }); await new Promise(r => setTimeout(r, 20))
        const dD = JSON.parse(readFileSync(fileD, 'utf8')); const sD = dD.placement.sessions.s
        check(outD.code === 'SERVER' && outD.error.includes('turn failed') && sD.target.threadId === 'thread-A' && sD.unresolved.filter(x => x.reason === 'target_not_confirmed').length === 0 && srvD.calls.filter(c => c[0] === 'turn/start').length === 1,
          'adapter chat diagnostic write failure preserves original SERVER failure, emits one turn only and advances nothing', JSON.stringify({ outD, target: sD.target, unresolved: sD.unresolved, turns: srvD.calls.filter(c => c[0] === 'turn/start').length }))
      }
      for (const scenario of ['early-return', 'finish-return']) {
        const file3 = join(dir, `adapter-${mode}-${scenario}.json`); const store3 = new BindingStore({ filePath: file3 }); await store3.load()
        await store3.commitBinding({ sessionId: 's', binding: binding('thread-A', 'turn-A'), placement: session('thread-A', 'turn-A'), expectedPlacement: null })
        const coordinator3 = new SessionCoordinator(store3); const manager3 = new PlacementManager({ store: store3, coordinator: coordinator3, scopeName: () => '' })
        const srv = new Fake();
        const ad = createAdapter(srv, { sessionCoordinator: coordinator3, placementManager: manager3, bindingsReady: async () => {} }, mode)
        ad.importBindings(JSON.parse(readFileSync(file3, 'utf8')).bindings)
        const iterator = ad.stream({ model: 'offline', sessionId: 's', messages: [msg('first')] })
        let sawText = false; let sawFinish = false; let finishReason
        if (scenario === 'early-return') {
          while (true) { const step = await iterator.next(); if (step.done) break; if (step.value?.type === 'text-delta') { sawText = true; await iterator.return(); break } if (step.value?.type === 'finish') { sawFinish = true; finishReason = step.value.reason?.kind } }
        } else { while (true) { const step = await iterator.next(); if (step.done) break; if (step.value?.type === 'finish') { sawFinish = true; finishReason = step.value.reason?.kind; await iterator.return(); break } } }
        await new Promise(r => setTimeout(r, 20))
        const d3 = JSON.parse(readFileSync(file3, 'utf8')); const ss = d3.placement.sessions.s; const iss = ss.unresolved.filter(x => x.reason === 'target_not_confirmed'); const st = srv.calls.find(c => c[0] === 'thread/start')
        check(st !== undefined && iss.length === 1 && iss[0].threadId !== 'thread-A' && iss[0].generation === 1 && ss.target.threadId === 'thread-A' && d3.bindings.s.threadId === 'thread-A' && (scenario === 'early-return' ? (sawText && !sawFinish) : (sawFinish && finishReason === 'stop')),
          `adapter ${mode} ${scenario} records unique unconfirmed B while A binding/target remain uncommitted`, JSON.stringify({ issues: iss, target: ss.target, binding: d3.bindings.s }))
      }
      {
        // Normal replacement B success must not record B as unconfirmed.
        const fileN = join(dir, `adapter-${mode}-normal.json`); const storeN = new BindingStore({ filePath: fileN }); await storeN.load()
        await storeN.commitBinding({ sessionId: 's', binding: binding('thread-A', 'turn-A'), placement: session('thread-A', 'turn-A'), expectedPlacement: null })
        const coordN = new SessionCoordinator(storeN); const mgrN = new PlacementManager({ store: storeN, coordinator: coordN, scopeName: () => '' })
        const srvN = new Fake(); const adN = createAdapter(srvN, { sessionCoordinator: coordN, placementManager: mgrN, bindingsReady: async () => {} }, mode); adN.importBindings(JSON.parse(readFileSync(fileN, 'utf8')).bindings)
        const outN = await collect(adN, { sessionId: 's', messages: [msg('first')] }); const dN = JSON.parse(readFileSync(fileN, 'utf8'))
        check(outN.finish === 'stop' && dN.bindings.s.threadId !== 'thread-A' && dN.placement.sessions.s.target.threadId === dN.bindings.s.threadId && dN.placement.sessions.s.unresolved.filter(x => x.reason === 'target_not_confirmed').length === 0,
          `adapter ${mode} normal replacement B success advances binding+target without unconfirmed issue`, JSON.stringify({ out: outN.finish, binding: dN.bindings.s.threadId, target: dN.placement.sessions.s.target.threadId, unresolved: dN.placement.sessions.s.unresolved }))
      }
      {
        // Explicit cancellation after candidate B dispatch records B unconfirmed, A stays managed.
        const fileC = join(dir, `adapter-${mode}-cancel.json`); const storeC = new BindingStore({ filePath: fileC }); await storeC.load()
        await storeC.commitBinding({ sessionId: 's', binding: binding('thread-A', 'turn-A'), placement: session('thread-A', 'turn-A'), expectedPlacement: null })
        const coordC = new SessionCoordinator(storeC); const mgrC = new PlacementManager({ store: storeC, coordinator: coordC, scopeName: () => '' })
        const srvC = new Fake(); srvC.reply = () => {}; const ac = new AbortController()
        const adC = createAdapter(srvC, { sessionCoordinator: coordC, placementManager: mgrC, bindingsReady: async () => {} }, mode); adC.importBindings(JSON.parse(readFileSync(fileC, 'utf8')).bindings)
        let cancelCode; const pending = (async () => { try { for await (const _ of adC.stream({ model: 'offline', sessionId: 's', signal: ac.signal, messages: [msg('first')] })) { /* drain */ } } catch (error) { cancelCode = error?.code } })()
        await new Promise(r => setTimeout(r, 30)); ac.abort(); await pending; await new Promise(r => setTimeout(r, 20))
        const dC = JSON.parse(readFileSync(fileC, 'utf8')); const sC = dC.placement.sessions.s; const issC = sC.unresolved.filter(x => x.reason === 'target_not_confirmed')
        check(cancelCode === 'ABORTED' && srvC.calls.some(c => c[0] === 'thread/start') && issC.length === 1 && issC[0].generation === 1 && sC.target.threadId === 'thread-A' && dC.bindings.s.threadId === 'thread-A',
          `adapter ${mode} cancellation records unique unconfirmed B while A binding/target remain`, JSON.stringify({ cancelCode, issues: issC, target: sC.target, binding: dC.bindings.s }))
      }
    }
  }
  // Baseline old store performs a legal append on the same managed session while B evidence exists.
  {
    const oldAppend = new BaselineStore({ filePath: file }); const loadedA = await oldAppend.load(); const cur = loadedA.placement.sessions.s
    const nextSess = JSON.parse(JSON.stringify(cur)); nextSess.revision = cur.revision + 1; nextSess.target.lastTurnId = 'turn-A2'; nextSess.confirmedCurrent.lastTurnId = 'turn-A2'
    const appended = await oldAppend.commitBinding({ sessionId: 's', binding: binding('thread-A', 'turn-A2'), placement: nextSess, expectedPlacement: { revision: cur.revision, generation: cur.generation } }); const fl = await oldAppend.flush(); oldAppend.close?.()
    const raw = JSON.parse(readFileSync(file, 'utf8')); const sess = raw.placement.sessions.s
    check(appended.ok === true && fl.ok === true && sess.target.threadId === 'thread-A' && sess.target.lastTurnId === 'turn-A2' && sess.generation === 1 && raw.bindings.s.threadId === 'thread-A' && raw.bindings.s.lastTurnId === 'turn-A2' && sess.unresolved.some(x => x.threadId === 'thread-B' && x.reason === 'target_not_confirmed' && x.generation === 1) && Object.keys(raw.placement.inactive ?? {}).length === 0,
      'baseline old store legal same-session append updates A binding/target consistently and preserves B issue', JSON.stringify({ appended, flush: fl, target: sess.target, binding: raw.bindings.s }))
  }
  const reopened = new BindingStore({ filePath: file }); const re = await reopened.load()
  check(re.placementStatus === 'valid' && re.placement.sessions.s.unresolved.some(x => x.threadId === 'thread-B') && re.bindings.other?.threadId === 'thread-other' && re.bindings.s?.lastTurnId === 'turn-A2' && re.placement.sessions.s.target.lastTurnId === 'turn-A2', 'candidate reopen keeps baseline unrelated+append commits, matching target and B unconfirmed evidence')
  if (before.length === 0) failed += 1
} finally { rmSync(dir, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
