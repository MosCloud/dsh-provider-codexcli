/**
 * Codex model catalog projected onto the harness model vocabulary.
 *
 * `model/list` is authoritative for identity, reasoning levels, modalities and
 * hidden-ness, but it carries no context capacity. That half comes from the
 * on-disk catalog cache (`~/.codex/models_cache.json`), which reports both
 * `context_window` and `effective_context_window_percent`.
 *
 * @module dsh-provider-codexcli/catalog
 */

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { brandString } from '@deepseek-ai/dsh-brand'
import type { LlmModelInfo, LlmResolvedModelInfo, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { CodexAppServer } from './appserver.ts'

/**
 * One `model/list` page. The wire key is `data` — not `models` — and the list
 * is cursor-paginated; an empty first page is not an empty catalog.
 */
interface ModelListPage {
  readonly data?: readonly WireModel[]
  readonly models?: readonly WireModel[]
  readonly nextCursor?: string | null
}

/** One entry as `model/list` reports it. */
interface WireModel {
  readonly id?: string
  readonly model?: string
  readonly displayName?: string
  readonly hidden?: boolean
  readonly serviceTiers?: unknown
  readonly description?: string
  readonly supportedReasoningEfforts?: readonly { readonly reasoningEffort?: string; readonly description?: string }[]
  readonly defaultReasoningEffort?: string
  readonly inputModalities?: readonly string[]
}

/** One entry as the on-disk cache reports it. */
interface CachedModel {
  readonly slug?: string
  readonly context_window?: number
  readonly effective_context_window_percent?: number
}

/** One model as a settings surface needs it: identity, levels, no filtering. */
export interface CatalogueModel {
  readonly id: string
  readonly name: string
  readonly efforts: readonly string[]
  readonly defaultEffort?: string
}

// Keep speed evidence private: neither LlmModelInfo nor the public catalog
// snapshot confers permission to request a paid tier.
function speedTiers(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.some(t => typeof t?.id !== 'string')) return []
  return ['priority', 'ultrafast'].filter(id => raw.some(t => t.id === id))
}

/** A catalog entry plus the extra facts `resolveModel` must answer with. */
export interface CatalogEntry {
  readonly serviceTiers?: readonly string[]
  readonly info: LlmModelInfo
  /** Wire model/list explicitly declared image input; runtime availability is applied by current(). */
  readonly declaredImage: boolean
  readonly contextWindow: number | undefined
  readonly efforts: readonly { readonly id: ReasoningEffortId; readonly name: string }[]
  readonly defaultEffort: ReasoningEffortId | undefined
}

/** Extract the only request modalities this route can serve from a wire declaration. */
function declaredInputModalities(raw: unknown): {
  readonly valid: boolean
  readonly image: boolean
  readonly key: string | null
} {
  if (raw === undefined) return { valid: true, image: false, key: null }
  if (!Array.isArray(raw) || raw.some(value => typeof value !== 'string')) {
    return { valid: false, image: false, key: 'invalid' }
  }
  const known = [...new Set(raw.filter((value): value is string => value === 'text' || value === 'image' || value === 'audio'))].sort()
  return { valid: true, image: known.includes('image'), key: known.join(',') }
}

/** Filesystem half of the catalog, re-read on TTL expiry. */
async function readContextWindows(): Promise<Map<string, number>> {
  const path = join(process.env['CODEX_HOME'] ?? join(homedir(), '.codex'), 'models_cache.json')
  const out = new Map<string, number>()
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch {
    return out
  }
  let parsed: { models?: readonly CachedModel[] } | undefined
  try {
    parsed = JSON.parse(raw) as { models?: readonly CachedModel[] }
  } catch {
    return out
  }
  for (const model of parsed?.models ?? []) {
    if (typeof model.slug !== 'string') continue
    const window = model.context_window
    const percent = model.effective_context_window_percent
    if (typeof window !== 'number' || !Number.isFinite(window) || window <= 0) continue
    const effective = typeof percent === 'number' && percent > 0 && percent <= 100
      ? window * (percent / 100)
      : window
    out.set(model.slug, Math.round(effective))
  }
  return out
}

