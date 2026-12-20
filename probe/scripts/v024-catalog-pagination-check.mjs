#!/usr/bin/env node
// Step 7: pagination completeness + V/E/C and proof validation through real controller.
import { ModelCatalog } from '../../lib/catalog.js'
import { SettingsController, catalogSets, catalogInfoFromSnapshot, validateCatalogToggleProof } from '../../lib/settings-controller.js'
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const row = id => ({ id, model: id, displayName: `Name ${id}`, hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }, { reasoningEffort: 'high', description: 'high' }], defaultReasoningEffort: 'low' })
const sourceOf = (server, epoch = 1) => ({ instanceId: 'inst-p', configuredBin: 'codex', sourceEpoch: epoch, server, routes: [{ provider: 'codex-cli-work', mode: 'chat' }] })
class PagedServer {
  constructor(pages, opts = {}) { this.pages = pages; this.calls = []; this.running = opts.running ?? true; this.failAfter = opts.failAfter }
  async request(method, params) {
    if (method !== 'model/list') throw new Error(`unexpected ${method}`)
    const key = typeof params.cursor === 'string' ? params.cursor : ''
    this.calls.push(key)
    if (this.failAfter !== undefined && this.calls.length > this.failAfter) throw new Error('after budget')
    const page = this.pages[key]
    if (page === undefined) throw new Error(`unexpected cursor ${key}`)
    return structuredClone(page)
  }
}
// 1. 20 pages (20th explicit null) complete and exactly 20 RPCs; empty middle pages continue.
{
  const pages = {}
  let cursor = ''
  for (let i = 0; i < 20; i += 1) {
    const next = i === 19 ? null : `c${i + 1}`
    let data = []
    if (i === 0) data = [row('a'), row('b')]
    else if (i === 19) data = [row('c')]
    pages[cursor] = { data, nextCursor: next }
    cursor = next
  }
  const server = new PagedServer(pages)
  const catalog = new ModelCatalog(() => sourceOf(server), () => 60_000, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
  const ok = await catalog.refresh()
  const snap = catalog.snapshot()
  check(ok === true && snap.status === 'ready' && snap.complete === true && snap.visibleRows.map(r => r.id).join(',') === 'a,b,c' && server.calls.length === 20,
    '20-page traversal with explicit null on page 20 is complete with exactly 20 RPCs and empty middle pages followed', JSON.stringify({ status: snap.status, complete: snap.complete, calls: server.calls.length }))
}
// 2. Page 20 has a further cursor to page 21 with visible c: incomplete at 20, page 21 never requested.
{
  const pages = { '': { data: [row('a'), row('b')], nextCursor: 'c1' } }
  for (let i = 2; i <= 20; i += 1) pages[`c${i - 1}`] = { data: [], nextCursor: i === 20 ? 'c20' : `c${i}` }
  pages.c20 = { data: [row('c')], nextCursor: null }
  const server = new PagedServer(pages)
  const catalog = new ModelCatalog(() => sourceOf(server), () => 60_000, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
  const ok = await catalog.refresh()
  const snap = catalog.snapshot()
  check(ok === false && snap.status === 'partial' && snap.complete === false && snap.fresh === false
    && snap.visibleRows.map(r => r.id).join(',') === 'a,b' && server.calls.length === 20 && !server.calls.includes('c20'),
  '21st-page visible c is unread: partial after exactly 20 RPCs, never fetch page 21', JSON.stringify({ snap, calls: server.calls.length }))
  // truncated `[a]` enable b: explicit [a,b] at most, never []
  {
    const host = makeHost(['a'])
    const ctl = makeController(catalog, host); await ctl.start()
    ctl.toggleModel('b'); await ctl.whenIdle()
    const zeroKeep = host.mutates.length === 0 && host.readyValue.models.join(',') === 'a'
    const explicitAppend = host.mutates.length === 1
      && JSON.stringify(host.mutates[0].ops) === JSON.stringify([{ op: 'set', path: ['models'], value: ['a', 'b'] }])
      && host.readyValue.models.join(',') === 'a,b'
    check(zeroKeep || explicitAppend,
      'truncated catalog: [a] enable b is exactly zero-write keeping [a] or one explicit [a,b] write, never []', JSON.stringify({ ops: host.mutates, final: host.readyValue.models }))
    ctl.dispose()
  }
  // truncated [] disable b: zero write, never [a]
  {
    const host = makeHost([])
    const ctl = makeController(catalog, host); await ctl.start()
    ctl.toggleModel('b'); await ctl.whenIdle()
    check(host.mutates.length === 0 && ctl.getState().errors.models?.code === 'catalogue-required',
      'truncated catalog: [] disable b is refused with zero write (never [a])', JSON.stringify({ ops: host.mutates, err: ctl.getState().errors.models }))
    ctl.dispose()
  }
}
// 3. Pagination edge negatives: loop, blank/whitespace/duplicate/missing cursor, bad row across pages, legacy models alias.
{
  for (const [label, pages, expectedCalls] of [
    ['self loop', { '': { data: [row('a')], nextCursor: 'x' }, x: { data: [row('b')], nextCursor: 'x' } }, 2],
    ['two-node loop', { '': { data: [row('a')], nextCursor: 'x' }, x: { data: [row('b')], nextCursor: 'y' }, y: { data: [row('c')], nextCursor: 'x' } }, 3],
    ['blank cursor', { '': { data: [row('a')], nextCursor: '   ' } }, 1],
    ['missing cursor', { '': { data: [row('a')] } }, 1],
    ['non-string cursor', { '': { data: [row('a')], nextCursor: 7 } }, 1],
    ['bad row on second page', { '': { data: [row('a')], nextCursor: 'p2' }, p2: { data: [{ model: 'b', displayName: 'B', supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low' }], nextCursor: null } }, 2],
    ['legacy models-only alias', { '': { models: [row('a')], nextCursor: null } }, 1],
    ['missing data array', { '': { nextCursor: null } }, 1],
  ]) {
    const server = new PagedServer(pages)
    const catalog = new ModelCatalog(() => sourceOf(server), () => 60_000, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
    const ok = await catalog.refresh(); const snap = catalog.snapshot()
    check(ok === false && snap.status === 'partial' && snap.complete === false && snap.fresh === false && server.calls.length === expectedCalls,
      `${label}: incomplete partial with bounded RPCs`, JSON.stringify({ ok, status: snap.status, complete: snap.complete, calls: server.calls.length }))
  }
  // Same key metadata conflict across pages, visible/hidden conflict across pages.
  for (const [label, pages] of [
    ['metadata conflict across pages', { '': { data: [row('a')], nextCursor: 'p2' }, p2: { data: [{ ...row('a'), displayName: 'Changed' }], nextCursor: null } }],
    ['hidden conflict across pages', { '': { data: [row('a')], nextCursor: 'p2' }, p2: { data: [{ ...row('a'), hidden: true }], nextCursor: null } }],
  ]) {
    const server = new PagedServer(pages)
    const catalog = new ModelCatalog(() => sourceOf(server), () => 60_000, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
    const ok = await catalog.refresh(); const snap = catalog.snapshot()
    check(ok === false && snap.status === 'partial' && snap.complete === false && snap.fresh === false, `${label}: marked partial/non-confirmed`, JSON.stringify(snap))
  }
  // Empty first/middle/last with explicit null are complete if rows valid.
  const server = new PagedServer({ '': { data: [], nextCursor: 'p2' }, p2: { data: [row('a')], nextCursor: 'p3' }, p3: { data: [], nextCursor: null } })
  const catalog = new ModelCatalog(() => sourceOf(server), () => 60_000, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
  check(await catalog.refresh() === true && catalog.snapshot().status === 'ready' && catalog.snapshot().complete === true,
    'empty first/middle/last pages with explicit cursors terminate complete')
}
// 4. V/E/C helper separation and invalidation proof negative.
{
  const server = new PagedServer({ '': { data: [row('a'), row('b')], nextCursor: null } })
  const catalog = new ModelCatalog(() => sourceOf(server), () => 60_000, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
  await catalog.refresh()
  const snap = catalog.snapshot()
  const setsAll = catalogSets(snap, ['a', 'ghost'])
  check(setsAll.complete === true && setsAll.usableForConversion === true && setsAll.visibleIds.join(',') === 'a,b'
    && setsAll.enabled.join(',') === 'a,ghost' && setsAll.confirmedIds.join(',') === 'a',
    'V={a,b}, E=[a,ghost] preserved, C={a}; E ghost retained and does not leak into V', JSON.stringify(setsAll))
  const setsInvalid = catalogSets(snap, ['a', ''])
  check(setsInvalid.enabled === 'invalid' && setsInvalid.confirmedIds.length === 0 && setsInvalid.complete === false && setsInvalid.usableForConversion === false,
    'invalid settings list is not filtered into all/[] and grants no trusted confirmation')
  const emptySnap = { ...snap, status: 'empty', complete: true, fresh: true, visibleRows: [] }
  const emptySets = catalogSets(emptySnap, [])
  check(emptySets.complete === true && emptySets.usableForConversion === false && emptySets.visibleIds.length === 0 && emptySets.enabled === 'all',
    'complete empty snapshot remains distinct from conversion permission')
  const hiddenSnap = { ...snap, status: 'all-hidden', visibleRows: [] }
  check(catalogSets(hiddenSnap, []).complete === true && catalogSets(hiddenSnap, []).usableForConversion === false,
    'all-hidden complete snapshot does not authorize conversion')
  const info = catalogInfoFromSnapshot(snap)
  check(info.ids.join(',') === 'a,b' && info.full === true && info.instanceId === 'inst-p' && info.sourceEpoch === 1
    && typeof info.snapshotGeneration === 'number' && info.fresh === true && info.status === 'ready',
  'catalogInfoFromSnapshot passes V as ids (not E/C) with full identity/freshness', JSON.stringify(info))
}
// 5. Controller production-proof paths with complete V={a,b}.
function makeHost(initialModels) {
  const host = {
    revision: 1, writable: true, readyValue: { models: [...initialModels], injectThirdPartyProfile: false, codexBin: '/bin/codex' }, mutates: [], hook: null,
    entry() { return { ns: 'llm-codex-cli', revision: this.revision, writable: true, value: structuredClone(this.readyValue), user: { models: [...this.readyValue.models] } } },
    async describe() { return { ok: true, value: this.entry() } },
    async mutate(ns, ops, expected) {
      this.mutates.push({ ops: structuredClone(ops), expected })
      if (this.hook?.mutate) { const r = await this.hook.mutate(this, ns, ops, expected); if (r !== undefined) return r }
      if (expected !== this.revision) return { ok: false, error: { code: 'settings/conflict' } }
      for (const op of ops) { if (op.path[0] === 'models') this.readyValue.models = structuredClone(op.value) }
      this.revision += 1
      return { ok: true, value: this.entry() }
    },
  }
  return host
}
function makeController(catalog, host, extra = {}) {
  return new SettingsController(host, {
    ns: 'llm-codex-cli',
    getCatalogInfo: () => catalogInfoFromSnapshot(catalog.snapshot()),
    ...extra,
  })
}
{
  const server = new PagedServer({ '': { data: [row('a'), row('b')], nextCursor: null } })
  const catalog = new ModelCatalog(() => sourceOf(server), () => 60_000, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
  await catalog.refresh()
  // complete [a] enable b -> exactly one [] write
  {
    const host = makeHost(['a']); const ctl = makeController(catalog, host); await ctl.start()
    ctl.toggleModel('b'); await ctl.whenIdle()
    check(host.mutates.length === 1 && JSON.stringify(host.mutates[0].ops) === JSON.stringify([{ op: 'set', path: ['models'], value: [] }]) && host.readyValue.models.length === 0,
    'complete V={a,b}: [a] enable b writes exactly one []', JSON.stringify({ ops: host.mutates, final: host.readyValue.models }))
    ctl.dispose()
  }
  // complete [] disable b -> exactly one [a] write
  {
    const host = makeHost([]); const ctl = makeController(catalog, host); await ctl.start()
    ctl.toggleModel('b'); await ctl.whenIdle()
    check(host.mutates.length === 1 && JSON.stringify(host.mutates[0].ops) === JSON.stringify([{ op: 'set', path: ['models'], value: ['a'] }]) && host.readyValue.models.join(',') === 'a',
    'complete V={a,b}: [] disable b writes exactly one [a]', JSON.stringify({ ops: host.mutates, final: host.readyValue.models }))
    ctl.dispose()
  }
  // complete [a,ghost] enable b -> explicit list, never []
  {
    const host = makeHost(['a', 'ghost']); const ctl = makeController(catalog, host); await ctl.start()
    ctl.toggleModel('b'); await ctl.whenIdle()
    check(host.mutates.length === 1 && JSON.stringify(host.mutates[0].ops) !== JSON.stringify([{ op: 'set', path: ['models'], value: [] }])
      && host.readyValue.models.includes('ghost') && host.readyValue.models.includes('b'),
    'complete V={a,b}: [a,ghost] enable b keeps explicit restriction, never normalizes []', JSON.stringify({ ops: host.mutates, final: host.readyValue.models }))
    ctl.dispose()
  }
}
// 6. Proof invalidation on new snapshot/generation, conflict, manual retry; zero new writes.
{
  let currentInfo
  const infoAt = (gen, epoch = 1) => ({
    ids: ['a', 'b'], full: true, instanceId: 'inst-p', sourceEpoch: epoch, snapshotGeneration: gen,
    routesKey: 'codex-cli-work:chat', fresh: true, status: 'ready', contextKey: `inst-p:${epoch}:${gen}:codex-cli-work:chat`, generation: gen,
  })
  currentInfo = infoAt(1)
  const host = makeHost(['a'])
  let hookMode = 'none'
  const ctl = new SettingsController(host, { ns: 'llm-codex-cli', getCatalogInfo: () => currentInfo }); await ctl.start()
  ctl.toggleModel('b') // enqueues [] with proof gen1; hook changes info during first describe before mutate? we'll set in host.mutate?
  currentInfo = infoAt(2) // snapshot changed right after queueing before write
  await ctl.whenIdle()
  check(host.mutates.length === 0 && ctl.getState().errors.models !== undefined,
    'proof captured before queue becomes invalid when snapshot generation changes: zero write, no alternative target', JSON.stringify({ ops: host.mutates, err: ctl.getState().errors.models }))
  ctl.dispose()
  // conflict path: info changes during conflict before retry revalidation -> zero retry write
  currentInfo = infoAt(3)
  const host2 = makeHost(['a'])
  host2.hook = { mutate: async () => { currentInfo = infoAt(4); return { ok: false, error: { code: 'settings/conflict' } } } }
  const ctl2 = new SettingsController(host2, { ns: 'llm-codex-cli', getCatalogInfo: () => currentInfo }); await ctl2.start()
  ctl2.toggleModel('b'); await ctl2.whenIdle()
  check(host2.mutates.length === 1 && ctl2.getState().errors.models?.code === 'models-context-changed',
    'conflict retry revalidates changed proof and sends no second mutate', JSON.stringify({ ops: host2.mutates.length, err: ctl2.getState().errors.models }))
  ctl2.dispose()
  // manual retry path: first rejected, then info changes before retry -> zero additional write
  currentInfo = infoAt(5)
  const host3 = makeHost(['a']); let first = true
  host3.hook = { mutate: async (self, ns, ops, expected) => { if (first) { first = false; return { ok: false, error: { code: 'settings/rejected', message: 'busy' } } } return undefined } }
  const ctl3 = new SettingsController(host3, { ns: 'llm-codex-cli', getCatalogInfo: () => currentInfo }); await ctl3.start()
  ctl3.toggleModel('b'); await ctl3.whenIdle()
  currentInfo = infoAt(6)
  ctl3.retry('models'); await ctl3.whenIdle()
  check(host3.mutates.length === 1 && ctl3.getState().errors.models !== undefined,
    'manual retry after proof/source generation change sends zero additional mutate and never converts intent', JSON.stringify({ ops: host3.mutates.length, err: ctl3.getState().errors.models }))
  ctl3.dispose()
  // Direct helper proof identity mismatch
  const snap = { ns: 'llm-codex-cli', revision: 1, writable: true, value: { models: ['a'] } }
  const proof = { action: 'enable', id: 'b', baseline: ['a'], contextKey: 'inst-p:1:1:codex-cli-work:chat', generation: 1, instanceId: 'inst-p', sourceEpoch: 1, snapshotGeneration: 1, routesKey: 'codex-cli-work:chat' }
  check(validateCatalogToggleProof(currentInfo, snap, [], ['a'], proof) !== true, 'old proof with changed snapshotGeneration rejected by pure validator')
}
// 7. Strict proof/identity and explicit edit preflight negatives.
{
  const server = new PagedServer({ '': { data: [row('a'), row('b'), row('c')], nextCursor: null } })
  const catalog = new ModelCatalog(() => sourceOf(server), () => 60_000, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
  await catalog.refresh()
  const snap = catalog.snapshot()
  const info = catalogInfoFromSnapshot(snap)
  check(info.full === true && info.formal === true && typeof info.routesKey === 'string', 'formal snapshot info has full conversion qualification and JSON routes key')
  const badRows = { ...snap, visibleRows: [...snap.visibleRows, {}] }
  const badSets = catalogSets(badRows, [])
  check(badSets.complete === false && badSets.usableForConversion === false && badSets.confirmedIds.length === 0 && catalogInfoFromSnapshot(badRows).full === false,
    'snapshot with an invalid visible row is not complete and never authorizes conversion')
  const badRouteInfo = catalogInfoFromSnapshot({ ...snap, routes: [{}] })
  const goodProof = { action: 'enable', id: 'c', baseline: ['a', 'b'], contextKey: info.contextKey, generation: info.generation, instanceId: info.instanceId, sourceEpoch: info.sourceEpoch, snapshotGeneration: info.snapshotGeneration, routesKey: info.routesKey }
  check(badRouteInfo.full === false && badRouteInfo.routesKey === undefined
    && validateCatalogToggleProof(badRouteInfo, { ns: 'llm-codex-cli', revision: 1, writable: true, value: { models: ['a', 'b'] } }, [], ['a', 'b'], goodProof) !== true,
  'malformed routes:[{}] does not authorize conversion even with proof shape')
  // Missing identity fields on formal info must fail closed.
  const missing = { ...info }; delete missing.sourceEpoch
  const proofFull = { action: 'enable', id: 'c', baseline: ['a', 'b'], contextKey: info.contextKey, generation: info.generation, instanceId: info.instanceId, sourceEpoch: info.sourceEpoch, snapshotGeneration: info.snapshotGeneration, routesKey: info.routesKey }
  check(validateCatalogToggleProof(missing, { ns: 'llm-codex-cli', revision: 1, writable: true, value: { models: ['a', 'b'] } }, [], ['a', 'b'], proofFull) !== true,
    'formal info missing sourceEpoch fails closed even when proof omits it too')
  const snapshotA = { ns: 'llm-codex-cli', revision: 1, writable: true, value: { models: ['a', 'b'] } }
  check(validateCatalogToggleProof(info, snapshotA, [], ['a', 'b'], proofFull) === true, 'complete formal proof with matching identity/baseline passes')
  // Wrong baseline argument vs proof baseline.
  check(validateCatalogToggleProof(info, { ...snapshotA, value: { models: ['c'] } }, [], ['c'], proofFull) !== true,
    'enable proof baseline mismatch against supplied baseline fails closed')
  // [] -> [a] without disable proof must fail even if info complete/unavailable.
  check(validateCatalogToggleProof(info, { ns: 'llm-codex-cli', revision: 1, writable: true, value: { models: [] } }, ['a'], [], undefined) !== true,
    '[] -> explicit without disable proof is rejected by pure validator')
  const partialInfo = { ...info, full: false, status: 'partial' }
  check(validateCatalogToggleProof(partialInfo, { ...snapshotA, value: { models: [] } }, ['a'], [], undefined) !== true,
    'incomplete catalogue cannot authorize [] -> explicit even with otherwise valid target')
  // Explicit edit after V changes from {a,b,c} to {b,c}: closing b must not drop last confirmed model / write [a].
  const host = makeHost(['a', 'b'])
  let phase = 1
  const oldInfo = { ...info }
  const newSnapInfo = catalogInfoFromSnapshot({ ...snap, visibleRows: snap.visibleRows.filter(r => r.id !== 'a') })
  host.hook = { mutate: async () => { return undefined } }
  const ctl = new SettingsController(host, { ns: 'llm-codex-cli', getCatalogInfo: () => phase === 1 ? oldInfo : newSnapInfo })
  await ctl.start()
  ctl.toggleModel('b')
  phase = 2
  await ctl.whenIdle()
  check(host.mutates.length === 0 && host.readyValue.models.join(',') === 'a,b' && ctl.getState().errors.models !== undefined,
    'explicit close b after catalogue changed to {b,c} is rejected with zero write (no [a] drop-last)', JSON.stringify({ ops: host.mutates, final: host.readyValue.models, err: ctl.getState().errors.models }))
  ctl.dispose()
  // Explicit edits under formal snapshots bind original context across first write.
  for (const [label, initial, toggle] of [
    ['explicit close b', ['a', 'b'], 'b'],
    ['explicit enable b', ['a'], 'b'],
  ]) {
    const h = makeHost(initial)
    let armed = false; let targetInfo = oldInfo
    const nextInfo = { ...info, instanceId: 'inst-other', sourceEpoch: 2, snapshotGeneration: 50, generation: 50, contextKey: 'other-context' }
    const ctlX = new SettingsController(h, { ns: 'llm-codex-cli', getCatalogInfo: () => targetInfo })
    const orig = h.describe.bind(h)
    h.describe = async () => { if (armed) targetInfo = nextInfo; return await orig() }
    await ctlX.start()
    armed = true
    ctlX.toggleModel(toggle)
    await ctlX.whenIdle()
    check(h.mutates.length === 0 && h.readyValue.models.join(',') === initial.join(',') && ctlX.getState().errors.models?.code === 'models-context-changed',
      `formal ${label} across source instance/epoch/generation rejected with zero write`, JSON.stringify({ ops: h.mutates, err: ctlX.getState().errors.models }))
    ctlX.dispose()
  }
  // Real old-complete -> new partial/failed/stale linkage: switch only after toggle queued.
  for (const variant of ['partial', 'failed', 'stale']) {
    let ttl = 60_000
    let phase = 'initial'
    const srv = {
      running: true,
      async request(method, params) {
        if (method !== 'model/list') throw new Error('unexpected')
        if (phase === 'failed') throw new Error('down')
        if (phase === 'partial') return { data: [], nextCursor: '   ' }
        return { data: [row('a'), row('b')], nextCursor: null }
      },
    }
    const cat = new ModelCatalog(() => sourceOf(srv), () => ttl, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
    await cat.refresh()
    const initialSnap = cat.snapshot()
    check(initialSnap.status === 'ready' && initialSnap.complete === true, `${variant} arm starts from real ready/complete catalogue`, JSON.stringify(initialSnap))
    const h = makeHost(['a'])
    let armed = false; let switched = false
    const ctl2 = new SettingsController(h, { ns: 'llm-codex-cli', getCatalogInfo: () => catalogInfoFromSnapshot(cat.snapshot()) })
    const orig = h.describe.bind(h)
    h.describe = async () => {
      if (armed && !switched) {
        switched = true
        if (variant === 'partial') phase = 'partial'
        if (variant === 'failed') phase = 'failed'
        if (variant === 'stale') ttl = 0
        cat.invalidate(); await cat.refresh()
      }
      return await orig()
    }
    await ctl2.start()
    armed = true
    ctl2.toggleModel('b')
    await ctl2.whenIdle()
    const newSnap = cat.snapshot()
    check(switched === true && newSnap.status === variant && newSnap.complete === false
      && h.mutates.length === 0 && h.readyValue.models.join(',') === 'a'
      && ctl2.getState().errors.models?.code === 'models-context-changed',
    `real old-complete -> new ${variant}: initial ready asserted, switch occurs after toggle queue, proof invalidated with models-context-changed and zero write`,
    JSON.stringify({ newStatus: newSnap.status, mutates: h.mutates, err: ctl2.getState().errors.models }))
    ctl2.dispose()
  }
}
// 8. Partial freshness/retry/backoff (06b/B3): partial is display-only and never freezes the complete TTL.
{
  const realNow = Date.now
  let now = 1_000_000
  Date.now = () => now
  try {
    let mode = 'loop'
    let epoch = 1
    let calls = 0
    const server = {
      running: true,
      async request(method) {
        if (method !== 'model/list') throw new Error(`unexpected ${method}`)
        calls += 1
        if (mode === 'loop') return { data: [row('a')], nextCursor: 'loop' }
        if (mode === 'ready') return { data: [row('a'), row('b')], nextCursor: null }
        return { data: [row('a')], nextCursor: null }
      },
    }
    const retrySource = () => ({ instanceId: 'inst-retry', configuredBin: 'codex', sourceEpoch: epoch, server, routes: [{ provider: 'codex-cli-work', mode: 'chat' }] })
    const cat = new ModelCatalog(retrySource, () => 60_000, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
    const ok = await cat.refresh()
    let snap = cat.snapshot()
    check(ok === false && snap.status === 'partial' && snap.complete === false && snap.fresh === false && snap.visibleRows.map(r => r.id).join(',') === 'a',
      'partial result stays displayable but is never fresh/complete proof', JSON.stringify({ ok, status: snap.status, complete: snap.complete, fresh: snap.fresh, rows: snap.visibleRows.map(r => r.id) }))
    const sets = catalogSets(snap, ['a', 'b'])
    check(sets.complete === false && sets.usableForConversion === false && catalogInfoFromSnapshot(snap).full === false,
      'partial rows never authorize range conversion while displayable', JSON.stringify({ sets, info: catalogInfoFromSnapshot(snap) }))
    const afterPartial = calls
    now += 14_999
    await cat.refreshIfStale()
    check(calls === afterPartial && cat.snapshot().status === 'partial' && cat.snapshot().fresh === false,
      'background refresh waits for the first 15s partial backoff', JSON.stringify({ elapsed: 14_999, calls, status: cat.snapshot().status }))
    mode = 'ready'
    now += 1
    await cat.refreshIfStale()
    snap = cat.snapshot()
    check(calls === afterPartial + 1 && snap.status === 'ready' && snap.complete === true && snap.fresh === true && snap.visibleRows.map(r => r.id).join(',') === 'a,b',
      'first background retry at 15s recovers a partial catalogue to fresh complete', JSON.stringify({ calls, status: snap.status, fresh: snap.fresh, rows: snap.visibleRows.map(r => r.id) }))
    // Consecutive incomplete attempts back off 15 -> 30 -> 60 -> 60; complete resets.
    mode = 'loop'
    const t1 = now
    await cat.refresh()
    check(cat.snapshot().status === 'partial' && cat.snapshot().fresh === false,
      'explicit refresh can produce display-only partial after complete evidence', JSON.stringify(cat.snapshot()))
    let c = calls
    now = t1 + 15_000
    await cat.refreshIfStale()
    check(calls === c + 2 && cat.snapshot().status === 'partial', 'first consecutive partial retry is due after 15s', JSON.stringify({ calls, status: cat.snapshot().status }))
    c = calls
    const afterSecond = now
    now = afterSecond + 29_999
    await cat.refreshIfStale()
    check(calls === c, 'second consecutive partial failure is not retried before 30s', JSON.stringify({ elapsed: 29_999, calls }))
    now = afterSecond + 30_000
    await cat.refreshIfStale()
    check(calls === c + 2, 'second consecutive partial retry is due at 30s', JSON.stringify({ calls }))
    c = calls
    const afterThird = now
    now = afterThird + 59_999
    await cat.refreshIfStale()
    check(calls === c, 'third consecutive partial failure waits the 60s cap', JSON.stringify({ elapsed: 59_999, calls }))
    now = afterThird + 60_000
    await cat.refreshIfStale()
    check(calls === c + 2, 'bounded backoff caps at 60s for later partial failures', JSON.stringify({ calls }))
    c = calls
    const afterFourth = now
    now = afterFourth + 59_999
    await cat.refreshIfStale()
    check(calls === c, 'cap remains 60s without unbounded growth', JSON.stringify({ elapsed: 59_999, calls }))
    now = afterFourth + 60_000
    mode = 'ready'
    await cat.refreshIfStale()
    snap = cat.snapshot()
    check(calls === c + 1 && snap.status === 'ready' && snap.fresh === true, 'recovery after capped backoff returns fresh complete evidence', JSON.stringify({ calls, status: snap.status }))
    // Complete success resets the schedule back to the initial 15s delay.
    mode = 'loop'
    await cat.refresh()
    c = calls
    now += 15_000
    mode = 'ready'
    await cat.refreshIfStale()
    check(calls === c + 1 && cat.snapshot().status === 'ready' && cat.snapshot().fresh === true,
      'complete success resets partial backoff to the initial 15s delay', JSON.stringify({ calls, status: cat.snapshot().status }))
    // Explicit refresh bypasses a pending background backoff.
    mode = 'loop'
    await cat.refresh()
    c = calls
    mode = 'ready'
    now += 1
    const explicit = await cat.refresh()
    check(explicit === true && calls === c + 1 && cat.snapshot().status === 'ready' && cat.snapshot().fresh === true,
      'explicit refresh ignores pending background backoff and recovers immediately', JSON.stringify({ explicit, calls }))
    // Source epoch change clears old partial backoff and refreshes the new source immediately.
    mode = 'loop'
    await cat.refresh()
    epoch += 1
    mode = 'ready'
    const cBefore = calls
    now += 1
    await cat.refreshIfStale()
    snap = cat.snapshot()
    check(calls === cBefore + 1 && snap.status === 'ready' && snap.sourceEpoch === epoch && snap.fresh === true,
      'source/epoch change clears old partial backoff and immediately refreshes the new source', JSON.stringify({ calls, status: snap.status, epoch: snap.sourceEpoch }))
    // Invalidate clears retry schedule for the same source.
    mode = 'loop'
    await cat.refresh()
    c = calls
    mode = 'ready'
    cat.invalidate()
    now += 1
    await cat.refreshIfStale()
    check(calls === c + 1 && cat.snapshot().status === 'ready' && cat.snapshot().fresh === true,
      'invalidate clears partial retry schedule and forces a fresh complete attempt', JSON.stringify({ calls, status: cat.snapshot().status }))
    // Expired partial display rows become stale instead of staying fresh forever.
    mode = 'loop'
    await cat.refresh()
    now += 60_000
    snap = cat.snapshot()
    check(snap.status === 'stale' && snap.fresh === false && snap.complete === false && snap.visibleRows.length === 0,
      'expired partial attempt hides display rows and reports stale, not fresh', JSON.stringify({ status: snap.status, fresh: snap.fresh, rows: snap.visibleRows.length }))
  } finally {
    Date.now = realNow
  }
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
