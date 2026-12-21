#!/usr/bin/env node
import { AgentActivityStore } from '../../lib/agent-activity-store.js'
const digest = 'a'.repeat(64)
const makeRow = i => ({ version: 1, sessionId: `s-${i}`, turn: 1, codexThreadId: 'th', codexTurnId: 'u', state: 'completed', startedAt: 1, completedAt: 2, steps: [], omittedSteps: 0 })
const rows = []
for (const N of [1, 201, 2001]) {
  for (const k of (N === 2001 ? [1, 2001] : [1])) {
    const map = new Map(); for (let i = 0; i < N; i += 1) map.set(`s-${i}:1`, makeRow(i))
    const domain = { table: () => ({ entries: () => map.entries(), put: async (key, value) => { map.set(key, value) } }) }
    global.gc?.(); const before = process.memoryUsage().heapUsed; const t0 = performance.now(); const store = new AgentActivityStore(domain); const bootMs = +(performance.now() - t0).toFixed(3); const bootHeap = process.memoryUsage().heapUsed - before
    const idleSamples = []
    for (let r = 0; r < 5; r += 1) { const t = performance.now(); const view = store.readSession('s-0'); idleSamples.push(+(performance.now() - t).toFixed(4)); if (view.turns.length !== 1) throw new Error('bad row') }
    let readT; let count = 0
    if (k === 1) { const t = performance.now(); for (let r = 0; r < 50; r += 1) { count = store.readSession('s-0').turns.length; } readT = +((performance.now() - t) / 50).toFixed(4) }
    else { const targets = Array.from({ length: N }, (_, i) => `s-${i}`); const t = performance.now(); for (const id of targets) count += store.readSession(id).turns.length; readT = +(performance.now() - t).toFixed(4) }
    rows.push({ N, k, bootMs, bootHeapDeltaBytes: bootHeap, idleReadAvgMs: +(idleSamples.reduce((a, b) => a + b, 0) / idleSamples.length).toFixed(4), readMs: readT, readMode: k === 1 ? 'single-session x50 avg' : 'all sessions total', scannedResultRows: count, node: process.version })
  }
}
console.log(JSON.stringify({ note: 'in-memory domain metrics for O(N) readSession scan only; not real JSON boot or end-to-end latency', rows }, null, 2))
