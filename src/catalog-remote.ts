/** Owner-only read-only Remote view of the current plugin catalogue snapshot. */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { CatalogFailureCode, CatalogSnapshot, CatalogStatus } from './catalog.ts'

export const CATALOG_REMOTE_SERVICE = 'codexCliCatalog'
export const CATALOG_PROTOCOL_VERSION = 1

export interface RouteStateRejection {
  readonly provider: string
  readonly reason: 'reserved-agent-mode' | 'legacy-route-conflict'
}
export interface CatalogRouteState {
  readonly builtinPlanned?: boolean
  readonly dedicatedRegistered?: boolean
  readonly registered: readonly { readonly provider: string; readonly displayName: string; readonly mode: 'chat' | 'agent'; readonly builtin?: true }[]
  readonly rejected: readonly RouteStateRejection[]
}
export interface CatalogRemoteView {
  readonly protocolVersion: 1
  readonly snapshot: CatalogSnapshot
  /** Last handshake-reported CLI version for the current source, when confirmed. */
  readonly cliVersion?: string
  readonly routeState?: CatalogRouteState
}

interface ReadonlyInvocation {
  readonly service?: unknown
  readonly request?: {
    readonly namespace?: unknown
    readonly method?: unknown
    readonly args?: unknown
  } | undefined
  readonly peer?: { readonly principal?: { readonly kind?: unknown } | undefined } | undefined
  readonly signal?: AbortSignal | undefined
}

const activeByContext = new WeakMap<Context, CatalogRemote>()

function forbidden(message = 'codex-cli: owner authorization is required for catalogue reads'): Error {
  return Object.assign(new Error(message), { code: 'codex-cli/catalog-forbidden' })
}

function unavailable(message = 'codex-cli: catalogue service is unavailable'): Error {
  return Object.assign(new Error(message), { code: 'codex-cli/catalog-unavailable' })
}

function cloneSnapshot(snapshot: CatalogSnapshot): CatalogSnapshot {
  const status: CatalogStatus = snapshot.status
  const failure: CatalogFailureCode | undefined = snapshot.failure
  return {
    instanceId: snapshot.instanceId,
    sourceEpoch: snapshot.sourceEpoch,
    snapshotGeneration: snapshot.snapshotGeneration,
    routes: snapshot.routes.map(route => ({ provider: route.provider, mode: route.mode })),
    status,
    complete: snapshot.complete,
    fresh: snapshot.fresh,
    visibleRows: snapshot.visibleRows.map(row => ({
      id: row.id,
      name: row.name,
      efforts: [...row.efforts],
      defaultEffort: row.defaultEffort,
    })),
    ...(failure === undefined ? {} : { failure }),
  }
}

/**
 * Read-only catalogue Remote. It never spawns or refreshes a CLI child, and it
 * reads only the existing in-memory snapshot after strict owner authorization.
 */
export class CatalogRemote extends TypertRemoteService {
  private closed = false

  constructor(
    private readonly ownerCtx: Context,
    private readonly snapshot: () => CatalogSnapshot,
    private readonly routeState?: () => CatalogRouteState,
    private readonly cliVersion?: () => string | undefined,
  ) {
    const existing = activeByContext.get(ownerCtx)
    if (existing !== undefined && !existing.closed) {
      throw unavailable('codex-cli: another catalogue Remote instance is already active for this context')
    }
    super(ownerCtx, CATALOG_REMOTE_SERVICE)
    activeByContext.set(ownerCtx, this)
    ownerCtx.effect(() => () => {
      this.closed = true
      if (activeByContext.get(ownerCtx) === this) activeByContext.delete(ownerCtx)
    }, 'codex-cli: catalogue remote cleanup')
  }

  private assertOwner(signal?: AbortSignal): void {
    if (this.closed) throw unavailable()
    // Cordis rebinds `this.ctx` to the accessing call Context, which carries invocation.
    const ctx = this.ctx as unknown as { invocation?: ReadonlyInvocation | undefined }
    const invocation = ctx.invocation
    // Positive proof only: missing invocation is not the owner. Never use
    // principalOf(...) === undefined as authorization.
    if (invocation === undefined) throw forbidden()
    const peer = invocation.peer
    const principal = peer?.principal
    if (principal?.kind !== 'owner') throw forbidden()
    if (invocation.service !== CATALOG_REMOTE_SERVICE) throw forbidden()
    const request = invocation.request
    if (request?.namespace !== CATALOG_REMOTE_SERVICE || request?.method !== 'read') throw forbidden()
    const args = request?.args
    if (args !== null && typeof args === 'object' && !Array.isArray(args) && Object.keys(args as Record<string, unknown>).length > 0) {
      throw forbidden('codex-cli: catalogue read accepts no business arguments')
    }
    if (args !== undefined && args !== null && (typeof args !== 'object' || Array.isArray(args))) throw forbidden()
    if (signal?.aborted === true || invocation.signal?.aborted === true) {
      throw Object.assign(new Error('codex-cli: catalogue read cancelled'), { code: 'ABORT_ERR', name: 'AbortError' })
    }
  }

  /** Zero-business-argument read; optional trailing signal is the carrier cancellation. */
  @Remote
  async read(signal?: AbortSignal): Promise<CatalogRemoteView> {
    this.assertOwner(signal)
    let snapshot: CatalogSnapshot
    try {
      snapshot = this.snapshot()
    } catch {
      throw unavailable('codex-cli: catalogue snapshot is unavailable')
    }
    if (signal?.aborted === true) {
      throw Object.assign(new Error('codex-cli: catalogue read cancelled'), { code: 'ABORT_ERR', name: 'AbortError' })
    }
    const state = this.routeState?.()
    const cliVersion = this.cliVersion?.()
    return {
      protocolVersion: CATALOG_PROTOCOL_VERSION,
      snapshot: cloneSnapshot(snapshot),
      ...(typeof cliVersion === 'string' && /^\d+\.\d+\.\d+$/.test(cliVersion) ? { cliVersion } : {}),
      ...(state === undefined ? {} : { routeState: {
        ...(state.builtinPlanned === undefined ? {} : { builtinPlanned: state.builtinPlanned }),
        ...(state.dedicatedRegistered === undefined ? {} : { dedicatedRegistered: state.dedicatedRegistered }),
        registered: state.registered.map(row => ({ provider: row.provider, displayName: row.displayName, mode: row.mode, ...(row.builtin ? { builtin: true as const } : {}) })),
        rejected: state.rejected.map(row => ({ provider: row.provider, reason: row.reason })),
      } }),
    }
  }
}
