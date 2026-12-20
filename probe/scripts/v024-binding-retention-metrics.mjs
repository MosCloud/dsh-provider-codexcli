#!/usr/bin/env node
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const { loadBindings } = await import('../../lib/bindings.js')
const { BindingStore } = await import('../../lib/binding-store.js')
const { CodexChatAdapter } = await import('../../lib/adapter.js')
const dir = mkdtempSync(join(tmpdir(), 'dsh-step18-metrics-'))
const now = Date.now(); const old = now - 8 * 24 * 60 * 60 * 1000; const digest = 'a'.repeat(64)
const rows = []
try {
  for (const count of [100, 1000, 5000]) {
    const bindings = {}
    for (let i = 0; i < count; i += 1) bindings[`s-${i}`] = { threadId: `thread-${i}`, frontierMessageCount: 1, frontierDigest: digest, lastAnswerDigest: digest, lastTurnId: `turn-${i}`, lastUsed: i % 10 === 0 ? now : old }
    const file = join(dir, `${count}.json`); writeFileSync(file, JSON.stringify({ v: 2, bindings }))
    process.env.DSH_CODEXCLI_BINDINGS = file
    global.gc?.(); const before = process.memoryUsage().heapUsed; const t0 = performance.now(); const loaded = await loadBindings(now); const loadMs = +(performance.now() - t0).toFixed(2); const heapDeltaBytes = process.memoryUsage().heapUsed - before
    rows.push({ count, fileBytes: statSync(file).size, loaded: Object.keys(loaded).length, legacySevenDayWouldKeep: Math.ceil(count / 10), loadMs, heapDeltaBytes, elapsed: loadMs })
  }
  const productionRows = []
  for (const count of [100, 5000]) {
    const bindings = {}
    for (let i = 0; i < count; i += 1) bindings[`s-${i}`] = { threadId: `thread-${i}`, frontierMessageCount: 1, frontierDigest: digest, lastAnswerDigest: digest, lastTurnId: `turn-${i}`, lastUsed: old }
    const file = join(dir, `store-${count}.json`)
    writeFileSync(file, JSON.stringify({ v: 2, bindings, placement: { version: 1, revision: 1, sessions: {}, inactive: {}, inFlight: [] } }))
    global.gc?.(); const before = process.memoryUsage().heapUsed; const t0 = performance.now(); const store = new BindingStore({ filePath: file }); const loaded = await store.load(); const loadMs = +(performance.now() - t0).toFixed(2); const heapDeltaBytes = process.memoryUsage().heapUsed - before
    const runtime = { cwd: () => dir, sessionSurface: () => ({ mode: 'read-only', cwd: dir }), sessionRole: () => 'ordinary', idleRecycleMs: () => 3600000, maxThreads: () => 32, enabledModels: () => [], ensureServer: async () => ({}), threadSection: () => '' }
    const makeAdapter = mode => new CodexChatAdapter({ provider: mode === 'chat' ? 'codex-cli-work' : 'codex-cli-agent', displayName: 'offline', mode, serviceTier: 'default' }, () => ({}), {}, { ...runtime, sessionRole: () => mode === 'chat' ? 'ordinary' : 'subagent' }, 2000, { warn() {}, debug() {} })
    global.gc?.(); const importBefore = process.memoryUsage().heapUsed; const it0 = performance.now(); const wa = makeAdapter('chat'); const aa = makeAdapter('agent'); wa.importBindings(loaded.bindings); aa.importBindings(loaded.bindings); const importMs = +(performance.now() - it0).toFixed(2); const importHeap = process.memoryUsage().heapUsed - importBefore
    global.gc?.(); const recBefore = process.memoryUsage().heapUsed; const rt0 = performance.now(); wa.stateOf({ sessionId: 's-0' }); aa.stateOf({ sessionId: 's-0' }); const reclaimMs = +(performance.now() - rt0).toFixed(2); const reclaimHeap = process.memoryUsage().heapUsed - recBefore
    const workCache = wa.threads?.size ?? -1; const agentCache = aa.threads?.size ?? -1
    const bytesBefore = statSync(file).size; const ct0 = performance.now(); const commit = await store.commitBinding({ sessionId: 'unrelated-new', binding: { threadId: 'thread-new', frontierMessageCount: 1, frontierDigest: digest, lastAnswerDigest: digest, lastTurnId: 'turn-new', lastUsed: now } }); const commitMs = +(performance.now() - ct0).toFixed(2); const bytesAfter = statSync(file).size
    const reopened = new BindingStore({ filePath: file }); const re = await reopened.load()
    productionRows.push({ count, node: process.version, fileBytes: bytesBefore, loaded: Object.keys(loaded.bindings).length, loadMs, heapDeltaBytes, storeReadable: loaded.storeReadable,
      adapters: { importMs, importHeap, workCache, agentCache, reclaimMs, reclaimHeap }, commit: { ok: commit.ok, commitMs, bytesBefore, bytesAfter, reopenedLoaded: Object.keys(re.bindings).length, oldRetained: re.bindings['s-0'] !== undefined, unrelatedRetained: re.bindings['unrelated-new'] !== undefined } })
  }
  const managed = { count: 100, placementStatus: 'unknown', loaded: 0, commitOk: 0, fileBytes: 0, adapters: {}, commit: {} }
  {
    const file = join(dir, 'managed-100.json')
    const seed = new BindingStore({ filePath: file })
    await seed.load()
    const scope = { sectionName: 'DSH', historyName: 'DSH · 历史', sectionId: 'sec-dsh', historySectionId: 'sec-hist' }
    for (let i = 0; i < 100; i += 1) {
      const threadId = `managed-thread-${i}`; const lastTurnId = `managed-turn-${i}`
      const placement = { generation: 1, revision: 1, status: 'active', scope, target: { generation: 1, threadId, lastTurnId }, confirmedCurrent: { generation: 1, threadId, lastTurnId, sectionId: scope.sectionId }, pendingPromotion: null, pendingRetirements: [], unresolved: [] }
      const res = await seed.commitBinding({ sessionId: `managed-${i}`, binding: { threadId, frontierMessageCount: 1, frontierDigest: digest, lastAnswerDigest: digest, lastTurnId, lastUsed: old }, placement, expectedPlacement: null })
      if (res.ok) managed.commitOk += 1
    }
    const store = new BindingStore({ filePath: file }); const loaded = await store.load()
    managed.placementStatus = loaded.placementStatus; managed.loaded = Object.keys(loaded.bindings).length; managed.fileBytes = statSync(file).size
    const runtime = { cwd: () => dir, sessionSurface: () => ({ mode: 'read-only', cwd: dir }), idleRecycleMs: () => 3600000, maxThreads: () => 32, enabledModels: () => [], ensureServer: async () => ({}), threadSection: () => '' }
    const makeAdapter = mode => new CodexChatAdapter({ provider: mode === 'chat' ? 'codex-cli-work' : 'codex-cli-agent', displayName: 'offline', mode, serviceTier: 'default' }, () => ({}), {}, { ...runtime, sessionRole: () => mode === 'chat' ? 'ordinary' : 'subagent' }, 2000, { warn() {}, debug() {} })
    const wa = makeAdapter('chat'); const aa = makeAdapter('agent'); wa.importBindings(loaded.bindings); aa.importBindings(loaded.bindings); wa.stateOf({ sessionId: 'managed-0' }); aa.stateOf({ sessionId: 'managed-0' })
    managed.adapters = { workCacheAfterFirstStateOf: wa.threads?.size ?? -1, agentCacheAfterFirstStateOf: aa.threads?.size ?? -1 }
    const before = statSync(file).size; const commit = await store.commitBinding({ sessionId: 'unrelated-new', binding: { threadId: 'unrelated-thread', frontierMessageCount: 1, frontierDigest: digest, lastAnswerDigest: digest, lastTurnId: 'unrelated-turn', lastUsed: now } })
    const reopened = new BindingStore({ filePath: file }); const re = await reopened.load()
    managed.commit = { ok: commit.ok, bytesBefore: before, bytesAfter: statSync(file).size, reopenedStatus: re.placementStatus, reopenedLoaded: Object.keys(re.bindings).length, managedSessions: Object.keys(re.placement?.sessions ?? {}).filter(k => k.startsWith('managed-')).length, oldManaged0Retained: re.bindings['managed-0'] !== undefined }
  }
  console.log(JSON.stringify({ policy: 'A idle does not expire', allOverSevenDaysExceptEveryTenth: true, helperRows: rows, productionStoreRows: productionRows, managedPlacementRow: managed }, null, 2))
} finally { rmSync(dir, { recursive: true, force: true }) }
