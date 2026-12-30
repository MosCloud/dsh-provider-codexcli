/**
 * Chat adapter over a persistent codex thread.
 *
 * One route. Eligible online OpenAI ordinary root main sessions declare only
 * the DSH delegation/continuation tools through `thread/start.dynamicTools`; every other
 * request stays tool-free. Codex's own native tools may still run, always under
 * the complete DSH-owned sandbox policy and runtime root sent with each turn
 * (read-only by default only for sessionless calls).
 *
 * @module dsh-provider-codexcli/adapter
 */

import type { Speed, SpeedThread } from './speed.ts'
import type { ThreadTitleSync } from './thread-title.ts'
import {
  EMPTY_RESPONSE_CODE, LlmAdapter, LlmError, offloadedImageText, resolveRetryPolicy,
} from '@deepseek-ai/dsh-llm'
import { isAbsolute } from 'node:path'
import { readTasks } from './delegation-task.ts'
import type { DelegationAccess } from './delegation-call.ts'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type {
  FinishReason, GenerateOptions, LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, PreparedAdapterCall,
  RequestMessage, StreamChunk, TokenUsage,
} from '@deepseek-ai/dsh-llm'
import type { ResolvedRetryPolicy } from '@deepseek-ai/dsh-llm'
import { CodexAppServer, rpcMessage } from './appserver.ts'
import type { DetachedRpcTerminal } from './appserver.ts'
import { AgentAnswerCollector, type AgentAnswerSnapshotItem, type AgentAnswerTerminalView, type AgentMessagePhase } from './agent-answer.ts'
import { SectionGuard } from './section-guard.ts'
import {
  activityStepFromItem,
  type ActivityTurnState,
  type AgentActivitySink,
} from './agent-activity.ts'
import {
  assistantDigest, assertHistoryEncodable, isPersistedBinding, messageDigest, projectedHistoryDigest,
  type PersistedBinding, type PersistedBindings,
} from './bindings.ts'
import {
  classifyTurnInput,
  dynamicDeliveryFor,
  projectAuxiliaryRequest,
  projectChatRequest,
  ProjectionError,
  PROJECTION_POLICY_VERSION,
  turnEnvironmentPreface,
  type BindingMatch,
  type DynamicDelivery,
  type InputDisposition,
  type ProjectedChatRequest,
  type ProjectedMessage,
  type ProjectedPart,
  type SessionRole,
} from './request-projection.ts'
import type { SessionCoordinator, SessionLease } from './session-coordinator.ts'
import type { PlacementManager } from './placement-manager.ts'

/** Normalize the protocol phase enum; unknown/missing values mean phase unknown. */
function agentMessagePhase(raw: unknown): AgentMessagePhase | undefined {
  return raw === 'commentary' || raw === 'partial_answer' || raw === 'final_answer' ? raw : undefined
}

/** Map Turn.itemsView to the collector's three terminal evidence classes. */
function answerTerminalView(raw: unknown): AgentAnswerTerminalView {
  return raw === 'full' ? 'full' : raw === 'summary' ? 'partial' : 'notLoaded'
}

/** Extract only agentMessage answer records from a full terminal snapshot. */
function answerSnapshotItems(raw: unknown): AgentAnswerSnapshotItem[] {
  if (!Array.isArray(raw)) return []
  const items: AgentAnswerSnapshotItem[] = []
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue
    const value = entry as Record<string, unknown>
    if (value['type'] !== 'agentMessage' || typeof value['id'] !== 'string' || typeof value['text'] !== 'string') continue
    items.push({ id: value['id'], text: value['text'], phase: agentMessagePhase(value['phase']) })
  }
  return items
}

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

const CODEX_ERROR_HINTS: ReadonlyMap<string, string> = new Map([
  ['unauthorized', '身份验证失败，请用 codex login status 检查本机登录状态'],
  ['rateLimitExceeded', '请求受到限流，请稍后再试'],
])

const CODEX_HTTP_ERROR_TYPES: ReadonlySet<string> = new Set([
  'httpConnectionFailed',
  'responseStreamConnectionFailed',
  'responseStreamDisconnected',
  'responseTooManyFailedAttempts',
])

/**
 * Turn a Codex TurnError into an actionable, bounded diagnostic. Only fields
 * with a fixed protocol meaning are read; message and additionalDetails are
 * never echoed because they may carry upstream payloads or credentials.
 */
function codexErrorDiagnostic(error: unknown): string {
  const info = error !== null && typeof error === 'object'
    ? (error as { codexErrorInfo?: unknown }).codexErrorInfo
    : undefined
  if (typeof info === 'string') {
    const hint = CODEX_ERROR_HINTS.get(info)
    if (hint !== undefined) return hint
  } else if (info !== null && typeof info === 'object' && !Array.isArray(info)) {
    const keys = Object.keys(info)
    if (keys.length === 1) {
      const [key] = keys
      const detail = (info as Record<string, unknown>)[key]
      if (CODEX_HTTP_ERROR_TYPES.has(key) && detail !== null && typeof detail === 'object') {
        const status = (detail as { httpStatusCode?: unknown }).httpStatusCode
        if (typeof status === 'number' && Number.isInteger(status) && status >= 0 && status <= 65_535) {
          return `请求失败（HTTP ${status}），请检查 Codex CLI 状态后重试`
        }
      }
    }
  }
  return '请求失败，请检查 Codex CLI 状态后重试'
}

const POST_DISPATCH_HINT = 'The previous turn may have made changes. Check them before retrying.'

function withPostDispatchHintText(message: string): string {
  return message.includes(POST_DISPATCH_HINT) ? message : `${message} ${POST_DISPATCH_HINT}`
}

/**
 * Once `turn/start` has been attempted for an ordinary request, the CLI may
 * already have run native tools even when no turn id arrived. Keep the
 * original classification/cause and attach a user-visible check reminder.
 * Cancellation remains cancellation; pre-dispatch failures stay untouched.
 */
function withPostDispatchHint(error: unknown, dispatched: boolean): unknown {
  if (!dispatched) return error
  if (error instanceof LlmError) {
    if (error.code === 'ABORTED') return error
    const message = withPostDispatchHintText(error.failure.message)
    if (message === error.failure.message) return error
    return LlmError.fromFailure({ ...error.failure, message }, { cause: error })
  }
  if (error instanceof Error) {
    const message = withPostDispatchHintText(error.message)
    if (message === error.message) return error
    const wrapped = new Error(message, { cause: error }) as Error & { code?: unknown }
    wrapped.name = error.name
    const code = (error as Error & { code?: unknown }).code
    if (typeof code === 'string' || typeof code === 'number') wrapped.code = code
    return wrapped
  }
  return error
}
import type { CatalogSnapshot, ModelCatalog } from './catalog.ts'

/**
 * How long an aborted turn may take to acknowledge its interrupt with a terminal
 * frame. Releasing the stream is bounded by the idle budget as well.
 */
const ABORT_GRACE_MS = 1_000
/** Bound the optional post-delivery read receipt write; it never retries or delays DSH. */
const READ_STATE_UPDATE_TIMEOUT_MS = 2_000

/**
 * Default budget between observable Codex events while a turn is open.
 * Long high-reasoning tasks may stay silent for several minutes before emitting
 * their next event; 30 minutes keeps the watchdog while allowing those turns.
 */
export const DEFAULT_IDLE_TIMEOUT_MS = 1_800_000

/** Explicit execution contract for a registered route. */
export type RouteMode = 'chat' | 'agent'

/** Minimal host attachment read surface used when preparing native image input. */
export interface RouteImageReader {
  readImage(ref: ImageAttachmentRef, signal?: AbortSignal): Promise<{
    readonly ref: ImageAttachmentRef
    readonly data: Uint8Array
  }>
}

/** Route settings this adapter needs. */
export interface RouteProfile {
  readonly provider: string
  readonly displayName: string
  readonly serviceTier: string
  /** Set only by registration after proving factory ownership. */
  readonly builtin?: boolean
  /** Omitted means the original chat route. */
  readonly mode?: RouteMode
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
  readonly speed?: () => Speed | undefined
  /** Thread working directory. */
  readonly cwd: () => string
  /** Idle window after which a thread is dropped from the pool. */
  readonly idleRecycleMs: () => number
  /** Upper bound on pooled threads. */
  readonly maxThreads: () => number
  /** Model ids to advertise; empty advertises every visible model. */
  readonly enabledModels: () => readonly string[]
  /** Available attachment read service, or undefined when image input cannot be delivered. */
  readonly imageReader?: () => RouteImageReader | undefined
  /**
   * The Host-side catalogue refresh started by a settings refreshToken change.
   * Settings catalogue reads await its boolean result so a stale cache is never
   * reported as a fresh refresh; ordinary selectors may omit this seam.
   */
  readonly pendingSettingsRefresh?: () => Promise<boolean> | undefined
  /** Clears the token-bound refresh outcome after this read obtained a fresh catalogue. */
  readonly clearSettingsRefresh?: (promise: Promise<boolean>) => void
  /** Total budget for cold start + first catalogue wait; production defaults to 6000 ms. */
  readonly catalogWaitMs?: () => number
  /**
   * Where the threads this route starts should sit in the Codex app.
   *
   * A thread started here is a thread like any other, so the app lists it next to the
   * reader's own work. An empty name leaves that alone; a name puts every thread this
   * route creates into one named group, which keeps the app's main list for the reader.
   * Omitting it files nothing, which is what a caller that predates the option gets.
   */
  readonly threadSection?: () => string
  readonly threadSectionState?: () => { name: string; epoch: number; usable?: boolean }
  /** Forward recognized third-party profile prompt sections; defaults to off. */
  readonly injectThirdPartyProfile?: () => boolean
  /**
   * Called after a turn changes a binding.
   *
   * The caller persists them; this class does not know about files. Omitting it simply
   * means the bindings live as long as the process.
   */
  readonly onBindingChanged?: (sessionId: string, binding: PersistedBinding) => void
  /**
   * Plugin-wide durable store, session gate and attempted-dirty coordinator.
   * Production always supplies it; isolated deterministic probes may omit it
   * to exercise the adapter's in-memory compatibility path.
   */
  readonly sessionCoordinator?: SessionCoordinator
  /** Presentation lifecycle coordinator; production supplies one shared instance. */
  readonly placementManager?: PlacementManager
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
  /** Object identity, independent of the role captured once for projection. */
  readonly sessionIdentity?: (sessionId: string) => unknown
  /** Known Session header origin; undefined means metadata is unavailable. */
  readonly sessionRole?: (sessionId: string | undefined) => SessionRole | undefined
  /** Current DSH turn number from the live Session projection; undefined when unavailable. */
  readonly sessionTurn?: (sessionId: string | undefined) => number | undefined
  /** Optional, display-only sink for ordinary and delegated session turns. */
  readonly activity?: AgentActivitySink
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
  readonly serverStopNotice?: (server?: CodexAppServer) => string | undefined
  /** Current DSH thread name for a built-in ordinary/subagent session, if any. */
  readonly sessionTitle?: (sessionId: string) => string | undefined
  /** One-way, in-memory thread naming synced after durable binding commits. */
  readonly titleSync?: ThreadTitleSync
  /** Eligible OpenAI ordinary root main-session delegation, captured per request. */
  readonly delegation?: (sessionId: string, ownsTurn?: () => boolean) => DelegationAccess | undefined
}

interface ThreadState {
  /** Loaded-thread evidence is process-local, never persisted in a binding. */
  speedThread?: SpeedThread
  threadId: string
  lastUsed: number
  /** Server identity under which this state was last validated or opened. */
  serverGeneration?: number
  /**
   * True after a turn was accepted on this thread but has not yet committed a
   * successful completion. A dirty binding may not be appended to: its history
   * and the session's history are no longer known to agree.
   */
  dirty?: boolean
  /**
   * The last successfully committed binding. While a candidate thread is dirty,
   * exports must still describe this snapshot rather than the uncommitted one.
   * A brand-new thread has no snapshot until its first successful turn.
   */
  committed?: PersistedBinding
  /**
   * True when this binding was read from disk rather than built in this process.
   *
   * Its committed frontier describes what a previous process believed the thread held,
   * so the first turn checks the latest CLI turn before appending to it.
   */
  restored?: boolean
}

/** The file-policy modes the harness can hand this route. */
type FileMode = 'read-only' | 'workspace-write' | 'danger-full-access'

/** The complete, DSH-owned surface for one turn. */
interface TurnSurface {
  readonly mode: FileMode
  readonly cwd: string
}

/**
 * What the shared turn runner needs to know. Ordinary chat supplies its
 * per-session binding; auxiliary calls never do, and the runner never looks a
 * binding up from `options.sessionId` on its own.
 */
type DispatchRequest = GenerateOptions & {
  readonly intent?: ReturnType<Speed['capture']>
  readonly resolveTier?: Awaited<ReturnType<Speed['prepare']>>
  readonly dshTurn: number | undefined
  readonly ownsTurn: () => boolean
  readonly verifyDispatch: (imagesRequired?: boolean) => void
  readonly delegation?: DelegationAccess
}

type TurnStartInputPart =
  | { readonly type: 'text'; readonly text: string; readonly text_elements: readonly [] }
  | { readonly type: 'image'; readonly url: string }

interface TurnPlan {
  readonly rebuild: boolean
  readonly text: string
  readonly input?: readonly ProjectedPart[]
}

interface TurnExecution {
  readonly mode: 'chat' | 'agent' | 'auxiliary'
  readonly threadId: string
  readonly text: string
  readonly input?: readonly TurnStartInputPart[]
  readonly surface: TurnSurface
  readonly binding?: ThreadState
  readonly bindingKey?: string
  readonly frontier?: { readonly messageCount: number; readonly digest: string }
  readonly sectionGuard?: SectionGuard
  readonly syncEligible?: boolean
  readonly delegation?: DelegationAccess
}

interface DelegationScope {
  readonly server: CodexAppServer
  readonly threadId: string
  readonly turnId: string
  readonly access: DelegationAccess
  readonly signal: AbortSignal
  closed: boolean
  readonly seen: Set<string>
}

interface BoundThread {
  readonly state: ThreadState | undefined
  readonly opened: boolean
}

