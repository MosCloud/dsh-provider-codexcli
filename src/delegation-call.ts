/** OpenAI-main-session delegation through declared Codex dynamic tools and DSH's own execution path. */
import type { Context } from '@deepseek-ai/cordis'
import { delegationDepthOf } from '@deepseek-ai/dsh-subagent'
import type { ReasoningEffortId, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { DelegationSource } from './delegation.ts'
import {
  DelegationDispatch, DelegationSubmitError, allowedRoutes, messageOf, providerRows, requireAllowed,
  requireSpawn, type Parent,
} from './delegation-dispatch.ts'
import {
  canonicalProvider, describeCodexModel, describeDelegateModel, describeProvider, resolveCodexModel, resolveDelegateModel,
} from './delegation-shortcut.ts'
import { directTaskName, readTasks, title } from './delegation-task.ts'

export interface DynamicToolSpec {
  readonly type: 'function'
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
}
export type DelegationReply =
  | { readonly success: true; readonly contentItems: readonly { readonly type: 'inputText'; readonly text: string }[] }
  | { readonly success: false; readonly errorMessage: string }
export interface DelegationAccess {
  readonly tools: readonly DynamicToolSpec[]
  /** Still the same live eligible parent, selection, and exact host tools. */
  verify(): boolean
  /** Execute one already-authenticated tool call for this parent. */
  invoke(tool: string, args: unknown, signal: AbortSignal, callId: string): Promise<DelegationReply>
  /** Short summary built from structured acceptance facts of this request, if any. */
  acceptedText?(): string | undefined
}

export const DELEGATION_TOOLS: readonly DynamicToolSpec[] = Object.freeze([
  {
    type: 'function', name: 'dsh_delegate',
    description: 'Start a new independent DSH subagent task on another model and return acceptance with the task name and actual selection. Give it a self-contained task; DSH delivers the subagent result and completion notice to this conversation automatically, so do not wait, poll, or duplicate the call. Omit provider/model to use the configured OpenAI delegation defaults; pass provider and exact model from dsh_list_subagent_models for other authorized providers. Use only to actually delegate work requested or clearly needed, never to discuss or compare models, when the user asked you to work independently, or to find or message an existing agent.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['task'],
      properties: {
        task: { type: 'string', description: 'Self-contained task and all context the subagent needs.' },
        description: { type: 'string', description: 'Optional short task label in the user’s language.' },
        provider: { type: 'string', description: 'Provider id or name from dsh_list_subagent_models; omit for OpenAI codex-cli defaults.' },
        model: { type: 'string', description: 'Exact authorized model id or full display name. Omit to use the configured OpenAI default.' },
        reasoning_effort: { type: 'string', description: 'Optional supported reasoning effort or auto; otherwise the target’s own default applies.' },
      },
    },
  },
  {
    type: 'function', name: 'dsh_list_subagent_models',
    description: 'Read-only lookup of authorized subagent providers, models and reasoning efforts through DSH. Call on demand when choosing a model; it starts no task and changes nothing. No arguments lists providers; provider lists its models; provider plus model lists that model’s reasoning efforts.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        provider: { type: 'string', description: 'Provider id from the no-argument listing.' },
        model: { type: 'string', description: 'Exact model id; requires provider.' },
      },
    },
  },
])

interface Snapshot {
  readonly agent: Parent
  readonly provider: string
  readonly model: string
  readonly ownsTurn: (() => boolean) | undefined
  readonly dedicated: ToolDefinition | undefined
  readonly native: ToolDefinition | undefined
  readonly list: ToolDefinition
}
interface ParsedArgs {
  readonly task: string
  readonly label: string
  readonly provider?: string
  readonly model?: string
  readonly effort?: string
}
interface Owner { owns(tool: ToolDefinition | undefined): boolean }
export interface DelegationAcceptance {
  readonly selection: string
  readonly name: string
  readonly label: string
}
interface DelegationOutcome {
  readonly reply: DelegationReply
  readonly submitted: boolean
  readonly acceptance?: DelegationAcceptance
}

