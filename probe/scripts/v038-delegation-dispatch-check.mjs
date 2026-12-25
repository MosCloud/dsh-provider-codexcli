/** v0.3.8 S1 dispatch through real Cordis Tools/delegation commands, with fake host services only. */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { bindScopeParent, createScope } from '@deepseek-ai/dsh-scope'
import Tools, { defineTool } from '@deepseek-ai/dsh-tools'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { apply } from '../../lib/delegation.js'
import { DefaultsStore } from '../../lib/delegation-selection.js'
import { createDelegationGateway, DELEGATION_TOOLS } from '../../lib/delegation-call.js'
import { readTasks, DIRECT_TASK_NAME } from '../../lib/delegation-task.js'

let failed = 0
async function test(name, run) {
  try { await run(); console.log('PASS s1-dispatch: ' + name) }
  catch (error) { ++failed; console.error('FAIL s1-dispatch:', name, error.stack || error.message) }
}
const tick = () => new Promise(resolve => setTimeout(resolve, 5))
async function until(fn) {
  for (let i = 0; i < 100; i++) { if (fn()) return; await tick() }
  throw new Error('timed out waiting for probe condition')
}

async function makeHost({ approval: initialApproval = 'allow', outcome = 'allowed-once', hook = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'codex-v038-dispatch-'))
  const ctx = new Context()
  const provider = 'codex-cli', factory = 'gpt-6.3-astra', terra = 'gpt-6.1-terra', sol = 'gpt-6.2-sol'
  const hsBase = 'deepseek-v4.1-flash', hsChannel = 'volcengine/' + hsBase, hsPro = 'deepseek-v4.1-pro'
  const rows = [
    { id: factory, name: 'GPT-6.3-Astra', efforts: ['low', 'medium', 'high'], defaultEffort: 'low' },
    { id: terra, name: 'GPT-6.1 Terra', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
    { id: sol, name: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
    { id: 'gpt-6.3-astra-max', name: 'GPT-6.3-Astra Max', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
    { id: 'gpt-6.1-terra-mini', name: 'GPT-6.1 Terra Mini', efforts: ['low', 'medium', 'high'], defaultEffort: 'low' },
  ]
  const catalog = { status: 'ready', complete: true, fresh: true, visibleRows: rows, snapshotGeneration: 1 }
  const state = { catalog, models: [], scopeEpoch: 0 }
  const source = { snapshot: () => state, commandChecks: new WeakMap() }
  const adapter = new CodexChatAdapter({ builtin: true, mode: 'chat', provider }, () => undefined, {
    current: () => rows.map(({ id, name }) => ({ info: { id, name } })), snapshot: () => catalog,
  }, { enabledModels: () => state.models })
  const log = [], starts = [], listCalls = [], toolExecs = [], callConfigs = [], approvalRequests = []
  const owner = {
    inheritedEventCount: 0, header: { origin: 'ordinary' },
    async readEvents(start) { return log.map((e, seq) => ({ ...e, seq })).slice(start) },
    append(type, data) { const e = { type, data }; log.push(e); return { ...e, seq: log.length - 1 } },
  }
  let parentProvider = provider, parentModel = factory
  const agent = { session: owner, id: 'parent', options: {}, model: { current: () => ({ provider: parentProvider, model: parentModel, reasoningEffort: 'high' }) } }
  const agents = new Map([[agent.id, agent]]), sessions = new Map([[agent.id, owner]])
  const providerModels = {
    huoshan: [
      { provider: 'huoshan', id: hsBase, name: 'DeepSeek V4.1 Flash · ×0.15', contextWindow: 128000 },
      { provider: 'huoshan', id: hsChannel, name: 'DeepSeek V4.1 Flash · ×0.15 (Volcengine)', contextWindow: 128000 },
      { provider: 'huoshan', id: hsPro, name: 'DeepSeek V4.1 Pro · ×0.30', contextWindow: 128000 },
    ],
  }
  let allowedRoutes = [...rows.map(r => ({ provider, model: r.id })), { provider: 'huoshan', model: hsBase }, { provider: 'huoshan', model: hsChannel }]
  let duringCallConfig
  const llm = {
    listProviders: () => [{ id: 'huoshan', name: 'HuoShan' }, { id: provider, name: 'OpenAI' }],
    listModels(id) { return providerModels[id] ?? adapter.listModels(id) },
    async resolveCallConfig(options) {
      await duringCallConfig?.(options)
      const fallback = options.provider === 'huoshan' ? 'high' : rows.find(r => r.id === options.model)?.defaultEffort
      const result = { ...options, reasoningEffort: options.reasoningEffort ?? fallback }
      callConfigs.push(result)
      return result
    },
  }
  const spawn = { continuable: true, capabilities: { agentOptions: true, agentPreset: true, depthLimit: true } }
  const subagents = {
    resolveMaxDepth: () => 1, rootOf: a => a, getProvider: () => spawn,
    async startActivation(req) {
      starts.push(req)
      const childId = 'child-' + req.name
      owner.append('subagent/catalog', { version: 3, mode: 'continuable', name: req.name, childId, label: req.label })
      return { name: req.name }
    },
    async resolveName(_, name) { return 'child-' + name },
  }
  const profileContext = { dir, patchPath: join(dir, 'cordis.patch.yml'), home: join(dir, 'home'), overlayPaths: [], installAnchor: join(dir, 'package.json') }
  writeFileSync(profileContext.installAnchor, JSON.stringify({ private: true, dsh: { profile: { bundles: [] } } }))
  writeFileSync(profileContext.patchPath, '[]')
  const entry = { options: { id: 'tool-subagent-codex-local', name: 'dsh-provider-codexcli/delegation', config: {} }, fiber: ctx.fiber }
  for (const [key, value] of Object.entries({
    agents: { get: id => agents.get(id) }, sessions: { get: id => sessions.get(id) }, llm, subagents,
    profileContext, configEditor: { entries: () => [entry] }, codexCliBuiltin: source, agentPresets: { resolve: id => ({ id }) },
    subagentModelSelection: { allowedRoutes: () => allowedRoutes }, systemPrompt: { tools() {} },
  })) ctx.provide(key, value)
  await ctx.plugin(Tools, {})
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
        name: args.name, label: args.description, prompt: args.prompt, provider: 'spawn', parent: exec.agent,
        delivery: 'parent', maxDepth: 3,
        agentOptions: { provider: args.provider, model: args.model, reasoningEffort: args.reasoning_effort },
      }
      starts.push(req)
      const childId = 'child-' + req.name
      owner.append('subagent/catalog', { version: 3, mode: 'continuable', name: req.name, childId, label: req.label })
      return { kind: 'activation', name: req.name }
    },
  })
  const listTool = defineTool({
    name: 'list_subagent_models', host: 'independent', description: 'probe authorized models',
    parameters: { provider: { type: 'string' }, model: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_, result) => [{ type: 'text', text: result }] },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      listCalls.push({ args, agent: exec.agent })
      if (args.provider === 'huoshan' && args.model === hsBase) return 'huoshan/' + hsBase + ' — DeepSeek V4.1 Flash · ×0.15\nReasoning efforts:\nlow, high'
      if (args.provider === 'huoshan') return 'huoshan/' + hsBase + ' — DeepSeek V4.1 Flash · ×0.15\nhuoshan/' + hsChannel + ' — DeepSeek V4.1 Flash · ×0.15 (Volcengine)'
      return 'huoshan — HuoShan'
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
    get: (...a) => {
      if (a[1] === agent || a[1] === spawnScope) {
        if (a[0] === 'subagent') return spawnTool
        if (a[0] === 'list_subagent_models') return listTool
      }
      return base.get(...a)
    },
    getAll: (...a) => base.getAll(...a),
  })
  ctx.fiber.entry = entry
  apply(ctx)
  const gateway = createDelegationGateway(ctx, source)
  let approvalMode = initialApproval, approvalOutcome = outcome, approvalHook = hook
  const approval = {
    requests: approvalRequests,
    async request(req) {
      approvalRequests.push(req)
      if (approvalHook) return await approvalHook(req)
      return approvalOutcome
    },
  }
  ctx.provide('approval', approval)
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (approvalMode === 'ask' && (exec.name === 'subagent' || exec.name === 'subagent_codex_local')) {
      return { kind: 'ask', reason: 'confirm ' + exec.name }
    }
    return next()
  })
  ctx.on('tools/execute', (exec, next) => { toolExecs.push(exec); return next() })
  let turn = 7
  return {
    ctx, dir, gateway, source, state, agent, owner, log, starts, listCalls, toolExecs, callConfigs, approvalRequests, approval,
    rows, provider, factory, terra, sol, hsBase, hsChannel, hsPro,
    defaultsFile: join(dir, 'codex-cli-delegation.json'),
    ownsTurn: () => turn === 7,
    setTurn: value => { turn = value },
    setParent: (p, m) => { parentProvider = p; parentModel = m },
    setDuringCallConfig: fn => { duringCallConfig = fn },
    setApproval: ({ mode = approvalMode, result = approvalOutcome, hook: fn = approvalHook } = {}) => {
      approvalMode = mode; approvalOutcome = result; approvalHook = fn
    },
    setAllowed: fn => { allowedRoutes = fn(allowedRoutes) },
    nextRoutes: () => allowedRoutes,
    dispose: async () => { await ctx.fiber.dispose(); rmSync(dir, { recursive: true, force: true }) },
  }
}
const signal = new AbortController().signal