/** One turn/start dispatch whose response may outlive the caller's deadline. */
type TurnStartDispatch =
  | { readonly state: 'not_sent' }
  | {
      readonly state: 'sent'
      readonly terminal: Promise<DetachedRpcTerminal>
      readonly serverTerminated: Promise<void>
      readonly abandon: () => void
    }

type TurnStartWait =
  | { readonly kind: 'timeout' }
  | { readonly kind: 'terminal'; readonly terminal: DetachedRpcTerminal }

const BUILTIN_PERMISSION_PROFILE_IDS = new Set([
  ':read-only',
  ':workspace',
  ':danger-full-access',
])

/** A CLI-reported profile this release cannot safely treat as explicit policy. */
class UnsupportedProfileError extends LlmError {
  constructor(profile: unknown) {
    super(
      `codex-cli: the CLI reported an unsupported active permission profile (${describe(profile)}); refusing to continue`,
      'INVALID_CONFIG',
    )
    this.name = 'UnsupportedProfileError'
  }
}

/**
 * Translate DSH's mode into the complete Codex policy object sent every turn.
 *
 * The object deliberately does not inherit any of Codex's own workspace-write
 * config: DSH owns the session directory, extra roots and network choice.
 * Workspace-write keeps the two platform temporary areas visible because that
 * is the DSH surface this release mirrors.
 */
function sandboxPolicyFor(mode: FileMode): Record<string, unknown> {
  switch (mode) {
    case 'read-only':
      return { type: 'readOnly', networkAccess: false }
    case 'workspace-write':
      return {
        type: 'workspaceWrite',
        writableRoots: [],
        networkAccess: false,
        excludeSlashTmp: false,
        excludeTmpdirEnvVar: false,
      }
    case 'danger-full-access':
      return { type: 'dangerFullAccess' }
  }
}

/**
 * Reject a profile name this release does not know how to reason about.
 *
 * `activePermissionProfile` is absent/null after an explicit sandbox request in
 * the measured CLI, and built-in ids are harmless on their own because every
 * turn carries an explicit sandboxPolicy. A user-defined or unknown id could
 * silently mean a permission shape this adapter did not map, so it fails the
 * current request instead of falling back to the deployment directory.
 */
function assertSupportedActiveProfile(profile: unknown): void {
  if (profile === undefined || profile === null) return
  const id = typeof profile === 'object' && profile !== null
    ? (profile as { id?: unknown }).id
    : undefined
  if (typeof id === 'string' && BUILTIN_PERMISSION_PROFILE_IDS.has(id)) return
  throw new UnsupportedProfileError(profile)
}

function projectionFailure(error: unknown): never {
  if (error instanceof ProjectionError) throw new LlmError(error.message, 'INVALID_REQUEST')
  throw error
}

function noTaskError(disposition: 'reminder-only' | 'no-content'): LlmError {
  return new LlmError(
    disposition === 'reminder-only'
      ? 'codex-cli: the request carries only context or reminders with no new user task'
      : 'codex-cli: the request carries no user task',
    'INVALID_REQUEST',
  )
}

/** Render projected semantic messages into the Codex transcript. */
function flattenProjected(messages: readonly ProjectedMessage[]): string {
  const lines: string[] = []
  for (const message of messages) {
    if (message.role === 'user') {
      lines.push(`User: ${message.text}`)
    } else if (message.role === 'assistant') {
      lines.push(`Assistant: ${message.text}`)
    } else {
      lines.push(`Tool result (callId=${message.toolCallId}, status=${message.isError ? 'error' : 'success'}):\n${message.text}`)
    }
  }
  return lines.join('\n\n')
}

type ProjectedImagePart = Extract<ProjectedPart, { readonly type: 'image' }>

const IMAGE_MEDIA_TYPES: ReadonlySet<string> = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
])

function rawMessageContent(message: unknown): readonly unknown[] {
  const content = (message as { content?: unknown } | null | undefined)?.content
  return Array.isArray(content) ? content : []
}

function rawContentHasImage(content: readonly unknown[]): boolean {
  return content.some(block => (block as { type?: unknown } | null | undefined)?.type === 'image')
}

function rawRequestHasAnyImage(messages: readonly unknown[]): boolean {
  return messages.some(message => rawContentHasImage(rawMessageContent(message)))
}

/** New image occurrences after the last assistant boundary, ignoring host-offloaded history. */
function rawRequestHasPendingUserImage(messages: readonly unknown[]): boolean {
  let lastAssistant = -1
  for (let index = 0; index < messages.length; index += 1) {
    if ((messages[index] as { role?: unknown } | null | undefined)?.role === 'assistant') lastAssistant = index
  }
  for (let index = lastAssistant + 1; index < messages.length; index += 1) {
    const message = messages[index] as { role?: unknown; content?: unknown } | null | undefined
    if (message?.role !== 'user') continue
    for (const block of rawMessageContent(message)) {
      const entry = block as { type?: unknown; offloaded?: unknown } | null | undefined
      if (entry?.type === 'image' && entry.offloaded !== true) return true
    }
  }
  return false
}

function imageAttachmentRefFor(part: ProjectedImagePart): ImageAttachmentRef {
  return {
    attachmentId: part.attachmentId as ImageAttachmentRef['attachmentId'],
    mediaType: part.mediaType as ImageAttachmentRef['mediaType'],
    width: part.width,
    height: part.height,
    bytes: part.bytes,
  }
}

function offloadedPlaceholderFor(part: ProjectedImagePart): string {
  return offloadedImageText(imageAttachmentRefFor(part))
}

function plannedUserTokens(parts: readonly ProjectedPart[], prefix: string | undefined): ProjectedPart[] {
  const tokens: ProjectedPart[] = []
  let pendingText: string[] = []
  const flush = (): void => {
    if (pendingText.length === 0) return
    tokens.push({ type: 'text', text: pendingText.join('\n') })
    pendingText = []
  }
  for (const part of parts) {
    if (part.type === 'text') {
      pendingText.push(part.text)
      continue
    }
    flush()
    if (part.offloaded === true) tokens.push({ type: 'text', text: offloadedPlaceholderFor(part) })
    else tokens.push(part)
  }
  flush()
  if (tokens.length === 0) tokens.push({ type: 'text', text: '' })
  if (prefix !== undefined) {
    const first = tokens[0]
    if (first?.type === 'text') tokens[0] = { type: 'text', text: `${prefix}${first.text}` }
    else tokens.unshift({ type: 'text', text: prefix })
  }
  return tokens
}

function plannedMessageTokens(
  message: ProjectedMessage,
  userPrefix?: string,
  flattenRoles = false,
): ProjectedPart[] {
  if (message.role === 'user') {
    if (message.parts === undefined) {
      return [{ type: 'text', text: userPrefix === undefined ? message.text : `${userPrefix}${message.text}` }]
    }
    return plannedUserTokens(message.parts, userPrefix)
  }
  if (!flattenRoles) return [{ type: 'text', text: message.text }]
  if (message.role === 'assistant') return [{ type: 'text', text: `Assistant: ${message.text}` }]
  return [{
    type: 'text',
    text: `Tool result (callId=${message.toolCallId}, status=${message.isError ? 'error' : 'success'}):\n${message.text}`,
  }]
}

function joinInputTokenLists(lists: readonly (readonly ProjectedPart[])[]): ProjectedPart[] {
  const out: ProjectedPart[] = []
  for (const rawTokens of lists) {
    let tokens = [...rawTokens]
    if (tokens.length === 0) tokens = [{ type: 'text', text: '' }]
    if (out.length > 0) {
      const previous = out[out.length - 1]
      const first = tokens[0]
      if (previous?.type === 'text' && first?.type === 'text') {
        out[out.length - 1] = { type: 'text', text: `${previous.text}\n\n${first.text}` }
        tokens = tokens.slice(1)
      } else if (previous?.type === 'text') {
        out[out.length - 1] = { type: 'text', text: `${previous.text}\n\n` }
      } else if (first?.type === 'text') {
        tokens[0] = { type: 'text', text: `\n\n${first.text}` }
      } else {
        out.push({ type: 'text', text: '\n\n' })
      }
    }
    out.push(...tokens)
  }
  return out
}

function withTurnContext(surface: TurnSurface, dynamic: DynamicDelivery, body: readonly ProjectedPart[]): ProjectedPart[] {
  const context = [
    turnEnvironmentPreface(surface),
    dynamic.runtime,
    dynamic.time,
  ].filter((part): part is string => part !== undefined && part.length > 0).join('\n\n')
  if (body.length === 0) return [{ type: 'text', text: context }]
  const first = body[0]
  if (first?.type === 'text') {
    return [{ type: 'text', text: `${context}\n\n${first.text}` }, ...body.slice(1)]
  }
  return [{ type: 'text', text: context }, ...body]
}

/** Current-turn environment, dynamic runtime/time, then the projected task body. */
function composeTurnText(surface: TurnSurface, dynamic: DynamicDelivery, body: string): string {
  const parts = [turnEnvironmentPreface(surface)]
  if (dynamic.runtime !== undefined) parts.push(dynamic.runtime)
  if (dynamic.time !== undefined) parts.push(dynamic.time)
  if (body.length > 0) parts.push(body)
  return parts.join('\n\n')
}

function sameBinding(a: PersistedBinding, b: PersistedBinding): boolean {
  return a.threadId === b.threadId
    && a.frontierMessageCount === b.frontierMessageCount
    && a.frontierDigest === b.frontierDigest
    && a.lastAnswerDigest === b.lastAnswerDigest
    && a.lastTurnId === b.lastTurnId
    && a.lastUsed === b.lastUsed
}


/**
 * Freeze the raw request before any await/RPC and reject non-encodable values.
 *
 * The projected v3 frontier is derived later from this immutable clone; the raw
 * preflight preserves the existing NaN/non-finite rejection without hashing raw
 * presentation fields into the v3 digest.
 */
function snapshotRequest(options: GenerateOptions): GenerateOptions {
  let messages: RequestMessage[]
  try {
    messages = structuredClone(options.messages)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new LlmError(`codex-cli: request history cannot be snapshotted (${detail}); refusing to continue`, 'INVALID_REQUEST')
  }
  // Do not enumerate host options: even an unused tools/toolHistory property
  // may be a lazy getter. Only snapshot fields consumed by this adapter.
  const { provider, sessionId, model, reasoningEffort, system, signal, purpose } = options
  const request: GenerateOptions = { provider, sessionId, model, reasoningEffort, system, signal, purpose, messages }
  try {
    assertHistoryEncodable({ system: request.system, messages: request.messages })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new LlmError(`codex-cli: request history cannot be encoded (${detail}); refusing to continue`, 'INVALID_REQUEST')
  }
  return request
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
  // NOTE: the wire schema also allows optional cacheWriteInputTokens and other
  // cache/reasoning counters. Their real multi-turn semantics (and whether
  // `last` and `total` overlap) are not yet established from authorized CLI
  // samples; this mapping intentionally keeps the existing numeric behavior
  // and does not treat the absence of a mapped cache-write bucket as proof
  // that upstream never reports one.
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
    // Current mapping does not emit `cacheWriteTokens`: the schema permits an
    // optional cache-write counter, but the exact relationship among last,
    // total, cacheWrite and reasoning counters still awaits authorized real
    // multi-turn samples. Keep behavior unchanged until that evidence exists;
    // do not claim upstream has no such counter.
  }
}

/** Drive one codex thread as a chat route. */
function abortErrorOf(signal?: AbortSignal): Error {
  const reason = signal?.reason
  if (reason instanceof Error && reason.name === 'AbortError') return reason
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  return error
}

/** Wait without aborting shared work: only this waiter rejects; late results are consumed. */
async function awaitWithSignal<T>(
  factory: () => Promise<T> | T,
  signal?: AbortSignal,
  mapAbort?: () => Error,
  timeoutMs?: number,
): Promise<T> {
  if (signal?.aborted) throw mapAbort?.() ?? abortErrorOf(signal)
  if (timeoutMs !== undefined && timeoutMs <= 0) throw new Error('catalogue wait budget exhausted')
  let started: Promise<T>
  try { started = Promise.resolve(factory()) } catch (error) {
    if (signal?.aborted) throw mapAbort?.() ?? abortErrorOf(signal)
    throw error
  }
  if (signal === undefined && timeoutMs === undefined) return started
  return await new Promise<T>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = (): void => finish(() => reject(mapAbort?.() ?? abortErrorOf(signal)))
    signal?.addEventListener('abort', onAbort, { once: true })
    if (timeoutMs !== undefined) timer = setTimeout(() => finish(() => reject(new Error('catalogue wait budget exhausted'))), timeoutMs)
    started.then(
      value => finish(() => resolve(value)),
      error => finish(() => reject(error)),
    )
    if (signal?.aborted) onAbort()
  })
}

export class CodexChatAdapter extends LlmAdapter {
  private readonly threads = new Map<string, ThreadState>()

  /**
   * Sessions with a turn in flight.
   *
   * Two concurrent streams for one session would both decide "nothing is fresh" and
   * rebuild, so one overlap would orphan two threads and split the answer. Refusing
   * is honest and cheap; queuing would need a fairness policy and an abort path this
   * route does not have.
   */
  private readonly running = new Set<string>()
  /** Model modalities resolved for the prepared call sharing an abort signal. */
  private readonly preparedModalities = new WeakMap<AbortSignal, Map<string, readonly string[] | undefined>>()
  /** Server instances that already observe reverse calls for this adapter. */
  private readonly delegationHandlers = new WeakSet<CodexAppServer>()
  /** Exact active thread/turn scopes allowed to call the declared delegation tools. */
  private readonly delegationScopes = new Set<DelegationScope>()

  constructor(
    private readonly profile: RouteProfile,
    private readonly server: () => CodexAppServer | undefined,
    private readonly catalog: ModelCatalog,
    private readonly runtime: RouteRuntime,
    private readonly idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
    private readonly logger?: { warn(message: string): void; debug?(message: string): void },
  ) {
    super()
  }

  /** Current inactivity budget in milliseconds (observable for diagnostics/tests). */
  get idleBudgetMs(): number {
    return this.idleTimeoutMs
  }

  private delegationAccess(sessionId: string | undefined, ownsTurn?: () => boolean): DelegationAccess | undefined {
    if (sessionId === undefined) return undefined
    try {
      const access = this.runtime.delegation?.(sessionId, ownsTurn)
      return access !== undefined && access.verify() ? access : undefined
    } catch {
      return undefined
    }
  }

