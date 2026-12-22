import { isDeepStrictEqual } from 'node:util'
/** 34B-1 pure adapter for detached public runtime evidence. Never loads host services or invents registration proof. */
export type FiberLifecycle = 'ACTIVE' | 'PENDING' | 'LOADING' | 'FAILED' | 'DISPOSED' | 'UNLOADING' | string
export interface RuntimeEntryView {
  readonly id: string
  readonly plugin: string
  readonly disabled?: boolean
  readonly lifecycle: FiberLifecycle
  readonly transitioning?: boolean
  readonly uid?: string | number | null
  readonly fiberGeneration?: string
  readonly rawConfig: unknown
  readonly effectiveConfig: unknown
}
export interface ToolObservation { readonly name: string; readonly present: boolean; readonly origin?: unknown }
export interface SpawnProviderObservation { readonly provider: string; readonly present: boolean }
export interface PresetObservation { readonly requestedId: string; readonly resolvedId?: string; readonly broken?: boolean | string; readonly error?: string }
export interface AgentRouteObservation { readonly registered: readonly { readonly provider: string; readonly mode: 'chat' | 'agent'; readonly builtin?: true }[]; readonly rejected?: readonly unknown[] }
export interface DelegationRuntimeEvidenceInput {
  readonly entries: readonly RuntimeEntryView[]
  readonly tool: ToolObservation
  readonly spawn: SpawnProviderObservation
  readonly preset: PresetObservation
  readonly route: AgentRouteObservation | undefined
  readonly catalogEvidence?: { readonly instanceId: string; readonly sourceEpoch: number; readonly snapshotGeneration: number }
  readonly catalogRegistration?: readonly { readonly provider: string; readonly mode: 'chat' | 'agent'; readonly builtin?: true }[]
  readonly beforeToken?: { readonly uid?: string | number | null; readonly fiberGeneration?: string; readonly catalogEvidence?: unknown }
}
type Failure = { readonly ok: false; readonly reason: string; readonly configured?: boolean; readonly active?: boolean; readonly registrationVerified: false }
const isRec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const same = (a: unknown, b: unknown) => isDeepStrictEqual(a, b)
const businessFields = (o: unknown) => { if (!isRec(o)) return undefined; const c = isRec(o['config']) ? o['config'] : o; const a = isRec(c['agentOptions']) ? c['agentOptions'] : c; return { id: o['id'], name: o['name'] ?? '@deepseek-ai/dsh-tool-subagent', provider: c['provider'], toolName: c['toolName'], agentPreset: c['agentPreset'], modelSelection: c['modelSelection'], modelDiscovery: c['modelDiscovery'], agentProvider: a['provider'], model: a['model'], reasoningEffort: a['reasoningEffort'] } }
/** Public evidence can prove configuration and client-visible liveness; it cannot attribute a same-name ToolDefinition to an exact Loader entry/config generation. */
/** Public Cordis shapes: numeric FiberState 0..5, uid number|null, inertia promise while transitioning; preset broken may be diagnostic string. fiberGeneration is NOT a known public cordis field and is only an optional caller observation token. */
export function normalizeRuntimeEntry(raw: { readonly id?: unknown; readonly plugin?: unknown; readonly disabled?: unknown; readonly fiber?: { readonly state?: unknown; readonly uid?: unknown; readonly inertia?: unknown; readonly rawConfig?: unknown; readonly effectiveConfig?: unknown } }): RuntimeEntryView {
  const map: Record<number, string> = { 0: 'PENDING', 1: 'LOADING', 2: 'ACTIVE', 3: 'FAILED', 4: 'DISPOSED', 5: 'UNLOADING' }
  const f = raw?.fiber
  const lifecycle = typeof f?.state === 'number' ? (map[f.state] ?? `UNKNOWN_${f.state}`) : 'UNKNOWN'
  const uid = typeof f?.uid === 'number' || (typeof f?.uid === 'string' && f.uid.length > 0) ? f.uid : null
  const transitioning = f?.inertia !== undefined && f?.inertia !== null
  return { id: typeof raw?.id === 'string' ? raw.id : '', plugin: typeof raw?.plugin === 'string' ? raw.plugin : '', disabled: raw?.disabled === true, lifecycle, transitioning, uid, rawConfig: f?.rawConfig === undefined ? undefined : structuredClone(f.rawConfig), effectiveConfig: f?.effectiveConfig === undefined ? undefined : structuredClone(f.effectiveConfig) }
}
export function inspectDelegationRuntimeEvidence(input: DelegationRuntimeEvidenceInput | undefined) {
  const configuredFail = (reason: string, partial: { configured?: boolean; active?: boolean } = {}): Failure => ({ ok: false, reason, registrationVerified: false, ...partial })
  if (input === undefined || input === null || !Array.isArray(input.entries)) return configuredFail('runtime-evidence-missing')
  const fixed = input.entries.filter(e => isRec(e) && e.id === 'tool-subagent-codex-local')
  if (fixed.length === 0) return configuredFail('configured-fixed-row-missing')
  if (fixed.length !== 1) return configuredFail('configured-fixed-row-duplicate')
  const entry = fixed[0]
  if (entry.plugin !== '@deepseek-ai/dsh-tool-subagent' || entry.disabled === true) return configuredFail('configured-fixed-row-identity-or-disabled')
  const raw = businessFields(entry.rawConfig); const eff = businessFields(entry.effectiveConfig)
  if (raw === undefined || eff === undefined) return configuredFail('config-unreadable')
  // Dynamic expression values must be rejected for fixed business fields.
  const dynamic = (o: unknown) => { if (!isRec(o)) return false; const c = isRec(o['config']) ? o['config'] : o; const a = isRec(c['agentOptions']) ? c['agentOptions'] : c; return ['model', 'reasoningEffort'].some(k => Object.hasOwn(a, k) && typeof a[k] !== 'string') }
  if (dynamic(entry.rawConfig) || dynamic(entry.effectiveConfig)) return configuredFail('dynamic-effective-config-unprovable')
  if (eff.name !== '@deepseek-ai/dsh-tool-subagent' || eff.provider !== 'spawn' || eff.toolName !== 'subagent_codex_local' || eff.agentPreset !== 'codex-agent' || eff.modelSelection !== false || eff.modelDiscovery !== false || eff.agentProvider !== 'codex-cli') return configuredFail('configured-fixed-row-contract-mismatch')
  const configured = true
  if (entry.lifecycle !== 'ACTIVE') return configuredFail(`fiber-${entry.lifecycle}-not-active`, { configured })
  if (entry.transitioning === true) return configuredFail('fiber-transition-in-progress', { configured })
  if (!same(entry.rawConfig, entry.effectiveConfig)) return configuredFail('raw-effective-config-differs-pending-reload-or-other-fields', { configured })
  const active = true
  if (!isRec(input.tool) || input.tool.name !== 'subagent_codex_local' || input.tool.present !== true) return configuredFail('tool-observation-missing', { configured, active })
  if (!isRec(input.spawn) || input.spawn.provider !== 'spawn' || input.spawn.present !== true) return configuredFail('spawn-provider-missing', { configured, active })
  const preset = input.preset
  if (!isRec(preset) || typeof preset.error === 'string' || preset.error !== undefined) return configuredFail('preset-read-failed', { configured, active })
  if (preset.requestedId !== 'codex-agent' || preset.resolvedId !== 'codex-agent' || preset.broken === true || (typeof preset.broken === 'string' && preset.broken.trim().length > 0)) return configuredFail('preset-unavailable-or-mismatch', { configured, active })
  const route = input.route
  if (route === undefined || !Array.isArray(route.registered)) return configuredFail('route-state-missing', { configured, active })
  if (route.rejected !== undefined && !Array.isArray(route.rejected)) return configuredFail('route-state-invalid', { configured, active })
  if (!route.registered.some(r => r?.provider === 'codex-cli' && r?.mode === 'chat' && r.builtin === true)) return configuredFail('agent-route-not-registered', { configured, active })
  if (input.beforeToken !== undefined) {
    if (input.beforeToken.uid !== undefined && input.beforeToken.uid !== entry.uid) return configuredFail('entry-identity-changed-discard', { configured, active })
    if (input.beforeToken.fiberGeneration !== undefined && input.beforeToken.fiberGeneration !== entry.fiberGeneration) return configuredFail('fiber-generation-changed-discard', { configured, active })
    if (input.beforeToken.catalogEvidence !== undefined && (input.catalogEvidence === undefined || !same(input.beforeToken.catalogEvidence, input.catalogEvidence))) return configuredFail('catalog-evidence-changed-discard', { configured, active })
  }
  // Deliberately fail closed: tool presence/name/origin or active fiber cannot attribute registration to this exact loader entry/config generation.
  return { ok: false as const, reason: 'tool-registration-origin-unverified', configured, active, registrationVerified: false as const, registrationProofGap: { entryUid: entry.uid ?? null, fiberGeneration: entry.fiberGeneration ?? null, effectiveConfigApplied: true, toolObserved: true, agentRouteObserved: true, publicBindingAvailable: false }, configFacts: { model: eff.model ?? null, reasoningEffortPresent: eff.reasoningEffort !== undefined, provider: eff.agentProvider } }
}

