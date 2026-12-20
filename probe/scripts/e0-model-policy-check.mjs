// Verify the route's model policy end to end: real app-server, real catalogue,
// real adapter. No inference happens — only `model/list` is read.
import { CodexAppServer } from '../../lib/appserver.js'
import { ModelCatalog } from '../../lib/catalog.js'
import { CodexChatAdapter, DEFAULT_IDLE_TIMEOUT_MS } from '../../lib/adapter.js'
import { codexBin, codexCliVersion } from '../../scripts/lib/codex-bin.mjs'
import { defaultPolicyMatches } from './lib/e0-policy-comparator.mjs'
import { readCatalogPages } from './lib/live-model-selection.mjs'
import { resolvedMatchesExpected } from './lib/b0-projection.mjs'

const logger = { debug: () => {}, warn: message => console.log('[warn]', message) }
const bin = codexBin(); const cliVersion = codexCliVersion(bin)
const server = new CodexAppServer({ bin, cwd: '/tmp', logger, clientVersion: cliVersion })
await server.start()
const capturedPages = []
const originalRequest = server.request.bind(server)
server.request = async (method, params, ...rest) => {
  const result = await originalRequest(method, params, ...rest)
  if (method === 'model/list') capturedPages.push({ params: structuredClone(params ?? {}), result: structuredClone(result) })
  return result
}
const catalog = new ModelCatalog(() => server, () => 60_000)
await catalog.refresh()
let replayIndex = 0
let paged
try {
  paged = await readCatalogPages(async cursor => {
    const entry = capturedPages[replayIndex]
    if (entry === undefined) throw new Error('RPC failure: no captured model/list response')
    if ((entry.params.cursor ?? undefined) !== (cursor ?? undefined)) throw new Error('incomplete catalogue: cursor sequence mismatch')
    replayIndex += 1
    return entry.result
  }, { maxPages: 20, budgetMs: 6000 })
} catch (error) {
  console.log(`FAIL  catalog independent check: ${error instanceof Error ? error.message : String(error)}`)
  await server.stop(); process.exit(1)
}
const visible = []; const seen = new Map()
for (const row of paged.rows) {
  const wireId = typeof row?.id === 'string' && row.id.trim().length > 0 ? row.id.trim() : undefined
  const id = typeof row?.model === 'string' && row.model.trim().length > 0 ? row.model.trim() : undefined
  const effortsRaw = Array.isArray(row?.supportedReasoningEfforts) ? row.supportedReasoningEfforts : undefined
  const efforts = effortsRaw === undefined ? undefined : effortsRaw.map(item => item?.reasoningEffort)
  const emptyEfforts = efforts !== undefined && efforts.length === 0
  const defaultEffort = emptyEfforts ? undefined : (efforts !== undefined && typeof row?.defaultReasoningEffort === 'string' && row.defaultReasoningEffort.trim().length > 0 && efforts.includes(row.defaultReasoningEffort) ? row.defaultReasoningEffort : undefined)
  const valid = wireId !== undefined && id !== undefined && typeof row?.hidden === 'boolean' && typeof row?.displayName === 'string' && row.displayName.trim().length > 0 && efforts !== undefined && efforts.every(x => typeof x === 'string' && x.trim().length > 0) && (emptyEfforts || defaultEffort !== undefined)
  if (!valid) { console.log('FAIL  malformed raw model row'); await server.stop(); process.exit(1) }
  const canonical = JSON.stringify({ id: wireId, hidden: row.hidden, name: row.displayName, efforts, defaultEffort })
  if (seen.has(id)) { if (seen.get(id) !== canonical) { console.log('FAIL  duplicate model row conflict'); await server.stop(); process.exit(1) } continue }
  seen.set(id, canonical)
  if (!row.hidden) visible.push({ id, name: row.displayName, efforts, defaultEffort })
}
const entries = catalog.current()
const all = visible.map(entry => entry.id)
if (visible.length === 0) {
  console.log('FAIL  zero-visible-model classification: complete catalogue has no visible model')
  await server.stop(); process.exit(1)
}
const projectionMatches = entries.length === visible.length && visible.every(exp => { const actual = entries.find(e => e.info.id === exp.id); return actual !== undefined && actual.info.name === exp.name && actual.defaultEffort === exp.defaultEffort && JSON.stringify(actual.efforts.map(e => e.id)) === JSON.stringify(exp.efforts) })
if (!projectionMatches) { console.log('FAIL  production catalog projection differs from raw visible rows'); await server.stop(); process.exit(1) }
const first = visible[0]
console.log(`catalogue    : ${all.length} model(s) -> ${all.join(', ')}; binaryVersion=${cliVersion}`)
let syntheticDisallowed = '__synthetic_not_in_catalog_29b__'
while (seen.has(syntheticDisallowed)) syntheticDisallowed += '_x'
const hasSecondVisible = all.length > 1
function adapter(enabledModels) {
  return new CodexChatAdapter(
    { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
    () => server,
    catalog,
    {
      cwd: () => '/tmp',
      idleRecycleMs: () => 600_000,
      maxThreads: () => 8,
      enabledModels: () => enabledModels,
      ensureServer: async () => server,
      serverStopNotice: () => undefined,
    },
    DEFAULT_IDLE_TIMEOUT_MS,
    logger,
  )
}

let failed = 0
const check = (ok, label, detail) => {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(22)} ${detail}`)
}

// Exact-model resolution can be the first thing a cold process asks for:
// DSH validates an explicit reasoning effort against this metadata before a
// turn starts. It must warm a lazy child and fill its catalog instead of
// returning identity-only metadata from an empty snapshot.
{
  let warmStarted = false
  let ensureCalls = 0
  const coldCatalog = new ModelCatalog(
    () => (warmStarted ? server : undefined),
    () => 60_000,
  )
  const coldExact = new CodexChatAdapter(
    { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
    () => (warmStarted ? server : undefined),
    coldCatalog,
    {
      cwd: () => '/tmp',
      idleRecycleMs: () => 600_000,
      maxThreads: () => 8,
      enabledModels: () => [],
      ensureServer: async () => {
        ensureCalls += 1
        await new Promise(resolve => setTimeout(resolve, 10))
        warmStarted = true
        return server
      },
      serverStopNotice: () => undefined,
    },
    DEFAULT_IDLE_TIMEOUT_MS,
    logger,
  )
  const expected = first
  const firstCold = await coldExact.resolveModel('codex-cli-chat', expected.id)
  const secondCold = await coldExact.resolveModel('codex-cli-chat', expected.id)
  const noEfforts = expected.efforts.length === 0
  check(ensureCalls === 1 && resolvedMatchesExpected(expected, firstCold) && resolvedMatchesExpected(expected, secondCold),
  'cold exact metadata', `id=${expected.id} name=${expected.name} ensure=${ensureCalls} noEfforts=${noEfforts} default=${String(firstCold.reasoning?.defaultEffort)} second=${String(secondCold.reasoning?.defaultEffort)}`)
}

// The catalogue advertises exactly what the route serves, so a switched-off
// model is absent from a selector instead of badged.
const restricted = await adapter([all[0]]).listModels('codex-cli-chat')
check(restricted.length === 1 && restricted[0].id === all[0], 'catalogue narrowed', `-> ${restricted.length} (expected 1)`)
check(restricted.every(model => model.badge === undefined), 'no badge needed', '-> absent entries are simply absent')

// An empty catalogue must not be served while the CLI still has models: a
// zero-model group disappears from a selector entirely.
const cold = new CodexChatAdapter(
  { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
  () => server, new ModelCatalog(() => server, () => 60_000),
  { cwd: () => '/tmp', idleRecycleMs: () => 600000, maxThreads: () => 8,
    enabledModels: () => [], serverStopNotice: () => undefined },
  DEFAULT_IDLE_TIMEOUT_MS, logger,
)
const filled = await cold.listModels('codex-cli-chat')
check(filled.length === all.length, 'cold call self-fills', `-> ${filled.length} (expected ${all.length})`)

// A child that has never answered is a broken route, and saying so is worth more than
// staying visible: standing in the configured ids kept the selector green — and this route
// offered every one of them — while every turn would have failed. The settings panel reads
// the resulting empty group as "not answering", so the reason is still visible there, which
// is where a reader goes when a model is missing.
const orphaned = new CodexChatAdapter(
  { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
  () => undefined, new ModelCatalog(() => undefined, () => 60_000),
  { cwd: () => '/tmp', idleRecycleMs: () => 600000, maxThreads: () => 8,
    enabledModels: () => [all[0], syntheticDisallowed], serverStopNotice: () => undefined },
  DEFAULT_IDLE_TIMEOUT_MS, logger,
)
check(await rejectsListModels(() => orphaned.listModels('codex-cli-chat')),
  'a child that never answered fails instead of standing in', '-> expected a server error')

// The same holds when nothing is configured: "every model" cannot be enumerated without a
// catalogue, so there is no honest stand-in either way.
const unconfigured = new CodexChatAdapter(
  { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
  () => undefined, new ModelCatalog(() => undefined, () => 60_000),
  { cwd: () => '/tmp', idleRecycleMs: () => 600000, maxThreads: () => 8,
    enabledModels: () => [], serverStopNotice: () => undefined },
  DEFAULT_IDLE_TIMEOUT_MS, logger,
)
check(await rejectsListModels(() => unconfigured.listModels('codex-cli-chat')),
  'an unrestricted route fails the same way', '-> expected a server error')

/** True when listing models fails for the reason a dead child gives. */
async function rejectsListModels(run) {
  try {
    await run()
    return false
  } catch (error) {
    return error?.code === 'SERVER'
  }
}

// Request validation is the adapter's job, not the catalogue's.
const disallowedModel = hasSecondVisible ? all[1] : syntheticDisallowed
check(await rejects(() => collect(adapter([all[0]]).stream({ model: disallowedModel }))), 'disabled model refused', `-> ${disallowedModel}${hasSecondVisible ? '' : ' (synthetic disallowed ID; second real visible model not covered)'}`)
// Any id outside the enabled set is refused before the child is touched, which
// also keeps this assertion from spending a request.
check(await rejects(() => collect(adapter([all[0]]).stream({ model: syntheticDisallowed }))), 'unknown id refused too', `-> ${syntheticDisallowed} outside enabled set`)

/** Drain a stream far enough to observe the first failure. */
async function collect(iterable) {
  for await (const _chunk of iterable) { return }
}

/** True when the call fails with the route's unsupported-model code. */
async function rejects(run) {
  try {
    await run()
    return false
  } catch (error) {
    return error?.code === 'MODEL_UNSUPPORTED'
  }
}

// No route-wide level override exists: the catalogue's own default is reported.
// The catalog value must exist first — comparing two `undefined`s would pass
// without proving anything.
const firstResolved = await adapter([]).resolveModel('codex-cli-chat', all[0])
const catalogueResolved = catalog.resolve('codex-cli-chat', all[0])
const noEffortExpected = first.efforts.length === 0
if (noEffortExpected) {
  check(defaultPolicyMatches({ noEfforts: true, resolved: firstResolved }) && catalogueResolved?.reasoning === undefined, 'no supported effort metadata is absent', '-> reasoning omitted, not undefined===undefined comparison')
} else {
  const catalogueDefault = catalogueResolved?.reasoning?.defaultEffort
  check(catalogueDefault !== undefined, 'catalog reports a default level', `-> ${String(catalogueDefault)}`)
  const expectedDefault = first.defaultEffort
  check(expectedDefault === catalogueDefault && defaultPolicyMatches({ noEfforts: false, expectedDefault, resolved: firstResolved }), 'level comes from the CLI', `-> expected ${String(expectedDefault)} resolved ${String(firstResolved.reasoning?.defaultEffort)}`)
}

await server.stop()
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
