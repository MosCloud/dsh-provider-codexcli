#!/usr/bin/env node
import { Context } from '@deepseek-ai/cordis'; import TypertRegistry from '@deepseek-ai/dsh-typert-registry'; import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'; import Gateway from '@deepseek-ai/dsh-api-gateway'
import { AgentActivityStore } from '../../lib/agent-activity-store.js'; import { AgentActivityRemote } from '../../lib/agent-activity-remote.js'; import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }; const sleep = ms => new Promise(r => setTimeout(r, ms))
const rows = new Map(); let holdKey; let gate; let enteredResolve; let releaseResolve; const entered = new Promise(r => { enteredResolve = r })
const domain = { table: () => ({ entries: () => rows.entries(), put: async (k, v) => { if (holdKey === k) { holdKey = undefined; enteredResolve(); await gate } rows.set(k, v) } }) }
const store = new AgentActivityStore(domain); const authCtx = new Context(); await authCtx.plugin(TypertRegistry); await authCtx.plugin(RemoteAccess); await authCtx.plugin(Gateway, {})
let activeStore = store; new AgentActivityRemote(authCtx, () => activeStore)
const gateway = authCtx.get('typertGateway'); const remoteAccess = authCtx.get('remoteAccess')
const removePolicy = remoteAccess.registerPolicy('activity_guest', { bindings: () => [{ role: { name: 'activity-reader', resource: 'session', actions: ['codexCliAgentActivity/read', 'codexCliAgentActivity/readTurn'] }, resource: { kind: 'session', id: 'session-a' } }] })
const controller = new AbortController(); const peer = (id, principal) => ({ id, ctx: authCtx, principal, signal: controller.signal, interactions: 'none', dispose: async () => {} })
const invokeRead = (person, sessionId) => gateway.invoke({ namespace: 'codexCliAgentActivity', method: 'read', args: { request: { sessionId } }, peer: person })
try {
  const id = { sessionId: 'session-a', turn: 1, codexThreadId: 'th', codexTurnId: 'u' }; await store.startTurn({ ...id, startedAt: 1 })
  const guest = peer('guest-peer', { kind: 'activity_guest' }); const owner = peer('owner-peer', { kind: 'owner' })
  const warm = await invokeRead(guest, 'session-a'); check(warm.available === true && warm.turns.length === 1, 'Gateway guest bound to session-a reads its committed activity')
  let crossCode; try { await invokeRead(guest, 'session-b') } catch (e) { crossCode = e?.code }; check(crossCode === 'remote-access/denied', 'Gateway guest denied another session', String(crossCode))
  // Start a pending write on session-a and ensure Gateway request enters waiting before policy removal.
  gate = new Promise(r => { releaseResolve = r }); holdKey = 'session-a:1'; const writing = store.finishTurn({ ...id, state: 'completed', at: 2 }).catch(() => {}); await entered
  const single = (peer, turn) => gateway.invoke({ namespace:'codexCliAgentActivity', method:'readTurn', args:{ request:{ sessionId:'session-a', turn } }, peer })
  let barrierEnteredResolve; let barrierEntered = new Promise(r => { barrierEnteredResolve = r }); const originalCapture = store.captureReadBarrier.bind(store); store.captureReadBarrier = id2 => { barrierEnteredResolve?.(); barrierEnteredResolve = undefined; return originalCapture(id2) }
  let settled = false; let revokeError; const pendingRead = invokeRead(guest, 'session-a').then(v => { settled = true; return v }, e => { settled = true; revokeError = e; return { error: e?.code ?? String(e) } })
  await barrierEntered; const waitingBeforeRevoke = !settled
  barrierEntered = new Promise(r => { barrierEnteredResolve = r })
  const guestTurn = single(guest, 1).catch(remoteErrorOf)
  await barrierEntered
  removePolicy(); releaseResolve(); const result = await pendingRead
  const remoteFailure = remoteErrorOf(revokeError)
  check(waitingBeforeRevoke && result?.error === 'remote-access/denied' && remoteFailure?.code === 'remote-access/denied' && remoteFailure?.details?.action === 'codexCliAgentActivity/read', 'revocation while Gateway.read is waiting returns host RemoteError remote-access/denied after release', JSON.stringify({ waitingBeforeRevoke, result, remoteFailure }))
  const denied = await guestTurn
  check(denied.code === 'remote-access/denied' && denied.details?.action === 'codexCliAgentActivity/readTurn', 'Gateway.readTurn rechecks the exact action after the same barrier')
  await writing
  const ownerRead = await invokeRead(owner, 'session-a'); check(ownerRead.available === true && ownerRead.turns[0].state === 'completed', 'owner still reads latest committed completed turn after guest revoke')
  // Store replacement while a read waits must return unavailable, not read retired instance.
  await store.startTurn({ ...id, turn: 2, startedAt: 3 }); gate = new Promise(r => { releaseResolve = r }); holdKey = 'session-a:2'; const writing2 = store.finishTurn({ ...id, turn: 2, state: 'completed', at: 4 }).catch(() => {}); await entered
  barrierEntered = new Promise(r => { barrierEnteredResolve = r }); const replacing = invokeRead(owner, 'session-a'); await barrierEntered
  barrierEntered = new Promise(r => { barrierEnteredResolve = r })
  const retiringTurn = single(owner, 2)
  await barrierEntered
  activeStore = undefined; releaseResolve(); const afterReplace = await replacing
  const noTurn = await retiringTurn
  check(noTurn.available === false && noTurn.turns.length === 0, 'readTurn cannot return the retired store after waiting')
  check(afterReplace.available === false && afterReplace.turns.length === 0, 'store unmounted/replaced during read wait returns unavailable without reading retired store', JSON.stringify(afterReplace)); await writing2
} catch (error) { failed += 1; console.log('FAIL  unexpected', error?.stack ?? error) } finally { removePolicy() }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 100 ? 1 : failed === 0 ? 0 : 1
