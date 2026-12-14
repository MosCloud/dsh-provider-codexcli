/**
 * Tool-free chat adapter over a persistent codex thread.
 *
 * One route, no `dynamicTools`: codex's own tools stay unreachable because the
 * thread runs with `sandbox: read-only` and nothing declares a client tool, so
 * the model can only answer. That keeps this route clear of code mode, name
 * mapping, reverse tool calls and the pause/resume machinery, which is why it
 * can ship first.
 *
 * @module dsh-provider-codexcli/adapter
 */

import {
  EMPTY_RESPONSE_CODE, LlmAdapter, LlmError, resolveRetryPolicy,
} from '@deepseek-ai/dsh-llm'
import type {
  FinishReason, GenerateOptions, LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo,
  RequestMessage, StreamChunk, TokenUsage,
} from '@deepseek-ai/dsh-llm'
import type { ResolvedRetryPolicy } from '@deepseek-ai/dsh-llm'
import type { CodexAppServer } from './appserver.ts'
import { rpcMessage } from './appserver.ts'

/** Render a codex error payload as one line. */
function describe(payload: unknown): string {
  if (typeof payload === 'string') return payload
  try {
    const detail = JSON.stringify(payload)
    return detail.length > 300 ? `${detail.slice(0, 300)}…` : detail
  } catch {
    return String(payload)
  }
}
import type { ModelCatalog } from './catalog.ts'

/** Route settings this adapter needs. */
export interface RouteProfile {
  readonly provider: string
  readonly displayName: string
  readonly serviceTier: string
}

/**
 * Live route facts, read per operation.
 *
 * Each member is a getter rather than a captured value: the settings service
 * updates the plugin's volatile config references in place when a patch lands,
 * without re-running `apply`. Reading through `Volatile#get()` on every call is
 * what makes a saved settings change take effect immediately instead of on the
 * next reload.
 */
export interface RouteRuntime {
  /** Thread working directory. */
  readonly cwd: () => string
  /** Idle window after which a thread is dropped from the pool. */
  readonly idleRecycleMs: () => number
  /** Upper bound on pooled threads. */
  readonly maxThreads: () => number
  /** Model ids to advertise; empty advertises every visible model. */
  readonly enabledModels: () => readonly string[]
  /**
   * Where the threads this route starts should sit in the Codex app.
   *
   * A thread started here is a thread like any other, so the app lists it next to the
   * reader's own work. An empty name leaves that alone; a name puts every thread this
   * route creates into one named group, which keeps the app's main list for the reader.
   * Omitting it files nothing, which is what a caller that predates the option gets.
   */
  readonly threadSection?: () => string
  /**
   * Called after a turn changes a binding.
   *
   * The caller persists them; this class does not know about files. Omitting it simply
   * means the bindings live as long as the process.
   */
  readonly onBindingChanged?: () => void
  /**
   * Resolves once restored bindings have been adopted.
   *
   * Loading is asynchronous, and a turn that arrives first would otherwise start a new
   * thread before the record it should have resumed was in place. Awaiting it here keeps
   * that ordering in one place instead of hoping the first turn is slow.
   */
  readonly bindingsReady?: () => Promise<void>
  /**
   * The file-sandbox mode the reader chose for this session.
   *
   * The harness owns the choice — its own tools already obey it — so this route passes it
   * to the CLI instead of deciding for itself. `undefined` keeps the old answer, which is
   * read-only: a session the harness cannot describe gets the narrowest surface.
   */
  /**
   * Where this session may work, and how much it may touch.
   *
   * Both answers come from one place in the harness: its file policy knows the mode and the
   * session's own directory — the very root its own tools treat as the workspace. Reading
   * them here is what makes the reader's choice mean the same thing on this route; without
   * it the CLI fell back to the process directory and every conversation was pinned to the
   * harness's own profile folder.
   */
  readonly sessionSurface?: (sessionId: string | undefined) => {
    readonly mode: 'read-only' | 'workspace-write' | 'danger-full-access'
    readonly cwd: string
  } | undefined
  /**
   * The child to talk to, started if it is not running.
   *
   * The route owns the process, and the plugin can be told to restart it (a changed
   * binary), so a request has to be able to bring it back rather than fail with
   * "not running" until the plugin is reloaded.
   */
  readonly ensureServer: () => Promise<CodexAppServer>
  /**
   * Why the child was stopped on purpose, if it just was.
   *
   * A turn that dies because the executable was swapped has to say so: a bare
   * `TRANSPORT` on a turn the reader started before the save reads as a random
   * failure of their own request.
   */
  readonly serverStopNotice?: () => string | undefined
}

/** Per-session thread binding. */
interface ThreadState {
  threadId: string
  /** How many user messages of the running history this thread has seen. */
  sentUserMessages: number
  /**
   * True until a turn has actually started on this thread.
   *
   * A thread that has never accepted a turn has no history of its own, so the only
   * correct payload is the whole transcript. Without this flag a rejected first turn
   * left the count at zero, and the retry took the append path — sending the user
   * texts alone and dropping every earlier answer.
   */
  awaitingFirstTurn: boolean
  lastTurnId: string | undefined
  lastUsed: number
  /**
   * The directory this thread was started in.
   *
   * `thread/start.sandbox` fixes the writable root when the thread is created; a later
   * `turn/start.cwd` moves where the model thinks it is but not what the sandbox allows.
   * Keeping the value lets a binding be compared against the session's current directory,
   * so a thread whose root moved is replaced instead of answering in the wrong tree.
   */
  cwd: string
  /** The file policy this thread was started under. Fixed for the thread's life. */
  mode: 'read-only' | 'workspace-write' | 'danger-full-access'
  /**
   * True when this binding was read from disk rather than built in this process.
   *
   * Its counters describe what a *previous* process believed the thread held, so the
   * first turn on it checks them against the CLI before deciding what to send.
   */
  restored?: boolean
}

/** Concatenate the text blocks of one message. */
function textOf(message: RequestMessage): string {
  const parts: string[] = []
  for (const block of message.content) {
    if (block.type === 'text') parts.push(block.text)
  }
  return parts.join('\n')
}