await test('gateway: eligible root gets tools; list is read-only; eligible state rechecks live parent', async () => {
  const h = await makeHost()
  try {
    assert.deepEqual(DELEGATION_TOOLS.map(tool => tool.name), ['dsh_delegate', 'dsh_list_subagent_models'])
    const access = h.gateway.begin('parent', h.ownsTurn)
    assert(access && access.verify())
    assert.deepEqual(access.tools, DELEGATION_TOOLS)
    assert.equal(access.acceptedText(), undefined)
    const listed = await access.invoke('dsh_list_subagent_models', {}, signal, 'list-0')
    assert.equal(listed.success, true, JSON.stringify(listed))
    assert.match(listed.contentItems[0].text, /huoshan/)
    assert.deepEqual(h.listCalls.at(-1).args, {})
    assert.equal(h.listCalls.at(-1).agent, h.agent)
    const detail = await access.invoke('dsh_list_subagent_models', { provider: 'huoshan', model: h.hsBase }, signal, 'list-1')
    assert.equal(detail.success, true, JSON.stringify(detail))
    assert.match(detail.contentItems[0].text, /Reasoning efforts/)
    assert.deepEqual(h.listCalls.at(-1).args, { provider: 'huoshan', model: h.hsBase })
    const bad = await access.invoke('dsh_list_subagent_models', { model: h.hsBase }, signal, 'list-bad')
    assert.equal(bad.success, false)
    assert.equal(access.acceptedText(), undefined, 'model queries are not accepted tasks')
    assert.equal(h.starts.length, 0)
    h.setParent('huoshan', h.hsBase)
    assert.equal(access.verify(), false)
    assert.equal(h.gateway.begin('parent', h.ownsTurn), undefined)
    h.setParent(h.provider, h.factory)
    assert.equal(access.verify(), true)
  } finally { await h.dispose() }
})

