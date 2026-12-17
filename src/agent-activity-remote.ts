/** Authorized read-only Remote face for plugin-owned agent activity summaries. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { AgentActivityView } from './agent-activity.ts'
import { emptyActivityView, type AgentActivityStore } from './agent-activity-store.ts'

export interface AgentActivityReadRequest {
  readonly sessionId: string
}

export const AGENT_ACTIVITY_SERVICE = 'codexCliAgentActivity'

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
    const store = this.store()
    if (store === undefined) return emptyActivityView()
    await store.flush()
    return store.readSession(request.sessionId)
  }
}