/** Project one wire row plus its cached capacity into a catalog entry. */
function project(model: WireModel, contextWindow: number | undefined): CatalogEntry | undefined {
  const id = model.model ?? model.id
  if (typeof id !== 'string' || id.length === 0) return undefined
  if (model.hidden === true) return undefined
  const name = typeof model.displayName === 'string' && model.displayName.length > 0
    ? model.displayName
    : id
  const efforts = (model.supportedReasoningEfforts ?? [])
    .map(entry => entry.reasoningEffort)
    .filter((effort): effort is string => typeof effort === 'string' && effort.length > 0)
    .map(effort => ({ id: brandString<ReasoningEffortId>(effort), name: effort }))
  const defaultEffort = typeof model.defaultReasoningEffort === 'string'
    && efforts.some(effort => effort.id === model.defaultReasoningEffort)
    ? brandString<ReasoningEffortId>(model.defaultReasoningEffort)
    : undefined
  const declared = declaredInputModalities(model.inputModalities)
  const inputModalities: readonly ('text' | 'image')[] = declared.image ? ['text', 'image'] : ['text']
  return {
    info: {
      provider: '',
      id,
      name,
      ...typeof model.description === 'string' && model.description.length > 0
        ? { description: model.description }
        : {},
      inputModalities,
    },
    declaredImage: declared.image,
    contextWindow,
    efforts,
    defaultEffort,
  }
}

export interface CatalogSource {
  readonly instanceId: string
  readonly configuredBin: string
  readonly sourceEpoch: number
  readonly server: CodexAppServer | undefined
  readonly routes?: readonly { readonly provider: string; readonly mode: 'chat' | 'agent' }[]
}

export type CatalogFailureCode = 'source-changed' | 'no-server' | 'timeout' | 'rpc-error' | 'invalid-source'
export type CatalogStatus = 'not-ready' | 'refreshing' | 'ready' | 'empty' | 'all-hidden' | 'partial' | 'failed' | 'stale'

export interface CatalogSnapshotRow {
  readonly id: string
  readonly name: string
  readonly efforts: readonly string[]
  readonly defaultEffort: string
}

export interface CatalogSnapshot {
  readonly instanceId: string
  readonly sourceEpoch: number
  readonly snapshotGeneration: number
  readonly routes: readonly { readonly provider: string; readonly mode: 'chat' | 'agent' }[]
  readonly status: CatalogStatus
  readonly complete: boolean
  readonly fresh: boolean
  readonly visibleRows: readonly CatalogSnapshotRow[]
  readonly failure?: CatalogFailureCode
}

interface WireRowMeta {
  readonly entry: CatalogEntry | undefined
  readonly hidden: boolean
  readonly valid: boolean
  readonly signature: string
}

interface RefreshTask {
  readonly generation: number
  readonly source: CatalogSource
  readonly server: CodexAppServer
  readonly promise: Promise<boolean>
  readonly controller: AbortController
  readonly consumers: Set<symbol>
  backgroundOwners: number
  settled: boolean
  cancelled: boolean
}

export interface ModelCatalogOptions {
  readonly onList?: (server: CodexAppServer, generation: number) => void
  readonly sharedBudgetMs?: () => number
  readonly defaultWaitMs?: () => number
  readonly readContextWindows?: () => Promise<Map<string, number>>
  /** Whether this plugin can currently read and dispatch native images. */
  readonly imageTransportAvailable?: () => boolean
}

const isCatalogSource = (value: unknown): value is CatalogSource =>
  value !== null && typeof value === 'object'
  && typeof (value as { instanceId?: unknown }).instanceId === 'string'
  && typeof (value as { sourceEpoch?: unknown }).sourceEpoch === 'number'
  && typeof (value as { configuredBin?: unknown }).configuredBin === 'string'

