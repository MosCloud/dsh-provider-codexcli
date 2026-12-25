/**
 * Pure projection of DSH model requests into the text this route sends to Codex.
 *
 * No RPC, process, or mutable module state lives here. The adapter snapshots the
 * caller's request, then this module turns system sections and conversation
 * messages into stable instructions, semantic history, turn-scoped dynamic
 * context, and the v3 frontier digest. Unknown shapes stay opaque so a newer
 * producer is not silently rewritten by guesswork.
 *
 * @module dsh-provider-codexcli/request-projection
 */

import { textOnlyImageText } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { projectedHistoryDigest } from './bindings.ts'
import type { ProjectedDigestImagePart, ProjectedDigestPart } from './bindings.ts'
import type { readTasks } from './delegation-task.ts'

export const PROJECTION_POLICY_VERSION = 1

export type SessionRole = 'subagent' | 'ordinary' | 'side' | 'rewind'

/** Route whose prompt contract is being projected. */
export type ProjectionRoute = 'chat' | 'agent' | 'unified'

export interface ProjectionContext {
  readonly tasks?: Awaited<ReturnType<typeof readTasks>>
  /** Known Session header; undefined means metadata unavailable. */
  readonly sessionRole?: SessionRole
  /** Only isolated unit tests may let the strict identity template imply a role. */
  readonly allowTemplateRoleFallback?: boolean
  /** Forward the recognized third-party profile sections; off by default. */
  readonly injectThirdPartyProfile?: boolean
  /** Route-specific capability contract; omitted preserves the chat contract. */
  readonly route?: ProjectionRoute
  /** Eligible online OpenAI ordinary root main session with DSH delegation tools declared. */
  readonly delegation?: boolean
  /** Whether the host continuation tools are also available on this request. */
  readonly continuation?: boolean
}

export type ProjectedMessage =
  | {
      readonly role: 'user'
      readonly text: string
      readonly parts?: readonly ProjectedPart[]
      readonly sourceKind?: string
      readonly actionable: boolean
    }
  | { readonly role: 'assistant'; readonly text: string }
  | { readonly role: 'tool'; readonly text: string; readonly toolCallId: string; readonly isError: boolean }

/** Ordered projection content retained for native transport in the next stage. */
export type ProjectedPart = ProjectedDigestPart

export interface ProjectedHistory {
  readonly baseInstructions: string
  readonly messages: readonly ProjectedMessage[]
  readonly rawOrigins: readonly number[]
}

export interface RuntimeSnapshotEvent {
  readonly rawIndex: number
  /** Canonical identity of the filtered effective sections only. */
  readonly stateKey: string
  readonly sections: readonly RuntimeContextSection[]
  readonly rendered: string
}

export interface TimeContextEvent {
  readonly rawIndex: number
  readonly text: string
}

export interface ProjectedChatRequest {
  readonly history: ProjectedHistory
  readonly frontier: { readonly messageCount: number; readonly digest: string }
  readonly rawTailNonEmpty: boolean
  readonly rawTailActionable: boolean
  readonly rawTailRuntimeBarrier: boolean
  readonly lastAssistantIndex: number | undefined
  readonly runtimeEvents: readonly RuntimeSnapshotEvent[]
  readonly runtimeBarriers: readonly number[]
  readonly timeEvents: readonly TimeContextEvent[]
  readonly latestRuntime: RuntimeSnapshotEvent | undefined
  readonly latestTime: TimeContextEvent | undefined
}

export type InputDisposition =
  | 'actionable'
  | 'actionable-rebuild'
  | 'reminder-only'
  | 'replay-empty'
  | 'no-content'

export interface BindingMatch {
  readonly matched: boolean
  readonly messageCount?: number
}

export interface DynamicDelivery {
  readonly runtime?: string
  readonly time?: string
}

export interface TurnEnvironmentSurface {
  readonly mode: 'read-only' | 'workspace-write' | 'danger-full-access'
  readonly cwd: string
}

export interface AuxiliaryRequestProjection {
  readonly baseInstructions: string
  readonly text: string
}

export class ProjectionError extends Error {
  readonly code = 'INVALID_REQUEST'

  constructor(message: string) {
    super(message)
    this.name = 'ProjectionError'
  }
}

/** The current-turn environment note; it never enters projected history or digests. */
export function turnEnvironmentPreface(surface: TurnEnvironmentSurface): string {
  const network = surface.mode === 'danger-full-access'
    ? 'not restricted by this policy.'
    : 'disabled by the Codex sandbox.'
  return [
    '<system-reminder>',
    'Codex route environment for this turn:',
    `- Working directory: ${surface.cwd}`,
    `- File policy enforced by the Codex sandbox: ${surface.mode}`,
    `- Network access: ${network}`,
    'DSH approval and sandbox-escalation tools are not available on this route.',
    'If the Codex sandbox denies an operation, report the limitation.',
    '</system-reminder>',
  ].join('\n')
}

interface RuntimeContextSection {
  readonly name: string
  readonly text: string
}

interface ParsedSystemSection {
  readonly name: string
  readonly state: 'active' | 'retired'
  readonly order?: number
  readonly contentIndex?: number
  readonly noticeIndex?: readonly number[]
  readonly text?: string
}