await test('gateway → native subagent: HuoShan base Flash, real catalog, no forged command/event', async () => {
  const h = await makeHost()
  try {
    const access = h.gateway.begin('parent', h.ownsTurn)
    const beforeParent = { ...h.agent.model.current() }
    const beforeLog = h.log.length
    const reply = await access.invoke('dsh_delegate', {
      task: '独立评审这次改动\n保留其他约束', description: '复核路由', provider: 'HuoShan', model: 'DeepSeek V4.1 Flash · ×0.15',
    }, signal, 'exec-flash-1')
    assert.equal(reply.success, true, JSON.stringify(reply))
    const text = reply.contentItems[0].text
    assert.match(text, /^已受理 · HuoShan · DeepSeek V4\.1 Flash · Auto · (dsh-[0-9a-f]{12}) · 复核路由。当前状态：已受理，子任务尚未完成/)
    assert(text.includes('自动送达本会话'))
    assert(!text.includes('已完成'))
    const name = /(dsh-[0-9a-f]{12})/.exec(text)[1]
    assert(DIRECT_TASK_NAME.test(name))
    assert.equal(h.starts.length, 1)
    const freshAccess = h.gateway.begin('parent', h.ownsTurn)
    assert.equal(freshAccess.acceptedText(), undefined, 'acceptance summary is per request/turn access')
    assert.equal(access.acceptedText(), '已受理 · HuoShan · DeepSeek V4.1 Flash · Auto · ' + name + ' · 复核路由')
    const req = h.starts[0]
    assert.equal(req.name, name)
    assert.equal(req.parent, h.agent)
    assert.equal(req.prompt, '独立评审这次改动\n保留其他约束')
    assert.equal(req.label, '复核路由')
    assert.equal(req.provider, 'spawn')
    assert.deepEqual(req.agentOptions, { provider: 'huoshan', model: h.hsBase, reasoningEffort: undefined })
    assert.deepEqual(h.agent.model.current(), beforeParent)
    assert.equal(existsSync(h.defaultsFile), false)
    const added = h.log.slice(beforeLog)
    assert.deepEqual(added.map(e => e.type), ['subagent/catalog'])
    assert(!h.log.some(e => e.type === 'command/run' || e.type === 'command/done'))
    assert.equal(added[0].data.name, name)
    assert.equal(added[0].data.mode, 'continuable')
    const childId = added[0].data.childId
    const tasks = await readTasks(h.owner)
    assert(tasks.matches(name, childId, '复核路由'))
    assert.equal(h.toolExecs.filter(e => e.name === 'subagent').length, 1)
    // A separate progress message and a final settlement are distinct DSH notifications.
    const progress = { kind: 'agent-message', senderSessionId: childId }
    const settled = { kind: 'subagent-settled', senderSessionId: childId, stopReason: 'completed' }
    h.owner.append('user/message', { id: 'p1', role: 'user', source: progress, content: [{ type: 'text', text: 'STILL_WORKING' }] })
    h.owner.append('user/message', { id: 's1', role: 'user', source: settled, content: [{ type: 'text', text: 'CHILD_KEY_abc123' }] })
    const updated = await readTasks(h.owner)
    const progressText = updated.annotate('p1', progress, 'STILL_WORKING')
    assert(progressText.includes(name) && progressText.includes('复核路由') && progressText.includes('agent-message'))
    assert(!progressText.includes('completed'))
    const finalText = updated.annotate('s1', settled, 'CHILD_KEY_abc123')
    assert(finalText.includes(name) && finalText.includes('复核路由') && finalText.includes('completed'))
    assert(finalText.includes('CHILD_KEY_abc123'))
    assert(!updated.annotate('s1', { ...settled, senderSessionId: 'foreign' }, 'CHILD_KEY_abc123').includes('复核路由'))
    assert(!updated.annotate('s1', { ...settled, stopReason: 'error' }, 'CHILD_KEY_abc123').includes('复核路由'))
  } finally { await h.dispose() }
})