const sameSource = (a: CatalogSource | undefined, b: CatalogSource | undefined, compareServer = true): boolean =>
  a !== undefined && b !== undefined && a.instanceId === b.instanceId
  && a.sourceEpoch === b.sourceEpoch && a.configuredBin === b.configuredBin
  && (!compareServer || a.server === b.server)

const sameLegacyServer = (a: CatalogSource | undefined, b: CatalogSource | undefined): boolean =>
  a !== undefined && b !== undefined && a.server === b.server

const sourceAlive = (source: CatalogSource): boolean =>
  source.server !== undefined && (source.server as { running?: boolean }).running !== false

/** Bounded background retry spacing for incomplete/unverifiable catalogue attempts. */
const PARTIAL_RETRY_BASE_MS = 15_000
const PARTIAL_RETRY_MAX_MS = 60_000

/** Cached catalog with a TTL and explicit source/epoch/generation identity. */
export class ModelCatalog {
  private entries: readonly CatalogEntry[] = []
  /** Timestamp of the latest complete success; never extended by a partial result. */
  private loadedAt = 0
  /** Timestamp of the latest parsed attempt (complete or partial) for display expiry. */
  private attemptedAt = 0
  /** Next due background retry after incomplete/failed attempts. */
  private nextRetryAt = 0
  private nonCompleteAttempts = 0
  private inflight: RefreshTask | undefined
  private snapshotGeneration = 0
  private lastFailure: CatalogFailureCode | undefined
  private lastSource: CatalogSource | undefined
  private lastComplete = false
  private lastFreshSource: { readonly instanceId: string; readonly sourceEpoch: number; readonly configuredBin: string } | undefined
  private lastRoutes: readonly { readonly provider: string; readonly mode: 'chat' | 'agent' }[] = []
  private lastVisibleRows: readonly CatalogSnapshotRow[] = []
  private lastCompleteAfterRefresh = false
  private lastAttemptCompleted = false
  private lastSawRows = false
  private textOnlyEntries: readonly CatalogEntry[] | undefined
  private textOnlySource: readonly CatalogEntry[] | undefined

  constructor(
    private readonly sourceArg: () => CodexAppServer | undefined | CatalogSource,
    private readonly ttlMs: () => number,
    private readonly options: ModelCatalogOptions = {},
  ) {}

  private readSource(): CatalogSource {
    const value = this.sourceArg()
    if (isCatalogSource(value)) return value
    return { instanceId: 'legacy', configuredBin: '', sourceEpoch: 0, server: value }
  }

  private sourceIsCurrent(source: CatalogSource): boolean {
    const current = this.readSource()
    return sourceAlive(source) && sourceAlive(current)
      && sameSource(source, current, source.instanceId !== 'legacy')
      && (source.instanceId !== 'legacy' || sameLegacyServer(source, current))
  }

  private sourceMatchesLast(): boolean {
    const current = this.readSource()
    if (this.lastSource === undefined) return false
    return sourceAlive(current) && sameSource(this.lastSource, current, this.lastSource.instanceId !== 'legacy')
      && (this.lastSource.instanceId !== 'legacy' || sameLegacyServer(this.lastSource, current))
  }

  private historyOnly(): void {
    this.entries = []
    this.loadedAt = 0
    this.attemptedAt = 0
    this.nextRetryAt = 0
    this.nonCompleteAttempts = 0
    this.lastComplete = false
    this.lastVisibleRows = []
    this.lastRoutes = []
    this.lastSawRows = false
    this.lastFreshSource = undefined
    this.lastCompleteAfterRefresh = false
    this.lastAttemptCompleted = false
  }

