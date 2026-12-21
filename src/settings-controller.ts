/**
 * Pure instant-settings controller for v0.2.3.
 *
 * No React, Remote, DOM or storage imports: the client bridge injects a Host
 * face and the UI only reads snapshots and dispatches intents. All writes for
 * the namespace pass through this one serial arbiter.
 */

export type EditableField = 'profile' | 'models' | 'cli'

export interface SettingsValue {
  readonly models?: readonly string[]
  readonly injectThirdPartyProfile?: boolean
  readonly codexBin?: string | null
  readonly [key: string]: unknown
}

export interface SettingsSnapshot {
  readonly ns: string
  readonly revision: number
  readonly writable: boolean
  readonly value: SettingsValue
  readonly modelsOrigin?: 'explicit' | 'unset' | 'unknown'
  readonly baseCodexBin?: string | null
  readonly userCodexBin?: string | null
  readonly cliOrigin?: 'explicit' | 'unset' | 'unknown'
}

export interface SettingsError { readonly code?: string; readonly message?: string }

export type DescribeResult =
  | { readonly ok: true; readonly value: SettingsSnapshot }
  | { readonly ok: false; readonly error?: SettingsError }

export type MutateResult =
  | { readonly ok: true; readonly value: SettingsSnapshot }
  | { readonly ok: false; readonly error?: SettingsError }

export interface SettingsHost {
  describe(): Promise<DescribeResult>
  mutate(
    ns: string,
    ops: readonly { readonly op: 'set' | 'unset'; readonly path: readonly string[]; readonly value?: unknown }[],
    revision: number,
  ): Promise<MutateResult>
}
export interface ExclusiveIO {
  describe(): Promise<SettingsSnapshot>
  mutate(ops: readonly { readonly op: 'set' | 'unset'; readonly path: readonly string[]; readonly value?: unknown }[], expectedRevision: number): Promise<MutateResult>
}

export interface ModelCatalogInfo {
  /** Models currently usable as evidence for this routes/CLI context. */
  readonly ids: readonly string[]
  /** True only when ids is a trustworthy complete catalogue for the context. */
  readonly full: boolean
  readonly contextKey?: string
  readonly generation?: number
  readonly instanceId?: string
  readonly sourceEpoch?: number
  readonly snapshotGeneration?: number
  readonly routesKey?: string
  readonly fresh?: boolean
  readonly status?: string
  readonly formal?: boolean
}

export interface CatalogSnapshotLikeRow { readonly id?: unknown }
export interface CatalogSnapshotLike {
  readonly instanceId?: unknown
  readonly sourceEpoch?: unknown
  readonly snapshotGeneration?: unknown
  readonly routes?: readonly { readonly provider?: unknown; readonly mode?: unknown }[]
  readonly status?: unknown
  readonly complete?: unknown
  readonly fresh?: unknown
  readonly visibleRows?: readonly CatalogSnapshotLikeRow[]
  readonly failure?: unknown
}
export interface CatalogSets {
  readonly visibleIds: readonly string[]
  readonly enabled: 'all' | readonly string[] | 'invalid'
  readonly confirmedIds: readonly string[]
  readonly complete: boolean
  readonly usableForConversion: boolean
}

/**
 * Proof attached to an intent that would replace an explicit selection with
 * the unrestricted `[]`. `[]` also opts into future models, so it is only
 * legal for the single user action "enable B" when baseline ∪ {B} equals the
 * complete catalogue. The engine re-checks this proof before every mutate,
 * including conflict and manual retries; an invalid proof cancels the intent
 * and never falls back to a different explicit target.
 */
export interface ModelEnableProof {
  readonly action: 'enable'
  readonly id: string
  readonly baseline: readonly string[]
  readonly contextKey?: string
  readonly generation?: number
  readonly instanceId?: string
  readonly sourceEpoch?: number
  readonly snapshotGeneration?: number
  readonly routesKey?: string
}
/**
 * Proof for `[] → explicit` (turning one model off from unrestricted). The
 * explicit target is only legal while `target === complete catalogue − id`
 * for the same context/generation. Without this, a rejected intent retried
 * after the CLI added D would silently disable D as well.
 */
export interface ModelDisableProof {
  readonly action: 'disable'
  readonly id: string
  readonly baseline: readonly []
  readonly contextKey?: string
  readonly generation?: number
  readonly instanceId?: string
  readonly sourceEpoch?: number
  readonly snapshotGeneration?: number
  readonly routesKey?: string
}
export interface ModelEditProof {
  readonly action: 'edit'
  readonly baseline: readonly string[]
  readonly contextKey?: string
  readonly generation?: number
  readonly instanceId?: string
  readonly sourceEpoch?: number
  readonly snapshotGeneration?: number
  readonly routesKey?: string
}
export type ModelToggleProof = ModelEnableProof | ModelDisableProof | ModelEditProof

function cleanIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: string[] = []
  for (const id of value) {
    if (typeof id !== 'string' || id.length === 0 || id.trim() !== id) return undefined
    if (!out.includes(id)) out.push(id)
  }
  return out
}

/** Pure V/E/C projection from an immutable catalog snapshot and settings intent. */
export function catalogSets(snapshot: CatalogSnapshotLike | undefined, models?: readonly string[]): CatalogSets {
  let enabled: 'all' | readonly string[] | 'invalid'
  const cleanModels = models === undefined ? [] : cleanIds(models)
  if (cleanModels === undefined) enabled = 'invalid'
  else if (cleanModels.length === 0) enabled = 'all'
  else enabled = cleanModels
  const rows = snapshot?.visibleRows
  const rawIds: string[] = []
  let rowsValid = Array.isArray(rows)
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (typeof row?.id !== 'string' || row.id.length === 0 || row.id.trim() !== row.id) { rowsValid = false; continue }
      if (!rawIds.includes(row.id)) rawIds.push(row.id)
    }
  }
  const complete = snapshot?.complete === true && snapshot?.fresh === true && enabled !== 'invalid' && rowsValid
  const statusUsable = snapshot?.status === 'ready' || snapshot?.status === 'empty' || snapshot?.status === 'all-hidden'
  const usableForConversion = complete && statusUsable && snapshot?.status === 'ready' && snapshot.fresh === true && rawIds.length > 0 && !snapshot?.failure
  const visibleIds = complete ? rawIds : []
  let confirmedIds: string[] = []
  if (complete && enabled !== 'invalid') {
    confirmedIds = enabled === 'all' ? [...visibleIds] : visibleIds.filter(id => enabled.includes(id))
  }
  return {
    visibleIds,
    enabled,
    confirmedIds,
    complete,
    usableForConversion,
  }
}

/** Build controller ModelCatalogInfo from a Step 6 CatalogSnapshot. `ids` is V, not C. */
export function catalogInfoFromSnapshot(snapshot: CatalogSnapshotLike | undefined, contextKey?: string): ModelCatalogInfo {
  const sets = catalogSets(snapshot, [])
  let routesKey: string | undefined
  if (Array.isArray(snapshot?.routes) && snapshot.routes.length > 0) {
    const pairs: [string, string][] = []
    let validRoutes = true
    for (const route of snapshot.routes) {
      const provider = route?.provider
      const mode = route?.mode
      if (typeof provider !== 'string' || provider.length === 0 || provider.trim() !== provider
        || (mode !== 'chat' && mode !== 'agent') || pairs.some(pair => pair[0] === provider)) { validRoutes = false; break }
      pairs.push([provider, mode])
    }
    if (validRoutes) routesKey = JSON.stringify(pairs.sort((a, b) => a[0].localeCompare(b[0])))
  }
  const instanceId = typeof snapshot?.instanceId === 'string' ? snapshot.instanceId : undefined
  const sourceEpoch = typeof snapshot?.sourceEpoch === 'number' && Number.isSafeInteger(snapshot.sourceEpoch) ? snapshot.sourceEpoch : undefined
  const snapshotGeneration = typeof snapshot?.snapshotGeneration === 'number' && Number.isSafeInteger(snapshot.snapshotGeneration) ? snapshot.snapshotGeneration : undefined
  const effectiveContextKey = contextKey ?? (instanceId !== undefined && sourceEpoch !== undefined && snapshotGeneration !== undefined && routesKey !== undefined
    ? JSON.stringify([instanceId, sourceEpoch, snapshotGeneration, routesKey]) : undefined)
  return {
    ids: [...sets.visibleIds],
    full: sets.usableForConversion === true && routesKey !== undefined && instanceId !== undefined && sourceEpoch !== undefined && snapshotGeneration !== undefined,
    formal: true,
    ...(effectiveContextKey === undefined ? {} : { contextKey: effectiveContextKey }),
    ...(snapshotGeneration === undefined ? {} : { generation: snapshotGeneration }),
    ...(instanceId === undefined ? {} : { instanceId }),
    ...(sourceEpoch === undefined ? {} : { sourceEpoch }),
    ...(snapshotGeneration === undefined ? {} : { snapshotGeneration }),
    ...(routesKey === undefined ? {} : { routesKey }),
    fresh: snapshot?.fresh === true,
    ...(typeof snapshot?.status === 'string' ? { status: snapshot.status } : {}),
  }
}

