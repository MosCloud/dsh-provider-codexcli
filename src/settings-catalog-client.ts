/** Pure browser-safe parser and finite-lifetime proof gate for the owner catalogue Remote. */

export type CatalogRemoteStatus = 'not-ready' | 'refreshing' | 'ready' | 'empty' | 'all-hidden' | 'partial' | 'failed' | 'stale'
export type CatalogRemoteFailure = 'source-changed' | 'no-server' | 'timeout' | 'rpc-error' | 'invalid-source'
export interface RemoteCatalogRow { readonly id: string; readonly name: string; readonly efforts: readonly string[]; readonly defaultEffort: string }
export interface RemoteCatalogSnapshot {
  readonly instanceId: string
  readonly sourceEpoch: number
  readonly snapshotGeneration: number
  readonly routes: readonly { readonly provider: string; readonly mode: 'chat' | 'agent' }[]
  readonly status: CatalogRemoteStatus
  readonly complete: boolean
  readonly fresh: boolean
  readonly visibleRows: readonly RemoteCatalogRow[]
  readonly failure?: CatalogRemoteFailure
}
export interface RemoteRouteState {
  readonly builtinPlanned?: boolean
  readonly dedicatedRegistered?: boolean
  readonly registered: readonly { readonly provider: string; readonly displayName: string; readonly mode: 'chat' | 'agent'; readonly builtin?: true }[]
  readonly rejected: readonly { readonly provider: string; readonly reason: 'reserved-agent-mode' | 'legacy-route-conflict' }[]
}
export interface RemoteCatalogView { readonly protocolVersion: 1; readonly snapshot: RemoteCatalogSnapshot; readonly cliVersion?: string; readonly routeState?: RemoteRouteState }

const STATUS: ReadonlySet<string> = new Set(['not-ready', 'refreshing', 'ready', 'empty', 'all-hidden', 'partial', 'failed', 'stale'])
const FAILURE: ReadonlySet<string> = new Set(['source-changed', 'no-server', 'rpc-error', 'timeout', 'invalid-source'])
/** Default finite write-proof lifetime for an owner catalogue view. */
export const DEFAULT_CATALOG_TTL_MS = 5_000
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const safeInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const cleanText = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.trim() === value

/** Strict DTO parser. Unknown keys are ignored; every required field is validated. */
export function parseRemoteCatalogView(raw: unknown): RemoteCatalogView | undefined {
  const view = record(raw)
  if (view === undefined || view['protocolVersion'] !== 1) return undefined
  const snap = record(view['snapshot'])
  if (snap === undefined || !cleanText(snap['instanceId']) || !safeInt(snap['sourceEpoch']) || !safeInt(snap['snapshotGeneration'])) return undefined
  if (typeof snap['status'] !== 'string' || !STATUS.has(snap['status'])) return undefined
  if (typeof snap['complete'] !== 'boolean' || typeof snap['fresh'] !== 'boolean') return undefined
  const rawRoutes = snap['routes']
  if (!Array.isArray(rawRoutes)) return undefined
  const routes: { provider: string; mode: 'chat' | 'agent' }[] = []
  for (const item of rawRoutes) {
    const route = record(item)
    if (route === undefined || !cleanText(route['provider']) || (route['mode'] !== 'chat' && route['mode'] !== 'agent')) return undefined
    if (routes.some(existing => existing.provider === route['provider'])) return undefined
    routes.push({ provider: route['provider'], mode: route['mode'] })
  }
  const rawRows = snap['visibleRows']
  if (!Array.isArray(rawRows)) return undefined
  const rows: RemoteCatalogRow[] = []
  for (const item of rawRows) {
    const row = record(item)
    if (row === undefined || !cleanText(row['id']) || !cleanText(row['name']) || !cleanText(row['defaultEffort'])) return undefined
    const efforts = row['efforts']
    if (!Array.isArray(efforts) || efforts.length === 0 || efforts.some(e => !cleanText(e))) return undefined
    if (new Set(efforts).size !== efforts.length || !efforts.includes(row['defaultEffort'])) return undefined
    if (rows.some(existing => existing.id === row['id'])) return undefined
    rows.push({ id: row['id'], name: row['name'], efforts: [...efforts as string[]], defaultEffort: row['defaultEffort'] })
  }
  const failure = snap['failure']
  if (failure !== undefined && (typeof failure !== 'string' || !FAILURE.has(failure))) return undefined
  const rawCliVersion = view['cliVersion']
  const cliVersion = typeof rawCliVersion === 'string' && /^\d+\.\d+\.\d+$/.test(rawCliVersion) ? rawCliVersion : undefined
  let routeState: RemoteRouteState | undefined
  const rawRouteState = view['routeState']
  if (rawRouteState !== undefined) {
    const state = record(rawRouteState)
    if (state === undefined || !Array.isArray(state['registered']) || !Array.isArray(state['rejected'])) return undefined
    const registered: { provider: string; displayName: string; mode: 'chat' | 'agent'; builtin?: true }[] = []
    for (const item of state['registered']) {
      const row = record(item)
      if (row === undefined || !cleanText(row['provider']) || typeof row['displayName'] !== 'string' || row['displayName'].trim().length === 0 || (row['mode'] !== 'chat' && row['mode'] !== 'agent') || registered.some(r => r.provider === row['provider'])) return undefined
      if (row['builtin'] !== undefined && (row['builtin'] !== true || row['provider'] !== 'codex-cli' || row['mode'] !== 'chat')) return undefined
      registered.push({ provider: row['provider'], displayName: row['displayName'], mode: row['mode'], ...(row['builtin'] ? { builtin: true } : {}) })
    }
    const rejected: { provider: string; reason: 'reserved-agent-mode' | 'legacy-route-conflict' }[] = []
    const reasons = new Set(['reserved-agent-mode', 'legacy-route-conflict'])
    for (const item of state['rejected']) {
      const row = record(item)
      if (row === undefined || !cleanText(row['provider']) || typeof row['reason'] !== 'string' || !reasons.has(row['reason']) || rejected.some(r => r.provider === row['provider'])) return undefined
      rejected.push({ provider: row['provider'], reason: row['reason'] as 'reserved-agent-mode' | 'legacy-route-conflict' })
    }
    if (registered.some(r => rejected.some(x => x.provider === r.provider))) return undefined
    if (registered.length !== routes.length || registered.some(r => !routes.some(x => x.provider === r.provider && x.mode === r.mode))) return undefined
    const builtinPlanned = state['builtinPlanned']
    if (builtinPlanned !== undefined && typeof builtinPlanned !== 'boolean') return undefined
    const dedicatedRegistered = state['dedicatedRegistered']
    if (dedicatedRegistered !== undefined && typeof dedicatedRegistered !== 'boolean') return undefined
    routeState = {
      registered, rejected,
      ...(builtinPlanned === undefined ? {} : { builtinPlanned }),
      ...(dedicatedRegistered === undefined ? {} : { dedicatedRegistered }),
    }
  }
  return {
    protocolVersion: 1,
    ...(cliVersion === undefined ? {} : { cliVersion }),
    ...(routeState === undefined ? {} : { routeState }),
    snapshot: {
      instanceId: snap['instanceId'], sourceEpoch: snap['sourceEpoch'], snapshotGeneration: snap['snapshotGeneration'],
      routes, status: snap['status'] as CatalogRemoteStatus, complete: snap['complete'], fresh: snap['fresh'], visibleRows: rows,
      ...(failure === undefined ? {} : { failure: failure as CatalogRemoteFailure }),
    },
  }
}