  /** Observe `item/tool/call` before AppServer's fixed reverse-request refusal. */
  private ensureDelegationHandler(server: CodexAppServer): void {
    if (this.delegationHandlers.has(server)) return
    this.delegationHandlers.add(server)
    server.onReverseRequest(async (method, params) => {
      if (method !== 'item/tool/call') return undefined
      const threadId = params['threadId']
      const turnId = params['turnId']
      const callId = params['callId']
      const tool = params['tool']
      const namespace = params['namespace']
      if (typeof threadId !== 'string' || typeof turnId !== 'string' || typeof callId !== 'string'
        || callId.length === 0 || typeof tool !== 'string') return undefined
      if (namespace !== undefined && namespace !== null) return undefined
      if (!['dsh_delegate', 'dsh_list_subagent_models', 'dsh_list_agents', 'dsh_send_message'].includes(tool)) return undefined
      const scope = [...this.delegationScopes].find(candidate => candidate.server === server && candidate.threadId === threadId)
      if (scope === undefined) return undefined
      if (!scope.access.tools.some(declared => declared.name === tool)) {
        return { success: false, errorMessage: '该 DSH 工具未向当前主会话声明。' }
      }
      if (scope.closed || scope.turnId !== turnId || !server.running) {
        return { success: false, errorMessage: '委派调用已过期或不属于当前回合。' }
      }
      if (!scope.access.verify()) {
        return { success: false, errorMessage: '委派能力或主会话已变更，请刷新后重试。' }
      }
      if (scope.seen.has(callId)) {
        return { success: false, errorMessage: '重复的委派调用已拒绝，请勿重复派发。' }
      }
      // Claim the internal call identity synchronously, before any host approval or spawn.
      scope.seen.add(callId)
      try {
        return await scope.access.invoke(tool, params['arguments'], scope.signal, callId)
      } catch (error) {
        return { success: false, errorMessage: error instanceof Error ? error.message : '委派调用失败。' }
      }
    })
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: this.profile.displayName }
  }

  private modalityKey(provider: string, model: string): string {
    return `${provider}\u0000${model}`
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const resolved = await this.resolveModel(provider, model, signal)
    if (signal !== undefined) {
      let map = this.preparedModalities.get(signal)
      if (map === undefined) {
        map = new Map()
        this.preparedModalities.set(signal, map)
      }
      map.set(this.modalityKey(provider, model), resolved.inputModalities === undefined ? undefined : [...resolved.inputModalities])
    }
    return { model: resolved, stream: options => this.stream(options) }
  }

  private frozenModalities(
    signal: AbortSignal | undefined,
    provider: string,
    model: string,
  ): { readonly known: boolean; readonly modalities?: readonly string[] } {
    if (signal === undefined) return { known: false }
    const map = this.preparedModalities.get(signal)
    const key = this.modalityKey(provider, model)
    if (map === undefined || !map.has(key)) return { known: false }
    return { known: true, modalities: map.get(key) }
  }

  private imageReaderNow(): RouteImageReader | undefined {
    try {
      const reader = this.runtime.imageReader?.()
      return reader !== undefined && typeof reader.readImage === 'function' ? reader : undefined
    } catch { return undefined }
  }

  private currentModelSupportsImages(provider: string, model: string): boolean {
    return this.resolveCatalogModel(provider, model)?.inputModalities?.includes('image') === true
  }

  private resolveCatalogModel(provider: string, model: string): LlmResolvedModelInfo | undefined {
    const resolve = (this.catalog as { resolve?: unknown }).resolve
    return typeof resolve === 'function' ? this.catalog.resolve(provider, model) : undefined
  }

  private visibleModelInfo<T extends LlmModelInfo>(info: T): T {
    if (info.inputModalities?.includes('image') !== true || this.imageReaderNow() !== undefined) return info
    return { ...info, inputModalities: ['text'] }
  }

  /**
   * Pre-projection waterfall check for owned routes. Pure text never consults
   * the catalogue; old images and tool history are left to projection. Only a
   * pending new user image needs a currently deliverable image-capable route.
   */
  preflightRawRequest(options: GenerateOptions): LlmError | undefined {
    const messages = Array.isArray(options.messages) ? options.messages : []
    if (options.purpose !== undefined) {
      if (!rawRequestHasAnyImage(messages)) return undefined
      return new LlmError(
        'codex-cli: image content is not supported in auxiliary requests and will not be dropped',
        'INVALID_REQUEST',
      )
    }
    if (!rawRequestHasAnyImage(messages)) return undefined
    if (!rawRequestHasPendingUserImage(messages)) return undefined
    if (options.signal?.aborted === true) {
      return new LlmError('codex-cli: request aborted before image dispatch', 'ABORTED')
    }
    if (this.imageReaderNow() === undefined) {
      return new LlmError('codex-cli: image attachments are unavailable; refusing to send new images', 'INVALID_REQUEST')
    }
    const provider = options.provider ?? this.profile.provider
    const frozen = this.frozenModalities(options.signal, provider, options.model)
    const supported = frozen.known
      ? frozen.modalities?.includes('image') === true
      : this.currentModelSupportsImages(provider, options.model)
    if (!supported) {
      return new LlmError(
        `codex-cli: model "${options.model}" does not accept image input; refusing to send new images`,
        'MODEL_UNSUPPORTED',
      )
    }
    return undefined
  }

  override providerRetryPolicy(): ResolvedRetryPolicy {
    // No automatic provider retry on any route: Codex native tools may have
    // executed before a transport/ack/failure is observed, and a retry of the
    // same request can repeat those side effects. Explicit user retries and
    // the CLI's own in-turn retry frames remain untouched.
    return resolveRetryPolicy({
      mode: 'normal',
      maxRetries: 0,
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
    if (this.profile.builtin && provider !== this.profile.provider) throw new LlmError('codex-cli: wrong model provider', 'MODEL_UNSUPPORTED')
    // Only legacy/custom agent-mode routes remain hidden.
    if (this.profile.mode === 'agent') return []
    // Serving an empty snapshot would make the whole provider disappear from a
    // selector, so the first call waits (bounded) for the catalogue instead.
    // Startup and the first catalogue read share one bounded budget so a hung
    // child cannot park the settings surface beyond the documented timeout.
    const budget = this.runtime.catalogWaitMs?.() ?? 6000
    const deadline = Date.now() + Math.max(1, budget)
    const bounded = async <T>(start: (remainingMs?: number) => Promise<T>, waitSignal?: AbortSignal): Promise<T> => {
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw new Error('catalogue wait budget exhausted')
      return await awaitWithSignal(() => start(remaining), waitSignal, undefined, remaining)
    }
    const pending = this.runtime.pendingSettingsRefresh?.()
    if (pending !== undefined) {
      let resolved = false
      try { resolved = await bounded(() => pending) } catch { resolved = false }
      const pendingSnapshot = typeof (this.catalog as { snapshot?: unknown }).snapshot === 'function'
        ? this.catalog.snapshot() : undefined
      let fresh = resolved && (pendingSnapshot === undefined || (pendingSnapshot.fresh && pendingSnapshot.complete))
      if (!fresh) {
        // The old Promise alone is not proof: it may belong to a retired source or
        // an older generation. Start/reuse the configured child and require a fresh
        // complete snapshot from the current source under the same caller budget.
        try {
          await bounded(() => Promise.resolve(this.runtime.ensureServer?.()))
          await bounded(remaining => this.catalog.refresh(Math.max(1, (remaining ?? 1) - 1)))
          const now = typeof (this.catalog as { snapshot?: unknown }).snapshot === 'function' ? this.catalog.snapshot() : undefined
          fresh = now === undefined || (now.fresh && now.complete)
        } catch { fresh = false }
      }
      if (!fresh) throw new LlmError('codex-cli: the model catalogue could not be refreshed', 'SERVER')
      this.runtime.clearSettingsRefresh?.(pending)
    }
    const before = this.profile.builtin ? this.catalog.snapshot() : undefined
    if (before ? !before.fresh || !before.complete : this.catalog.current().length === 0) {
      try {
        await bounded(() => Promise.resolve(this.runtime.ensureServer?.()))
        await bounded(async remaining => {
          const wait = Math.max(1, (remaining ?? 1) - 1)
          if (!before) return this.catalog.ensureFilled(wait)
          const current = this.catalog.snapshot()
          if (!current.fresh || !current.complete) await this.catalog.refresh(wait)
        })
      } catch { /* classify the current snapshot below, never synthesize models */ }
    }
    if (this.profile.builtin) {
      const snapshot = this.catalog.snapshot()
      if (!snapshot.complete || !snapshot.fresh) throw new LlmError('codex-cli: cannot verify the current model catalogue', 'SERVER')
      if (snapshot.status === 'empty' || snapshot.status === 'all-hidden') return []
    }
    const enabled = this.runtime.enabledModels()
    const restricted = enabled.length > 0 ? new Set(enabled) : undefined
    const served = this.catalog.current()
      .filter(entry => restricted === undefined || restricted.has(entry.info.id))
      .map(entry => this.visibleModelInfo({ ...entry.info, provider }))
    if (served.length > 0) return served
    // Nothing served means one of two very different things, and they must not answer the
    // same way. If the CLI has reported nothing at all, the route cannot work: standing in
    // with the ids the settings name would keep the selector green while every turn fails,
    // which is worse than disappearing. Failing here is what lets the settings panel say
    // "not answering" instead of claiming a working route.
    if (this.catalog.current().length === 0) {
      throw new LlmError('codex-cli: the CLI has not reported any models', 'SERVER')
    }
    // The CLI is healthy but the real catalogue and the enabled scope have no
    // intersection. Never synthesize ghost rows from setting ids: a historical or
    // unknown id must not appear as an available public model. The settings panel
    // keeps its own display and can recover through a real confirmed model.
    return []
  }

  override async resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    if (signal?.aborted) throw abortErrorOf(signal)
    if (this.profile.builtin && provider !== this.profile.provider) throw new LlmError('codex-cli: wrong model provider', 'MODEL_UNSUPPORTED')
    const strictCatalog = this.profile.builtin || this.profile.mode === 'agent'
    if (strictCatalog) this.assertModelEnabled(model)
    // Exact-model metadata is consulted before a turn starts. Cold warm-up is
    // bounded by the same live catalogue wait budget as listModels; a stale or
    // unverifiable catalogue must not be reported as proof that a selected model
    // is absent from the CLI.
    const snapshotOf = (): CatalogSnapshot | undefined =>
      typeof (this.catalog as { snapshot?: unknown }).snapshot === 'function'
        ? (this.catalog as unknown as { snapshot(): CatalogSnapshot }).snapshot()
        : undefined
    const confirmed = (snapshot: CatalogSnapshot | undefined): boolean =>
      snapshot === undefined ? !this.profile.builtin
        : (snapshot.fresh && (!this.profile.builtin || snapshot.complete) && (snapshot.status === 'ready' || snapshot.status === 'empty' || snapshot.status === 'all-hidden'))
    const initialSnapshot = strictCatalog ? snapshotOf() : undefined
    const cold = this.catalog.current().length === 0 && !(this.profile.builtin && confirmed(initialSnapshot))
    const strictRefresh = strictCatalog && !cold && !confirmed(initialSnapshot)
      && (initialSnapshot?.status === 'stale' || initialSnapshot?.status === 'refreshing')
    if (cold || strictRefresh) {
      const budget = this.runtime.catalogWaitMs?.() ?? 6000
      const deadline = Date.now() + Math.max(1, budget)
      const bounded = async <T>(start: (remainingMs?: number) => Promise<T>, waitSignal?: AbortSignal): Promise<T> => {
        const remaining = deadline - Date.now()
        if (remaining <= 0) throw new Error('catalogue wait budget exhausted')
        return await awaitWithSignal(() => start(remaining), waitSignal, undefined, remaining)
      }
      try {
        await bounded(() => this.runtime.ensureServer(), signal)
        if (strictCatalog && !cold) {
          await bounded(async remaining => {
            // A background refresh may have completed while ensureServer resolved;
            // never replace a newly confirmed catalogue or reload a partial one.
            const current = snapshotOf()
            if (confirmed(current)) return
            if (current !== undefined && current.status !== 'stale' && current.status !== 'refreshing' && current.status !== 'not-ready') return
            await this.catalog.refresh(Math.max(1, (remaining ?? 1) - 1), { signal })
          }, signal)
        } else if (!this.profile.builtin || !confirmed(snapshotOf())) {
          // Startup may already have confirmed a complete empty catalogue.
          await bounded(remaining => this.catalog.ensureFilled(Math.max(1, (remaining ?? 1) - 1), signal), signal)
        }
      } catch (error) {
        if (signal?.aborted) throw abortErrorOf(signal)
        if (strictCatalog) {
          throw error instanceof LlmError
            ? error
            : new LlmError(`codex-cli: model catalog is unavailable: ${describe(error)}`, 'SERVER')
        }
        // Keep the unknown-model fallback below for legacy chat.
      }
    }
    if (signal?.aborted) throw abortErrorOf(signal)
    if (strictCatalog) {
      // The enabled scope may have changed while the catalogue wait was pending.
      // Keep the entry fast reject, and recheck before returning a confirmed model.
      this.assertModelEnabled(model)
      if (!confirmed(snapshotOf())) {
        throw new LlmError(
          `codex-cli: model catalog is unavailable; cannot verify model "${model}" against the current Codex CLI`,
          'SERVER',
        )
      }
      const strict = this.catalog.resolve(provider, model)
      if (strict !== undefined) return Promise.resolve(this.visibleModelInfo(strict))
      throw new LlmError(
        `codex-cli: model "${model}" is not in the Codex catalog; choose an available model`,
        'MODEL_UNSUPPORTED',
      )
    }
    const resolved = this.catalog.resolve(provider, model)
    if (resolved !== undefined) return Promise.resolve(this.visibleModelInfo(resolved))
    // An unknown id still routes on legacy/custom chat: catalog membership is advisory there.
    return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text'] })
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

  /** Revalidate the frozen request, never reclassify a session across awaits. */
  private dispatchRequest(request: GenerateOptions, surface: TurnSurface): DispatchRequest {
    const { sessionId, model, reasoningEffort } = request
    const identity = sessionId === undefined ? undefined : this.runtime.sessionIdentity?.(sessionId)
    // Capture ownership before any waits. A delayed CLI ACK cannot tell us
    // which DSH turn originated this request. Never adopt a later boundary.
    const readTurn = (): number | undefined => {
      if (sessionId === undefined || request.purpose !== undefined) return undefined
      try {
        const turn = this.runtime.sessionTurn?.(sessionId)
        return turn !== undefined && Number.isInteger(turn) && turn > 0 ? turn : undefined
      } catch { return undefined }
    }
    const dshTurn = readTurn()
    const ownsTurn = (): boolean => {
      if (sessionId === undefined) return true
      if (this.runtime.sessionIdentity && (identity == null || this.runtime.sessionIdentity(sessionId) !== identity)) return false
      return dshTurn === undefined || readTurn() === dshTurn
    }
    const source = this.profile.builtin ? this.catalog.snapshot() : undefined
    const verifyDispatch = (imagesRequired = false): void => {
      if (!ownsTurn()) throw new LlmError('codex-cli: session or turn changed before dispatch', 'INVALID_REQUEST')
      if (sessionId !== undefined && this.runtime.sessionIdentity !== undefined) {
        const current = this.resolveSurface(request)
        if (current.cwd !== surface.cwd || current.mode !== surface.mode) {
          throw new LlmError('codex-cli: session or workspace policy changed before dispatch', 'INVALID_REQUEST')
        }
      }
      let info: LlmResolvedModelInfo | undefined
      if (source !== undefined) {
        this.assertModelEnabled(model)
        const now = this.catalog.snapshot()
        if (!now.complete || !now.fresh || now.instanceId !== source.instanceId || now.sourceEpoch !== source.sourceEpoch) {
          throw new LlmError('codex-cli: the current model catalogue cannot be verified; refresh and retry', 'SERVER')
        }
        info = this.resolveCatalogModel(this.profile.provider, model)
        if (!info) throw new LlmError('codex-cli: the selected model is no longer available', 'MODEL_UNSUPPORTED')
        if (reasoningEffort !== undefined && !info.reasoning?.efforts.some(e => e.id === reasoningEffort)) {
          throw new LlmError('codex-cli: unsupported reasoning effort for this model', 'UNSUPPORTED_REASONING_EFFORT')
        }
      } else {
        info = this.resolveCatalogModel(this.profile.provider, model)
      }
      if (imagesRequired) {
        if (this.imageReaderNow() === undefined) {
          throw new LlmError(
            'codex-cli: image attachments are unavailable; refusing to send images',
            'INVALID_REQUEST',
          )
        }
        if (info?.inputModalities?.includes('image') !== true) {
          throw new LlmError(
            `codex-cli: model "${model}" does not accept image input; refusing to send images`,
            'MODEL_UNSUPPORTED',
          )
        }
      }
    }
    const intent = this.profile.builtin && sessionId && request.purpose === undefined
      ? this.runtime.speed?.()?.capture(identity as Session) : undefined
    return { ...request, dshTurn, ownsTurn, verifyDispatch, intent }
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const streamAbort = (): LlmError => new LlmError('codex-cli: request aborted before dispatch', 'ABORTED')
    if (options.signal?.aborted) throw streamAbort()
    if (this.profile.builtin && options.provider !== undefined && options.provider !== this.profile.provider) {
      throw new LlmError('codex-cli: wrong model provider', 'MODEL_UNSUPPORTED')
    }
    this.assertModelEnabled(options.model)
    // Auxiliary calls can carry the same sessionId as a chat, but never own its
    // binding, pool slot, epoch lock or delete rights. Branch before touching any
    // of them so a busy chat cannot block a helper (or be blocked by one).
    if (options.purpose !== undefined) {
      yield* this.runAuxiliary(options)
      return
    }
    const sessionId = options.sessionId
    const sectionState = this.runtime.threadSectionState
    const sectionGuard = sessionId !== undefined && sectionState !== undefined ? SectionGuard.capture(sectionState) : undefined
    const sessionRole = sessionId === undefined ? undefined : this.runtime.sessionRole?.(sessionId)
    if (sessionId !== undefined && (this.profile.builtin || this.runtime.sessionIdentity !== undefined)
      && (sessionRole === undefined || !['ordinary', 'subagent', 'side', 'rewind'].includes(sessionRole))) {
      throw new LlmError('codex-cli: session identity is unavailable', 'INVALID_REQUEST')
    }
    const delegated = sessionRole === 'subagent'
    const syncEligible = this.profile.builtin && sessionId !== undefined
      && (sessionRole === 'ordinary' || sessionRole === 'subagent')
    if (this.profile.mode === 'agent' && !delegated) {
      throw new LlmError(
        'codex-cli-agent accepts only DSH subagent sessions; ordinary and sessionless requests are not supported on this route',
        'INVALID_REQUEST',
      )
    }
    const coordinator = this.runtime.sessionCoordinator
    let lease: SessionLease | undefined
    if (sessionId !== undefined) {
      if (this.running.has(sessionId)) {
        throw new LlmError(
          'codex-cli: a turn is already running for this session; wait for it to finish or abort it',
          'INVALID_REQUEST',
        )
      }
      if (coordinator !== undefined) {
        lease = coordinator.tryEnter(sessionId)
        if (lease === undefined) {
          throw new LlmError(
            'codex-cli: a turn is already running for this session; wait for it to finish or abort it',
            'INVALID_REQUEST',
          )
        }
      }
      this.running.add(sessionId)
      if (syncEligible) this.runtime.titleSync?.beginTurn(sessionId)
    }
    try {
      if (options.signal?.aborted) throw streamAbort()
      const request = snapshotRequest(options)
      const injectThirdPartyProfile = this.runtime.injectThirdPartyProfile?.() ?? false
      // Pin the Session and turn before even an asynchronous catalog read.
      const surface = this.resolveSurface(request)
      const baseDispatch = this.dispatchRequest(request, surface)
      // Only an online OpenAI ordinary root main session in a real DSH turn may
      // receive the declared delegation tools. Capability and tools share this
      // single per-request decision; everything else keeps the ordinary prefix.
      const access = this.profile.builtin && this.profile.mode !== 'agent' && sessionRole === 'ordinary'
        && sessionId !== undefined && baseDispatch.dshTurn !== undefined && baseDispatch.ownsTurn()
        ? this.delegationAccess(sessionId, baseDispatch.ownsTurn) : undefined
      const dispatch: DispatchRequest = access === undefined ? baseDispatch : {
        ...baseDispatch,
        delegation: access,
        verifyDispatch: (imagesRequired?: boolean) => {
          baseDispatch.verifyDispatch(imagesRequired)
          if (!access.verify()) {
            throw new LlmError('codex-cli: delegation capability changed before dispatch', 'INVALID_REQUEST')
          }
        },
      }
      const parent = this.profile.builtin && sessionId && sessionRole === 'ordinary'
        && request.messages.some(m => m.role === 'user' &&
          (m.source?.kind === 'agent-message' || m.source?.kind === 'subagent-settled'))
        ? this.runtime.sessionIdentity?.(sessionId) as Session | undefined : undefined
      const tasks = parent ? await readTasks(parent).catch(() => undefined) : undefined
      let projected: ProjectedChatRequest
      try {
        projected = projectChatRequest(request, {
          tasks,
          sessionRole: sessionId === undefined ? 'ordinary' : sessionRole,
          injectThirdPartyProfile,
          route: this.profile.builtin ? 'unified' : this.profile.mode ?? 'chat',
          delegation: access !== undefined,
          continuation: access?.continuation === true,
        })
      } catch (error) {
        projectionFailure(error)
      }
      const initial = classifyTurnInput(projected)
      if (initial === 'reminder-only' || initial === 'no-content') throw noTaskError(initial)
      if (rawRequestHasPendingUserImage(request.messages)) {
        if (request.signal?.aborted === true) {
          throw new LlmError('codex-cli: request aborted before image dispatch', 'ABORTED')
        }
        if (this.imageReaderNow() === undefined) {
          throw new LlmError('codex-cli: image attachments are unavailable; refusing to send new images', 'INVALID_REQUEST')
        }
        const provider = request.provider ?? this.profile.provider
        if (!this.currentModelSupportsImages(provider, request.model)) {
          throw new LlmError(
            `codex-cli: model "${request.model}" does not accept image input; refusing to send new images`,
            'MODEL_UNSUPPORTED',
          )
        }
      }
      if (this.profile.builtin) await this.resolveModel(this.profile.provider, request.model, request.signal)
      if (coordinator !== undefined && sessionId !== undefined) {
        await awaitWithSignal(() => this.runtime.bindingsReady?.(), options.signal, streamAbort)
        if (options.signal?.aborted) throw streamAbort()
        this.syncSessionFromCoordinator(sessionId, coordinator)
      }
      let server = await awaitWithSignal(() => this.runtime.ensureServer(), options.signal, streamAbort)
      if (options.signal?.aborted) throw streamAbort()
      let executionRelease: (() => void) | undefined
      if (typeof (server as { tryAcquireExecution?: unknown }).tryAcquireExecution === 'function') {
        const acquire = server as unknown as { tryAcquireExecution(): (() => void) | undefined }
        executionRelease = acquire.tryAcquireExecution()
        if (executionRelease === undefined) {
          server = await awaitWithSignal(() => this.runtime.ensureServer(), options.signal, streamAbort)
          if (options.signal?.aborted) throw streamAbort()
          executionRelease = (server as unknown as { tryAcquireExecution?: () => (() => void) | undefined }).tryAcquireExecution?.()
          if (executionRelease === undefined) throw new LlmError('codex-cli: the selected app-server is isolated and cannot accept this turn', 'TRANSPORT')
        }
      }
      try { yield* this.runTurn(server, dispatch, surface, projected, delegated, sectionGuard, syncEligible) }
      finally {
        executionRelease?.()
        if (this.runtime.placementManager !== undefined && sessionId !== undefined && sectionGuard !== undefined) this.runtime.placementManager.releaseAuthority?.(sessionId, sectionGuard)
      }
    } finally {
      if (syncEligible && sessionId !== undefined) this.runtime.titleSync?.endTurn(sessionId)
      if (sessionId !== undefined) this.running.delete(sessionId)
      if (lease !== undefined) coordinator?.leave(lease)
    }
  }

  /**
   * One auxiliary-purpose request: preserve its producer system/messages, force
   * a fresh read-only ephemeral thread, add only this turn's environment note,
   * and never consult the chat pool or touch a chat binding.
   */
  private async * runAuxiliary(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const signal = options.signal
    const aborted = (): LlmError => new LlmError('codex-cli: request aborted before dispatch', 'ABORTED')
    if (signal?.aborted) throw aborted()
    const request = snapshotRequest(options)
    let auxiliary
    try {
      auxiliary = projectAuxiliaryRequest(request)
    } catch (error) {
      projectionFailure(error)
    }
    if (auxiliary.text.length === 0) {
      throw new LlmError('codex-cli: the request carries no user message', 'INVALID_REQUEST')
    }
    // The session still names the directory to use — a missing or invalid
    // surface must fail, not fall back to the deployment directory. Helper
    // work never adopts the session's write policy.
    const resolved = this.resolveSurface(request)
    const surface: TurnSurface = { mode: 'read-only', cwd: resolved.cwd }
    const dispatch = this.dispatchRequest(request, resolved)
    if (this.profile.builtin) await this.resolveModel(this.profile.provider, request.model, signal)
    if (signal?.aborted) throw aborted()
    let server = await awaitWithSignal(() => this.runtime.ensureServer(), signal, aborted)
    if (signal?.aborted) throw aborted()
    let executionRelease: (() => void) | undefined
    if (typeof (server as { tryAcquireExecution?: unknown }).tryAcquireExecution === 'function') {
      executionRelease = (server as unknown as { tryAcquireExecution(): (() => void) | undefined }).tryAcquireExecution()
      if (executionRelease === undefined) {
        server = await awaitWithSignal(() => this.runtime.ensureServer(), signal, aborted)
        if (signal?.aborted) throw aborted()
        executionRelease = (server as unknown as { tryAcquireExecution?: () => (() => void) | undefined }).tryAcquireExecution?.()
        if (executionRelease === undefined) throw new LlmError('codex-cli: the selected app-server is isolated and cannot accept auxiliary work', 'TRANSPORT')
      }
    }
    try {
      const { threadId } = await this.startThread(server, dispatch, signal, surface, true, auxiliary.baseInstructions)
      yield* this.executeTurn(server, dispatch, {
        mode: 'auxiliary',
        threadId,
        text: composeTurnText(surface, {}, auxiliary.text),
        surface,
      })
    } finally { executionRelease?.() }
  }

  /** The body of one turn, guarded by the per-session lock in `stream`. */
  private async * runTurn(
    server: CodexAppServer,
    options: DispatchRequest,
    surface: TurnSurface,
    projected: ProjectedChatRequest,
    delegated: boolean,
    sectionGuard?: SectionGuard,
    syncEligible = false,
  ): AsyncIterable<StreamChunk> {
    const signal = options.signal
    signal?.throwIfAborted()
    if (options.delegation !== undefined) this.ensureDelegationHandler(server)

    const placement = this.runtime.placementManager
    if (placement !== undefined && options.sessionId !== undefined) {
      await placement.beforeTurn(server, options.sessionId, this.runtime.threadSection?.() ?? '', sectionGuard, this.runtime.threadSectionState)
      if (signal?.aborted) throw new LlmError('codex-cli: request aborted after pre-turn placement', 'ABORTED')
      this.assertCoordinatorWritable(options.sessionId)
    }
    const priorManaged = placement !== undefined && options.sessionId !== undefined
      ? placement.captureManagedTarget(options.sessionId)
      : undefined
    // The binding comes first: which thread this turn runs on decides how much of the
    // transcript the turn has to carry. Deciding the payload first and patching it
    // afterwards is how a session ends up appending an increment to a thread that has
    // no history.
    options.verifyDispatch()
    const bound = await this.bindThread(server, options, signal, surface, projected.history.baseInstructions, sectionGuard, undefined, syncEligible)
    const state = bound.state
    const pending = this.turnPlan(projected, state, surface, options.messages)
    const input = await this.prepareTurnInput(pending, options, signal)
    const priorCommitted = state?.committed
    const generation = this.runtime.sessionCoordinator?.serverGeneration(server)
    let threadId: string
    let binding: ThreadState | undefined = state
    if (!bound.opened && (pending.rebuild || state?.threadId === undefined)) {
      const opened = await this.openThread(server, options, signal, surface, projected.history.baseInstructions, priorCommitted, sectionGuard, this.runtime.threadSectionState)
      threadId = opened.threadId
      binding = opened.binding
      if (binding !== undefined && generation !== undefined) binding.serverGeneration = generation
    } else {
      threadId = state!.threadId
    }
    let turnReturned = false
    try {
      const speed = options.intent && this.runtime.speed?.()
      const resolveTier = speed && options.intent && binding?.speedThread
        ? await speed.prepare(options.intent, server, options.model, binding.speedThread, surface.cwd, signal)
        : undefined
      this.assertCoordinatorWritable(options.sessionId)
      yield* this.executeTurn(server, { ...options, resolveTier }, {
        mode: delegated ? 'agent' : 'chat',
        threadId,
        text: pending.text,
        ...input === undefined ? {} : { input },
        surface,
        ...binding === undefined ? {} : { binding, bindingKey: options.sessionId },
        frontier: projected.frontier,
        ...sectionGuard === undefined ? {} : { sectionGuard },
        syncEligible,
        ...options.delegation === undefined ? {} : { delegation: options.delegation },
      })
      turnReturned = true
    } finally {
      if (placement !== undefined && options.sessionId !== undefined && priorManaged !== undefined && threadId !== priorManaged.threadId) {
        const committed = turnReturned && binding !== undefined && binding.threadId === threadId && binding.dirty === false
        if (!committed) {
          try {
            const noted = await placement.recordUnconfirmedCandidate({ sessionId: options.sessionId, candidateThreadId: threadId, expected: priorManaged })
            if (!noted.ok) this.logger?.warn(`codex-cli: replacement candidate was not confirmed and its diagnostic was not persisted (${noted.detail ?? 'not recorded'})`)
          } catch (error) {
            this.logger?.warn(`codex-cli: replacement candidate diagnostic failed: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
    }
  }

  /**
   * The shared turn engine. It knows only the explicit execution facts it is
   * given: it never looks up `this.threads`, never touches the per-session lock,
   * and owns no presentation authority of its own. Ordinary chat supplies its
   * binding so the persistence coordinator can commit binding+placement; a
   * helper supplies none, so it cannot dirty or commit, and its timeout cannot
   * take the shared child down.
   */
  private async * executeTurn(
    server: CodexAppServer,
    options: DispatchRequest,
    execution: TurnExecution,
  ): AsyncIterable<StreamChunk> {
    const { threadId, surface, binding, bindingKey, frontier } = execution
    const turnInput: readonly TurnStartInputPart[] = execution.input
      ?? [{ type: 'text', text: execution.text, text_elements: [] }]
    const agentMode = execution.mode === 'agent'
    const collectActivity = execution.mode !== 'auxiliary' && this.runtime.activity !== undefined
    const answers = new AgentAnswerCollector()
    const signal = options.signal
    const isAborted = (): boolean => signal?.aborted === true
    // A fresh chat thread is already in the pool before this point. If the
    // caller aborted while it was being filed, it is still uncommitted and must
    // stay dirty so the next attempt rebuilds instead of appending to it.
    if (binding !== undefined) {
      if (bindingKey !== undefined) this.runtime.sessionCoordinator?.markAttemptDirty(bindingKey, binding.threadId)
      binding.dirty = true
    }
    signal?.throwIfAborted()
    let text = ''
    let usage: TokenUsage | undefined
    let terminal: FinishReason | undefined
    let failure: unknown
    let activityTurn: {
      readonly sessionId: string
      readonly turn: number
      readonly codexThreadId: string
      readonly codexTurnId: string
    } | undefined
    let activityFinished = false
    let codexHasSteps = false
    // The exact current connection/thread/turn scope for declared delegation tools.
    // It is closed on any terminal frame, abort, transport close, or stream exit.
    let delegationScope: DelegationScope | undefined
    let delegationAbort: AbortController | undefined
    const closeDelegation = (): void => {
      if (delegationScope !== undefined && !delegationScope.closed) {
        delegationScope.closed = true
        delegationAbort?.abort()
        this.delegationScopes.delete(delegationScope)
      }
    }

    const recordActivityStep = (item: unknown): void => {
      const sink = this.runtime.activity
      if (!sink || !activityTurn) return
      const step = activityStepFromItem(item)
      if (!step) return
      try {
        // A short turn can finish before even the first store write is visible.
        if (sink.step({ ...activityTurn, step, at: Date.now() }) !== false) codexHasSteps = true
      } catch (error) {
        this.logger?.warn(`codex-cli: agent activity sink failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    const finishActivity = (state: Exclude<ActivityTurnState, 'running'>, at: number): void => {
      if (!collectActivity || activityTurn === undefined || activityFinished) return
      activityFinished = true
      try {
        this.runtime.activity?.finishTurn({ ...activityTurn, state, at })
      } catch (error) {
        this.logger?.warn(`codex-cli: agent activity sink failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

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
     * The latest read-state receipt observed for this exact thread during this
     * turn. It is never reused by a later turn and is only consumed after the
     * matching binding commit succeeds.
     */
    const trackReadState = execution.syncEligible === true
    let readStateReceipt: { readonly turnId: string; readonly revision: string } | undefined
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
          if (done) return
          const itemId = params['itemId']
          const delta = params['delta']
          if (typeof itemId === 'string' && typeof delta === 'string') answers.noteDelta(itemId, delta)
          return
        }
        case 'item/completed': {
          if (done) return
          const item = params['item']
          if (typeof item !== 'object' || item === null) return
          const value = item as Record<string, unknown>
          if (value['type'] === 'agentMessage') {
            const itemId = value['id']
            const completedText = value['text']
            if (typeof itemId === 'string' && typeof completedText === 'string') {
              const phase = agentMessagePhase(value['phase'])
              answers.noteCompleted(itemId, completedText, phase)
            }
          }
          recordActivityStep(item)
          return
        }
        case 'item/started': {
          if (done) return
          const startedItem = params['item']
          const startedRecord = typeof startedItem === 'object' && startedItem !== null ? startedItem as Record<string, unknown> : undefined
          if (startedRecord?.['type'] === 'agentMessage' && typeof startedRecord['id'] === 'string') {
            answers.noteStarted(startedRecord['id'], agentMessagePhase(startedRecord['phase']))
          }
          recordActivityStep(startedItem)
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
          const completed = params['turn'] as { id?: unknown; status?: unknown; error?: unknown; items?: unknown; itemsView?: unknown } | undefined
          // `TurnCompletedNotification` requires `turn.id`, so a completion without one is
          // not ours to act on. Accepting it was the old fail-open: the per-session lock
          // made it look harmless, but a late completion from an interrupted turn would end
          // the turn that replaced it and truncate the answer.
          if (activeTurnId === undefined || completed?.id !== activeTurnId) return
          done = true
          closeDelegation()
          const status = completed?.status
          if (status === 'completed') {
            const view = answerTerminalView(completed?.itemsView)
            if (view === 'full') answers.noteTerminal(answerSnapshotItems(completed?.items), view)
            const conflict = answers.conflictReason
            if (conflict !== undefined) {
              terminal = {
                kind: 'error',
                failure: {
                  message: withPostDispatchHintText(`codex-cli: ${conflict}`),
                  code: 'MALFORMED_RESPONSE',
                },
              }
            } else terminal = { kind: 'stop' }
          }
          else if (status === 'interrupted') {
            terminal = {
              kind: 'aborted',
              failure: { message: 'codex-cli: turn interrupted', code: 'ABORTED' },
            }
          } else {
            const message = `codex-cli: turn ${String(status)}: ${codexErrorDiagnostic(completed?.error)}`
            terminal = {
              kind: 'error',
              failure: {
                message: dispatched ? withPostDispatchHintText(message) : message,
                code: 'SERVER',
              },
            }
          }
          wake?.()
          return
        }
        case 'transport/closed': {
          // The child is gone: end the turn now instead of waiting out the idle
          // budget for notifications that can never arrive.
          closeDelegation()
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
            closeDelegation()
            if (failure === undefined) {
              failure = `error notification: ${codexErrorDiagnostic(params['error'])}`
            }
            wake?.()
          }
          return
        }
        default:
      }
    }
    /** Set when an interrupt has already been sent, so it is never sent twice. */
    let interrupted = false
    /** When an abort started waiting for the CLI's terminal frame, if it did. */
    let abortDeadlineAt: number | undefined
    const interrupt = (): void => {
      if (interrupted || activeTurnId === undefined || done) return
      interrupted = true
      void server.request('turn/interrupt', { threadId, turnId: activeTurnId }, undefined)
        .catch(() => { /* the turn may already be gone */ })
    }
    const onAbort = (): void => {
      if (done) return
      closeDelegation()
      interrupt()
      abortDeadlineAt ??= Date.now() + Math.min(this.idleTimeoutMs, ABORT_GRACE_MS)
      wake?.()
    }

    let unsubscribe: (() => void) | undefined
    let turnId: string | undefined
    let dispatched = false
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
        if (method === 'thread/readState/changed') {
          if (!trackReadState || params['threadId'] !== threadId) return
          readStateReceipt = undefined
          const readState = params['readState']
          if (typeof readState !== 'object' || readState === null) return
          const state = readState as Record<string, unknown>
          const revision = state['revision']
          const firstUnread = state['firstUnread']
          if (typeof revision !== 'string' || revision.length === 0) return
          if (typeof firstUnread !== 'object' || firstUnread === null) return
          const unread = firstUnread as Record<string, unknown>
          if (unread['type'] !== 'turn' || typeof unread['turnId'] !== 'string' || unread['turnId'].length === 0) return
          readStateReceipt = { turnId: unread['turnId'], revision }
          return
        }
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
      const bufferedTerminalIds = (): readonly string[] => {
        const ids: string[] = []
        for (const [method, params] of early) {
          if (method !== 'turn/completed') continue
          const turn = params['turn'] as { id?: unknown; status?: unknown } | undefined
          const status = typeof turn?.status === 'string' ? turn.status : ''
          if (typeof turn?.id === 'string' && turn.id.length > 0 && (status === 'completed' || status === 'interrupted' || status === 'failed')) ids.push(turn.id)
        }
        return ids
      }
      turnId = await this.startTurn(
        server, threadId, turnInput, options, signal, surface, binding, execution.mode !== 'auxiliary',
        () => { if (execution.mode !== 'auxiliary') dispatched = true },
        bufferedTerminalIds,
      )
      activeTurnId = turnId
      if (execution.delegation !== undefined) {
        if (!execution.delegation.verify()) {
          throw new LlmError('codex-cli: delegation capability changed before the turn started', 'INVALID_REQUEST')
        }
        const abort = new AbortController()
        delegationAbort = abort
        delegationScope = {
          server, threadId, turnId, access: execution.delegation,
          signal: signal === undefined ? abort.signal : AbortSignal.any([signal, abort.signal]),
          closed: false, seen: new Set<string>(),
        }
        this.delegationScopes.add(delegationScope)
      }
      if (collectActivity && options.sessionId !== undefined && options.dshTurn !== undefined && options.ownsTurn()) {
        try {
          activityTurn = {
            sessionId: options.sessionId, turn: options.dshTurn, codexThreadId: threadId, codexTurnId: turnId,
          }
          this.runtime.activity?.startTurn({ ...activityTurn, startedAt: Date.now() })
        } catch (error) {
          this.logger?.warn(`codex-cli: agent activity sink failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      // Replay in arrival order, now that the id is known: anything buffered was filtered by
      // thread (and, where the frame carried one, by turn) on the way in.
      for (const [method, params] of early.splice(0)) dispatch(method, params)
      // The abort may have happened while `turn/start` was in flight, before this
      // listener existed. An already-aborted signal does not fire listeners
      // retroactively, so check the flag after installing it.
      if (isAborted() && !done) onAbort()

      // Acceptance is not a committed turn. Mark the binding dirty in memory and
      // update durable counters only after the answer is fully delivered.
      if (binding !== undefined) {
        binding.dirty = true
      }

      // Inside the try on purpose: a consumer can walk away at the very first chunk, and
      // the cleanup below is what stops a turn nobody will read.
      while (true) {
        if (isAborted()) onAbort()
        if (terminal !== undefined) {
          if (isAborted()) {
            throw new LlmError('codex-cli: request aborted before the turn finished', 'ABORTED')
          }
          break
        }
        // A non-retrying `error` frame is the end of the turn: waiting for a
        // `turn/completed` that never comes hung the request forever, because the
        // idle timeout below deliberately ignores a recorded failure.
        if (failure !== undefined) {
          if (isAborted()) {
            throw new LlmError('codex-cli: request aborted before the turn finished', 'ABORTED')
          }
          break
        }
        // Re-check here as well as in onAbort: this also covers an abort that
        // raced the listener installation. Calling onAbort is idempotent.
        if (isAborted()) onAbort()
        if (abortDeadlineAt !== undefined && Date.now() >= abortDeadlineAt) {
          throw new LlmError('codex-cli: request aborted before the turn finished', 'ABORTED')
        }
        // Bounded wait: a child that goes quiet must not hang the step forever.
        await new Promise<void>((resolve) => {
          // Never wait past the idle deadline: a short timeout must be noticed
          // promptly, and the five-second cap only bounds how often we re-check.
          const untilAbort = abortDeadlineAt === undefined
            ? Number.POSITIVE_INFINITY
            : Math.max(0, abortDeadlineAt - Date.now())
          const wait = Math.min(5_000, this.idleTimeoutMs, untilAbort)
          const timer = setTimeout(() => { wake = undefined; resolve() }, wait)
          wake = () => { clearTimeout(timer); wake = undefined; resolve() }
        })
        if (abortDeadlineAt !== undefined && Date.now() >= abortDeadlineAt) {
          throw new LlmError('codex-cli: request aborted before the turn finished', 'ABORTED')
        }
        if (terminal === undefined && failure === undefined && abortDeadlineAt === undefined
          && Date.now() - lastActivity > this.idleTimeoutMs) {
          // The same notice as the failure path: to the reader, "the child went quiet"
          // and "the child reported an error" are the same event.
          const notice = this.runtime.serverStopNotice?.(server)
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
        if (isAborted()) {
          throw new LlmError('codex-cli: request aborted before the turn finished', 'ABORTED')
        }
        const notice = this.runtime.serverStopNotice?.(server)
        throw new LlmError(
          `codex-cli: ${describe(failure)}${notice === undefined ? '' : ` (${notice})`}`,
          'TRANSPORT',
        )
      }
      if (terminal?.kind === 'stop' && answers.conflictReason !== undefined) {
        throw new LlmError(`codex-cli: ${answers.conflictReason}`, 'MALFORMED_RESPONSE')
      }
      if (terminal?.kind === 'stop' && !isAborted()) {
        if (!options.ownsTurn()) {
          finishActivity('interrupted', Date.now())
          throw new LlmError('codex-cli: originating session or turn is no longer active', 'ABORTED')
        }
        let finalText = agentMode ? answers.selectFinalAnswer() : answers.selectWorkAnswer()
        // A real accepted dsh_delegate may legitimately end its Codex turn
        // without text. Use its structured acceptance facts for the DSH
        // intermediate step; normal empty answers, queries and failures stay errors.
        if (!agentMode && (finalText === undefined || finalText.trim().length === 0)) {
          const acceptedText = execution.delegation?.acceptedText?.()
          if (acceptedText !== undefined) finalText = acceptedText
        }
        if (finalText === undefined || finalText.length === 0) {
          throw new LlmError(agentMode
            ? 'codex-cli: agent turn completed without a usable final assistant answer'
            : 'codex-cli: turn completed without a usable final assistant answer', EMPTY_RESPONSE_CODE)
        }
        text = finalText
        finishActivity('completed', Date.now())
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
      }
    } catch (error) {
      throw withPostDispatchHint(error, dispatched)
    } finally {
      closeDelegation()
      unsubscribe?.()
      signal?.removeEventListener('abort', onAbort)
      finishActivity(
        terminal?.kind === 'aborted' || isAborted() ? 'interrupted'
          : terminal?.kind === 'error' || failure !== undefined || terminal?.kind === 'stop' ? 'failed' : 'unknown',
        Date.now(),
      )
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
        const code = terminal.failure.code === 'ABORTED'
          ? 'ABORTED'
          : terminal.failure.code === 'MALFORMED_RESPONSE' ? 'MALFORMED_RESPONSE' : 'SERVER'
        throw new LlmError(terminal.failure.message, code)
      }
      // Otherwise a completed turn with no text is a degenerate completion, not an empty
      // assistant message.
      const emptyMessage = 'codex-cli: turn completed without assistant text'
      throw new LlmError(dispatched ? withPostDispatchHintText(emptyMessage) : emptyMessage, EMPTY_RESPONSE_CODE)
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

    const reason: FinishReason = isAborted() || !options.ownsTurn()
      ? { kind: 'aborted', failure: { message: 'codex-cli: request aborted', code: 'ABORTED' } }
      : terminal ?? { kind: 'stop' }
    yield {
      type: 'finish',
      reason,
      replayState: { response: { threadId, turnId, ...(codexHasSteps ? { codexHasSteps } : {}) } },
    }

    // Commit only after the complete answer has reached the consumer. A consumer
    // that stops before pulling the generator to completion leaves the binding
    // dirty, so the next attempt rebuilds instead of appending to an uncertain
    // thread. Display promotion/retirement is handled by the shared placement
    // manager after this binding ack; no thread is ever deleted or archived here.
    if (reason.kind === 'stop' && !isAborted()
      && binding !== undefined && bindingKey !== undefined && frontier !== undefined && options.ownsTurn()) {
      const current = binding
      const lastUsed = Date.now()
      // Build the complete immutable snapshot before touching state: a failure here
      // leaves the candidate dirty and never partially promotes it.
      const committed: PersistedBinding = {
        threadId: current.threadId,
        frontierMessageCount: frontier.messageCount,
        frontierDigest: frontier.digest,
        lastAnswerDigest: assistantDigest(text),
        lastTurnId: turnId,
        lastUsed,
      }
      if (!await this.persistCommitSnapshot(bindingKey, committed, server, execution.sectionGuard, this.runtime.threadSectionState)) return
      // Publish local state only after the store's exact durable ack (or the
      // isolated memory-only probe callback). A failed/unknown persist leaves
      // this binding dirty and the previous committed snapshot exported.
      if (current.speedThread) current.speedThread.cwd = surface.cwd
      current.lastUsed = lastUsed
      current.dirty = false
      current.committed = committed
      this.runtime.sessionCoordinator?.markCommitSucceeded(bindingKey, current.threadId)
      if (execution.syncEligible === true && this.runtime.titleSync !== undefined && bindingKey !== undefined) {
        let title: string | undefined
        try { title = this.runtime.sessionTitle?.(bindingKey) } catch { /* naming never affects an answered turn */ }
        this.runtime.titleSync.commit(bindingKey, threadId, title)
      }
      if (trackReadState && readStateReceipt !== undefined
        && current.threadId === threadId && readStateReceipt.turnId === turnId) {
        const receipt = readStateReceipt
        readStateReceipt = undefined
        void server.request('thread/readState/update', {
          threadId,
          expectedRevision: receipt.revision,
          operation: { type: 'read' },
        }, undefined, READ_STATE_UPDATE_TIMEOUT_MS).catch((error: unknown) => {
          this.logger?.debug?.(`codex-cli: read state sync did not complete: ${error instanceof Error ? error.message : String(error)}`)
        })
      }
    }
  }

  /**
   * Wait for the authoritative store's exact ack before declaring a turn
   * committed. Failure/unknown is logged and leaves local state dirty; it must
   * never become a second failed terminal after a delivered finish chunk.
   */
  private async persistCommitSnapshot(
    sessionId: string,
    binding: PersistedBinding,
    server: CodexAppServer,
    sectionGuard?: SectionGuard,
    sectionState?: () => { name: string; epoch: number; usable?: boolean },
  ): Promise<boolean> {
    const placement = this.runtime.placementManager
    if (placement !== undefined) {
      try {
        const result = await placement.commitTurn({
          sessionId, binding, server, scopeName: this.runtime.threadSection?.() ?? '',
          ...sectionGuard === undefined || sectionState === undefined ? {} : { sectionGuard, sectionState },
        })
        if (!result.ok) {
          this.logger?.warn(`codex-cli: binding/placement commit did not complete (${result.detail ?? 'not durable'})`)
          return false
        }
        return true
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        this.logger?.warn(`codex-cli: binding/placement commit failed safely: ${detail}`)
        return false
      }
    }
    const coordinator = this.runtime.sessionCoordinator
    if (coordinator === undefined) {
      this.runtime.onBindingChanged?.(sessionId, binding)
      return true
    }
    try {
      const ack = await coordinator.commitBinding(sessionId, binding)
      if (!ack.ok) {
        this.logger?.warn(`codex-cli: binding for session was not persisted (${ack.code})`)
        return false
      }
      if (ack.sessionId !== sessionId || ack.bindingThreadId !== binding.threadId
        || ack.bindingLastTurnId !== binding.lastTurnId) {
        this.logger?.warn('codex-cli: binding ack did not confirm the attempted session/thread/turn; keeping candidate dirty')
        return false
      }
      return true
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.logger?.warn(`codex-cli: binding persistence failed: ${detail}`)
      return false
    }
  }

  /**
   * Reconcile one adapter's local hot state with the shared store and dirty
   * registry after acquiring the plugin-wide session gate. The store wins if
   * another adapter committed; a dirty attempt by any adapter forbids a hot
   * append on that same thread even when the store's binding did not change.
   */
  private bindingBlockedMessage(coordinator: SessionCoordinator, sessionId: string): string {
    const block = coordinator.persistenceBlock(sessionId)
    if (block?.permanent === true) {
      const detail = block.detail === undefined ? '' : `: ${block.detail}`
      return `codex-cli: binding persistence is blocked by a permanent store failure${detail}; inspect the binding file/backup, stop writers, and restart DSH to reload a repaired store`
    }
    return 'codex-cli: the binding store for this session is not ready; retry the turn'
  }

  private syncSessionFromCoordinator(sessionId: string, coordinator: SessionCoordinator): void {
    const prepared = coordinator.prepareSession(sessionId)
    if (prepared.blocked) {
      throw new LlmError(this.bindingBlockedMessage(coordinator, sessionId), 'INVALID_REQUEST')
    }
    const stored = prepared.binding
    const local = this.threads.get(sessionId)
    if (stored === undefined) {
      if (local !== undefined) this.threads.delete(sessionId)
      return
    }
    let entry = local
    if (entry === undefined || entry.threadId !== stored.threadId
      || entry.committed === undefined || !sameBinding(entry.committed, stored)) {
      entry = {
        threadId: stored.threadId,
        lastUsed: stored.lastUsed,
        restored: true,
        dirty: false,
        committed: { ...stored },
      }
      this.threads.set(sessionId, entry)
    }
    if (prepared.dirtyThreadIds.has(entry.threadId)) {
      entry.dirty = true
    }
  }

  private assertCoordinatorWritable(sessionId: string | undefined): void {
    if (sessionId === undefined) return
    const prepared = this.runtime.sessionCoordinator?.prepareSession(sessionId)
    if (prepared?.blocked === true) {
      const coordinator = this.runtime.sessionCoordinator
      throw new LlmError(coordinator === undefined
        ? 'codex-cli: the binding store for this session is not ready; retry the turn'
        : this.bindingBlockedMessage(coordinator, sessionId), 'INVALID_REQUEST')
    }
  }

  /** The bound thread for this request, or `undefined` when it must be stateless. */
  private stateOf(options: GenerateOptions): ThreadState | undefined {
    this.recycle()
    const sessionId = options.sessionId
    if (sessionId === undefined) return undefined
    return this.threads.get(sessionId)
  }

  /** One committed thread lookup for a built-in session; never touches other routes. */
  committedThreadId(sessionId: string): string | undefined {
    const state = this.threads.get(sessionId)
    return state === undefined || state.dirty ? undefined : state.threadId
  }

  /**
   * A native `thread/unarchive` only restores files; this process's loaded
   * thread is gone. Mark the exact committed local entry so the next turn goes
   * through the ordinary resume + latest-turn verification path instead of
   * appending directly. The binding snapshot is kept untouched.
   * @returns whether a matching, idle local entry was marked.
   */
  markThreadNeedsResume(sessionId: string, threadId: string): boolean {
    const state = this.threads.get(sessionId)
    if (state === undefined || state.threadId !== threadId || state.dirty === true || this.running.has(sessionId)) return false
    state.restored = true
    return true
  }

  /**
   * Resolve the one surface this request is allowed to use.
   *
   * A request without a session has no DSH file policy to read: it is the
   * deliberately narrow chat case and stays read-only in the deployment cwd.
   * A request that names a session must get a complete answer from DSH right
   * now. Missing surface, unknown mode, or an invalid cwd fails before any
   * thread/turn RPC; keeping last turn's value would turn a resolution outage
   * into retained full access.
   */
  private resolveSurface(options: GenerateOptions): TurnSurface {
    const sessionId = options.sessionId
    if (sessionId === undefined) {
      let cwd: unknown
      try {
        cwd = this.runtime.cwd()
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        throw new LlmError(`codex-cli: configured cwd is invalid (${detail}); refusing to continue`, 'INVALID_REQUEST')
      }
      if (typeof cwd !== 'string' || cwd.trim().length === 0 || cwd.includes('\0') || !isAbsolute(cwd)) {
        throw new LlmError('codex-cli: configured cwd is invalid; refusing to continue', 'INVALID_REQUEST')
      }
      return { mode: 'read-only', cwd }
    }
    let surface: ReturnType<NonNullable<RouteRuntime['sessionSurface']>> | null
    try {
      surface = this.runtime.sessionSurface?.(sessionId) ?? null
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new LlmError(
        `codex-cli: cannot resolve the file policy for session ${sessionId}: ${detail}; refusing to continue`,
        'INVALID_REQUEST',
      )
    }
    if (surface === null || typeof surface !== 'object') {
      throw new LlmError(
        `codex-cli: cannot resolve the file policy for session ${sessionId}; refusing to continue`,
        'INVALID_REQUEST',
      )
    }
    const mode = surface.mode
    if (mode !== 'read-only' && mode !== 'workspace-write' && mode !== 'danger-full-access') {
      throw new LlmError(
        `codex-cli: session ${sessionId} reported an unknown file policy; refusing to continue`,
        'INVALID_REQUEST',
      )
    }
    const cwd = surface.cwd
    if (typeof cwd !== 'string' || cwd.trim().length === 0 || cwd.includes('\0') || !isAbsolute(cwd)) {
      throw new LlmError(
        `codex-cli: session ${sessionId} reported an invalid workspace directory; refusing to continue`,
        'INVALID_REQUEST',
      )
    }
    return { mode, cwd }
  }

  speedThread(id: string, server: CodexAppServer): SpeedThread | undefined {
    const entry = this.threads.get(id)
    if (entry && !entry.restored && entry.serverGeneration === this.runtime.sessionCoordinator?.serverGeneration(server)) {
      return entry.speedThread
    }
  }

  /**
   * Open one Codex thread and return its execution context. This is the protocol step only:
   * it has no binding, pool, filing or deletion side effects. `ephemeral` and
   * `base` are explicit so an auxiliary call cannot inherit chat ownership.
   */
  private async startThread(
    server: CodexAppServer,
    options: DispatchRequest,
    signal: AbortSignal | undefined,
    surface: TurnSurface,
    ephemeral: boolean,
    base: string,
  ): Promise<SpeedThread> {
    options.verifyDispatch()
    if (!ephemeral && options.delegation !== undefined && !options.delegation.verify()) {
      throw new LlmError('codex-cli: delegation capability changed before thread/start', 'INVALID_REQUEST')
    }
    const tools = ephemeral ? undefined : options.delegation?.tools
    const started = server.request<{ thread?: { id?: unknown }; activePermissionProfile?: unknown; modelProvider?: string; cwd?: string }>('thread/start', {
      model: options.model,
      cwd: surface.cwd,
      ephemeral,
      runtimeWorkspaceRoots: [surface.cwd],
      // Only the eligible main-session delegation tools are declared here;
      // all other requests declare none.
      // The file mode is the reader's choice, made in the harness and already enforced on
      // its own tools; this route reads it rather than deciding for itself.
      sandbox: surface.mode,
      approvalPolicy: 'never',
      serviceTier: this.profile.serviceTier,
      ...base.length === 0 ? {} : { baseInstructions: base },
      ...tools === undefined ? {} : { dynamicTools: tools },
    }, signal)
    const result = await this.withDeadline(started, 'thread/start', this.rpcDeadlineMs(60_000))
    this.ensureAlive(server)
    assertSupportedActiveProfile(result.activePermissionProfile)
    const threadId = result.thread?.id
    if (typeof threadId !== 'string' || threadId.length === 0) {
      throw new LlmError('codex-cli: thread/start returned no thread id', 'MALFORMED_RESPONSE')
    }
    return { threadId, modelProvider: result.modelProvider, cwd: result.cwd }
  }

  /** Create a chat thread, bind it to its session, and stage it as a candidate. */
  private async openThread(
    server: CodexAppServer,
    options: DispatchRequest,
    signal: AbortSignal | undefined,
    surface: TurnSurface,
    baseInstructions: string,
    committed?: PersistedBinding,
    sectionGuard?: SectionGuard,
    sectionState?: () => { name: string; epoch: number; usable?: boolean },
  ): Promise<{ threadId: string; binding?: ThreadState }> {
    const speedThread = await this.startThread(
      server, options, signal, surface, options.sessionId === undefined, baseInstructions,
    )
    const { threadId } = speedThread
    const sessionId = options.sessionId
    let binding: ThreadState | undefined
    if (sessionId !== undefined) {
      binding = {
        threadId, speedThread,
        lastUsed: Date.now(),
        // A fresh thread has no previous frontier; a replacement carrying the old
        // committed snapshot starts dirty so a rejected first turn cannot look like an
        // append to a thread that never received that history.
        dirty: committed !== undefined,
        ...committed === undefined ? {} : { committed },
      }
      this.threads.set(sessionId, binding)
    }
    // Candidate staging happens before the first turn, but never enters S.
    // It is presentation-only and cannot fail the turn.
    if (sessionId !== undefined) {
      const placement = this.runtime.placementManager
      if (placement !== undefined) {
        await placement.stageCandidate(server, sessionId, threadId, this.runtime.threadSection?.() ?? '', sectionGuard, sectionState ?? this.runtime.threadSectionState)
      }
    }
    return binding === undefined ? { threadId } : { threadId, binding }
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
    const notice = this.runtime.serverStopNotice?.(server)
    throw new LlmError(
      `codex-cli: the app-server was stopped${notice === undefined ? '' : ` (${notice})`}`,
      'TRANSPORT',
    )
  }

  /** Match the committed v3 projected prefix and following assistant. */
  private bindingMatch(
    projected: ProjectedChatRequest,
    state: ThreadState | undefined,
    rawMessages: readonly RequestMessage[],
  ): BindingMatch {
    if (state === undefined || state.dirty === true) return { matched: false }
    const committed = state.committed
    if (committed === undefined || committed.threadId !== state.threadId) return { matched: false }
    const count = committed.frontierMessageCount
    if (!Number.isInteger(count) || count < 0 || count >= projected.history.messages.length) {
      return { matched: false }
    }
    const expectedAssistant = projected.history.messages[count]
    if (expectedAssistant?.role !== 'assistant') return { matched: false }
    const rawAssistant = rawMessages[projected.history.rawOrigins[count] ?? -1]
    if (rawAssistant?.role !== 'assistant'
      || messageDigest({ role: rawAssistant.role, content: rawAssistant.content }) !== committed.lastAnswerDigest) {
      return { matched: false }
    }
    const prefixDigest = projectedHistoryDigest(
      projected.history.baseInstructions,
      projected.history.messages.slice(0, count),
      PROJECTION_POLICY_VERSION,
    )
    if (prefixDigest !== committed.frontierDigest) return { matched: false }
    return { matched: true, messageCount: count }
  }

  /**
   * Build this turn's text from the projected frontier: append fresh user
   * messages on a matched thread, otherwise carry the full projected history.
   * Dynamic runtime/time context is delivered at the turn boundary only.
   */
  private turnPlan(
    projected: ProjectedChatRequest,
    state: ThreadState | undefined,
    surface: TurnSurface,
    rawMessages: readonly RequestMessage[],
  ): TurnPlan {
    const match = this.bindingMatch(projected, state, rawMessages)
    const disposition: InputDisposition = classifyTurnInput(projected, match)
    if (disposition === 'reminder-only' || disposition === 'no-content') throw noTaskError(disposition)
    if (disposition === 'actionable' && match.matched && match.messageCount !== undefined) {
      const fresh = projected.history.messages.slice(match.messageCount + 1)
      const body = fresh.map(message => message.text).join('\n\n')
      const boundary = projected.history.rawOrigins[match.messageCount]
      const dynamic = dynamicDeliveryFor(projected, boundary)
      const text = composeTurnText(surface, dynamic, body)
      if (!fresh.some(message => message.role === 'user' && message.parts !== undefined)) {
        return { rebuild: false, text }
      }
      return {
        rebuild: false,
        text,
        input: withTurnContext(surface, dynamic, joinInputTokenLists(
          fresh.map(message => plannedMessageTokens(message)),
        )),
      }
    }
    const dynamic = dynamicDeliveryFor(projected)
    const text = composeTurnText(surface, dynamic, flattenProjected(projected.history.messages))
    if (!projected.history.messages.some(message => message.role === 'user' && message.parts !== undefined)) {
      return { rebuild: true, text }
    }
    return {
      rebuild: true,
      text,
      input: withTurnContext(surface, dynamic, joinInputTokenLists(
        projected.history.messages.map(message => plannedMessageTokens(message, 'User: ', true)),
      )),
    }
  }

  private async prepareTurnInput(
    plan: TurnPlan,
    options: DispatchRequest,
    signal?: AbortSignal,
  ): Promise<readonly TurnStartInputPart[] | undefined> {
    if (plan.input === undefined) return undefined
    const needsImages = plan.input.some(part => part.type === 'image')
    if (needsImages) options.verifyDispatch(true)
    const aborted = (): boolean => signal?.aborted === true
    const encoded = new Map<string, string>()
    const result: TurnStartInputPart[] = []
    for (const part of plan.input) {
      if (part.type === 'text') {
        result.push({ type: 'text', text: part.text, text_elements: [] })
        continue
      }
      if (aborted()) {
        throw new LlmError('codex-cli: request aborted before image dispatch', 'ABORTED')
      }
      let url = encoded.get(part.attachmentId)
      if (url === undefined) {
        const reader = this.imageReaderNow()
        if (reader === undefined) {
          throw new LlmError('codex-cli: image attachments are unavailable; refusing to send images', 'INVALID_REQUEST')
        }
        try {
          const stored = await reader.readImage(imageAttachmentRefFor(part), signal)
          if (aborted()) {
            throw new LlmError('codex-cli: request aborted while reading image attachment', 'ABORTED')
          }
          if (stored === null || typeof stored !== 'object'
            || stored.ref === null || typeof stored.ref !== 'object'
            || !(stored.data instanceof Uint8Array)) {
            throw new Error('attachment store returned invalid image data')
          }
          const mediaType = String(stored.ref.mediaType)
          if (!IMAGE_MEDIA_TYPES.has(mediaType)) {
            throw new Error(`attachment store returned unsupported image media type ${mediaType}`)
          }
          // View the validated bytes without copying; base64 reads the view synchronously.
          url = `data:${mediaType};base64,${Buffer.from(stored.data.buffer, stored.data.byteOffset, stored.data.byteLength).toString('base64')}`
        } catch (error) {
          if (error instanceof LlmError) throw error
          if (aborted() || (error as { code?: unknown } | null)?.code === 'ABORTED') {
            throw new LlmError('codex-cli: request aborted while reading image attachment', 'ABORTED', { cause: error })
          }
          const detail = error instanceof Error ? error.message : String(error)
          const shortId = part.attachmentId.length <= 18 ? part.attachmentId : `${part.attachmentId.slice(0, 17)}…`
          throw new LlmError(
            `codex-cli: could not read image attachment ${shortId}: ${detail}`,
            'INVALID_REQUEST',
            { cause: error },
          )
        }
        encoded.set(part.attachmentId, url)
      }
      result.push({ type: 'image', url })
    }
    if (needsImages) options.verifyDispatch(true)
    return result
  }

  /**
   * Committed bindings as plain data, for a caller that wants them to outlive this process.
   *
   * The returned type is the same v2 shape the persistence module reads and writes; no
   * conversation plaintext is included, only ids and SHA-256-derived fingerprints.
   * @returns one committed record per bound session.
   */
  exportBindings(): PersistedBindings {
    const out: PersistedBindings = {}
    for (const [sessionId, state] of this.threads) {
      if (state.committed !== undefined) out[sessionId] = { ...state.committed }
    }
    return out
  }

  /**
   * Adopt v2 bindings a previous process wrote down.
   *
   * v1 and malformed records are intentionally ignored: the next use starts a fresh
   * thread with the full transcript and leaves the old CLI thread alone. A restored v2
   * record is distrusted until its lastTurnId is checked against the CLI.
   * @param record - bindings keyed by session id.
   */
  importBindings(record: Record<string, unknown>): void {
    for (const [sessionId, raw] of Object.entries(record)) {
      if (!isPersistedBinding(raw)) continue
      if (this.threads.has(sessionId)) continue
      const committed: PersistedBinding = {
        threadId: raw.threadId,
        frontierMessageCount: raw.frontierMessageCount,
        frontierDigest: raw.frontierDigest,
        lastAnswerDigest: raw.lastAnswerDigest,
        lastTurnId: raw.lastTurnId,
        lastUsed: raw.lastUsed,
      }
      this.threads.set(sessionId, {
        threadId: committed.threadId,
        lastUsed: committed.lastUsed,
        restored: true,
        dirty: false,
        committed,
      })
    }
  }

  /**
   * Verify the CLI's latest turn is exactly the committed completed turn.
   *
   * The list is descending by default and we ask for one entry explicitly. A mismatch,
   * an error, or an unreadable answer is "unverifiable" and rebuilds rather than
   * appending to a thread another client may have advanced.
   */
  private async verifyLatestTurn(
    server: CodexAppServer,
    threadId: string,
    expectedTurnId: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    if (typeof expectedTurnId !== 'string' || expectedTurnId.length === 0) return false
    try {
      const listed = await this.withDeadline(
        server.request<{ data?: readonly { id?: unknown; status?: unknown }[] }>(
          'thread/turns/list',
          { threadId, limit: 1, sortDirection: 'desc' },
          signal,
          this.rpcDeadlineMs(30_000),
        ),
        'thread/turns/list',
        this.rpcDeadlineMs(30_000),
      )
      this.ensureAlive(server)
      const latest = Array.isArray(listed?.data) ? listed.data[0] : undefined
      return latest?.id === expectedTurnId && latest?.status === 'completed'
    } catch (error) {
      if (signal?.aborted === true) throw error
      const detail = error instanceof Error ? error.message : String(error)
      this.logger?.debug?.(`codex-cli: could not verify latest turn of thread ${threadId}: ${detail}`)
      return false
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
    options: DispatchRequest,
    signal: AbortSignal | undefined,
    surface: TurnSurface,
    baseInstructions: string,
    sectionGuard?: SectionGuard,
    sectionState?: () => { name: string; epoch: number; usable?: boolean },
    syncEligible = false,
  ): Promise<BoundThread> {
    await this.runtime.bindingsReady?.()
    const sessionId = options.sessionId
    const generation = this.runtime.sessionCoordinator?.serverGeneration(server)
    const entry = this.stateOf(options)
    if (sessionId === undefined) return { state: undefined, opened: false }
    if (entry === undefined) {
      const opened = await this.openThread(server, options, signal, surface, baseInstructions, undefined, sectionGuard, sectionState)
      if (opened.binding !== undefined && generation !== undefined) opened.binding.serverGeneration = generation
      return { state: opened.binding, opened: true }
    }
    // A binding that has been idle past the recycle window may name a thread this child
    // no longer has loaded — or one the reader deleted in the Codex app. Resuming is the
    // cheap way to find out, and it is what keeps one session on one conversation. Inside
    // the window the thread is still live, so there is nothing to verify.
    const idleMs = Date.now() - entry.lastUsed
    const serverChanged = generation !== undefined
      && entry.serverGeneration !== undefined && entry.serverGeneration !== generation
    const stale = idleMs >= this.runtime.idleRecycleMs() || serverChanged
    if (!stale && entry.restored !== true) {
      if (generation !== undefined) entry.serverGeneration = generation
      return { state: entry, opened: false }
    }
    options.verifyDispatch()
    let resumedId: string | undefined
    try {
      const resumed = await this.withDeadline(
        server.request<{ thread?: { id?: unknown; name?: unknown }; activePermissionProfile?: unknown; modelProvider?: string; cwd?: string }>('thread/resume', {
          threadId: entry.threadId,
          // The history stays in the CLI; nothing here reads it back, and pulling it
          // over would be the same tokens again for no gain.
          excludeTurns: true,
        }, signal),
        'thread/resume',
        this.rpcDeadlineMs(30_000),
      )
      this.ensureAlive(server)
      assertSupportedActiveProfile(resumed?.activePermissionProfile)
      const id = resumed?.thread?.id
      if (typeof id === 'string' && id.length > 0) {
        // Resuming names a thread; a different id back means the answer is not about the
        // thread the frontier describes. Adopting it would append an increment to a
        // history this binding never saw.
        if (id !== entry.threadId) {
          throw new Error(`thread/resume returned ${id} for ${entry.threadId}`)
        }
        resumedId = id
        entry.speedThread = { threadId: id, modelProvider: resumed.modelProvider, cwd: resumed.cwd }
        if (syncEligible && sessionId !== undefined) {
          const name = resumed.thread?.name
          this.runtime.titleSync?.observeResume(sessionId, id,
            typeof name === 'string' && name.trim().length > 0 ? true : name === null ? false : undefined)
        }
      }
    } catch (error) {
      // An abort is the reader stopping, not a stale thread: it must not be turned
      // into a silent fresh thread with an empty history.
      if (signal?.aborted === true) throw error
      if (error instanceof UnsupportedProfileError) throw error
      const detail = error instanceof Error ? error.message : String(error)
      this.logger?.warn(`codex-cli: could not resume thread ${entry.threadId} (${detail}); starting a fresh one`)
    }
    if (resumedId === undefined) {
      const opened = await this.openThread(server, options, signal, surface, baseInstructions, entry.committed, sectionGuard, sectionState)
      if (opened.binding !== undefined && generation !== undefined) opened.binding.serverGeneration = generation
      return { state: opened.binding, opened: true }
    }
    // Outside the resume catch: a restored/binding frontier names a last completed
    // turn. Before appending after restore or idle resume, ask the CLI for its latest
    // turn. A mismatch/unreadable answer starts a fresh thread (without superseding the
    // old one), and a failure to open that fresh thread propagates once rather than
    // being caught as another resume failure.
    if (entry.restored === true || stale) {
      const matches = await this.verifyLatestTurn(server, resumedId, entry.committed?.lastTurnId, signal)
      if (!matches) {
        this.logger?.warn(
          `codex-cli: thread ${resumedId} does not match its committed last completed turn; starting a fresh one`,
        )
        const opened = await this.openThread(server, options, signal, surface, baseInstructions, entry.committed, sectionGuard, sectionState)
        if (opened.binding !== undefined && generation !== undefined) opened.binding.serverGeneration = generation
        return { state: opened.binding, opened: true }
      }
    }
    entry.threadId = resumedId
    entry.lastUsed = Date.now()
    entry.restored = false
    if (generation !== undefined) entry.serverGeneration = generation
    return { state: entry, opened: false }
  }

  /** Start one turn and return its id. */
  private async startTurn(
    server: CodexAppServer,
    threadId: string,
    input: readonly TurnStartInputPart[],
    options: DispatchRequest,
    signal: AbortSignal | undefined,
    surface: TurnSurface,
    binding: ThreadState | undefined,
    stopServerOnTimeout: boolean,
    onDispatched?: () => void,
    earlyTerminalIds?: () => readonly string[],
  ): Promise<string> {
    // Mark the candidate dirty before the request can be rejected. A failed first
    // request must never leave an uncommitted replacement looking appendable, and the
    // previous committed snapshot stays intact as the last valid export. This also
    // covers cancellation after a fresh thread was opened but before turn/start: that
    // uncommitted thread may carry old base instructions and must rebuild on retry.
    // The binding is explicit: auxiliary and sessionless calls pass none, and
    // this shared step must not reach into any live session map by sessionId.
    const markDirty = (): void => {
      if (binding === undefined) return
      binding.dirty = true
    }
    markDirty()
    signal?.throwIfAborted()
    options.verifyDispatch(input.some(part => part.type === 'image'))
    // A missing/null override inherits the previous thread tier, even after
    // an earlier explicit Standard turn. Never mutate the stored thread tier.
    const override = this.profile.builtin && binding && options.sessionId && options.purpose === undefined
    const tier = options.resolveTier?.() ?? 'default'
    const dispatched = this.dispatchTurnStart(server, {
      threadId,
      ...override ? { serviceTierForTurn: tier } : {},
      input,
      // Both of these are per-turn as well as per-thread: the protocol documents
      // `turn/start.model` and `turn/start.cwd` as overriding "this turn and subsequent
      // turns". Sending them every time is what makes a mid-conversation change — and a
      // change back — take effect on the next answer instead of waiting for a new thread.
      model: options.model,
      // Per turn, not per thread: the session's directory moves (a worktree, a checkout)
      // and the CLI follows it instead of staying where the thread happened to start.
      cwd: surface.cwd,
      // The policy and the runtime root are per-turn inputs too. Codex seeds the
      // thread's runtime roots from config when the thread starts and does not
      // let sandboxPolicy.writableRoots clear them; explicitly replacing the
      // list with [cwd] every time is what keeps DSH the only root authority.
      runtimeWorkspaceRoots: [surface.cwd],
      sandboxPolicy: sandboxPolicyFor(surface.mode),
      approvalPolicy: 'never',
      ...options.reasoningEffort === undefined ? {} : { effort: options.reasoningEffort },
      // Do not give the user's abort signal to the transport here. Cancelling the
      // RPC would remove its pending entry, and a late response could then describe
      // a turn whose id this adapter never learned — leaving an orphan running and
      // billing with no id to interrupt. Keep the response correlation; the
      // deadline still bounds the caller's wait, and once the id is known a
      // cancelled signal interrupts this turn immediately.
    })
    if (dispatched.state === 'not_sent') throw new Error('codex app-server: not running')
    onDispatched?.()
    const deadlineMs = this.rpcDeadlineMs(10_000)
    const waited = await this.waitTurnStart(dispatched.terminal, deadlineMs)
    if (waited.kind === 'timeout') {
      const limit = deadlineMs >= 1_000 ? `${Math.round(deadlineMs / 1_000)}s` : `${deadlineMs}ms`
      const timeoutError = new LlmError(`codex-cli: turn/start did not answer within ${limit}`, 'TIMEOUT')
      const cancelled = signal?.aborted === true
      this.observeLateTurnStart(
        server,
        threadId,
        dispatched,
        !cancelled && stopServerOnTimeout,
        earlyTerminalIds?.() ?? [],
      )
      if (cancelled) throw new LlmError('codex-cli: request aborted before turn/start answered', 'ABORTED')
      throw timeoutError
    }
    const terminal = waited.terminal
    if (terminal.kind === 'server_error' && tier !== 'default' && options.intent) this.runtime.speed?.()?.notice(options.intent.key, 'rejected')
    if (terminal.kind === 'server_error' || terminal.kind === 'transport_error') throw terminal.error
    const result = terminal.value as { turn?: { id?: unknown } } | null | undefined
    // A valid ACK may be a final buffered frame delivered with transport closure; let executeTurn consume the correlated terminal instead of rejecting solely on running=false.
    const turnId = result?.turn?.id
    if (typeof turnId !== 'string' || turnId.length === 0) {
      // The reply was malformed after the request had been written. The CLI may
      // have accepted a turn we cannot name; appending to this thread next time
      // could execute the same user message twice. Mark it dirty so the next
      // attempt rebuilds from the transcript instead.
      markDirty()
      throw new LlmError('codex-cli: turn/start returned no turn id', 'MALFORMED_RESPONSE')
    }
    return turnId
  }

  /**
   * Send `turn/start` through the transport-detached primitive when available so
   * the caller's 10s deadline never discards a late response. Legacy fake
   * servers that only implement `request()` keep the same returned shape.
   */
  private dispatchTurnStart(server: CodexAppServer, params: Record<string, unknown>): TurnStartDispatch {
    const raw = server as unknown as {
      requestDetached?: (method: string, params: Record<string, unknown>, signal?: AbortSignal) => {
        readonly state: 'not_sent'
      } | {
        readonly state: 'sent'
        readonly terminal: Promise<DetachedRpcTerminal>
        readonly serverTerminated: Promise<void>
        readonly abandon?: () => void
      }
      request<T>(method: string, params: Record<string, unknown>, signal?: AbortSignal, timeoutMs?: number): Promise<T>
    }
    const detachedFn = raw.requestDetached
    const detachedCapable = typeof detachedFn === 'function'
      && (server instanceof CodexAppServer || typeof (server as unknown as { lateTurnBoundMs?: unknown }).lateTurnBoundMs === 'number')
    if (detachedCapable && typeof detachedFn === 'function') {
      const sent = detachedFn.call(server, 'turn/start', params, undefined)
      if (sent.state === 'sent') {
        return {
          state: 'sent',
          terminal: sent.terminal,
          serverTerminated: sent.serverTerminated ?? new Promise<void>(() => {}),
          abandon: typeof sent.abandon === 'function' ? sent.abandon.bind(sent) : () => {},
        }
      }
      if (server instanceof CodexAppServer) throw new Error('codex app-server: not running')
    }
    let pending: Promise<unknown>
    try {
      pending = raw.request.call(server, 'turn/start', params, undefined) as Promise<unknown>
    } catch (error) {
      return {
        state: 'sent',
        terminal: Promise.resolve({ kind: 'transport_error', error }),
        serverTerminated: new Promise<void>(() => {}),
        abandon: () => {},
      }
    }
    const terminal = pending.then(
      (value): DetachedRpcTerminal => ({ kind: 'response', value }),
      (error): DetachedRpcTerminal => error instanceof Error && error.name === 'JsonRpcResponseError'
        ? { kind: 'server_error', error }
        : { kind: 'transport_error', error },
    )
    return {
      state: 'sent',
      terminal,
      serverTerminated: new Promise<void>(() => {}),
      abandon: () => {},
    }
  }

  /** Bound only the caller's wait; the detached terminal keeps observing the RPC. */
  private async waitTurnStart(terminal: Promise<DetachedRpcTerminal>, ms: number): Promise<TurnStartWait> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        terminal.then(
          value => ({ kind: 'terminal' as const, terminal: value }),
          error => ({ kind: 'terminal' as const, terminal: { kind: 'transport_error', error } as DetachedRpcTerminal }),
        ),
        new Promise<TurnStartWait>((resolve) => {
          timer = setTimeout(() => resolve({ kind: 'timeout' }), ms)
        }),
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  /**
   * Keep one late `turn/start` correlation on its exact server instance,
   * threadId and eventual turnId. Ordinary timeout isolates the instance and
   * holds a cleanup token until a matching terminal/termination; cancellation
   * and auxiliary calls use the same observer/interrupt path without isolating
   * or acquiring the hard-stop cleanup token.
   */
  private observeLateTurnStart(
    server: CodexAppServer,
    threadId: string,
    detached: Extract<TurnStartDispatch, { state: 'sent' }>,
    isolateOnTimeout: boolean,
    earlyTerminalIds: readonly string[],
  ): void {
    let released = false
    let cleanupRelease: (() => void) | undefined
    let unsubscribe: (() => void) | undefined
    let boundTimer: ReturnType<typeof setTimeout> | undefined
    let interruptSent = false
    let lateTurnId: string | undefined
    const pendingTerminalIds = new Set<string>(earlyTerminalIds)

    const release = (): void => {
      if (released) return
      released = true
      if (boundTimer !== undefined) {
        clearTimeout(boundTimer)
        boundTimer = undefined
      }
      const stopListening = unsubscribe
      unsubscribe = undefined
      stopListening?.()
      const cleanup = cleanupRelease
      cleanupRelease = undefined
      cleanup?.()
    }
    const noteTerminal = (turnId: string): void => {
      if (lateTurnId !== undefined) {
        if (turnId !== lateTurnId) return
        this.logger?.warn('codex-cli: timed-out turn was confirmed stopped by its matching terminal')
        release()
        return
      }
      if (pendingTerminalIds.size < 64) pendingTerminalIds.add(turnId)
    }
    const sendInterrupt = (turnId: string): void => {
      if (interruptSent) return
      interruptSent = true
      void this.withDeadline(
        server.request('turn/interrupt', { threadId, turnId }, undefined),
        'turn/interrupt',
        Math.min(5_000, Math.max(20, this.idleTimeoutMs)),
      ).catch(() => { this.logger?.warn('codex-cli: late turn/interrupt failed or received no response') })
    }

    if (typeof (server as { onNotification?: unknown }).onNotification === 'function') {
      unsubscribe = (server as unknown as {
        onNotification(fn: (method: string, params: Record<string, unknown>) => void): () => void
      }).onNotification((method, params) => {
        if (method === 'transport/closed') {
          release()
          return
        }
        if (method !== 'turn/completed' || params['threadId'] !== threadId) return
        const turn = params['turn'] as { id?: unknown; status?: unknown } | undefined
        const status = typeof turn?.status === 'string' ? turn.status : ''
        if (typeof turn?.id !== 'string' || turn.id.length === 0
          || (status !== 'completed' && status !== 'interrupted' && status !== 'failed')) return
        noteTerminal(turn.id)
      })
    }

    if (isolateOnTimeout) {
      // Acquire the cleanup token before isolating so the hard timer sees an
      // unresolved turn. A synchronous closure during retain/isolate may release
      // before retainLateCleanup returns; release the returned token immediately.
      if (typeof (server as { retainLateCleanup?: unknown }).retainLateCleanup === 'function') {
        const token = (server as unknown as { retainLateCleanup(): () => void }).retainLateCleanup()
        if (released) token()
        else cleanupRelease = token
      }
      if (typeof (server as { isolate?: unknown }).isolate === 'function') {
        (server as unknown as { isolate(reason: string): void }).isolate('turn/start acknowledgement timed out')
      }
    } else {
      const boundSource = server as unknown as { lateTurnBoundMs?: unknown }
      const configured = boundSource.lateTurnBoundMs
      const boundMs = typeof configured === 'number' && Number.isFinite(configured)
        ? Math.max(1, configured)
        : 90_000
      boundTimer = setTimeout(() => {
        boundTimer = undefined
        if (released) return
        this.logger?.warn('codex-cli: late turn/start correlation bound expired; abandoning observation')
        release()
        detached.abandon()
      }, boundMs)
      boundTimer.unref?.()
    }

    void detached.terminal.then((terminal) => {
      if (released) return
      if (terminal.kind === 'server_error') {
        // A JSON-RPC error response definitively starts no turn; drop the
        // observer and ordinary isolation cleanup without sending an interrupt.
        release()
        return
      }
      if (terminal.kind === 'transport_error') return
      const lateId = (terminal.value as { turn?: { id?: unknown } } | null | undefined)?.turn?.id
      if (typeof lateId !== 'string' || lateId.length === 0) {
        this.logger?.warn('codex-cli: timed-out turn/start settled without a usable turn id; no interrupt sent')
        return
      }
      if (released) return
      lateTurnId = lateId
      if (pendingTerminalIds.has(lateId)) {
        this.logger?.warn('codex-cli: timed-out turn was confirmed stopped by a buffered matching terminal')
        release()
        return
      }
      sendInterrupt(lateId)
    }).catch(() => { /* detached terminal is classified and never rejects */ })
    void detached.serverTerminated.then(() => { release() }).catch(() => { release() })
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
      this.runtime.titleSync?.evict(victim)
    }
  }

}