await test('gateway → native subagent: selection, effort and denial keep zero unintended creation', async () => {
  const h = await makeHost()
  try {
    const access = h.gateway.begin('parent', h.ownsTurn)
    const call = (args, id) => access.invoke('dsh_delegate', { task: '复核', ...args }, signal, id)
    for (const [label, args] of Object.entries({
      'missing provider': { model: 'deepseek-v4.1-flash' },
      'missing model': { provider: 'HuoShan' },
      'unknown provider': { provider: 'Nope', model: 'x' },
      'unauthorized model': { provider: 'HuoShan', model: h.hsPro },
      'unknown model': { provider: 'HuoShan', model: 'no-such-model' },
      'unknown field': { provider: 'HuoShan', model: h.hsBase, extra: 1 },
      'blank task': { provider: 'HuoShan', model: h.hsBase, task: '   ' },
    })) {
      const reply = await call(args, 'bad-' + label)
      assert.equal(reply.success, false, label)
      assert.equal(h.starts.length, 0, label + ' created')
    }
    assert.equal(access.acceptedText(), undefined, 'refused delegations do not create acceptance summaries')
    const auto = await call({ provider: 'HuoShan', model: 'DeepSeek V4.1 Flash', reasoning_effort: 'auto' }, 'auto-flash')
    assert.equal(auto.success, true, JSON.stringify(auto))
    assert.match(auto.contentItems[0].text, /^已受理 · HuoShan · DeepSeek V4\.1 Flash · Auto · /)
    assert.deepEqual(h.starts.at(-1).agentOptions, { provider: 'huoshan', model: h.hsBase, reasoningEffort: undefined })
    assert.equal(h.starts.length, 1)
    const low = await call({ provider: 'huoshan', model: h.hsBase, reasoning_effort: 'low' }, 'low-flash')
    assert.equal(low.success, true, JSON.stringify(low))
    assert.match(low.contentItems[0].text, /HuoShan · DeepSeek V4\.1 Flash · low · /)
    assert.deepEqual(h.starts.at(-1).agentOptions, { provider: 'huoshan', model: h.hsBase, reasoningEffort: 'low' })
    assert.equal(h.starts.length, 2)
    assert.notEqual(h.starts[0].name, h.starts[1].name)
    const twoTasks = access.acceptedText()
    assert.equal(twoTasks, '已受理 · HuoShan · DeepSeek V4.1 Flash · Auto · ' + h.starts[0].name + ' · 复核\n'
      + '已受理 · HuoShan · DeepSeek V4.1 Flash · low · ' + h.starts[1].name + ' · 复核')
    assert.equal(twoTasks.split('\n').length, 2, 'distinct accepted calls are not deduplicated by task text')
    const unknownTool = await access.invoke('dsh_unknown', {}, signal, 'unknown')
    assert.equal(unknownTool.success, false)
    assert.equal((await access.invoke('dsh_list_subagent_models', { provider: 1 }, signal, 'list-bad-type')).success, false)
  } finally { await h.dispose() }
})