/**
 * Why this request has nothing to send.
 *
 * The old placeholder was a lone ".", which asked the model a question nobody
 * wrote and hid the reason: an attachment-only message looked like a normal turn.
 * Naming the cause is the only version the reader can act on.
 * @param options - the request being refused.
 */
function emptyTurn(options: GenerateOptions): LlmError {
  const users = options.messages.filter(message => message.role === 'user')
  if (users.length === 0) {
    return new LlmError('codex-cli: the request carries no user message', 'INVALID_REQUEST')
  }
  const kinds = [...new Set(users.flatMap(message => message.content.map(block => block.type)))]
    .filter(kind => kind !== 'text')
  return new LlmError(
    `codex-cli: this route sends text only; the request carries ${kinds.join(', ') || 'no content'}`,
    'INVALID_REQUEST',
  )
}


/** Fold every leading system message plus `options.system` into one prompt. */
function foldSystem(options: GenerateOptions): string {
  const parts: string[] = []
  if (typeof options.system === 'string' && options.system.length > 0) parts.push(options.system)
  for (const message of options.messages) {
    if (message.role !== 'system') break
    const text = textOf(message)
    if (text.length > 0) parts.push(text)
  }
  return parts.join('\n\n')
}

/** Flatten a whole history into one transcript for the stateless fallback. */
function flatten(options: GenerateOptions): string {
  const lines: string[] = []
  for (const message of options.messages) {
    if (message.role === 'system') continue
    const text = textOf(message)
    if (text.length === 0) continue
    lines.push(`${message.role === 'assistant' ? 'Assistant' : 'User'}: ${text}`)
  }
  return lines.join('\n\n')
}

/**
 * Map codex usage onto the harness vocabulary.
 *
 * The mapping is deliberately exhaustive: dropping any one of the four rules
 * below makes DSH either discard the whole turn's usage or record a wildly
 * inflated input count, both without an error.
 *
 * @param raw - the `tokenUsage.last` payload.
 * @param warn - sink for anomalies that must stay visible without failing the turn.
 */
function mapUsage(
  raw: { inputTokens?: unknown; outputTokens?: unknown; cachedInputTokens?: unknown; totalTokens?: unknown },
  warn?: (message: string) => void,
): TokenUsage | undefined {
  const input = raw.inputTokens
  const output = raw.outputTokens
  if (typeof input !== 'number' || typeof output !== 'number') return undefined
  const cached = typeof raw.cachedInputTokens === 'number' ? raw.cachedInputTokens : 0
  const total = typeof raw.totalTokens === 'number' ? raw.totalTokens : input + output
  // A negative remainder means codex changed its accounting semantics.
  if (input - cached < 0) {
    warn?.(`codex-cli: cachedInputTokens (${cached}) exceeds inputTokens (${input}); accounting changed upstream`)
  }
  // The meter tolerates a total that is larger than its parts but rejects one
  // that is smaller, so surface the case instead of letting it vanish.
  if (total < input + output) {
    warn?.(`codex-cli: totalTokens (${total}) is below input+output (${input + output}); the meter may reject this sample`)
  }
  return {
    // Counts are disjoint: `inputTokens` is uncached input only. Codex folds
    // cache hits into its prompt count, so they must be subtracted here or the
    // meter rejects the whole turn.
    inputTokens: Math.max(0, input - cached),
    outputTokens: output,
    totalTokens: total,
    ...cached > 0 ? { cacheReadTokens: cached } : {},
    // `cacheWriteTokens` is never reported: codex has no such counter, and
    // declaring it would let the meter's exact-total check drop the sample.
  }
}

/** Drive one codex thread as a chat route. */
export class CodexChatAdapter extends LlmAdapter {
  private readonly threads = new Map<string, ThreadState>()

  /**
   * Group ids, keyed by the name in settings.
   *
   * `threadSection/create` is not idempotent, so a name must resolve to one id and stay
   * that way for the life of the child; the cache is what keeps a long session from
   * minting a new group per thread.
   */
  private readonly sections = new Map<string, string>()

  /**
   * Sessions with a turn in flight.
   *
   * Two concurrent streams for one session would both decide "nothing is fresh" and
   * rebuild, so one overlap would orphan two threads and split the answer. Refusing
   * is honest and cheap; queuing would need a fairness policy and an abort path this
   * route does not have.
   */
  private readonly running = new Set<string>()

