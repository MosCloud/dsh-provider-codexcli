/**
 * One long-lived `codex app-server` child process plus the JSON-RPC wiring over
 * its stdio.
 *
 * Framing and request correlation belong to `JsonRpcLineTransport`
 * (`@deepseek-ai/dsh-sdk-protocol`); this module owns only the product surface:
 * the taming flags, the reverse-request policy, the stderr ring buffer, and
 * orderly shutdown.
 *
 * @module dsh-provider-codexcli/appserver
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { JsonRpcLineTransport, JsonRpcResponseError } from '@deepseek-ai/dsh-sdk-protocol'
import { LlmError } from '@deepseek-ai/dsh-llm'

/** Minimal logger surface the harness provides. */
export interface AppServerLogger {
  debug(message: string): void
  warn(message: string): void
}

/** Startup facts resolved once per process. */
export interface AppServerOptions {
  /** Absolute path to the `codex` executable, or the bare name on PATH. */
  readonly bin: string
  /** Working directory for every thread this process serves. */
  readonly cwd: string
  /** Logging sink. */
  readonly logger: AppServerLogger
  /** Codex version string reported in `clientInfo`; must match the binary. */
  readonly clientVersion: string
  /** Test-scalable shutdown timings; defaults are 5s/10s/12s. */
  readonly stopTimings?: { readonly termMs?: number; readonly killMs?: number; readonly waitMs?: number }
  readonly isolationTimings?: { readonly drainGraceMs?: number; readonly hardLimitMs?: number }
  readonly onIsolated?: (reason: string) => void
  /** Optional probe-only observer of the raw initialize result before the server becomes alive. */
  readonly onInitializeResponse?: (response: unknown) => void
}

/**
 * Flags that shrink codex's own prompt to the smallest honest surface.
 *
 * `project_doc_max_bytes=0` is load-bearing: without it a repository
 * `AGENTS.md` joins the prompt right behind the folded system prompt and can
 * raise the per-thread input floor from ~9.5k to 17k+ tokens.
 */
const TAMING_FLAGS: readonly string[] = [
  'app-server',
  '--listen',
  'stdio://',
  '--disable', 'plugins',
  '--disable', 'hooks',
  '--disable', 'apps',
  '--disable', 'memories',
  '--disable', 'browser_use',
  '--disable', 'computer_use',
  '-c', 'notify=[]',
  '-c', 'include_permissions_instructions=false',
  '-c', 'include_apps_instructions=false',
  '-c', 'include_collaboration_mode_instructions=false',
  '-c', 'include_environment_context=false',
  '-c', 'project_doc_max_bytes=0',
]

/** Reverse requests with a documented, shape-valid, always-declining result. */
const VALID_REVERSE_RESULTS: Readonly<Record<string, unknown>> = Object.freeze({
  'item/commandExecution/requestApproval': { decision: 'decline' },
  'item/fileChange/requestApproval': { decision: 'decline' },
  'mcpServer/elicitation/request': { action: 'decline' },
  'item/tool/call': { success: false, errorMessage: 'dynamic tool calls are unsupported by dsh-provider-codexcli' },
  'applyPatchApproval': { decision: { denied: { rejection: 'unsupported' } } },
  'execCommandApproval': { decision: { denied: { rejection: 'unsupported' } } },
})
/** Known reverse methods whose request semantics are intentionally unsupported: fixed sanitized RPC errors. */
const UNSUPPORTED_REVERSE_METHODS: ReadonlySet<string> = new Set([
  'item/tool/requestUserInput',
  'item/permissions/requestApproval',
  'account/chatgptAuthTokens/refresh',
  'attestation/generate',
])
function warnReverse(logger: AppServerLogger | undefined, message: string): void {
  try { logger?.warn?.(message) } catch { /* logging must never change the fixed reverse response */ }
}

/** Notification handler registered by an owner of one thread. */
export type NotificationHandler = (method: string, params: Record<string, unknown>) => void
/** Optional reverse-request handler; undefined leaves the request to the fixed policy. */
export type ReverseRequestHandler = (method: string, params: Record<string, unknown>) => unknown | Promise<unknown>

/** Terminal observation for a request that has been handed to the transport. */
export type DetachedRpcTerminal =
  | { readonly kind: 'response'; readonly value: unknown }
  | { readonly kind: 'server_error'; readonly error: unknown }
  | { readonly kind: 'transport_error'; readonly error: unknown }

