#!/usr/bin/env node
// Step 8R-A: owner-only read-only catalogue Remote, Gateway authorization and DTO contract.
import { Context } from '@deepseek-ai/cordis'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import { CatalogRemote, CATALOG_REMOTE_SERVICE, CATALOG_PROTOCOL_VERSION } from '../../lib/catalog-remote.js'
import { ModelCatalog } from '../../lib/catalog.js'

let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const baseSnapshot = {
  instanceId: 'inst-a', sourceEpoch: 3, snapshotGeneration: 7,
  routes: [{ provider: 'codex-cli-work', mode: 'chat' }],
  status: 'ready', complete: true, fresh: true,
  visibleRows: [{ id: 'a', name: 'A', efforts: ['low'], defaultEffort: 'low' }],
  // Host-only/rogue fields that must never cross the DTO boundary:
  configuredBin: '/secret/codex', server: { running: true }, cursor: 'c1', stderr: 'secret', visibleRowsExtra: 1,
}
let reads = 0
const ctx = new Context()
await ctx.plugin(TypertRegistry)
await ctx.plugin(RemoteAccess)
await ctx.plugin(Gateway, {})
const getter = () => { reads += 1; return baseSnapshot }
const remote = new CatalogRemote(ctx, getter)
const gateway = ctx.get('typertGateway')
const remoteAccess = ctx.get('remoteAccess')
const controller = new AbortController()
const peer = (id, principal, signal = controller.signal) => ({ id, ctx, principal, signal, interactions: 'none', dispose: async () => {} })
const invoke = (person, args = {}, namespace = CATALOG_REMOTE_SERVICE, method = 'read') => gateway.invoke({ namespace, method, args, peer: person })
const rejects = async (fn, label, pattern) => {
  try { await fn(); check(false, label, 'unexpected success') } catch (error) {
    const code = String(error?.code ?? error?.message ?? '')
    check(pattern === undefined || pattern.test(code), label, JSON.stringify({ code }))
  }
}

