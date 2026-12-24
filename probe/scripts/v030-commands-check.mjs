/** Human commands: task boundaries and parent-owned, replayable attribution. No CLI. */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import Commands from '@deepseek-ai/dsh-commands'
import Tools from '@deepseek-ai/dsh-tools'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { apply } from '../../lib/delegation.js'
import { registerCommands } from '../../lib/delegation-commands.js'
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
  const provider = 'codex-cli', factory = 'gpt-6.3-astra', terra = 'gpt-6.1-terra'
  const rows = [...models, { id: factory, name: 'Unique Name' }, { id: terra, name: 'Terra Name' }]
    .map(row => ({ ...row, efforts: ['low', 'high'], defaultEffort: row.id === terra ? 'high' : 'low' }))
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
  const llm = {
    listModels(id) { lists++; return adapter.listModels(id) },
    async resolveCallConfig(options) {
      await duringParentLookup?.()
      return { ...options, reasoningEffort: options.reasoningEffort ?? 'low' }
    },
  }
  const spawn = { capabilities: { agentOptions: true, agentPreset: true, depthLimit: true } }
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
  let base
  ctx.tools.setRoot({ include(r) { base = r; return () => {} }, get: (...a) => base.get(...a), getAll: (...a) => base.getAll(...a) })
  ctx.fiber.entry = entry
  apply(ctx)
  registerCommands(ctx, source)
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
    [[factory], '--model "Unique Name" -- 正例', factory, { model: factory }],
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
} finally {
  await ctx.fiber.dispose()
  rmSync(dir, { recursive: true, force: true })
}
