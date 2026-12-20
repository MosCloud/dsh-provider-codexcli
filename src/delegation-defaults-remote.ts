/** 34B-2 owner-only read-only Remote for R2 delegation defaults evidence. Never writes or starts CLI. */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { DelegationRuntimeEvidenceInput } from './delegation-runtime-evidence.ts'
import { inspectDelegationRuntimeEvidence } from './delegation-runtime-evidence.ts'

export const DELEGATION_DEFAULTS_REMOTE_SERVICE = 'codexCliDelegationDefaults'
export const DELEGATION_DEFAULTS_PROTOCOL_VERSION = 1 as const
export interface DelegationDefaultsWitness { readonly runtime: DelegationRuntimeEvidenceInput; readonly failureReason?: string }
export interface DelegationDefaultsReadDto {
  readonly protocolVersion: 1
  readonly availability: 'unverified'
  readonly reason: string
  readonly configured: boolean
  readonly active: boolean
  readonly registrationVerified: false
  readonly candidates: readonly never[]
}
interface InvocationLike { readonly service?: unknown; readonly request?: { readonly namespace?: unknown; readonly method?: unknown; readonly args?: unknown } | undefined; readonly peer?: { readonly id?: unknown; readonly principal?: { readonly kind?: unknown } | undefined; readonly signal?: AbortSignal | undefined } | undefined; readonly signal?: AbortSignal | undefined }
const activeByContext = new WeakMap<Context, object>()
const forbidden = (m = 'codex-cli: owner authorization is required for delegation defaults reads') => Object.assign(new Error(m), { code: 'codex-cli/delegation-defaults-forbidden' })
const unavailable = (m = 'codex-cli: delegation defaults evidence unavailable') => Object.assign(new Error(m), { code: 'codex-cli/delegation-defaults-unavailable' })
const aborted = () => Object.assign(new Error(ABORT_ERROR_MESSAGE), { code: 'ABORT_ERR', name: 'AbortError' })
const ABORT_ERROR_MESSAGE = 'codex-cli: delegation defaults read cancelled'
function safeReason(raw: unknown, failure?: unknown, checked?: { configured?: unknown; active?: unknown }): { reason: string; configured: boolean; active: boolean } {
  const r = typeof raw === 'string' ? raw : ''
  const configured = r !== 'runtime-evidence-missing' && r !== 'configured-fixed-row-missing' && r !== 'configured-fixed-row-duplicate' && r !== 'configured-fixed-row-identity-or-disabled' && r !== 'config-unreadable' && r !== 'dynamic-effective-config-unprovable' && r !== 'configured-fixed-row-contract-mismatch'
  const active = configured && r !== 'fiber-not-active' && r !== 'fiber-transition-in-progress' && r !== 'raw-effective-config-differs-pending-reload-or-other-fields' && r !== 'tool-observation-missing' && r !== 'spawn-provider-missing' && r !== 'preset-read-failed' && r !== 'preset-unavailable-or-mismatch' && r !== 'route-state-missing' && r !== 'route-state-invalid' && r !== 'agent-route-not-registered' && r !== 'entry-identity-changed-discard' && r !== 'fiber-generation-changed-discard' && r !== 'catalog-evidence-changed-discard'
  const allowed = new Set(['runtime-evidence-missing','configured-fixed-row-missing','configured-fixed-row-duplicate','configured-fixed-row-identity-or-disabled','config-unreadable','dynamic-effective-config-unprovable','configured-fixed-row-contract-mismatch','fiber-not-active','fiber-transition-in-progress','raw-effective-config-differs-pending-reload-or-other-fields','tool-observation-missing','spawn-provider-missing','preset-read-failed','preset-unavailable-or-mismatch','route-state-missing','route-state-invalid','agent-route-not-registered','entry-identity-changed-discard','fiber-generation-changed-discard','catalog-evidence-changed-discard','previous-catalog-evidence-untrusted','tool-registration-origin-unverified'])
  const failures = new Set(['runtime-services-missing','config-addressability-unverified','catalog-or-model-scope-untrusted','preset-unavailable-or-unstable','preset-changed-during-read','runtime-services-changed-during-read','evidence-changed-during-read'])
  if (typeof failure === 'string' && failures.has(failure)) return { reason: failure, configured: false, active: false }
  return { reason: allowed.has(r) ? r : 'runtime-evidence-unavailable', configured: checked?.configured === true, active: checked?.active === true }
}
function cancellable<T>(factory: () => Promise<T>, signals: readonly (AbortSignal | undefined)[]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false
    const cleanup = () => { for (const signal of signals) signal?.removeEventListener('abort', onAbort) }
    const onAbort = () => { if (done) return; done = true; cleanup(); reject(Object.assign(new Error(ABORT_ERROR_MESSAGE), { code: 'ABORT_ERR', name: 'AbortError' })) }
    for (const signal of signals) { if (signal?.aborted === true) { onAbort(); return } signal?.addEventListener('abort', onAbort, { once: true }) }
    let promise: Promise<T>
    try { promise = factory() } catch (error) { done = true; cleanup(); reject(error); return }
    promise.then(value => { if (done) return; done = true; cleanup(); resolve(value) }, error => { if (done) return; done = true; cleanup(); reject(error) })
  })
}
export class DelegationDefaultsRemote extends TypertRemoteService {
  private closed = false
  constructor(private readonly ownerCtx: Context, private readonly witness: (guard: { readonly signal: AbortSignal; readonly authorized: () => boolean }) => DelegationDefaultsWitness | Promise<DelegationDefaultsWitness>) {
    if (activeByContext.has(ownerCtx)) throw unavailable('codex-cli: another delegation defaults Remote is already active for this context')
    super(ownerCtx, DELEGATION_DEFAULTS_REMOTE_SERVICE)
    activeByContext.set(ownerCtx, this)
    ownerCtx.effect(() => () => { this.closed = true; if (activeByContext.get(ownerCtx) === this) activeByContext.delete(ownerCtx) }, 'codex-cli: delegation defaults remote cleanup')
  }
  private invocation(): InvocationLike | undefined { return (this.ctx as unknown as { invocation?: InvocationLike }).invocation }
  private authorize(signal?: AbortSignal): { invocation: InvocationLike; peerId: string } {
    if (this.closed) throw unavailable()
    const invocation = this.invocation()
    if (invocation === undefined || invocation.peer?.principal?.kind !== 'owner') throw forbidden()
    if (typeof invocation.peer.id !== 'string' || invocation.peer.id.trim().length === 0) throw forbidden('codex-cli: owner peer identity is required for delegation defaults reads')
    if (invocation.service !== DELEGATION_DEFAULTS_REMOTE_SERVICE) throw forbidden()
    const req = invocation.request
    if (req?.namespace !== DELEGATION_DEFAULTS_REMOTE_SERVICE || req?.method !== 'read') throw forbidden()
    if (req.args !== undefined && (req.args === null || typeof req.args !== 'object' || Array.isArray(req.args) || Object.keys(req.args as object).length > 0)) throw forbidden('codex-cli: delegation defaults read accepts no business arguments')
    if (signal?.aborted === true || invocation.signal?.aborted === true || invocation.peer?.signal?.aborted === true) throw aborted()
    return { invocation, peerId: invocation.peer.id }
  }
  @Remote
  async read(signal?: AbortSignal): Promise<DelegationDefaultsReadDto> {
    const first = this.authorize(signal)
    const peerSignal = first.invocation.peer?.signal
    let witness: DelegationDefaultsWitness
    const guardController = new AbortController(); const signals = [signal, first.invocation.signal, peerSignal]
    const onOuterAbort = () => guardController.abort()
    for (const s of signals) s?.addEventListener('abort', onOuterAbort, { once: true })
    try {
      witness = await cancellable(async () => {
        // Synchronous pre-start recheck inside the cancellable factory: no microtask window before witness starts.
        const pre = this.authorize(signal)
        if (pre.invocation !== first.invocation || pre.peerId !== first.peerId) throw forbidden('codex-cli: delegation defaults authorization changed before read')
        if (guardController.signal.aborted) throw aborted()
        return await this.witness({ signal: guardController.signal, authorized: () => { try { const current = this.authorize(signal); return current.invocation === first.invocation && current.peerId === first.peerId } catch { return false } } })
      }, signals)
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw aborted()
      throw unavailable()
    } finally { for (const s of signals) s?.removeEventListener('abort', onOuterAbort) }
    if (signal?.aborted === true || first.invocation.signal?.aborted === true || peerSignal?.aborted === true) throw aborted()
    const second = this.authorize(signal)
    if (second.invocation !== first.invocation || second.peerId !== first.peerId) throw forbidden('codex-cli: delegation defaults authorization changed during read')
    try {
      const runtime = witness?.runtime
      const failureReason = witness?.failureReason
      const checked = inspectDelegationRuntimeEvidence(runtime)
      const safe = safeReason(checked.reason, failureReason, checked)
      return { protocolVersion: DELEGATION_DEFAULTS_PROTOCOL_VERSION, availability: 'unverified', reason: safe.reason, configured: safe.configured, active: safe.active, registrationVerified: false as const, candidates: [] }
    } catch { throw unavailable() }
  }
}
