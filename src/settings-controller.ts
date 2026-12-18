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
}
export type ModelToggleProof = ModelEnableProof | ModelDisableProof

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
  readonly baseline: unknown
  readonly proof?: ModelToggleProof
}
interface RetryRecord { readonly target: unknown; readonly baseline: unknown; readonly proof?: ModelToggleProof }

type Target = unknown

function clone<T>(value: T): T { return structuredClone(value) }
function same(field: EditableField, left: unknown, right: unknown): boolean {
  return field === 'cli' ? (left ?? null) === (right ?? null) : JSON.stringify(left) === JSON.stringify(right)
}
function valueOf(snapshot: SettingsSnapshot, field: EditableField): unknown {
  if (field === 'profile') return snapshot.value.injectThirdPartyProfile ?? false
  if (field === 'models') return clone(snapshot.value.models ?? [])
  return snapshot.value.codexBin ?? null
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
  private readonly now: () => number

  constructor(private readonly host: SettingsHost, private readonly options: ControllerOptions) {
    this.now = options.now ?? Date.now
  }

  get epoch(): number { return this.epochValue }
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
    this.snapshot = snapshot
    this.invalidateStaleRetries(snapshot)
    if (!snapshot.writable) {
      this.cancelForReadonly()
      this.notify(); return
    }
    // Retire old errors first; a newly detected conflict below must survive.
    for (const field of Object.keys(this.errors) as EditableField[]) {
      if (!same(field, valueOf(old, field), valueOf(snapshot, field))) this.clearError(field)
    }
    for (const field of Object.keys(this.optimistic) as EditableField[]) {
      const remote = valueOf(snapshot, field)
      const oldValue = valueOf(old, field)
      const active = this.activeIntent?.field === field ? this.activeIntent : undefined
      const target = this.optimistic[field]
      if (same(field, oldValue, remote)) {
        // No new value evidence: same-revision or unrelated snapshots cannot cancel intent.
      } else if (active !== undefined && same(field, active.target, remote)) {
        // Event for our own in-flight write may precede its ACK. Keep newer final intent.
        if (field === 'cli' && this.cliDraftValue !== undefined) this.cliBase = remote as string | null
        this.clearError(field)
      } else if (same(field, target, remote)) {
        this.cancelDependents(field); this.clearError(field)
      } else {
        this.cancelDependents(field); this.setError(field, 'external-edit')
      }
    }
    if (this.cliDraftValue !== undefined && !this.pending.cli && !same('cli', valueOf(old, 'cli'), valueOf(snapshot, 'cli'))) {
      this.cliDraftValue = undefined; this.cliBase = undefined
      this.setError('cli', 'external-edit')
    }
    this.notify()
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
      const retry = this.retryTargets[field]
      if (retry !== undefined && !same(field, retry.baseline, valueOf(snapshot, field))) this.clearError(field)
    }
  }
  private cancelForReadonly(): void {
    this.queue.length = 0
    for (const field of Object.keys(this.optimistic) as EditableField[]) this.cancelDependents(field)
    this.cliDraftValue = undefined; this.cliBase = undefined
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
    const effective = this.effective('models')
    const raw = Array.isArray(effective) ? effective.filter((item): item is string => typeof item === 'string' && item.length > 0) : []
    const explicit = [...new Set(raw)]
    const info = this.catalogInfo()
    const ids = [...new Set(info.ids)]
    const unrestricted = explicit.length === 0
    const on = unrestricted || explicit.includes(id)
    if (on) {
      if (unrestricted) {
        if (!info.full || ids.length === 0 || !ids.includes(id)) { this.setError('models', 'catalogue-required'); this.notify(); return }
        if (ids.length <= 1) { this.setError('models', 'last-model'); this.notify(); return }
        const proof: ModelDisableProof = {
          action: 'disable', id, baseline: [],
          ...(info.contextKey === undefined ? {} : { contextKey: info.contextKey }),
          ...(info.generation === undefined ? {} : { generation: info.generation }),
        }
        this.enqueue('models', ids.filter(item => item !== id), undefined, proof)
        return
      }
      const next = explicit.filter(item => item !== id)
      const confirmed = next.filter(item => ids.includes(item))
      if (next.length === 0 || confirmed.length === 0) { this.setError('models', 'last-model'); this.notify(); return }
      this.enqueue('models', next)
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
      }
      this.enqueue('models', [], undefined, proof)
    } else {
      this.enqueue('models', next)
    }
  }
  editCli(text: string): void {
    if (this.disposed || this.status !== 'ready' || !this.snapshot?.writable) return
    if (this.cliDraftValue === undefined) this.cliBase = this.snapshot === undefined ? undefined : valueOf(this.snapshot, 'cli') as string | null
    this.cliDraftValue = text; this.notify()
  }
  commitCli(): void {
    if (this.cliDraftValue === undefined || this.snapshot === undefined) return
    const target = this.cliDraftValue.trim() === '' ? null : this.cliDraftValue.trim()
    if (this.cliBase !== undefined && !same('cli', valueOf(this.snapshot, 'cli'), this.cliBase)
      && !same('cli', target, valueOf(this.snapshot, 'cli'))) {
      this.cliDraftValue = undefined; this.cliBase = undefined; this.setError('cli', 'external-edit'); this.notify(); return
    }
    if (same('cli', target, valueOf(this.snapshot, 'cli')) && !this.pending.cli) { this.cliDraftValue = undefined; this.cliBase = undefined; this.notify(); return }
    this.enqueue('cli', target)
  }
  retry(field: EditableField): void {
    const record = this.retryTargets[field]
    if (record === undefined || !this.snapshot?.writable || !same(field, record.baseline, valueOf(this.snapshot, field))) return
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
          if (!reply.value.writable) this.cancelForReadonly()
          this.snapshot = reply.value; this.invalidateStaleRetries(reply.value); this.notify()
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
            if (!reply.value.writable) this.cancelForReadonly()
            this.snapshot = reply.value; this.invalidateStaleRetries(reply.value); this.notify()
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
    if (field === 'cli' && this.cliBase !== undefined && !same('cli', valueOf(this.snapshot, 'cli'), this.cliBase)
      && !same('cli', target, valueOf(this.snapshot, 'cli'))) {
      this.cliDraftValue = undefined; this.cliBase = undefined; this.setError('cli', 'external-edit'); this.notify(); return
    }
    const baseGeneration = this.generation[field] ?? 0
    const baseline = baselineOverride === undefined ? this.effective(field) : clone(baselineOverride)
    this.generation[field] = baseGeneration + 1
    const generation = this.generation[field]!
    this.optimistic[field] = clone(target); this.pending[field] = true; this.clearError(field)
    const savedProof = proof === undefined ? undefined : clone(proof)
    this.queue.push({ field, sequence: ++this.nextSequence, generation, baseGeneration, target: clone(target), baseline: clone(baseline), ...(savedProof === undefined ? {} : { proof: savedProof }) })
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
    return this.pendingExclusives === 0 || this.exclusiveBarrier === undefined || intent.sequence <= this.exclusiveBarrier
  }
  private async flush(intent: Intent): Promise<void> {
    const { field, generation, target } = intent
    const epoch = this.epochValue
    this.activeIntent = intent
    try {
    if (this.failedUpTo[field] !== undefined && intent.baseGeneration <= this.failedUpTo[field]!) return
    let reply: DescribeResult
    try { reply = await this.host.describe() } catch { reply = { ok: false } }
    if (this.disposed || this.epochValue !== epoch) return
    if (!reply.ok || !this.admit(reply.value)) { this.reject(field, intent, 'describe-failed'); return }
    this.snapshot = reply.value
    this.invalidateStaleRetries(reply.value)
    if (!reply.value.writable) { this.reject(field, intent, 'readonly'); return }
    if (same(field, target, valueOf(reply.value, field))) { this.settle(field, intent); return }
    if (field === 'models' && this.options.validateModels !== undefined) {
      const verdict = this.options.validateModels(reply.value, Array.isArray(target) ? target as string[] : [], intent.baseline, intent.proof)
      if (verdict !== true) { this.reject(field, intent, typeof verdict === 'string' ? verdict : 'models-context-changed'); return }
    }
    const base = valueOf(reply.value, field)
    // The field must still look as it did when this intent's optimistic baseline
    // was formed. A newer revision acquired by re-reading is not permission to
    // overwrite a same-field external change.
    if (!same(field, intent.baseline, base) && !same(field, target, base)) {
      this.reject(field, intent, 'external-edit'); return
    }
    let result: MutateResult
    try { result = await this.host.mutate(this.options.ns, opsOf(field, target), reply.value.revision) }
    catch { result = { ok: false, error: { code: 'transport/unknown' } } }
    if (this.disposed || this.epochValue !== epoch) return
    if (result.ok) {
      if (!this.admit(result.value)) {
        if (this.generation[field] === generation) this.reject(field, intent, 'stale-response')
        return
      }
      this.snapshot = result.value
      this.invalidateStaleRetries(result.value)
      if (!same(field, target, valueOf(result.value, field))) {
        this.reject(field, intent, 'unexpected-response'); return
      }
      if (this.generation[field] === generation) this.settle(field, intent)
      else if (field === 'cli' && this.cliBase !== undefined) this.cliBase = valueOf(result.value, 'cli') as string | null
      return
    }
    const code = result.error?.code
    if (code === 'settings/rejected') {
      this.reject(field, intent, 'settings/rejected', result.error?.message); return
    }
    // Only settings/rejected proves the Host did not apply the write. Carrier
    // failures (gateway/internal), thrown transports, malformed success-shaped
    // ACKs and conflicts must all be reconciled against a fresh describe first.
    const definiteReject = code === 'settings/missing-namespace' || code === 'settings/invalid-revision' || code === 'settings/forbidden'
    {
      let check: DescribeResult
      try { check = await this.host.describe() } catch { check = { ok: false } }
      if (this.disposed || this.epochValue !== epoch) return
      if (!check.ok || !this.admit(check.value)) { this.reject(field, intent, 'uncertain'); return }
      this.snapshot = check.value
      this.invalidateStaleRetries(check.value)
      if (same(field, target, valueOf(check.value, field))) { this.settle(field, intent); return }
      if (code !== 'settings/conflict' || this.generation[field] !== generation
        || !same(field, base, valueOf(check.value, field)) || !check.value.writable || this.deferred.has(field)) {
        this.reject(field, intent, definiteReject ? (code as string) : code === 'settings/conflict' ? 'conflict' : 'uncertain'); return
      }
      // A conflict retry is another model mutate against a newer snapshot: the
      // same context validation must gate it before the retry is sent.
      if (field === 'models' && this.options.validateModels !== undefined) {
        const verdict = this.options.validateModels(check.value, Array.isArray(target) ? target as string[] : [], intent.baseline, intent.proof)
        if (verdict !== true) { this.reject(field, intent, typeof verdict === 'string' ? verdict : 'models-context-changed'); return }
      }
      let retried: MutateResult
      try { retried = await this.host.mutate(this.options.ns, opsOf(field, target), check.value.revision) }
      catch { retried = { ok: false, error: { code: 'transport/unknown' } } }
      if (this.disposed || this.epochValue !== epoch) return
      if (retried.ok && this.admit(retried.value) && same(field, target, valueOf(retried.value, field))) {
        this.snapshot = retried.value; this.invalidateStaleRetries(retried.value); this.settle(field, intent); return
      }
      // Every retry attempt shares the same unknown-outcome reconciliation path.
      let finalCheck: DescribeResult
      try { finalCheck = await this.host.describe() } catch { finalCheck = { ok: false } }
      if (this.disposed || this.epochValue !== epoch) return
      if (finalCheck.ok && this.admit(finalCheck.value)) {
        this.snapshot = finalCheck.value; this.invalidateStaleRetries(finalCheck.value)
        if (same(field, target, valueOf(finalCheck.value, field))) { this.settle(field, intent); return }
      }
      const retryCode = retried.ok ? 'uncertain' : ((retried as { readonly error?: { readonly code?: string } }).error?.code ?? 'uncertain')
      this.reject(field, intent, retryCode === 'settings/rejected' ? 'settings/rejected' : 'uncertain'); return
    }
    const failure = result as { readonly error?: { readonly code?: string; readonly message?: string } }
    this.reject(field, intent, failure.error?.code ?? 'rejected', failure.error?.message)
    } finally {
      if (this.activeIntent === intent) this.activeIntent = undefined
    }
  }
  private settle(field: EditableField, intent: Intent): void {
    if (this.generation[field] === intent.generation) { delete this.optimistic[field]; delete this.pending[field]; this.clearError(field) }
    if (field === 'cli' && this.cliDraftValue !== undefined) {
      if (this.cliDraftValue.trim() === (intent.target ?? '')) { this.cliDraftValue = undefined; this.cliBase = undefined }
      else this.cliBase = intent.target as string | null
    }
  }
  private reject(field: EditableField, intent: Intent, code: string, detail?: string): void {
    if (this.generation[field] !== intent.generation) {
      if (field === 'models') { this.cancelDependents(field); this.setError(field, 'dependent-cancelled', code); this.notify() }
      return
    }
    this.cancelDependents(field)
    this.setError(field, code, detail)
    if (code === 'settings/rejected' && this.snapshot !== undefined
      && same(field, intent.baseline, valueOf(this.snapshot, field))
      && !same(field, intent.target, valueOf(this.snapshot, field))) {
      this.retryTargets[field] = { target: clone(intent.target), baseline: clone(intent.baseline), ...(intent.proof === undefined ? {} : { proof: clone(intent.proof) }) }
    }
    if (field === 'cli' && this.cliDraftValue !== undefined && this.cliDraftValue.trim() === (intent.target ?? '')) { this.cliDraftValue = undefined; this.cliBase = undefined }
    this.notify()
  }
}