  /** Last known catalog for ordinary selector compatibility (never from an old source). */
  current(): readonly CatalogEntry[] {
    if (!this.sourceMatchesLast()) return []
    if (!this.entries.some(entry => entry.declaredImage)) return this.entries
    let available = false
    try { available = this.options.imageTransportAvailable?.() === true } catch { available = false }
    if (available) return this.entries
    if (this.textOnlySource !== this.entries) {
      this.textOnlySource = this.entries
      this.textOnlyEntries = this.entries.map(entry => entry.declaredImage
        ? { ...entry, info: { ...entry.info, inputModalities: ['text'] } }
        : entry)
    }
    return this.textOnlyEntries!
  }

  /** Make sure a snapshot exists before it is served; caller wait is bounded. */
  async ensureFilled(timeoutMs = 6000, signal?: AbortSignal, options: { background?: boolean } = {}): Promise<void> {
    if (this.entries.length > 0 && this.sourceMatchesLast()) return
    await this.refresh(timeoutMs, { ...options, signal })
  }

  /** Legacy array view of the unfiltered catalogue for existing probes/settings utilities. */
  snapshotModels(): CatalogueModel[] {
    return this.current().map(entry => ({
      id: entry.info.id,
      name: entry.info.name,
      efforts: entry.efforts.map(level => String(level.id)),
      ...entry.defaultEffort === undefined ? {} : { defaultEffort: String(entry.defaultEffort) },
    }))
  }

  /** Immutable read-only shared snapshot with explicit status/identity/freshness. */
  snapshot(): CatalogSnapshot {
    const current = this.readSource()
    const sameAsLast = this.sourceMatchesLast()
    const base = {
      instanceId: current.instanceId,
      sourceEpoch: current.sourceEpoch,
      snapshotGeneration: this.snapshotGeneration,
      routes: (current.routes ?? []).map(route => ({ ...route })),
    }
    const immutableRows = (rows: readonly CatalogSnapshotRow[]): CatalogSnapshotRow[] =>
      rows.map(row => ({ ...row, efforts: [...row.efforts] }))
    if (!sameAsLast && this.lastSource !== undefined) {
      return { ...base, status: 'not-ready', complete: false, fresh: false, visibleRows: [], ...(this.lastFailure === undefined ? {} : { failure: this.lastFailure }) }
    }
    if (this.inflight !== undefined && this.sourceIsCurrent(this.inflight.source)) {
      return { ...base, status: 'refreshing', complete: false, fresh: false, visibleRows: [] }
    }
    if (this.lastFailure !== undefined) {
      return { ...base, status: 'failed', complete: false, fresh: false, visibleRows: [], failure: this.lastFailure }
    }
    if (this.entries.length === 0 && !this.lastCompleteAfterRefresh && !this.lastAttemptCompleted) {
      return { ...base, status: 'not-ready', complete: false, fresh: false, visibleRows: [] }
    }
    if (!this.lastCompleteAfterRefresh) {
      const attemptFresh = this.lastAttemptCompleted && this.attemptedAt > 0
        && Date.now() - this.attemptedAt < this.ttlMs()
      if (attemptFresh) {
        return { ...base, status: 'partial', complete: false, fresh: false, visibleRows: immutableRows(this.lastVisibleRows) }
      }
      return { ...base, status: 'stale', complete: false, fresh: false, visibleRows: [] }
    }
    const completeFresh = this.loadedAt > 0 && Date.now() - this.loadedAt < this.ttlMs()
    if (!completeFresh) {
      return { ...base, status: 'stale', complete: false, fresh: false, visibleRows: [] }
    }
    if (this.lastVisibleRows.length === 0) {
      const status: CatalogStatus = this.lastSawRows ? 'all-hidden' : 'empty'
      return { ...base, status, complete: true, fresh: true, visibleRows: [] }
    }
    return { ...base, status: 'ready', complete: true, fresh: true, visibleRows: immutableRows(this.lastVisibleRows) }
  }