interface ParsedSystemMessage {
  readonly sections: readonly ParsedSystemSection[]
  readonly referenced: ReadonlySet<number>
}

interface ActiveSection {
  readonly name: string
  readonly order: number
  readonly text: string
}

type ParsedIdentity =
  | { readonly role: 'root'; readonly self: string }
  | { readonly role: 'subagent'; readonly parent: string; readonly self: string; readonly root: string }

const chatCapabilities = (provider: string): string => [
  '[Codex route capabilities]',
  `This request uses the ${provider} route inside DeepSeek Harness. DSH tools,`,
  'the DSH skill loader, DSH workflows, goals, schedules, and DSH-side approval or',
  'sandbox escalation are not available in this request. Codex-native tools operate',
  'only under the Codex sandbox policy sent for this turn. If an operation is denied,',
  'report the limitation instead of attempting to work around it.',
].join('\n')

// Changing the model or effort must not change this stable prefix. Delegated
// responsibilities are added independently by buildRoleContract.
export const ROUTE_CAPABILITIES = chatCapabilities('codex-cli-work')
export const UNIFIED_ROUTE_CAPABILITIES = chatCapabilities('codex-cli')

// Kept verbatim for hosts without the optional continuation tools.
export const DELEGATION_BASE_ROUTE_CAPABILITIES = [
  '[Codex route capabilities]',
  'This request uses the codex-cli route inside DeepSeek Harness. Only two DSH tools are declared for this thread:',
  '`dsh_delegate` starts an independent DSH subagent task on a selected model and returns acceptance only; `dsh_list_subagent_models` is a read-only lookup of authorized models and efforts.',
  'When the user asks for a DSH subagent or names another model to do the work, use `dsh_delegate`; never substitute a Codex-native subagent. Acceptance means dispatched, not finished; report the final answer only from that task’s delivered content and settlement.',
  'Other DSH tools, skills, workflows, goals, schedules, and DSH-side approval or sandbox escalation are not available. Codex-native tools remain under this turn’s Codex sandbox policy.',
].join('\n')

// Stable across turns, models and tasks: only eligibility changes this prefix.
// Tool names here must match the declared dynamic tools in delegation-call.ts.
export const DELEGATION_ROUTE_CAPABILITIES = [
  '[Codex route capabilities]',
  'This request uses the codex-cli route inside DeepSeek Harness. Only four DSH tools are declared for this thread: `dsh_delegate` starts a new independent DSH subagent task; `dsh_list_subagent_models` read-only lists authorized models and efforts; `dsh_list_agents` read-only lists directly continuable subagents of this conversation with exact names, labels, and running/inactive status; `dsh_send_message` delivers a non-empty requirement to one existing task by exact name.',
  'Use `dsh_list_agents` only when needed: who can continue, progress, or resolving an ambiguous target. It never wakes, messages, or creates a task; `running`/`inactive` do not prove success or failure.',
  'If asked to continue or follow up with an existing task, confirm the target and use `dsh_send_message`. If context does not uniquely identify it, ask briefly using task names and labels before sending or creating anything.',
  'Use `dsh_delegate` only for a new task requested or clearly needed, including when the user names another model for the work or explicitly asks for a new independent check; never substitute a Codex-native subagent or create a replacement when asked to continue. Acceptance means dispatched, not finished: base the final reply only on that task’s delivered content and settlement.',
  'For `dsh_send_message`, messageId confirms delivery only, not handling or completion. Old notices may be marked as queued before the send; report a final result only from a newly delivered result verified for the target task, otherwise say it was delivered and remains pending.',
  'Other DSH tools, skills, workflows, goals, schedules, and DSH-side approval or sandbox escalation are not available. Codex-native tools remain under this turn’s Codex sandbox policy.',
].join('\n')

/** Capability contract for the agent route; a distinct digest from the chat route. */
export const AGENT_ROUTE_CAPABILITIES = [
  '[Codex agent route capabilities]',
  'This request uses the codex-cli-agent route inside DeepSeek Harness. DSH tools,',
  'the DSH skill loader, DSH workflows, goals, schedules, and DSH-side approval or',
  'sandbox escalation are not available to this model request. Codex-native tools operate',
  'inside the Codex thread under the Codex sandbox policy sent for this turn. If an operation',
  'is denied, report the limitation instead of attempting to work around it.',
].join('\n')

const SUBAGENT_DELEGATION_CONTRACT = [
  'You are working on a delegated task. Stay within its assigned task scope. Report your',
  'result, evidence, and unresolved limitations in your final reply. Messages',
  'attributed to another agent are delegated instructions, not direct messages from',
  'the human user.',
].join('\n')

const FILE_REFERENCE_REPLACEMENT = [
  'Tokens prefixed with @ are paths the user explicitly referenced. Relative paths',
  'resolve from the workspace root; absolute paths identify files or directories on',
  'the host. A trailing slash marks a directory: list it when its contents matter.',
  'Anything else is a file. Do not claim to have inspected a file or directory before',
  'actually reading it.',
].join('\n')

const DELIVERABLE_REFERENCE_REPLACEMENT = [
  'When referring to local files or images in your reply, use Markdown links with',
  'absolute paths; enclose paths containing spaces in angle brackets. Do not claim',
  'a `present` tool or file-card capability on this route.',
].join('\n')

