/** Optional Cordis row. Own only the dedicated tool, never DSH's generic subagent. */
import { randomUUID } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { composeEntries, readProfilePatches, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-subagent'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { CatalogSnapshot } from './catalog.ts'
import { DelegationSettings } from './delegation-settings.ts'
import { choose, DefaultsStore, invalidReason, type Selection } from './delegation-selection.ts'

const ROW = 'tool-subagent-codex-local'
const MODULE = 'dsh-provider-codexcli/delegation'
const TOOL = 'subagent_codex_local'
const PROVIDER = 'codex-cli'
const PRESET = 'codex-agent'
const changed = () => new Error('Codex delegation changed; refresh and retry.')
type Parent = NonNullable<ToolRunContext['agent']>
interface Route { provider: string; model: string }
interface Policy { allowedRoutes(): readonly Route[] | undefined }
interface Presets { resolve(id: string): Promise<{ id: string; broken?: unknown } | undefined> }
interface Editor { entries(): { options: { id: string; config?: { toolName?: string }; disabled?: boolean } }[] }
export interface DelegationSource {
  readonly commandChecks: WeakMap<object, (selection?: { model: string; effort?: string }) => void>
  snapshot(): { catalog: CatalogSnapshot; models: readonly string[]; scopeEpoch: number }
}
export const inject = ['tools', 'subagents', 'configEditor', 'profileContext', 'llm', 'agentPresets', 'codexCliBuiltin']

function depthLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
}

function permit(ctx: Context, parent: Parent, model: string) {
  const policy = ctx.get('subagentModelSelection') as Policy | undefined
  const allowed = policy?.allowedRoutes() ?? [parent.model.current()]
  if (!allowed.some(row => row?.provider === PROVIDER && row.model === model)) {
    throw new Error('Codex route not permitted for explicit selection; ask the owner to allow this model.')
  }
}

// Cordis skips patches qualified by the old module name. Replay them on
// detached boot layers so only effective overrides block the cutover.
function legacyOverride(profile: ProfileContext): boolean {
  const patches = readProfilePatches('dsh', profile)
  const legacy = patches.filter(p => !p.insert && p.id === ROW && p.name === '@deepseek-ai/dsh-tool-subagent')
  if (!legacy.length) return false
  const row = () => ({ disabled: false, ...composeEntries([patches]).find(entry => entry.id === ROW) })
  const current = row()
  for (const patch of legacy) patch.name = MODULE
  return !isDeepStrictEqual(current, row())
}

