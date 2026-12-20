#!/usr/bin/env node
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'; import * as storageJson from '@deepseek-ai/dsh-storage-json'; import Storage from '@deepseek-ai/dsh-storage'; import * as storageDomain from '@deepseek-ai/dsh-storage-domain'
import { AgentActivityStore, agentActivityDomain } from '../../lib/agent-activity-store.js'
const baselineRoot = process.env.STEP21_BASELINE_ROOT
let BaselineStore
if (baselineRoot) ({ AgentActivityStore: BaselineStore } = await import(`${baselineRoot}/lib/agent-activity-store.js`))
const dirBytes = dir => { let total = 0; for (const f of readdirSync(dir, { recursive: true })) { try { const s = statSync(join(dir, String(f))); if (s.isFile()) total += s.size } catch {} } return total }
async function boot(dir) { const ctx = new Context(); await ctx.plugin(Storage); await ctx.plugin(storageJson, { root: dir }); await ctx.plugin(storageDomain, { backend: 'json' }); const domain = await ctx.storageDomain.open(agentActivityDomain); return { ctx, domain } }
const instrument = domain => { const orig = domain.table.bind(domain); const counts = { put: 0, payloadBytes: 0 }; domain.table = name => { const base = orig(name); return { entries: () => base.entries(), put: async (k, v) => { await base.put(k, v); counts.put += 1; counts.payloadBytes += Buffer.byteLength(JSON.stringify(v)) } } }; return counts }
const ev = i => ({ id: `m-${i}`, kind: 'command', label: 'echo', state: i % 2 === 0 ? 'running' : 'completed', startedAt: 10 + i, ...(i % 2 === 1 ? { completedAt: 100 + i } : {}) })
const burst = async (Store, history, mode) => {
  const dir = mkdtempSync(join(tmpdir(), 'step21-metrics-')); try {
    const { ctx, domain } = await boot(dir); const counts = instrument(domain); const store = new Store(domain)
    for (let t = 1; t <= history; t += 1) { const id = { sessionId: `hist-${t}`, turn: 1, codexThreadId: 'h', codexTurnId: 'u', startedAt: 1 }; await store.startTurn(id); await store.applyStep({ ...id, at: 2, step: { id: 'a', kind: 'command', label: 'echo', state: 'running', startedAt: 2 } }); await store.finishTurn({ ...id, state: 'completed', at: 3 }) }
    counts.put = 0; counts.payloadBytes = 0; const id = { sessionId: 'measure', turn: 1, codexThreadId: 'm', codexTurnId: 'u1', startedAt: 1000 }
    const t0 = performance.now(); await store.startTurn(id)
    const paired = mode.startsWith('paired8')
    const events = paired
      ? Array.from({ length: 8 }, (_, i) => [
          { ...id, at: 1000 + i * 2, step: { id: `p-${i}`, kind: 'command', label: 'echo', state: 'running', startedAt: 1000 + i * 2 } },
          { ...id, at: 1001 + i * 2, step: { id: `p-${i}`, kind: 'command', label: 'echo', state: 'completed', startedAt: 1000 + i * 2, completedAt: 1001 + i * 2 } },
        ]).flat()
      : Array.from({ length: 18 }, (_, i) => ({ ...id, at: 1000 + i, step: ev(i) }))
    if (mode.endsWith('await') || mode === 'await') { for (const e of events) await store.applyStep(e) } else { await Promise.all(events.map(e => store.applyStep(e))) }
    await store.finishTurn({ ...id, state: 'completed', at: 2000 }); const ms = +(performance.now() - t0).toFixed(2)
    const out = { store: Store === BaselineStore ? 'baseline' : 'candidate', history, mode, puts: counts.put, payloadBytesSum: counts.payloadBytes, finalFileBytes: dirBytes(dir), elapsedMs: ms }
    await ctx.fiber.dispose(); return out
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
const rows = []
for (const history of [0, 200, 2000]) { rows.push(await burst(AgentActivityStore, history, 'burst')); rows.push(await burst(AgentActivityStore, history, 'await')) }
if (BaselineStore) rows.push(await burst(BaselineStore, 0, 'burst'))
rows.push(await burst(AgentActivityStore, 0, 'paired8-burst'))
if (BaselineStore) rows.push(await burst(BaselineStore, 0, 'paired8-burst'))
console.log(JSON.stringify({ node: process.version, baselineRoot: baselineRoot ?? null, note: 'payloadBytesSum is JSON payload sizes, not physical disk writes; finalFileBytes is isolated data dir size', rows }, null, 2))