function proofIdentityMatches(info: ModelCatalogInfo, proof: ModelToggleProof): boolean {
  if (!info.full) return false
  if (info.formal === true) {
    if (typeof info.instanceId !== 'string' || info.instanceId.length === 0) return false
    if (typeof info.sourceEpoch !== 'number' || !Number.isSafeInteger(info.sourceEpoch) || info.sourceEpoch < 0) return false
    if (typeof info.snapshotGeneration !== 'number' || !Number.isSafeInteger(info.snapshotGeneration) || info.snapshotGeneration < 0) return false
    if (typeof info.routesKey !== 'string' || info.routesKey.length === 0) return false
    if (info.fresh !== true || info.status !== 'ready') return false
    if (proof.instanceId !== info.instanceId || proof.sourceEpoch !== info.sourceEpoch || proof.snapshotGeneration !== info.snapshotGeneration
      || proof.routesKey !== info.routesKey) return false
  } else {
    if (info.fresh === false) return false
    if (info.status !== undefined && info.status !== 'ready') return false
    if (info.instanceId !== undefined && proof.instanceId !== info.instanceId) return false
    if (info.sourceEpoch !== undefined && proof.sourceEpoch !== info.sourceEpoch) return false
    if (info.snapshotGeneration !== undefined && proof.snapshotGeneration !== info.snapshotGeneration) return false
    if (info.routesKey !== undefined && proof.routesKey !== info.routesKey) return false
  }
  if (info.ids.length === 0) return false
  if (info.contextKey !== undefined && proof.contextKey !== info.contextKey) return false
  if (info.generation !== undefined && proof.generation !== info.generation) return false
  return true
}

/** Pure proof validator shared by controller writes, conflict retries and manual retries. */
export function validateCatalogToggleProof(
  info: ModelCatalogInfo,
  snapshot: SettingsSnapshot,
  target: readonly string[],
  baseline: unknown,
  proof?: ModelToggleProof,
): true | string {
  const cleanTarget = cleanIds(target)
  if (cleanTarget === undefined) return 'invalid-model-list'
  const snapshotModels = snapshot.value.models === undefined ? [] : cleanIds(snapshot.value.models)
  if (snapshotModels === undefined) return 'invalid-model-list'
  const cleanInfo = cleanIds(info.ids)
  if (cleanInfo === undefined) return 'invalid-catalog'
  if (cleanTarget.length === 0) {
    if (proof === undefined || proof.action !== 'enable') return 'catalogue-required'
    if (!proofIdentityMatches(info, proof)) return 'models-context-changed'
    const cleanBaseline = cleanIds(proof.baseline)
    if (cleanBaseline === undefined || typeof proof.id !== 'string' || proof.id.length === 0 || cleanBaseline.includes(proof.id)) return 'models-context-changed'
    if (!info.full || cleanInfo.length === 0 || !cleanInfo.includes(proof.id)) return 'models-context-changed'
    if (cleanBaseline.length + 1 !== cleanInfo.length || !cleanBaseline.every(id => cleanInfo.includes(id))) return 'models-context-changed'
    if (cleanBaseline.length !== proof.baseline.length) return 'models-context-changed'
    const argBaseline = cleanIds(baseline)
    if (argBaseline === undefined || JSON.stringify(argBaseline) !== JSON.stringify(cleanBaseline)) return 'models-context-changed'
    if (JSON.stringify(snapshotModels) !== JSON.stringify(cleanBaseline)) return 'models-context-changed'
    return true
  }
  if (proof !== undefined && proof.action === 'disable') {
    if (!proofIdentityMatches(info, proof)) return 'models-context-changed'
    if (!Array.isArray(proof.baseline) || proof.baseline.length !== 0) return 'models-context-changed'
    if (typeof proof.id !== 'string' || proof.id.length === 0 || !cleanInfo.includes(proof.id) || cleanInfo.length < 2) return 'models-context-changed'
    const expected = cleanInfo.filter(id => id !== proof.id)
    if (JSON.stringify(cleanTarget) !== JSON.stringify(expected)) return 'models-context-changed'
    if (snapshotModels.length !== 0) return 'models-context-changed'
    const argBaseline = Array.isArray(baseline) ? cleanIds(baseline) : undefined
    if (argBaseline === undefined || argBaseline.length !== 0) return 'models-context-changed'
    return true
  }
  // Explicit list edits require a current trusted complete catalogue too: after an
  // invalidation/partial refresh they must not silently drop the last confirmed model
  // or cross into a different context.
  const argBaselineExplicit = Array.isArray(baseline) ? cleanIds(baseline) : undefined
  if (argBaselineExplicit === undefined) return 'models-context-changed'
  if (argBaselineExplicit.length === 0) return 'catalogue-required'
  if (info.formal === true) {
    // Formal CatalogSnapshot evidence: explicit edits bind the original identity
    // and require a fresh complete current catalogue keeping a confirmed model.
    if (proof === undefined || proof.action !== 'edit') return 'models-context-changed'
    if (!proofIdentityMatches(info, proof)) return 'models-context-changed'
    const proofBaseline = cleanIds(proof.baseline)
    if (proofBaseline === undefined || JSON.stringify(proofBaseline) !== JSON.stringify(argBaselineExplicit)) return 'models-context-changed'
    if (!info.full || info.fresh !== true || info.status !== 'ready') return 'models-context-changed'
    if (typeof info.instanceId !== 'string' || info.instanceId.length === 0) return 'models-context-changed'
    if (typeof info.sourceEpoch !== 'number' || !Number.isSafeInteger(info.sourceEpoch) || info.sourceEpoch < 0) return 'models-context-changed'
    if (typeof info.snapshotGeneration !== 'number' || !Number.isSafeInteger(info.snapshotGeneration) || info.snapshotGeneration < 0) return 'models-context-changed'
    if (typeof info.routesKey !== 'string' || info.routesKey.length === 0) return 'models-context-changed'
    if (cleanTarget.length === 0) return 'models-context-changed'
    if (!cleanTarget.some(id => cleanInfo.includes(id))) return 'no-confirmed-model'
    if (JSON.stringify(snapshotModels) !== JSON.stringify(argBaselineExplicit)) return 'models-context-changed'
    return true
  }
  // Legacy shorthand probes carry ids/full without formal snapshot identity; preserve
  // their pre-existing explicit-list behavior only when no formal flag is present.
  if (cleanTarget.length === 0) return 'models-context-changed'
  if (JSON.stringify(snapshotModels) !== JSON.stringify(argBaselineExplicit) && JSON.stringify(snapshotModels) !== JSON.stringify(cleanTarget)) {
    return 'models-context-changed'
  }
  return true
}

export interface ControllerOptions {
  readonly ns: string
  /** Legacy shorthand for a complete catalogue. Production supplies getCatalogInfo. */
  readonly getCatalog?: () => readonly string[]
  readonly getCatalogInfo?: () => ModelCatalogInfo
  readonly onChange?: () => void
  readonly now?: () => number
  /**
   * Re-validate a model intent against the fresh pre-write snapshot. Routes,
   * CLI, refresh token generation or catalog context may have changed while
   * the intent waited in the queue.
   */
  readonly validateModels?: (snapshot: SettingsSnapshot, target: readonly string[], baseline?: unknown, proof?: ModelToggleProof) => boolean | string
  /** Async live evidence recheck (for example owner catalogue Remote) before every model mutate attempt. */
  readonly validateModelsAsync?: (snapshot: SettingsSnapshot, target: readonly string[], baseline?: unknown, proof?: ModelToggleProof) => Promise<boolean | string>
}

export interface ErrorView { readonly code: string; readonly detail?: string }
export interface ControllerState {
  readonly status: 'idle' | 'loading' | 'ready' | 'failed'
  readonly snapshot?: SettingsSnapshot
  readonly optimistic: Readonly<Partial<Record<EditableField, unknown>>>
  readonly pending: Readonly<Partial<Record<EditableField, boolean>>>
  readonly errors: Readonly<Partial<Record<EditableField, ErrorView>>>
  readonly cliDraft?: string
  readonly busy: boolean
  readonly epoch: number
  readonly retry: Readonly<Partial<Record<EditableField, unknown>>>
  readonly refreshing: boolean
}

interface Intent {
  readonly field: EditableField
  readonly sequence: number
  readonly generation: number
  readonly baseGeneration: number
  readonly target: unknown
  baseline: unknown
  readonly proof?: ModelToggleProof
  attempted?: boolean
  status: 'pending' | 'confirmed' | 'rejected' | 'cancelled' | 'converged'
  readonly predecessor?: Intent
}
interface RetryRecord { readonly target: unknown; readonly baseline: unknown; readonly proof?: ModelToggleProof }

type Target = unknown

