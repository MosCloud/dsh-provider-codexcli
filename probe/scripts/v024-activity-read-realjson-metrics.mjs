#!/usr/bin/env node
import { mkdtempSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'; import * as storageJson from '@deepseek-ai/dsh-storage-json'; import Storage from '@deepseek-ai/dsh-storage'; import * as storageDomain from '@deepseek-ai/dsh-storage-domain'
import { AgentActivityStore, agentActivityDomain } from '../../lib/agent-activity-store.js'; import { AgentActivityRemote } from '../../lib/agent-activity-remote.js'
const sleep = ms => new Promise(r => setTimeout(r, ms)); const rows = []
async function boot(dir) { const ctx = new Context(); await ctx.plugin(Storage); await ctx.plugin(storageJson, { root: dir }); await ctx.plugin(storageDomain, { backend: 'json' }); const domain = await ctx.storageDomain.open(agentActivityDomain); return { ctx, domain } }
for (const history of [0, 200]) {
  const dir = mkdtempSync(join(tmpdir(), 'v024-read-realjson-')); try {
    const { ctx, domain } = await boot(dir); const orig = domain.table.bind(domain); let puts = 0; let heldKey; let enteredResolve; let releaseResolve
    let entered = new Promise(r => { enteredResolve = r }); let gate = new Promise(r => { releaseResolve = r })
    domain.table = name => { const base = orig(name); return { entries: () => base.entries(), put: async (k, v) => { if (heldKey === k) { heldKey = undefined; enteredResolve(); await gate } await base.put(k, v); puts += 1 } } }
    const store = new AgentActivityStore(domain)
    for (let t = 1; t <= history; t += 1) { const id = { sessionId: `hist-${t}`, turn: 1, codexThreadId: 'h', codexTurnId: 'u', startedAt: 1 }; await store.startTurn(id); await store.finishTurn({ ...id, state: 'completed', at: 2 }) }
    const a = { sessionId: 'A', turn: 1, codexThreadId: 'a', codexTurnId: 'u', startedAt: 1 }; const b = { sessionId: 'B', turn: 1, codexThreadId: 'b', codexTurnId: 'u', startedAt: 1 }
    await store.startTurn(a); await store.startTurn(b); await store.finishTurn({ ...a, state: 'completed', at: 2 })
    puts = 0
    // Block B's finish put on the real JSON backend.
    entered = new Promise(r => { enteredResolve = r }); gate = new Promise(r => { releaseResolve = r }); heldKey = 'B:1'
    const bWrite = store.finishTurn({ ...b, state: 'completed', at: 2 }); await entered
    const remote = new AgentActivityRemote(new Context(), () => store)
    const tNew0 = performance.now(); const newRead = remote.read({ sessionId: 'A' }); const newBeforeRelease = await Promise.race([newRead.then(v => ({ state: 'resolved', v })), sleep(40).then(() => ({ state: 'waiting' }))]); const newMs = +(performance.now() - tNew0).toFixed(2)
    let oldWasResolved = false; const oldFlush = store.flush().then(() => { oldWasResolved = true }); await sleep(15); const oldResolvedBeforeRelease = oldWasResolved
    releaseResolve(); await bWrite; await oldFlush
    rows.push({ history, N: history + 2, k: 1, backedScenario: 'B finish put blocked on real JSON; A idle read', newRemoteReadStateBeforeRelease: newBeforeRelease.state, newRemoteMs: newMs, newSawACompleted: newBeforeRelease.v?.turns?.[0]?.state === 'completed', oldGlobalFlushResolvedBeforeRelease: oldResolvedBeforeRelease, putsDuringScenario: puts, note: 'put count includes blocked B finish only; A read performs zero puts; N=2001 NOT RUN; heap NOT RUN' })
    await ctx.fiber.dispose()
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
console.log(JSON.stringify({ domain: 'real rc.5 JSON storageDomain (isolated tmpdir) + Remote internal direct; Gateway covered separately', node: process.version, rows }, null, 2))