  constructor(
    private readonly profile: RouteProfile,
    private readonly server: () => CodexAppServer | undefined,
    private readonly catalog: ModelCatalog,
    private readonly runtime: RouteRuntime,
    private readonly idleTimeoutMs = 180_000,
    private readonly logger?: { warn(message: string): void; debug?(message: string): void },
  ) {
    super()
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: this.profile.displayName }
  }

  override providerRetryPolicy(): ResolvedRetryPolicy {
    // Narrowed on purpose: the default set now includes
    // `INVALID_TOOL_ARGUMENTS`, whose retry replays a request against the same
    // thread. Until attempt identity exists, a silent replay would leave the
    // thread holding duplicate turns the session log knows nothing about.
    return resolveRetryPolicy({
      mode: 'normal',
      maxRetries: 2,
      retryableCodes: ['SERVER', 'TIMEOUT', 'TRANSPORT'],
    }, `codex-cli: route "${this.profile.provider}" retryPolicy`)
  }

  /**
   * Advertise exactly the models this route serves.
   *
   * A switched-off model is absent here rather than listed as unavailable: the
   * configuration surface keeps its own record of what the CLI offers, so it
   * never depends on this catalogue to rediscover them.
   */
  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    // Serving an empty snapshot would make the whole provider disappear from a
    // selector, so the first call waits (bounded) for the catalogue instead.
    await this.catalog.ensureFilled()
    const enabled = this.runtime.enabledModels()
    const restricted = enabled.length > 0 ? new Set(enabled) : undefined
    const served = this.catalog.current()
      .filter(entry => restricted === undefined || restricted.has(entry.info.id))
      .map(entry => ({ ...entry.info, provider }))
    if (served.length > 0) return served
    // Nothing served means one of two very different things, and they must not answer the
    // same way. If the CLI has reported nothing at all, the route cannot work: standing in
    // with the ids the settings name would keep the selector green while every turn fails,
    // which is worse than disappearing. Failing here is what lets the settings panel say
    // "not answering" instead of claiming a working route.
    if (this.catalog.current().length === 0) {
      throw new LlmError('codex-cli: the CLI has not reported any models', 'SERVER')
    }
    // The CLI is healthy; the reader simply switched every model off, and "none ticked"
    // means "all available". A zero-model group is dropped by the catalogue builder, so the
    // ids the settings name stand in — they route, and an unknown capacity is advisory
    // rather than a refusal (see `resolveModel`).
    return [...restricted ?? []].map(id => ({ provider, id, name: id }))
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const resolved = this.catalog.resolve(provider, model)
    if (resolved !== undefined) return Promise.resolve(resolved)
    // An unknown id still routes: catalog membership is advisory, not
    // validation. Capacity is simply unknown.
    return Promise.resolve({ provider, id: model, name: model })
  }

  /**
   * Refuse a model this route has switched off.
   *
   * The catalogue no longer lists it, but a session may still hold it from
   * before the setting changed, so the request fails with a reason the reader
   * can act on instead of reaching the CLI.
   */
  private assertModelEnabled(model: string): void {
    const enabled = this.runtime.enabledModels()
    if (enabled.length === 0 || enabled.includes(model)) return
    throw new LlmError(
      `codex-cli: model "${model}" is switched off for this route; enable it in Settings → Codex CLI.`,
      'MODEL_UNSUPPORTED',
    )
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.assertModelEnabled(options.model)
    const server = await this.runtime.ensureServer()
    const sessionId = options.sessionId
    if (sessionId !== undefined) {
      if (this.running.has(sessionId)) {
        throw new LlmError(
          'codex-cli: a turn is already running for this session; wait for it to finish or abort it',
          'INVALID_REQUEST',
        )
      }
      this.running.add(sessionId)
    }
    try {
      yield* this.runTurn(server, options)
    } finally {
      if (sessionId !== undefined) this.running.delete(sessionId)
    }
  }

  /** The body of one turn, guarded by the per-session lock in `stream`. */
  private async * runTurn(server: CodexAppServer, options: GenerateOptions): AsyncIterable<StreamChunk> {
    const signal = options.signal
    signal?.throwIfAborted()

    // A request with nothing to say must not leave a thread behind, and must not resume
    // one either: the check belongs before any binding work, not inside the payload
    // builder where a resumed thread would already exist.
    if (flatten(options).length === 0) throw emptyTurn(options)
    // The binding comes first: which thread this turn runs on decides how much of the
    // transcript the turn has to carry. Deciding the payload first and patching it
    // afterwards is how a session ends up appending an increment to a thread that has
    // no history.
    const state = await this.bindThread(server, options, signal)
    const pending = this.turnText(options, state)
    const staleThreadId = pending.rebuild ? state?.threadId : undefined
    const threadId = pending.rebuild || state?.threadId === undefined
      ? await this.openThread(server, options, signal)
      : state.threadId
    let text = ''
    let usage: TokenUsage | undefined
    let terminal: FinishReason | undefined
    let failure: unknown

    const queue: string[] = []
    let wake: (() => void) | undefined
    let lastActivity = Date.now()
    /**
     * The turn this subscription follows, assigned once and never reassigned. An empty
     * sentinel used to do double duty here — both "which turn" and "is it over" — and
     * clearing it to answer the second question silently disabled the first: every frame
     * matched afterwards.
     */
    let activeTurnId: string | undefined
    /**
     * Set once this turn's outcome is decided. Everything that can arrive afterwards — a
     * second completion, a late delta, a final usage frame — must leave the answer as the
     * reader already has it.
     */
    let done = false
    /**
     * Frames that arrived before `turn/start` answered. The transport parses a whole
     * chunk synchronously and hands notifications to whoever is listening at that
     * instant, so a turn that answers quickly can deliver its first delta — or its
     * completion — before the response resolves. Subscribing afterwards lost those
     * frames outright and the turn then waited out the idle budget: a fast failure,
     * an interrupt, or any reply that lands in the same write looked like a hang.
     */
    const early: Array<[string, Record<string, unknown>]> = []
    /**
     * Whether a notification belongs to this turn. Frames with no thread at all are the
     * child's own broadcasts (`account/rateLimits/updated`, `fs/changed`, `configWarning`,
     * `skills/changed`): they say nothing about this turn and must not keep its watchdog
     * alive. The only thread-less frame that matters is the child closing.
     */
    const belongsToTurn = (method: string, params: Record<string, unknown>): boolean => {
      if (method === 'transport/closed') return true
      const thread = params['threadId']
      if (typeof thread !== 'string' || thread !== threadId) return false
      const turn = params['turnId']
      if (typeof turn === 'string') return activeTurnId === undefined || turn === activeTurnId
      // `turn/completed` carries its id on the turn object, not at the top level.
      if (method === 'turn/completed') {
        const completed = params['turn'] as { id?: unknown } | undefined
        return activeTurnId === undefined || completed?.id === activeTurnId
      }
      return false
    }
    const dispatch = (method: string, params: Record<string, unknown>): void => {
      if (!belongsToTurn(method, params)) return
      switch (method) {
        case 'item/agentMessage/delta': {
          // One agentMessage item per chat turn is what this route has only ever seen, so
          // every delta belongs to the same block. If a turn ever carries more than one,
          // they would run together here; `item/completed` carries the whole text and is
          // the place to replace the accumulation rather than append to it.
          if (done) return
          const delta = params['delta']
          if (typeof delta === 'string' && delta.length > 0) {
            queue.push(delta)
            wake?.()
          }
          return
        }
        case 'thread/tokenUsage/updated': {
          if (done) return
          const tokenUsage = params['tokenUsage'] as { last?: Record<string, unknown> } | undefined
          const last = tokenUsage?.last
          if (last !== undefined) usage = mapUsage(last, message => this.logger?.warn(message)) ?? usage
          return
        }
        case 'turn/completed': {
          if (done) return
          const completed = params['turn'] as { id?: unknown; status?: unknown; error?: unknown } | undefined
          // `TurnCompletedNotification` requires `turn.id`, so a completion without one is
          // not ours to act on. Accepting it was the old fail-open: the per-session lock
          // made it look harmless, but a late completion from an interrupted turn would end
          // the turn that replaced it and truncate the answer.
          if (activeTurnId === undefined || completed?.id !== activeTurnId) return
          done = true
          const status = completed?.status
          if (status === 'completed') terminal = { kind: 'stop' }
          else if (status === 'interrupted') {
            terminal = {
              kind: 'aborted',
              failure: { message: 'codex-cli: turn interrupted', code: 'ABORTED' },
            }
          } else {
            const detail = completed?.error === undefined ? '' : `: ${JSON.stringify(completed.error)}`
            terminal = {
              kind: 'error',
              failure: { message: `codex-cli: turn ${String(status)}${detail}`, code: 'SERVER' },
            }
          }
          wake?.()
          return
        }
        case 'transport/closed': {
          // The child is gone: end the turn now instead of waiting out the idle
          // budget for notifications that can never arrive.
          const reason = params['reason']
          failure ??= { message: typeof reason === 'string' ? reason : 'the app-server closed' }
          wake?.()
          return
        }
        case 'error': {
          // Codex emits these in band while it retries upstream
          // (`willRetry: true`, "Reconnecting… n/5"). Only `turn/completed`
          // decides the outcome; treating an intermediate frame as fatal would
          // fail turns that go on to succeed.
          const retrying = params['willRetry'] === true
          if (!retrying) {
            failure ??= params
            wake?.()
          }
          return
        }
        default:
      }
    }
    /** Set when an interrupt has already been sent, so it is never sent twice. */
    let interrupted = false
    const interrupt = (): void => {
      if (interrupted || activeTurnId === undefined || done) return
      interrupted = true
      void server.request('turn/interrupt', { threadId, turnId: activeTurnId }, undefined)
        .catch(() => { /* the turn may already be gone */ })
    }
    const onAbort = (): void => {
      interrupt()
      wake?.()
    }

    let unsubscribe: (() => void) | undefined
    let turnId: string | undefined
    // Everything from the subscription to the last chunk runs inside this try. The
    // subscription used to be attached before it, so a rejected `turn/start`, an aborted
    // signal, a malformed response or a throw in the bookkeeping below left a listener
    // behind for the life of the child — and its closure kept pushing into a turn nobody
    // was reading any more.
    try {
      // Subscribe before the request, not after it: the answer and the first notification
      // can share one write, and whatever arrives while the turn id is still unknown is
      // buffered rather than dropped.
      unsubscribe = server.onNotification((method, params) => {
        if (!belongsToTurn(method, params)) return
        // Only this turn's traffic counts as activity. One child serves every session, and
        // the child also broadcasts frames with no thread at all; either would otherwise
        // keep a silent turn's watchdog fed forever — a hang that never times out.
        lastActivity = Date.now()
        if (activeTurnId === undefined) {
          early.push([method, params])
          return
        }
        dispatch(method, params)
      })
      turnId = await this.startTurn(server, threadId, pending.text, options, signal)
      activeTurnId = turnId
      signal?.addEventListener('abort', onAbort, { once: true })
      // Replay in arrival order, now that the id is known: anything buffered was filtered by
      // thread (and, where the frame carried one, by turn) on the way in.
      for (const [method, params] of early.splice(0)) dispatch(method, params)
    // Only a turn that really started consumes the message: a rejected request used
    // to advance the count, leaving the replayed attempt with nothing to say.

      // Only a turn that really started consumes the message: a rejected request used
      // to advance the count, leaving the replayed attempt with nothing to say.
      if (options.sessionId !== undefined) {
        // Read through the map, never the captured object: a rebuild replaces the
        // entry, and writing to the old one would leave the live thread unaware that
        // its first turn had started and that it had seen this message.
        const current = this.threads.get(options.sessionId)
        if (current !== undefined) {
          if (pending.consumed !== undefined) current.sentUserMessages = pending.consumed
          current.awaitingFirstTurn = false
          current.lastTurnId = turnId
          current.lastUsed = Date.now()
          this.runtime.onBindingChanged?.()
        }
      }
      if (staleThreadId !== undefined && staleThreadId !== threadId && server.running) {
        // Deleted only now: the replacement has both started and accepted a turn, so
        // nothing before this point can leave the session without a thread. Bookkeeping
        // goes first (inside `openThread`), the rollout last, and the delete is best
        // effort — a failure only leaves a file under `~/.codex/sessions`.
        void server.request('thread/delete', { threadId: staleThreadId })
          .catch(() => { /* already gone, or deletion is unsupported */ })
      }

      // Inside the try on purpose: a consumer can walk away at the very first chunk, and
      // the cleanup below is what stops a turn nobody will read.
      yield { type: 'block-start', index: 0, blockType: 'text' }
      while (true) {
        while (queue.length > 0) {
          const delta = queue.shift()
          if (delta === undefined) break
          text += delta
          yield { type: 'text-delta', index: 0, text: delta }
        }
        if (terminal !== undefined) break
        // A non-retrying `error` frame is the end of the turn: waiting for a
        // `turn/completed` that never comes hung the request forever, because the
        // idle timeout below deliberately ignores a recorded failure.
        if (failure !== undefined) break
        if (signal?.aborted === true && done) break
        // Bounded wait: a child that goes quiet must not hang the step forever.
        await new Promise<void>((resolve) => {
          // Never wait past the idle deadline: a short timeout must be noticed
          // promptly, and the five-second cap only bounds how often we re-check.
          const timer = setTimeout(() => { wake = undefined; resolve() }, Math.min(5_000, this.idleTimeoutMs))
          wake = () => { clearTimeout(timer); wake = undefined; resolve() }
        })
        if (terminal === undefined && failure === undefined
          && Date.now() - lastActivity > this.idleTimeoutMs) {
          // The same notice as the failure path: to the reader, "the child went quiet"
          // and "the child reported an error" are the same event.
          const notice = this.runtime.serverStopNotice?.()
          throw new LlmError(
            `codex-cli: no activity for ${Math.round(this.idleTimeoutMs / 1000)}s while a turn was open`
            + `${notice === undefined ? '' : ` (${notice})`}`,
            'TIMEOUT',
          )
        }
      }
      // A recorded non-retrying error with no terminal frame still ends the
      // step: the child went quiet instead of finishing the turn.
      if (failure !== undefined && terminal === undefined) {
        const notice = this.runtime.serverStopNotice?.()
        throw new LlmError(
          `codex-cli: ${describe(failure)}${notice === undefined ? '' : ` (${notice})`}`,
          'TRANSPORT',
        )
      }
    } finally {
      unsubscribe?.()
      signal?.removeEventListener('abort', onAbort)
      if (!done) {
        // The consumer walked away, the signal fired, or the request never started:
        // nobody will read this turn, so it is stopped instead of running to completion
        // and billing for output no one sees.
        interrupt()
      }
    }

    if (text.length === 0) {
      // A turn that reported an error says so; replacing that with "no text" hid every
      // failure that produced no output — the reader saw a degenerate completion while
      // the CLI had already named the reason.
      // Both endings name a reason. An interrupt before the first delta is the commonest
      // of all, and it was reported as "no text" — the same lie as the error case, only
      // with the reader's own Ctrl-C behind it.
      if (terminal?.kind === 'error' || terminal?.kind === 'aborted') {
        const code = terminal.failure.code === 'ABORTED' ? 'ABORTED' : 'SERVER'
        throw new LlmError(terminal.failure.message, code)
      }
      // Otherwise a completed turn with no text is a degenerate completion, not an empty
      // assistant message.
      throw new LlmError('codex-cli: turn completed without assistant text', EMPTY_RESPONSE_CODE)
    }

    yield {
      type: 'block-end',
      index: 0,
      block: {
        type: 'text',
        text,
      },
    }
    if (usage !== undefined) yield { type: 'usage', usage }

    const reason: FinishReason = signal?.aborted === true && terminal?.kind !== 'stop'
      ? { kind: 'aborted', failure: { message: 'codex-cli: request aborted', code: 'ABORTED' } }
      : terminal ?? { kind: 'stop' }
    yield {
      type: 'finish',
      reason,
      replayState: { response: { threadId, turnId } },
    }
  }

  /** The bound thread for this request, or `undefined` when it must be stateless. */
  private stateOf(options: GenerateOptions): ThreadState | undefined {
    this.recycle()
    const sessionId = options.sessionId
    if (sessionId === undefined) return undefined
    return this.threads.get(sessionId)
  }

  /** Create the thread, folding every leading system message into the base prompt. */
  private async openThread(
    server: CodexAppServer,
    options: GenerateOptions,
    signal: AbortSignal | undefined,
  ): Promise<string> {
    const base = foldSystem(options)
    const surface = this.runtime.sessionSurface?.(options.sessionId)
    const started = server.request<{ thread?: { id?: unknown } }>('thread/start', {
      model: options.model,
      cwd: surface?.cwd ?? this.runtime.cwd(),
      ephemeral: options.sessionId === undefined,
      // No client tool is declared: this route deliberately cannot call tools.
      // The file mode is the reader's choice, made in the harness and already enforced on
      // its own tools; this route reads it rather than deciding for itself.
      sandbox: surface?.mode ?? 'read-only',
      approvalPolicy: 'never',
      serviceTier: this.profile.serviceTier,
      ...base.length === 0 ? {} : { baseInstructions: base },
    }, signal)
    const result = await this.withDeadline(started, 'thread/start', this.rpcDeadlineMs(60_000))
    this.ensureAlive(server)
    const threadId = result.thread?.id
    if (typeof threadId !== 'string' || threadId.length === 0) {
      throw new LlmError('codex-cli: thread/start returned no thread id', 'MALFORMED_RESPONSE')
    }
    const sessionId = options.sessionId
    if (sessionId !== undefined) {
      this.threads.set(sessionId, {
        threadId,
        // A thread that was just started has no history, so nothing has been sent
        // into it. Carrying a count over from a recycled entry would make every
        // earlier message look already-sent.
        sentUserMessages: 0,
        awaitingFirstTurn: true,
        lastTurnId: undefined,
        lastUsed: Date.now(),
        cwd: surface?.cwd ?? this.runtime.cwd(),
        mode: surface?.mode ?? 'read-only',
      })
    }
    // Filing is awaited so that a caller which inspects the CLI's store right after this
    // returns sees the finished state; it cannot fail the turn, because `fileThread`
    // swallows its own errors.
    await this.fileThread(server, threadId)
    return threadId
  }

  /**
   * Put a freshly started thread where the settings say it belongs.
   *
   * Two ways to keep this route's threads out of the reader's way, and they compose: a
   * named group collects them, and archiving hides them from the main list altogether.
   * Both are best-effort — a failure is logged and forgotten, because the turn that
   * needed this thread does not depend on where the app files it.
   * @param server - the child the thread lives in.
   * @param threadId - the thread to file.
   */
  private async fileThread(server: CodexAppServer, threadId: string): Promise<void> {
    const section = (this.runtime.threadSection?.() ?? '').trim()
    if (section.length === 0) return
    try {
      if (section.length > 0) {
        const sectionId = await this.sectionId(server, section)
        if (sectionId !== undefined) {
          await server.request('thread/section/move', { threadId, sectionId })
        }
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.logger?.debug?.(`codex-cli: could not file thread ${threadId}: ${detail}`)
    }
  }

  /**
   * The id of a group with this name, creating it only when it is missing.
   *
   * `threadSection/create` is not idempotent — asking twice for the same name makes two
   * groups with the same name — so the list is the authority and a create only follows a
   * miss. The answer is cached per name for the life of the child.
   * @param server - the child to ask.
   * @param name - the group name from settings.
   */
  private async sectionId(server: CodexAppServer, name: string): Promise<string | undefined> {
    const cached = this.sections.get(name)
    if (cached !== undefined) return cached
    const listed = await server.request<{ data?: readonly { id?: unknown; name?: unknown }[] }>(
      'threadSection/list', {},
    )
    const existing = (listed?.data ?? []).find(entry => entry.name === name)?.id
    const id = typeof existing === 'string'
      ? existing
      : (await server.request<{ section?: { id?: unknown } }>('threadSection/create', { name }))?.section?.id
    if (typeof id !== 'string' || id.length === 0) return undefined
    this.sections.set(name, id)
    return id
  }

  /**
   * Refuse to continue on a child that is gone.
   *
   * The two RPCs a turn waits on can outlive the child: a reload or a crash between the
   * request and its reply would otherwise be followed by writing a thread into the map,
   * or by deleting a thread over a transport that no longer exists.
   * @param server - the child this turn was started on.
   */
  private ensureAlive(server: CodexAppServer): void {
    if (server.running) return
    const notice = this.runtime.serverStopNotice?.()
    throw new LlmError(
      `codex-cli: the app-server was stopped${notice === undefined ? '' : ` (${notice})`}`,
      'TRANSPORT',
    )
  }

  /**
   * What this turn should send, and how much of the history it consumes.
   *
   * Three cases, because a thread that mirrors the session has to answer all of them:
   *  - a thread that has not accepted a turn yet (new, or just rebuilt) gets the whole
   *    transcript — it has no history of its own to append to;
   *  - a thread that is behind the session by exactly the new messages gets those
   *    messages appended;
   *  - a thread whose history no longer matches the session (a retry, a regenerate, an
   *    edited message, a compaction) is thrown away by the caller and rebuilt from the
   *    transcript, because replaying into it would add a turn the session log does not
   *    have and keep answering inside turns that no longer exist.
   * A request with nothing to send is refused with `INVALID_REQUEST` rather than being
   * papered over: this used to send a lone ".", which asked the model a question
   * nobody had written. `consumed` is applied by the caller, and only after
   * `turn/start` has actually accepted the turn.
   */
  private turnText(
    options: GenerateOptions,
    state: ThreadState | undefined,
  ): { rebuild: boolean; text: string; consumed: number | undefined } {
    if (state === undefined) {
      // A thread that does not exist yet has no history, so the transcript goes in
      // one turn. There is nothing to commit: `sentUserMessages` starts at zero and
      // the next turn slices from scratch.
      const text = flatten(options)
      if (text.length === 0) throw emptyTurn(options)
      // The transcript carries the whole history, so every user message is now in
      // the thread. Recording anything less makes the next call look like fresh text
      // and append a second copy of the last question.
      return {
        rebuild: false,
        text,
        consumed: options.messages.filter(message => message.role === 'user').length,
      }
    }
    const users = options.messages.filter(message => message.role === 'user')
    if (state.awaitingFirstTurn) {
      // Nothing has been accepted on this thread yet, so nothing can be "already
      // sent": the transcript is the only payload that carries the conversation.
      const text = flatten(options)
      if (text.length === 0) throw emptyTurn(options)
      return { rebuild: false, text, consumed: users.length }
    }
    const fresh = users
      .slice(state.sentUserMessages)
      .map(textOf)
      .filter(text => text.length > 0)
    if (fresh.length > 0) {
      // Assign rather than raise: after a compaction the history can be shorter
      // than the count, and keeping the larger number would make every later turn
      // look like a repeat.
      return { rebuild: false, text: fresh.join('\n\n'), consumed: users.length }
    }
    // Nothing new: the reader asked again (retry, regenerate), or the history moved
    // underneath the thread (edit, compaction). Replaying the same text into the old
    // thread would append a duplicate user turn the session log knows nothing about,
    // and an edited history would keep answering inside turns that no longer exist.
    // A rebuilt thread is the only version whose content matches what the reader sees.
    const text = flatten(options)
    if (text.length === 0) throw emptyTurn(options)
    return { rebuild: true, text, consumed: users.length }
  }

  /**
   * The bindings as plain data, for a caller that wants them to outlive this process.
   *
   * Only the thread id and the two counters are exported: they are what a later process
   * needs to resume the same conversation, and nothing about the conversation itself.
   * @returns one record per bound session.
   */
  exportBindings(): Record<string, { threadId: string; sentUserMessages: number; awaitingFirstTurn: boolean; lastUsed: number; cwd: string; mode: string }> {
    const out: Record<string, { threadId: string; sentUserMessages: number; awaitingFirstTurn: boolean; lastUsed: number; cwd: string; mode: string }> = {}
    for (const [sessionId, state] of this.threads) {
      out[sessionId] = {
        threadId: state.threadId,
        sentUserMessages: state.sentUserMessages,
        awaitingFirstTurn: state.awaitingFirstTurn,
        lastUsed: state.lastUsed,
        cwd: state.cwd,
        mode: state.mode,
      }
    }
    return out
  }

  /**
   * Adopt bindings a previous process wrote down.
   *
   * A restored binding is not trusted about how much history its thread holds — that
   * count was written by another process and the thread may have moved since. The first
   * turn on it therefore verifies the count against the CLI before sending anything.
   * @param record - bindings keyed by session id, as `exportBindings` produced them.
   */
  importBindings(record: Record<string, { threadId?: unknown; sentUserMessages?: unknown; awaitingFirstTurn?: unknown; lastUsed?: unknown; cwd?: unknown; mode?: unknown }>): void {
    for (const [sessionId, raw] of Object.entries(record)) {
      if (typeof raw?.threadId !== 'string' || raw.threadId.length === 0) continue
      if (this.threads.has(sessionId)) continue
      this.threads.set(sessionId, {
        threadId: raw.threadId,
        sentUserMessages: typeof raw.sentUserMessages === 'number' ? raw.sentUserMessages : 0,
        awaitingFirstTurn: raw.awaitingFirstTurn === true,
        lastTurnId: undefined,
        lastUsed: typeof raw.lastUsed === 'number' ? raw.lastUsed : 0,
        // Unknown until the session is bound again; an empty string never equals a real
        // directory, so a restored binding is replaced rather than trusted to sit in a
        // directory it may no longer belong to.
        cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
        // A restored binding does not know its policy either; both are re-derived when the
        // session binds again, and a mismatch replaces the thread.
        mode: 'read-only',
        restored: true,
      })
    }
  }

  /**
   * How many user messages a thread actually holds.
   *
   * Asked only when a restored binding has to be trusted about its counters. `undefined`
   * means the question could not be answered — the caller then leaves the count alone
   * rather than guessing.
   * @param server - the child holding the thread.
   * @param threadId - the thread to count.
   * @param signal - the turn's cancellation.
   */
  private async countUserMessages(
    server: CodexAppServer,
    threadId: string,
    signal: AbortSignal | undefined,
  ): Promise<number | undefined> {
    try {
      let cursor: string | undefined
      let count = 0
      // Paged, and every page asked for in full: the listing defaults to a summary view
      // that omits items, and reading only the first page undercounts. Both mistakes point
      // the same way — a count lower than the thread's real history makes the next turn
      // resend messages the thread already holds, which the reader sees as duplicated
      // history.
      for (let page = 0; page < 50; page += 1) {
        const listed = await this.withDeadline(
          server.request<{
            data?: readonly { items?: readonly { type?: unknown }[] }[]
            nextCursor?: unknown
          }>(
            'thread/turns/list',
            { threadId, itemsView: 'full', limit: 100, ...cursor === undefined ? {} : { cursor } },
            signal,
          ),
          'thread/turns/list',
          this.rpcDeadlineMs(30_000),
        )
        const turns = listed?.data
        if (!Array.isArray(turns)) return undefined
        for (const turn of turns) {
          for (const item of turn?.items ?? []) {
            if (item?.type === 'userMessage') count += 1
          }
        }
        const next = listed?.nextCursor
        if (typeof next !== 'string' || next.length === 0) return count
        cursor = next
      }
      // Ran out of pages without an end marker: the count is incomplete, so it must not be
      // used to overwrite a recorded one.
      return undefined
    } catch {
      return undefined
    }
  }

  /**
   * The thread this turn runs on, resuming an idle binding when there is one.
   *
   * A codex thread lives in the CLI's own store, not in this process, so an idle
   * binding is picked up again instead of replaced — one DSH session stays one
   * conversation in the Codex app, and the prompt prefix stays warm.
   *
   * A failed resume is normal, not an error: the reader may have deleted the thread,
   * or this child may never have seen it. The caller gets a fresh thread in that case,
   * and the old one is deliberately left alone — it is the reader's conversation in
   * the app, not ours to delete.
   * @param server - the child to ask.
   * @param options - the turn, for its session and model.
   * @param signal - the turn's cancellation.
   * @returns the binding to use, or `undefined` for a sessionless turn.
   */
  private async bindThread(
    server: CodexAppServer,
    options: GenerateOptions,
    signal: AbortSignal | undefined,
  ): Promise<ThreadState | undefined> {
    await this.runtime.bindingsReady?.()
    const sessionId = options.sessionId
    const entry = this.stateOf(options)
    if (sessionId === undefined) return undefined
    if (entry === undefined) {
      await this.openThread(server, options, signal)
      return this.threads.get(sessionId)
    }
    // `thread/start` fixes both the writable root and the policy for the thread's whole
    // life; a later turn cannot move them. A session that changed directory (a worktree, a
    // checkout) or tightened its policy therefore has to reattach — and a tightened policy
    // that cannot take effect is the dangerous direction, because the reader believes the
    // model already lost the permission it still holds. Reattaching carries the new values
    // and keeps the thread, so the conversation does not multiply in the Codex app.
    const surface = this.runtime.sessionSurface?.(sessionId)
    const moved = surface !== undefined && (entry.cwd !== surface.cwd || entry.mode !== surface.mode)
    // A binding that has been idle past the recycle window may name a thread this child
    // no longer has loaded — or one the reader deleted in the Codex app. Resuming is the
    // cheap way to find out, and it is what keeps one session on one conversation. Inside
    // the window the thread is still live, so there is nothing to verify.
    const idleMs = Date.now() - entry.lastUsed
    const stale = idleMs >= this.runtime.idleRecycleMs()
    if (!stale && !moved && entry.restored !== true) return entry
    try {
      const resumed = await this.withDeadline(
        server.request<{ thread?: { id?: unknown } }>('thread/resume', {
          threadId: entry.threadId,
          // The history stays in the CLI; nothing here reads it back, and pulling it
          // over would be the same tokens again for no gain.
          excludeTurns: true,
          // Reattaching is the one moment a thread-level setting can be refreshed. Both of
          // these are fixed when a thread starts and cannot be moved by a later turn, so
          // without them a tightened policy would only take effect on a brand-new thread —
          // the dangerous direction, since the reader believes the model already lost the
          // permission it still holds.
          ...surface === undefined ? {} : { cwd: surface.cwd, sandbox: surface.mode },
        }, signal),
        'thread/resume',
        this.rpcDeadlineMs(30_000),
      )
      this.ensureAlive(server)
      const id = resumed?.thread?.id
      if (typeof id === 'string' && id.length > 0) {
        // Resuming names a thread; a different id back means the answer is not about the
        // thread the counters describe. Adopting it would leave `sentUserMessages` pointing
        // at a history it never saw — silent, and it shows up as duplicated history.
        if (id !== entry.threadId) {
          throw new Error(`thread/resume returned ${id} for ${entry.threadId}`)
        }
        entry.threadId = id
        entry.lastUsed = Date.now()
        // The thread now carries these, so the next turn sees no change to reapply.
        if (surface !== undefined) {
          entry.cwd = surface.cwd
          entry.mode = surface.mode
        }
        // A binding restored from disk carries counters another process wrote. The thread
        // is the authority on how much history it holds, so the count is corrected here —
        // once, on the first turn after a restart — rather than trusted or thrown away.
        if (entry.restored === true) {
          entry.restored = false
          const actual = await this.countUserMessages(server, id, signal)
          if (actual === undefined) {
            // Could not be counted: the recorded value stands rather than being guessed at.
            this.logger?.debug?.(`codex-cli: could not count the history of thread ${id}; keeping the recorded count`)
          }
          if (actual !== undefined && actual !== entry.sentUserMessages) {
            this.logger?.warn(
              `codex-cli: thread ${id} holds ${actual} user message(s), not the ${entry.sentUserMessages} recorded; using the thread's count`,
            )
            entry.sentUserMessages = actual
            // A thread that has turns cannot be "awaiting its first" any more.
            if (actual > 0) entry.awaitingFirstTurn = false
          }
        }
        return entry
      }
    } catch (error) {
      // An abort is the reader stopping, not a stale thread: it must not be turned
      // into a silent fresh thread with an empty history.
      if (signal?.aborted === true) throw error
      const detail = error instanceof Error ? error.message : String(error)
      this.logger?.warn(`codex-cli: could not resume thread ${entry.threadId} (${detail}); starting a fresh one`)
    }
    await this.openThread(server, options, signal)
    return this.threads.get(sessionId)
  }

  /** Start one turn and return its id. */
  private async startTurn(
    server: CodexAppServer,
    threadId: string,
    text: string,
    options: GenerateOptions,
    signal: AbortSignal | undefined,
  ): Promise<string> {
    const started = server.request<{ turn?: { id?: unknown } }>('turn/start', {
      threadId,
      input: [{ type: 'text', text, text_elements: [] }],
      // Both of these are per-turn as well as per-thread: the protocol documents
      // `turn/start.model` and `turn/start.cwd` as overriding "this turn and subsequent
      // turns". Sending them every time is what makes a mid-conversation change — and a
      // change back — take effect on the next answer instead of waiting for a new thread.
      model: options.model,
      // Per turn, not per thread: the session's directory moves (a worktree, a checkout)
      // and the CLI follows it instead of staying where the thread happened to start.
      cwd: this.runtime.sessionSurface?.(options.sessionId)?.cwd ?? this.runtime.cwd(),
      ...options.reasoningEffort === undefined ? {} : { effort: options.reasoningEffort },
    }, signal)
    let result: { turn?: { id?: unknown } }
    try {
      result = await this.withDeadline(started, 'turn/start', this.rpcDeadlineMs(10_000))
    } catch (error) {
      if ((error as { code?: string }).code === 'TIMEOUT') {
        // A hung child still reports `running`, so nothing else will replace it: the turn
        // would keep generating into the void. `turn/interrupt` takes the active turn of
        // the thread regardless of the id (measured: it answers "no active turn" when
        // there is none), so the thread is all this needs.
        // A control call that missed its deadline means the child is not answering; the
        // turn it may still start would bill for output nothing reads, and the session's
        // next request must not be folded into it. Stopping the child settles both, and
        // `ensureServer` starts a fresh one on the next request.
        if (options.sessionId !== undefined) this.threads.delete(options.sessionId)
        void server.stop().catch(() => { /* the child may already be gone */ })
      }
      throw error
    }
    this.ensureAlive(server)
    const turnId = result.turn?.id
    if (typeof turnId !== 'string' || turnId.length === 0) {
      throw new LlmError('codex-cli: turn/start returned no turn id', 'MALFORMED_RESPONSE')
    }
    return turnId
  }

  /**
   * Wait for one control call, but not forever.
   *
   * The transport settles only on a response, an abort, or a broken pipe, so a child that
   * accepts a request and goes quiet parks the turn — and the cleanup that stops an
   * abandoned turn — indefinitely, with the session lock held. The request itself is left
   * to settle whenever it does; only this wait is bounded.
   * @param pending - the request in flight.
   * @param method - named in the failure so the reader knows which call went quiet.
   * @param ms - how long this particular call may wait.
   */
  private async withDeadline<T>(pending: Promise<T>, method: string, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        pending,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            const limit = ms >= 1_000 ? `${Math.round(ms / 1_000)}s` : `${ms}ms`
            reject(new LlmError(`codex-cli: ${method} did not answer within ${limit}`, 'TIMEOUT'))
          }, ms)
        }),
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  /**
   * How long one control call may wait.
   *
   * The two calls behave very differently. `turn/start` answers in milliseconds, so a
   * short leash is enough. `thread/start` waits on the child's own start-up and can take
   * half a minute when the catalogue is slow (measured 5-31s in probe/REPORT-codex-protocol),
   * so its leash is longer than any observed wait — a bound that fires on a healthy cold
   * start would throw away a turn that was about to work.
   * @param ceiling - the longest this call may take, regardless of the idle budget.
   */
  private rpcDeadlineMs(ceiling: number): number {
    return Math.min(this.idleTimeoutMs, ceiling)
  }

  /**
   * Keep the binding map bounded.
   *
   * An idle binding is *not* dropped here: a codex thread lives in the CLI's own store,
   * so keeping the binding is what lets the next turn resume the same conversation
   * instead of starting a second one in the Codex app. What still has to be bounded is
   * this process's memory, and `maxThreads` is the reader's answer to that — the least
   * recently used binding goes when the ceiling is reached.
   *
   * A turn in flight is skipped: its `lastUsed` is written when the turn starts, so a
   * long turn in one session would otherwise look idle to another session's request.
   */
  private recycle(): void {
    const limit = this.runtime.maxThreads()
    while (this.threads.size > limit) {
      let victim: string | undefined
      let victimUsed = Infinity
      for (const [sessionId, state] of this.threads) {
        if (this.running.has(sessionId)) continue
        if (state.lastUsed < victimUsed) {
          victim = sessionId
          victimUsed = state.lastUsed
        }
      }
      if (victim === undefined) break
      this.threads.delete(victim)
    }
  }

}