function clone<T>(value: T): T { return structuredClone(value) }
function same(field: EditableField, left: unknown, right: unknown): boolean {
  return field === 'cli' ? (left ?? null) === (right ?? null) : JSON.stringify(left) === JSON.stringify(right)
}
function valueOf(snapshot: SettingsSnapshot, field: EditableField): unknown {
  if (field === 'profile') return snapshot.value.injectThirdPartyProfile ?? false
  if (field === 'models') return snapshot.value.models === undefined ? [] : clone(snapshot.value.models)
  return snapshot.value.codexBin ?? null
}
function cliStateKey(snapshot: SettingsSnapshot): string {
  const effectivePresent = Object.hasOwn(snapshot.value, 'codexBin')
  const encodeOptional = (value: string | null | undefined) => value === undefined ? { present: false } : { present: true, value }
  return JSON.stringify({
    effective: { present: effectivePresent, value: snapshot.value.codexBin ?? null },
    user: encodeOptional(snapshot.userCodexBin),
    origin: snapshot.cliOrigin ?? null,
    base: encodeOptional(snapshot.baseCodexBin),
  })
}
const EXPLICIT_WRITE_REJECTIONS = new Set(['settings/rejected', 'settings/conflict', 'settings/forbidden', 'settings/missing-namespace', 'settings/invalid-revision'])
const EXPLICIT_CLI_REJECTIONS = new Set(['conflict', ...EXPLICIT_WRITE_REJECTIONS])
const DEFINITE_WRITE_REJECTIONS = new Set(['settings/forbidden', 'settings/missing-namespace', 'settings/invalid-revision'])
function mapExplicitRejection(code: string | undefined): string {
  if (code !== undefined && EXPLICIT_WRITE_REJECTIONS.has(code)) return code === 'settings/conflict' ? 'conflict' : code
  return 'uncertain'
}
export type CliRestoreKind = 'inherited' | 'base-value' | 'explicit' | 'unknown'
/**
 * Distinguish genuine inheritance (`unset`, future base changes follow) from a
 * value-level restore. rc.4 resolves `unset codexBin` to the current base value,
 * but its config editor only removes the override block when the whole config
 * equals the base. With sibling overrides the Host keeps an explicit `codexBin`
 * (or explicit null) equal to the current base: the effective value is restored,
 * yet later upper-layer changes will not be followed.
 */
export function cliRestoreKind(snapshot: SettingsSnapshot): CliRestoreKind {
  const effective = valueOf(snapshot, 'cli')
  const origin = snapshot.cliOrigin
  const base = snapshot.baseCodexBin
  if (origin === 'unset') {
    if (base === undefined) return effective === null ? 'inherited' : 'unknown'
    return effective === base ? 'inherited' : 'unknown'
  }
  if (base !== undefined && effective === base) {
    if (origin === 'explicit' && (snapshot.userCodexBin === undefined || snapshot.userCodexBin === base)) return 'base-value'
    if (origin === 'unknown' && snapshot.userCodexBin === null && base === null) return 'base-value'
  }
  return origin === 'explicit' ? 'explicit' : 'unknown'
}
function targetMatches(snapshot: SettingsSnapshot, field: EditableField, target: unknown, writeAttempted = false): boolean {
  if (field !== 'cli') return same(field, target, valueOf(snapshot, field))
  const effective = valueOf(snapshot, 'cli')
  const origin = snapshot.cliOrigin
  if (target === null) {
    if (origin === undefined) return effective === null
    const restore = cliRestoreKind(snapshot)
    // Pre-write idempotence skips only genuine inheritance. A value-level
    // base-value result is accepted only after a write was actually issued.
    return restore === 'inherited' || (writeAttempted && restore === 'base-value')
  }
  if (target === '') {
    if (origin === undefined) return effective === ''
    return origin === 'explicit' && snapshot.userCodexBin === '' && effective === ''
  }
  if (effective !== target) return false
  return origin === undefined || (origin === 'explicit' && (snapshot.userCodexBin === undefined || snapshot.userCodexBin === target))
}
function opsOf(field: EditableField, target: unknown): readonly { op: 'set' | 'unset'; path: readonly string[]; value?: unknown }[] {
  if (field === 'profile') return [{ op: 'set', path: ['injectThirdPartyProfile'], value: Boolean(target) }]
  if (field === 'models') return [{ op: 'set', path: ['models'], value: clone(target) }]
  return target === null ? [{ op: 'unset', path: ['codexBin'] }] : [{ op: 'set', path: ['codexBin'], value: target }]
}
function conforms(snapshot: SettingsSnapshot, ns: string): snapshot is SettingsSnapshot {
  return snapshot.ns === ns && Number.isInteger(snapshot.revision) && snapshot.revision >= 0 && typeof snapshot.writable === 'boolean'
}

/**
 * One writer, one namespace. A rejected intent cancels every queued model
 * intent derived from that optimistic baseline; only an explicit retry may
 * start a new baseline from the latest confirmed document.
 */
export class SettingsController {
  private snapshot: SettingsSnapshot | undefined
  private status: ControllerState['status'] = 'idle'
  private readonly optimistic: Partial<Record<EditableField, unknown>> = {}
  private readonly pending: Partial<Record<EditableField, boolean>> = {}
  private readonly errors: Partial<Record<EditableField, ErrorView>> = {}
  private readonly retryTargets: Partial<Record<EditableField, RetryRecord>> = {}
  private startToken = 0
  private activeIntent: Intent | undefined
  private exclusiveHeld = false
  private exclusiveTail: Promise<void> = Promise.resolve()
  private refreshWindows = 0
  private activeLease: object | undefined
  private nextSequence = 0
  private pendingExclusives = 0
  private exclusiveBarrier: number | undefined
  private readonly generation: Partial<Record<EditableField, number>> = {}
  private readonly failedUpTo: Partial<Record<EditableField, number>> = {}
  private readonly deferred = new Set<EditableField>()
  private readonly queue: Intent[] = []
  private readonly listeners = new Set<() => void>()
  private epochValue = 0
  private worker: Promise<void> | undefined
  private disposed = false
  private cliDraftValue: string | undefined
  private cliBase: string | null | undefined
  private cliDraftPredecessor: Intent | null | undefined
  private cliDraftIntent: Intent | undefined
  private cliEventEvidence: Intent | undefined
  private cliNeedsReconfirm = false
  private cliDraftInvalidated = false
  private cliDraftCommitted = false
  private confirmedCliRestores = 0
  private authEpoch = 0
  private readonly now: () => number

  constructor(private readonly host: SettingsHost, private readonly options: ControllerOptions) {
    this.now = options.now ?? Date.now
  }