const ALLOWED_KEYS = new Set(['task', 'description', 'provider', 'model', 'reasoning_effort'])
const fail = (error: unknown): DelegationReply => ({ success: false, errorMessage: messageOf(error) })
const accepted = (selection: string, name: string, label: string): DelegationReply => ({
  success: true,
  contentItems: [{
    type: 'inputText',
    text: '已受理 · ' + selection + ' · ' + name + ' · ' + label
      + '。当前状态：已受理，子任务尚未完成；DSH 会在收到反馈或结算时自动送达本会话，请结束当前步骤，不要轮询或重复派发。',
  }],
})
function acceptanceText(tasks: readonly DelegationAcceptance[]) {
  if (tasks.length === 0) return undefined
  return tasks.map(task => '已受理 · ' + task.selection + ' · ' + task.name + ' · ' + task.label).join('\n')
}

function parseArgs(raw: unknown): ParsedArgs {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('参数必须是对象。')
  const record = raw as Record<string, unknown>
  for (const key of Object.keys(record)) if (!ALLOWED_KEYS.has(key)) throw new Error('不支持的参数：' + key)
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined && typeof value !== 'string') throw new Error('参数 ' + key + ' 必须是字符串。')
  }
  const task = typeof record.task === 'string' ? record.task : ''
  if (!task.trim()) throw new Error('task 不能为空。')
  const optional = (key: string) => {
    const value = record[key]
    if (value === undefined) return undefined
    const text = value as string
    if (!text.trim() || text !== text.trim() || /\p{Cc}/u.test(text)) throw new Error('参数 ' + key + ' 无效。')
    return text
  }
  const description = optional('description')
  const provider = optional('provider')
  const model = optional('model')
  const effort = optional('reasoning_effort')
  const label = title(description ?? task.trimStart().split(/[\r\n\u2028\u2029]/u, 1)[0])
  if (!label.trim()) throw new Error('任务标题不能为空。')
  return {
    task, label,
    ...provider === undefined ? {} : { provider },
    ...model === undefined ? {} : { model },
    ...effort === undefined ? {} : { effort },
  }
}

function toolCallId(prefix: string, callId: string): ToolCallId {
  return (prefix + callId) as ToolCallId
}

