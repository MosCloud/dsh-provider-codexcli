#!/usr/bin/env node
// Step 3A: deterministic contract checks for BindingStore.
// No Codex process, no real model, no real user binding file.
import {
  mkdir as fsMkdir, readFile as fsReadFile, rename as fsRename,
  rm as fsRm, stat as fsStat, writeFile as fsWriteFile,
} from 'node:fs/promises'
import { rmSync } from 'node:fs'
import { join } from 'node:path'

import { BindingStore } from '../../lib/binding-store.js'

let failures = 0
function check(ok, label, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const dir = `/tmp/v011-store-contract-${process.pid}`
const filePath = join(dir, 'bindings.json')
rmSync(dir, { recursive: true, force: true })
await fsMkdir(dir, { recursive: true })

const NOW = 1_800_000_000_000
const digest = char => char.repeat(64)
function binding(threadId, turnId, lastUsed = NOW) {
  return {
    threadId,
    frontierMessageCount: 3,
    frontierDigest: digest('a'),
    lastAnswerDigest: digest('b'),
    lastTurnId: turnId,
    lastUsed,
  }
}
const scope = {
  sectionName: 'DSH', historyName: 'DSH · 历史',
  sectionId: 'sec-dsh', historySectionId: 'sec-hist',
}
const issue = { generation: 1, reason: 'store_recovery', at: NOW }
function session(overrides = {}) {
  const generation = overrides.generation ?? 1
  const threadId = overrides.threadId ?? 'thread-1'
  const lastTurnId = overrides.lastTurnId ?? 'turn-1'
  return {
    generation,
    revision: overrides.revision ?? 1,
    status: overrides.status ?? 'active',
    ...overrides.status === 'suspended' ? { suspendedReason: overrides.suspendedReason ?? 'scope_changed' } : {},
    scope: overrides.scope ?? scope,
    target: { generation, threadId, lastTurnId },
    confirmedCurrent: overrides.confirmedCurrent === undefined
      ? { generation, threadId, lastTurnId, sectionId: scope.sectionId }
      : overrides.confirmedCurrent,
    pendingPromotion: overrides.pendingPromotion ?? null,
    pendingRetirements: overrides.pendingRetirements ?? [],
    unresolved: overrides.unresolved ?? [issue],
  }
}
function deferredIo(overrides = {}) {
  return {
    readFile: (path, encoding) => fsReadFile(path, encoding),
    mkdir: async (path, options) => await fsMkdir(path, options),
    writeFile: (path, data, options) => fsWriteFile(path, data, options),
    rename: (from, to) => fsRename(from, to),
    rm: (path, options) => fsRm(path, options),
    ...overrides,
  }
}
async function readDoc() {
  return JSON.parse(await fsReadFile(filePath, 'utf8'))
}
async function writeDoc(doc) {
  await fsWriteFile(filePath, JSON.stringify(doc, null, 2), { mode: 0o600 })
}
async function freshStore(overrides = {}) {
  return new BindingStore({
    filePath,
    now: () => NOW,
    timeoutMs: 500,
    ...overrides,
  })
}

// 1. Missing file -> empty writable state; legacy binding-only commit.
{
  rmSync(filePath, { force: true })
  const store = await freshStore()
  const loaded = await store.load()
  check(loaded.storeReadable && loaded.placementStatus === 'missing'
    && loaded.placement === null && Object.keys(loaded.bindings).length === 0,
  'missing file loads as empty writable state')
  const ack = await store.commitBinding({ sessionId: 'legacy', binding: binding('thread-l', 'turn-l') })
  const doc = await readDoc()
  const mode = (await fsStat(filePath)).mode & 0o777
  check(ack.ok && ack.sessionId === 'legacy' && ack.bindingThreadId === 'thread-l'
    && ack.bindingLastTurnId === 'turn-l'
    && ack.placementRevision === null && ack.sessionRevision === null
    && ack.fileRevision === 1 && doc.v === 2 && doc.placement === undefined
    && Object.hasOwn(doc.bindings, 'legacy') && mode === 0o600,
  'legacy commit writes pure v2 document atomically with mode 0600',
  JSON.stringify({ ack, mode: mode.toString(8) }))
  const reopened = await freshStore()
  const restored = await reopened.load()
  check(restored.bindings.legacy?.threadId === 'thread-l'
    && JSON.stringify(restored.bindings.legacy) === JSON.stringify(doc.bindings.legacy),
  'a fresh store reads the committed legacy binding')
}

// 2. First managed commit + strict per-session/joint invariants.
{
  rmSync(filePath, { force: true })
  const store = await freshStore()
  await store.load()
  const bad = await store.commitBinding({
    sessionId: 'a',
    binding: binding('thread-a', 'turn-a'),
    placement: session({ threadId: 'other', lastTurnId: 'turn-x' }),
    expectedPlacement: null,
  })
  check(!bad.ok && bad.code === 'invalid', 'managed commit rejects placement target not matching binding')
  const ack = await store.commitBinding({
    sessionId: 'a',
    binding: binding('thread-a', 'turn-a'),
    placement: session({ threadId: 'thread-a', lastTurnId: 'turn-a', revision: 1 }),
    expectedPlacement: null,
  })
  const doc = await readDoc()
  check(ack.ok && ack.sessionId === 'a' && ack.bindingThreadId === 'thread-a'
    && ack.bindingLastTurnId === 'turn-a'
    && ack.placementRevision === 1 && ack.sessionRevision === 1
    && ack.placementGeneration === 1 && ack.fileRevision === 1 && ack.persistedAt === NOW
    && doc.placement?.version === 1
    && doc.placement.sessions.a?.target.threadId === 'thread-a',
  'first managed commit atomically creates binding + placement revision 1', JSON.stringify(ack))
  const stale = await store.commitBinding({
    sessionId: 'b',
    binding: binding('thread-b', 'turn-b'),
    placement: session({ threadId: 'thread-b', lastTurnId: 'turn-b', revision: 1 }),
    expectedPlacement: null,
  })
  check(stale.ok, 'a second independent session can start from expectedPlacement null',
    JSON.stringify(stale))
  const currentA = store.getPlacement('a')
  const staleA = await store.commitBinding({
    sessionId: 'a',
    binding: binding('thread-a2', 'turn-a2'),
    placement: session({ generation: 2, threadId: 'thread-a2', lastTurnId: 'turn-a2', revision: 2,
      confirmedCurrent: null }),
    expectedPlacement: { revision: 0, generation: 1 },
  })
  check(!staleA.ok && staleA.code === 'stale', 'wrong expected per-session revision is stale')
  const appendA = await store.commitBinding({
    sessionId: 'a',
    binding: binding('thread-a', 'turn-a2'),
    placement: session({ threadId: 'thread-a', lastTurnId: 'turn-a2', revision: 2 }),
    expectedPlacement: { revision: currentA.revision, generation: currentA.generation },
  })
  check(appendA.ok && appendA.sessionId === 'a' && appendA.bindingThreadId === 'thread-a'
    && appendA.bindingLastTurnId === 'turn-a2'
    && appendA.sessionRevision === 2 && appendA.placementRevision === 3
    && appendA.placementGeneration === 1 && appendA.fileRevision === 3,
    'unrelated session B did not stale A; A reuses its per-session revision despite global revision drift',
    JSON.stringify(appendA))
  const staleAgain = await store.updatePlacement({
    sessionId: 'a',
    expectedPlacement: { revision: 1, generation: 1 },
    placement: session({ threadId: 'thread-a', lastTurnId: 'turn-a2', revision: 2 }),
  })
  check(!staleAgain.ok && staleAgain.code === 'stale', 'stale updatePlacement is rejected')
  const mismatch = await store.commitBinding({
    sessionId: 'a',
    binding: binding('thread-a', 'turn-a2'),
    expectedPlacement: null,
  })
  check(!mismatch.ok && mismatch.code === 'invalid', 'binding-only commit cannot bypass an existing placement')
}

// 3. Journal before any session/placement; resource conflicts and remove.
{
  rmSync(filePath, { force: true })
  const store = await freshStore()
  await store.load()
  const token = 'stage-token-1'
  const added = await store.commitBinding({
    sessionId: 'legacy-journal',
    binding: binding('thread-j', 'turn-j'),
  })
  const journal = await store.updateJournal({
    journal: {
      add: {
        token,
        kind: 'move',
        purpose: 'stage',
        threadId: 'thread-candidate',
        sourceSectionId: null,
        targetSectionId: 'sec-hist',
        startedAt: NOW,
      },
    },
  })
  check(added.ok && journal.ok && journal.placementRevision === 1
    && store.getInFlight().length === 1 && store.getInFlight()[0].threadId === 'thread-candidate',
  'journal can exist without any PlacementSession/binding and persists independently',
  JSON.stringify({ added, journal }))
  const conflict = await store.updateJournal({
    journal: {
      add: {
        token: 'stage-token-2', kind: 'move', purpose: 'stage', threadId: 'thread-candidate',
        sourceSectionId: null, targetSectionId: 'sec-hist', startedAt: NOW,
      },
    },
  })
  check(!conflict.ok && conflict.code === 'stale', 'journal rejects a second unresolved move for the same thread')
  const removed = await store.updateJournal({ journal: { removeToken: token } })
  const missing = await store.updateJournal({ journal: { removeToken: token } })
  check(removed.ok && store.getInFlight().length === 0 && !missing.ok && missing.code === 'stale',
    'journal remove is exact and a missing token is stale')
  const create = await store.updateJournal({
    journal: { add: { token: 'create-1', kind: 'create', sectionName: 'DSH', startedAt: NOW } },
  })
  const createConflict = await store.updateJournal({
    journal: { add: { token: 'create-2', kind: 'create', sectionName: 'DSH', startedAt: NOW } },
  })
  check(create.ok && !createConflict.ok && createConflict.code === 'stale',
    'journal rejects a concurrent unresolved create for the same section name')
}

// 4. Write failure does not publish or fake an ack; later write succeeds.
{
  rmSync(filePath, { force: true })
  let failRename = true
  const store = await freshStore({
    io: deferredIo({
      rename: async (from, to) => {
        if (failRename) {
          failRename = false
          throw Object.assign(new Error('simulated rename failure'), { code: 'EACCES' })
        }
        await fsRename(from, to)
      },
    }),
  })
  await store.load()
  const failed = await store.commitBinding({ sessionId: 'failed', binding: binding('thread-f', 'turn-f') })
  check(!failed.ok && failed.code === 'write_failed' && Object.keys(store.getBindings()).length === 0,
    'rename failure returns write_failed without publishing authoritative state', JSON.stringify(failed))
  const failedFlush = await store.flush()
  check(!failedFlush.ok && failedFlush.code === 'write_failed',
    'flush after a definite rename failure reports that failure, not success', JSON.stringify(failedFlush))
  const retried = await store.commitBinding({ sessionId: 'failed', binding: binding('thread-f', 'turn-f') })
  check(retried.ok && store.getBindings().failed?.threadId === 'thread-f',
    'a later commit succeeds against the unchanged authoritative state after write failure')
  check((await store.flush()).ok, 'flush reports success after the later real commit')
}

// 5. Caller timeout leaves a fence; late success merges before an unrelated Y write.
{
  rmSync(filePath, { force: true })
  let gateResolve
  const gate = new Promise(resolve => { gateResolve = resolve })
  let delayed = false
  const store = await freshStore({
    timeoutMs: 40,
    io: deferredIo({
      writeFile: async (path, data, options) => {
        await fsWriteFile(path, data, options)
        if (!delayed) {
          delayed = true
          await gate
        }
      },
    }),
  })
  await store.load()
  const xPromise = store.commitBinding({ sessionId: 'x', binding: binding('thread-x', 'turn-x') })
  const xAck = await xPromise
  check(!xAck.ok && xAck.code === 'timeout' && store.isPersistFenced('x')
    && store.getBindings().x === undefined,
  'timeout returns unknown, fences X and does not publish before the underlying write settles',
  JSON.stringify(xAck))
  const yPromise = store.commitBinding({ sessionId: 'y', binding: binding('thread-y', 'turn-y') })
  await sleep(10)
  gateResolve()
  const yAck = await yPromise
  await store.waitForPersistFence('x')
  check(yAck.ok && yAck.sessionId === 'y' && store.getBindings().x?.threadId === 'thread-x'
    && store.getBindings().y?.threadId === 'thread-y',
  'late X success is merged; queued unrelated Y is applied on top of the authoritative snapshot',
  JSON.stringify({ yAck, keys: Object.keys(store.getBindings()) }))
  const doc = await readDoc()
  check(doc.bindings.x?.threadId === 'thread-x' && doc.bindings.y?.threadId === 'thread-y'
    && !store.isPersistFenced('x'),
  'the merged X+Y document is on disk and the X fence clears after settlement')
  const reopened = await freshStore()
  const loaded = await reopened.load()
  check(loaded.bindings.x?.threadId === 'thread-x' && loaded.bindings.y?.threadId === 'thread-y',
    'a fresh store reads both sessions after late-X merge')
}

// 5b. An old expected-placement write queued for the SAME session while X is
//     in flight must see X's late success and return stale, never overwrite it.
{
  rmSync(filePath, { force: true })
  let hold = false
  let reachWrite
  const reached = new Promise(resolve => { reachWrite = resolve })
  let releaseWrite
  const gate = new Promise(resolve => { releaseWrite = resolve })
  const store = await freshStore({
    timeoutMs: 40,
    io: deferredIo({
      writeFile: async (path, data, options) => {
        await fsWriteFile(path, data, options)
        if (hold) {
          hold = false
          reachWrite()
          await gate
        }
      },
    }),
  })
  await store.load()
  const seed = await store.commitBinding({
    sessionId: 'x', binding: binding('thread-x', 'turn-1'),
    placement: session({ threadId: 'thread-x', lastTurnId: 'turn-1' }),
    expectedPlacement: null,
  })
  hold = true
  const latePromise = store.commitBinding({
    sessionId: 'x', binding: binding('thread-x', 'turn-2'),
    placement: session({ threadId: 'thread-x', lastTurnId: 'turn-2', revision: 2 }),
    expectedPlacement: { revision: 1, generation: 1 },
  })
  await reached
  const late = await latePromise
  const oldPromise = store.commitBinding({
    sessionId: 'x', binding: binding('thread-x', 'turn-old'),
    placement: session({ threadId: 'thread-x', lastTurnId: 'turn-old', revision: 2 }),
    expectedPlacement: { revision: 1, generation: 1 },
  })
  releaseWrite()
  const old = await oldPromise
  await store.waitForPersistFence('x')
  const current = store.getPlacement('x')
  check(seed.ok && !late.ok && late.code === 'timeout'
    && !old.ok && old.code === 'stale'
    && current?.revision === 2 && current.target.lastTurnId === 'turn-2'
    && store.getBindings().x?.lastTurnId === 'turn-2'
    && Object.hasOwn(JSON.parse(await fsReadFile(filePath, 'utf8')).bindings, 'x'),
  'same-session old expected write queued across a timed-out X success returns stale and never overwrites turn-2',
  JSON.stringify({ seed, late, old, current, stored: store.getBindings().x }))
}

// 6. Expired binding moves placement session to independent inactive archive.
{
  rmSync(filePath, { force: true })
  const expiredBinding = binding('thread-b', 'turn-b', NOW - 8 * 24 * 60 * 60 * 1000)
  const generation2 = session({
    generation: 2,
    revision: 3,
    threadId: 'thread-b',
    lastTurnId: 'turn-b',
    confirmedCurrent: { generation: 1, threadId: 'thread-a', lastTurnId: 'turn-a', sectionId: scope.sectionId },
    pendingRetirements: [{
      threadId: 'thread-a', retiredGeneration: 1, expectedTurnId: 'turn-a',
      expectedStatus: 'completed', sectionId: scope.sectionId, historySectionId: scope.historySectionId,
    }],
  })
  await writeDoc({
    v: 2,
    bindings: { expired: expiredBinding, live: binding('thread-live', 'turn-live') },
    placement: {
      version: 1, revision: 3, sessions: { expired: generation2 },
      inactive: {},
      inFlight: [],
    },
  })
  const store = await freshStore()
  const loaded = await store.load()
  check(loaded.storeReadable && loaded.placementStatus === 'valid'
    && loaded.bindings.expired?.threadId === 'thread-b' && loaded.bindings.live !== undefined
    && loaded.placement?.sessions.expired?.target.threadId === 'thread-b'
    && Object.keys(loaded.placement?.inactive ?? {}).length === 0
    && loaded.placement?.sessions.expired?.confirmedCurrent?.threadId === 'thread-a',
  'idle binding older than seven days stays live with its placement and pending retirement evidence under policy A',
  JSON.stringify({ keys: Object.keys(loaded.bindings), inactive: Object.keys(loaded.placement?.inactive ?? {}) }))
  const unrelated = await store.commitBinding({ sessionId: 'live2', binding: binding('thread-l2', 'turn-l2') })
  const doc = await readDoc()
  check(unrelated.ok === true && doc.bindings.live2 !== undefined
    && doc.placement.sessions.expired?.target.threadId === 'thread-b'
    && doc.placement.sessions.expired?.pendingRetirements?.[0]?.threadId === 'thread-a'
    && doc.placement.sessions.expired?.confirmedCurrent?.threadId === 'thread-a'
    && Object.keys(doc.placement.inactive ?? {}).length === 0
    && doc.bindings.expired?.threadId === 'thread-b',
  'unrelated successful write preserves the idle binding, pending retirement evidence and active placement unchanged', JSON.stringify({ unrelated, keys: Object.keys(doc.bindings), session: doc.placement.sessions.expired }))
  const newLifecycle = await store.commitBinding({
    sessionId: 'expired', binding: binding('thread-new-exp', 'turn-new-exp'),
    placement: session({ threadId: 'thread-new-exp', lastTurnId: 'turn-new-exp' }),
    expectedPlacement: null,
  })
  const after = await readDoc()
  check(newLifecycle.ok === false && newLifecycle.code === 'stale'
    && after.placement.sessions.expired?.target.threadId === 'thread-b'
    && after.bindings.expired?.threadId === 'thread-b'
    && Object.keys(after.placement.inactive ?? {}).length === 0,
  'old idle binding cannot be silently replaced by a new lifecycle without matching placement evidence',
  JSON.stringify({ newLifecycle, session: after.placement.sessions.expired }))
  const reopened = await freshStore(); const again = await reopened.load()
  check(again.placement?.sessions.expired?.target.threadId === 'thread-b'
    && again.bindings.expired?.threadId === 'thread-b' && again.bindings.live2 !== undefined
    && Object.keys(again.placement?.inactive ?? {}).length === 0,
  'reopen after unrelated write still loads the eight-day managed binding and placement unchanged')
}

// 6b. Historical legitimate binding_expired inactive records remain inert across load/write/reopen.
{
  rmSync(filePath, { force: true })
  const rawPlacement = {
    version: 1, revision: 5, sessions: {},
    inactive: {
      'old:2': {
        archiveId: 'old:2', sessionId: 'old', generation: 2, scope,
        reason: 'binding_expired', preserved: { pendingPromotion: null, pendingRetirements: [{ threadId: 'thread-old', retiredGeneration: 1, expectedTurnId: 'turn-old', expectedStatus: 'completed', sectionId: scope.sectionId, historySectionId: scope.historySectionId }] }, issues: [], archivedAt: NOW,
      },
    },
    inFlight: [],
  }
  await writeDoc({ v: 2, bindings: { live: binding('thread-live', 'turn-live') }, placement: rawPlacement })
  const store = await freshStore(); const loaded = await store.load()
  check(loaded.placement?.inactive['old:2']?.reason === 'binding_expired' && loaded.bindings.old === undefined && loaded.placement?.sessions.old === undefined,
    'historical legitimate binding_expired inactive loads inert with no revived binding')
  const commit = await store.commitBinding({ sessionId: 'live2', binding: binding('thread-l2', 'turn-l2') })
  const doc = await readDoc()
  check(commit.ok && doc.placement.inactive['old:2']?.preserved.pendingRetirements[0]?.threadId === 'thread-old' && doc.bindings.old === undefined,
    'unrelated commit preserves historical inactive record intact and never revives old binding')
  const reopened = await freshStore(); const again = await reopened.load()
  check(again.placement?.inactive['old:2']?.preserved.pendingRetirements[0]?.threadId === 'thread-old' && again.bindings.old === undefined && again.bindings.live2 !== undefined,
    'reopen keeps historical inactive intact while current live bindings remain usable')
}

// 7. Corrupt placement subtree is preserved raw; binding-only writes remain possible.
{
  rmSync(filePath, { force: true })
  const rawPlacement = { version: 99, opaque: ['keep-me'] }
  await writeDoc({ v: 2, bindings: { old: binding('thread-old', 'turn-old') }, placement: rawPlacement })
  const store = await freshStore()
  const loaded = await store.load()
  check(loaded.storeReadable && loaded.placementStatus === 'unknown_version'
    && loaded.bindings.old?.threadId === 'thread-old' && loaded.placement === null,
  'unknown placement version disables management but keeps valid bindings readable')
  const refusedPlacement = await store.commitBinding({
    sessionId: 'new-managed',
    binding: binding('thread-new', 'turn-new'),
    placement: session({ threadId: 'thread-new', lastTurnId: 'turn-new' }),
    expectedPlacement: null,
  })
  const legacy = await store.commitBinding({ sessionId: 'new-legacy', binding: binding('thread-legacy', 'turn-legacy') })
  const doc = await readDoc()
  check(!refusedPlacement.ok && refusedPlacement.code === 'unavailable'
    && legacy.ok && JSON.stringify(doc.placement) === JSON.stringify(rawPlacement)
    && doc.bindings['new-legacy']?.threadId === 'thread-legacy',
  'placement write is refused while a binding-only write preserves the raw unknown placement unchanged',
  JSON.stringify({ refusedPlacement, placement: doc.placement }))
}

// 8. Whole-file corruption is read-only: no empty overwrite.
{
  const corrupt = '{not json'
  await fsWriteFile(filePath, corrupt, { mode: 0o600 })
  const store = await freshStore()
  const loaded = await store.load()
  const refused = await store.commitBinding({ sessionId: 'x', binding: binding('thread-x', 'turn-x') })
  const after = await fsReadFile(filePath, 'utf8')
  check(!loaded.storeReadable && loaded.placementStatus === 'read_failed'
    && !refused.ok && refused.code === 'unavailable' && after === corrupt,
  'unreadable top-level file blocks writes and leaves the original bytes untouched')
}

// 9. close/flush and placement-only snapshot invariants.
{
  rmSync(filePath, { force: true })
  const store = await freshStore()
  await store.load()
  const first = await store.commitBinding({
    sessionId: 's', binding: binding('thread-s', 'turn-s'),
    placement: session({ threadId: 'thread-s', lastTurnId: 'turn-s' }), expectedPlacement: null,
  })
  const before = await store.flush()
  const current = store.getPlacement('s')
  const badRev = await store.updatePlacement({
    sessionId: 's',
    expectedPlacement: { revision: current.revision, generation: current.generation },
    placement: session({ threadId: 'thread-s', lastTurnId: 'turn-s', revision: 3 }),
  })
  const good = await store.updatePlacement({
    sessionId: 's',
    expectedPlacement: { revision: current.revision, generation: current.generation },
    placement: session({ threadId: 'thread-s', lastTurnId: 'turn-s', revision: current.revision + 1 }),
  })
  check(first.ok && before.ok && !badRev.ok && badRev.code === 'invalid'
    && good.ok && good.sessionId === 's' && good.bindingThreadId === 'thread-s'
    && good.bindingLastTurnId === 'turn-s' && good.sessionRevision === current.revision + 1
    && good.placementGeneration === current.generation,
  'flush is read-only and placement-only updates require revision+1 with matching target')
  store.close()
  const closed = await store.commitBinding({ sessionId: 'closed', binding: binding('thread-c', 'turn-c') })
  const afterFlush = await store.flush()
  check(!closed.ok && closed.code === 'closed' && afterFlush.ok,
    'closed store refuses new commits but flush can still drain')
}

// 10. A rename that applied before reporting EIO is confirmed by readback and
//     accepted; it must not be mislabeled as a failed write that a later Y erases.
{
  rmSync(filePath, { force: true })
  let injectApplyThenThrow = true
  const store = await freshStore({
    io: deferredIo({
      rename: async (from, to) => {
        await fsRename(from, to)
        if (injectApplyThenThrow) {
          injectApplyThenThrow = false
          throw Object.assign(new Error('rename applied but reported EIO'), { code: 'EIO' })
        }
      },
    }),
  })
  await store.load()
  const x = await store.commitBinding({ sessionId: 'x', binding: binding('thread-x', 'turn-x') })
  const y = await store.commitBinding({ sessionId: 'y', binding: binding('thread-y', 'turn-y') })
  const doc = await readDoc()
  check(x.ok && x.sessionId === 'x' && x.bindingThreadId === 'thread-x' && x.bindingLastTurnId === 'turn-x'
    && x.fileRevision === 1 && y.ok && y.sessionId === 'y' && y.bindingThreadId === 'thread-y'
    && y.bindingLastTurnId === 'turn-y' && y.fileRevision === 2
    && doc.bindings.x?.threadId === 'thread-x' && doc.bindings.y?.threadId === 'thread-y',
  'rename-applied-then-EIO is readback-confirmed; Y is merged on X rather than overwriting it',
  JSON.stringify({ x, y, keys: Object.keys(doc.bindings) }))
}

// 11. When rename outcome and readback cannot establish authority, freeze all
//     writes (including queued/immediate Y) without publishing; restart recovers disk.
{
  rmSync(filePath, { force: true })
  let applyThenThrow = false
  let failNextRead = false
  let writeAttempts = 0
  const store = await freshStore({
    io: deferredIo({
      rename: async (from, to) => {
        await fsRename(from, to)
        if (applyThenThrow) {
          applyThenThrow = false
          throw Object.assign(new Error('rename applied but readback will be unavailable'), { code: 'EIO' })
        }
      },
      writeFile: async (...args) => {
        writeAttempts += 1
        await fsWriteFile(...args)
      },
      readFile: async (path, encoding) => {
        if (failNextRead) {
          failNextRead = false
          throw Object.assign(new Error('readback EIO'), { code: 'EIO' })
        }
        return await fsReadFile(path, encoding)
      },
    }),
  })
  await store.load()
  applyThenThrow = true
  failNextRead = true
  const x = await store.commitBinding({ sessionId: 'x', binding: binding('thread-x', 'turn-x') })
  const diskAfterX = await fsReadFile(filePath, 'utf8')
  const attemptsAfterX = writeAttempts
  const flush = await store.flush()
  const y = await store.commitBinding({ sessionId: 'y', binding: binding('thread-y', 'turn-y') })
  const diskAfterY = await fsReadFile(filePath, 'utf8')
  check(!x.ok && x.code === 'unknown' && !store.isReadable()
    && store.getBindings().x === undefined && !flush.ok && flush.code === 'unknown',
  'unknown rename outcome reports unknown, freezes the store, publishes nothing and flush stays truthful',
  JSON.stringify({ x, flush, reachable: store.isReadable() }))
  check(!y.ok && y.code === 'unavailable' && writeAttempts === attemptsAfterX
    && diskAfterY === diskAfterX && JSON.parse(diskAfterX).bindings.x?.threadId === 'thread-x',
  'after unknown, subsequent writes (including queued) never touch disk; applied X remains recoverable on disk')
  const restarted = await freshStore()
  const loaded = await restarted.load()
  check(loaded.bindings.x?.threadId === 'thread-x' && loaded.bindings.y === undefined,
    'a new store instance recovers the disk-confirmed X after the frozen owner hands off')
}

// 11b. Queued BEFORE the unknown outcome: X's rename applies and remains
//      pending while Y and a journal update are already enqueued behind it.
//      X's readback then fails -> unknown; the queued tasks must be refused
//      at dequeue time (this catches removing the out-of-queue frozen check).
{
  rmSync(filePath, { force: true })
  let releaseRename
  const gate = new Promise(resolve => { releaseRename = resolve })
  let reachedRenameResolve
  const reachedRename = new Promise(resolve => { reachedRenameResolve = resolve })
  let firstRename = true
  let failInspectRead = false
  let writeAttempts = 0
  const store = await freshStore({
    timeoutMs: 500,
    io: deferredIo({
      rename: async (from, to) => {
        await fsRename(from, to)
        if (firstRename) {
          firstRename = false
          reachedRenameResolve()
          await gate
          throw Object.assign(new Error('queued-unknown: rename applied then reported EIO'), { code: 'EIO' })
        }
      },
      readFile: async (path, encoding) => {
        if (failInspectRead) {
          failInspectRead = false
          throw Object.assign(new Error('queued-unknown: readback EIO'), { code: 'EIO' })
        }
        return await fsReadFile(path, encoding)
      },
      writeFile: async (...args) => {
        writeAttempts += 1
        await fsWriteFile(...args)
      },
    }),
  })
  await store.load()
  failInspectRead = true
  const xPromise = store.commitBinding({ sessionId: 'x', binding: binding('thread-x', 'turn-x') })
  await reachedRename
  const yPromise = store.commitBinding({ sessionId: 'y', binding: binding('thread-y', 'turn-y') })
  const journalPromise = store.updateJournal({
    journal: {
      add: {
        token: 'queued-journal-token', kind: 'move', purpose: 'stage', threadId: 'thread-j',
        sourceSectionId: null, targetSectionId: 'sec-hist', startedAt: NOW,
      },
    },
  })
  releaseRename()
  const [x, y, journal] = await Promise.all([xPromise, yPromise, journalPromise])
  const diskAfter = await fsReadFile(filePath, 'utf8')
  const parsed = JSON.parse(diskAfter)
  const attemptsAfterUnknown = writeAttempts
  const z = await store.commitBinding({ sessionId: 'z', binding: binding('thread-z', 'turn-z') })
  const flush = await store.flush()
  check(!x.ok && x.code === 'unknown' && !y.ok && y.code === 'unavailable'
    && !journal.ok && journal.code === 'unavailable' && !z.ok && z.code === 'unavailable'
    && writeAttempts === 1 && attemptsAfterUnknown === 1,
  'unknown outcome rejects already-queued Y/journal at dequeue and immediate Z with zero further writes',
  JSON.stringify({ x: x.code, y: y.code, journal: journal.code, z: z.code, writeAttempts }))
  check(parsed.bindings.x?.threadId === 'thread-x' && parsed.bindings.y === undefined
    && parsed.bindings.z === undefined && parsed.placement === undefined
    && !flush.ok,
  'queued Y/journal never reached disk: only applied X remains, no placement/journal, flush not successful',
  JSON.stringify({ keys: Object.keys(parsed.bindings), placement: parsed.placement, flush }))
}

// 12. Flush after a caller-visible timeout stays timeout even if the late write
//     eventually succeeds and becomes authoritative.
{
  rmSync(filePath, { force: true })
  let release
  const gate = new Promise(resolve => { release = resolve })
  let reachedResolve
  const reached = new Promise(resolve => { reachedResolve = resolve })
  let hold = true
  const store = await freshStore({
    timeoutMs: 40,
    io: deferredIo({
      writeFile: async (path, data, options) => {
        await fsWriteFile(path, data, options)
        if (hold) {
          hold = false
          reachedResolve()
          await gate
        }
      },
    }),
  })
  await store.load()
  const xPromise = store.commitBinding({ sessionId: 'x', binding: binding('thread-x', 'turn-x') })
  await reached
  const x = await xPromise
  const pendingFlush = store.flush()
  release()
  const flush = await pendingFlush
  check(!x.ok && x.code === 'timeout' && !flush.ok && flush.code === 'timeout'
    && store.getBindings().x?.threadId === 'thread-x',
  'flush returns the caller-visible timeout, not the late underlying success',
  JSON.stringify({ x, flush, published: store.getBindings().x?.threadId }))
}

// 13. Same-path handoff: a new instance waits for the old owner's real tail
//     (including timed-out pending write + queued old write) before loading.
{
  rmSync(filePath, { force: true })
  let release
  const gate = new Promise(resolve => { release = resolve })
  let reachedResolve
  const reached = new Promise(resolve => { reachedResolve = resolve })
  let hold = true
  const old = await freshStore({
    timeoutMs: 40,
    io: deferredIo({
      writeFile: async (path, data, options) => {
        await fsWriteFile(path, data, options)
        if (hold) {
          hold = false
          reachedResolve()
          await gate
        }
      },
    }),
  })
  await old.load()
  const oldX = old.commitBinding({ sessionId: 'x', binding: binding('thread-x', 'turn-x') })
  await reached
  const oldX2 = old.commitBinding({ sessionId: 'x2', binding: binding('thread-x2', 'turn-x2') })
  const oldXResult = await oldX
  old.close()
  const replacement = await freshStore()
  let loadedReplacement = false
  const replacementLoad = replacement.load().then((loaded) => {
    loadedReplacement = true
    return loaded
  })
  await sleep(15)
  check(!loadedReplacement,
    'new store does not load/overwrite while old owner write tail is still pending')
  release()
  const oldX2Result = await oldX2
  const loaded = await replacementLoad
  const y = await replacement.commitBinding({ sessionId: 'y', binding: binding('thread-y', 'turn-y') })
  const doc = await readDoc()
  check(!oldXResult.ok && oldXResult.code === 'timeout' && !oldX2Result.ok
    && loaded.bindings.x?.threadId === 'thread-x' && loaded.bindings.x2 === undefined
    && y.ok && doc.bindings.x?.threadId === 'thread-x'
    && doc.bindings.y?.threadId === 'thread-y' && doc.bindings.x2 === undefined,
  'replacement waits for old tail, loads late X, never loads superseded queued X2, then commits Y over X',
  JSON.stringify({ oldX: oldXResult.code, oldX2: oldX2Result.code, loaded: Object.keys(loaded.bindings), final: Object.keys(doc.bindings) }))
  const z = await freshStore()
  const final = await z.load()
  check(final.bindings.x?.threadId === 'thread-x' && final.bindings.y?.threadId === 'thread-y',
    'third instance reload still contains X and Y after handoff writes')
}

// 14. Placement validation/CAS gaps: revision 0, first generation != 1,
//     suspended->active via either writer, unknown issue reason, semantic target order.
{
  rmSync(filePath, { force: true })
  const store = await freshStore()
  await store.load()
  const firstGen = await store.commitBinding({
    sessionId: 'g', binding: binding('thread-g', 'turn-g'),
    placement: session({ generation: 9, threadId: 'thread-g', lastTurnId: 'turn-g' }),
    expectedPlacement: null,
  })
  const unknownIssue = await store.commitBinding({
    sessionId: 'i', binding: binding('thread-i', 'turn-i'),
    placement: session({
      threadId: 'thread-i', lastTurnId: 'turn-i',
      unresolved: [{ generation: 1, reason: 'invented_reason', at: NOW }],
    }),
    expectedPlacement: null,
  })
  check(!firstGen.ok && firstGen.code === 'invalid' && !unknownIssue.ok && unknownIssue.code === 'invalid'
    && Object.keys(store.getBindings()).length === 0,
  'first managed placement requires generation 1; unknown issue reason is rejected')

  const sBinding = binding('thread-s', 'turn-s')
  const register = await store.commitBinding({
    sessionId: 's', binding: sBinding,
    placement: session({ threadId: 'thread-s', lastTurnId: 'turn-s' }),
    expectedPlacement: null,
  })
  const suspendedInput = session({
    revision: 2, status: 'suspended', suspendedReason: 'scope_changed',
    threadId: 'thread-s', lastTurnId: 'turn-s',
  })
  const suspended = await store.commitBinding({
    sessionId: 's', binding: sBinding, placement: suspendedInput,
    expectedPlacement: { revision: 1, generation: 1 },
  })
  const resumeWrite = await store.commitBinding({
    sessionId: 's', binding: sBinding,
    placement: session({ revision: 3, status: 'active', threadId: 'thread-s', lastTurnId: 'turn-s' }),
    expectedPlacement: { revision: 2, generation: 1 },
  })
  const resumeUpdate = await store.updatePlacement({
    sessionId: 's', expectedPlacement: { revision: 2, generation: 1 },
    placement: session({ revision: 3, status: 'active', threadId: 'thread-s', lastTurnId: 'turn-s' }),
  })
  check(register.ok && suspended.ok && suspendStatus(store.getPlacement('s')) === 'suspended'
    && !resumeWrite.ok && resumeWrite.code === 'invalid' && !resumeUpdate.ok && resumeUpdate.code === 'invalid'
    && store.getPlacement('s')?.revision === 2,
  'both commitBinding and updatePlacement refuse suspended->active and preserve revision 2',
  JSON.stringify({ register: register.code, suspended: suspended.ok, resumeWrite, resumeUpdate }))

  const targetBinding = binding('thread-t', 'turn-t')
  const targetFirst = await store.commitBinding({
    sessionId: 't', binding: targetBinding,
    placement: session({ threadId: 'thread-t', lastTurnId: 'turn-t' }),
    expectedPlacement: null,
  })
  const targetCurrent = store.getPlacement('t')
  const reordered = {
    ...cloneForProbe(targetCurrent),
    revision: targetCurrent.revision + 1,
    target: {
      lastTurnId: targetCurrent.target.lastTurnId,
      threadId: targetCurrent.target.threadId,
      generation: targetCurrent.target.generation,
    },
  }
  const targetUpdate = await store.updatePlacement({
    sessionId: 't', expectedPlacement: { revision: targetCurrent.revision, generation: targetCurrent.generation },
    placement: reordered,
  })
  check(targetFirst.ok && targetUpdate.ok && targetUpdate.sessionRevision === 2
    && targetUpdate.sessionId === 't' && targetUpdate.bindingThreadId === 'thread-t'
    && targetUpdate.bindingLastTurnId === 'turn-t'
    && targetUpdate.placementGeneration === 1 && targetUpdate.fileRevision === 4,
  'target equality is semantic (generation/threadId/lastTurnId), not JSON property order',
  JSON.stringify({ targetUpdate }))

  await writeDoc({
    v: 2,
    bindings: { r: binding('thread-r', 'turn-r') },
    placement: {
      version: 1, revision: 1, inactive: {}, inFlight: [],
      sessions: { r: session({ revision: 0, threadId: 'thread-r', lastTurnId: 'turn-r' }) },
    },
  })
  const rawZero = await freshStore()
  const zeroLoaded = await rawZero.load()
  check(zeroLoaded.storeReadable && zeroLoaded.placementStatus === 'invalid'
    && zeroLoaded.bindings.r?.threadId === 'thread-r',
  'a persisted placement with session revision 0 is invalid, raw-preserved, and not manageable')
}

// 15. Inactive archive validation requires BOTH preserved fields to exist and
//     be valid. A partially missing preserved object invalidates the whole
//     placement tree while keeping live bindings usable and raw untouched.
{
  for (const [index, preserved] of [
    {},
    { pendingPromotion: null },
    { pendingRetirements: [] },
  ].entries()) {
    rmSync(filePath, { force: true })
    const rawPlacement = {
      version: 1, revision: 7, sessions: {},
      inactive: {
        'old:1': {
          archiveId: 'old:1', sessionId: 'old', generation: 1, scope,
          reason: 'binding_expired', preserved, issues: [], archivedAt: NOW,
        },
      },
      inFlight: [],
    }
    await writeDoc({
      v: 2,
      bindings: { live: binding('thread-live', 'turn-live') },
      placement: rawPlacement,
    })
    const store = await freshStore()
    const loaded = await store.load()
    const journal = await store.updateJournal({
      journal: {
        add: {
          token: `bad-archive-journal-${index}`, kind: 'move', purpose: 'stage', threadId: 'thread-j',
          sourceSectionId: null, targetSectionId: 'sec-hist', startedAt: NOW,
        },
      },
    })
    const managed = await store.commitBinding({
      sessionId: 'managed-new',
      binding: binding('thread-new', 'turn-new'),
      placement: session({ threadId: 'thread-new', lastTurnId: 'turn-new' }),
      expectedPlacement: null,
    })
    const legacy = await store.commitBinding({
      sessionId: 'legacy-new',
      binding: binding('thread-legacy', 'turn-legacy'),
    })
    const doc = await readDoc()
    check(loaded.storeReadable && loaded.placementStatus === 'invalid'
      && loaded.bindings.live?.threadId === 'thread-live'
      && journal.code === 'unavailable' && managed.code === 'unavailable'
      && legacy.ok && doc.bindings['legacy-new']?.threadId === 'thread-legacy'
      && JSON.stringify(doc.placement) === JSON.stringify(rawPlacement),
    `inactive preserved ${JSON.stringify(preserved)}: placement whole-tree invalid, management denied, raw preserved`,
    JSON.stringify({ status: loaded.placementStatus, journal: journal.code, managed: managed.code, legacy: legacy.code }))
  }
}

function cloneForProbe(value) {
  return JSON.parse(JSON.stringify(value))
}

function suspendStatus(sessionValue) {
  return sessionValue?.status
}

rmSync(dir, { recursive: true, force: true })
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