  get epoch(): number { return this.epochValue }
  /** Monotonic count of CLI restore intents confirmed by a host ACK/readback. */
  get cliRestoreSerial(): number { return this.confirmedCliRestores }
  getState(): ControllerState {
    return {
      status: this.status,
      snapshot: this.snapshot,
      optimistic: { ...this.optimistic },
      pending: { ...this.pending },
      errors: { ...this.errors },
      cliDraft: this.cliDraftValue,
      busy: this.worker !== undefined,
      epoch: this.epochValue,
      retry: Object.fromEntries(Object.entries(this.retryTargets).map(([field, record]) => [field, clone(record.target)])),
      refreshing: this.refreshWindows > 0,
    }
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  private notify(): void { if (this.disposed) return; for (const listener of this.listeners) listener(); this.options.onChange?.() }

  async start(): Promise<void> {
    if (this.disposed) return
    const token = ++this.startToken
    this.status = 'loading'; this.notify()
    try {
      const reply = await this.host.describe()
      if (this.disposed || token !== this.startToken) return
      if (reply.ok && this.admit(reply.value)) {
        this.snapshot = reply.value; this.status = 'ready'
      } else if (!this.disposed && token === this.startToken) this.status = 'failed'
    } catch { if (!this.disposed && token === this.startToken) this.status = 'failed' }
    this.notify()
  }

  /** Inject a real settings/document-updated or reconnect snapshot. */
  acceptExternal(snapshot: SettingsSnapshot): void {
    if (this.disposed || this.snapshot === undefined || !this.admit(snapshot, true)) return
    const old = this.snapshot
    if (old.writable !== snapshot.writable) this.authEpoch += 1
    this.snapshot = snapshot
    const cliChanged = !same('cli', cliStateKey(old), cliStateKey(snapshot))
    const preserveCliRestore = this.pendingCliRestoreEvidence(snapshot)
    this.invalidateStaleRetries(snapshot)
    if (!snapshot.writable) {
      this.cancelForReadonly()
      this.notify(); return
    }
    // Retire old errors first; a newly detected conflict below must survive.
    for (const field of Object.keys(this.errors) as EditableField[]) {
      if (field === 'cli' && preserveCliRestore) continue
      if (field === 'cli' && this.cliDraftInvalidated) continue
      if (!same(field, valueOf(old, field), valueOf(snapshot, field))) this.clearError(field)
    }
    for (const field of Object.keys(this.optimistic) as EditableField[]) {
      const remote = field === 'cli' ? cliStateKey(snapshot) : valueOf(snapshot, field)
      const oldValue = field === 'cli' ? cliStateKey(old) : valueOf(old, field)
      const active = this.activeIntent?.field === field ? this.activeIntent : undefined
      const target = this.optimistic[field]
      if (same(field, oldValue, remote)) {
        // No new value evidence: same-revision or unrelated snapshots cannot cancel intent.
      } else if (field === 'cli' && preserveCliRestore) {
        // document-updated is current-state evidence, not an unset success ACK.
        // Keep this same restore intent pending/generation; the ACK, retry or
        // final readback decides whether it settles, conflicts or cancels.
        // Never advance a formed draft's baseline or its predecessor dependency
        // from an unconfirmed event.
        if (active !== undefined) this.cliEventEvidence = active
      } else if (field === 'cli' && active !== undefined
        && targetMatches(snapshot, 'cli', active.target, active.attempted === true)) {
        // Event for our own in-flight write may precede its ACK even when a newer
        // CLI intent is already queued (generation has advanced). Keep the newer
        // final optimistic intent/pending and the draft's original dependency.
        this.cliEventEvidence = active
        if (!this.cliDraftInvalidated) this.clearError(field)
      } else if (field !== 'cli' && active !== undefined && same(field, active.target, remote)) {
        // Event for our own in-flight non-CLI write may precede its ACK.
        this.clearError(field)
      } else if (targetMatches(snapshot, field, target,
        active !== undefined && active.generation === this.generation[field] && same(field, active.target, target) && active.attempted === true)) {
        this.cancelDependents(field)
        if (!(field === 'cli' && this.cliDraftInvalidated)) this.clearError(field)
      } else {
        if (field === 'cli') {
          const cliSourceOnly = same('cli', valueOf(old, 'cli'), valueOf(snapshot, 'cli'))
          const preservedDraft = cliSourceOnly && this.invalidateIndependentCliDraft(snapshot)
          if (this.activeIntent?.field === 'cli' && this.activeIntent.status === 'pending') this.activeIntent.status = 'cancelled'
          for (const queued of this.queue) if (queued.field === 'cli') queued.status = 'cancelled'
          for (let i = this.queue.length - 1; i >= 0; i -= 1) if (this.queue[i]!.field === 'cli') this.queue.splice(i, 1)
          if (!preservedDraft) this.clearCliDraft()
        }
        this.cancelDependents(field); this.setError(field, 'external-edit')
      }
    }
    this.clearInvalidatedCliDraftForEffectiveChange(old, snapshot)
    this.invalidateIndependentCliDraft(snapshot)
    const cliEffectiveChanged = !same('cli', valueOf(old, 'cli'), valueOf(snapshot, 'cli'))
    if (this.cliDraftValue !== undefined && !this.pending.cli && cliChanged && (!this.cliDraftInvalidated || cliEffectiveChanged)) {
      this.clearCliDraft()
      this.setError('cli', 'external-edit')
    }
    this.notify()
  }

  /** Only the current in-flight CLI restore may treat an explicit base-value event as in-progress evidence. */
  private pendingCliRestoreEvidence(snapshot: SettingsSnapshot): boolean {
    const active = this.activeIntent
    if (active === undefined || active.field !== 'cli' || active.target !== null || active.attempted !== true) return false
    if (this.generation.cli !== active.generation || this.pending.cli !== true || this.optimistic.cli !== null) return false
    return cliRestoreKind(snapshot) === 'base-value'
  }

  setWritableSnapshot(snapshot: SettingsSnapshot): void { this.acceptExternal(snapshot) }
  /** Resolves once every accepted, currently eligible intent has settled. */
  whenIdle(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    return this.waitIdle().then(() => undefined)
  }
  dispose(): void { this.disposed = true; this.epochValue += 1; this.queue.length = 0; this.listeners.clear() }

  /** Monotonic snapshot admission shared by start, external events and every await. */
  private admit(snapshot: SettingsSnapshot, trustedEvent = false): boolean {
    if (this.disposed || !conforms(snapshot, this.options.ns)) return false
    if (this.snapshot === undefined) return true
    if (snapshot.revision > this.snapshot.revision) return true
    // Same-revision reads are allowed, but a late response can never widen a read-only capability.
    return snapshot.revision === this.snapshot.revision && (trustedEvent || !(snapshot.writable && !this.snapshot.writable))
  }
  private invalidateStaleRetries(snapshot: SettingsSnapshot): void {
    for (const field of Object.keys(this.retryTargets) as EditableField[]) {
      if (field === 'cli' && this.cliDraftInvalidated) continue
      const retry = this.retryTargets[field]
      if (retry !== undefined && (field === 'cli' ? !same('cli', retry.baseline, cliStateKey(snapshot)) : !same(field, retry.baseline, valueOf(snapshot, field)))) this.clearError(field)
    }
  }
  /** Latest trusted snapshots (event, reconciliation read or ACK) invalidate an
   * independent uncommitted draft whose formation baseline no longer matches. */
  private invalidateIndependentCliDraft(snapshot: SettingsSnapshot): boolean {
    if (this.cliDraftValue === undefined || this.pending.cli !== true || this.cliDraftCommitted === true) return false
    if (!(this.cliDraftPredecessor === null || this.cliDraftPredecessor === undefined)) return false
    if (this.cliBase === undefined || same('cli', cliStateKey(snapshot), this.cliBase)) return false
    this.cliDraftInvalidated = true
    this.cliNeedsReconfirm = true
    this.setError('cli', 'external-edit')
    return true
  }
  /** A genuine effective CLI change clears a previously invalidated independent
   * draft even when the snapshot arrives through internal reconciliation instead
   * of an external event; same-effective source changes keep it invalidated. */
  private clearInvalidatedCliDraftForEffectiveChange(previous: SettingsSnapshot | undefined, snapshot: SettingsSnapshot): boolean {
    if (this.cliDraftValue === undefined || !this.cliDraftInvalidated) return false
    if (previous !== undefined && same('cli', valueOf(previous, 'cli'), valueOf(snapshot, 'cli'))) return false
    if (this.pending.cli === true) {
      if (this.activeIntent?.field === 'cli' && this.activeIntent.status === 'pending') this.activeIntent.status = 'cancelled'
      for (const queued of this.queue) if (queued.field === 'cli') queued.status = 'cancelled'
      for (let i = this.queue.length - 1; i >= 0; i -= 1) if (this.queue[i]!.field === 'cli') this.queue.splice(i, 1)
      this.cancelDependents('cli')
    }
    this.clearCliDraft()
    this.setError('cli', 'external-edit')
    return true
  }
  private cancelForReadonly(): void {
    for (const intent of this.queue) if (intent.status === 'pending') intent.status = 'cancelled'
    this.queue.length = 0
    if (this.activeIntent?.status === 'pending') this.activeIntent.status = 'cancelled'
    for (const field of Object.keys(this.optimistic) as EditableField[]) this.cancelDependents(field)
    this.clearCliDraft()
  }
  /** Internal trusted readback: apply the same authorization transition as an event. */
  private observeSnapshot(snapshot: SettingsSnapshot): boolean {
    const previous = this.snapshot
    if (this.snapshot !== undefined && this.snapshot.writable !== snapshot.writable) this.authEpoch += 1
    this.snapshot = snapshot
    if (!snapshot.writable) { this.cancelForReadonly(); return false }
    this.clearInvalidatedCliDraftForEffectiveChange(previous, snapshot)
    this.invalidateIndependentCliDraft(snapshot)
    return true
  }

  // --- UI-facing intents -------------------------------------------------
  setProfile(target: boolean): void { this.enqueue('profile', target) }
  toggleProfile(): void { if (this.status === 'ready') this.setProfile(!Boolean(this.effective('profile'))) }

  private confirmedCatalog(): readonly string[] { return this.catalogInfo().ids }
  private catalogInfo(): ModelCatalogInfo {
    const info = this.options.getCatalogInfo?.()
    if (info !== undefined) return info
    // Probe-only shorthand: callers without evidence still get the pure
    // controller, but production always supplies the full evidence object.
    return { ids: this.options.getCatalog?.() ?? [], full: true }
  }
  /**
   * One switch per model. Persisted semantics stay `[]` = unrestricted and a
   * non-empty array = explicit allowlist. Turning any model off from `[]`
   * materializes the remaining complete catalogue. Turning a model back on
   * normalizes to `[]` only when the intent can carry a complete-catalogue
   * enable proof; every other enable stays explicit.
   */
  toggleModel(id: string): void {
    if (this.disposed || this.status !== 'ready' || !this.snapshot?.writable) return
    if (typeof id !== 'string' || id.length === 0) return
    const state = this.modelToggleState(id)
    if (state === undefined) return
    this.applyModelToggle(id, !state.on, state)
  }
  /**
   * Idempotent desired-state switch for the rendered control. The UI passes the
   * target derived from the checkbox it actually painted; repeating the same
   * activation while the first intent is pending is a no-op instead of flipping
   * against an optimistic state the user never saw.
   */
  setModelEnabled(id: string, enabled: boolean): void {
    if (this.disposed || this.status !== 'ready' || !this.snapshot?.writable) return
    if (typeof id !== 'string' || id.length === 0) return
    const state = this.modelToggleState(id)
    if (state === undefined) return
    const target = Boolean(enabled)
    if (state.on === target) return
    this.applyModelToggle(id, target, state)
  }
  private modelToggleState(id: string): { explicit: string[]; info: ModelCatalogInfo; ids: string[]; unrestricted: boolean; on: boolean } | undefined {
    const effective = this.effective('models')
    if (effective !== undefined && (!Array.isArray(effective) || effective.some(item => typeof item !== 'string' || item.length === 0 || item.trim() !== item))) {
      this.setError('models', 'invalid-model-list'); this.notify(); return undefined
    }
    const raw = Array.isArray(effective) ? effective : []
    const explicit = [...new Set(raw)]
    const info = this.catalogInfo()
    const ids = [...new Set(info.ids)]
    const unrestricted = explicit.length === 0
    const on = unrestricted || explicit.includes(id)
    return { explicit, info, ids, unrestricted, on }
  }
  private applyModelToggle(id: string, enable: boolean, state: { explicit: string[]; info: ModelCatalogInfo; ids: string[]; unrestricted: boolean }): void {
    const { explicit, info, ids, unrestricted } = state
    if (!enable) {
      if (unrestricted) {
        if (!info.full || ids.length === 0 || !ids.includes(id)) { this.setError('models', 'catalogue-required'); this.notify(); return }
        if (ids.length <= 1) { this.setError('models', 'last-model'); this.notify(); return }
        const proof: ModelDisableProof = {
          action: 'disable', id, baseline: [],
          ...(info.contextKey === undefined ? {} : { contextKey: info.contextKey }),
          ...(info.generation === undefined ? {} : { generation: info.generation }),
          ...(info.instanceId === undefined ? {} : { instanceId: info.instanceId }),
          ...(info.sourceEpoch === undefined ? {} : { sourceEpoch: info.sourceEpoch }),
          ...(info.snapshotGeneration === undefined ? {} : { snapshotGeneration: info.snapshotGeneration }),
          ...(info.routesKey === undefined ? {} : { routesKey: info.routesKey }),
        }
        this.enqueue('models', ids.filter(item => item !== id), undefined, proof)
        return
      }
      const next = explicit.filter(item => item !== id)
      const confirmed = next.filter(item => ids.includes(item))
      if (next.length === 0 || confirmed.length === 0) {
        const hadConfirmed = explicit.some(item => ids.includes(item))
        this.setError('models', hadConfirmed ? 'last-model' : 'enable-confirmed-first'); this.notify(); return
      }
      this.enqueue('models', next, undefined, this.editProof(info, explicit))
      return
    }
    const next = [...explicit, id]
    const completesFull = info.full && ids.length > 0
      && ids.every(candidate => next.includes(candidate))
      && next.every(candidate => ids.includes(candidate))
    if (completesFull) {
      const proof: ModelEnableProof = {
        action: 'enable', id, baseline: [...explicit],
        ...(info.contextKey === undefined ? {} : { contextKey: info.contextKey }),
        ...(info.generation === undefined ? {} : { generation: info.generation }),
        ...(info.instanceId === undefined ? {} : { instanceId: info.instanceId }),
        ...(info.sourceEpoch === undefined ? {} : { sourceEpoch: info.sourceEpoch }),
        ...(info.snapshotGeneration === undefined ? {} : { snapshotGeneration: info.snapshotGeneration }),
        ...(info.routesKey === undefined ? {} : { routesKey: info.routesKey }),
      }
      this.enqueue('models', [], undefined, proof)
    } else {
      this.enqueue('models', next, undefined, this.editProof(info, explicit))
    }
  }

  private editProof(info: ModelCatalogInfo, baseline: readonly string[]): ModelEditProof | undefined {
    if (info.formal !== true) return undefined
    return {
      action: 'edit', baseline: [...baseline],
      ...(info.contextKey === undefined ? {} : { contextKey: info.contextKey }),
      ...(info.generation === undefined ? {} : { generation: info.generation }),
      ...(info.instanceId === undefined ? {} : { instanceId: info.instanceId }),
      ...(info.sourceEpoch === undefined ? {} : { sourceEpoch: info.sourceEpoch }),
      ...(info.snapshotGeneration === undefined ? {} : { snapshotGeneration: info.snapshotGeneration }),
      ...(info.routesKey === undefined ? {} : { routesKey: info.routesKey }),
    }
  }
  editCli(text: string): void {
    if (this.disposed || this.status !== 'ready' || !this.snapshot?.writable) return
    if (this.cliDraftValue === undefined) {
      this.cliBase = this.snapshot === undefined ? undefined : cliStateKey(this.snapshot)
      this.cliDraftPredecessor = this.newCliDraftPredecessor()
      this.cliDraftCommitted = false
      this.cliNeedsReconfirm = false
      this.cliDraftInvalidated = false
      this.cliDraftIntent = undefined
    } else if (this.cliDraftValue !== text && this.cliDraftCommitted) {
      // A new draft after the previous text was already committed is a fresh
      // intent; continuing to edit the same uncommitted draft keeps its origin.
      this.cliBase = this.snapshot === undefined ? undefined : cliStateKey(this.snapshot)
      this.cliDraftPredecessor = this.newCliDraftPredecessor()
      this.cliDraftCommitted = false
      this.cliNeedsReconfirm = false
      this.cliDraftInvalidated = false
      this.cliDraftIntent = undefined
    } else if (this.cliDraftValue !== text && (this.cliNeedsReconfirm || this.cliDraftInvalidated)) {
      this.cliBase = this.snapshot === undefined ? undefined : cliStateKey(this.snapshot)
      this.cliDraftPredecessor = this.newCliDraftPredecessor()
      this.cliDraftCommitted = false
      this.cliDraftIntent = undefined
      this.cliNeedsReconfirm = false
      this.cliDraftInvalidated = false
    }
    this.cliDraftValue = text; this.notify()
  }
  commitCli(explicit = true): void {
    if (this.cliDraftValue === undefined || this.snapshot === undefined) return
    if (this.cliDraftInvalidated || (this.cliNeedsReconfirm && !explicit)) return
    const target = this.cliDraftValue.trim()
    if (this.pending.cli !== true && this.cliBase !== undefined && !same('cli', cliStateKey(this.snapshot), this.cliBase)
      && !targetMatches(this.snapshot, 'cli', target)) {
      this.clearCliDraft(); this.setError('cli', 'external-edit'); this.notify(); return
    }
    if (targetMatches(this.snapshot, 'cli', target) && !this.pending.cli) { this.clearCliDraft(); this.clearError('cli'); this.notify(); return }
    this.enqueue('cli', target)
  }
  /** Discard an unsaved local CLI draft without writing or changing inheritance. */
  cancelCliDraft(): void {
    if (this.disposed || this.status !== 'ready' || this.cliDraftValue === undefined) return
    this.clearCliDraft()
    if (this.errors.cli?.code === 'external-edit') this.clearError('cli')
    this.notify()
  }
  /** Restore inheritance explicitly via unset, distinct from an empty string override. */
  restoreCliInherited(): void {
    if (this.disposed || this.status !== 'ready' || !this.snapshot?.writable) return
    this.clearCliDraft()
    this.enqueue('cli', null)
  }
  retry(field: EditableField): void {
    const record = this.retryTargets[field]
    if (record === undefined || !this.snapshot?.writable || (field === 'cli' ? !same('cli', record.baseline, cliStateKey(this.snapshot)) : !same(field, record.baseline, valueOf(this.snapshot, field)))) return
    if (field === 'cli' && this.cliDraftValue !== undefined) {
      if (record.target === null) return
      const draftTarget = this.cliDraftValue.trim()
      if (!same('cli', record.target, draftTarget)) return
    }
    // A retry replays the exact intent, including its enable proof. There is
    // no fallback to a different target when that proof is no longer valid.
    this.enqueue(field, record.target, record.baseline, record.proof)
  }
  /** Clear a local field error without starting a write (used after a successful refresh). */
  clearFieldError(field: EditableField): void {
    if (this.disposed) return
    this.clearError(field)
    this.notify()
  }
  setDeferred(field: EditableField, deferred: boolean): void {
    if (deferred) this.deferred.add(field); else this.deferred.delete(field)
    if (!deferred) this.kick()
  }
  /** Refresh guards: reject model intents/retry immediately, defer CLI writes, allow Profile. */
  beginRefreshWindow(): void {
    if (this.disposed) return
    this.refreshWindows += 1
    this.deferred.add('cli')
    this.notify()
  }
  endRefreshWindow(): void {
    this.refreshWindows = Math.max(0, this.refreshWindows - 1)
    if (this.refreshWindows === 0) this.deferred.delete('cli')
    this.kick(); this.notify()
  }
  /**
   * Single arbiter entry for atomic multi-field work such as refresh
   * lift/restore. It drains ordinary intents, then excludes new ones until the
   * task settles. I/O returned here uses the same snapshot admission rules.
   *
   * Non-reentrant: a task must never await another `withExclusive` on this
   * controller (that waits on its own lease). Refresh orchestration should
   * also coalesce repeated refresh requests instead of nesting exclusives.
   */
  async withExclusive<T>(task: (io: ExclusiveIO) => Promise<T>): Promise<T> {
    if (this.disposed) throw new Error('controller disposed')
    if (this.pendingExclusives === 0) this.exclusiveBarrier = this.nextSequence
    this.pendingExclusives += 1
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const previous = this.exclusiveTail
    this.exclusiveTail = previous.then(() => gate)
    await previous
    try {
      while (true) {
        await this.waitIdle()
        if (this.disposed) throw new Error('controller disposed')
        this.exclusiveHeld = true
        if (this.worker === undefined && !this.queue.some(intent => this.eligible(intent))) break
        this.exclusiveHeld = false
      }
      const epoch = this.epochValue
      const lease = { state: 'open' as 'open' | 'draining' | 'released' }
      this.activeLease = lease
      let ioBusy = false
      const pendingIO = new Set<Promise<unknown>>()
      const ensure = (): void => {
        if (this.disposed || this.epochValue !== epoch || this.activeLease !== lease) throw new Error('exclusive lease no longer owns controller')
      }
      const operation = async <T>(body: () => Promise<T>): Promise<T> => {
        ensure()
        if (lease.state !== 'open') throw new Error('exclusive lease is draining and rejects new IO')
        if (ioBusy) throw new Error('exclusive IO operations must be serial')
        ioBusy = true
        const running = body()
        pendingIO.add(running)
        try { const value = await running; ensure(); return value } finally { pendingIO.delete(running); ioBusy = false }
      }
      const io: ExclusiveIO = {
        describe: () => operation(async () => {
          const reply = await this.host.describe()
          ensure()
          if (!reply.ok || !this.admit(reply.value)) throw new Error('snapshot not admitted')
          this.observeSnapshot(reply.value); this.invalidateStaleRetries(reply.value); this.notify()
          return reply.value
        }),
        mutate: async (ops, expectedRevision) => {
          if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) return { ok: false, error: { code: 'settings/invalid-revision' } }
          if (this.snapshot?.revision !== expectedRevision || !this.snapshot.writable) return { ok: false, error: { code: 'settings/conflict' } }
          try { return await operation(async () => {
          ensure()
          const current = this.snapshot
          if (current === undefined || !current.writable || current.revision !== expectedRevision) return { ok: false, error: { code: 'settings/conflict' } } as MutateResult
          const reply = await this.host.mutate(this.options.ns, ops, expectedRevision)
          ensure()
          if (reply.ok) {
            if (!this.admit(reply.value)) return { ok: false, error: { code: 'settings/stale-response' } }
            this.observeSnapshot(reply.value); this.invalidateStaleRetries(reply.value); this.notify()
          }
          return reply
          }) } catch (error) { return { ok: false, error: { code: 'controller/exclusive-io', message: error instanceof Error ? error.message : String(error) } } }
        },
      }
      let result: T | undefined
      let taskError: unknown
      try { result = await task(io) } catch (error) { taskError = error }
      // Stop accepting new IO first, but keep the lease valid while already
      // issued Host operations receive their ACK. Then release only after drain.
      lease.state = 'draining'
      while (pendingIO.size > 0) await Promise.allSettled([...pendingIO])
      lease.state = 'released'
      if (taskError !== undefined) throw taskError
      return result as T
    } finally {
      this.pendingExclusives = Math.max(0, this.pendingExclusives - 1)
      if (this.pendingExclusives === 0) this.exclusiveBarrier = undefined
      if (this.activeLease !== undefined) {
        (this.activeLease as { state: string }).state = 'released'
        this.activeLease = undefined
      }
      this.exclusiveHeld = false
      release()
      if (!this.disposed) { this.kick(); this.notify() }
    }
  }

