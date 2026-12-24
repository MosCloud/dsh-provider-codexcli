import type { CodexAppServer } from './appserver.ts'
import type { Session } from '@deepseek-ai/dsh-session'

const THREAD_NAME_SET_TIMEOUT_MS = 2_000
export const SUBAGENT_TITLE_PREFIX = '子任务 · '

interface SessionProjections {
  getProjections(keys: readonly string[]): { values?: unknown }
}

/** Resolve the name DSH currently shows for one built-in ordinary/subagent session. */
export function desiredThreadTitle(
  session: Session,
  projections: SessionProjections | undefined,
): string | undefined {
  const origin = session.header.origin ?? 'ordinary'
  if (origin === 'subagent') {
    const values = projections?.getProjections(['subagent']).values as Record<string, unknown> | undefined
    const child = values?.subagent as
      | { mode: string; label?: string; seq: Parameters<Session['isOwnSeq']>[0] } | null | undefined
    if (child === null || child === undefined || !['one-shot', 'continuable'].includes(child.mode)
      || typeof child.label !== 'string' || !child.label.trim() || !session.isOwnSeq(child.seq)) return undefined
    return SUBAGENT_TITLE_PREFIX + child.label
  }
  if (origin !== 'ordinary') return undefined
  const values = projections?.getProjections(['title']).values as Record<string, unknown> | undefined
  const title = values?.title
  return typeof title === 'string' && title.trim() ? title : undefined
}

interface TitleState {
  threadId?: string
  /** Last name sent for this thread; cleared if that write fails. */
  name?: string
  /** `thread/resume` reported an existing native name; ordinary continuation must not overwrite it. */
  nativeNamed?: boolean
  /** Latest DSH title seen while a turn was in flight or before a binding existed. */
  pendingTitle?: string
  tail?: Promise<void>
}

/** One-way, in-memory naming of the committed Codex thread on the existing connection. */
export class ThreadTitleSync {
  private readonly states = new Map<string, TitleState>()
  private readonly busy = new Set<string>()

  constructor(
    private readonly currentServer: () => CodexAppServer | undefined,
    private readonly logger?: { debug?: (message: string) => void },
    private readonly committedThread?: (sessionId: string) => string | undefined,
  ) {}

  /** Suppress event writes while a turn may still replace the bound thread. */
  beginTurn(sessionId: string): void { this.busy.add(sessionId) }
  endTurn(sessionId: string): void {
    this.busy.delete(sessionId)
    const state = this.states.get(sessionId)
    if (state !== undefined && state.threadId === undefined) this.states.delete(sessionId)
  }

  /** Session disposal clears only transient state; same-thread naming dedup survives unload. */
  forget(sessionId: string): void {
    const state = this.states.get(sessionId)
    if (state !== undefined) state.pendingTitle = undefined
    this.busy.delete(sessionId)
  }

  /** The adapter evicted this binding; drop its naming state with the thread. */
  evict(sessionId: string): void {
    this.states.delete(sessionId)
    this.busy.delete(sessionId)
  }

  /** A DSH `session/title` event for an ordinary main session. */
  observeTitle(sessionId: string, title: string, userExplicit = false): void {
    if (!title.trim()) return
    let state = this.states.get(sessionId)
    if (state === undefined && userExplicit && this.committedThread !== undefined && !this.busy.has(sessionId)) {
      const threadId = this.committedThread(sessionId)
      if (threadId !== undefined && this.currentServer() !== undefined) {
        state = { threadId }
        this.states.set(sessionId, state)
      }
    }
    if (state === undefined && !this.busy.has(sessionId)) return
    if (state === undefined) {
      this.states.set(sessionId, { pendingTitle: title })
      return
    }
    state.pendingTitle = title
    if (state.threadId === undefined || this.busy.has(sessionId)) return
    state.pendingTitle = undefined
    state.nativeNamed = false
    this.send(state, title)
  }

  /** `thread/resume` tells us whether the thread is empty (`false`) or already named (`true`/absent). */
  observeResume(sessionId: string, threadId: string, named: boolean | undefined): void {
    const state = this.stateFor(sessionId)
    if (state.threadId === threadId) {
      state.nativeNamed = named !== false
      return
    }
    state.threadId = threadId
    state.name = undefined
    state.tail = undefined
    state.nativeNamed = named !== false
  }

  /** Called after a durable binding commit; `title` is the current DSH name at commit time. */
  commit(sessionId: string, threadId: string, title: string | undefined): void {
    this.busy.delete(sessionId)
    const state = this.stateFor(sessionId)
    if (state.threadId !== threadId) {
      state.threadId = threadId
      state.name = undefined
      state.tail = undefined
      state.nativeNamed = undefined
    }
    const pending = state.pendingTitle
    state.pendingTitle = undefined
    if (pending !== undefined) state.nativeNamed = false
    const desired = pending ?? title
    if (desired === undefined || !desired.trim()) return
    if (state.nativeNamed === true) return
    this.send(state, desired)
  }

  private send(state: TitleState, name: string): void {
    if (state.name === name) return
    const server = this.currentServer()
    if (server === undefined) return
    const threadId = state.threadId
    if (threadId === undefined) return
    state.name = name
    const tail = state.tail ?? Promise.resolve()
    state.tail = tail.then(() => server.request(
      'thread/name/set',
      { threadId, name },
      undefined,
      THREAD_NAME_SET_TIMEOUT_MS,
    )).then(() => {}, (error: unknown) => {
      if (state.name === name) state.name = undefined
      this.logger?.debug?.(`codex-cli: thread naming did not complete: ${error instanceof Error ? error.message : String(error)}`)
    })
  }

  private stateFor(sessionId: string): TitleState {
    let state = this.states.get(sessionId)
    if (state === undefined) {
      state = {}
      this.states.set(sessionId, state)
    }
    return state
  }
}
