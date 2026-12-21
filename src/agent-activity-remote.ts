/** Authorized read-only Remote face for plugin-owned agent activity summaries. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-api-remote-access'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { AgentActivityView } from './agent-activity.ts'
import { emptyActivityView, type AgentActivityStore } from './agent-activity-store.ts'

export interface AgentActivityReadRequest {
  readonly sessionId: string
}

export const AGENT_ACTIVITY_SERVICE = 'codexCliAgentActivity'

function awaitCancellable(promise: Promise<void>, signals: readonly (AbortSignal | undefined)[]): Promise<void> {
  return new Promise((resolve, reject) => {
    let done = false
    const cleanup = (): void => { for (const signal of signals) signal?.removeEventListener('abort', onAbort) }
    const onAbort = (): void => {
      if (done) return
      done = true; cleanup()
      const reason = signals.find(signal => signal?.aborted === true)?.reason
      reject(reason instanceof Error ? reason : Object.assign(new Error('codex-cli: activity read aborted'), { name: 'AbortError' }))
    }
    for (const signal of signals) {
      if (signal?.aborted === true) { onAbort(); return }
      signal?.addEventListener('abort', onAbort, { once: true })
    }
    promise.then(() => { if (done) return; done = true; cleanup(); resolve() }, error => { if (done) return; done = true; cleanup(); reject(error) })
  })
}

/** One session-scoped read method; Gateway enforces the session resource grant. */
export class AgentActivityRemote extends TypertRemoteService {
  constructor(
    ctx: Context,
    private readonly store: () => AgentActivityStore | undefined,
  ) {
    super(ctx, AGENT_ACTIVITY_SERVICE)
  }

  @Remote({
    resources: {
      session: (request: AgentActivityReadRequest) => request.sessionId as SessionId,
    },
  })
  async read(request: AgentActivityReadRequest, signal?: AbortSignal): Promise<AgentActivityView> {
    signal?.throwIfAborted()
    if (typeof request?.sessionId !== 'string' || request.sessionId.length === 0) {
      throw new TypeError('codex-cli: activity read requires a sessionId')
    }
    const sessionId = request.sessionId
    const peerSignal = (this.ctx as unknown as { invocation?: { peer?: { signal?: AbortSignal } } }).invocation?.peer?.signal
    peerSignal?.throwIfAborted()
    const store = this.store()
    if (store === undefined) return emptyActivityView()
    const tail = typeof store.captureReadBarrier === 'function' ? store.captureReadBarrier(sessionId) : store.flush()
    await awaitCancellable(tail, [signal, peerSignal])
    signal?.throwIfAborted()
    peerSignal?.throwIfAborted()
    // A replaced/unmounted store is never read through the old reference.
    if (this.store() !== store) return emptyActivityView()
    const ctx = this.ctx as unknown as { invocation?: unknown; get?: (name: string) => unknown }
    if (ctx.invocation !== undefined) {
      // Read through Context.get: this plugin does not declare a remoteAccess
      // inject, and Cordis rejects direct property access on an uninjected ctx.
      const access = ctx.get?.('remoteAccess') as { allows?: (resource: { kind: 'session'; id: SessionId }) => boolean } | undefined
      if (access === undefined || typeof access.allows !== 'function' || access.allows({ kind: 'session', id: sessionId as SessionId }) !== true) {
        throw new RemoteError('remote-access/denied', 'remote access: codexCliAgentActivity/read: access denied (policy-failed)', { action: 'codexCliAgentActivity/read', reason: 'policy-failed' })
      }
    }
    return store.readSession(sessionId)
  }
}
