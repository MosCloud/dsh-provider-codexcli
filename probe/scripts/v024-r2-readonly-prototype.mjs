#!/usr/bin/env node
/** Step31 R2 read-only admission prototype: pure policy only; no host mutation, no writer. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'

export function inspectFixedTool(rows, registration = {}) {
  if (!Array.isArray(rows) || rows.length !== 1) return { ok: false, reason: rows?.length === 0 ? 'missing-fixed-tool-row' : 'duplicate-fixed-tool-rows' }
  const row = rows[0]; const c = row?.config ?? {}
  if (row?.id !== 'tool-subagent-codex-local' || row?.name !== '@deepseek-ai/dsh-tool-subagent') return { ok: false, reason: 'tool-identity-mismatch' }
  if (c.provider !== 'spawn' || c.toolName !== 'subagent_codex_local' || c.agentPreset !== 'codex-agent' || c.modelSelection !== false || c.modelDiscovery !== false || c.agentOptions?.provider !== 'codex-cli-agent') return { ok: false, reason: 'tool-config-contract-mismatch' }
  if (Object.hasOwn(c.agentOptions ?? {}, 'model') && typeof c.agentOptions.model !== 'string') return { ok: false, reason: 'dynamic-model-config-unprovable' }
  if (Object.hasOwn(c.agentOptions ?? {}, 'reasoningEffort') && typeof c.agentOptions.reasoningEffort !== 'string') return { ok: false, reason: 'dynamic-effort-config-unprovable' }
  if (registration.active !== true || registration.reloaded !== true || !Array.isArray(registration.registeredPresets) || !registration.registeredPresets.includes('codex-agent') || registration.toolRegistered !== true || !Array.isArray(registration.registeredRoutes) || !registration.registeredRoutes.some(r => r?.provider === 'codex-cli-agent' && r?.mode === 'agent')) return { ok: false, reason: 'tool-registration-unverified' }
  return { ok: true, row: structuredClone(row), evidence: { source: registration.source ?? 'runtime-effective', generation: registration.generation ?? null } }
}
export function eligibleModels(snapshot, models, identity = {}) {
  if (snapshot === null || typeof snapshot !== 'object') return { ok: false, reason: 'catalog-unverifiable', candidates: [] }
  if (snapshot.status === 'partial') return { ok: false, reason: 'catalog-partial-unverifiable', candidates: [] }
  if (snapshot.status !== 'ready') return { ok: false, reason: `catalog-status-${String(snapshot.status)}-unverifiable`, candidates: [] }
  if (snapshot.status === 'failed') return { ok: false, reason: 'catalog-failed', candidates: [] }
  if (snapshot.fresh !== true || snapshot.complete !== true) return { ok: false, reason: 'catalog-stale-or-incomplete-unverifiable', candidates: [] }
  if (identity === null || typeof identity !== 'object' || typeof identity.expectedSource !== 'string' || identity.expectedSource.length === 0 || typeof identity.expectedGeneration !== 'string' || identity.expectedGeneration.length === 0 || snapshot.source !== identity.expectedSource || snapshot.generation !== identity.expectedGeneration) return { ok: false, reason: 'catalog-source-unverifiable', candidates: [] }
  if (models !== undefined && (!Array.isArray(models) || models.some(x => typeof x !== 'string' || x.trim().length === 0))) return { ok: false, reason: 'invalid-model-scope', candidates: [] }
  const rows = Array.isArray(snapshot.rows) ? snapshot.rows : []
  const visible = []; const seen = new Set()
  for (const row of rows) {
    if (row === null || typeof row !== 'object' || row.synthetic === true || typeof row.id !== 'string' || row.id.trim().length === 0 || row.hidden !== false || row.disabled === true) continue
    if (!Array.isArray(row.efforts) || row.efforts.length === 0 || typeof row.defaultEffort !== 'string' || !row.efforts.includes(row.defaultEffort)) continue
    if (seen.has(row.id)) continue; seen.add(row.id); visible.push({ id: row.id, efforts: Array.isArray(row.efforts) ? [...row.efforts] : [], hasDeclaredEfforts: Array.isArray(row.efforts) && row.efforts.length > 0, protocolUsableAsTrustedComplete: Array.isArray(row.efforts) && row.efforts.length > 0 })
  }
  const scope = models === undefined || models.length === 0 ? undefined : new Set(models)
  const candidates = visible.filter(x => scope === undefined || scope.has(x.id))
  if (candidates.length === 0) return { ok: false, reason: 'no-eligible-models', candidates: [] }
  return { ok: true, reason: undefined, candidates }
}
export function inspectSelection(agentOptions, candidates) {
  const raw = structuredClone(agentOptions ?? {}); const model = raw.model
  if (typeof model !== 'string' || model.length === 0) return { ok: false, status: 'unconfigured', reason: 'model-missing', raw }
  const candidate = candidates.find(x => x.id === model)
  if (candidate === undefined) return { ok: false, status: 'disabled-or-unavailable', reason: 'model-not-in-candidates', raw }
  if (!Object.hasOwn(raw, 'reasoningEffort') || raw.reasoningEffort === undefined) return { ok: true, status: 'auto', effort: 'auto', keyOmitted: true, protocolWarning: candidate.hasDeclaredEfforts ? undefined : 'current-production-catalog-protocol-rejects-empty-efforts', raw }
  if (typeof raw.reasoningEffort !== 'string' || !candidate.efforts.includes(raw.reasoningEffort)) return { ok: false, status: 'invalid-effort', reason: 'effort-not-declared', raw }
  return { ok: true, status: 'explicit', effort: raw.reasoningEffort, keyOmitted: false, raw }
}
export function previewSelection(agentOptions, model, effort, candidates) {
  const candidate = candidates.find(x => x.id === model); if (candidate === undefined) return { ok: false, reason: 'model-not-in-candidates' }
  const preview = structuredClone(agentOptions ?? {})
  if (effort === 'auto' || effort === undefined) delete preview.reasoningEffort
  else if (typeof effort !== 'string' || !candidate.efforts.includes(effort)) return { ok: false, reason: 'effort-not-declared', preview: structuredClone(agentOptions ?? {}), suggestion: 'ask-user-to-confirm-auto' }
  else preview.reasoningEffort = effort
  preview.model = model
  return { ok: true, preview, changedKeys: ['model', ...(effort === 'auto' || effort === undefined ? (Object.hasOwn(agentOptions ?? {}, 'reasoningEffort') ? ['reasoningEffort'] : []) : ['reasoningEffort'])] }
}
export function ownerReadOnlyView({ identity, isOwner, loaders }) {
  const calls = []
  if (isOwner !== true || typeof identity !== 'string' || identity.trim().length === 0) return { ok: false, reason: 'owner-required', calls }
  if (loaders === null || typeof loaders !== 'object' || typeof loaders.rows !== 'function' || typeof loaders.registration !== 'function' || typeof loaders.snapshot !== 'function') return { ok: false, reason: 'loader-unavailable', calls }
  calls.push('tool-row'); const rows = loaders.rows(); calls.push('registration'); const registration = loaders.registration(); const tool = inspectFixedTool(rows, registration); if (!tool.ok) return { ok: false, reason: tool.reason, calls }
  calls.push('catalog'); const snapshot = loaders.snapshot(); const eligible = eligibleModels(snapshot, loaders.models, loaders.identityCatalog); if (!eligible.ok) return { ok: false, reason: eligible.reason, calls }
  return { ok: true, selection: inspectSelection(tool.row.config.agentOptions, eligible.candidates), calls }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`); if (!ok) failed += 1 }
  const patch = parse(readFileSync(join(process.cwd(), 'cordis.patch.yml'), 'utf8'))
  const actualRows = (Array.isArray(patch) ? patch : []).flatMap(x => Array.isArray(x?.insert) ? x.insert : [])
  const fixed = actualRows.filter(r => r?.id === 'tool-subagent-codex-local')
  const reg = { active: true, reloaded: true, registeredPresets: ['codex-agent'], toolRegistered: true, registeredRoutes: [{ provider: 'codex-cli-agent', mode: 'agent' }], source: 'runtime-effective-overlay', generation: 'g1' }
  check(inspectFixedTool(fixed, reg).ok === true && fixed.length === 1, 'actual patch fixed tool row passes identity/config/registration contract')
  check(!inspectFixedTool([], reg).ok && !inspectFixedTool([fixed[0], fixed[0]], reg).ok && !inspectFixedTool([{ ...fixed[0], id: 'other' }], reg).ok, 'missing/duplicate/identity-mismatch rows refused')
  check(!inspectFixedTool([{ ...fixed[0], config: { ...fixed[0].config, modelSelection: true } }], reg).ok && !inspectFixedTool(fixed, { ...reg, reloaded: false }).ok && !inspectFixedTool(fixed, { ...reg, registeredPresets: ['work'] }).ok, 'contract/modelSelection/reload/preset registration negatives refused')
  check(!inspectFixedTool([{ ...fixed[0], config: { ...fixed[0].config, agentOptions: { ...fixed[0].config.agentOptions, model: { $eval: 'dynamic' } } } }], reg).ok, 'dynamic expression config value is not treated as static valid')
  const snap = { status: 'ready', fresh: true, complete: true, source: 'cli-A', generation: 'g1', rows: [{ id: 'm1', hidden: false, efforts: ['low', 'high'], defaultEffort: 'low' }, { id: 'm2', hidden: true, efforts: ['low'], defaultEffort: 'low' }, { id: 'm3', hidden: false, efforts: ['low'], defaultEffort: 'low' }, { id: 'fake', hidden: false, synthetic: true, efforts: ['low'], defaultEffort: 'low' }] }
  const ident = { expectedSource: 'cli-A', expectedGeneration: 'g1' }
  check(eligibleModels(snap, [], ident).candidates.map(x => x.id).join(',') === 'm1,m3', 'models=[] uses visible real intersection; hidden and synthetic excluded')
  check(eligibleModels(snap, ['m3'], ident).candidates.map(x => x.id).join(',') === 'm3', 'non-empty scope intersects visible catalog')
  check(!eligibleModels(snap, ['hidden-only'], ident).ok && !eligibleModels(snap, ['bad', ''], ident).ok, 'empty intersection and invalid scope have no candidates')
  check(!eligibleModels({ ...snap, status: 'partial' }, [], ident).ok && !eligibleModels({ ...snap, fresh: false }, [], ident).ok && !eligibleModels({ ...snap, status: 'failed' }, [], ident).ok && !eligibleModels({ ...snap, status: 'stale', fresh: true, complete: true }, [], ident).ok && !eligibleModels({ ...snap, generation: 'g2' }, [], ident).ok, 'partial/stale/failed/contradictory-state/source-generation change not trusted candidates')
  const cands = eligibleModels(snap, [], ident).candidates
  const base = { model: 'm1', maxTokens: 777, preserveSentinel: { a: 1 } }
  const auto = inspectSelection(base, cands); check(auto.ok && auto.status === 'auto' && auto.keyOmitted && !Object.hasOwn(auto.raw, 'reasoningEffort'), 'auto omits reasoningEffort key and preserves unrelated fields')
  check(inspectSelection({ ...base, reasoningEffort: 'high' }, cands).status === 'explicit' && inspectSelection({ ...base, reasoningEffort: 'ultra' }, cands).status === 'invalid-effort' && inspectSelection({ model: 'missing' }, cands).status === 'disabled-or-unavailable', 'explicit legal/illegal/disabled selection statuses without auto rewrite')
  const noEffortTrusted = eligibleModels({ ...snap, rows: [{ id: 'none', hidden: false, efforts: [] }] }, [], ident); const futureNoEffort = inspectSelection({ model: 'none' }, [{ id: 'none', efforts: [], hasDeclaredEfforts: false }])
  check(noEffortTrusted.ok === false && futureNoEffort.ok && futureNoEffort.status === 'auto' && inspectSelection({ model: 'none', reasoningEffort: 'low' }, [{ id: 'none', efforts: [] }]).status === 'invalid-effort', 'empty-effort/missing-default row is not a trusted production candidate; separate future pure-policy input allows auto only and rejects explicit effort')
  const keep = previewSelection({ ...base, reasoningEffort: 'high' }, 'm1', 'high', cands); const incompat = previewSelection({ ...base, reasoningEffort: 'high' }, 'm3', 'high', cands); const toAuto = previewSelection({ ...base, reasoningEffort: 'high' }, 'm3', 'auto', cands)
  check(keep.ok && keep.preview.reasoningEffort === 'high' && keep.preview.maxTokens === 777 && keep.preview.preserveSentinel.a === 1 && !incompat.ok && incompat.suggestion === 'ask-user-to-confirm-auto' && JSON.stringify(incompat.preview) === JSON.stringify({ ...base, reasoningEffort: 'high' }) && toAuto.ok && !Object.hasOwn(toAuto.preview, 'reasoningEffort') && toAuto.preview.maxTokens === 777, 'preview keeps compatible explicit effort, rejects incompatible without mutating, auto removes key, unrelated sentinels preserved')
  const makeLoaders = (counts, over = {}) => ({ rows: () => { counts.rows += 1; return over.rows ?? fixed }, registration: () => { counts.registration += 1; return over.registration ?? reg }, snapshot: () => { counts.snapshot += 1; return over.snapshot ?? snap }, identityCatalog: ident })
  const counts = { rows: 0, registration: 0, snapshot: 0 }; const ro = ownerReadOnlyView({ identity: 'owner-1', isOwner: true, loaders: makeLoaders(counts) })
  check(ro.ok && ro.selection.status !== undefined && counts.rows === 1 && counts.registration === 1 && counts.snapshot === 1 && ro.calls.length === 3, 'owner read-only view performs expected reads')
  for (const [id, owner, label] of [['owner-2', false, 'non-owner'], ['', true, 'missing-identity'], ['', false, 'missing-identity-nonowner']]) { const deniedCounts = { rows: 0, registration: 0, snapshot: 0 }; const denied = ownerReadOnlyView({ identity: id, isOwner: owner, loaders: makeLoaders(deniedCounts) }); check(!denied.ok && denied.reason === 'owner-required' && denied.calls.length === 0 && deniedCounts.rows === 0 && deniedCounts.registration === 0 && deniedCounts.snapshot === 0, `${label} denied before any loader executes (real getter/read counters zero)`) }
{ const nullScopeCounts = { rows: 0, registration: 0, snapshot: 0 }; const nullScope = ownerReadOnlyView({ identity: 'owner-1', isOwner: true, loaders: { ...makeLoaders(nullScopeCounts), models: null } }); check(!nullScope.ok && nullScope.reason === 'invalid-model-scope' && nullScopeCounts.snapshot === 1, 'owner read view passes models scope through unchanged: null is invalid scope, not unlimited default') }
  const forgedCounts = { rows: 0, registration: 0, snapshot: 0 }; const forged = ownerReadOnlyView({ identity: 'forged-owner-claims', isOwner: false, loaders: makeLoaders(forgedCounts) }); check(!forged.ok && forgedCounts.rows + forgedCounts.registration + forgedCounts.snapshot === 0, 'forged owner claim denied with zero protected reads')
  const frozen = JSON.stringify(fixed); const c1 = { rows: 0, registration: 0, snapshot: 0 }, c2 = { rows: 0, registration: 0, snapshot: 0 }; const first = ownerReadOnlyView({ identity: 'owner-1', isOwner: true, loaders: makeLoaders(c1) }); const second = ownerReadOnlyView({ identity: 'owner-1', isOwner: true, loaders: makeLoaders(c2) }); check(first.calls.join() === second.calls.join() && JSON.stringify(fixed) === frozen && JSON.stringify(first.selection.raw) === JSON.stringify(second.selection.raw) && c1.rows + c2.rows === 2, 'initial/repeat/reconnect-shaped read has identical inputs and zero config/marker writes (only read counters)')
  const overrideRows = [{ ...fixed[0], config: { ...fixed[0].config, agentOptions: { ...fixed[0].config.agentOptions, model: 'runtime-override-model' } } }]; const over = inspectFixedTool(overrideRows, reg); check(over.ok && over.row.config.agentOptions.model === 'runtime-override-model' && over.row.config.agentOptions.model !== fixed[0].config.agentOptions.model, 'runtime user override row is returned as effective source instead of repository template default')
  console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
}
