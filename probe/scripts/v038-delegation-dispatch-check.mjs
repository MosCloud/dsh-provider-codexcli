/** v0.3.8 S1 dispatch through real Cordis Tools/delegation commands, with fake host services only. */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { bindScopeParent, createScope } from '@deepseek-ai/dsh-scope'
import Tools, { defineTool } from '@deepseek-ai/dsh-tools'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { projectChatRequest } from '../../lib/request-projection.js'
import { apply } from '../../lib/delegation.js'
import { DefaultsStore } from '../../lib/delegation-selection.js'
import { createDelegationGateway, DELEGATION_TOOLS, DELEGATION_BASE_TOOLS } from '../../lib/delegation-call.js'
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

async function makeHost({ approval: initialApproval = 'allow', outcome = 'allowed-once', hook = null, continuation = false } = {}) {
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
  const agentListCalls = [], sendCalls = [], resolveCalls = [], nameMap = new Map()
  let hostAgentRows = [], sendMessageId = 'msg-send-001', hostListFailure = false, hostSendFailure = false
  let archivedSessionIds = []
  const owner = {
    inheritedEventCount: 0, header: { origin: 'ordinary' },
    async readEvents(start) { return log.map((e, seq) => ({ ...e, seq })).slice(start) },
    append(type, data) { const e = { type, data }; log.push(e); return { ...e, seq: log.length - 1 } },
  }
  let parentProvider = provider, parentModel = factory
  const agent = {
    session: owner, id: 'parent', options: {}, inbox: { nextStep: [], nextTurn: [] },
    model: { current: () => ({ provider: parentProvider, model: parentModel, reasoningEffort: 'high' }) },
  }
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
    async resolveName(_, name) { resolveCalls.push(name); return nameMap.get(name) ?? 'child-' + name },
  }
  const profileContext = { dir, patchPath: join(dir, 'cordis.patch.yml'), home: join(dir, 'home'), overlayPaths: [], installAnchor: join(dir, 'package.json') }
  writeFileSync(profileContext.installAnchor, JSON.stringify({ private: true, dsh: { profile: { bundles: [] } } }))
  writeFileSync(profileContext.patchPath, '[]')
  const entry = { options: { id: 'tool-subagent-codex-local', name: 'dsh-provider-codexcli/delegation', config: {} }, fiber: ctx.fiber }
  for (const [key, value] of Object.entries({
    agents: { get: id => agents.get(id) }, sessions: { get: id => sessions.get(id) }, llm, subagents,
    profileContext, configEditor: { entries: () => [entry] }, codexCliBuiltin: source, agentPresets: { resolve: id => ({ id }) },
    subagentModelSelection: { allowedRoutes: () => allowedRoutes }, systemPrompt: { tools() {} },
    workspaceRegistry: { get archivedSessionIds() { return archivedSessionIds } },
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
      if (args.provider === 'huoshan' && args.model === hsChannel) return 'huoshan/' + hsChannel + ' — DeepSeek V4.1 Flash · ×0.15 (Volcengine)\nReasoning efforts:\nlow, high'
      if (args.provider === 'huoshan') return 'huoshan/' + hsBase + ' — DeepSeek V4.1 Flash · ×0.15\nhuoshan/' + hsChannel + ' — DeepSeek V4.1 Flash · ×0.15 (Volcengine)'
      return 'huoshan — HuoShan'
    },
  })
  const listAgentsTool = defineTool({
    name: 'list_agents', host: 'independent', description: 'probe host list_agents', parameters: {},
    output: { schema: { type: 'object', additionalProperties: true }, render: (_, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      agentListCalls.push({ args, agent: exec.agent })
      if (hostListFailure) throw new Error('LIST_HOST_FAILED')
      return { running: hostAgentRows.filter(row => row.status === 'running').length, limit: 8, agents: hostAgentRows.map(row => ({ ...row })) }
    },
  })
  const sendMessageTool = defineTool({
    name: 'send_message', host: 'independent', description: 'probe host send_message',
    parameters: { agent: { type: 'string', required: true }, message: { type: 'string', required: true } },
    output: { schema: { type: 'object', additionalProperties: false, properties: { messageId: { type: 'string', required: true } } },
      render: (args, result) => [{ type: 'text', text: 'message delivered to agent ' + args.agent + ' (' + result.messageId + ')' }] },
    async execute(args, exec) {
      sendCalls.push({ args: { agent: args.agent, message: args.message }, agent: exec.agent })
      if (hostSendFailure) throw new Error('SEND_HOST_FAILED')
      return { messageId: sendMessageId }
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
        if (continuation && a[0] === 'list_agents') return listAgentsTool
        if (continuation && a[0] === 'send_message') return sendMessageTool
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
    if (approvalMode === 'ask' && ['subagent', 'subagent_codex_local', 'list_agents', 'send_message'].includes(exec.name)) {
      return { kind: 'ask', reason: 'confirm ' + exec.name }
    }
    return next()
  })
  ctx.on('tools/execute', (exec, next) => { toolExecs.push(exec); return next() })
  let turn = 7
  return {
    ctx, dir, gateway, source, state, agent, owner, log, starts, listCalls, toolExecs, callConfigs, approvalRequests, approval,
    agentListCalls, sendCalls, resolveCalls, nameMap,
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
    setHostAgents: rows => { hostAgentRows = rows },
    setSendMessageId: id => { sendMessageId = id },
    setHostListFailure: value => { hostListFailure = value },
    setHostSendFailure: value => { hostSendFailure = value },
    setArchivedSessionIds: ids => { archivedSessionIds = [...ids] },
    setResolvedName: (name, id) => nameMap.set(name, id),
    deleteResolvedName: name => nameMap.delete(name),
    dispose: async () => { await ctx.fiber.dispose(); rmSync(dir, { recursive: true, force: true }) },
  }
}
const signal = new AbortController().signal

await test('gateway: eligible root gets tools; list is read-only; eligible state rechecks live parent', async () => {
  const h = await makeHost()
  try {
    assert.deepEqual(DELEGATION_TOOLS.map(tool => tool.name), ['dsh_delegate', 'dsh_list_subagent_models', 'dsh_list_agents', 'dsh_send_message'])
    const access = h.gateway.begin('parent', h.ownsTurn)
    assert(access && access.verify())
    assert.deepEqual(access.tools, DELEGATION_BASE_TOOLS, 'missing host continuation tools keep the base surface')
    assert.equal(access.continuation, false)
    assert.equal((await access.invoke('dsh_list_agents', {}, signal, 'no-host-list')).success, false)
    assert.equal((await access.invoke('dsh_send_message', { agent: 'dsh-abcdef123456', message: 'x' }, signal, 'no-host-send')).success, false)
    assert.equal(h.agentListCalls.length + h.sendCalls.length, 0, 'missing continuation tools never reach host tools')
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

await test('model listing: explicit provider left side verbatim feeds effort lookup and native delegation', async () => {
  const h = await makeHost()
  try {
    const access = h.gateway.begin('parent', h.ownsTurn)
    const providers = await access.invoke('dsh_list_subagent_models', {}, signal, 'models-providers')
    assert.equal(providers.success, true, JSON.stringify(providers))
    assert.equal(providers.contentItems[0].text, 'huoshan — HuoShan', 'provider list is unchanged')
    const listed = await access.invoke('dsh_list_subagent_models', { provider: 'huoshan' }, signal, 'models-listed')
    assert.equal(listed.success, true, JSON.stringify(listed))
    const rows = listed.contentItems[0].text.split('\n')
    assert.equal(rows.length, 2)
    // Copy the actual left side returned to the model without rewriting it.
    const left = line => line.slice(0, line.indexOf(' — '))
    const baseLeft = left(rows.find(line => line.includes('×0.15') && !line.includes('Volcengine')))
    const channelLeft = left(rows.find(line => line.includes('Volcengine')))
    assert.equal(baseLeft, h.hsBase)
    assert.equal(channelLeft, h.hsChannel)
    assert(channelLeft.includes('/'), 'the real channel slash is preserved')
    for (const [label, model, display] of [
      ['base', baseLeft, 'DeepSeek V4.1 Flash · ×0.15'],
      ['channel', channelLeft, 'DeepSeek V4.1 Flash · ×0.15 (Volcengine)'],
    ]) {
      const detail = await access.invoke('dsh_list_subagent_models', { provider: 'huoshan', model }, signal, 'models-detail-' + label)
      assert.equal(detail.success, true, label + ': ' + JSON.stringify(detail))
      assert.deepEqual(h.listCalls.at(-1).args, { provider: 'huoshan', model })
      const detailRows = detail.contentItems[0].text.split('\n')
      assert.equal(detailRows[0], model + ' — ' + display)
      assert(detailRows.includes('Reasoning efforts:'))
      assert(detail.contentItems[0].text.endsWith('\nReasoning efforts:\nlow, high'), 'effort rows stay unchanged')
      const before = h.starts.length
      const reply = await access.invoke('dsh_delegate', { task: '复核', provider: 'huoshan', model, reasoning_effort: 'low' }, signal, 'delegate-' + label)
      assert.equal(reply.success, true, label + ': ' + JSON.stringify(reply))
      assert.equal(h.starts.length, before + 1)
      const start = h.starts.at(-1)
      assert.deepEqual(start.agentOptions, { provider: 'huoshan', model, reasoningEffort: 'low' })
      const catalog = h.log.filter(entry => entry.type === 'subagent/catalog').at(-1)
      assert.equal(catalog.data.name, start.name)
      assert.equal(catalog.data.childId, 'child-' + start.name)
      assert.equal(catalog.data.label, '复核')
    }
    const beforeDenied = h.starts.length
    for (const model of [h.hsPro, 'huoshan/' + h.hsPro]) {
      const denied = await access.invoke('dsh_delegate', { task: '不应创建', provider: 'huoshan', model }, signal, 'deny-' + model.replaceAll('/', '-'))
      assert.equal(denied.success, false, model + ' stays unauthorized')
    }
    assert.equal(h.starts.length, beforeDenied, 'unauthorized models create no child')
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

function addContinuationTask(h, name, childId, label, command = false) {
  if (command) h.owner.append('command/run', { name: 'delegate', commandId: name, source: { kind: 'user' } })
  h.owner.append('subagent/catalog', { version: 3, mode: 'continuable', name, childId, label })
  if (command) h.owner.append('command/done', { commandId: name, kind: 'success' })
  h.setResolvedName(name, childId)
}

await test('continuation list: real host list intersected with direct attributed tasks, read-only, failures not empty', async () => {
  const h = await makeHost({ continuation: true })
  try {
    const access = h.gateway.begin('parent', h.ownsTurn)
    assert.deepEqual(access.tools, DELEGATION_TOOLS)
    assert.equal(access.continuation, true)
    const natural = 'dsh-111111111111', explicit = 'cmd-probe-1'
    addContinuationTask(h, natural, 'child-one', '评审')
    addContinuationTask(h, explicit, 'child-two', '文档维护', true)
    h.owner.append('subagent/catalog', { version: 3, mode: 'continuable', name: 'native-other', childId: 'child-native', label: '原生子任务' })
    h.owner.append('subagent/catalog', { version: 1, mode: 'continuable', name: 'old-name', childId: 'child-old', label: '旧目录' })
    const beforeLog = h.log.length, beforeResolve = h.resolveCalls.length
    h.setHostAgents([
      { name: 'lead', status: 'inactive', description: 'root agent' },
      { name: natural, status: 'running', description: '评审' },
      { name: explicit, status: 'inactive', description: '文档维护' },
      { name: 'native-other', status: 'inactive', description: '原生子任务' },
      { name: 'lead/deeper', status: 'inactive', description: '深层任务' },
      { name: 'missing', status: 'unavailable', description: '不可用' },
    ])
    const listed = await access.invoke('dsh_list_agents', {}, signal, 'list-visible')
    assert.equal(listed.success, true, JSON.stringify(listed))
    const text = listed.contentItems[0].text
    assert(text.includes('- ' + natural + ' [running] — 评审'))
    assert(text.includes('- ' + explicit + ' [inactive] — 文档维护'))
    assert(!text.includes('native-other') && !text.includes('lead/deeper') && !text.includes('missing') && !text.includes('- lead ['))
    assert.equal(text.split('\n').filter(line => line.startsWith('- ')).length, 2)
    assert.equal(h.agentListCalls.length, 1)
    assert.deepEqual(h.agentListCalls[0].args, {})
    assert.equal(h.agentListCalls[0].agent, h.agent)
    assert.equal(h.resolveCalls.length, beforeResolve, 'listing does not resolve each row again')
    assert.equal(h.sendCalls.length + h.starts.length, 0)
    assert.equal(h.log.length, beforeLog, 'read-only query writes no task/command records')
    assert.equal(access.acceptedText(), undefined)
    assert.equal((await access.invoke('dsh_list_agents', { extra: true }, signal, 'list-extra')).success, false)
    assert.equal(h.agentListCalls.length, 1)
    h.setHostListFailure(true)
    const failed = await access.invoke('dsh_list_agents', {}, signal, 'list-failure')
    assert.equal(failed.success, false)
    assert.match(failed.errorMessage, /LIST_HOST_FAILED/)
    assert(!JSON.stringify(failed).includes('没有可继续协作'))
    assert.equal(h.resolveCalls.length, beforeResolve)
    assert.equal(h.sendCalls.length + h.starts.length, 0)
    assert.equal(access.acceptedText(), undefined)
  } finally { await h.dispose() }
})

await test('continuation send: exact name/non-empty message and target identity; foreign/other-parent targets never send', async () => {
  const h = await makeHost({ continuation: true })
  try {
    const access = h.gateway.begin('parent', h.ownsTurn)
    const natural = 'dsh-222222222222'
    addContinuationTask(h, natural, 'child-one', '评审')
    for (const [label, args] of Object.entries({
      empty: {}, label: { agent: '评审', message: 'x' }, childId: { agent: 'child-one', message: 'x' },
      lead: { agent: 'lead', message: 'x' }, padded: { agent: ' ' + natural, message: 'x' }, blank: { agent: natural, message: '  \n\t ' },
      number: { agent: natural, message: 3 }, extra: { agent: natural, message: 'x', scope: 'all' },
    })) {
      const reply = await access.invoke('dsh_send_message', args, signal, 'invalid-' + label)
      assert.equal(reply.success, false, label)
    }
    assert.equal(h.resolveCalls.length, 0, 'invalid input is rejected before resolving any target')
    assert.equal(h.sendCalls.length, 0)
    // Another parent's task name is not in this parent's log, even if host resolver would fall back to some ID.
    const foreign = 'dsh-999999999999'
    h.setResolvedName(foreign, 'child-foreign')
    const unknown = await access.invoke('dsh_send_message', { agent: foreign, message: '继续' }, signal, 'foreign-parent')
    assert.equal(unknown.success, false)
    assert.match(unknown.errorMessage, /未找到当前主会话/)
    assert.equal(h.resolveCalls.length, 0, 'resolveName fallback is never used as authority')
    assert.equal(h.sendCalls.length, 0)
    // Correct name but host resolves a different session ID: reject, never hand off.
    h.setResolvedName(natural, 'child-impostor')
    const mismatch = await access.invoke('dsh_send_message', { agent: natural, message: '继续' }, signal, 'wrong-id')
    assert.equal(mismatch.success, false)
    assert.match(mismatch.errorMessage, /身份.*不一致/)
    assert.equal(h.resolveCalls.at(-1), natural)
    assert.equal(h.sendCalls.length, 0)
    assert.equal(access.acceptedText(), undefined, 'refused targets never create a delivery receipt')
  } finally { await h.dispose() }
})

await test('continuation send: exact delivery once, receipt only, old queued IDs marked stably with body preserved', async () => {
  const h = await makeHost({ continuation: true })
  try {
    const access = h.gateway.begin('parent', h.ownsTurn)
    const natural = 'dsh-333333333333', explicit = 'cmd-probe-3'
    addContinuationTask(h, natural, 'child-one', '评审')
    addContinuationTask(h, explicit, 'child-two', '文档维护', true)
    const source = (child, kind = 'subagent-settled') => ({ kind, senderSessionId: child, ...kind === 'subagent-settled' ? { stopReason: 'completed' } : {} })
    h.agent.inbox.nextStep.push(
      { id: 'old-settled-1', role: 'user', source: source('child-one'), content: [{ type: 'text', text: 'OLD_SETTLED_BODY' }] },
      { id: 'other-child-1', role: 'user', source: source('child-two'), content: [{ type: 'text', text: 'OTHER_BODY' }] },
    )
    h.agent.inbox.nextTurn.push(
      { id: 'old-progress-1', role: 'user', source: source('child-one', 'agent-message'), content: [{ type: 'text', text: 'OLD_PROGRESS_BODY' }] },
    )
    const beforeLog = h.log.length
    const message = ' 再看取消路径\n保留正文 '
    const reply = await access.invoke('dsh_send_message', { agent: natural, message }, signal, 'send-ok')
    assert.equal(reply.success, true, JSON.stringify(reply))
    const text = reply.contentItems[0].text
    assert(text.startsWith('已送达 · ' + natural + ' · 评审 · msg-send-001。'))
    assert(text.includes('新的处理结果尚未确认') && text.includes('不要重复发送'))
    assert(!text.includes('完成') && !text.includes('已处理') && !text.includes('OLD_'))
    assert.equal(access.acceptedText(), '已送达 · ' + natural + ' · 评审 · msg-send-001')
    assert.equal(h.sendCalls.length, 1)
    assert.deepEqual(h.sendCalls[0].args, { agent: natural, message })
    assert.equal(h.sendCalls[0].agent, h.agent)
    assert.equal(h.log.length, beforeLog, 'dynamic continuation writes no command/tool/catalog event')
    assert.equal(h.starts.length, 0)

    for (const [id, child, kind, body] of [
      ['old-settled-1', 'child-one', 'subagent-settled', 'OLD_SETTLED_BODY'],
      ['old-progress-1', 'child-one', 'agent-message', 'OLD_PROGRESS_BODY'],
      ['other-child-1', 'child-two', 'subagent-settled', 'OTHER_BODY'],
      ['new-settled-1', 'child-one', 'subagent-settled', 'NEW_BODY'],
    ]) h.owner.append('user/message', { id, role: 'user', source: source(child, kind), content: [{ type: 'text', text: body }] })
    const tasks = await readTasks(h.owner)
    for (const [id, child, kind, body] of [
      ['old-settled-1', 'child-one', 'subagent-settled', 'OLD_SETTLED_BODY'],
      ['old-progress-1', 'child-one', 'agent-message', 'OLD_PROGRESS_BODY'],
    ]) {
      const annotated = tasks.annotate(id, source(child, kind), body)
      assert(annotated.includes('"发送前已排队":true'), id)
      assert(annotated.includes('"消息ID":"' + id + '"'), id)
      assert(annotated.endsWith('\n' + body), id + ' preserves body')
    }
    const other = tasks.annotate('other-child-1', source('child-two'), 'OTHER_BODY')
    assert(!other.includes('发送前已排队') && other.endsWith('\nOTHER_BODY'))
    const fresh = tasks.annotate('new-settled-1', source('child-one'), 'NEW_BODY')
    assert(!fresh.includes('发送前已排队') && fresh.endsWith('\nNEW_BODY'))
    const stable = await readTasks(h.owner)
    assert.equal(stable.annotate('old-settled-1', source('child-one'), 'OLD_SETTLED_BODY'), tasks.annotate('old-settled-1', source('child-one'), 'OLD_SETTLED_BODY'))
    const projected = projectChatRequest({ messages: [
      { role: 'user', id: 'old-settled-1', source: source('child-one'), content: [{ type: 'text', text: 'OLD_SETTLED_BODY' }] },
      { role: 'user', id: 'new-settled-1', source: source('child-one'), content: [{ type: 'text', text: 'NEW_BODY' }] },
    ] }, { tasks: stable, sessionRole: 'ordinary', route: 'unified', delegation: true, continuation: true })
    const oldProjected = projected.history.messages.find(m => m.role === 'user' && m.text.endsWith('OLD_SETTLED_BODY'))
    const newProjected = projected.history.messages.find(m => m.role === 'user' && m.text.endsWith('NEW_BODY'))
    assert(oldProjected?.text.includes('"发送前已排队":true') && oldProjected?.text.includes('"消息ID":"old-settled-1"'))
    assert(newProjected && !newProjected.text.includes('发送前已排队'))
    assert.equal(access.acceptedText(), '已送达 · ' + natural + ' · 评审 · msg-send-001', 'acceptance summary never substitutes the old result')

    h.setSendMessageId('msg-send-explicit')
    const explicitReply = await access.invoke('dsh_send_message', { agent: explicit, message: '继续维护文档' }, signal, 'send-explicit')
    assert.equal(explicitReply.success, true, JSON.stringify(explicitReply))
    assert.equal(h.sendCalls.length, 2)
    assert.deepEqual(h.sendCalls[1].args, { agent: explicit, message: '继续维护文档' })
    assert.match(access.acceptedText(), /msg-send-explicit/)
  } finally { await h.dispose() }
})

await test('continuation send: approval rejection, post-approval change, host failure and missing messageId never report delivery', async () => {
  const name = 'dsh-444444444444'
  {
    const h = await makeHost({ continuation: true, approval: 'ask', outcome: 'rejected' })
    try {
      const access = h.gateway.begin('parent', h.ownsTurn)
      addContinuationTask(h, name, 'child-four', '复核')
      const rejected = await access.invoke('dsh_send_message', { agent: name, message: '继续' }, signal, 'exec-reject')
      assert.equal(rejected.success, false)
      assert.match(rejected.errorMessage, /rejected/)
      assert.equal(h.approvalRequests.length, 1)
      assert.equal(h.approvalRequests[0].toolName, 'send_message')
      assert.equal(h.approvalRequests[0].callId, 'codex-send:exec-reject')
      assert.equal(h.sendCalls.length, 0)
      assert.equal(access.acceptedText(), undefined)
      h.setApproval({ result: 'allowed-once' })
      const allowed = await access.invoke('dsh_send_message', { agent: name, message: '继续' }, signal, 'exec-allowed')
      assert.equal(allowed.success, true, JSON.stringify(allowed))
      assert.equal(h.approvalRequests.length, 2)
      assert.equal(h.sendCalls.length, 1)
      assert.match(access.acceptedText(), /^已送达 · /)
    } finally { await h.dispose() }
  }
  {
    const h = await makeHost({ continuation: true, approval: 'ask', outcome: 'allowed-once' })
    try {
      const access = h.gateway.begin('parent', h.ownsTurn)
      addContinuationTask(h, name, 'child-four', '复核')
      h.setApproval({ hook: async () => { h.setTurn(8); return 'allowed-once' } })
      const changed = await access.invoke('dsh_send_message', { agent: name, message: '继续' }, signal, 'exec-turn-changed')
      assert.equal(changed.success, false)
      assert.equal(h.sendCalls.length, 0, 'post-approval turn change never reaches host send_message')
      assert.equal(access.acceptedText(), undefined)
    } finally { await h.dispose() }
  }
  for (const [label, setup] of Object.entries({
    hostFailure: async h => { h.setHostSendFailure(true) },
    missingMessageId: async h => { h.setSendMessageId('') },
  })) {
    const h = await makeHost({ continuation: true })
    try {
      const access = h.gateway.begin('parent', h.ownsTurn)
      addContinuationTask(h, name, 'child-four', '复核')
      await setup(h)
      const reply = await access.invoke('dsh_send_message', { agent: name, message: '继续' }, signal, 'exec-' + label)
      assert.equal(reply.success, false, label)
      assert.equal(access.acceptedText(), undefined, label)
      if (label === 'hostFailure') assert.match(reply.errorMessage, /SEND_HOST_FAILED|未送达/)
      else assert.match(reply.errorMessage, /messageId|未确认/)
    } finally { await h.dispose() }
  }
})

await test('continuation respects host archive marks: hidden, refused with restore hint, rechecked after approval, usable after restore', async () => {
  const h = await makeHost({ continuation: true, approval: 'ask', outcome: 'allowed-once' })
  try {
    const access = h.gateway.begin('parent', h.ownsTurn)
    const archivedName = 'dsh-aaaaaaaaaaaa', liveName = 'dsh-bbbbbbbbbbbb'
    addContinuationTask(h, archivedName, 'child-archived', '评审')
    addContinuationTask(h, liveName, 'child-live', '文档')
    h.setHostAgents([
      { name: archivedName, status: 'inactive', description: '评审' },
      { name: liveName, status: 'inactive', description: '文档' },
    ])
    h.setArchivedSessionIds(['child-archived'])
    const listed = await access.invoke('dsh_list_agents', {}, signal, 'list-with-archived')
    assert.equal(listed.success, true, JSON.stringify(listed))
    const text = listed.contentItems[0].text
    assert(!text.includes(archivedName) && text.includes('- ' + liveName + ' [inactive] — 文档') && /已归档/.test(text))
    const approvalsBeforeSend = h.approvalRequests.length
    const refused = await access.invoke('dsh_send_message', { agent: archivedName, message: '继续' }, signal, 'send-archived')
    assert.equal(refused.success, false)
    assert.match(refused.errorMessage, /已归档/); assert.match(refused.errorMessage, /恢复/)
    assert.equal(h.approvalRequests.length, approvalsBeforeSend, 'already archived target is refused before approval')
    assert.equal(h.sendCalls.length, 0); assert.equal(access.acceptedText(), undefined)

    h.setArchivedSessionIds([])
    h.setApproval({ hook: async () => { h.setArchivedSessionIds(['child-live']); return 'allowed-once' } })
    const raced = await access.invoke('dsh_send_message', { agent: liveName, message: '继续' }, signal, 'send-archived-after-approval')
    assert.equal(raced.success, false)
    assert.match(raced.errorMessage, /已归档/); assert.match(raced.errorMessage, /恢复/)
    assert.equal(h.approvalRequests.length, approvalsBeforeSend + 1, 'archive mark is checked again after approval')
    assert.equal(h.sendCalls.length, 0, 'post-approval archive never reaches host send_message')
    assert.equal(access.acceptedText(), undefined)

    h.setArchivedSessionIds([])
    h.setApproval({ outcome: 'allowed-once', hook: null })
    const sent = await access.invoke('dsh_send_message', { agent: liveName, message: '继续' }, signal, 'send-restored')
    assert.equal(sent.success, true, JSON.stringify(sent))
    assert.equal(h.sendCalls.length, 1); assert.equal(h.sendCalls[0].args.agent, liveName)
    const restored = await access.invoke('dsh_list_agents', {}, signal, 'list-restored')
    assert.equal(restored.success, true)
    const restoredText = restored.contentItems[0].text
    assert(restoredText.includes(archivedName) && restoredText.includes(liveName) && !/已归档/.test(restoredText), 'restored children are continuable again')
  } finally { await h.dispose() }
})

if (failed) { console.error(failed + ' dispatch checks FAILED'); process.exitCode = 1 }
