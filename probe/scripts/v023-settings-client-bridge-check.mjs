#!/usr/bin/env node
import { createRefreshCatalog, createSettingsHost, findNamespace, modelsOriginOf, snapshotFromEntry } from '../../lib/settings-client-bridge.js'
import { cliRestoreKind } from '../../lib/settings-controller.js'
let failed = 0
const check = (ok, name, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`); if (!ok) failed += 1 }
const ns = 'llm-codex-cli'
const entry = (extra = {}) => ({ ns, revision: 3, value: { models: ['a'], refreshToken: 0 }, user: { models: ['a'] }, ...extra })
const view = rows => ({ writable: true, namespaces: rows })
const face = { async describe() { return { ok: true, value: view([{ ns: 'other', revision: 1, value: {}, user: {} }, entry()]) } }, async mutate(namespace, ops, expected) { if (namespace !== ns || expected !== 3) return { ok: false, error: { code: 'settings/conflict' } }; return { ok: true, value: entry({ revision: 4, value: { models: ops[0].value, refreshToken: 0 } }) } } }
const modelCalls = []
const modelScope = { async save(request) { modelCalls.push(structuredClone(request)); return { ok: true, value: entry({ revision: 4, value: { models: request.models, refreshToken: 0 } }) } } }
const host = createSettingsHost(face, ns, modelScope); const d = await host.describe()
check(d.ok && d.value.ns === ns && d.value.revision === 3 && d.value.writable === true && d.value.modelsOrigin === 'explicit', 'bridge finds exact namespace, revision/writable and explicit user models origin')
check(modelsOriginOf({ user: {} }) === 'unset' && modelsOriginOf({}) === 'unknown' && modelsOriginOf({ user: { models: 'bad' } }) === 'unknown', 'origin distinguishes explicit [] from unset and unknown without guessing')
const m = await host.mutate(ns, [{ op: 'set', path: ['models'], value: ['b'] }], 3)
check(m.ok && m.value.revision === 4 && m.value.value.models[0] === 'b' && m.value.modelsOrigin === 'explicit'
  && modelCalls.length === 1 && modelCalls[0].revision === 3 && modelCalls[0].models.join() === 'b',
  'explicit models set uses the owner writer and produces admitted snapshot without inventing root state')
check(findNamespace(view([entry()]), ns)?.revision === 3 && (await createSettingsHost({ describe: async () => ({ ok: false, error: { code: 'transport/x' } }), mutate: async () => ({ ok: false }) }, ns).describe()).ok === false, 'missing/malformed namespace and remote failure are typed errors')
const conflict = await createSettingsHost({ ...face, mutate: async () => ({ ok: false, error: { code: 'settings/conflict' } }) }, ns).mutate(ns, [], 3)
check(conflict.ok === false && conflict.error.code === 'settings/conflict', 'remote conflict error is preserved')
const catalog = createRefreshCatalog({ async catalog() { return { ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }, { id: 'b' }, { id: 'a' }] }, { id: 'codex-cli-agent', models: [] }, { id: 'other', models: [{ id: 'x' }] }] } } } }, ns)
const read = await catalog.read()
check(read.ok && read.models.join() === 'a,b', 'catalog adapter consumes Work group and deduplicates ids, ignores unrelated providers', read)
const missing = await createRefreshCatalog(undefined, ns).read()
check(missing.ok === false, 'missing models face reports catalogue unavailable rather than empty success')
// Transport and malformed shapes stay conservative.
{
  const thrown = await createSettingsHost({ describe: async () => { throw new Error('socket closed') }, mutate: async () => { throw new Error('socket closed') } }, ns).describe()
  check(thrown.ok === false && thrown.error?.code === 'transport/unknown', 'transport exception maps to transport/unknown', thrown)
  const thrownMutate = await createSettingsHost(face, ns).mutate('other', [], 3)
  check(thrownMutate.ok === false && thrownMutate.error?.code === 'settings/missing-namespace', 'mutate refuses a foreign namespace before touching the face')
  const malformed = await createSettingsHost({ describe: async () => ({ ok: true, value: { writable: true, namespaces: [{ ns, revision: 1, value: null, user: {} }] } }), mutate: async () => ({ ok: false }) }, ns).describe()
  check(malformed.ok === false && malformed.error?.code === 'settings/malformed', 'malformed value fails closed as settings/malformed', malformed)
  const dynamic = modelsOriginOf({ user: { models: { $jsExpr: '!!process.env.X' } } })
  const mixed = modelsOriginOf({ user: { models: ['a', { $jsExpr: 'x' }] } })
  const empty = modelsOriginOf({ user: { models: [] } })
  check(dynamic === 'unknown' && mixed === 'unknown' && empty === 'explicit', 'dynamic expressions and mixed arrays are unknown; explicit [] stays explicit', { dynamic, mixed, empty })
}
// B5: bridge exposes base/user CLI provenance without guessing inheritance from effective value alone.
{
  const explicitBase = snapshotFromEntry({ ns, revision: 3, value: { codexBin: '/base', models: ['a'] }, user: { codexBin: '/base', models: ['a'] }, base: { codexBin: '/base' } }, ns, true)
  const nullBase = snapshotFromEntry({ ns, revision: 4, value: { codexBin: null, models: ['a'] }, user: { codexBin: null, models: ['a'] }, base: { codexBin: null } }, ns, true)
  const inherited = snapshotFromEntry({ ns, revision: 5, value: { codexBin: '/base', models: ['a'] }, user: { models: ['a'] }, base: { codexBin: '/base' } }, ns, true)
  check(explicitBase?.baseCodexBin === '/base' && explicitBase.userCodexBin === '/base' && explicitBase.cliOrigin === 'explicit'
    && cliRestoreKind(explicitBase) === 'base-value',
    'B5 bridge preserves explicit base-valued CLI provenance and classifies it as base-value', explicitBase)
  check(nullBase?.baseCodexBin === null && nullBase.userCodexBin === null && nullBase.cliOrigin === 'unknown'
    && cliRestoreKind(nullBase) === 'base-value',
    'B5 bridge preserves explicit-null provenance and controller classifies it as base-value', nullBase)
  check(inherited?.baseCodexBin === '/base' && inherited.userCodexBin === undefined && inherited.cliOrigin === 'unset'
    && cliRestoreKind(inherited) === 'inherited',
    'B5 bridge keeps genuine unset inheritance distinct from base-value', inherited)
}
// Real Remote namespace shape (extra schema/secrets/applies fields) is accepted.
{
  const realEntry = { autoGenerate: false, ns, schema: { type: 'object' }, value: { models: ['a'], refreshToken: 0 }, user: { models: ['a'] }, applies: 'live', secrets: [], revision: 7 }
  const host = createSettingsHost({ describe: async () => ({ ok: true, value: { writable: true, hasDocument: true, namespaces: [realEntry] } }), mutate: async () => ({ ok: true, value: { ...realEntry, revision: 8 } }) }, ns, { async save(request) { return { ok: true, value: { ...realEntry, revision: 8, value: { ...realEntry.value, models: request.models } } } } })
  const described = await host.describe(); const mutated = await host.mutate(ns, [{ op: 'set', path: ['models'], value: ['a'] }], 7)
  check(described.ok && described.value.revision === 7 && described.value.modelsOrigin === 'explicit' && mutated.ok && mutated.value.revision === 8,
    'real Remote describe/mutate namespace shape maps to the bridge snapshot', { described, mutated })
}
// Model writes never fall back to generic settings: combined ops, unset, missing owner writer and writer failures fail closed.
{
  let genericCalls = 0
  const countingFace = { ...face, async mutate(...args) { genericCalls += 1; return face.mutate(...args) } }
  const writer = createSettingsHost(countingFace, ns, modelScope)
  const unset = await writer.mutate(ns, [{ op: 'unset', path: ['models'] }], 3)
  const combined = await writer.mutate(ns, [{ op: 'set', path: ['models'], value: [] }, { op: 'set', path: ['refreshToken'], value: 1 }], 3)
  const nested = await writer.mutate(ns, [{ op: 'set', path: ['models', '0'], value: 'b' }], 3)
  const missing = await createSettingsHost(countingFace, ns).mutate(ns, [{ op: 'set', path: ['models'], value: [] }], 3)
  const failed = await createSettingsHost(countingFace, ns, { async save() { return { ok: false, error: { code: 'settings/conflict', message: 'stale' } } } }).mutate(ns, [{ op: 'set', path: ['models'], value: [] }], 3)
  const other = await writer.mutate(ns, [{ op: 'set', path: ['refreshToken'], value: 1 }], 3)
  check(!unset.ok && !combined.ok && !nested.ok && !missing.ok && missing.error.code === 'settings/rejected'
    && failed.error.code === 'settings/conflict' && other.ok && genericCalls === 1,
    'models combinations, unset, nested path and missing/failed owner writer never fall back to generic settings',
    { unset, combined, nested, missing, failed, other, genericCalls })
}
// Catalog failures, custom public routes and zero public routes.
{
  let calls = 0
  const failing = await createRefreshCatalog({ async catalog() { calls += 1; return { ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }] }], failures: [{ id: 'codex-cli-work' }] } } } }, ns).read()
  check(failing.ok === false && calls === 1, 'a failure for a public route fails the whole catalog read')
  const unrelated = await createRefreshCatalog({ async catalog() { return { ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }] }], failures: [{ id: 'other' }] } } } }, ns).read()
  check(unrelated.ok === true && unrelated.models.join() === 'a', 'a failure for an unrelated provider is ignored')
  const custom = await createRefreshCatalog({ async catalog() { return { ok: true, value: { groups: [{ id: 'my-route', models: [{ id: 'x' }] }, { id: 'codex-cli-work', models: [{ id: 'a' }] }], failures: [] } } } }, ns, () => ['my-route']).read()
  check(custom.ok === true && custom.models.join() === 'x', 'custom public route ids drive catalog filtering', custom)
  let zeroCalls = 0
  const zero = await createRefreshCatalog({ async catalog() { zeroCalls += 1; return { ok: true, value: { groups: [], failures: [] } } } }, ns, () => []).read()
  check(zero.ok === true && Array.isArray(zero.models) && zero.models.length === 0 && zeroCalls === 0, 'zero public routes make no catalog request', zero)
}
// Gateway carrier failures are normalized to transport/unknown; settings refusals stay typed.
{
  const gateway = await createSettingsHost({ describe: async () => ({ ok: false, error: { code: 'gateway/internal', message: 'client api: settings/describe failed: offline' } }), mutate: async () => ({ ok: false, error: { code: 'gateway/cancelled', message: 'aborted' } }) }, ns)
  const described = await gateway.describe()
  const mutated = await gateway.mutate(ns, [], 3)
  check(described.ok === false && described.error?.code === 'transport/unknown' && described.error?.message.includes('offline'), 'gateway/internal describe failure maps to transport/unknown with detail', described)
  check(mutated.ok === false && mutated.error?.code === 'transport/unknown', 'gateway/cancelled mutate failure maps to transport/unknown', mutated)
  const rejected = await createSettingsHost({ describe: async () => ({ ok: true, value: view([entry()]) }), mutate: async () => ({ ok: false, error: { code: 'settings/rejected', message: 'invalid value' } }) }, ns).mutate(ns, [], 3)
  check(rejected.ok === false && rejected.error?.code === 'settings/rejected', 'settings/rejected stays a definite typed refusal', rejected)
}
console.log(failed ? `\n${failed} FAILED` : '\nALL PASS'); process.exitCode = failed ? 1 : 0