  async refreshIfStale(): Promise<void> {
    if (this.isFresh()) return
    const now = Date.now()
    if (this.inflight === undefined && this.sourceMatchesLast() && this.nextRetryAt > now) return
    await this.refresh(undefined, { background: true })
  }

  private isFresh(): boolean {
    return this.sourceMatchesLast() && this.lastCompleteAfterRefresh === true
      && this.loadedAt > 0 && Date.now() - this.loadedAt < this.ttlMs()
  }

  private noteIncompleteAttempt(now: number): void {
    this.attemptedAt = now
    this.nonCompleteAttempts = Math.min(this.nonCompleteAttempts + 1, 16)
    const delay = Math.min(PARTIAL_RETRY_MAX_MS, PARTIAL_RETRY_BASE_MS * (2 ** (this.nonCompleteAttempts - 1)))
    this.nextRetryAt = now + delay
  }

  private noteCompleteAttempt(now: number): void {
    this.attemptedAt = now
    this.loadedAt = now
    this.nonCompleteAttempts = 0
    this.nextRetryAt = 0
  }

  /** Drop cached data; invalidate old proof even for the same source. */
  invalidate(): void {
    this.snapshotGeneration += 1
    const old = this.inflight
    this.inflight = undefined
    if (old !== undefined) { old.cancelled = true; old.controller.abort(Object.assign(new Error('catalog source invalidated'), { name: 'AbortError' })) }
    this.lastFailure = undefined
    this.lastSource = undefined
    this.historyOnly()
  }

  private rpcWithBudget<T>(server: CodexAppServer, request: (remainingMs: number) => Promise<T>, deadline: number, onDeadline?: () => void): Promise<T> {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return Promise.reject(Object.assign(new Error('catalog refresh budget exhausted'), { code: 'CATALOG_TIMEOUT' }))
    let timer: ReturnType<typeof setTimeout> | undefined
    const raw = Promise.resolve().then(() => request(remaining))
    void raw.catch(() => { /* late rejection is observed by race or discarded */ })
    return Promise.race([
      raw,
      new Promise<never>((_, reject) => { timer = setTimeout(() => { onDeadline?.(); reject(Object.assign(new Error('catalog refresh budget exhausted'), { code: 'CATALOG_TIMEOUT' })) }, remaining) }),
    ]).finally(() => { if (timer !== undefined) clearTimeout(timer) })
  }

  private cancelTask(task: RefreshTask, reason: string, timedOut = false): void {
    if (task.settled || task.cancelled) return
    task.cancelled = true
    if (this.inflight === task) this.inflight = undefined
    if (timedOut) {
      this.lastFailure = 'timeout'
      this.lastSource = task.source
      this.lastRoutes = (task.source.routes ?? []).map(route => ({ ...route }))
      this.lastCompleteAfterRefresh = false
      this.lastAttemptCompleted = false
      this.noteIncompleteAttempt(Date.now())
    }
    if (!task.controller.signal.aborted) task.controller.abort(Object.assign(new Error(reason), { name: 'AbortError' }))
  }