await test('gateway → OpenAI dedicated: defaults, explicit Terra low, saved defaults and disabled IDs', async () => {
  const h = await makeHost()
  try {
    const access = h.gateway.begin('parent', h.ownsTurn)
    const invoke = (args, id) => access.invoke('dsh_delegate', { task: '只回复 Ready', ...args }, signal, id)
    const beforeParent = { ...h.agent.model.current() }
    const def = await invoke({}, 'codex-default')
    assert.equal(def.success, true, JSON.stringify(def))
    assert.match(def.contentItems[0].text, /^已受理 · Astra · Auto · dsh-[0-9a-f]{12} · 只回复 Ready/)
    assert.equal(h.starts.length, 1)
    assert.equal(access.acceptedText(), '已受理 · Astra · Auto · ' + h.starts[0].name + ' · 只回复 Ready')
    assert.equal(h.starts[0].agentPreset, 'codex-agent')
    assert.equal(h.starts[0].provider, 'spawn')
    assert.equal(h.starts[0].delivery, 'parent')
    assert.deepEqual(h.starts[0].agentOptions, { provider: 'codex-cli', model: h.factory, reasoningEffort: undefined })
    assert(Object.hasOwn(h.starts[0].agentOptions, 'reasoningEffort'))
    const terraRun = await invoke({ model: h.terra, reasoning_effort: 'low', description: 'Terra 审查' }, 'codex-terra')
    assert.equal(terraRun.success, true, JSON.stringify(terraRun))
    assert.match(terraRun.contentItems[0].text, /^已受理 · Terra · low · dsh-[0-9a-f]{12} · Terra 审查/)
    assert.deepEqual(h.starts.at(-1).agentOptions, { provider: 'codex-cli', model: h.terra, reasoningEffort: 'low' })
    assert.equal(h.toolExecs.filter(e => e.name === 'subagent_codex_local').length, 2)
    // Full display name resolves; Auto keeps an own undefined effort for the host default.
    const solName = await invoke({ model: 'GPT-6.2-Sol' }, 'codex-sol-name')
    assert.equal(solName.success, true, JSON.stringify(solName))
    assert.match(solName.contentItems[0].text, /^已受理 · Sol · Auto · /)
    assert.deepEqual(h.starts.at(-1).agentOptions, { provider: 'codex-cli', model: h.sol, reasoningEffort: undefined })
    assert.deepEqual(h.agent.model.current(), beforeParent)
    assert.equal(existsSync(h.defaultsFile), false)
    // Saved 0.3.7 defaults are used when no model/effort is passed.
    const saved = new DefaultsStore(h.defaultsFile)
    assert.equal((await saved.commit(0, { model: h.sol, effort: { kind: 'explicit', id: 'high' } }, () => {})).status, 'stored')
    const fromDefaults = await invoke({}, 'codex-saved')
    assert.equal(fromDefaults.success, true, JSON.stringify(fromDefaults))
    assert.match(fromDefaults.contentItems[0].text, /^已受理 · Sol · high · /)
    assert.deepEqual(h.starts.at(-1).agentOptions, { provider: 'codex-cli', model: h.sol, reasoningEffort: 'high' })
    // Explicit auto on an explicit model clears inherited parent effort.
    const autoTerra = await invoke({ model: h.terra, reasoning_effort: 'auto' }, 'codex-auto')
    assert.equal(autoTerra.success, true, JSON.stringify(autoTerra))
    assert.match(autoTerra.contentItems[0].text, /^已受理 · Terra · Auto · /)
    assert.deepEqual(h.starts.at(-1).agentOptions, { provider: 'codex-cli', model: h.terra, reasoningEffort: undefined })
    const aliasTerra = await invoke({ model: 'Terra', reasoning_effort: 'low' }, 'codex-alias')
    assert.equal(aliasTerra.success, true, JSON.stringify(aliasTerra))
    assert.match(aliasTerra.contentItems[0].text, /^已受理 · Terra · low · /)
    assert.deepEqual(h.starts.at(-1).agentOptions, { provider: 'codex-cli', model: h.terra, reasoningEffort: 'low' })
    const before = h.starts.length
    h.state.models = [h.factory]
    h.state.scopeEpoch++
    const disabled = await invoke({ model: h.sol }, 'codex-disabled')
    assert.equal(disabled.success, false)
    assert.match(disabled.errorMessage, /不可用|启用/)
    h.state.models = []
    h.state.scopeEpoch++
    for (const [label, args] of Object.entries({
      unknownModel: { model: 'gpt-nope' }, unsupportedEffort: { model: h.factory, reasoning_effort: 'ultra' },
      unknownField: { model: h.factory, extra: true },
    })) {
      const reply = await invoke(args, 'codex-bad-' + label)
      assert.equal(reply.success, false, label)
    }
    assert.equal(h.starts.length, before, 'invalid/disabled OpenAI targets create nothing')
  } finally { await h.dispose() }
})