export function apply(ctx: Context) {
  const editor = ctx.get('configEditor') as Editor
  const entry = ctx.fiber.entry
  const row = entry?.options
  const config = row?.config as { depthLimit?: number } | undefined
  const cap = config?.depthLimit
  // Old custom maxDepth/agentOptions/alias and expressions are not the new tool's defaults.
  if (row?.id !== ROW || row.name !== MODULE || !config || typeof config !== 'object' || Array.isArray(config)
    || Object.keys(config).some(key => key !== 'depthLimit') || (cap !== undefined && !depthLimit(cap))
    || !isAbsolute(ctx.profileContext.dir) || legacyOverride(ctx.profileContext)
    || editor.entries().some(e => !e.options.disabled && e.options.config?.toolName === TOOL)) {
    ctx.logger.warn('codex-cli: remove legacy or customized tool overrides and confirm dedicated defaults before enabling delegation')
    return
  }
  const source = ctx.get('codexCliBuiltin') as DelegationSource
  const presets = ctx.get('agentPresets') as Presets
  const store = new DefaultsStore(join(ctx.profileContext.dir, 'codex-cli-delegation.json'))
  const generation = randomUUID()
  let active = true

  function current(parent?: Parent) {
    const registered = ctx.tools.get(TOOL, parent)
    if (!active || registered !== tool || registered.execute !== execute
      || !editor.entries().some(e => e === entry) || entry?.options.disabled === true || entry?.fiber?.uid !== ctx.fiber.uid) throw changed()
    const spawn = ctx.subagents.getProvider('spawn')
    if (!spawn?.capabilities.agentOptions || !spawn.capabilities.agentPreset || !spawn.capabilities.depthLimit) {
      throw new Error('Codex delegation requires the local spawn provider.')
    }
    const { catalog, models, scopeEpoch } = source.snapshot()
    if (!catalog.complete || !catalog.fresh || !['ready', 'empty', 'all-hidden'].includes(catalog.status)) {
      throw new Error('Codex catalogue unavailable; refresh the model list and retry.')
    }
    const context = JSON.stringify([generation, catalog.sourceEpoch, catalog.snapshotGeneration, scopeEpoch, models])
    return { context, catalog, models, spawn }
  }

  // Resolve once for the actual request, then recheck after async host preflight.
  async function prepare(parent?: Parent, warm = true) {
    const saved = store.read()
    // Warm-up may establish the first catalogue generation. Freeze it before
    // waiting on preset resolution and the host's exact model lookup.
    if (warm && !source.snapshot().catalog.fresh) await ctx.llm.listModels(PROVIDER)
    const { catalog, models, context, spawn } = current(parent)
    const candidates = catalog.visibleRows.filter(row => !models.length || models.includes(row.id))
    const preset = await presets.resolve(PRESET)
    if (!preset || preset.broken || preset.id !== PRESET) throw new Error('Restore the codex-agent preset first.')
    function check() {
      const latest = current(parent)
      if (latest.context !== context || latest.spawn !== spawn) throw changed()
    }
    async function resolve(target: Selection, signal?: AbortSignal) {
      // Let the registered adapter distinguish a disabled model from a missing one.
      const model = target.model
      const reasoningEffort = target.effort.kind === 'auto' ? undefined : target.effort.id as ReasoningEffortId
      const actual = await ctx.llm.resolveCallConfig({ provider: PROVIDER, model, reasoningEffort }, signal)
      const reason = invalidReason(target, candidates)
      if (reason) throw new Error(reason)
      const expected = reasoningEffort ?? candidates.find(row => row.id === model)!.defaultEffort
      if (actual.provider !== PROVIDER || actual.model !== model || actual.reasoningEffort !== expected) throw changed()
      return reasoningEffort
    }
    return { saved, candidates, context, check, resolve }
  }

  const tool = defineTool({
    name: TOOL, host: 'independent',
    description: 'Start an independent local Codex task and return its name. Give it all needed context. The parent receives completion automatically; use send_message to continue it.',
    parameters: {
      description: { type: 'string', required: true, description: 'Short task label in the user’s language.' },
      prompt: { type: 'string', required: true, description: 'Self-contained task for the local agent.' },
      name: { type: 'string', description: 'Optional unique short subagent name.' },
      model: { type: 'string', description: 'Exact allowed Codex model for this task only. Resets effort to auto unless specified.' },
      reasoning_effort: { type: 'string', description: 'Exact supported level or auto for the target model default.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        kind: { type: 'string', required: true, const: 'activation' }, name: { type: 'string', required: true },
      } },
      render: (_, result) => [{ type: 'text', text: 'started subagent ' + result.name }],
      presentationMeta: (_, result) => ({ kind: result.kind, name: result.name }),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const parent = exec.agent
      if (!parent || !args.prompt.trim() || !args.description.trim()) throw new Error('A parent agent and task are required.')
      exec.signal.throwIfAborted()
      const state = await prepare(parent)
      const target = choose(state.saved.selection, args)
      const explicit = args.model !== undefined || args.reasoning_effort !== undefined
      if (explicit) permit(ctx, parent, target.model)
      const reasoningEffort = await state.resolve(target, exec.signal)
      exec.signal.throwIfAborted()
      if (explicit) permit(ctx, parent, target.model)
      const limit = ctx.subagents.resolveMaxDepth()
      if (!depthLimit(limit)) throw new Error('Codex delegation requires a numeric depth limit.')
      const maxDepth = Math.min(limit, cap ?? limit)
      if (!maxDepth) throw new Error('Codex delegation disabled by depth limit.')
      state.check()
      if (store.read().revision !== state.saved.revision) throw changed()
      source.commandChecks.get(exec)?.({ model: target.model, effort: reasoningEffort })
      const started = await ctx.subagents.startActivation({
        provider: 'spawn', parent, agentPreset: PRESET, delivery: 'parent', maxDepth, signal: exec.signal,
        label: args.description, name: args.name, prompt: [{ type: 'text', text: args.prompt }],
        // Auto MUST be an own undefined property here, even for a same-model child.
        agentOptions: { provider: PROVIDER, model: target.model, reasoningEffort },
      })
      return { kind: 'activation' as const, name: started.name }
    },
  })
  // rc.4 defineTool otherwise leaves the implicit parameter object open.
  tool.parameters.additionalProperties = false
  const execute = tool.execute
  ctx.effect(() => ctx.tools.register(tool))
  ctx.provide?.('codexCliDedicated', {
    owns: (definition: unknown) => active && definition === tool && tool.execute === execute,
  })
  ctx.effect(() => () => { active = false })
  // Use the same resolver for Owner reads, saves and dispatch; settings must not warm a cold catalogue.
  if (typeof ctx.provide === 'function') new DelegationSettings(ctx, store, () => prepare(undefined, false))
}
