// Zero-inference smoke for dsh-provider-codexcli M0:
// spawn -> initialize -> model/list -> catalog projection -> shutdown.
// No turn/start, so no quota is consumed.
import { CodexAppServer } from '../../lib/appserver.js'
import { writeStageResult } from '../../scripts/lib/upgrade-result.mjs'
import { ModelCatalog } from '../../lib/catalog.js'
import { readCatalogPages } from './lib/live-model-selection.mjs'
import { resolvedMatchesExpected } from './lib/b0-projection.mjs'
import { codexBin, codexCliVersion } from '../../scripts/lib/codex-bin.mjs'
import { validateInitializeResponse, loadHandshakeSchemas, HandshakeValidationError } from '../../scripts/lib/handshake-validation.mjs'
import { fileURLToPath } from 'node:url'

class CatalogSmokeError extends Error { constructor(category, message) { super(message); this.category = category; this.name = 'CatalogSmokeError' } }
const logger = {
  debug: (m) => console.log('[debug]', m),
  warn: (m) => console.log('[warn]', m),
}

const t0 = Date.now()
const s = () => `+${((Date.now() - t0) / 1000).toFixed(2)}s`
let failed = false
const check = (ok, label, detail = '') => {
  console.log(s(), `${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failed = true
  return ok
}

const bin = codexBin()
let server
let failure
let observedVersion
let smokeEvidence = []

try {
  // Snapshot candidate schema bytes BEFORE starting any candidate process (including --version).
  const schemaDir = process.env.DSH_UPGRADE_CANDIDATE_SCHEMA_DIR || fileURLToPath(new URL('../../probe/codex-schema', import.meta.url))
  const handshakeSchemas = loadHandshakeSchemas(schemaDir)
  const version = codexCliVersion(bin); observedVersion = version
  const expectedVersion = process.env.DSH_UPGRADE_EXPECTED_VERSION
  if (typeof expectedVersion === 'string' && expectedVersion.length > 0 && expectedVersion !== version) throw new HandshakeValidationError('version-binding', `handshake binary version ${version} differs from L0 candidate version ${expectedVersion}`)
  let rawInitialize
  server = new CodexAppServer({
    bin,
    cwd: '/tmp',
    logger,
    clientVersion: version,
    onInitializeResponse: raw => {
      rawInitialize = raw
      const checked = validateInitializeResponse(raw, { expectedVersion: version, schemas: handshakeSchemas })
      console.log(s(), `initialize handshake schema/version ok: fields=userAgent,codexHome,platformFamily,platformOs productVersion=${checked.userAgentVersion}`)
    },
  })
  await server.start()
  check(rawInitialize !== undefined, 'raw InitializeResponse was captured before server became alive')
  console.log(s(), 'initialized; process running =', server.running)
  check(server.running === true, 'app-server started', 'fields=userAgent,codexHome,platformFamily,platformOs')
  check(rawInitialize !== undefined,
    'server initialize response schema/version validated', `binaryVersion=${String(version)}`)

  // Capture the exact model/list request/response batch made by the production catalog.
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
  const replayFetch = async cursor => {
    const entry = capturedPages[replayIndex]
    if (entry === undefined) throw new CatalogSmokeError('rpc-error', 'no captured model/list response for next sequential page')
    if ((entry.params.cursor ?? undefined) !== (cursor ?? undefined)) throw new CatalogSmokeError('invalid-cursor', 'captured model/list cursor sequence does not match independent replay')
    replayIndex += 1
    return entry.result
  }
  let paged
  try { paged = await readCatalogPages(replayFetch, { maxPages: 20, budgetMs: 6000 }) } catch (error) {
    if (error instanceof CatalogSmokeError) throw error
    const message = error instanceof Error ? error.message : String(error)
    const category = /cursor cycle/.test(message) ? 'cursor-cycle' : /exceeded/.test(message) ? 'page-limit' : /nextCursor|cursor/.test(message) ? 'invalid-cursor' : /time budget/.test(message) ? 'catalog-budget' : /malformed model\/list page/.test(message) ? 'rpc-error' : 'catalog-error'
    throw new CatalogSmokeError(category, message)
  }
  const rows = paged.rows
  console.log(s(), 'model/list captured RPC requests =', capturedPages.length, 'independent pages =', paged.pageCount, 'rows =', rows.length)
  if (capturedPages.length !== paged.pageCount || replayIndex !== capturedPages.length || paged.pageCount < 1) throw new CatalogSmokeError('rpc-count-mismatch', `captured=${capturedPages.length} replayed=${replayIndex}`)
  check(paged.complete === true && paged.nextCursor === null && paged.pageCount === capturedPages.length && paged.pageCount >= 1, 'captured model/list batch independently terminates with explicit null cursor and exact sequential RPC count', JSON.stringify({ rpcRequests: capturedPages.length, replayPages: paged.pageCount }))
  const hidden = rows.filter(r => r?.hidden === true).length
  console.log(s(), `visible = ${rows.length - hidden}, hidden = ${hidden}`)
  if (rows.length === 0) throw new CatalogSmokeError('catalog-empty', 'complete catalogue contains no rows')
  if (rows.length - hidden === 0) throw new CatalogSmokeError('all-hidden', 'catalogue rows are all hidden')
  check(rows.length - hidden > 0, 'at least one model is visible', `${rows.length - hidden}`)
  // Independent projection from raw rows (does not rely on catalog snapshot flags).
  const expected = new Map(); let conflict = false; let malformed = 0
  for (const row of rows) {
    const wireId = typeof row?.id === 'string' && row.id.trim().length > 0 ? row.id.trim() : undefined
    const id = typeof row?.model === 'string' && row.model.trim().length > 0 ? row.model.trim() : undefined
    const effortsRaw = Array.isArray(row?.supportedReasoningEfforts) ? row.supportedReasoningEfforts : undefined
    const efforts = effortsRaw === undefined ? undefined : effortsRaw.map(item => item?.reasoningEffort)
    const emptyEfforts = efforts !== undefined && efforts.length === 0
    const defaultEffort = emptyEfforts ? undefined : (efforts !== undefined && typeof row?.defaultReasoningEffort === 'string' && row.defaultReasoningEffort.trim().length > 0 && efforts.includes(row.defaultReasoningEffort) ? row.defaultReasoningEffort : undefined)
    const valid = wireId !== undefined && id !== undefined && typeof row.hidden === 'boolean' && typeof row.displayName === 'string' && row.displayName.trim().length > 0 && efforts !== undefined && efforts.every(x => typeof x === 'string' && x.trim().length > 0) && (emptyEfforts || defaultEffort !== undefined)
    if (!valid) { malformed += 1; continue }
    const signature = JSON.stringify({ id: wireId, hidden: row.hidden, name: row.displayName, efforts, defaultEffort })
    if (expected.has(id)) { if (expected.get(id).signature !== signature) conflict = true; continue }
    expected.set(id, { signature, entry: row.hidden ? undefined : { id, name: row.displayName, efforts, defaultEffort } })
  }
  const expectedVisible = [...expected.values()].filter(v => v.entry !== undefined).map(v => v.entry)
  const entries = catalog.current()
  console.log(s(), 'catalog entries =', entries.length)
  const projectedOk = entries.length === expectedVisible.length && expectedVisible.every(exp => { const actual = entries.find(e => e.info.id === exp.id); return actual !== undefined && actual.info.name === exp.name && actual.defaultEffort === exp.defaultEffort && JSON.stringify(actual.efforts.map(e => e.id)) === JSON.stringify(exp.efforts) })
  if (malformed > 0) throw new CatalogSmokeError('malformed-row', `raw malformed rows: ${malformed}`)
  if (conflict) throw new CatalogSmokeError('duplicate-conflict', 'duplicate execution key has conflicting metadata')
  if (!projectedOk) throw new CatalogSmokeError('projection-mismatch', `expected=${expectedVisible.length} actual=${entries.length}`)
  check(malformed === 0 && !conflict && projectedOk, 'raw independent projection matches production catalog for every visible row and duplicate consistency', JSON.stringify({ expected: expectedVisible.length, actual: entries.length, malformed, conflict }))
  check(entries.length > 0, 'catalog projected entries', `${entries.length}`)
  for (const e of entries.slice(0, 4)) {
    const efforts = e.efforts.map(x => x.id).join('/')
    console.log(s(), `   ${e.info.id.padEnd(22)} ctx=${String(e.contextWindow ?? '?').padEnd(7)} default=${e.defaultEffort ?? '-'} efforts=${efforts}`)
  }
  const firstExpected = expectedVisible[0]
  const resolved = firstExpected === undefined ? undefined : catalog.resolve('codex-cli-chat', firstExpected.id)
  console.log(s(), 'resolve check:', resolved === undefined ? 'MISS' : `${resolved.id} ctx=${resolved.context?.contextWindow ?? '?'} efforts=${resolved.reasoning?.efforts.length ?? 0}`)
  if (!resolvedMatchesExpected(firstExpected, resolved)) throw new CatalogSmokeError('projection-mismatch', 'resolve result does not match independently expected id/name/efforts/default effort')
  check(true, 'catalog resolves first independently expected visible row with matching id/name/efforts/default effort presence', JSON.stringify({ efforts: firstExpected.efforts.length, reasoningPresent: resolved?.reasoning !== undefined, defaultEffort: resolved?.reasoning?.defaultEffort ?? null }))
  smokeEvidence = [`b0:handshake+catalog:version=${version}`, `b0:catalog:rpc=${capturedPages.length},rows=${rows.length}`]
} catch (error) {
  if (error instanceof HandshakeValidationError) failure = `${error.category}: ${error.message}`
  else if (error instanceof CatalogSmokeError) failure = `catalog-failed[${error.category}]`
  else failure = typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? `startup-failed[${error.code}]` : `startup-failed[${error?.name === 'AbortError' ? 'ABORTED' : 'ERROR'}]`
} finally {
  await server?.stop().catch(() => {})
  if (server !== undefined) console.log(s(), 'stopped; stderr tail =', server.stderr.length, 'lines')
}

let smokeStatus = 'PASS'; let smokeError
if (failure !== undefined) {
  console.log(s(), 'SMOKE FAILED:', failure)
  process.exitCode = 1; smokeStatus = 'FAIL'; smokeError = failure
} else if (failed) {
  console.log(s(), 'SMOKE FAILED: one or more checks did not pass')
  process.exitCode = 1; smokeStatus = 'FAIL'
} else {
  console.log(s(), 'SMOKE PASS')
}
if (typeof process.env.DSH_UPGRADE_STAGE_RESULT === 'string' && process.env.DSH_UPGRADE_STAGE_RESULT.length > 0) {
  try { writeStageResult(process.env.DSH_UPGRADE_STAGE_RESULT, { status: smokeStatus, source: process.env.DSH_UPGRADE_FIXTURE === '1' ? 'fixture' : 'unknown', ...(typeof observedVersion === 'string' ? { candidateVersion: observedVersion } : {}), ...(smokeError === undefined ? {} : { error: smokeError }), evidence: smokeStatus === 'PASS' ? smokeEvidence : [] }) } catch {}
}