await test('approval: rejected creates nothing; allowed-once dispatches once', async () => {
  const h = await makeHost({ approval: 'ask', outcome: 'rejected' })
  try {
    const access = h.gateway.begin('parent', h.ownsTurn)
    const args = { task: '复核', provider: 'HuoShan', model: h.hsBase }
    const rejected = await access.invoke('dsh_delegate', args, signal, 'exec-reject')
    assert.equal(rejected.success, false)
    assert.match(rejected.errorMessage, /rejected/)
    assert.equal(h.starts.length, 0)
    assert.equal(h.approvalRequests.length, 1)
    assert.equal(h.approvalRequests[0].agent, h.agent)
    assert.equal(h.approvalRequests[0].toolName, 'subagent')
    assert.match(String(h.approvalRequests[0].callId), /^codex-delegate:exec-reject$/)
    h.setApproval({ result: 'allowed-once' })
    const allowed = await access.invoke('dsh_delegate', args, signal, 'exec-allowed')
    assert.equal(allowed.success, true, JSON.stringify(allowed))
    assert.equal(h.starts.length, 1)
    assert.equal(h.approvalRequests.length, 2)
    const ded = await access.invoke('dsh_delegate', { task: '只回复 Ready', model: h.terra, reasoning_effort: 'low' }, signal, 'exec-dedicated-reject')
    // Still allowed-once, now covers the dedicated OpenAI tool too.
    assert.equal(ded.success, true, JSON.stringify(ded))
    assert.equal(h.approvalRequests.at(-1).toolName, 'subagent_codex_local')
    assert.equal(h.starts.length, 2)
  } finally { await h.dispose() }
})