export function assertSameRuntimeEvidenceRead(before: DelegationRuntimeEvidenceInput | undefined, after: DelegationRuntimeEvidenceInput | undefined) {
  const rows = (v: DelegationRuntimeEvidenceInput | undefined) => v?.entries?.filter(e => e.id === 'tool-subagent-codex-local')
  const a = rows(before); const b = rows(after)
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== 1 || b.length !== 1) return { same: false, reason: 'fixed-row-not-unique' }
  const x = a[0]; const y = b[0]
  const uidOk = (typeof x.uid === 'string' && x.uid.length > 0) || (typeof x.uid === 'number' && Number.isFinite(x.uid))
  if (!uidOk || x.uid !== y.uid) return { same: false, reason: 'identity-missing-or-changed' }
  if (x.fiberGeneration !== y.fiberGeneration) return { same: false, reason: 'fiber-observation-token-changed' }
  if (x.plugin !== y.plugin || x.disabled !== y.disabled || x.lifecycle !== y.lifecycle || x.transitioning !== y.transitioning) return { same: false, reason: 'entry-identity-lifecycle-or-disabled-changed' }
  if (!same(x.rawConfig, y.rawConfig) || !same(x.effectiveConfig, y.effectiveConfig)) return { same: false, reason: 'raw-or-effective-config-changed' }
  if (!same(before?.tool, after?.tool) || !same(before?.spawn, after?.spawn) || !same(before?.preset, after?.preset) || !same(before?.route, after?.route)) return { same: false, reason: 'tool-spawn-preset-or-route-observation-changed' }
  const ce = before?.catalogEvidence
  if (ce === undefined || typeof ce.instanceId !== 'string' || ce.instanceId.length === 0 || !Number.isSafeInteger(ce.sourceEpoch) || ce.sourceEpoch < 0 || !Number.isSafeInteger(ce.snapshotGeneration) || ce.snapshotGeneration < 0) return { same: false, reason: 'catalog-evidence-missing' }
  if (!same(ce, after?.catalogEvidence)) return { same: false, reason: 'catalog-evidence-changed' }
  return { same: true, reason: undefined }
}