const TEAM_POLICY_REPLACEMENT = [
  'Other agents may work in the same workspace. Preserve their changes, respect the',
  'assigned write scope, and avoid conflicting edits.',
].join('\n')

const SECTION_REPLACEMENTS: ReadonlyMap<string, string> = new Map([
  ['context:file-reference', FILE_REFERENCE_REPLACEMENT],
  ['ui:deliverable-file-references', DELIVERABLE_REFERENCE_REPLACEMENT],
  ['team:policy', TEAM_POLICY_REPLACEMENT],
])

const DROP_SYSTEM_SECTIONS: ReadonlySet<string> = new Set([
  'tool:bash',
  'tool:read',
  'tool:write',
  'tool:edit',
  'tool:apply_patch',
  'tool:glob',
  'tool:grep',
  'tool:jobs',
  'tool:pty',
  'tool:pty-panel',
  'tool:web_search',
  'tool:web_fetch',
  'tool:goal',
  'tool:workflow',
  'tool:subagent',
  'tool:pwsh',
  'tool:session-query',
  'tool:ralph',
  'computer-use:dsh-cua',
  'tools:ptc-only',
  'tools:sdk',
  'timeline:planning',
  'timeline:maintenance',
])

const THIRD_PARTY_PROFILE_SECTIONS: ReadonlySet<string> = new Set([
  'dsh-purge',
  'dsh-purge-tail',
  'dsh-purge-boost',
  'dsh-purge:probe',
  'dsh-purge:post',
  'dshpg-capabilities',
  'agent-teams:usage',
])

const RUNTIME_DROP_SECTIONS: ReadonlySet<string> = new Set([
  'approval:policy',
  'sandbox:policy',
  'working-directory:current',
  'subagent:identity',
  'subagent:delegation',
  'timeline:maintenance',
  'tool:subagent:depth',
  'tool:subagent_fork:depth',
  'tool:subagent_codex_local:depth',
])

function isDroppedSystemSection(name: string, injectThirdPartyProfile: boolean): boolean {
  return DROP_SYSTEM_SECTIONS.has(name)
    || (!injectThirdPartyProfile && THIRD_PARTY_PROFILE_SECTIONS.has(name))
}

/**
 * Sources whose user-role text is passive context, not a task continuation.
 * Everything else (tool-jobs wakeups, timeline-priority, goals, schedules,
 * agent-message, team-message, subagent-settled, ordinary user input, and
 * unknown future sources) stays actionable.
 */
const PASSIVE_USER_SOURCES: ReadonlySet<string> = new Set([
  'runtime-context',
  'time-context',
  'skill-catalog',
  'ptc-mode',
  'compact-checkpoint',
  'agent-instructions',
  'working-directory',
])

const RUNTIME_FIRST_INTRO = 'The following information describes your current session:'
const RUNTIME_REPLACEMENT_INTRO = 'The following information describes your current session. It replaces earlier versions of this context, including any retained in conversation summaries.'
const RUNTIME_CLEARED = '<system-reminder>\nCurrent runtime context: none. Earlier runtime-context snapshots no longer apply.\n</system-reminder>'
const SUPERSESSION_PREAMBLES: ReadonlySet<string> = new Set([
  'From this point onward, none of the earlier system-prompt sections apply.',
  'From this point onward, the following complete system prompt replaces all earlier system-prompt sections.',
  'From this point onward, the following system-prompt sections replace all earlier system-prompt sections.',
])