await test('post-approval recheck: DSH turn change and parent change during approval create nothing', async () => {
  for (const [label, target] of Object.entries({
    native: { provider: 'HuoShan', model: 'deepseek-v4.1-flash' },
    openai: { model: 'gpt-6.1-terra', reasoning_effort: 'low' },
  })) {
    const h = await makeHost({ approval: 'ask', outcome: 'allowed-once' })
    try {
      const access = h.gateway.begin('parent', h.ownsTurn)
      let release
      const gate = new Promise(resolve => { release = resolve })
      h.setApproval({ mode: 'ask', hook: async () => { await gate; return 'allowed-once' } })
      const pending = access.invoke('dsh_delegate', { task: '复核', ...target }, signal, 'exec-turn-' + label)
      await until(() => h.approvalRequests.length === 1)
      h.setTurn(8)
      release()
      const reply = await pending
      assert.equal(reply.success, false, label + ' turn changed')
      assert.equal(h.starts.length, 0, label + ' created after turn changed')
      assert.equal(access.verify(), false)
    } finally { await h.dispose() }
  }
  {
    const h = await makeHost({ approval: 'ask', outcome: 'allowed-once' })
    try {
      const access = h.gateway.begin('parent', h.ownsTurn)
      h.setApproval({ mode: 'ask', hook: async () => { h.setParent('huoshan', h.hsBase); return 'allowed-once' } })
      const reply = await access.invoke('dsh_delegate', { task: '复核', provider: 'HuoShan', model: h.hsBase }, signal, 'exec-parent-changed')
      assert.equal(reply.success, false)
      assert.equal(h.starts.length, 0)
    } finally { await h.dispose() }
  }
  {
    const h = await makeHost({ approval: 'allow' })
    try {
      const access = h.gateway.begin('parent', h.ownsTurn)
      h.setDuringCallConfig(async () => {
        h.setAllowed(routes => routes.filter(r => !(r.provider === 'huoshan' && r.model === h.hsBase)))
      })
      const reply = await access.invoke('dsh_delegate', { task: '复核', provider: 'HuoShan', model: h.hsBase }, signal, 'exec-route-revoked')
      assert.equal(reply.success, false)
      assert.match(reply.errorMessage, /未授权/)
      assert.equal(h.starts.length, 0)
    } finally { await h.dispose() }
  }
})

if (failed) { console.error(failed + ' dispatch checks FAILED'); process.exitCode = 1 }
