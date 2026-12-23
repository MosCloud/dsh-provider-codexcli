/** 34A read-only R2 delegation-defaults pure policy. No writer, Remote, host loading or mutation. */
import type { RemoteCatalogRow, RemoteCatalogSnapshot, RemoteCatalogView, RemoteRouteState } from './settings-catalog-client.js'
import { parseRemoteCatalogView, sameCatalogEvidence } from './settings-catalog-client.js'
import type { CatalogSnapshotLike } from './settings-controller.js'
import { catalogSets } from './settings-controller.js'

export const FIXED_DELEGATION_TOOL = Object.freeze({ id: 'tool-subagent-codex-local', plugin: '@deepseek-ai/dsh-tool-subagent', provider: 'spawn', toolName: 'subagent_codex_local', preset: 'codex-agent', agentProvider: 'codex-cli' })
export interface DelegationRuntimeRegistration {
  readonly active: boolean
  readonly reloaded: boolean
  readonly toolRegistered: boolean
  readonly registeredPresets: readonly string[]
  readonly registeredRoutes?: readonly { readonly provider: string; readonly mode: 'chat' | 'agent'; readonly builtin?: true }[]
  readonly source?: string
}
export interface DelegationCandidate extends RemoteCatalogRow { readonly efforts: readonly string[]; readonly defaultEffort: string }
export interface DelegationAgentOptions { readonly provider?: string; readonly model?: string; readonly reasoningEffort?: string; readonly [key: string]: unknown }
type Reason = string
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const nonempty = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.trim() === v
const READ_ONLY_FIELDS = ['provider', 'maxTokens', 'preset', 'tools'] as const

/** Verify the runtime-effective fixed delegation tool row; the YAML template alone is never proof. */
export function inspectEffectiveFixedTool(rows: unknown, registration: DelegationRuntimeRegistration | undefined) {
  if (!Array.isArray(rows)) return { ok: false as const, reason: 'missing-tool-rows' as Reason }
  const fixed = rows.filter(r => isRecord(r) && r['id'] === FIXED_DELEGATION_TOOL.id)
  if (fixed.length === 0) return { ok: false as const, reason: 'missing-fixed-tool-row' as Reason }
  if (fixed.length !== 1) return { ok: false as const, reason: 'duplicate-fixed-tool-rows' as Reason }
  const row = fixed[0]
  if (!isRecord(row) || row['id'] !== FIXED_DELEGATION_TOOL.id || row['name'] !== FIXED_DELEGATION_TOOL.plugin) return { ok: false as const, reason: 'tool-identity-mismatch' as Reason }
  const config = row['config']; if (!isRecord(config)) return { ok: false as const, reason: 'tool-config-missing' as Reason }
  const options = config['agentOptions']; if (!isRecord(options)) return { ok: false as const, reason: 'agent-options-missing' as Reason }
  if (config['provider'] !== FIXED_DELEGATION_TOOL.provider || config['toolName'] !== FIXED_DELEGATION_TOOL.toolName || config['agentPreset'] !== FIXED_DELEGATION_TOOL.preset || config['modelSelection'] !== false || config['modelDiscovery'] !== false || options['provider'] !== FIXED_DELEGATION_TOOL.agentProvider) return { ok: false as const, reason: 'tool-config-contract-mismatch' as Reason }
  for (const key of ['model', 'reasoningEffort'] as const) if (Object.hasOwn(options, key) && typeof options[key] !== 'string') return { ok: false as const, reason: `dynamic-${key}-unprovable` as Reason }
  if (registration === undefined || registration === null || typeof registration !== 'object') return { ok: false as const, reason: 'registration-unverified' as Reason }
  if (registration.active !== true || registration.reloaded !== true || registration.toolRegistered !== true) return { ok: false as const, reason: 'tool-registration-unverified' as Reason }
  if (!Array.isArray(registration.registeredPresets) || !registration.registeredPresets.includes(FIXED_DELEGATION_TOOL.preset)) return { ok: false as const, reason: 'preset-registration-unverified' as Reason }
  const agentRoute = Array.isArray(registration.registeredRoutes) && registration.registeredRoutes.some(r => r?.provider === FIXED_DELEGATION_TOOL.agentProvider && r?.mode === 'chat' && r.builtin === true)
  if (!agentRoute) return { ok: false as const, reason: 'agent-route-registration-unverified' as Reason }
  return { ok: true as const, row: structuredClone(row), options: structuredClone(options) as DelegationAgentOptions, evidence: { source: typeof registration.source === 'string' && registration.source.length > 0 ? registration.source : 'runtime-unlabelled' } }
}