export type DetachedRpcRequest =
  | { readonly state: 'not_sent' }
  | {
      readonly state: 'sent'
      /** The underlying transport promise survives caller deadlines. */
      readonly terminal: Promise<DetachedRpcTerminal>
      /** Resolves only after the child process is confirmed terminated/stopped. */
      readonly serverTerminated: Promise<void>
      /**
       * Idempotently stop observing this request: cancel the termination
       * waiter and, while the request is still pending, abort its local
       * signal so the transport removes the pending entry. Callers use this
       * only after a bounded observation window expires.
       */
      readonly abandon: () => void
    }

/** One live app-server child. */
/**
 * Reject after a deadline, naming the call.
 *
 * Shared by the request path and the handshake so both report the same way.
 * @param method - named in the failure.
 * @param ms - how long the call may take.
 */
function expire(method: string, ms: number): { promise: Promise<never>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const limit = ms >= 1_000 ? `${Math.round(ms / 1_000)}s` : `${ms}ms`
      reject(new LlmError(`codex-cli: ${method} did not answer within ${limit}`, 'TIMEOUT'))
    }, ms)
  })
  // The caller clears it when the race settles: an expired deadline must not keep the
  // event loop alive, and it must not fire into a settled race either.
  return { promise, cancel: () => { if (timer !== undefined) clearTimeout(timer) } }
}

/**
 * Turn an OS spawn failure into a failure the reader can act on.
 *
 * A mistyped path is permanent: reporting it as `TRANSPORT` would let the retry policy
 * spawn it five more times for nothing, and the message would be Node's rather than the
 * value the reader typed. Anything else (no file handles, no memory) may pass.
 * @param bin - the configured executable.
 * @param error - the `error` event's argument.
 */
function startFailure(bin: string, error: NodeJS.ErrnoException): LlmError {
  const reason = error.code ?? error.message
  const permanent = reason === 'ENOENT' || reason === 'EACCES'
  return new LlmError(
    `codex-cli: cannot start "${bin}": ${reason}`,
    permanent ? 'INVALID_CONFIG' : 'TRANSPORT',
  )
}

/** Explicit read-only RPC allowlist whose local correlation may be abandoned safely. */
const ABANDONABLE_READS = new Set(['account/read', 'configRequirements/read', 'experimentalFeature/list', 'model/list', 'thread/list', 'thread/turns/list', 'threadSection/list'])

export class CodexAppServer {
  private child: ChildProcess | undefined
  /** False once the child has exited, so a caller can notice instead of reusing it. */
  private alive = false
  private transport: JsonRpcLineTransport | undefined
  private stderrTail: string[] = []
  private disposed = false
  private readonly handlers = new Set<NotificationHandler>()
  private readonly requestHandlers = new Set<ReverseRequestHandler>()
  private peerVersion: string | undefined
  private terminated = false
  private retired = false
  private closureAnnounced = false
  private retirementReason: string | undefined
  private stopPromise: Promise<void> | undefined
  private drainTimer: ReturnType<typeof setTimeout> | undefined
  private isolated = false
  private isolationReason: string | undefined
  private drainGraceTimer: ReturnType<typeof setTimeout> | undefined
  private hardTimer: ReturnType<typeof setTimeout> | undefined
  private drainExpired = false
  private readonly executionLeases = new Set<symbol>()
  private readonly lateCleanups = new Set<symbol>()
  private stopReason: string | undefined
  private hardDeadlineAt: number | undefined
  private readonly terminatedWaiters = new Set<() => void>()
  private retirementReject: ((error: Error) => void) | undefined
  private readonly retirement = new Promise<never>((_, reject) => { this.retirementReject = reject })

  constructor(private readonly options: AppServerOptions) {
    this.retirement.catch(() => { /* observed by start's race when needed */ })
  }

  /** The `userAgent` the server reported at `initialize`, when it got that far. */
  get userAgent(): string | undefined {
    return this.peerVersion
  }

  /** Last lines of child stderr, for diagnostics. */
  get stderr(): readonly string[] {
    return this.stderrTail
  }

