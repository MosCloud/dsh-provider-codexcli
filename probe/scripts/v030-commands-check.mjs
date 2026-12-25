/** Human commands: task boundaries and parent-owned, replayable attribution. No CLI. */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { bindScopeParent, createScope } from '@deepseek-ai/dsh-scope'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import Commands from '@deepseek-ai/dsh-commands'
import Tools from '@deepseek-ai/dsh-tools'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { apply } from '../../lib/delegation.js'
import { registerCommands } from '../../lib/delegation-commands.js'
import * as grammar from '../../lib/delegation-task.js'
import { parseTask, exactModel, readTasks } from '../../lib/delegation-task.js'
import { projectChatRequest } from '../../lib/request-projection.js'

const codex = input => parseTask('codex-cli', input)
const other = input => parseTask('delegate', input)
const pass = name => console.log('PASS commands: ' + name)
const text = '检查迁移 --model B\n  保留空白  '
assert.deepEqual(codex(' --label "评审 路由" --model A --effort auto -- ' + text),
  { model: 'A', effort: 'auto', label: '评审 路由', prompt: text })
assert.equal(codex(' ' + text).prompt, text)
assert.equal(codex(' -- --model B').prompt, '--model B')
assert.equal(codex(' --  使用模型 B').prompt, ' 使用模型 B')
assert.equal(codex(' 使用模型 Open AI、推理强度 high -- 任务').model, 'Open AI')
assert.equal(codex(' 使用模型 A -- 任务').model, 'A')
assert.equal(codex(' --effort auto -- 任务').effort, 'auto')
assert.equal(other(' --provider other --model "Local Model" -- 任务').model, 'Local Model')
assert.equal(codex(' ' + '😀'.repeat(65)).label, '😀'.repeat(63) + '…')
pass('flags, controlled Chinese, escape, Unicode label and multiline payload are separate')

for (const bad of ['', '--', '--model a', '--model a --model b -- task', '--model -- task',
  '使用模型   -- TASK_BLANK', '使用模型  、推理强度 high -- TASK_BLANKLEVEL',
  '使用模型 A、推理强度 high 任务', '使用模型 A --effort x -- 任务', '--provider x -- task',
  '--label "two\nlines" -- task', '--label "unfinished -- task', '--preset standard -- x',
  '--sandbox all -- x', '--parent p -- x', '--label "" -- x', '--effort high -- ']) {
  assert.throws(() => codex(bad), /\/codex-cli/, bad)
}
for (const bad of ['任务', '--model A -- task', '--provider codex-cli --model A -- task']) {
  assert.throws(() => other(bad), /\/delegate/)
}
const models = [{ id: 'a', name: '共同' }, { id: 'b', name: '共同' }, { id: 'c', name: 'a' }]
assert.equal(exactModel('a', models), 'a')
assert.equal(exactModel('共同', [models[0]]), 'a')
for (const bad of ['共同', '共', 'A']) assert.throws(() => exactModel(bad, models))
pass('ambiguous, partial, duplicate, unsupported selection and missing task fail closed')

const id = 'cmd-abcdef01-1'
const run = { type: 'command/run', data: { name: 'delegate', commandId: id, source: {kind:'user'} } }
const cat = { type: 'subagent/catalog', data: { name: id, version: 3, mode: 'continuable', label: '复核', childId: 'c' } }
const done = { type: 'command/done', data: { commandId: id, kind: 'error' } }
const message = (id, kind, stopReason) => ({
  type: 'user/message', data: { id, role: 'user', source: { kind, senderSessionId: 'c', stopReason },
    content: [{ type: 'text', text: 'SAME_BODY' }] },
})
const relay = message('one', 'agent-message'), notice = message('two', 'subagent-settled', 'completed')
const events = [run, cat, relay, notice]
const session = (events, inheritedEventCount = 0, starts = []) => ({
  inheritedEventCount, async readEvents(start) {
    starts.push(start)
    return events.map((e, seq) => ({ ...e, seq })).slice(start)
  },
})
const project = async (s, items = [relay, notice], role='ordinary') => {
  const tasks = await readTasks(s)
  return projectChatRequest({ messages: items.map(e=>e.data) },
    { sessionRole: role, route: 'unified', tasks }).history.messages.map(x=>x.text)
}
const starts = [], parent = session(events, 0, starts)
const before = await project(parent)
assert.match(before[0], /复核.*agent-message/)
assert(!before[0].includes('completed'))
assert.match(before[1], /复核.*subagent-settled.*completed/)
assert(before.every(t=>t.split('SAME_BODY').length===2))
events.push(done)
assert.deepEqual(await project(parent), before)
assert.deepEqual(starts, [0, 4])
assert.deepEqual(await project(session(events)), before)
const next = message('three', 'subagent-settled', 'error')
events.push(next)
assert.match((await project(parent, [next]))[0], /复核.*error/)
pass('early settlement survives late error, incremental read, cold replay, relay and continuation')