// 1. Real Gateway owner allowed; DTO whitelist/protocol immutable copy; getter only once.
{
  const before = reads
  const out = await invoke(peer('owner', { kind: 'owner' }))
  check(out.protocolVersion === CATALOG_PROTOCOL_VERSION && out.snapshot.instanceId === 'inst-a' && out.snapshot.sourceEpoch === 3
    && out.snapshot.snapshotGeneration === 7 && out.snapshot.status === 'ready' && out.snapshot.complete === true && out.snapshot.fresh === true
    && out.snapshot.routes.length === 1 && out.snapshot.routes[0].provider === 'codex-cli-work' && out.snapshot.visibleRows[0].id === 'a'
    && reads === before + 1,
  'real Gateway owner read returns protocol/snapshot DTO and reads only existing snapshot', JSON.stringify(out))
  const text = JSON.stringify(out)
  check(!text.includes('/secret') && !text.includes('configuredBin') && !text.includes('server') && !text.includes('cursor') && !text.includes('stderr'),
    'DTO whitelist drops binary path/child/cursor/stderr/unknown fields')
  out.snapshot.visibleRows[0].efforts.push('leak'); out.snapshot.routes.push({ provider: 'hack', mode: 'chat' })
  const second = await invoke(peer('owner', { kind: 'owner' }))
  check(second.snapshot.visibleRows[0].efforts.length === 1 && second.snapshot.routes.length === 1, 'each read returns independent copy')
}
// 2. Auth failures never touch snapshot getter / spawn / model list.
{
  const before = reads
  await rejects(() => invoke(peer('guest-none', { kind: 'guest' })), 'unconfigured guest denied by Gateway without reading snapshot', /remote-access\/denied/)
  // Guest granted the catalog action reaches the service, which still enforces owner-only.
  const remove = remoteAccess.registerPolicy('catalog_guest', {
    bindings: () => [{ role: { name: 'catalog-reader', resource: 'global', actions: [`${CATALOG_REMOTE_SERVICE}/read`] }, resource: { kind: 'global' } }],
  })
  await rejects(() => invoke(peer('guest-policy', { kind: 'catalog_guest' })), 'non-owner with explicit catalog permission is rejected inside service', /codex-cli\/catalog-forbidden/)
  remove()
  await rejects(() => invoke(peer('owner', { kind: 'owner' }), { request: {} }), 'extra args object rejected before service', /signature|argument|invalid|unknown/i)
  await rejects(() => invoke(peer('owner', { kind: 'owner' }), { spoof: 1 }), 'unknown client argument rejected before service', /signature|argument|invalid|unknown/i)
  await rejects(() => invoke(peer('owner', { kind: 'owner' }), {}, CATALOG_REMOTE_SERVICE, 'readAll'), 'wrong method rejected', /definition|method|unavailable|gateway/i)
  await rejects(() => invoke(peer('owner', { kind: 'owner' }), {}, 'otherCatalog', 'read'), 'wrong namespace rejected', /definition|namespace|method|unavailable|gateway/i)
  const aborted = new AbortController(); aborted.abort()
  await rejects(() => invoke(peer('owner', { kind: 'owner' }, aborted.signal)), 'already aborted invocation rejected', /abort|cancel|peer-disposed/i)
  check(reads === before, 'all authorization/argument/cancel rejects read snapshot zero times', JSON.stringify({ reads: reads - before }))
}
// 3. Direct call with no invocation is refused positively; getter not called.
{
  const direct = new CatalogRemote(new Context(), getter)
  const before = reads
  await rejects(() => direct.read(), 'direct in-process call without invocation rejected (owner is not inferred)', /codex-cli\/catalog-forbidden/)
  check(reads === before, 'missing invocation never touches snapshot getter')
}
// 4. Missing getter result/throw mapped to catalog-unavailable; stopped/no child snapshots not-ready still read-only no spawn.
{
  const ctx2 = new Context(); await ctx2.plugin(TypertRegistry); await ctx2.plugin(RemoteAccess); await ctx2.plugin(Gateway, {})
  const gw2 = ctx2.get('typertGateway')
  const mk = snap => { let n = 0; const r = new CatalogRemote(ctx2, () => { n += 1; return snap }); return { r, count: () => n } }
  // Context 2 already registered service from first mk; only one allowed per context; use fresh contexts per case.
}
for (const [label, snapshot, expected] of [
  ['not-ready', { ...baseSnapshot, status: 'not-ready', complete: false, fresh: false, visibleRows: [] }, 'not-ready'],
  ['refreshing', { ...baseSnapshot, status: 'refreshing', complete: false, fresh: false, visibleRows: [] }, 'refreshing'],
  ['partial', { ...baseSnapshot, status: 'partial', complete: false, fresh: true }, 'partial'],
  ['failed', { ...baseSnapshot, status: 'failed', complete: false, fresh: false, visibleRows: [], failure: 'rpc-error' }, 'failed'],
  ['stale', { ...baseSnapshot, status: 'stale', complete: false, fresh: false, visibleRows: [] }, 'stale'],
  ['empty', { ...baseSnapshot, status: 'empty', complete: true, fresh: true, visibleRows: [] }, 'empty'],
  ['all-hidden', { ...baseSnapshot, status: 'all-hidden', complete: true, fresh: true, visibleRows: [] }, 'all-hidden'],
]) {
  const c = new Context(); await c.plugin(TypertRegistry); await c.plugin(RemoteAccess); await c.plugin(Gateway, {})
  let n = 0
  new CatalogRemote(c, () => { n += 1; return snapshot })
  const g = c.get('typertGateway')
  const out = await g.invoke({ namespace: CATALOG_REMOTE_SERVICE, method: 'read', args: {}, peer: { id: 'o', ctx: c, principal: { kind: 'owner' }, signal: controller.signal, interactions: 'none', dispose: async () => {} } })
  check(out.snapshot.status === expected && out.snapshot.complete === snapshot.complete && out.snapshot.fresh === snapshot.fresh && n === 1,
    `${label}: status/completeness passed through DTO without spawning/refreshing`, JSON.stringify({ status: out.snapshot.status, n }))
  await c.fiber.dispose()
}
// 5. Getter throw -> unavailable; duplicate active instance rejected; disposed old instance can't serve and new instance can register.
{
  const c = new Context(); await c.plugin(TypertRegistry); await c.plugin(RemoteAccess); await c.plugin(Gateway, {})
  const bad = new CatalogRemote(c, () => { throw new Error('/secret/path leaked') })
  const g = c.get('typertGateway')
  const pk = { id: 'o', ctx: c, principal: { kind: 'owner' }, signal: controller.signal, interactions: 'none', dispose: async () => {} }
  let err
  try { await g.invoke({ namespace: CATALOG_REMOTE_SERVICE, method: 'read', args: {}, peer: pk }) } catch (e) { err = e }
  check(err?.code === 'codex-cli/catalog-unavailable' && !String(err?.message).includes('/secret'), 'getter failure maps to fixed unavailable code without path/details leak', JSON.stringify({ code: err?.code, msg: err?.message }))
  let dup
  try { new CatalogRemote(c, getter) } catch (e) { dup = e }
  check(dup?.code === 'codex-cli/catalog-unavailable', 'duplicate active Remote instance on same context is rejected, never silently overwritten')
  await c.fiber.dispose()
  await rejects(() => bad.read(), 'disposed old instance refuses direct read', /codex-cli\/catalog-unavailable|codex-cli\/catalog-forbidden/)
  const c3 = new Context(); await c3.plugin(TypertRegistry); await c3.plugin(RemoteAccess); await c3.plugin(Gateway, {})
  let n3 = 0
  new CatalogRemote(c3, () => { n3 += 1; return baseSnapshot })
  const o3 = await c3.get('typertGateway').invoke({ namespace: CATALOG_REMOTE_SERVICE, method: 'read', args: {}, peer: { id: 'o3', ctx: c3, principal: { kind: 'owner' }, signal: controller.signal, interactions: 'none', dispose: async () => {} } })
  check(o3.snapshot.instanceId === 'inst-a' && n3 === 1, 'new context after unload registers a fresh Remote and reads its own snapshot')
  await c3.fiber.dispose()
}
// 6. Minimal no-Typert context constructs service; no Agent/storage requirement; zero process spawn observed by getter-only.
{
  const bare = new Context()
  let calls = 0
  const direct = new CatalogRemote(bare, () => { calls += 1; return { ...baseSnapshot, routes: [], status: 'not-ready', complete: false, fresh: false, visibleRows: [] } })
  let rejected = false
  try { await direct.read() } catch (e) { rejected = e?.code === 'codex-cli/catalog-forbidden' }
  check(rejected && calls === 0, 'minimal Work host without Typert still constructs service; unauthorized direct read is refused with zero cache/spawn access')
  await bare.fiber.dispose()
}
// 7. Real ModelCatalog snapshots with Work-only, Agent-only and zero actual routes; reads do not refresh/spawn.
{
  const row = id => ({ id, model: id, displayName: `Name ${id}`, hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low' })
  for (const [label, routes] of [
    ['Work-only', [{ provider: 'codex-cli-work', mode: 'chat' }]],
    ['Agent-only', [{ provider: 'codex-cli-agent', mode: 'agent' }]],
    ['zero routes', []],
  ]) {
    let requests = 0
    const srv = { running: true, async request(method) { if (method !== 'model/list') throw new Error('unexpected'); requests += 1; return { data: [row('m1')], nextCursor: null } } }
    const catalog = new ModelCatalog(() => ({ instanceId: `inst-${label}`, configuredBin: 'codex', sourceEpoch: 4, server: srv, routes }), () => 60_000, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
    await catalog.refresh()
    const c = new Context(); await c.plugin(TypertRegistry); await c.plugin(RemoteAccess); await c.plugin(Gateway, {})
    new CatalogRemote(c, () => catalog.snapshot())
    const before = requests
    const out = await c.get('typertGateway').invoke({ namespace: CATALOG_REMOTE_SERVICE, method: 'read', args: {}, peer: { id: 'o', ctx: c, principal: { kind: 'owner' }, signal: controller.signal, interactions: 'none', dispose: async () => {} } })
    check(out.snapshot.instanceId === `inst-${label}` && JSON.stringify(out.snapshot.routes) === JSON.stringify(routes)
      && (routes.length === 0 ? out.snapshot.status === 'ready' || out.snapshot.status === 'empty' : out.snapshot.visibleRows[0]?.id === 'm1')
      && requests === before,
    `${label}: real snapshot routes/rows returned through Gateway read with zero extra model/list or spawn`, JSON.stringify({ status: out.snapshot.status, routes: out.snapshot.routes, requestsAdded: requests - before }))
    await c.fiber.dispose()
  }
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
