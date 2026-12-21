#!/usr/bin/env node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { writeFile as fsWriteFile } from 'node:fs/promises'
const { BindingStore } = await import('../../lib/binding-store.js'); const { SessionCoordinator } = await import('../../lib/session-coordinator.js'); const { PlacementManager } = await import('../../lib/placement-manager.js')
const dir = mkdtempSync(join(tmpdir(), 'dsh-step19-gate-')); let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const digest = 'a'.repeat(64); const scope = { sectionName: 'DSH', historyName: 'DSH · 历史', sectionId: 'sec-dsh', historySectionId: 'sec-hist' }; const now = Date.now()
const binding = (threadId, lastTurnId) => ({ threadId, frontierMessageCount: 1, frontierDigest: digest, lastAnswerDigest: digest, lastTurnId, lastUsed: now })
const session = (threadId, lastTurnId) => ({ generation: 1, revision: 1, status: 'active', scope, target: { generation: 1, threadId, lastTurnId }, confirmedCurrent: { generation: 1, threadId, lastTurnId, sectionId: scope.sectionId }, pendingPromotion: null, pendingRetirements: [], unresolved: [] })
const io = overrides => ({ readFile: async (...a) => (await import('node:fs/promises')).readFile(...a), mkdir: async (...a) => (await import('node:fs/promises')).mkdir(...a), writeFile: (...a) => fsWriteFile(...a), rename: async (...a) => (await import('node:fs/promises')).rename(...a), rm: async (...a) => (await import('node:fs/promises')).rm(...a), ...overrides })
const sleep = ms => new Promise(r => setTimeout(r, ms))
try {
  // Arm 1: B commit times out then underlying write lands successfully. Diagnostic observation must not mark B unconfirmed.
  {
    const file = join(dir, 'late-success.json'); let armed = false; let release; const gate = new Promise(r => { release = r })
    const store = new BindingStore({ filePath: file, timeoutMs: 40, io: io({ writeFile: async (p, d, o) => { await fsWriteFile(p, d, o); if (armed) { armed = false; await gate } } }) })
    await store.load(); await store.commitBinding({ sessionId: 's', binding: binding('thread-A', 'turn-A'), placement: session('thread-A', 'turn-A'), expectedPlacement: null })
    const cur = store.getPlacement('s'); const next = JSON.parse(JSON.stringify(cur)); next.revision = cur.revision + 1; next.generation = 2; next.target.generation = 2; next.target.threadId = 'thread-B'; next.target.lastTurnId = 'turn-B'; next.confirmedCurrent.generation = 2; next.confirmedCurrent.threadId = 'thread-B'; next.confirmedCurrent.lastTurnId = 'turn-B'
    armed = true; const commit = store.commitBinding({ sessionId: 's', binding: binding('thread-B', 'turn-B'), placement: next, expectedPlacement: { revision: cur.revision, generation: cur.generation } }); const ack = await commit
    const coordinator = new SessionCoordinator(store); const manager = new PlacementManager({ store, coordinator, scopeName: () => 'DSH' })
    const note = await manager.recordUnconfirmedCandidate({ sessionId: 's', candidateThreadId: 'thread-B', expected: { threadId: 'thread-A', lastTurnId: 'turn-A', generation: 1, revision: cur.revision } })
    release(); await store.waitForPersistFence('s'); await sleep(10); const doc = JSON.parse(readFileSync(file, 'utf8')); const sess = doc.placement.sessions.s
    check(!ack.ok && ack.code === 'timeout' && note.ok === false && String(note.detail).includes('still unknown') && sess.target.threadId === 'thread-B' && doc.bindings.s.threadId === 'thread-B' && sess.unresolved.filter(x => x.reason === 'target_not_confirmed').length === 0,
      'B commit timeout then late success becomes target with no false unconfirmed diagnostic from bounded observation', JSON.stringify({ ack, note, target: sess.target, unresolved: sess.unresolved }))
  }
  // Arm 2: B commit times out then underlying write fails within observation; fence settles, A still matches, diagnostic records B once.
  {
    const file = join(dir, 'late-failure.json'); let armed = false; let failWrite
    const store = new BindingStore({ filePath: file, timeoutMs: 40, io: io({ writeFile: async (p, d, o) => { if (armed) { armed = false; await new Promise((_, reject) => { failWrite = reject }) } await fsWriteFile(p, d, o) } }) })
    await store.load(); await store.commitBinding({ sessionId: 's', binding: binding('thread-A', 'turn-A'), placement: session('thread-A', 'turn-A'), expectedPlacement: null })
    const cur = store.getPlacement('s'); const next = JSON.parse(JSON.stringify(cur)); next.revision = cur.revision + 1; next.generation = 2; next.target.generation = 2; next.target.threadId = 'thread-B'; next.target.lastTurnId = 'turn-B'; next.confirmedCurrent.generation = 2; next.confirmedCurrent.threadId = 'thread-B'; next.confirmedCurrent.lastTurnId = 'turn-B'
    armed = true; const commit = store.commitBinding({ sessionId: 's', binding: binding('thread-B', 'turn-B'), placement: next, expectedPlacement: { revision: cur.revision, generation: cur.generation } }); const ack = await commit
    setTimeout(() => failWrite?.(new Error('disk write failed')), 5)
    const coordinator = new SessionCoordinator(store); const manager = new PlacementManager({ store, coordinator, scopeName: () => 'DSH' })
    const note = await manager.recordUnconfirmedCandidate({ sessionId: 's', candidateThreadId: 'thread-B', expected: { threadId: 'thread-A', lastTurnId: 'turn-A', generation: 1, revision: cur.revision } })
    const doc = JSON.parse(readFileSync(file, 'utf8')); const sess = doc.placement.sessions.s
    check(!ack.ok && ack.code === 'timeout' && note.ok === true && sess.target.threadId === 'thread-A' && doc.bindings.s.threadId === 'thread-A' && sess.unresolved.filter(x => x.threadId === 'thread-B' && x.reason === 'target_not_confirmed').length === 1,
      'B commit timeout then explicit write failure settles fence; A matching allows exactly one B unconfirmed diagnostic', JSON.stringify({ ack, note, target: sess.target, unresolved: sess.unresolved }))
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