for (const s of [session(events, 2), session([cat, run, notice]), session([run, done, cat, notice]),
  session([run, cat, cat, notice]), session([run, run, cat, notice]), session([run, notice])]) {
  assert(!(await project(s)).join('').includes('复核'))
}
const fake = structuredClone(notice)
fake.data.source.senderSessionId = 'foreign'
assert(!(await project(parent,[fake])).join('').includes('复核'))
assert(!(await project(parent,[notice],'subagent')).join('').includes('复核'))
const alternate = { ...cat, data: { ...cat.data, label: '另一个父会话' } }
assert.match((await project(session([run,alternate,notice]),[notice]))[0], /另一个父会话/)
pass('same name across parents, inherited prefix, forged sender, duplicate or missing evidence never borrow a label')

// Use the real command and tool runtimes. The adapter filters disabled IDs out
// of listModels; only the source snapshot can still distinguish IDs from names.
const dir = mkdtempSync(join(tmpdir(), 'codex-commands-'))
const ctx = new Context()
try {
  const provider = 'codex-cli', factory = 'gpt-6.3-astra', terra = 'gpt-6.1-terra', sol = 'gpt-6.2-sol'
  const rows = [
    ...models,
    { id: factory, name: 'GPT-6.3-Astra', efforts: ['low', 'medium', 'high'], defaultEffort: 'low' },
    { id: terra, name: 'GPT-6.1 Terra', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
    { id: sol, name: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
    { id: 'gpt-6.3-astra-max', name: 'GPT-6.3-Astra Max', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
    { id: 'gpt-6.1-terra-mini', name: 'GPT-6.1 Terra Mini', efforts: ['low', 'medium', 'high'], defaultEffort: 'low' },
  ].map(row => ({ ...row, efforts: row.efforts ?? ['low', 'high'], defaultEffort: row.defaultEffort ?? 'low' }))
  const catalog = { status: 'ready', complete: true, fresh: true, visibleRows: rows, snapshotGeneration: 1 }
  const state = { catalog, models: [], scopeEpoch: 0 }
  const source = { snapshot: () => state, commandChecks: new WeakMap() }
  const adapter = new CodexChatAdapter({ builtin: true, mode: 'chat', provider }, () => undefined, {
    current: () => rows.map(({ id, name }) => ({ info: { id, name } })), snapshot: () => catalog,
  }, { enabledModels: () => state.models })
  const log = [], tools = [], starts = []
  const owner = { ...session(log), header: {}, append(type, data) {
    const e = { type, data, seq: log.length }
    log.push(e)
    return e
  } }
  let model = 'c', parentProvider = provider, duringParentLookup, lists = 0
  let allowedRoutes = rows.map(r => ({ provider, model: r.id }))
  const agent = { session: owner, id: 'parent', options: {}, model: { current: () => ({ provider: parentProvider, model, reasoningEffort: 'high' }) } }
  const childLog = []
  const childOwner = { ...session(childLog), header: { origin: 'ordinary', delegationDepth: 1 }, append(type, data) {
    const e = { type, data, seq: childLog.length }
    childLog.push(e)
    return e
  } }
  const child = { session: childOwner, id: 'child-parent', options: { subagentDepth: 1 }, model: { current: () => ({ provider: parentProvider, model, reasoningEffort: 'high' }) } }
  const agents = new Map([[agent.id, agent], [child.id, child]])
  const sessions = new Map([[agent.id, owner], [child.id, childOwner]])
  const providerModels = {}
  const callConfigs = []
  const llm = {
    listProviders: () => [{ id: 'huoshan', name: 'HuoShan' }, { id: provider, name: 'OpenAI' }],
    listModels(id) { lists++; return providerModels[id] ?? adapter.listModels(id) },
    async resolveCallConfig(options) {
      await duringParentLookup?.()
      const result = { ...options, reasoningEffort: options.reasoningEffort ?? rows.find(r => r.id === options.model)?.defaultEffort }
      callConfigs.push(result)
      return result
    },
  }
  const spawn = { continuable: true, capabilities: { agentOptions: true, agentPreset: true, depthLimit: true } }
  const subagents = {
    resolveMaxDepth: () => 1, rootOf: a => a === child ? agent : a, getProvider: () => spawn,
    async startActivation(req) {
      starts.push(req)
      owner.append('subagent/catalog', { version: 3, mode: 'continuable', name: req.name, childId: 'child-' + req.name, label: req.label })
      return { name: req.name }
    },
    resolveName: (_, name) => 'child-' + name,
  }
  const profileContext = { dir, patchPath: join(dir, 'cordis.patch.yml'), home: join(dir, 'home'), overlayPaths: [], installAnchor: join(dir, 'package.json') }
  writeFileSync(profileContext.installAnchor, JSON.stringify({ private: true, dsh: { profile: { bundles: [] } } }))
  writeFileSync(profileContext.patchPath, '[]')
  const entry = { options: { id: 'tool-subagent-codex-local', name: 'dsh-provider-codexcli/delegation', config: {} }, fiber: ctx.fiber }
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(Gateway, {})
  for (const [key, value] of Object.entries({
    agents: { get: id => agents.get(id) }, sessions: { get: id => sessions.get(id) }, systemPrompt: { tools() {} }, llm, subagents,
    profileContext, configEditor: { entries: () => [entry] }, codexCliBuiltin: source, agentPresets: { resolve: id => ({ id }) },
    subagentModelSelection: { allowedRoutes: () => allowedRoutes },
  })) ctx.provide(key, value)
  await ctx.plugin(Commands)
  await ctx.plugin(Tools, {})
  // Real scoped native spawn tool/fiber so /delegate keeps requireSpawn intact.
  const agentScope = Symbol('probe-agent-parent')
  const spawnScope = Symbol('probe-spawn-scope')
  bindScopeParent(agent, spawnScope)
  const scoped = createScope(ctx, spawnScope)
  const spawnTool = defineTool({
    name: 'subagent', host: 'independent', description: 'probe native spawn',
    parameters: {
      name: { type: 'string', required: true }, description: { type: 'string', required: true },
      prompt: { type: 'string', required: true }, provider: { type: 'string' },
      model: { type: 'string' }, reasoning_effort: { type: 'string' },
    },
    output: { schema: { type: 'object', additionalProperties: false, properties: {
      kind: { type: 'string', required: true, const: 'activation' }, name: { type: 'string', required: true },
    } }, render: (_, result) => [{ type: 'text', text: 'started subagent ' + result.name }],
      presentationMeta: (_, result) => ({ kind: result.kind, name: result.name }) },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const req = {
        name: args.name, label: args.description, provider: 'spawn', parent: exec.agent,
        delivery: 'parent', maxDepth: 3,
        agentOptions: { provider: args.provider, model: args.model, reasoningEffort: args.reasoning_effort },
      }
      starts.push(req)
      owner.append('subagent/catalog', { version: 3, mode: 'continuable', name: req.name, childId: 'child-' + req.name, label: req.label })
      return { kind: 'activation', name: req.name }
    },
  })
  const spawnFiber = {
    entry: { options: { name: '@deepseek-ai/dsh-tool-subagent' } },
    state: 2, ctx: scoped.ctx, inject: {},
    effectiveConfig: { toolName: 'subagent', provider: 'spawn', modelSelection: true, maxDepth: 3 },
  }
  const registryValues = ctx.registry.values.bind(ctx.registry)
  ctx.registry.values = function* () { yield* registryValues(); yield { fibers: [spawnFiber] } }
  let base
  ctx.tools.setRoot({
    include(r) { base = r; return () => {} },
    get: (...a) => a[0] === 'subagent' && (a[1] === agent || a[1] === spawnScope) ? spawnTool : base.get(...a),
    getAll: (...a) => base.getAll(...a),
  })
  ctx.fiber.entry = entry
  apply(ctx)
  registerCommands(ctx, source)
  const menuRows = Object.fromEntries(ctx.commands.list(agent).map(row => [row.name, row]))
  assert.equal(menuRows['codex-cli']?.description, '交给 OpenAI 模型处理')
  assert.equal(menuRows.delegate?.description, '指定提供方和模型')
  pass('host command menu hints describe OpenAI delegation and explicit provider/model selection')
  ctx.on('tools/execute', (exec, next) => { tools.push(exec); return next() })

  async function dispatch(enabled, line, command = 'codex-cli', target = agent) {
    state.models = enabled
    state.scopeEpoch++
    const t = tools.length, s = starts.length, n = lists
    const { commandId, result } = await ctx.commands.execute(target, '/' + command + ' ' + line, [], new AbortController().signal)
    return { commandId, result, executed: tools.slice(t), created: starts.slice(s), reads: lists - n }
  }
  for (const [enabled, line, target, override] of [
    [[], '--model a -- 正例', 'a', { model: 'a' }],
    [['b'], '使用模型 共同、推理强度 high -- 正例', 'b', { model: 'b', reasoning_effort: 'high' }],
    [[factory], '--model "GPT-6.3-Astra" -- 正例', factory, { model: factory }],
    [[], '正例', factory, {}],
  ]) {
    const { commandId, result, executed, created, reads } = await dispatch(enabled, line)
    assert.equal(result.kind, 'success', result.text)
    assert.equal(reads, override.model ? 1 : 0)
    assert.equal(executed.length, 1)
    assert.equal(executed[0].name, 'subagent_codex_local')
    assert.deepEqual(executed[0].arguments, { name: commandId, description: '正例', prompt: '正例', ...override })
    assert.equal(created.length, 1)
    assert.equal(created[0].name, commandId)
    assert.equal(created[0].parent, agent)
    assert.deepEqual(created[0].agentOptions, { provider, model: target, reasoningEffort: override.reasoning_effort })
  }
  pass('command → dedicated tool → manager: ID priority, unique enabled names, one-off effort and defaults')

  const rejected = []
  for (const line of ['--model a -- 禁用', '使用模型 a、推理强度 high -- 禁用']) {
    const { result, executed, created, reads } = await dispatch(['c'], line)
    rejected.push([result.kind, executed.length, created.length, reads])
  }
  assert.deepEqual(rejected, [['error', 0, 0, 1], ['error', 0, 0, 1]])
  pass('disabled exact ID never becomes another model via its display name, in either syntax')

  const defaultsFile = join(dir, 'codex-cli-delegation.json')
  const defaults = () => existsSync(defaultsFile) ? readFileSync(defaultsFile, 'utf8') : null
  const parentState = () => ({ session: agent.session, options: agent.options, header: structuredClone(owner.header), model: agent.model.current() })
  const lifecycleEvents = new Set(['command/run', 'command/done', 'subagent/catalog'])
  parentProvider = 'huoshan'
  model = 'deepseek-v4.1-flash'
  const beforeDefault = { parent: parentState(), defaults: defaults(), log: log.length }
  const fromHuoShan = await dispatch([], '评审代码')
  assert.equal(fromHuoShan.result.kind, 'success', fromHuoShan.result.text)
  assert.equal(fromHuoShan.reads, 0)
  assert.equal(fromHuoShan.executed.length, 1)
  assert.equal(fromHuoShan.executed[0].name, 'subagent_codex_local')
  assert.deepEqual(fromHuoShan.executed[0].arguments, { name: fromHuoShan.commandId, description: '评审代码', prompt: '评审代码' })
  assert.equal(fromHuoShan.created.length, 1)
  assert.equal(fromHuoShan.created[0].name, fromHuoShan.commandId)
  assert.equal(fromHuoShan.created[0].parent, agent)
  assert.deepEqual(fromHuoShan.created[0].agentOptions, { provider, model: factory, reasoningEffort: undefined })
  assert(Object.hasOwn(fromHuoShan.created[0].agentOptions, 'reasoningEffort'))
  assert.deepEqual(parentState(), beforeDefault.parent)
  assert.equal(defaults(), beforeDefault.defaults)
  assert(log.slice(beforeDefault.log).every(e => lifecycleEvents.has(e.type)))
  pass('non-OpenAI main session: /codex-cli creates one default task; parent and defaults stay unchanged')

  const beforeTerra = { parent: parentState(), defaults: defaults(), log: log.length }
  const terraRun = await dispatch([], '--model ' + terra + ' --effort low -- 只回复 Ready')
  assert.equal(terraRun.result.kind, 'success', terraRun.result.text)
  assert.equal(terraRun.reads, 1)
  assert.equal(terraRun.executed.length, 1)
  assert.equal(terraRun.executed[0].name, 'subagent_codex_local')
  assert.deepEqual(terraRun.executed[0].arguments, {
    name: terraRun.commandId, description: '只回复 Ready', prompt: '只回复 Ready', model: terra, reasoning_effort: 'low',
  })
  assert.equal(terraRun.created.length, 1)
  assert.equal(terraRun.created[0].name, terraRun.commandId)
  assert.equal(terraRun.created[0].parent, agent)
  assert.deepEqual(terraRun.created[0].agentOptions, { provider, model: terra, reasoningEffort: 'low' })
  assert.deepEqual(parentState(), beforeTerra.parent)
  assert.equal(defaults(), beforeTerra.defaults)
  assert(log.slice(beforeTerra.log).every(e => lifecycleEvents.has(e.type)))
  pass('non-OpenAI main session: explicit Terra low creates one task with the exact payload')

  parentProvider = provider
  model = 'c'
  duringParentLookup = () => { model = 'b' }
  const changed = await dispatch([], '--model c -- 预检')
  duringParentLookup = undefined
  assert.equal(model, 'b')
  assert.equal(changed.executed.length, 1)
  assert.equal(changed.result.kind, 'error')
  assert.match(changed.result.text, /主会话/)
  assert(!changed.result.text.includes('OpenAI'))
  assert.equal(changed.created.length, 0)
  pass('parent model changed inside dedicated preflight: reject before activation')

  parentProvider = 'huoshan'
  model = 'deepseek-v4.1-flash'
  const rejectedDelegate = await dispatch([], '--provider other --model other-a -- 评审代码', 'delegate')
  assert.equal(rejectedDelegate.result.kind, 'error')
  assert.match(rejectedDelegate.result.text, /\/delegate/)
  assert.match(rejectedDelegate.result.text, /OpenAI/)
  assert(!rejectedDelegate.result.text.includes('/codex-cli'))
  assert.equal(rejectedDelegate.executed.length, 0)
  assert.equal(rejectedDelegate.created.length, 0)
  assert.equal(rejectedDelegate.reads, 0)
  pass('non-OpenAI main session: /delegate is rejected at entry and creates nothing')

  const childRun = await dispatch([], '评审代码', 'codex-cli', child)
  assert.equal(childRun.result.kind, 'error')
  assert.match(childRun.result.text, /主会话/)
  assert(!childRun.result.text.includes('OpenAI'))
  assert.equal(childRun.executed.length, 0)
  assert.equal(childRun.created.length, 0)
  assert.equal(childRun.reads, 0)
  pass('child session: /codex-cli rejects as non-root without an OpenAI-only misdiagnosis')

  for (const [from, to] of [['huoshan', provider], [provider, 'huoshan']]) {
    parentProvider = from
    model = 'c'
    duringParentLookup = () => { parentProvider = to }
    const switched = await dispatch([], '--model a -- 仅切换提供方')
    duringParentLookup = undefined
    assert.equal(parentProvider, to)
    assert.equal(model, 'c')
    assert.equal(switched.reads, 1)
    assert.equal(switched.executed.length, 1)
    assert.equal(switched.result.kind, 'error')
    assert.match(switched.result.text, /主会话/)
    assert(!switched.result.text.includes('OpenAI'))
    assert.equal(switched.created.length, 0)
  }
  pass('same model ID moving to another provider inside preflight: both directions reject before activation')

  const routesBefore = allowedRoutes
  parentProvider = 'huoshan'
  model = 'deepseek-v4.1-flash'
  allowedRoutes = routesBefore.filter(r => !(r.provider === provider && r.model === 'a'))
  const deniedCodex = await dispatch([], '--model a -- 显式未授权')
  assert.equal(deniedCodex.result.kind, 'error')
  assert.match(deniedCodex.result.text, /not permitted|未授权/)
  assert.equal(deniedCodex.reads, 1)
  assert.equal(deniedCodex.executed.length, 1)
  assert.equal(deniedCodex.created.length, 0)
  allowedRoutes = routesBefore
  pass('explicit /codex-cli target outside the allowlist: zero creation')

  parentProvider = 'huoshan'
  model = 'deepseek-v4.1-flash'
  const badEffort = await dispatch([], '--model a --effort xhigh -- 不支持的档位')
  assert.equal(badEffort.result.kind, 'error')
  assert.match(badEffort.result.text, /Unsupported reasoning effort/)
  assert.equal(badEffort.reads, 1)
  assert.equal(badEffort.executed.length, 1)
  assert.equal(badEffort.created.length, 0)
  pass('explicit unsupported effort from a non-OpenAI main session: zero creation')

  // v0.3.7 permanent shorthand and receipt assertions (old build fails here).
  const hsBase = 'deepseek-v4.1-flash', hsChannel = 'volcengine/deepseek-v4.1-flash'
  const hsRows = [
    { id: hsBase, name: 'DeepSeek V4.1 Flash · ×0.15', provider: 'huoshan' },
    { id: hsChannel, name: 'DeepSeek V4.1 Flash · ×0.15 (Volcengine)', provider: 'huoshan' },
    { id: 'deepseek-v4.1-pro', name: 'DeepSeek V4.1 Pro · ×0.30', provider: 'huoshan' },
  ]
  providerModels.huoshan = hsRows
  allowedRoutes.push(...hsRows.map(r => ({ provider: 'huoshan', model: r.id })))
  writeFileSync(join(dir, 'codex-cli-delegation.json'), JSON.stringify({
    schema: 1, revision: 1, selection: { model: factory, effort: { kind: 'explicit', id: 'high' } },
  }))
  parentProvider = 'huoshan'
  model = 'deepseek-v4.1-flash'

  const shorthand = async (line, command = 'codex-cli') => {
    const { commandId, result, executed, created, reads } = await dispatch([], line, command)
    const args = executed[0]?.arguments
    return {
      commandId, result, executed, created, reads, args,
      req: created[0],
      receipt: result.text?.replace(commandId, '<id>'),
    }
  }
  const codexCases = [
    ['派发一个Terra low，让他直接回复“Ready”。', terra, 'low', '让他直接回复“Ready”。', /^已受理 · Terra · low · <id> · /],
    ['Terra low 评审当前分支', terra, 'low', '评审当前分支', /^已受理 · Terra · low · <id> · /],
    ['用 Astra 高推理强度检查一下这个方案', factory, 'high', '检查一下这个方案', /^已受理 · Astra · high · <id> · /],
    ['用Terra低推理强度评审代码', terra, 'low', '评审代码', /^已受理 · Terra · low · <id> · /],
    ['用 Sol 分析一下当前架构', sol, undefined, '分析一下当前架构', /^已受理 · Sol · Auto · <id> · /],
    ['Terra 评审代码', terra, undefined, '评审代码', /^已受理 · Terra · Auto · <id> · /],
    ['Terra，评审代码', terra, undefined, '评审代码', /^已受理 · Terra · Auto · <id> · /],
    ['Terra，校对译文', terra, undefined, '校对译文', /^已受理 · Terra · Auto · <id> · /],
    ['用 Terra 高效分析代码', terra, undefined, '高效分析代码', /^已受理 · Terra · Auto · <id> · /],
    ['用 Terra Auto 评审', terra, 'auto', '评审', /^已受理 · Terra · Auto · <id> · /],
    ['用 Terra Review this diff', terra, undefined, 'Review this diff', /^已受理 · Terra · Auto · <id> · /],
    ['Terra 评审 Astra 的方案', terra, undefined, '评审 Astra 的方案', /^已受理 · Terra · Auto · <id> · /],
    ['Terra 和 Astra 有什么区别', undefined, undefined, 'Terra 和 Astra 有什么区别', /^已受理 · Astra · high · <id> · /],
    ['Terra vs Astra', undefined, undefined, 'Terra vs Astra', /^已受理 · Astra · high · <id> · /],
    ['评审代码', undefined, undefined, '评审代码', /^已受理 · Astra · high · <id> · /],
    ['分析 Terra 和 Astra 的差异', undefined, undefined, '分析 Terra 和 Astra 的差异', /^已受理 · Astra · high · <id> · /],
    ['用 Python 检查日志', undefined, undefined, '用 Python 检查日志', /^已受理 · Astra · high · <id> · /],
    ['-- Terra low 评审当前分支', undefined, undefined, 'Terra low 评审当前分支', /^已受理 · Astra · high · <id> · /],
    ['--effort low -- 评审代码', undefined, 'low', '评审代码', /^已受理 · Astra · low · <id> · /],
  ]
  for (const [line, target, effort, prompt, receipt] of codexCases) {
    const before = callConfigs.length
    const run = await shorthand(line)
    assert.equal(run.result.kind, 'success', line + ': ' + run.result.text)
    assert.equal(run.executed.length, 1, line)
    assert.equal(run.created.length, 1, line)
    assert.equal(run.args.prompt, prompt, line)
    assert.equal(run.args.description, prompt.split(/[\r\n]/u)[0], line)
    assert.equal(run.args.model, target, line)
    assert.equal(run.args.reasoning_effort, effort, line)
    assert.equal(run.req.provider, 'spawn', line)
    assert.equal(run.req.agentOptions.provider, provider, line)
    assert.equal(run.req.agentOptions.model, target ?? factory, line)
    assert(Object.hasOwn(run.req.agentOptions, 'reasoningEffort'), line)
    assert.equal(run.req.agentOptions.reasoningEffort, effort === 'auto' ? undefined : effort ?? (target ? undefined : 'high'), line)
    assert.equal(callConfigs[before].reasoningEffort, effort === 'auto' ? 'medium' : effort ?? (target ? 'medium' : 'high'), line)
    assert.match(run.receipt, receipt, line)
  }
  pass('codex-cli shorthand: executor vs discussion vs escape, auto defaults, receipt shows real selection')

  for (const [line, pattern, calls] of [
    ['Terra 代码评审', /用 Terra 评审代码/, 0],
    ['Terra low', /任务|补充|正文/, 0],
    ['Terra xhigh 评审代码', /Unsupported reasoning effort/, 1],
    ['Sol xhigh 评审代码', /Unsupported reasoning effort/, 1],
  ]) {
    const run = await shorthand(line)
    assert.equal(run.result.kind, 'error', line)
    assert.equal(run.executed.length, calls, line)
    assert.equal(run.created.length, 0, line)
    assert.match(run.result.text, pattern, line + ': ' + run.result.text)
  }
  pass('ambiguous, missing task and bad shorthand effort reject with actionable hints and zero creation')

  for (const [line, calls] of [['--label 评审 --effrot low -- 评审', 0], ['--model gpt-6.1-terra\n--effort low -- 测试', 1]]) {
    const run = await shorthand(line)
    if (calls === 0) {
      assert.equal(run.result.kind, 'error', line)
      assert.match(run.result.text, /\/codex-cli/, line)
      assert.equal(run.created.length, 0, line)
    } else {
      assert.equal(run.result.kind, 'success', line + ': ' + run.result.text)
      assert.equal(run.executed.length, 1, line)
      assert.equal(run.args.prompt, '测试', line)
      assert.equal(run.args.description, '测试', line)
      assert.equal(run.args.model, terra, line)
      assert.equal(run.args.reasoning_effort, 'low', line)
      assert.equal(run.req.agentOptions.model, terra, line)
      assert.equal(run.req.agentOptions.reasoningEffort, 'low', line)
    }
  }
  pass('old flag parsing restored: unknown options rejected, newline between flags accepted')

  const secondTerra = 'gpt-6.2-terra-codex'
  rows.push({ id: secondTerra, name: 'GPT-6.2 Terra', efforts: ['low'], defaultEffort: 'low' })
  allowedRoutes.push({ provider, model: secondTerra })
  const ambiguousAlias = await shorthand('Terra 评审代码')
  assert.equal(ambiguousAlias.result.kind, 'error')
  assert.match(ambiguousAlias.result.text, new RegExp(terra + '.*' + secondTerra))
  assert.equal(ambiguousAlias.created.length, 0)
  rows.pop()
  allowedRoutes.pop()
  pass('ambiguous shorthand alias lists full IDs and never picks by catalogue order')

  const duplicateName = 'gpt-6.1-terra-dup'
  rows.push({ id: duplicateName, name: 'GPT-6.1 Terra', efforts: ['low'], defaultEffort: 'low' })
  allowedRoutes.push({ provider, model: duplicateName })
  const duplicateFull = await shorthand('用 GPT-6.1 Terra 评审代码')
  assert.equal(duplicateFull.result.kind, 'error')
  assert.match(duplicateFull.result.text, /名称不唯一/)
  assert.equal(duplicateFull.created.length, 0)
  rows.pop()
  allowedRoutes.pop()
  pass('duplicate full display name rejects instead of choosing the first row')

  for (const [enabled, line] of [
    [[factory], '--model ' + terra + ' -- 禁用'],
    [[factory], 'Terra low 评审代码'],
  ]) {
    state.models = enabled
    const run = await dispatch(enabled, line)
    assert.equal(run.result.kind, 'error', line)
    assert.equal(run.created.length, 0, line)
    if (line.startsWith('--')) assert.match(run.result.text, /ID 不可用|启用|不可用或名称不唯一/)
  }
  state.models = []
  pass('disabled exact ID and disabled alias cannot fall back to another model')

  state.models = [factory]
  for (const line of ['Terra 和 Astra 有什么区别', 'Terra和Astra有什么区别']) {
    const run = await shorthand(line)
    assert.equal(run.result.kind, 'success', line + ': ' + run.result.text)
    assert.equal(run.args.model, undefined, line)
    assert.equal(run.args.reasoning_effort, undefined, line)
    assert.equal(run.args.prompt, line, line)
    assert.equal(run.req.agentOptions.model, factory, line)
    assert.match(run.receipt, /^已受理 · Astra · high · <id> · /, line)
  }
  state.models = []
  pass('disabled model is still discussable, with or without spaces, using the dedicated default')

  parentProvider = provider
  model = 'c'
  const delegateCases = [
    ['--provider HuoShan --model DeepSeek V4.1 Flash -- 直接回复ready', hsBase, '直接回复ready', /^已受理 · HuoShan · DeepSeek V4.1 Flash · Auto · <id> · /],
    ['HuoShan DeepSeek V4.1 Flash 评审代码', hsBase, '评审代码', /^已受理 · HuoShan · DeepSeek V4.1 Flash · Auto · <id> · /],
    ['huoshan volcengine/deepseek-v4.1-flash 评审代码', hsChannel, '评审代码', /^已受理 · HuoShan · volcengine\/deepseek-v4\.1-flash · Auto · <id> · /],
    ['HuoShan "DeepSeek V4.1 Flash" 评审代码', hsBase, '评审代码', /^已受理 · HuoShan · DeepSeek V4.1 Flash · Auto · <id> · /],
    ['HuoShan DeepSeek V4.1 Flash 比较 Flash 和 Astra', hsBase, '比较 Flash 和 Astra', /^已受理 · HuoShan · DeepSeek V4.1 Flash · Auto · <id> · /],
  ]
  for (const [line, target, prompt, receipt] of delegateCases) {
    const run = await shorthand(line, 'delegate')
    assert.equal(run.result.kind, 'success', line + ': ' + run.result.text)
    assert.equal(run.executed.length, 1, line)
    assert.equal(run.created.length, 1, line)
    assert.deepEqual(run.executed[0].arguments, {
      name: run.commandId, description: prompt, prompt, provider: 'huoshan', model: target,
    }, line)
    assert.equal(run.req.provider, 'spawn', line)
    assert.equal(run.req.agentOptions.provider, 'huoshan', line)
    assert.equal(run.req.agentOptions.model, target, line)
    assert.match(run.receipt, receipt, line)
  }
  pass('delegate multi-word names, exact channel IDs, quotes and body boundary use canonical IDs')

  const ambiguousDelegate = await shorthand('HuoShan Flash 评审代码', 'delegate')
  assert.equal(ambiguousDelegate.result.kind, 'error')
  assert.match(ambiguousDelegate.result.text, new RegExp(hsBase + '.*' + hsChannel))
  assert.equal(ambiguousDelegate.executed.length, 0)
  assert.equal(ambiguousDelegate.created.length, 0)
  const unknownProvider = await shorthand('火山 DeepSeek V4.1 Flash 评审代码', 'delegate')
  assert.equal(unknownProvider.result.kind, 'error')
  assert.equal(unknownProvider.created.length, 0)
  const unavailable = await shorthand('HuoShan DeepSeek V4.1 Ultra 评审代码', 'delegate')
  assert.equal(unavailable.result.kind, 'error')
  assert.equal(unavailable.created.length, 0)
  assert.doesNotMatch(unavailable.result.text, /Flash/)
  assert.match(unavailable.result.text, /\/delegate --provider/)
  assert.doesNotMatch(unavailable.result.text, /-- --provider/)
  const emptyBody = await shorthand('HuoShan DeepSeek V4.1 Flash', 'delegate')
  assert.equal(emptyBody.result.kind, 'error')
  assert.equal(emptyBody.created.length, 0)
  assert.match(emptyBody.result.text, /\/delegate --provider/)
  assert.doesNotMatch(emptyBody.result.text, /-- --provider/)
  pass('ambiguous delegate short name lists allowed IDs; unknown provider or model creates nothing')

  const allowedBeforeBase = allowedRoutes
  allowedRoutes = allowedRoutes.filter(r => !(r.provider === 'huoshan' && r.model === hsBase))
  const baseDenied = await shorthand('HuoShan DeepSeek V4.1 Flash 评审代码', 'delegate')
  assert.equal(baseDenied.result.kind, 'error')
  assert.equal(baseDenied.created.length, 0)
  assert.match(baseDenied.result.text, /未授权/)
  const channelOnly = await shorthand('HuoShan Flash 评审代码', 'delegate')
  assert.equal(channelOnly.result.kind, 'success', channelOnly.result.text)
  assert.equal(channelOnly.executed.length, 1)
  assert.equal(channelOnly.executed[0].arguments.model, hsChannel)
  assert.equal(channelOnly.req.agentOptions.model, hsChannel)
  assert.match(channelOnly.receipt, /^已受理 · HuoShan · volcengine\/deepseek-v4\.1-flash · Auto · <id> · /)
  allowedRoutes = allowedBeforeBase
  pass('full name resolves to base and fails authorization; short name uses the only allowed channel')

  parentProvider = 'huoshan'
  model = 'deepseek-v4.1-flash'
  const wrongParent = await shorthand('HuoShan DeepSeek V4.1 Flash 评审代码', 'delegate')
  assert.equal(wrongParent.result.kind, 'error')
  assert.match(wrongParent.result.text, /OpenAI/)
  assert.equal(wrongParent.executed.length, 0)
  assert.equal(wrongParent.created.length, 0)
  parentProvider = provider
  model = 'c'
  duringParentLookup = () => { model = 'b' }
  const revokedShortcut = await shorthand('HuoShan DeepSeek V4.1 Flash 评审代码', 'delegate')
  duringParentLookup = undefined
  assert.equal(revokedShortcut.result.kind, 'error')
  assert.match(revokedShortcut.result.text, /主会话/)
  assert.equal(revokedShortcut.executed.length, 0)
  assert.equal(revokedShortcut.created.length, 0)
  pass('delegate shorthand keeps entry and post-approval parent rechecks')

  parentProvider = provider
  model = 'c'
  const codexTarget = await shorthand('--provider CODEX-CLI --model ' + terra + ' -- 评审代码', 'delegate')
  assert.equal(codexTarget.result.kind, 'error')
  assert.match(codexTarget.result.text, /\/delegate/)
  assert.match(codexTarget.result.text, /OpenAI/)
  assert.equal(codexTarget.created.length, 0)
  const openAiAlias = await shorthand('OpenAI ' + terra + ' 评审代码', 'delegate')
  assert.equal(openAiAlias.result.kind, 'error')
  assert.match(openAiAlias.result.text, /\/delegate/)
  assert.equal(openAiAlias.created.length, 0)
  pass('delegate canonicalizes CODEX-CLI and OpenAI display name, then rejects with zero creation')

  allowedRoutes = allowedRoutes.filter(r => !(r.provider === 'huoshan' && r.model === hsBase))
  const channelFlag = await shorthand('--provider HuoShan --model Flash -- 评审', 'delegate')
  assert.equal(channelFlag.result.kind, 'success', channelFlag.result.text)
  assert.equal(channelFlag.executed[0].arguments.model, hsChannel)
  assert.equal(channelFlag.req.agentOptions.model, hsChannel)
  assert.match(channelFlag.receipt, /^已受理 · HuoShan · volcengine\/deepseek-v4\.1-flash · Auto · <id> · /)
  allowedRoutes = allowedBeforeBase
  pass('delegate full parameters and shorthand share one authorized candidate resolution')
  const hint = grammar.hint
  assert.match(hint?.['codex-cli'] ?? '', /\/codex-cli\s+Terra\s+low/)
  assert.match(hint?.delegate ?? '', /\/delegate\s+HuoShan\s+DeepSeek/)
  pass('command hints carry a copyable short example')
} finally {
  await ctx.fiber.dispose()
  rmSync(dir, { recursive: true, force: true })
}