export function catalogIdentity(view: RemoteCatalogView | undefined): string | undefined {
  if (view === undefined) return undefined
  const { instanceId, sourceEpoch, routes } = view.snapshot
  return JSON.stringify([instanceId, sourceEpoch, routes.map(r => [r.provider, r.mode]).sort((a, b) => a[0]!.localeCompare(b[0]!))])
}

/** Same instance/epoch/routes/generation is required between display and submit re-read. */
export function sameCatalogEvidence(previous: RemoteCatalogView | undefined, current: RemoteCatalogView | undefined): boolean {
  if (previous === undefined || current === undefined) return false
  return catalogIdentity(previous) === catalogIdentity(current)
    && previous.snapshot.snapshotGeneration === current.snapshot.snapshotGeneration
    && previous.snapshot.status === 'ready' && previous.snapshot.complete === true && previous.snapshot.fresh === true
    && current.snapshot.status === 'ready' && current.snapshot.complete === true && current.snapshot.fresh === true
}

/** A read-only view with finite freshness; expiry or invalidate removes display and proof. */
export class CatalogViewGate {
  private view: RemoteCatalogView | undefined
  private expiresAt = 0
  private connection = 0
  constructor(private readonly now: () => number = Date.now, private readonly ttlMs: number = DEFAULT_CATALOG_TTL_MS) {}
  /** Finite proof lifetime shared with callers that schedule display/proof expiry. */
  get lifetimeMs(): number { return this.ttlMs }
  get connectionGen(): number { return this.connection }
  invalidate(): void { this.connection += 1; this.view = undefined; this.expiresAt = 0 }
  /** Revoke only the stored write proof; connection generation and in-flight reads stay valid. */
  expireProof(): void { this.view = undefined; this.expiresAt = 0 }
  accept(raw: unknown, connectionGen: number): RemoteCatalogView | undefined {
    if (connectionGen !== this.connection) return undefined
    const parsed = parseRemoteCatalogView(raw)
    if (parsed === undefined) { this.view = undefined; this.expiresAt = 0; return undefined }
    this.view = parsed
    this.expiresAt = this.now() + Math.max(1, this.ttlMs)
    return parsed
  }
  current(connectionGen: number): RemoteCatalogView | undefined {
    if (connectionGen !== this.connection || this.view === undefined || this.now() >= this.expiresAt) {
      if (this.view !== undefined && this.now() >= this.expiresAt) { this.view = undefined; this.expiresAt = 0 }
      return undefined
    }
    return this.view
  }
  /** Re-read callback must run under current connection; stale reply is discarded. */
  async capture(read: () => Promise<unknown>): Promise<RemoteCatalogView | undefined> {
    const gen = this.connection
    let raw: unknown
    try { raw = await read() } catch { return undefined }
    if (gen !== this.connection) return undefined
    return this.accept(raw, gen)
  }
  async revalidate(previous: RemoteCatalogView | undefined, read: () => Promise<unknown>): Promise<RemoteCatalogView | undefined> {
    if (previous === undefined) { this.view = undefined; this.expiresAt = 0; return undefined }
    const gen = this.connection
    let raw: unknown
    try { raw = await read() } catch {
      if (gen === this.connection) { this.view = undefined; this.expiresAt = 0 }
      return undefined
    }
    if (gen !== this.connection) return undefined
    const current = this.accept(raw, gen)
    if (current === undefined || !sameCatalogEvidence(previous, current)) {
      this.view = undefined; this.expiresAt = 0
      return undefined
    }
    return current
  }
}