  /** Spawn the child and complete the handshake. */
  async start(): Promise<void> {
    if (this.child !== undefined) return
    const child = spawn(this.options.bin, [...TAMING_FLAGS], {
      cwd: this.options.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    })
    this.child = child
    if (child.stdout === null || child.stdin === null) {
      throw new Error('codex app-server: stdio unavailable')
    }
    // A missing or unexecutable binary is reported as an `error` event on the child,
    // and an unhandled one takes the whole process down — a typo in `codexBin` would
    // crash DSH instead of failing the request. Keep the reason and let start() fail.
    const spawnFailure = new Promise<never>((_, reject) => {
      child.on('error', (error: NodeJS.ErrnoException) => { reject(startFailure(this.options.bin, error)) })
    })
    spawnFailure.catch(() => { /* surfaced below; avoid an unhandled rejection */ })
    // Writing to a child that has already died raises EPIPE on its stdin, and nothing
    // below listens for it: an unhandled stream error would take the host down. Close
    // the transport instead, which ends the turn with the reason.
    child.stdin.on('error', () => {
      this.retire('the app-server stopped accepting input')
    })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      for (const line of chunk.split('\n')) {
        if (line.length === 0) continue
        this.stderrTail.push(line)
        if (this.stderrTail.length > 200) this.stderrTail.shift()
      }
    })
    child.on('exit', () => {
      this.markTerminated()
      this.alive = false
      // Keep the input open briefly so the SDK can drain a final complete frame
      // that arrived with (or just before) the process exit; stdout end/close may
      // retire earlier once the pipe is drained.
      if (!this.retired && this.drainTimer === undefined) {
        this.drainTimer = setTimeout(() => { this.drainTimer = undefined; this.retire('the app-server exited') }, 100)
      }
    })

    const transport = new JsonRpcLineTransport(child.stdout, child.stdin)
    this.transport = transport
    transport.onNotification((method, params) => {
      for (const handler of this.handlers) {
        handler(method, (params ?? {}) as Record<string, unknown>)
      }
    })
    transport.onRequest(async (method, params) => {
      // Active thread owners may handle only their own declared dynamic tools.
      // Every unclaimed request keeps the fixed declining policy below.
      for (const handler of [...this.requestHandlers]) {
        let result: unknown
        try {
          result = await handler(method, (params ?? {}) as Record<string, unknown>)
        } catch {
          continue
        }
        if (result !== undefined) return result
      }
      const fixed = Object.hasOwn(VALID_REVERSE_RESULTS, method) ? VALID_REVERSE_RESULTS[method] : undefined
      if (fixed !== undefined) return fixed
      // Never leave a reverse request unanswered. Known unsupported requests and unknown
      // methods both become fixed, sanitized top-level RPC errors (never fabricated success,
      // authorization, tokens or account material); logging is best-effort and may be absent.
      const known = UNSUPPORTED_REVERSE_METHODS.has(method)
      warnReverse(this.options.logger, `codex-cli: refusing unsupported reverse request ${known ? method : '(unknown method)'}`)
      throw new Error(known
        ? `unsupported by dsh-provider-codexcli: ${method}`
        : 'unsupported reverse request method')
    })
    transport.start()
    child.stdout.on('error', () => { this.retire('the app-server stdout failed') })
    child.stdout.on('end', () => { this.retire('the app-server stdout ended') })
    child.stdout.on('close', () => { this.retire('the app-server stdout closed') })

    const initialize = transport.request('initialize', {
      clientInfo: {
        // Both fields are load-bearing for outbound shaping: the user agent
        // carries `(name; version)`, so an omitted version is visibly not a
        // stock CLI.
        name: 'codex_exec',
        title: 'codex',
        version: this.options.clientVersion,
      },
      capabilities: {
        experimentalApi: true,
        // Without this the server may send `attestation/generate`, which we do
        // not implement; refusing it would hang the turn.
        requestAttestation: false,
      },
    })
    let result: unknown
    try {
      // A handshake that never completes would hold every caller waiting on `starting`,
      // and a child that answers late would leave a second instance alive beside the one
      // `ensureServer` starts after the failure. Both are settled here.
      const handshakeDeadline = expire('initialize', 60_000)
      try {
        result = await Promise.race([spawnFailure, initialize, this.retirement, handshakeDeadline.promise])
      } finally {
        handshakeDeadline.cancel()
      }
    } catch (error) {
      void this.stop().catch(() => { /* nothing to unwind */ })
      throw error
    }
    if (this.retired || this.disposed) throw new LlmError('codex-cli: app-server retired during handshake', 'TRANSPORT')
    if (this.options.onInitializeResponse !== undefined) {
      try { this.options.onInitializeResponse(result) } catch (error) { void this.stop().catch(() => {}); throw error }
    }
    this.alive = true
    const peer = result as { userAgent?: unknown } | undefined
    if (typeof peer?.userAgent === 'string') this.peerVersion = peer.userAgent
  }

  /** Subscribe to server notifications. */
  /** True while the child is running and able to answer. */
  get running(): boolean {
    const child = this.child
    // `exitCode` and `signalCode` are checked too: the exit event sets `alive` false,
    // but that lands a moment after the process is gone, and a request in that window
    // would otherwise be handed a child that cannot answer.
    return this.alive && !this.retired && this.disposed !== true && child !== undefined
      && child.exitCode === null && child.signalCode === null
  }

  /**
   * Tell every in-flight turn that the child is gone.
   *
   * Without this the subscribers are simply dropped, and a turn that was streaming
   * waits out its idle timeout — the full adapter idle budget for an event that
   * already happened a moment ago.
   * @param reason - shown to the reader as the failure's detail.
   */
  get accepting(): boolean {
    return !this.retired && !this.isolated && this.running
  }

  get isolatedReason(): string | undefined {
    return this.isolationReason
  }

  /** Admit one execution before its first side effect; isolated instances refuse new work. */
  tryAcquireExecution(): (() => void) | undefined {
    if (!this.accepting) return undefined
    const token = Symbol('execution')
    this.executionLeases.add(token)
    let released = false
    return () => {
      if (released) return
      released = true
      this.executionLeases.delete(token)
      this.reclaimIfIdle()
    }
  }

  /** Keep the isolated instance communicable for a late correlation cleanup record. */
  retainLateCleanup(): () => void {
    const token = Symbol('cleanup')
    this.lateCleanups.add(token)
    if (this.isolated && this.hardDeadlineAt !== undefined && Date.now() >= this.hardDeadlineAt && !this.retired) {
      this.stopReason = 'The shared Codex process was retired after an unresolved turn exceeded the isolation limit. This turn was interrupted; check for changes before retrying.'
      void this.stop().catch(() => {})
    }
    let released = false
    return () => {
      if (released) return
      released = true
      this.lateCleanups.delete(token)
      this.reclaimIfIdle()
    }
  }

  private reclaimIfIdle(): void {
    if (this.isolated && this.executionLeases.size === 0 && this.lateCleanups.size === 0 && !this.retired) void this.stop().catch(() => {})
  }

  get closureNotice(): string | undefined {
    return this.stopReason ?? this.isolationReason ?? this.retirementReason
  }

  /** Stop admitting new turns while letting already-admitted executions drain. */
  isolate(reason: string): void {
    if (this.retired || this.isolated) return
    this.isolated = true
    this.isolationReason = reason
    const grace = this.options.isolationTimings?.drainGraceMs ?? 60_000
    const hard = this.options.isolationTimings?.hardLimitMs ?? 90_000
    this.hardDeadlineAt = Date.now() + hard
    this.drainGraceTimer = setTimeout(() => {
      this.drainGraceTimer = undefined
      this.drainExpired = true
      this.options.logger.warn(`codex-cli: isolation drain grace expired (active=${this.executionLeases.size}, pendingCleanup=${this.lateCleanups.size}); awaiting hard limit`)
      this.reclaimIfIdle()
    }, grace)
    this.hardTimer = setTimeout(() => {
      this.hardTimer = undefined
      if (!this.retired && this.lateCleanups.size > 0) {
        this.stopReason = 'The shared Codex process was retired after an unresolved turn exceeded the isolation limit. This turn was interrupted; check for changes before retrying.'
        void this.stop().catch(() => {})
      }
    }, hard)
    this.options.onIsolated?.(reason)
  }

  /** Idempotently stop accepting new work and announce the closure exactly once. */
  private retire(reason: string): void {
    if (this.retired) return
    this.retired = true
    if (this.drainTimer !== undefined) { clearTimeout(this.drainTimer); this.drainTimer = undefined }
    if (this.drainGraceTimer !== undefined) { clearTimeout(this.drainGraceTimer); this.drainGraceTimer = undefined }
    if (this.hardTimer !== undefined) { clearTimeout(this.hardTimer); this.hardTimer = undefined }
    this.alive = false
    this.retirementReason = reason
    this.retirementReject?.(new LlmError(`codex-cli: app-server retired: ${reason}`, 'TRANSPORT'))
    this.announceClosure(reason)
    this.transport?.close()
    this.transport = undefined
    this.handlers.clear()
  }

  private announceClosure(reason: string): void {
    if (this.closureAnnounced) return
    this.closureAnnounced = true
    for (const handler of [...this.handlers]) {
      try {
        handler('transport/closed', { reason })
      } catch { /* a broken subscriber must not stop the others */ }
    }
  }

  onNotification(handler: NotificationHandler): () => void {
    this.handlers.add(handler)
    return () => { this.handlers.delete(handler) }
  }

  /** Observe selected reverse requests before the fixed decline policy. */
  onReverseRequest(handler: ReverseRequestHandler): () => void {
    this.requestHandlers.add(handler)
    return () => { this.requestHandlers.delete(handler) }
  }

  private markTerminated(): void {
    if (this.terminated) return
    this.terminated = true
    for (const notify of [...this.terminatedWaiters]) notify()
  }

  /** True only once the child process has actually exited or stop completed. */
  get processTerminated(): boolean {
    if (this.terminated) return true
    const child = this.child
    return child !== undefined && (child.exitCode !== null || child.signalCode !== null)
  }

  /** Resolves once termination is positively confirmed; transport.close is not enough. */
  private terminationWaiter(): { promise: Promise<void>; cancel: () => void } {
    let settled = false
    let resolvePromise!: () => void
    const promise = new Promise<void>((resolve) => { resolvePromise = resolve })
    const finish = (): void => {
      if (settled) return
      settled = true
      resolvePromise()
    }
    const notify = (): void => {
      this.terminatedWaiters.delete(notify)
      finish()
    }
    if (this.processTerminated) finish()
    else this.terminatedWaiters.add(notify)
    return {
      promise,
      cancel: () => { this.terminatedWaiters.delete(notify) },
    }
  }

  waitForTermination(): Promise<void> {
    return this.terminationWaiter().promise
  }

  /** Bounded observation window for late turn-start correlations (hard stop limit). */
  get lateTurnBoundMs(): number {
    return this.options.isolationTimings?.hardLimitMs ?? 90_000
  }

  /**
   * Send a request without coupling its transport lifetime to a local deadline.
   * Callers that impose a budget retain the returned terminal promise so a late
   * server response (or confirmed child termination) remains observable.
   */
  requestDetached(method: string, params: Record<string, unknown>, signal?: AbortSignal): DetachedRpcRequest {
    const transport = this.transport
    if (transport === undefined || this.disposed || !this.running) return { state: 'not_sent' }
    const controller = new AbortController()
    let detachExternal = (): void => {}
    if (signal !== undefined) {
      if (signal.aborted) controller.abort(signal.reason)
      else {
        const onAbort = (): void => { controller.abort(signal.reason) }
        signal.addEventListener('abort', onAbort, { once: true })
        detachExternal = () => { signal.removeEventListener('abort', onAbort) }
      }
    }
    const termination = this.terminationWaiter()
    let requestSettled = false
    let terminationReleased = false
    const cancelTermination = (): void => {
      if (terminationReleased) return
      terminationReleased = true
      termination.cancel()
    }
    let raw: Promise<unknown>
    try {
      raw = transport.request(method, params, controller.signal) as Promise<unknown>
    } catch (error) {
      requestSettled = true
      detachExternal()
      return {
        state: 'sent',
        terminal: Promise.resolve({ kind: 'transport_error', error }),
        serverTerminated: termination.promise,
        abandon: () => {
          detachExternal()
          cancelTermination()
          controller.abort(error)
        },
      }
    }
    const terminal = raw.then(
      (value): DetachedRpcTerminal => ({ kind: 'response', value }),
      (error): DetachedRpcTerminal => error instanceof JsonRpcResponseError
        ? { kind: 'server_error', error }
        : { kind: 'transport_error', error },
    )
    // A definite response/server error no longer needs a child-exit watcher.
    // Transport failures (no terminal) keep it until termination is confirmed.
    void terminal.then((result) => {
      requestSettled = true
      detachExternal()
      if (result.kind !== 'transport_error') cancelTermination()
    })
    const abandon = (): void => {
      detachExternal()
      cancelTermination()
      if (!requestSettled) controller.abort(new Error('codex-cli: detached request observation abandoned'))
    }
    return { state: 'sent', terminal, serverTerminated: termination.promise, abandon }
  }

  /** Send one request and await its result. */
  async request<T>(
    method: string,
    params: Record<string, unknown> | null,
    signal?: AbortSignal,
    /** How long this call may wait; every request is bounded, none is unbounded. */
    timeoutMs = 60_000,
  ): Promise<T> {
    const transport = this.transport
    if (transport === undefined || this.disposed || !this.running) {
      throw new Error('codex app-server: not running')
    }
    // configRequirements/read has no params schema. SDK types only admit
    // objects; the line transport serializes the wire null unchanged.
    const wire = params as object
    if (ABANDONABLE_READS.has(method)) {
      if (signal?.aborted === true) {
        throw new LlmError(`codex-cli: ${method} was aborted`, 'ABORTED')
      }
      const controller = new AbortController()
      const onAbort = (): void => {
        controller.abort(new LlmError(`codex-cli: ${method} was aborted`, 'ABORTED'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const limit = timeoutMs >= 1_000 ? `${Math.round(timeoutMs / 1_000)}s` : `${timeoutMs}ms`
      const timer = setTimeout(() => {
        controller.abort(new LlmError(`codex-cli: ${method} did not answer within ${limit}`, 'TIMEOUT'))
      }, Math.max(1, timeoutMs))
      try {
        return await (transport.request(method, wire, controller.signal) as Promise<T>)
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }
    }
    // Non-allowlisted writes/turns keep their correlation until transport terminal;
    // the local deadline only stops this observer and never aborts the shared RPC.
    const deadline = expire(method, timeoutMs)
    try {
      return await Promise.race([
        transport.request(method, wire, signal) as Promise<T>,
        deadline.promise,
      ])
    } finally {
      deadline.cancel()
    }
  }

  /**
   * Stop the child. The server writes rollout files while running, so the
   * shutdown escalates instead of signalling outright.
   */
  stop(): Promise<void> {
    if (this.stopPromise !== undefined) return this.stopPromise
    let resolveTask!: () => void
    let rejectTask!: (error: unknown) => void
    const task = new Promise<void>((resolve, reject) => { resolveTask = resolve; rejectTask = reject })
    this.stopPromise = task
    void this.performStop().then(() => resolveTask(), error => rejectTask(error))
    return task
  }

  private async performStop(): Promise<void> {
    this.disposed = true
    this.retire(this.stopReason ?? 'the app-server was stopped')
    const child = this.child
    if (child === undefined || child.exitCode !== null || child.signalCode !== null || this.processTerminated) {
      this.markTerminated()
      return
    }
    let resolveClosed!: () => void
    const closed = new Promise<void>((resolve) => { resolveClosed = resolve })
    child.once('exit', () => { resolveClosed() })
    let forcedResolve!: () => void
    let timedOut = false
    const waitLimit = new Promise<void>((resolve) => { forcedResolve = () => { timedOut = true; resolve() } })
    const timings = this.options.stopTimings
    const bounded = setTimeout(() => { forcedResolve() }, timings?.waitMs ?? 12_000)
    child.stdin?.end()
    const termTimer = setTimeout(() => { try { child.kill('SIGTERM') } catch {} }, timings?.termMs ?? 5_000)
    const killTimer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, timings?.killMs ?? 10_000)
    try {
      await Promise.race([closed, waitLimit])
    } finally {
      clearTimeout(termTimer); clearTimeout(bounded)
      if (!timedOut || child.exitCode !== null || child.signalCode !== null) clearTimeout(killTimer)
    }
    if (child.exitCode !== null || child.signalCode !== null) this.markTerminated()
  }
}

/** Narrow a transport failure to the JSON-RPC code it carried, when it had one. */
export function rpcMessage(error: unknown): string {
  if (error instanceof JsonRpcResponseError) return `${String(error.code)}: ${error.message}`
  return error instanceof Error ? error.message : String(error)
}