  // --- Single serial writer ---------------------------------------------
  private effective(field: EditableField): unknown {
    return Object.hasOwn(this.optimistic, field) ? this.optimistic[field] : this.snapshot ? valueOf(this.snapshot, field) : undefined
  }
  private clearError(field: EditableField): void { delete this.errors[field]; delete this.retryTargets[field] }
  private setError(field: EditableField, code: string, detail?: string): void { this.errors[field] = detail === undefined ? { code } : { code, detail } }
  private cancelDependents(field: EditableField): void {
    this.failedUpTo[field] = Math.max(this.failedUpTo[field] ?? 0, this.generation[field] ?? 0)
    delete this.optimistic[field]; delete this.pending[field]
    this.generation[field] = (this.generation[field] ?? 0) + 1
  }
  private enqueue(field: EditableField, target: Target, baselineOverride?: unknown, proof?: ModelToggleProof): void {
    if (this.disposed || this.status !== 'ready' || !this.snapshot?.writable) return
    if (field === 'models' && this.refreshWindows > 0) return
    if (field === 'models' && Array.isArray(target) && target.length > 0) {
      const catalog = this.confirmedCatalog()
      if (!target.some(id => catalog.includes(id))) { this.setError('models', 'no-confirmed-model'); this.notify(); return }
    }
    if (this.pending[field] && same(field, target, this.optimistic[field])) return
    if (field === 'cli' && this.pending.cli !== true && this.cliBase !== undefined && !same('cli', cliStateKey(this.snapshot), this.cliBase)
      && !targetMatches(this.snapshot, 'cli', target)) {
      this.clearCliDraft(); this.setError('cli', 'external-edit'); this.notify(); return
    }
    let predecessor: Intent | undefined
    if (field === 'cli') {
      if (this.cliDraftValue !== undefined && this.cliDraftPredecessor !== undefined) {
        predecessor = this.cliDraftPredecessor === null ? undefined : this.cliDraftPredecessor
      } else {
        predecessor = this.latestPendingCliIntent()
      }
    }
    const baseGeneration = this.generation[field] ?? 0
    const baseline = baselineOverride === undefined ? (field === 'cli' ? cliStateKey(this.snapshot!) : this.effective(field)) : clone(baselineOverride)
    this.generation[field] = baseGeneration + 1
    const generation = this.generation[field]!
    this.optimistic[field] = clone(target); this.pending[field] = true; this.clearError(field)
    const savedProof = proof === undefined ? undefined : clone(proof)
    if (field === 'cli') this.cliEventEvidence = undefined
    if (field === 'cli' && this.cliDraftValue !== undefined) this.cliDraftCommitted = true
    const intent: Intent = { field, sequence: ++this.nextSequence, generation, baseGeneration, target: clone(target), baseline: clone(baseline), status: 'pending', ...(predecessor === undefined ? {} : { predecessor }), ...(savedProof === undefined ? {} : { proof: savedProof }) }
    if (field === 'cli' && this.cliDraftValue !== undefined) this.cliDraftIntent = intent
    this.queue.push(intent)
    this.kick(); this.notify()
  }
  private kick(): void {
    if (this.worker !== undefined || this.disposed || this.exclusiveHeld) return
    if (!this.queue.some(intent => this.eligible(intent))) return
    this.worker = this.runWorker().finally(() => {
      this.worker = undefined
      if (!this.disposed) { this.kick(); this.notify() }
    })
  }
  private async waitIdle(): Promise<void> {
    while (!this.disposed && (this.worker !== undefined || this.queue.some(intent => this.eligible(intent)))) {
      if (this.worker === undefined) this.kick()
      const worker = this.worker
      if (worker === undefined) break
      await worker.catch(() => {})
    }
  }
  private async runWorker(): Promise<void> {
    while (!this.disposed && !this.exclusiveHeld) {
      const index = this.queue.findIndex(intent => this.eligible(intent))
      if (index < 0) return
      const intent = this.queue.splice(index, 1)[0]!
      await this.flush(intent)
    }
  }
  private eligible(intent: Intent): boolean {
    if (this.deferred.has(intent.field)) return false
    if (intent.field === 'cli' && intent.predecessor !== undefined && intent.predecessor.status !== 'confirmed') return false
    return this.pendingExclusives === 0 || this.exclusiveBarrier === undefined || intent.sequence <= this.exclusiveBarrier
  }
  private async flush(intent: Intent): Promise<void> {
    const { field, generation, target } = intent
    const epoch = this.epochValue
    const authEpoch = this.authEpoch
    this.activeIntent = intent
    try {
    if (field !== 'cli' && this.failedUpTo[field] !== undefined && intent.baseGeneration <= this.failedUpTo[field]!) return
    let reply: DescribeResult
    try { reply = await this.host.describe() } catch { reply = { ok: false } }
    if (this.disposed || this.epochValue !== epoch || authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending')) return
    if (!reply.ok || !this.admit(reply.value)) { this.reject(field, intent, 'describe-failed'); return }
    this.invalidateStaleRetries(reply.value)
    if (!this.observeSnapshot(reply.value)) { this.reject(field, intent, 'readonly'); return }
    if (authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending')) return
    if (targetMatches(reply.value, field, target)) { this.settle(field, intent); return }
    if (field === 'models') {
      const internal = validateCatalogToggleProof(this.catalogInfo(), reply.value, Array.isArray(target) ? target as string[] : [], intent.baseline, intent.proof)
      if (internal !== true) { this.reject(field, intent, internal); return }
      if (this.options.validateModels !== undefined) {
        const verdict = this.options.validateModels(reply.value, Array.isArray(target) ? target as string[] : [], intent.baseline, intent.proof)
        if (verdict !== true) { this.reject(field, intent, typeof verdict === 'string' ? verdict : 'models-context-changed'); return }
      }
      if (this.options.validateModelsAsync !== undefined) {
        let live: boolean | string
        try { live = await this.options.validateModelsAsync(reply.value, Array.isArray(target) ? target as string[] : [], intent.baseline, intent.proof) }
        catch { live = 'models-read-failed' }
        if (this.disposed || this.epochValue !== epoch || authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending')) return
        if (live !== true) { this.reject(field, intent, typeof live === 'string' ? live : 'models-context-changed'); return }
      }
    }
    const base = field === 'cli' ? cliStateKey(reply.value) : valueOf(reply.value, field)
    // Failure reconciliation needs a change in this field's own evidence, not merely a
    // bumped global revision from an unrelated external edit.
    const writeChangedState = (snapshot: SettingsSnapshot): boolean =>
      !same(field, base, field === 'cli' ? cliStateKey(snapshot) : valueOf(snapshot, field))
    // The field must still look as it did when this intent's optimistic baseline
    // was formed. A newer revision acquired by re-reading is not permission to
    // overwrite a same-field external change.
    const baselineMatches = same(field, intent.baseline, base)
    // Explicit host rejections never prove this dispatched write applied. Only
    // unknown/lost ACKs (or non-rejection carrier failures) may reconcile from a
    // changed field readback, on the first attempt or on a conflict retry.
    const explicitWriteReject = (failureCode: string | undefined): boolean => failureCode !== undefined && EXPLICIT_WRITE_REJECTIONS.has(failureCode)
    if (!baselineMatches && !targetMatches(reply.value, field, target)) {
      this.reject(field, intent, 'external-edit'); return
    }
    intent.attempted = true
    let result: MutateResult
    try { result = await this.host.mutate(this.options.ns, opsOf(field, target), reply.value.revision) }
    catch { result = { ok: false, error: { code: 'transport/unknown' } } }
    if (this.disposed || this.epochValue !== epoch || authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending')) return
    if (result.ok) {
      const ackMatches = targetMatches(result.value, field, target, true)
      if (field === 'cli') {
        if (!ackMatches) { this.reject(field, intent, 'unexpected-response'); return }
        this.settleCliAck(intent, result.value)
        return
      }
      if (!this.admit(result.value)) {
        if (this.generation[field] === generation) this.reject(field, intent, 'stale-response')
        return
      }
      this.snapshot = result.value
      this.invalidateStaleRetries(result.value)
      if (!ackMatches) {
        this.reject(field, intent, 'unexpected-response'); return
      }
      this.settle(field, intent, true)
      return
    }
    const code = result.error?.code
    if (code === 'settings/rejected') {
      this.reject(field, intent, 'settings/rejected', result.error?.message); return
    }
    // Explicit rejection codes (rejected/missing-namespace/invalid-revision/
    // forbidden, and conflict after its readback) never confirm a write. Carrier
    // failures (gateway/internal), thrown transports and malformed success-shaped
    // ACKs are reconciled against a fresh describe first.
    const definiteReject = code !== undefined && DEFINITE_WRITE_REJECTIONS.has(code)
    if (definiteReject) { this.reject(field, intent, code as string); return }
    {
      let check: DescribeResult
      try { check = await this.host.describe() } catch { check = { ok: false } }
      if (this.disposed || this.epochValue !== epoch || authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending')) return
      if (!check.ok || !this.admit(check.value)) { this.reject(field, intent, 'uncertain'); return }
      this.invalidateStaleRetries(check.value)
      if (!this.observeSnapshot(check.value)) { this.reject(field, intent, 'readonly'); return }
      if (authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending')) return
      if (targetMatches(check.value, field, target, true)) {
        // An explicit conflict never proves this write succeeded, even if a fresh
        // readback (possibly written by another client) now equals our target.
        // Only unknown/lost ACKs or non-conflict carrier failures may reconcile
        // a sufficiently changed field as our applied write. A single plain
        // same-value conflict may still settle visually through canConvergeByOther
        // without confirming or authorizing any successor.
        if (!explicitWriteReject(code) && writeChangedState(check.value)) { this.settle(field, intent, true); return }
        if (this.canConvergeByOther(field, intent, code, check.value)) { this.settleConverged(field, intent); return }
        this.reject(field, intent, code === 'settings/conflict' ? 'conflict' : 'uncertain'); return
      }
      if (code !== 'settings/conflict' || this.generation[field] !== generation
        || (field === 'cli' ? !same(field, base, cliStateKey(check.value)) : !same(field, base, valueOf(check.value, field))) || !check.value.writable || this.deferred.has(field)) {
        this.reject(field, intent, code === 'settings/conflict' ? 'conflict' : 'uncertain'); return
      }
      // A conflict retry is another model mutate against a newer snapshot: the
      // same context validation must gate it before the retry is sent.
      if (field === 'models') {
        const internal = validateCatalogToggleProof(this.catalogInfo(), check.value, Array.isArray(target) ? target as string[] : [], intent.baseline, intent.proof)
        if (internal !== true) { this.reject(field, intent, internal); return }
        if (this.options.validateModels !== undefined) {
          const verdict = this.options.validateModels(check.value, Array.isArray(target) ? target as string[] : [], intent.baseline, intent.proof)
          if (verdict !== true) { this.reject(field, intent, typeof verdict === 'string' ? verdict : 'models-context-changed'); return }
        }
        if (this.options.validateModelsAsync !== undefined) {
          let live: boolean | string
          try { live = await this.options.validateModelsAsync(check.value, Array.isArray(target) ? target as string[] : [], intent.baseline, intent.proof) }
          catch { live = 'models-read-failed' }
          if (this.disposed || this.epochValue !== epoch || authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending')) return
          if (live !== true) { this.reject(field, intent, typeof live === 'string' ? live : 'models-context-changed'); return }
        }
      }
      let retried: MutateResult
      try { retried = await this.host.mutate(this.options.ns, opsOf(field, target), check.value.revision) }
      catch { retried = { ok: false, error: { code: 'transport/unknown' } } }
      if (this.disposed || this.epochValue !== epoch || authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending')) return
      if (retried.ok) {
        const ackMatches = targetMatches(retried.value, field, target, true)
        if (field === 'cli') {
          if (ackMatches) {
            this.settleCliAck(intent, retried.value)
            return
          }
        } else if (this.admit(retried.value) && ackMatches) {
          this.snapshot = retried.value; this.invalidateStaleRetries(retried.value)
          this.settle(field, intent, true)
          return
        }
      }
      // Every retry attempt shares the same unknown-outcome reconciliation path.
      let finalCheck: DescribeResult
      try { finalCheck = await this.host.describe() } catch { finalCheck = { ok: false } }
      if (this.disposed || this.epochValue !== epoch || authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending')) return
      const retryCode = retried.ok ? 'uncertain' : ((retried as { readonly error?: { readonly code?: string } }).error?.code ?? 'uncertain')
      if (finalCheck.ok && this.admit(finalCheck.value)) {
        this.invalidateStaleRetries(finalCheck.value)
        if (!this.observeSnapshot(finalCheck.value)) { this.reject(field, intent, 'readonly'); return }
        if (authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending')) return
        if (!explicitWriteReject(retryCode) && targetMatches(finalCheck.value, field, target, true) && writeChangedState(finalCheck.value)) {
          this.settle(field, intent, true)
          return
        }
        if (this.canConvergeByOther(field, intent, retryCode, finalCheck.value)) { this.settleConverged(field, intent); return }
      }
      this.reject(field, intent, mapExplicitRejection(retryCode)); return
    }
    const failure = result as { readonly error?: { readonly code?: string; readonly message?: string } }
    this.reject(field, intent, failure.error?.code ?? 'rejected', failure.error?.message)
    } finally {
      if (this.activeIntent === intent) this.activeIntent = undefined
    }
  }
  private clearCliDraft(): void {
    this.cliDraftValue = undefined
    this.cliBase = undefined
    this.cliDraftPredecessor = undefined
    this.cliDraftIntent = undefined
    this.cliNeedsReconfirm = false
    this.cliDraftInvalidated = false
    this.cliDraftCommitted = false
    this.cliEventEvidence = undefined
  }
  private latestPendingCliIntent(): Intent | undefined {
    const candidates: Intent[] = []
    if (this.activeIntent?.field === 'cli' && this.activeIntent.status === 'pending') candidates.push(this.activeIntent)
    for (const queued of this.queue) if (queued.field === 'cli' && queued.status === 'pending') candidates.push(queued)
    return candidates.sort((left, right) => right.sequence - left.sequence)[0]
  }
  private newCliDraftPredecessor(): Intent | null | undefined {
    if (this.pending.cli !== true) return undefined
    const latest = this.latestPendingCliIntent()
    if (latest === undefined) return undefined
    // Only an event evidenced by the latest unresolved intent itself can make a
    // brand-new draft independent. An older A event never detaches C from B.
    return this.cliEventEvidence === latest ? null : latest
  }
  private collectCliDependents(root: Intent): Intent[] {
    const result: Intent[] = []
    const stack: Intent[] = [root]
    while (stack.length > 0) {
      const current = stack.pop()!
      for (const queued of this.queue) {
        if (queued.field === 'cli' && queued.predecessor === current && !result.includes(queued)) { result.push(queued); stack.push(queued) }
      }
    }
    return result
  }
  /** A rejected/unconfirmed CLI intent cancels only its transitive dependents. */
  private failCliIntent(intent: Intent, code: string): void {
    const explicit = EXPLICIT_CLI_REJECTIONS.has(code)
    const previousError = this.errors.cli?.code
    intent.status = 'rejected'
    if (this.cliEventEvidence === intent) this.cliEventEvidence = undefined
    const dependents = this.collectCliDependents(intent)
    const dependentOnStaleBaseline = dependents.some(dependent => dependent.field === 'cli'
      && this.snapshot !== undefined && !same('cli', dependent.baseline, cliStateKey(this.snapshot)))
    for (const dependent of dependents) {
      dependent.status = 'cancelled'
      const index = this.queue.indexOf(dependent)
      if (index >= 0) this.queue.splice(index, 1)
    }
    const invalidated = new Set<Intent>([intent, ...dependents])
    const draftDependsOnInvalidated = this.cliDraftValue !== undefined
      && ((this.cliDraftPredecessor !== undefined && this.cliDraftPredecessor !== null && invalidated.has(this.cliDraftPredecessor))
        || (this.cliDraftIntent !== undefined && invalidated.has(this.cliDraftIntent)))
    // Independent intents that do not descend from this one keep their pending
    // state and generation; only the last pending CLI intent owns those fields.
    const surviving = this.queue.some(queued => queued.field === 'cli' && queued.status === 'pending')
    if (!surviving) {
      this.failedUpTo.cli = Math.max(this.failedUpTo.cli ?? 0, this.generation.cli ?? 0)
      delete this.optimistic.cli; delete this.pending.cli
      this.generation.cli = (this.generation.cli ?? 0) + 1
    }
    this.setError('cli', (this.cliDraftInvalidated && this.cliDraftValue !== undefined) || (explicit && (previousError === 'external-edit' || (code === 'conflict' && dependentOnStaleBaseline))) ? 'external-edit' : code)
    if (explicit) {
      if (draftDependsOnInvalidated) {
        this.cliDraftPredecessor = undefined
        this.cliDraftCommitted = false
        this.cliNeedsReconfirm = true
        this.cliBase = this.snapshot === undefined ? undefined : cliStateKey(this.snapshot)
      }
    } else if (draftDependsOnInvalidated) this.clearCliDraft()
  }
  private settleConverged(field: EditableField, intent: Intent): void {
    if (this.generation[field] !== intent.generation) return
    intent.status = 'converged'
    delete this.optimistic[field]; delete this.pending[field]; this.clearError(field)
    if (field === 'cli') this.cliBase = this.snapshot === undefined ? undefined : cliStateKey(this.snapshot)
  }
  /** First write and conflict retry share the exact same CLI confirmation rule. */
  private settleCliAck(intent: Intent, ack: SettingsSnapshot): void {
    if (!targetMatches(ack, 'cli', intent.target, true)) { this.reject('cli', intent, 'unexpected-response'); return }
    if (!ack.writable) { this.observeSnapshot(ack); this.reject('cli', intent, 'readonly'); return }
    if (this.admit(ack)) { this.snapshot = ack; this.invalidateStaleRetries(ack); this.invalidateIndependentCliDraft(ack) }
    if (this.snapshot === undefined || cliStateKey(this.snapshot) !== cliStateKey(ack)) { this.failCliIntent(intent, 'external-edit'); return }
    this.settle('cli', intent, true)
  }
  /**
   * A plain version conflict may display the already-reached target as settled
   * for a single intent with no dependent. This is NOT write confirmation and
   * never advances a queue baseline.
   */
  private canConvergeByOther(field: EditableField, intent: Intent, code: string | undefined, snapshot: SettingsSnapshot): boolean {
    if (code !== 'settings/conflict') return false
    if (this.generation[field] !== intent.generation) return false
    if (this.queue.some(queued => queued.field === field)) return false
    if (!targetMatches(snapshot, field, intent.target, true)) return false
    const baseline = field === 'cli' ? cliStateKey(snapshot) : valueOf(snapshot, field)
    if (same(field, intent.baseline, baseline)) return false
    if (field === 'cli') {
      if (intent.target !== null || this.cliDraftValue !== undefined) return false
      return cliRestoreKind(snapshot) === 'inherited'
    }
    return true
  }
  private settle(field: EditableField, intent: Intent, confirmedWrite = false): void {
    if (field === 'cli') {
      if (!confirmedWrite) {
        if (this.generation.cli !== intent.generation) { this.failCliIntent(intent, 'external-edit'); return }
        if (intent.status === 'pending') intent.status = 'converged'
        const key = this.snapshot === undefined ? undefined : cliStateKey(this.snapshot)
        const draftOwnedByIntent = this.cliDraftValue !== undefined && (this.cliDraftIntent === intent || this.cliDraftPredecessor === intent)
        const draftSubmittedByIntent = this.cliDraftIntent === intent
        delete this.optimistic.cli; delete this.pending.cli
        if (!this.cliDraftInvalidated) this.clearError('cli')
        if (draftOwnedByIntent || this.cliDraftValue === undefined) this.cliBase = key
        if (draftSubmittedByIntent && intent.target !== null && this.cliDraftValue !== undefined && this.cliDraftValue.trim() === String(intent.target)) this.clearCliDraft()
        // A draft that was never committed but was bound to this unconfirmed
        // predecessor must not keep a dead dependency. Keep it visible, require
        // an explicit reconfirmation, and allow that action to dispatch later.
        else if (this.cliDraftValue !== undefined && this.cliDraftPredecessor === intent) {
          this.cliDraftPredecessor = undefined
          this.cliDraftCommitted = false
          this.cliNeedsReconfirm = true
          this.setError('cli', 'external-edit')
        }
        return
      }
      if (this.snapshot === undefined) return
      const latest = this.snapshot
      if (!targetMatches(latest, 'cli', intent.target, true)) { this.failCliIntent(intent, 'external-edit'); return }
      intent.status = 'confirmed'
      if (intent.target === null) this.confirmedCliRestores += 1
      const key = cliStateKey(latest)
      const draftOwnedByIntent = this.cliDraftValue !== undefined && (this.cliDraftIntent === intent || this.cliDraftPredecessor === intent)
      const draftSubmittedByIntent = this.cliDraftIntent === intent
      if (draftOwnedByIntent || this.cliDraftValue === undefined) this.cliBase = key
      // Only direct dependents of this confirmed intent advance. A->B->C must
      // wait for B's own confirmation before C becomes eligible.
      for (const queued of this.queue) if (queued.field === 'cli' && queued.predecessor === intent) queued.baseline = key
      if (this.generation.cli !== intent.generation) return
      delete this.optimistic.cli; delete this.pending.cli
      if (this.cliDraftInvalidated !== true) this.clearError('cli')
      if (draftSubmittedByIntent && intent.target !== null && this.cliDraftValue !== undefined && this.cliDraftValue.trim() === String(intent.target)) this.clearCliDraft()
      else if (draftOwnedByIntent) this.cliBase = key
      return
    }
    if (this.generation[field] !== intent.generation) return
    if (intent.status === 'pending') intent.status = 'confirmed'
    delete this.optimistic[field]; delete this.pending[field]; this.clearError(field)
  }
  private reject(field: EditableField, intent: Intent, code: string, detail?: string): void {
    if (field === 'cli') {
      const mapped = code === 'settings/conflict' ? 'conflict' : code
      const retryable = mapped === 'settings/rejected' && this.snapshot !== undefined
        && same('cli', intent.baseline, cliStateKey(this.snapshot)) && !targetMatches(this.snapshot, 'cli', intent.target, true)
      this.failCliIntent(intent, mapped)
      if (retryable) this.retryTargets.cli = { target: clone(intent.target), baseline: clone(intent.baseline) }
      this.notify()
      return
    }
    if (this.generation[field] !== intent.generation) {
      if (field === 'models') { this.cancelDependents(field); this.setError(field, 'dependent-cancelled', code); this.notify() }
      return
    }
    this.cancelDependents(field)
    this.setError(field, code, detail)
    if (code === 'settings/rejected' && this.snapshot !== undefined
      && same(field, intent.baseline, valueOf(this.snapshot, field))
      && !targetMatches(this.snapshot, field, intent.target, true)) {
      this.retryTargets[field] = { target: clone(intent.target), baseline: clone(intent.baseline), ...(intent.proof === undefined ? {} : { proof: clone(intent.proof) }) }
    }
    this.notify()
  }
}