export function createDelegationGateway(ctx: Context, source: DelegationSource) {
  const dispatch = new DelegationDispatch(ctx, source)
  const owner = () => ctx.get('codexCliDedicated') as Owner | undefined

  function snapshot(sessionId: string, ownsTurn?: () => boolean): Snapshot | undefined {
    try {
      const agent = ctx.agents.get(sessionId as never)
      if (!agent || ctx.sessions.get(sessionId as never) !== agent.session) return undefined
      if ((agent.session.header.origin ?? 'ordinary') !== 'ordinary') return undefined
      if (delegationDepthOf(agent) !== 0 || ctx.subagents.rootOf(agent) !== agent) return undefined
      const current = agent.model.current()
      if (current?.provider !== 'codex-cli' || !current.model) return undefined
      if (!ctx.subagents.resolveMaxDepth()) return undefined
      const list = ctx.tools.get('list_subagent_models', agent)
      if (!list) return undefined
      const dedicatedTool = ctx.tools.get('subagent_codex_local', agent)
      const dedicated = dedicatedTool && owner()?.owns(dedicatedTool) ? dedicatedTool : undefined
      const native = ctx.tools.get('subagent', agent)
      if (!dedicated && !native) return undefined
      return { agent, provider: current.provider, model: current.model, ownsTurn, dedicated, native, list }
    } catch {
      return undefined
    }
  }

  function verifySnapshot(snap: Snapshot): boolean {
    try {
      const { agent } = snap
      if (snap.ownsTurn !== undefined && !snap.ownsTurn()) return false
      if (ctx.agents.get(agent.id) !== agent || ctx.sessions.get(agent.id) !== agent.session) return false
      if ((agent.session.header.origin ?? 'ordinary') !== 'ordinary') return false
      if (delegationDepthOf(agent) !== 0 || ctx.subagents.rootOf(agent) !== agent) return false
      const current = agent.model.current()
      if (current?.provider !== snap.provider || current.model !== snap.model) return false
      if (!ctx.subagents.resolveMaxDepth()) return false
      if (ctx.tools.get('list_subagent_models', agent) !== snap.list) return false
      const dedicated = ctx.tools.get('subagent_codex_local', agent)
      if (dedicated !== snap.dedicated || (dedicated !== undefined && !owner()?.owns(dedicated))) return false
      if (ctx.tools.get('subagent', agent) !== snap.native) return false
      source.snapshot()
      return true
    } catch {
      return false
    }
  }

  async function listModels(snap: Snapshot, args: unknown, signal: AbortSignal, callId: string): Promise<DelegationReply> {
    if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new Error('参数必须是对象。')
    const record = args as Record<string, unknown>
    const request: { provider?: string; model?: string } = {}
    for (const [key, value] of Object.entries(record)) {
      if (key !== 'provider' && key !== 'model') throw new Error('不支持的参数：' + key)
      if (typeof value !== 'string') throw new Error('参数 ' + key + ' 必须是字符串。')
      if (value.length > 0) request[key] = value
    }
    if (request.model !== undefined && request.provider === undefined) throw new Error('model 需要同时提供 provider。')
    if (ctx.tools.get('list_subagent_models', snap.agent) !== snap.list) throw new Error('选型查询工具已变更。')
    const batch = await ctx.tools.execute({
      agent: snap.agent, signal,
      calls: [{ type: 'tool-call', id: toolCallId('codex-list:', callId), name: 'list_subagent_models', arguments: JSON.stringify(request) }],
    })
    const result = batch.results[0]?.result
    if (result?.isError) throw new Error(result.error.message)
    if (typeof result?.value !== 'string') throw new Error('选型查询未返回文本。')
    return { success: true, contentItems: [{ type: 'inputText', text: result.value }] }
  }

  async function codexDelegate(snap: Snapshot, parsed: ParsedArgs, signal: AbortSignal, callId: string, name: string): Promise<DelegationOutcome> {
    const { agent } = snap
    const tool = snap.dedicated
    if (!tool) throw new Error('当前会话未启用内置 OpenAI 专用委派工具。')
    const catalog = source.snapshot()
    const all = catalog.catalog.visibleRows
    const visible = all.filter(row => !catalog.models.length || catalog.models.includes(row.id))
    let model: string | undefined
    if (parsed.model !== undefined) model = resolveCodexModel(parsed.model, visible, all)
    const effortText = (value?: string) => !value || value === 'auto' ? 'Auto' : value
    const args = {
      name, description: parsed.label, prompt: parsed.task,
      ...model === undefined ? {} : { model },
      ...parsed.effort === undefined ? {} : { reasoning_effort: parsed.effort },
    }
    let handoff: { model: string; effort?: string } | undefined
    const verify = () => {
      signal.throwIfAborted()
      if (!verifySnapshot(snap)) throw new Error('委派能力或主会话已变更，请刷新后重试。')
      if (ctx.tools.get('subagent_codex_local', agent) !== tool || !owner()?.owns(tool)) throw new Error('专用委派工具已变更。')
      if (!source.snapshot().catalog.complete || !source.snapshot().catalog.fresh) throw new Error('无法核验模型目录，请刷新后重试。')
    }
    const outcome = await dispatch.submit({
      tool, toolName: 'subagent_codex_local', agent, signal,
      callId: toolCallId('codex-delegate:', callId), args, verify,
      onHandoff: selection => { handoff = selection },
    })
    try {
      const child = await ctx.subagents.resolveName(agent, name, signal)
      if (!(await readTasks(agent.session)).matches(name, child, parsed.label)) throw new Error('子任务目录尚未确认。')
      const actual = handoff?.model ?? model ?? ''
      const selection = describeCodexModel(actual, source.snapshot().catalog.visibleRows) + ' · '
        + effortText(handoff?.effort ?? parsed.effort)
      const acceptance = { selection, name, label: parsed.label }
      return { reply: accepted(selection, name, parsed.label), submitted: outcome.submitted, acceptance }
    } catch (error) {
      const message = '受理待核对，请先查看子任务目录，勿重复提交。' + messageOf(error)
      return { reply: { success: false, errorMessage: message }, submitted: outcome.submitted }
    }
  }

  async function nativeDelegate(snap: Snapshot, parsed: ParsedArgs, signal: AbortSignal, callId: string, name: string): Promise<DelegationOutcome> {
    const { agent } = snap
    const tool = snap.native
    if (!tool) throw new Error('当前会话未启用原生本地委派工具。')
    if (parsed.provider === undefined || parsed.model === undefined) {
      throw new Error('委派到其他提供方需要 provider 和 model；可用 dsh_list_subagent_models 查询已授权模型。')
    }
    const provider = canonicalProvider(parsed.provider, providerRows(ctx)).id
    if (provider === 'codex-cli') throw new Error('OpenAI 模型请使用内置 codex-cli 委派。')
    requireAllowed(ctx, provider)
    requireSpawn(ctx, agent, tool)
    const full = await ctx.llm.listModels(provider)
    const routes = allowedRoutes(ctx)
    const allowed = routes
      ? full.filter(row => routes.some(route => route.provider === provider && route.model === row.id))
      : full
    if (!routes?.some(route => route.provider === provider)) throw new Error('宿主未授权该子任务提供方。')
    if (!allowed.length) throw new Error('宿主未授权该子任务模型，或该提供方暂无可用模型。')
    const model = resolveDelegateModel(parsed.model, full, allowed)
    requireAllowed(ctx, provider, model)
    const displayModel = describeDelegateModel(model, full)
    const effort = parsed.effort === 'auto' ? undefined : parsed.effort
    const args = {
      name, description: parsed.label, prompt: parsed.task, provider, model,
      ...effort === undefined ? {} : { reasoning_effort: effort },
    }
    const execute = tool.execute
    let receivedEffort: string | undefined
    const verify = () => {
      signal.throwIfAborted()
      if (!verifySnapshot(snap)) throw new Error('委派能力或主会话已变更，请刷新后重试。')
      if (ctx.tools.get('subagent', agent) !== tool || tool.execute !== execute) throw new Error('委派工具已变更。')
      requireSpawn(ctx, agent, tool)
      requireAllowed(ctx, provider, model)
    }
    const outcome = await dispatch.submit({
      tool, toolName: 'subagent', agent, signal,
      callId: toolCallId('codex-delegate:', callId), args, verify,
      afterApproval: async () => {
        // Native continuable spawn does not preflight the model. Check the
        // allowed target after any approval, without imposing Codex defaults.
        signal.throwIfAborted()
        requireAllowed(ctx, provider, model)
        await ctx.llm.resolveCallConfig({ provider, model, reasoningEffort: effort as ReasoningEffortId | undefined }, signal)
        requireAllowed(ctx, provider, model)
      },
      onNative: received => { receivedEffort = received.reasoning_effort },
    })
    try {
      const child = await ctx.subagents.resolveName(agent, name, signal)
      if (!(await readTasks(agent.session)).matches(name, child, parsed.label)) throw new Error('子任务目录尚未确认。')
      const effortText = (value?: string) => !value || value === 'auto' ? 'Auto' : value
      const selection = describeProvider(provider, providerRows(ctx)) + ' · ' + displayModel + ' · ' + effortText(receivedEffort)
      const acceptance = { selection, name, label: parsed.label }
      return { reply: accepted(selection, name, parsed.label), submitted: outcome.submitted, acceptance }
    } catch (error) {
      const message = '受理待核对，请先查看子任务目录，勿重复提交。' + messageOf(error)
      return { reply: { success: false, errorMessage: message }, submitted: outcome.submitted }
    }
  }

  return {
    begin(sessionId: string, ownsTurn?: () => boolean): DelegationAccess | undefined {
      const snap = snapshot(sessionId, ownsTurn)
      if (!snap) return undefined
      const acceptedTasks: DelegationAcceptance[] = []
      return {
        tools: DELEGATION_TOOLS,
        verify: () => verifySnapshot(snap),
        acceptedText: () => acceptanceText(acceptedTasks),
        async invoke(tool, args, signal, callId): Promise<DelegationReply> {
          let submitted = false
          try {
            signal.throwIfAborted()
            if (!verifySnapshot(snap)) throw new Error('委派能力或主会话已变更，请刷新后重试。')
            if (tool === 'dsh_list_subagent_models') return await listModels(snap, args, signal, callId)
            if (tool !== 'dsh_delegate') throw new Error('未知委派工具。')
            const parsed = parseArgs(args)
            const name = directTaskName()
            const provider = parsed.provider === undefined ? 'codex-cli' : canonicalProvider(parsed.provider, providerRows(ctx)).id
            const result = provider === 'codex-cli'
              ? await codexDelegate(snap, parsed, signal, callId, name)
              : await nativeDelegate(snap, parsed, signal, callId, name)
            submitted = result.submitted
            if (result.acceptance !== undefined) acceptedTasks.push(result.acceptance)
            return result.reply
          } catch (error) {
            const pending = submitted || (error instanceof DelegationSubmitError && error.submitted)
            return fail(pending ? '受理待核对，请先查看子任务目录，勿重复提交。' + messageOf(error) : error)
          }
        },
      }
    },
  }
}