export function deriveDelegationCandidates(rawView: unknown, models?: readonly string[], previousView?: RemoteCatalogView) {
  const parsed = parseRemoteCatalogView(rawView)
  if (parsed === undefined) return { ok: false as const, reason: 'catalog-dto-invalid' as Reason, candidates: [] as DelegationCandidate[] }
  const trusted = (v: RemoteCatalogView | undefined): v is RemoteCatalogView => v !== undefined && v.snapshot.status === 'ready' && v.snapshot.complete === true && v.snapshot.fresh === true && v.snapshot.failure === undefined && v.routeState !== undefined && v.routeState.registered.some(r => r.provider === FIXED_DELEGATION_TOOL.agentProvider && r.mode === 'chat' && r.builtin === true)
  if (!trusted(parsed)) return { ok: false as const, reason: 'catalog-route-registration-or-evidence-untrusted' as Reason, candidates: [] as DelegationCandidate[] }
  if (previousView !== undefined && !trusted(previousView)) return { ok: false as const, reason: 'previous-catalog-evidence-untrusted' as Reason, candidates: [] as DelegationCandidate[] }
  if (previousView !== undefined && !sameCatalogEvidence(previousView, parsed)) return { ok: false as const, reason: 'catalog-evidence-changed' as Reason, candidates: [] }
  const snapshot = parsed.snapshot
  if (snapshot.status !== 'ready') return { ok: false as const, reason: `catalog-status-${snapshot.status}-untrusted` as Reason, candidates: [] as DelegationCandidate[] }
  if (snapshot.complete !== true || snapshot.fresh !== true || snapshot.failure !== undefined) return { ok: false as const, reason: 'catalog-incomplete-stale-or-failed' as Reason, candidates: [] as DelegationCandidate[] }
  if (snapshot.visibleRows.length === 0) return { ok: false as const, reason: 'catalog-no-visible-models' as Reason, candidates: [] as DelegationCandidate[] }
  const sets = catalogSets(snapshot as unknown as CatalogSnapshotLike, models)
  if (!sets.usableForConversion || sets.enabled === 'invalid') return { ok: false as const, reason: models === undefined ? 'catalog-scope-unusable' : (Array.isArray(models) && models.length === 0 ? 'catalog-scope-unusable' : 'invalid-model-scope') as Reason, candidates: [] as DelegationCandidate[] }
  const ids = sets.confirmedIds
  const candidates: DelegationCandidate[] = []
  for (const row of snapshot.visibleRows) {
    if (!ids.includes(row.id)) continue
    if (row.efforts.length === 0 || !row.efforts.includes(row.defaultEffort)) return { ok: false as const, reason: 'catalog-row-no-trusted-default-effort' as Reason, candidates: [] }
    candidates.push({ id: row.id, name: row.name, efforts: [...row.efforts], defaultEffort: row.defaultEffort })
  }
  if (candidates.length === 0) return { ok: false as const, reason: 'empty-candidate-intersection' as Reason, candidates: [] }
  return { ok: true as const, candidates, evidence: { instanceId: snapshot.instanceId, sourceEpoch: snapshot.sourceEpoch, snapshotGeneration: snapshot.snapshotGeneration } }
}

export function inspectDelegationSelection(agentOptions: DelegationAgentOptions | undefined, candidates: readonly DelegationCandidate[]) {
  const raw = structuredClone(agentOptions ?? {})
  if (!nonempty(raw.model)) return { ok: false as const, status: 'unconfigured' as const, reason: 'model-missing' as Reason, raw }
  const chosen = candidates.find(c => c.id === raw.model)
  if (chosen === undefined) return { ok: false as const, status: 'disabled-or-unavailable' as const, reason: 'model-not-in-candidates' as Reason, raw }
  if (!Object.hasOwn(raw, 'reasoningEffort') || raw.reasoningEffort === undefined) return { ok: true as const, status: 'auto' as const, effort: 'auto' as const, keyOmitted: true, raw }
  if (typeof raw.reasoningEffort !== 'string' || !chosen.efforts.includes(raw.reasoningEffort)) return { ok: false as const, status: 'invalid-effort' as const, reason: 'effort-not-declared' as Reason, raw }
  return { ok: true as const, status: 'explicit' as const, effort: raw.reasoningEffort, keyOmitted: false, raw }
}

export type DelegationPreviewIntent = { readonly kind: 'keep-effort' } | { readonly kind: 'auto' } | { readonly kind: 'explicit'; readonly effort: string }
export function previewDelegationSelection(agentOptions: DelegationAgentOptions | undefined, model: string, intent: DelegationPreviewIntent, candidates: readonly DelegationCandidate[]) {
  const chosen = candidates.find(c => c.id === model)
  if (chosen === undefined) return { ok: false as const, reason: 'model-not-in-candidates' as Reason, preview: structuredClone(agentOptions ?? {}) }
  const base = structuredClone(agentOptions ?? {}) as Record<string, unknown>; const preview = structuredClone(base) as Record<string, unknown>
  if (intent?.kind === 'auto') delete preview.reasoningEffort
  else if (intent?.kind === 'explicit') {
    if (!nonempty(intent.effort) || !chosen.efforts.includes(intent.effort)) return { ok: false as const, reason: 'effort-not-declared' as Reason, preview: base, suggestion: 'ask-user-to-confirm-auto' as const }
    preview.reasoningEffort = intent.effort
  } else if (intent?.kind === 'keep-effort') {
    if (typeof base.reasoningEffort === 'string' && !chosen.efforts.includes(base.reasoningEffort)) return { ok: false as const, reason: 'current-effort-incompatible-with-model' as Reason, preview: base, suggestion: 'ask-user-to-confirm-auto' as const }
  } else return { ok: false as const, reason: 'invalid-preview-intent' as Reason, preview: base }
  preview.model = model
  const changedKeys = (['model', 'reasoningEffort'] as const).filter(k => { const had = Object.hasOwn(base, k); const has = Object.hasOwn(preview, k); return had !== has || (had && !Object.is(base[k], preview[k])) })
  return { ok: true as const, preview, changedKeys: [...changedKeys] }
}

/** Combined read-only view; explicit runtime tool/preset evidence is required separately from catalog DTO. */
export function delegationDefaultsReadOnlyView(input: { rows: unknown; registration: DelegationRuntimeRegistration | undefined; rawView: unknown; models?: readonly string[]; previousView?: RemoteCatalogView }) {
  const tool = inspectEffectiveFixedTool(input.rows, input.registration); if (!tool.ok) return { ok: false as const, reason: tool.reason }
  const derived = deriveDelegationCandidates(input.rawView, input.models, input.previousView); if (!derived.ok) return { ok: false as const, reason: derived.reason }
  const selection = inspectDelegationSelection(tool.options, derived.candidates)
  return { ok: true as const, toolEvidence: tool.evidence, catalogEvidence: derived.evidence, candidates: derived.candidates, selection }
}