  async refresh(waitMs?: number, options: { signal?: AbortSignal; background?: boolean } = {}): Promise<boolean> {
    if (options.signal?.aborted === true) throw options.signal.reason instanceof Error ? options.signal.reason : Object.assign(new Error('catalogue wait aborted'), { name: 'AbortError' })
    const source = this.readSource()
    const server = source.server
    if (server === undefined || (server as { running?: boolean }).running === false) return false
    if (this.lastSource !== undefined && !this.sourceIsCurrent(this.lastSource)) {
      // A source change must never be bridged by an old snapshot/task.
      this.historyOnly()
    }
    let task = this.inflight
    if (task !== undefined && task.generation === this.snapshotGeneration && sameSource(task.source, source, source.instanceId !== 'legacy')
      && (source.instanceId !== 'legacy' || sameLegacyServer(task.source, source))) {
      // Reuse the same-source/epoch/generation refresh.
    } else {
      this.snapshotGeneration += 1
      const generation = this.snapshotGeneration
      this.lastFailure = undefined
      this.lastCompleteAfterRefresh = false
      this.lastAttemptCompleted = false
      const controller = new AbortController()
      const promise = Promise.resolve().then(() => this.runRefresh(source, server, generation, controller))
      task = { generation, source, server, promise, controller, consumers: new Set(), backgroundOwners: 0, settled: false, cancelled: false }
      this.inflight = task
      const thisTask = task
      void promise.finally(() => {
        thisTask.settled = true
        if (this.inflight === thisTask) this.inflight = undefined
      }).catch(() => {})
    }
    const activeTask = task
    const token = Symbol('catalog-consumer')
    if (options.background === true) activeTask.backgroundOwners += 1
    else activeTask.consumers.add(token)
    const releaseConsumer = (): void => {
      if (options.background === true) activeTask.backgroundOwners = Math.max(0, activeTask.backgroundOwners - 1)
      else activeTask.consumers.delete(token)
      if (activeTask.consumers.size === 0 && activeTask.backgroundOwners === 0) this.cancelTask(activeTask, 'all catalogue consumers cancelled')
    }
    const signal = options.signal
    const isAborted = (): boolean => signal?.aborted === true
    if (isAborted()) {
      releaseConsumer()
      throw signal?.reason instanceof Error ? signal.reason : Object.assign(new Error('catalogue wait aborted'), { name: 'AbortError' })
    }
    let wakeAbort: (() => void) | undefined
    const onAbort = (): void => { releaseConsumer(); wakeAbort?.() }
    signal?.addEventListener('abort', onAbort, { once: true })
    const sharedWait = this.options.defaultWaitMs?.() ?? 6000
    const timeout = waitMs ?? sharedWait
    let timer: ReturnType<typeof setTimeout> | undefined
    let waitTimedOut = false
    try {
      const waiters: Promise<boolean>[] = [
        activeTask.promise,
        new Promise<never>((_, reject) => { wakeAbort = () => reject(signal?.reason ?? Object.assign(new Error('catalogue wait aborted'), { name: 'AbortError' })) }),
      ]
      if (Number.isFinite(timeout) && timeout > 0) waiters.push(new Promise<boolean>(resolve => { timer = setTimeout(() => { waitTimedOut = true; resolve(false) }, timeout) }))
      const result = await Promise.race(waiters)
      if (isAborted()) throw signal?.reason ?? Object.assign(new Error('catalogue wait aborted'), { name: 'AbortError' })
      return result
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      // A normal/aborted wait ending is the consumer leaving; background owners remain until task settles.
      if (options.background !== true) {
        const was = activeTask.consumers.delete(token)
        if (was && activeTask.consumers.size === 0 && activeTask.backgroundOwners === 0) this.cancelTask(activeTask, 'all catalogue consumers exited', waitTimedOut)
      } else if (activeTask.settled) {
        activeTask.backgroundOwners = Math.max(0, activeTask.backgroundOwners - 1)
      }
    }
  }

