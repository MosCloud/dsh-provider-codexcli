/** Owner-only defaults for new dedicated tasks. Shared settings remain a separate authority. */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { CatalogSnapshotRow } from './catalog.ts'
import { change, invalidReason, type Defaults, type DefaultsStore, type Selection } from './delegation-selection.ts'

const service = 'codexCliDelegationSettings'
interface Invocation {
  service: string
  request: { namespace: string; method: string; args?: unknown }
  peer: { id: string; principal: { kind: string }; signal?: AbortSignal }
  signal?: AbortSignal
}
interface Prepared {
  context: string
  candidates: readonly CatalogSnapshotRow[]
  saved: Defaults
  check(): void
  resolve(target: Selection, signal?: AbortSignal): Promise<unknown>
}

export function authorizeOwner(context: Context, service: string, method: string, signal?: AbortSignal) {
  const ctx = context as unknown as { invocation?: Invocation }
  const call = ctx.invocation
  const peer = call?.peer
  const id = peer?.id
  const guard = () => {
    if (!call || call !== ctx.invocation || call.service !== service || call.request?.namespace !== service
      || call.request.method !== method || !peer || call.peer !== peer || peer.principal?.kind !== 'owner'
      || typeof id !== 'string' || !id.trim() || peer.id !== id || signal?.aborted || call.signal?.aborted || peer.signal?.aborted) {
      throw new Error('Codex settings require a current owner invocation.')
    }
  }
  guard()
  return guard
}

export class DelegationSettings extends TypertRemoteService {
  constructor(ctx: Context, private store: DefaultsStore, private prepare: () => Promise<Prepared>) {
    super(ctx, service)
  }

  @Remote
  async read(signal?: AbortSignal) {
    const guard = authorizeOwner(this.ctx, service, 'read', signal)
    const { context, saved, candidates, check, resolve } = await this.prepare()
    const invalid = invalidReason(saved.selection, candidates)
    if (!invalid) await resolve(saved.selection, signal)
    check()
    guard()
    if (this.store.read().revision !== saved.revision) throw new Error('Delegation selection changed; refresh.')
    return { context, ...saved, candidates, invalid, writable: true }
  }

  @Remote
  async save(request: unknown, signal?: AbortSignal) {
    const guard = authorizeOwner(this.ctx, service, 'save', signal)
    const parsed = change.safeParse(request)
    if (!parsed.success) return { status: 'invalid' }
    const { context, revision, selection } = parsed.data
    const state = await this.prepare()
    guard()
    if (state.context !== context) return { status: 'refresh' }
    if (state.saved.revision !== revision) return { status: 'conflict', revision: state.saved.revision }
    const reason = invalidReason(selection, state.candidates)
    if (reason) return { status: 'invalid', reason }
    await state.resolve(selection, signal)
    guard()
    const result = await this.store.commit(revision, selection, () => { state.check(); guard() })
      .catch(() => ({ status: 'reread-required' as const }))
    guard()
    if (result.status !== 'stored') return result
    // A committed file is NOT proof that the live tool consumes it. Read back
    // through the very same resolver and registration as the next activation.
    let applied = false
    try {
      const live = await this.prepare()
      if (live.context === context && isDeepStrictEqual(live.saved, result.value)) {
        await live.resolve(selection, signal)
        live.check()
        applied = isDeepStrictEqual(this.store.read(), result.value)
      }
    } catch { /* committed, but live confirmation failed */ }
    guard()
    return { status: applied ? 'applied' : 'reload-required', revision: result.value.revision }
  }
}