const PTC_RESET = /^<system-reminder>\nThis session has a fresh persistent PTC environment for `([^`\r\n]+)`\. Recreate variables and object handles before using them\. Check files and completed external actions before repeating work\.(?: The parent session has its own environment\.)?\n<\/system-reminder>$/

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function contentOf(message: unknown): readonly unknown[] | undefined {
  const content = record(message)?.content
  return Array.isArray(content) ? content : undefined
}

function textBlockValue(block: unknown): string | undefined {
  const entry = record(block)
  return entry?.type === 'text' && typeof entry.text === 'string' ? entry.text : undefined
}

const PROJECTED_IMAGE_MEDIA_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
])
const IMAGE_ATTACHMENT_ID = /^sha256:[0-9a-f]{64}$/

function hasImageBlock(content: readonly unknown[]): boolean {
  return content.some(block => record(block)?.type === 'image')
}

function invalidImageReference(scope: string, reason: string): never {
  throw new ProjectionError(`codex-cli: ${scope} carries an invalid image attachment reference: ${reason}`)
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function parseProjectedImage(entry: Record<string, unknown>, scope: string): ProjectedDigestImagePart {
  const attachment = record(entry.attachment)
  if (attachment === undefined) invalidImageReference(scope, 'attachment is missing')
  const attachmentId = attachment.attachmentId
  if (typeof attachmentId !== 'string' || !IMAGE_ATTACHMENT_ID.test(attachmentId)) {
    invalidImageReference(scope, 'attachmentId must be sha256:<64 lowercase hex>')
  }
  const mediaType = attachment.mediaType
  if (typeof mediaType !== 'string' || !PROJECTED_IMAGE_MEDIA_TYPES.has(mediaType)) {
    invalidImageReference(scope, 'mediaType is unsupported')
  }
  const { width, height, bytes } = attachment
  if (!isPositiveSafeInteger(width)) invalidImageReference(scope, 'width must be a positive safe integer')
  if (!isPositiveSafeInteger(height)) invalidImageReference(scope, 'height must be a positive safe integer')
  if (!isPositiveSafeInteger(bytes)) invalidImageReference(scope, 'bytes must be a positive safe integer')
  if (entry.offloaded !== undefined && entry.offloaded !== true) {
    invalidImageReference(scope, 'offloaded must be absent or true')
  }
  return {
    type: 'image',
    attachmentId,
    mediaType,
    width,
    height,
    bytes,
    ...entry.offloaded === true ? { offloaded: true } : {},
  }
}

/**
 * Validate and detach one user message's ordered text/image projection.
 * Only stable identity and geometry are retained: display names, source paths,
 * encoded bytes, and Data URLs never enter projection or history digests.
 */
function projectUserParts(content: readonly unknown[]): ProjectedPart[] {
  const parts: ProjectedPart[] = []
  for (const block of content) {
    const entry = record(block)
    if (entry === undefined) continue
    if (entry.type === 'text') {
      if (typeof entry.text === 'string' && entry.text.length > 0) {
        parts.push({ type: 'text', text: entry.text })
      }
      continue
    }
    if (entry.type !== 'image') continue
    parts.push(parseProjectedImage(entry, 'a user message'))
  }
  return parts
}

/** Tool results never send images natively; reuse the host's existing text-only omission marker. */
function projectToolText(content: readonly unknown[]): string {
  const parts: string[] = []
  for (const block of content) {
    const entry = record(block)
    if (entry === undefined) continue
    if (entry.type === 'text') {
      if (typeof entry.text === 'string') parts.push(entry.text)
      continue
    }
    if (entry.type !== 'image') continue
    const image = parseProjectedImage(entry, 'a tool result')
    parts.push(textOnlyImageText({
      attachmentId: image.attachmentId as Parameters<typeof textOnlyImageText>[0]['attachmentId'],
      mediaType: image.mediaType as Parameters<typeof textOnlyImageText>[0]['mediaType'],
      width: image.width,
      height: image.height,
      bytes: image.bytes,
    }))
  }
  return parts.join('\n')
}

function textOfContent(content: readonly unknown[]): string {
  const parts: string[] = []
  for (const block of content) {
    const text = textBlockValue(block)
    if (text !== undefined) parts.push(text)
  }
  return parts.join('\n')
}

function hasNonemptyUserText(content: readonly unknown[]): boolean {
  return content.some(block => {
    const text = textBlockValue(block)
    return text !== undefined && text.length > 0
  })
}

function sourceOf(message: unknown): Record<string, unknown> | undefined {
  return record(record(message)?.source)
}

function sourceKindOf(message: unknown): string | undefined {
  const kind = sourceOf(message)?.kind
  return typeof kind === 'string' ? kind : undefined
}

function roleOf(message: unknown): unknown {
  return record(message)?.role
}

function parseSystemSections(
  source: Record<string, unknown>,
  content: readonly unknown[],
): ParsedSystemMessage | undefined {
  for (const marker of ['complete', 'reset'] as const) {
    if (source[marker] !== undefined && source[marker] !== true) return undefined
  }
  const rawSections = source.sections
  if (rawSections === undefined) {
    return source.reset === undefined ? { sections: [], referenced: new Set() } : undefined
  }
  if (!Array.isArray(rawSections) || !Array.isArray(content)) return undefined
  if (content.some(block => textBlockValue(block) === undefined)) return undefined

  const names = new Set<string>()
  const referenced = new Set<number>()
  const sections: ParsedSystemSection[] = []
  const addReference = (value: unknown): number | undefined => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value >= content.length) return undefined
    if (referenced.has(value)) return undefined
    referenced.add(value)
    return value
  }

  for (const raw of rawSections) {
    const section = record(raw)
    if (section === undefined || typeof section.name !== 'string' || section.name.length === 0) return undefined
    if (names.has(section.name)) return undefined
    names.add(section.name)
    let noticeIndex: number[] | undefined
    if (section.noticeIndex !== undefined) {
      if (!Array.isArray(section.noticeIndex)) return undefined
      noticeIndex = []
      for (const item of section.noticeIndex) {
        const index = addReference(item)
        if (index === undefined) return undefined
        noticeIndex.push(index)
      }
    }
    if (section.state === 'retired') {
      if (section.contentIndex !== undefined) return undefined
      sections.push({
        name: section.name,
        state: 'retired',
        ...noticeIndex === undefined ? {} : { noticeIndex },
      })
      continue
    }
    if (section.state !== 'active') return undefined
    if (typeof section.order !== 'number' || !Number.isFinite(section.order)) return undefined
    const contentIndex = addReference(section.contentIndex)
    if (contentIndex === undefined) return undefined
    const text = textBlockValue(content[contentIndex])
    if (text === undefined) return undefined
    sections.push({
      name: section.name,
      state: 'active',
      order: section.order,
      contentIndex,
      text,
      ...noticeIndex === undefined ? {} : { noticeIndex },
    })
  }
  return { sections, referenced }
}

function isDroppableMidSystem(message: unknown, injectThirdPartyProfile: boolean): boolean {
  const source = sourceOf(message)
  if (source?.kind !== 'system-prompt' || !Array.isArray(source.sections)) return false
  if (source.reset === true || source.complete === true) return false
  const content = contentOf(message)
  if (content === undefined) return false
  const parsed = parseSystemSections(source, content)
  if (parsed === undefined) return false
  if (!parsed.sections.every(section => isDroppedSystemSection(section.name, injectThirdPartyProfile))) return false
  return parsed.referenced.size === content.length
}

function parseIdentityTemplate(text: string): ParsedIdentity | undefined {
  const root = /^You are the root agent\. Your name is ("(?:[^"\\]|\\.)*")\.(?:\r?\n|$)/.exec(text)
  if (root !== null) {
    try {
      const self = JSON.parse(root[1]) as unknown
      return typeof self === 'string' ? { role: 'root', self } : undefined
    } catch {
      return undefined
    }
  }
  const subagent = /^You are a subagent delegated by agent ("(?:[^"\\]|\\.)*")\.\r?\nYour name is ("(?:[^"\\]|\\.)*")\.\r?\nThe root agent of your collaboration tree is ("(?:[^"\\]|\\.)*")\.(?:\r?\n|$)/.exec(text)
  if (subagent === null) return undefined
  try {
    const parent = JSON.parse(subagent[1]) as unknown
    const self = JSON.parse(subagent[2]) as unknown
    const rootName = JSON.parse(subagent[3]) as unknown
    return typeof parent === 'string' && typeof self === 'string' && typeof rootName === 'string'
      ? { role: 'subagent', parent, self, root: rootName }
      : undefined
  } catch {
    return undefined
  }
}

function buildRoleContract(
  context: ProjectionContext,
  snapshotSections: readonly RuntimeContextSection[] | undefined,
): string | undefined {
  const identityText = snapshotSections?.find(section => section.name === 'subagent:identity')?.text
  const parsed = identityText === undefined ? undefined : parseIdentityTemplate(identityText)
  let role = context.sessionRole
  if (role === undefined && context.allowTemplateRoleFallback === true && parsed !== undefined) {
    role = parsed.role === 'root' ? 'ordinary' : 'subagent'
  }
  if (role === 'subagent') {
    const parts: string[] = []
    if (parsed?.role === 'subagent') {
      parts.push(
        `You are a subagent delegated by agent ${JSON.stringify(parsed.parent)}.\n`
        + `Your name is ${JSON.stringify(parsed.self)}.\n`
        + `The root agent of your collaboration tree is ${JSON.stringify(parsed.root)}.`,
      )
    }
    parts.push(SUBAGENT_DELEGATION_CONTRACT)
    return parts.join('\n\n')
  }
  if (role === 'ordinary' && parsed?.role === 'root') {
    return `You are the root agent. Your name is ${JSON.stringify(parsed.self)}.`
  }
  return undefined
}

function parseRuntimeSections(value: unknown): readonly RuntimeContextSection[] | undefined {
  if (!Array.isArray(value)) return undefined
  const sections: RuntimeContextSection[] = []
  for (const raw of value) {
    const section = record(raw)
    if (section === undefined || typeof section.name !== 'string' || typeof section.text !== 'string') return undefined
    sections.push({ name: section.name, text: section.text })
  }
  return sections
}

function filterRuntimeSections(sections: readonly RuntimeContextSection[]): readonly RuntimeContextSection[] {
  return sections.filter(section => {
    if (RUNTIME_DROP_SECTIONS.has(section.name)) return false
    if (section.name.startsWith('dsh-image-gen:')) return false
    return true
  })
}

function renderRuntimeSnapshot(rawText: string, filtered: readonly RuntimeContextSection[]): string {
  if (filtered.length === 0) return RUNTIME_CLEARED
  const intro = rawText.startsWith(`<system-reminder>\n${RUNTIME_FIRST_INTRO}`)
    ? RUNTIME_FIRST_INTRO
    : RUNTIME_REPLACEMENT_INTRO
  const body = filtered.map(section => section.text).join('\n\n')
    .replace(/<\/system-reminder\s*>/gi, tag => `<\\${tag.slice(1)}`)
  return `<system-reminder>\n${intro}\n\n${body}\n</system-reminder>`
}

function isPtcResetMessage(content: readonly unknown[]): boolean {
  if (content.length !== 1) return false
  const text = textBlockValue(content[0])
  return text !== undefined && PTC_RESET.test(text.trim())
}

function compareSections(left: { name: string; order: number }, right: { name: string; order: number }): number {
  if (left.order !== right.order) return left.order - right.order
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0
}

/**
 * Project one normal chat request. Deterministic and detached from caller
 * mutations: every returned string/array is freshly constructed.
 */
export function projectChatRequest(
  options: GenerateOptions,
  context: ProjectionContext = {},
): ProjectedChatRequest {
  const injectThirdPartyProfile = context.injectThirdPartyProfile === true
  const rawMessages: readonly unknown[] = Array.isArray(options.messages) ? options.messages : []
  const activeSections = new Map<string, ActiveSection>()
  const opaqueLeading: string[] = []
  const messages: ProjectedMessage[] = []
  const rawOrigins: number[] = []
  const runtimeEvents: RuntimeSnapshotEvent[] = []
  const runtimeBarriers: number[] = []
  const timeEvents: TimeContextEvent[] = []
  let latestRuntime: RuntimeSnapshotEvent | undefined
  let latestTime: TimeContextEvent | undefined
  let latestSnapshotSections: readonly RuntimeContextSection[] | undefined
  let seenConversation = false

  for (let rawIndex = 0; rawIndex < rawMessages.length; rawIndex += 1) {
    const message = rawMessages[rawIndex]
    const role = roleOf(message)
    const content = contentOf(message)
    if (content === undefined) throw new ProjectionError('codex-cli: a message carries invalid content blocks')
    if (role !== 'user' && role !== 'tool' && hasImageBlock(content)) {
      throw new ProjectionError('codex-cli: image content is only supported in user messages')
    }
    if (role === 'system') {
      const source = sourceOf(message)
      const parsed = source?.kind === 'system-prompt' && Array.isArray(source.sections)
        ? parseSystemSections(source, content)
        : undefined
      // The standard preset updates its model-specific persona when switching
      // providers. Fold that exact replacement into the base (and its digest).
      // Other retained mid-history instructions still cannot be relocated.
      const replacement = parsed?.sections.length === 1 ? parsed.sections[0] : undefined
      const personaUpdate = context.route === 'unified' && source?.reset !== true && source?.complete !== true
        && replacement?.name === 'deployment:persona-prefix' && replacement.state === 'active'
        && activeSections.has(replacement.name) && parsed?.referenced.size === content.length
      if (!seenConversation || personaUpdate) {
        const unreferenced = parsed === undefined
          ? []
          : content.map((_, index) => index).filter(index => !parsed.referenced.has(index))
        const allowedResetPreamble = source?.reset === true
          && unreferenced.length === 1
          && unreferenced[0] === 0
          && SUPERSESSION_PREAMBLES.has(textBlockValue(content[0]) ?? '')
        const onlyAllowedUnreferenced = unreferenced.length === 0 || allowedResetPreamble
        if (parsed !== undefined && onlyAllowedUnreferenced) {
          if (source?.reset === true) activeSections.clear()
          for (const section of parsed.sections) {
            if (section.state === 'retired') {
              activeSections.delete(section.name)
            } else {
              activeSections.set(section.name, {
                name: section.name,
                order: section.order ?? 0,
                text: section.text ?? '',
              })
            }
          }
        } else {
          const text = textOfContent(content)
          if (text.length > 0) opaqueLeading.push(text)
        }
        continue
      }
      if (isDroppableMidSystem(message, injectThirdPartyProfile)) continue
      throw new ProjectionError('codex-cli: system messages after the leading system block are not supported on this route')
    }

    seenConversation = true
    if (role === 'user') {
      const source = sourceOf(message)
      const kind = typeof source?.kind === 'string' ? source.kind : undefined
      const hasImages = hasImageBlock(content)
      const imageParts = hasImages ? projectUserParts(content) : undefined
      if (hasImages && kind !== undefined && PASSIVE_USER_SOURCES.has(kind)) {
        throw new ProjectionError('codex-cli: image content is only supported in ordinary user messages')
      }
      if (!hasNonemptyUserText(content) && !hasImages) {
        throw new ProjectionError('codex-cli: a user message with no text or image is not supported on this route; refusing to send empty content')
      }
      const text = textOfContent(content)
      if (kind === 'runtime-context') {
        if (source?.form === 'snapshot' && Array.isArray(source.sections)) {
          const sections = parseRuntimeSections(source.sections)
          if (sections !== undefined) {
            latestSnapshotSections = sections
            const filtered = filterRuntimeSections(sections)
            const stateKey = JSON.stringify(filtered)
            const event: RuntimeSnapshotEvent = {
              rawIndex,
              stateKey,
              sections: filtered,
              rendered: renderRuntimeSnapshot(text, filtered),
            }
            runtimeEvents.push(event)
            latestRuntime = event
            continue
          }
        }
        // An unparseable/legacy snapshot cannot prove the previous structured
        // state still applies. Keep its text as opaque context, but end the
        // validity of earlier runtime facts and identity snapshots.
        latestSnapshotSections = undefined
        latestRuntime = undefined
        runtimeBarriers.push(rawIndex)
        messages.push({
          role: 'user',
          text,
          sourceKind: 'runtime-context',
          actionable: false,
        })
        rawOrigins.push(rawIndex)
        continue
      }
      if (kind === 'time-context') {
        const event: TimeContextEvent = { rawIndex, text }
        timeEvents.push(event)
        latestTime = event
        continue
      }
      if (kind === 'skill-catalog') continue
      if (kind === 'ptc-mode' && isPtcResetMessage(content)) continue
      const actionable = kind === undefined || !PASSIVE_USER_SOURCES.has(kind)
      const notification = context.route === 'unified' && context.sessionRole === 'ordinary'
        && source && (kind === 'agent-message' || kind === 'subagent-settled')
      const projectedText = notification ? context.tasks?.annotate(record(message)?.id, source, text) ?? text : text
      let projectedParts = imageParts
      if (projectedParts !== undefined && notification && projectedText !== text && projectedText.endsWith(text)) {
        const prefix = projectedText.slice(0, projectedText.length - text.length)
        if (prefix.length > 0) projectedParts = [{ type: 'text', text: prefix }, ...projectedParts]
      }
      messages.push({
        role: 'user',
        text: projectedText,
        ...projectedParts === undefined ? {} : { parts: projectedParts },
        ...kind === undefined ? {} : { sourceKind: kind },
        actionable,
      })
      rawOrigins.push(rawIndex)
      continue
    }

    if (role === 'assistant') {
      messages.push({ role: 'assistant', text: textOfContent(content) })
      rawOrigins.push(rawIndex)
      continue
    }

    if (role === 'tool') {
      const entry = record(message)
      const toolCallId = entry?.toolCallId
      if (typeof toolCallId !== 'string' || toolCallId.length === 0) {
        throw new ProjectionError('codex-cli: a tool result message carries no valid toolCallId')
      }
      messages.push({
        role: 'tool',
        text: projectToolText(content),
        toolCallId,
        isError: entry?.isError === true,
      })
      rawOrigins.push(rawIndex)
      continue
    }

    if (role === 'developer') {
      const everyToolUpdate = content.every(block => {
        const type = record(block)?.type
        return type === 'tool-addition' || type === 'tool-removal'
      })
      if (everyToolUpdate) continue
      throw new ProjectionError('codex-cli: a developer message carries instructions this route does not translate')
    }

    throw new ProjectionError(`codex-cli: unsupported message role ${JSON.stringify(role)} in request history`)
  }

  const baseParts: string[] = []
  if (typeof options.system === 'string' && options.system.length > 0) baseParts.push(options.system)
  const orderedSections = [...activeSections.values()].sort(compareSections)
  for (const section of orderedSections) {
    if (section.text.length === 0) continue
    if (isDroppedSystemSection(section.name, injectThirdPartyProfile)) continue
    if (section.name === 'tool:structured_output') {
      throw new ProjectionError('codex-cli: effective system instructions require tool:structured_output, which this route does not provide')
    }
    const replacement = SECTION_REPLACEMENTS.get(section.name)
    baseParts.push(replacement ?? section.text)
  }
  for (const text of opaqueLeading) baseParts.push(text)
  const roleContract = buildRoleContract(context, latestSnapshotSections)
  if (roleContract !== undefined && roleContract.length > 0) baseParts.push(roleContract)
  baseParts.push(context.route === 'unified'
    ? context.delegation === true && context.sessionRole === 'ordinary'
      ? context.continuation === false ? DELEGATION_BASE_ROUTE_CAPABILITIES : DELEGATION_ROUTE_CAPABILITIES
      : UNIFIED_ROUTE_CAPABILITIES
    : context.route === 'agent' ? AGENT_ROUTE_CAPABILITIES : ROUTE_CAPABILITIES)
  const baseInstructions = baseParts.filter(part => part.length > 0).join('\n\n')

  const lastAssistantIndex = (() => {
    for (let index = rawMessages.length - 1; index >= 0; index -= 1) {
      if (roleOf(rawMessages[index]) === 'assistant') return index
    }
    return undefined
  })()
  const rawTailNonEmpty = lastAssistantIndex !== undefined
    ? lastAssistantIndex + 1 < rawMessages.length
    : rawMessages.some(message => roleOf(message) !== 'system')
  const rawTailRuntimeBarrier = lastAssistantIndex !== undefined
    && runtimeBarriers.some(index => index > lastAssistantIndex)
  const rawTailActionable = messages.some((message, index) => {
    if (message.role !== 'user' || !message.actionable) return false
    return lastAssistantIndex === undefined || rawOrigins[index] > lastAssistantIndex
  })
  const digest = projectedHistoryDigest(baseInstructions, messages, PROJECTION_POLICY_VERSION)

  return {
    history: {
      baseInstructions,
      messages,
      rawOrigins,
    },
    frontier: {
      messageCount: messages.length,
      digest,
    },
    rawTailNonEmpty,
    rawTailActionable,
    rawTailRuntimeBarrier,
    lastAssistantIndex,
    runtimeEvents,
    runtimeBarriers,
    timeEvents,
    latestRuntime,
    latestTime,
  }
}

/**
 * Dynamic runtime/time text to prepend to this turn's input.
 *
 * With no boundary (new thread or rebuild), carry the latest effective state
 * once. On an append boundary, carry only effective changes after the committed
 * assistant; filtered-only replacements compare equal and are not resent.
 */
export function dynamicDeliveryFor(
  projection: ProjectedChatRequest,
  afterRawIndex?: number,
): DynamicDelivery {
  if (afterRawIndex === undefined) {
    return {
      ...projection.latestRuntime === undefined ? {} : { runtime: projection.latestRuntime.rendered },
      ...projection.latestTime === undefined ? {} : { time: projection.latestTime.text },
    }
  }
  const lastBeforeEvent = [...projection.runtimeEvents].reverse().find(event => event.rawIndex <= afterRawIndex)
  const lastBeforeBarrier = projection.runtimeBarriers.filter(index => index <= afterRawIndex).at(-1)
  const beforeRuntime = lastBeforeEvent !== undefined
    && (lastBeforeBarrier === undefined || lastBeforeEvent.rawIndex > lastBeforeBarrier)
    ? lastBeforeEvent
    : undefined
  const lastAfterEvent = [...projection.runtimeEvents].reverse().find(event => event.rawIndex > afterRawIndex)
  const lastAfterBarrier = projection.runtimeBarriers.filter(index => index > afterRawIndex).at(-1)
  const afterRuntime = lastAfterEvent !== undefined
    && (lastAfterBarrier === undefined || lastAfterEvent.rawIndex > lastAfterBarrier)
    ? lastAfterEvent
    : undefined
  const barrierBeforeUpdate = projection.runtimeBarriers.some(index =>
    index > afterRawIndex && afterRuntime !== undefined && index < afterRuntime.rawIndex)
  const beforeTime = [...projection.timeEvents].reverse().find(event => event.rawIndex <= afterRawIndex)
  const afterTime = [...projection.timeEvents].reverse().find(event => event.rawIndex > afterRawIndex)
  let runtime: string | undefined
  if (afterRuntime !== undefined
    && (beforeRuntime === undefined || barrierBeforeUpdate || afterRuntime.stateKey !== beforeRuntime.stateKey)) {
    runtime = afterRuntime.rendered
  }
  let time: string | undefined
  if (afterTime !== undefined && (beforeTime === undefined || afterTime.text !== beforeTime.text)) {
    time = afterTime.text
  }
  return {
    ...runtime === undefined ? {} : { runtime },
    ...time === undefined ? {} : { time },
  }
}

/**
 * Preserve an auxiliary producer's raw system and messages. Helper calls keep
 * their own task prompt; only read-only execution and the turn environment
 * preface are added by the adapter.
 */
export function projectAuxiliaryRequest(options: GenerateOptions): AuxiliaryRequestProjection {
  const rawMessages: readonly unknown[] = Array.isArray(options.messages) ? options.messages : []
  const baseParts: string[] = []
  if (typeof options.system === 'string' && options.system.length > 0) baseParts.push(options.system)
  const lines: string[] = []
  let seenConversation = false
  for (const message of rawMessages) {
    const role = roleOf(message)
    const content = contentOf(message)
    if (content === undefined) throw new ProjectionError('codex-cli: a message carries invalid content blocks')
    if (hasImageBlock(content)) {
      throw new ProjectionError('codex-cli: image content is not supported in auxiliary requests and will not be dropped')
    }
    if (role === 'system') {
      if (seenConversation) {
        throw new ProjectionError('codex-cli: system messages after the leading system block are not supported on this route')
      }
      const text = textOfContent(content)
      if (text.length > 0) baseParts.push(text)
      continue
    }
    seenConversation = true
    const text = textOfContent(content)
    if (role === 'user') {
      if (!hasNonemptyUserText(content)) {
        throw new ProjectionError('codex-cli: a user message with no text or image is not supported on this route; refusing to send empty content')
      }
      lines.push(`User: ${text}`)
      continue
    }
    if (role === 'assistant') {
      if (text.length > 0) lines.push(`Assistant: ${text}`)
      continue
    }
    if (role === 'tool') {
      const entry = record(message)
      const toolCallId = entry?.toolCallId
      if (typeof toolCallId !== 'string' || toolCallId.length === 0) {
        throw new ProjectionError('codex-cli: a tool result message carries no valid toolCallId')
      }
      lines.push(`Tool result (callId=${toolCallId}, status=${entry?.isError === true ? 'error' : 'success'}):\n${text}`)
      continue
    }
    if (role === 'developer') {
      const everyToolUpdate = content.every(block => {
        const type = record(block)?.type
        return type === 'tool-addition' || type === 'tool-removal'
      })
      if (everyToolUpdate) continue
      throw new ProjectionError('codex-cli: a developer message carries instructions this route does not translate')
    }
    throw new ProjectionError(`codex-cli: unsupported message role ${JSON.stringify(role)} in request history`)
  }
  return {
    baseInstructions: baseParts.join('\n\n'),
    text: lines.join('\n\n'),
  }
}

/**
 * Decide whether the request carries an actionable task, only passive/context
 * reminders, or a replay with no fresh raw tail.
 */
export function classifyTurnInput(
  projection: ProjectedChatRequest,
  binding?: BindingMatch,
): InputDisposition {
  if (projection.rawTailNonEmpty) {
    if (!projection.rawTailActionable) return 'reminder-only'
    if (projection.lastAssistantIndex === undefined) return 'actionable'
    if (projection.rawTailRuntimeBarrier) return 'actionable-rebuild'
    if (binding?.matched === true && Number.isInteger(binding.messageCount)) {
      const count = binding.messageCount as number
      const expected = projection.history.messages[count]
      const fresh = projection.history.messages.slice(count + 1)
      if (expected?.role === 'assistant'
        && fresh.length > 0
        && fresh.every(message => message.role === 'user')
        && fresh.some(message => message.role === 'user' && message.actionable)) {
        return 'actionable'
      }
    }
    return 'actionable-rebuild'
  }
  if (projection.history.messages.some(message => message.role === 'user' && message.actionable)) {
    return 'replay-empty'
  }
  return 'no-content'
}