  private async runRefresh(source: CatalogSource, server: CodexAppServer, generation: number, controller?: AbortController): Promise<boolean> {
    const readSignal = controller?.signal
    const abortAtDeadline = (): void => { if (controller !== undefined && !controller.signal.aborted) controller.abort(Object.assign(new Error('catalog refresh budget exhausted'), { name: 'AbortError' })) }
    const budget = this.options.sharedBudgetMs?.() ?? 30_000
    const deadline = Date.now() + Math.max(1, budget)
    const taskIsCurrent = (): boolean =>
      this.snapshotGeneration === generation && this.inflight?.generation === generation
      && this.inflight?.source === source && this.sourceIsCurrent(source)
      && this.inflight?.cancelled === false
    try {
      const readWindows = this.options.readContextWindows ?? readContextWindows
      const [, windows] = await Promise.all([null, this.rpcWithBudget(server, () => readWindows(), deadline, abortAtDeadline)])
      if (!taskIsCurrent()) return false
      this.options.onList?.(server, generation)
      const rows: WireModel[] = []
      let pages = 0
      let explicitEnd = false
      let complete = true
      let cursor: string | null | undefined
      const seenCursors = new Set<string>()
      for (let page = 0; page < 20; page += 1) {
        if (!taskIsCurrent()) return false
        const response = await this.rpcWithBudget(server, remaining => server.request<ModelListPage>('model/list',
          cursor === undefined || cursor === null ? {} : { cursor }, readSignal, remaining), deadline, abortAtDeadline)
        if (!taskIsCurrent()) return false
        pages += 1
        const hasData = Array.isArray(response.data)
        const pageRows = hasData ? response.data : (Array.isArray(response.models) ? response.models : undefined)
        if (pageRows === undefined) { complete = false; break }
        if (!hasData) complete = false // legacy models alias may display, never grants complete proof
        rows.push(...pageRows)
        const next = response.nextCursor
        if (Date.now() > deadline) throw Object.assign(new Error('catalog refresh budget exhausted'), { code: 'CATALOG_TIMEOUT' })
        if (next === null) { explicitEnd = true; break }
        if (typeof next !== 'string' || next.length === 0 || next.trim().length === 0) { complete = false; break }
        if (seenCursors.has(next)) { complete = false; break }
        seenCursors.add(next)
        cursor = next
        if (page === 19) { complete = false; break }
      }
      if (!explicitEnd) complete = false
      if (!taskIsCurrent()) return false
      let sawRows = false
      if (rows.length > 0) sawRows = true
      const byId = new Map<string, WireRowMeta>()
      const degradedIds = new Set<string>()
      let rowsValid = true
      let conflict = false
      for (const row of rows) {
        const id = typeof row.model === 'string' && row.model.length > 0 ? row.model : undefined
        if (id === undefined) { complete = false; rowsValid = false; continue }
        let hidden = false
        if (typeof row.hidden === 'boolean') hidden = row.hidden
        else { complete = false; rowsValid = false }
        let rowValid = true
        if (typeof row.displayName !== 'string' || row.displayName.length === 0) { complete = false; rowValid = false }
        let efforts: { id: ReasoningEffortId; name: string }[] = []
        if (!Array.isArray(row.supportedReasoningEfforts)
          || row.supportedReasoningEfforts.some(item => item === null || typeof item !== 'object' || typeof item.reasoningEffort !== 'string' || item.reasoningEffort.length === 0)) {
          complete = false; rowValid = false
        } else {
          efforts = row.supportedReasoningEfforts.map(item => ({ id: brandString<ReasoningEffortId>(item.reasoningEffort as string), name: item.reasoningEffort as string }))
        }
        let defaultEffort: ReasoningEffortId | undefined
        if (typeof row.defaultReasoningEffort === 'string' && row.defaultReasoningEffort.length > 0
          && efforts.some(item => item.id === row.defaultReasoningEffort)) {
          defaultEffort = brandString<ReasoningEffortId>(row.defaultReasoningEffort)
        } else {
          complete = false; rowValid = false
        }
        const declared = declaredInputModalities(row.inputModalities)
        if (!declared.valid) { complete = false; rowValid = false }
        const name = typeof row.displayName === 'string' && row.displayName.length > 0 ? row.displayName : id
        const signature = JSON.stringify({
          hidden, name, efforts: efforts.map(e => String(e.id)),
          defaultEffort: defaultEffort === undefined ? '' : String(defaultEffort),
          modalities: declared.key,
        })
        const inputModalities: readonly ('text' | 'image')[] = declared.image ? ['text', 'image'] : ['text']
        const entry: CatalogEntry | undefined = hidden ? undefined : {
          info: {
            provider: '', id, name,
            ...typeof row.description === 'string' && row.description.length > 0 ? { description: row.description } : {},
            inputModalities,
          },
          declaredImage: declared.image,
          serviceTiers: speedTiers(row.serviceTiers),
          contextWindow: windows.get(id),
          efforts,
          defaultEffort,
        }
        const prior = byId.get(id)
        if (prior !== undefined) {
          if (prior.signature !== signature || prior.hidden !== hidden) {
            conflict = true
            degradedIds.add(id)
          }
          if (prior.entry && prior.entry.serviceTiers?.join() !== entry?.serviceTiers?.join()) {
            byId.set(id, { ...prior, entry: { ...prior.entry, serviceTiers: [] } })
          }
          continue
        }
        if (!rowValid) degradedIds.add(id)
        byId.set(id, { entry, hidden, valid: rowValid, signature })
        if (!rowValid) rowsValid = false
      }
      const visibleEntries: CatalogEntry[] = []
      const visibleRows: CatalogSnapshotRow[] = []
      for (const meta of byId.values()) {
        if (meta.entry === undefined) continue
        const entry = degradedIds.has(meta.entry.info.id) && meta.entry.declaredImage
          ? { ...meta.entry, declaredImage: false, info: { ...meta.entry.info, inputModalities: ['text'] as const } }
          : meta.entry
        visibleEntries.push(entry)
        visibleRows.push({
          id: entry.info.id,
          name: entry.info.name,
          efforts: entry.efforts.map(e => String(e.id)),
          defaultEffort: entry.defaultEffort === undefined ? '' : String(entry.defaultEffort),
        })
      }
      if (conflict) complete = false
      if (!rowsValid) complete = false
      if (Date.now() > deadline) throw Object.assign(new Error('catalog refresh budget exhausted'), { code: 'CATALOG_TIMEOUT' })
      if (!taskIsCurrent()) return false
      const now = Date.now()
      const isComplete = complete && explicitEnd && rowsValid && !conflict
      this.lastSource = source
      this.lastRoutes = (source.routes ?? []).map(route => ({ ...route }))
      this.lastVisibleRows = visibleRows
      this.lastSawRows = sawRows
      this.lastCompleteAfterRefresh = isComplete
      this.lastAttemptCompleted = true
      if (isComplete) this.noteCompleteAttempt(now)
      else this.noteIncompleteAttempt(now)
      this.entries = visibleEntries
      this.lastComplete = this.lastCompleteAfterRefresh
      this.lastFreshSource = { instanceId: source.instanceId, sourceEpoch: source.sourceEpoch, configuredBin: source.configuredBin }
      this.lastFailure = undefined
      return this.lastCompleteAfterRefresh
    } catch (error) {
      if (!taskIsCurrent()) return false
      const code = (error as { code?: string } | undefined)?.code
      this.lastFailure = (code === 'CATALOG_TIMEOUT' || code === 'TIMEOUT') ? 'timeout' : 'rpc-error'
      this.lastSource = source
      this.lastRoutes = (source.routes ?? []).map(route => ({ ...route }))
      this.lastCompleteAfterRefresh = false
      this.lastAttemptCompleted = false
      this.noteIncompleteAttempt(Date.now())
      return false
    }
  }

  /** Project one exact model, falling back to wire identity when unknown. */
  resolve(provider: string, model: string): LlmResolvedModelInfo | undefined {
    const entry = this.current().find(candidate => candidate.info.id === model)
    if (entry === undefined) return undefined
    return {
      ...entry.info,
      provider,
      ...entry.contextWindow === undefined ? {} : { context: { contextWindow: entry.contextWindow } },
      ...entry.efforts.length === 0 ? {} : {
        reasoning: {
          efforts: entry.efforts,
          ...entry.defaultEffort === undefined ? {} : { defaultEffort: entry.defaultEffort },
        },
      },
    }
  }
}
