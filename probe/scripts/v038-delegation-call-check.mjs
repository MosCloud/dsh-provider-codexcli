/** v0.3.8 S1: OpenAI main-session delegation capability, callbacks and dispatch. No CLI/model/host. */
import assert from 'node:assert/strict'
import { projectChatRequest, DELEGATION_ROUTE_CAPABILITIES, DELEGATION_BASE_ROUTE_CAPABILITIES } from '../../lib/request-projection.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { DELEGATION_TOOLS, DELEGATION_BASE_TOOLS, DELEGATION_CONTINUATION_TOOLS } from '../../lib/delegation-call.js'
import { directTaskName, DIRECT_TASK_NAME, readTasks } from '../../lib/delegation-task.js'

const pass = name => console.log('PASS s1-delegation: ' + name)
let failed = 0
async function test(name, run) {
  try { await run(); pass(name) }
  catch (error) { ++failed; console.error('FAIL s1-delegation:', name, error.stack || error.message) }
}
const request = { messages: [{ role: 'user', content: [{ type: 'text', text: 'TASK' }] }] }
const tick = () => new Promise(resolve => setTimeout(resolve, 5))

// 1. Stable capability and declared tools: eligible ordinary main session only.
await test('stable capability distinguishes new, list, send and fallback tools', async () => {
  assert.deepEqual(DELEGATION_TOOLS.map(tool => tool.name), ['dsh_delegate', 'dsh_list_subagent_models', 'dsh_list_agents', 'dsh_send_message'])
  assert.deepEqual(DELEGATION_BASE_TOOLS.map(tool => tool.name), ['dsh_delegate', 'dsh_list_subagent_models'])
  assert.deepEqual(DELEGATION_CONTINUATION_TOOLS.map(tool => tool.name), ['dsh_list_agents', 'dsh_send_message'])
  assert(DELEGATION_ROUTE_CAPABILITIES.length < 1900, 'stable prefix stays concise')
  assert(DELEGATION_BASE_ROUTE_CAPABILITIES.includes('Acceptance means dispatched, not finished'))
  assert(DELEGATION_ROUTE_CAPABILITIES.includes('Acceptance means dispatched, not finished'))
  assert(DELEGATION_ROUTE_CAPABILITIES.includes('when the user names another model for the work'))
  assert(DELEGATION_ROUTE_CAPABILITIES.includes('base the final reply only on that task’s delivered content and settlement'))
  for (const phrase of ['never substitute a Codex-native subagent', 'messageId confirms delivery only', 'queued before the send', 'ask briefly using task names and labels']) {
    assert(DELEGATION_ROUTE_CAPABILITIES.includes(phrase), phrase)
  }
  const ordinary = projectChatRequest(request, { route: 'unified', sessionRole: 'ordinary' })
  assert(!ordinary.history.baseInstructions.includes('dsh_delegate'), 'ineligible session must not advertise delegation')
  for (const [label, context] of Object.entries({
    continuation: { route: 'unified', sessionRole: 'ordinary', delegation: true, continuation: true },
    fallback: { route: 'unified', sessionRole: 'ordinary', delegation: true, continuation: false },
    defaultFull: { route: 'unified', sessionRole: 'ordinary', delegation: true },
    subagent: { route: 'unified', sessionRole: 'subagent', delegation: true, continuation: true },
    agent: { route: 'agent', sessionRole: 'ordinary', delegation: true, continuation: true },
  })) {
    const base = projectChatRequest(request, context).history.baseInstructions
    if (label === 'continuation' || label === 'defaultFull') {
      assert(base.endsWith(DELEGATION_ROUTE_CAPABILITIES))
      for (const name of DELEGATION_TOOLS.map(tool => tool.name)) assert(base.includes('`' + name + '`'))
    } else if (label === 'fallback') {
      assert(base.endsWith(DELEGATION_BASE_ROUTE_CAPABILITIES))
      assert(!base.includes('`dsh_list_agents`') && !base.includes('`dsh_send_message`'))
    } else {
      assert(!base.includes('dsh_delegate'), label + ' must keep ordinary capabilities')
      assert(!base.includes('dsh_list_subagent_models'), label + ' must keep ordinary capabilities')
      assert(!base.includes('dsh_list_agents') && !base.includes('dsh_send_message'), label + ' must not advertise continuation')
    }
  }
})

// 2. Command attribution remains strict; only the reserved direct-task format
// may be linked from a real continuable catalog row without a command event.
await test('task attribution: command provenance, direct format, sender and settlement', async () => {
  const id = 'cmd-abcdef01-1'
  const run = { type: 'command/run', data: { name: 'delegate', commandId: id, source: { kind: 'user' } } }
  const cat = (name = id, label = '复核') => ({ type: 'subagent/catalog', data: { version: 3, mode: 'continuable', name, childId: 'c-' + name, label } })
  const end = { type: 'command/done', data: { commandId: id, kind: 'error' } }
  const notice = (name = id, kind = 'subagent-settled', stopReason = 'completed') => ({
    type: 'user/message',
    data: { id: 'msg', role: 'user', source: { kind, senderSessionId: 'c-' + name, ...(kind === 'subagent-settled' ? { stopReason } : {}) }, content: [{ type: 'text', text: 'DELIVERY' }] },
  })
  const annotated = async (events, sent, source, expected = true) => {
    const session = { inheritedEventCount: 0, async readEvents(start) { return events.map((e, seq) => ({ ...e, seq })).slice(start) } }
    const result = (await readTasks(session)).annotate('msg', source, 'DELIVERY')
    assert.equal(result.includes('复核'), expected, JSON.stringify(events.map(e => e.type)))
    return result
  }
  const direct = directTaskName()
  assert(DIRECT_TASK_NAME.test(direct) && direct.length <= 32)
  assert.equal(await annotated([run, cat(), end, notice()], 'msg', notice().data.source).then(x => x.includes('completed') && x.includes(id)), true)
  const directEvents = [cat(direct), notice(direct)]
  const directSource = notice(direct).data.source
  const directText = (await readTasks({ inheritedEventCount: 0, readEvents: async start => directEvents.map((e, seq) => ({ ...e, seq })).slice(start) })).annotate('msg', directSource, 'DELIVERY')
  assert(directText.includes(direct) && directText.includes('复核') && directText.includes('completed'))
  const progress = notice(direct, 'agent-message')
  const progressText = (await readTasks({ inheritedEventCount: 0, readEvents: async start => [directEvents[0], progress].map((e, seq) => ({ ...e, seq })).slice(start) })).annotate('msg', progress.data.source, 'DELIVERY')
  assert(progressText.includes('agent-message') && !progressText.includes('completed'))
  await annotated([run, end, cat(), notice()], 'msg', notice().data.source, false) // late catalog after rejected command
  const premature = [cat(), run, notice()]
  const prematureText = (await readTasks({ inheritedEventCount: 0, readEvents: async start => premature.map((e, seq) => ({ ...e, seq })).slice(start) })).annotate('msg', notice().data.source, 'DELIVERY')
  assert(!prematureText.includes('复核'), 'premature catalog before command is not attributed')
  const unrelated = [cat('translator'), notice('translator')]
  const unrelatedText = (await readTasks({ inheritedEventCount: 0, readEvents: async start => unrelated.map((e, seq) => ({ ...e, seq })).slice(start) })).annotate('msg', notice('translator').data.source, 'DELIVERY')
  assert(!unrelatedText.includes('复核'), 'ordinary native subagent is not attributed')
  await annotated([directEvents[0], directEvents[1]], 'msg', { ...directSource, senderSessionId: 'foreign' }, false)
  await annotated([directEvents[0], directEvents[1]], 'msg', { ...directSource, stopReason: 'error' }, false)
  const duplicate = [directEvents[0], { ...directEvents[0], data: { ...directEvents[0].data, label: '另一个' } }, directEvents[1]]
  const duplicateText = (await readTasks({ inheritedEventCount: 0, readEvents: async start => duplicate.map((e, seq) => ({ ...e, seq })).slice(start) })).annotate('msg', directSource, 'DELIVERY')
  assert(!duplicateText.includes('复核'), 'duplicate catalog names invalidate attribution')
})

// 3. Adapter fixture: fake AppServer, fake dynamic-tool access. No CLI or host.
const MODEL = 'gpt-6.3-astra'
function makeServer() {
  const server = {
    running: true, listeners: new Set(), reverse: new Set(), requests: [], turnWaiters: [], active: null, threads: 0, turns: 0,
    onNotification(fn) { this.listeners.add(fn); return () => { this.listeners.delete(fn) } },
    onReverseRequest(fn) { this.reverse.add(fn); return () => { this.reverse.delete(fn) } },
    emit(method, params) { for (const fn of [...this.listeners]) fn(method, params) },
    nextTurn() { return new Promise(resolve => this.turnWaiters.push(resolve)) },
    async request(method, p) {
      this.requests.push({ method, p })
      if (method === 'thread/start') return { thread: { id: 'thread-' + (++this.threads) } }
      if (method === 'thread/resume') return { thread: { id: p.threadId } }
      if (method === 'turn/start') {
        const active = { threadId: p.threadId, turnId: 'turn-' + (++this.turns) }
        this.active = active
        for (const resolve of this.turnWaiters.splice(0)) resolve(active)
        return { turn: { id: active.turnId, status: 'inProgress', items: [] } }
      }
      if (method === 'turn/interrupt' || method === 'thread/name/set') return {}
      throw new Error('unexpected fake RPC ' + method)
    },
    completeTurn(active, answer = 'RESULT', status = 'completed') {
      if (status === 'completed') {
        this.emit('item/completed', { threadId: active.threadId, turnId: active.turnId, item: { type: 'agentMessage', id: 'm', text: answer, phase: 'final_answer' } })
      }
      this.emit('turn/completed', { threadId: active.threadId, turnId: active.turnId, turn: { id: active.turnId, status, items: [] } })
      this.active = null
    },
    async reverseRequest(method, params) {
      for (const handler of [...this.reverse]) {
        const result = await handler(method, params)
        if (result !== undefined) return result
      }
      return { success: false, errorMessage: 'dynamic tool calls are unsupported by dsh-provider-codexcli' }
    },
  }
  return server
}

function adapterFixture({ role = 'ordinary', builtin = true, mode = 'chat', provider = 'codex-cli', startTurn = 7, continuation = true } = {}) {
  let server = makeServer()
  const rows = [{ id: MODEL, name: 'GPT-6.3-Astra', efforts: ['low', 'high'], defaultEffort: 'low' }]
  const catalog = {
    current: () => rows.map(row => ({ info: { id: row.id, name: row.name } })),
    snapshot: () => ({ status: 'ready', complete: true, fresh: true, visibleRows: rows, snapshotGeneration: 1, sourceEpoch: 0, instanceId: 'fixture' }),
    resolve: (id, model) => model === MODEL ? { provider: id, id: model, name: 'Astra', inputModalities: ['text'], reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' } } : undefined,
    ensureFilled: async () => false, refresh: async () => {},
  }
  const dshSession = { header: { origin: role }, isOwnSeq: () => true, readEvents: async () => [] }
  let turn = startTurn, enabled = true, valid = true, receivedOwnsTurn
  let delegateSucceeds = true, sendSucceeds = true, acceptedSummary
  const invokeCalls = [], turnChecks = []
  const acceptedText = '已受理 · HuoShan · DeepSeek V4.1 Flash · Auto · dsh-abcdef123456 · 复核当前分支'
  const sendReceipt = '已送达 · dsh-abcdef123456 · 评审 · msg-send-123'
  const access = {
    tools: continuation ? DELEGATION_TOOLS : DELEGATION_BASE_TOOLS,
    continuation,
    acceptedText: () => acceptedSummary,
    verify() {
      const owned = receivedOwnsTurn === undefined ? undefined : receivedOwnsTurn()
      turnChecks.push(owned)
      return valid && owned !== false
    },
    async invoke(tool, args, signal, callId) {
      invokeCalls.push({ tool, args, signal, callId })
      if (tool === 'dsh_delegate') {
        if (!delegateSucceeds) return { success: false, errorMessage: 'delegation refused' }
        acceptedSummary = acceptedText
      } else if (tool === 'dsh_send_message') {
        if (!sendSucceeds) return { success: false, errorMessage: 'delivery refused' }
        acceptedSummary = sendReceipt
        return { success: true, contentItems: [{ type: 'inputText', text: sendReceipt + '。当前状态：已送达，新的处理结果尚未确认。' }] }
      } else if (tool === 'dsh_list_agents') {
        return { success: true, contentItems: [{ type: 'inputText', text: '当前主会话可直接继续协作的子 Agent：\n- dsh-abcdef123456 [inactive] — 评审' }] }
      }
      return { success: true, contentItems: [{ type: 'inputText', text: 'ACCEPTED ' + callId }] }
    },
  }
  let delegationLookups = 0
  const runtime = {
    cwd: () => '/tmp', idleRecycleMs: () => 600000, maxThreads: () => 8, enabledModels: () => [],
    sessionRole: () => role, sessionIdentity: () => dshSession,
    sessionSurface: () => ({ mode: 'workspace-write', cwd: '/tmp' }), sessionTurn: () => turn,
    delegation: (sessionId, ownsTurn) => { delegationLookups++; receivedOwnsTurn = ownsTurn; return enabled ? access : undefined },
    ensureServer: async () => server, serverStopNotice: () => undefined,
  }
  const adapter = new CodexChatAdapter({ provider, mode, displayName: 'OpenAI (Codex CLI)', serviceTier: 'default', builtin }, () => server, catalog, runtime, 2000, { warn() {} })
  const start = async (messages, extra = {}) => {
    const activePromise = server.nextTurn()
    const chunks = []
    let error
    const started = (async () => {
      try {
        for await (const chunk of adapter.stream({
          provider, sessionId: 's', model: MODEL, reasoningEffort: 'low', ...extra,
          messages: messages.map(m => m.role === 'assistant'
            ? { role: 'assistant', content: [{ type: 'text', text: m.text }] }
            : { role: 'user', content: [{ type: 'text', text: m.text }], ...(m.source === undefined ? {} : { source: m.source, id: m.id }) }),
        })) chunks.push(chunk)
      } catch (e) { error = e }
    })()
    const active = await activePromise
    await tick()
    return {
      active, chunks, get error() { return error }, get ownsTurn() { return receivedOwnsTurn },
      finish: async (answer = 'RESULT', status = 'completed') => { server.completeTurn(active, answer, status); await started; return { chunks, error } },
    }
  }
  return {
    get server() { return server }, adapter, start, invokeCalls, turnChecks,
    setServer: next => { server = next },
    setTurn: value => { turn = value }, setEnabled: value => { enabled = value }, setValid: value => { valid = value },
    setDelegateSucceeds: value => { delegateSucceeds = value }, setSendSucceeds: value => { sendSucceeds = value },
    acceptedSummary: () => acceptedSummary, sendReceipt,
    get lookups() { return delegationLookups }, get ownsTurn() { return receivedOwnsTurn },
  }
}
const reverseCall = (active, overrides = {}) => ({
  threadId: active.threadId, turnId: active.turnId, callId: 'exec-call-1', namespace: null,
  tool: 'dsh_delegate', arguments: { task: 'x' }, supportedResultFormat: 'structuredContent', ...overrides,
})

// 4. Declaration only for eligible requests, with the same stable capability.
await test('adapter declares all four tools for eligible ordinary root sessions', async () => {
  const f = adapterFixture()
  const run = await f.start([{ role: 'user', text: 'hello' }])
  const started = f.server.requests.filter(r => r.method === 'thread/start')
  assert.equal(started.length, 1)
  assert.deepEqual(started[0].p.dynamicTools, DELEGATION_TOOLS)
  assert(started[0].p.baseInstructions.endsWith(DELEGATION_ROUTE_CAPABILITIES))
  const done = await run.finish('DONE')
  assert.ifError(done.error)
  assert.equal(done.chunks.filter(c => c.type === 'text-delta').map(c => c.text).join(''), 'DONE')
  assert.equal(f.server.requests.filter(r => r.method === 'turn/start').length, 1)
})

await test('missing continuation host tools keep the base two-tool declaration and prefix', async () => {
  const f = adapterFixture({ continuation: false })
  const run = await f.start([{ role: 'user', text: 'BASE_ONLY' }])
  const started = f.server.requests.filter(r => r.method === 'thread/start')
  assert.deepEqual(started[0].p.dynamicTools, DELEGATION_BASE_TOOLS)
  assert(started[0].p.baseInstructions.endsWith(DELEGATION_BASE_ROUTE_CAPABILITIES))
  const refused = await f.server.reverseRequest('item/tool/call', reverseCall(run.active, {
    callId: 'exec-undeclared-list', tool: 'dsh_list_agents', arguments: {},
  }))
  assert.equal(refused.success, false)
  assert.equal(f.invokeCalls.length, 0, 'an undeclared continuation tool is never invoked')
  await run.finish('BASE_DONE')
})

await test('no tools for subagent, side, rewind, custom route, agent mode, auxiliary or sessionless', async () => {
  const cases = [
    ['subagent', { role: 'subagent' }],
    ['side', { role: 'side' }],
    ['rewind', { role: 'rewind' }],
    ['custom', { builtin: false }],
    ['agent-mode', { role: 'subagent', builtin: false, mode: 'agent' }],
    ['auxiliary', { extra: { purpose: 'title' } }],
    ['sessionless', { extra: { sessionId: undefined } }],
    ['no-access', { enabled: false }],
  ]
  for (const [label, cfg] of cases) {
    const f = adapterFixture(cfg)
    if (cfg.enabled === false) f.setEnabled(false)
    const run = await f.start([{ role: 'user', text: 'hello' }], cfg.extra ?? {})
    const started = f.server.requests.filter(r => r.method === 'thread/start')
    assert(started.length >= 1, label + ' must start a thread')
    for (const s of started) {
      assert.equal(s.p.dynamicTools, undefined, label + ' declared tools')
      assert(!s.p.baseInstructions?.includes('dsh_delegate'), label + ' capability')
      assert(!s.p.baseInstructions?.includes('dsh_list_subagent_models'), label + ' capability')
      assert(!s.p.baseInstructions?.includes('dsh_list_agents') && !s.p.baseInstructions?.includes('dsh_send_message'), label + ' continuation capability')
    }
    await run.finish('DONE')
    assert.equal(f.invokeCalls.length, 0, label + ' invoked delegation')
  }
})

// 5. Prefix digest changes on eligibility -> new thread with the old Q&A; then
// reuse the new thread and never pass dynamicTools to thread/resume.
await test('eligibility change rebuilds once with history, then reuses the declared thread', async () => {
  const f = adapterFixture()
  f.setEnabled(false)
  const first = await f.start([{ role: 'user', text: 'OLD_Q' }])
  await first.finish('OLD_A')
  assert.equal(f.server.requests.filter(r => r.method === 'thread/start')[0].p.dynamicTools, undefined)
  f.setEnabled(true)
  const second = await f.start([{ role: 'user', text: 'OLD_Q' }, { role: 'assistant', text: 'OLD_A' }, { role: 'user', text: 'NEW_Q' }])
  const starts = f.server.requests.filter(r => r.method === 'thread/start')
  assert.equal(starts.length, 2, 'changed capability prefix starts a new thread')
  assert.deepEqual(starts[1].p.dynamicTools, DELEGATION_TOOLS)
  assert(starts[1].p.baseInstructions.endsWith(DELEGATION_ROUTE_CAPABILITIES))
  const secondTurn = f.server.requests.filter(r => r.method === 'turn/start').at(-1)
  assert.equal(secondTurn.p.threadId, 'thread-2')
  const input = JSON.stringify(secondTurn.p.input)
  assert(input.includes('OLD_Q') && input.includes('OLD_A') && input.includes('NEW_Q'))
  const reply = await f.server.reverseRequest('item/tool/call', reverseCall(second.active))
  assert.equal(reply.success, true, JSON.stringify(reply))
  assert.equal(f.invokeCalls.length, 1)
  await second.finish('NEW_A')
  const third = await f.start([{ role: 'user', text: 'OLD_Q' }, { role: 'assistant', text: 'OLD_A' }, { role: 'user', text: 'NEW_Q' }, { role: 'assistant', text: 'NEW_A' }, { role: 'user', text: 'THIRD_Q' }])
  assert.equal(f.server.requests.filter(r => r.method === 'thread/start').length, 2, 'no repeat rebuild')
  const resumes = f.server.requests.filter(r => r.method === 'thread/resume')
  assert(resumes.every(r => !Object.hasOwn(r.p, 'dynamicTools')), 'thread/resume never declares tools')
  assert.equal(f.server.requests.filter(r => r.method === 'turn/start').at(-1).p.threadId, 'thread-2')
  assert.equal(third.active.threadId, 'thread-2')
  const thirdReply = await f.server.reverseRequest('item/tool/call', reverseCall(third.active, { callId: 'exec-call-third' }))
  assert.equal(thirdReply.success, true)
  assert.equal(f.invokeCalls.length, 2)
  await third.finish('THIRD_A')
})

// 6. Exact connection/thread/turn/internal-callId/agent association and expiry.
await test('reverse item/tool/call accepts once per internal callId and rejects stale/foreign calls', async () => {
  const f = adapterFixture()
  const run = await f.start([{ role: 'user', text: 'DISPATCH' }])
  const { active } = run
  assert.equal(f.server.reverse.size, 1)
  const first = await f.server.reverseRequest('item/tool/call', reverseCall(active))
  assert.equal(first.success, true, JSON.stringify(first))
  assert.equal(f.invokeCalls.length, 1)
  assert.equal(f.invokeCalls[0].callId, 'exec-call-1')
  assert.equal(f.invokeCalls[0].tool, 'dsh_delegate')
  assert.deepEqual(f.invokeCalls[0].args, { task: 'x' })
  assert.equal(f.invokeCalls[0].signal.aborted, false)
  const duplicate = await f.server.reverseRequest('item/tool/call', reverseCall(active, { arguments: { task: 'changed' } }))
  assert.equal(duplicate.success, false)
  assert.match(duplicate.errorMessage, /重复/)
  assert.equal(f.invokeCalls.length, 1, 'duplicate internal callId never invokes again')
  const second = await f.server.reverseRequest('item/tool/call', reverseCall(active, { callId: 'exec-call-2', arguments: { task: 'y' } }))
  assert.equal(second.success, true)
  assert.equal(f.invokeCalls.length, 2, 'different callId in the same turn is a separate task')
  const wrongTurn = await f.server.reverseRequest('item/tool/call', reverseCall(active, { callId: 'exec-call-3', turnId: 'turn-other' }))
  assert.equal(wrongTurn.success, false)
  assert.equal(f.invokeCalls.length, 2)
  for (const [label, override] of Object.entries({
    thread: { threadId: 'thread-other' }, tool: { tool: 'dsh_unknown' }, namespace: { namespace: 'ns' }, noId: { callId: '' },
  })) {
    const refused = await f.server.reverseRequest('item/tool/call', reverseCall(active, { ...override, callId: override.callId ?? 'exec-call-x' }))
    assert.equal(refused.success, false, label)
    assert.equal(f.invokeCalls.length, 2, label + ' must not invoke')
  }
  f.setValid(false)
  const invalid = await f.server.reverseRequest('item/tool/call', reverseCall(active, { callId: 'exec-call-4' }))
  assert.equal(invalid.success, false)
  assert.equal(f.invokeCalls.length, 2)
  f.setValid(true)
  f.setTurn(8) // DSH moved to another turn while the old Codex turn is still open
  assert.equal(run.ownsTurn(), false)
  const oldDshTurn = await f.server.reverseRequest('item/tool/call', reverseCall(active, { callId: 'exec-call-5' }))
  assert.equal(oldDshTurn.success, false)
  assert.equal(f.invokeCalls.length, 2, 'old DSH turn never invokes after the host advanced')
  f.setTurn(7)
  const done = await run.finish('FINAL')
  assert.ifError(done.error)
  assert.equal(f.invokeCalls.at(-1).signal.aborted, true, 'closing the turn expires pending call scope')
  const expired = await f.server.reverseRequest('item/tool/call', reverseCall(active, { callId: 'exec-call-6' }))
  assert.equal(expired.success, false)
  assert.equal(f.invokeCalls.length, 2, 'late callback after terminal never invokes')
})

await test('continuation reverse calls share scope checks and return only a delivery receipt', async () => {
  const f = adapterFixture()
  const run = await f.start([{ role: 'user', text: 'CONTINUE_EXISTING' }])
  const listed = await f.server.reverseRequest('item/tool/call', reverseCall(run.active, {
    callId: 'exec-list-agents', tool: 'dsh_list_agents', arguments: {},
  }))
  assert.equal(listed.success, true, JSON.stringify(listed))
  assert.equal(f.invokeCalls.at(-1).tool, 'dsh_list_agents')
  assert.deepEqual(f.invokeCalls.at(-1).args, {})
  assert.equal(f.acceptedSummary(), undefined, 'querying agents is not delivery')
  const sent = await f.server.reverseRequest('item/tool/call', reverseCall(run.active, {
    callId: 'exec-send-existing', tool: 'dsh_send_message', arguments: { agent: 'dsh-abcdef123456', message: '再看取消操作' },
  }))
  assert.equal(sent.success, true, JSON.stringify(sent))
  assert.equal(f.invokeCalls.at(-1).tool, 'dsh_send_message')
  assert.deepEqual(f.invokeCalls.at(-1).args, { agent: 'dsh-abcdef123456', message: '再看取消操作' })
  assert.equal(f.acceptedSummary(), f.sendReceipt)
  assert(!f.acceptedSummary().includes('完成') && !f.acceptedSummary().includes('已处理'))
  const body = '已送达，等待该任务回传新结果'
  const done = await run.finish(body)
  assert.ifError(done.error)
  const delta = done.chunks.filter(c => c.type === 'text-delta').map(c => c.text).join('')
  assert.equal(delta, body, 'meaningful model text is preserved')
})

await test('same identifiers on a new connection: only the live connection reaches the adapter scope', async () => {
  const f = adapterFixture()
  const first = await f.start([{ role: 'user', text: 'OLD_CONNECTION' }])
  const oldServer = f.server
  const oldActive = first.active
  await first.finish('OLD_ANSWER')
  assert.equal(f.invokeCalls.length, 0)
  // The same adapter opens its next turn on a new connection whose fresh
  // thread/turn ids happen to equal the old connection's ids.
  const newServer = makeServer()
  f.setServer(newServer)
  const second = await f.start([
    { role: 'user', text: 'OLD_CONNECTION' }, { role: 'assistant', text: 'OLD_ANSWER' }, { role: 'user', text: 'NEW_CONNECTION' },
  ])
  assert.equal(second.active.threadId, oldActive.threadId)
  assert.equal(second.active.turnId, oldActive.turnId)
  assert.equal(f.server, newServer)
  // The old connection still has this adapter's handler from its finished
  // turn. It must not reach the active scope on the new connection merely
  // because the identifiers coincide.
  const viaOld = await oldServer.reverseRequest('item/tool/call', reverseCall(second.active, { callId: 'via-old-connection' }))
  assert.equal(viaOld.success, false)
  assert.match(viaOld.errorMessage, /unsupported by dsh-provider-codexcli/)
  assert.equal(f.invokeCalls.length, 0)
  const viaNew = await newServer.reverseRequest('item/tool/call', reverseCall(second.active, { callId: 'via-new-connection' }))
  assert.equal(viaNew.success, true, JSON.stringify(viaNew))
  assert.equal(f.invokeCalls.length, 1)
  assert.equal(f.invokeCalls[0].callId, 'via-new-connection')
  const againOld = await oldServer.reverseRequest('item/tool/call', reverseCall(second.active, { callId: 'via-old-again' }))
  assert.equal(againOld.success, false)
  assert.equal(f.invokeCalls.length, 1)
  await second.finish('NEW_ANSWER')
})

// 7. A normal empty final_answer after an actually accepted dsh_delegate uses
// the real short acceptance summary for the intermediate step. Everything
// else keeps its existing empty/failure/abort semantics.
await test('accepted dsh_delegate + normal empty final uses real acceptance summary', async () => {
  const f = adapterFixture()
  const run = await f.start([{ role: 'user', text: 'DISPATCH_EMPTY_FINAL' }])
  const reply = await f.server.reverseRequest('item/tool/call', reverseCall(run.active, { callId: 'exec-accepted-empty' }))
  assert.equal(reply.success, true, JSON.stringify(reply))
  assert.equal(f.acceptedSummary(), '已受理 · HuoShan · DeepSeek V4.1 Flash · Auto · dsh-abcdef123456 · 复核当前分支')
  const done = await run.finish('')
  assert.ifError(done.error)
  const delta = done.chunks.filter(c => c.type === 'text-delta').map(c => c.text).join('')
  assert.equal(delta, f.acceptedSummary(), 'fallback is the real structured acceptance summary, not parsed tool text')
  assert.equal(done.chunks.filter(c => c.type === 'finish').length, 1)
  assert.equal(done.chunks.find(c => c.type === 'finish').reason.kind, 'stop')
  assert(!delta.includes('尚未完成') && !delta.includes('等待') && !delta.includes('不要'), 'user-facing receipt only, no unfinished claim or model instruction')
})

await test('accepted dsh_delegate + whitespace-only final is treated as empty', async () => {
  for (const whitespace of ['   ', '\n\t  \n', '\u3000']) {
    const f = adapterFixture()
    const run = await f.start([{ role: 'user', text: 'DISPATCH_WHITESPACE_FINAL' }])
    const reply = await f.server.reverseRequest('item/tool/call', reverseCall(run.active, { callId: 'exec-accepted-whitespace' }))
    assert.equal(reply.success, true, JSON.stringify(reply))
    const done = await run.finish(whitespace)
    assert.ifError(done.error)
    const delta = done.chunks.filter(c => c.type === 'text-delta').map(c => c.text).join('')
    assert.equal(delta, f.acceptedSummary(), 'whitespace-only accepted completion falls back to receipt')
  }
})

await test('accepted dsh_delegate preserves existing final text', async () => {
  const f = adapterFixture()
  const run = await f.start([{ role: 'user', text: 'DISPATCH_WITH_BODY' }])
  const reply = await f.server.reverseRequest('item/tool/call', reverseCall(run.active, { callId: 'exec-accepted-body' }))
  assert.equal(reply.success, true, JSON.stringify(reply))
  const original = '  MODEL_FINAL_BODY\n第二行  '
  const done = await run.finish(original)
  assert.ifError(done.error)
  const delta = done.chunks.filter(c => c.type === 'text-delta').map(c => c.text).join('')
  assert.equal(delta, original, 'meaningful original text, including surrounding whitespace, is preserved')
  assert(!delta.includes('已受理'))
})

await test('accepted send_message + empty/whitespace final uses only the delivery receipt', async () => {
  for (const whitespace of ['', ' \n\t ', '\u3000']) {
    const f = adapterFixture()
    const run = await f.start([{ role: 'user', text: 'SEND_THEN_EMPTY' }])
    const reply = await f.server.reverseRequest('item/tool/call', reverseCall(run.active, {
      callId: 'exec-send-empty', tool: 'dsh_send_message', arguments: { agent: 'dsh-abcdef123456', message: '继续检查' },
    }))
    assert.equal(reply.success, true, JSON.stringify(reply))
    assert.equal(f.acceptedSummary(), f.sendReceipt)
    const done = await run.finish(whitespace)
    assert.ifError(done.error)
    const delta = done.chunks.filter(c => c.type === 'text-delta').map(c => c.text).join('')
    assert.equal(delta, f.sendReceipt, 'fallback is the confirmed delivery receipt only')
    assert.equal(done.chunks.filter(c => c.type === 'finish').length, 1)
    assert.equal(done.chunks.find(c => c.type === 'finish').reason.kind, 'stop')
    assert(!delta.includes('完成') && !delta.includes('已处理') && !delta.includes('已受理'))
  }
})

await test('ordinary empty, query-only, refused delegate and failed/interrupted turns keep their semantics', async () => {
  // Ordinary empty response without any accepted delegation.
  {
    const f = adapterFixture()
    const run = await f.start([{ role: 'user', text: 'ORDINARY_EMPTY' }])
    const done = await run.finish('')
    assert.equal(done.error?.code, 'EMPTY_RESPONSE')
    assert.equal(done.chunks.filter(c => c.type === 'text-delta').length, 0)
  }
  // A successful read-only model query does not count as an accepted task.
  {
    const f = adapterFixture()
    const run = await f.start([{ role: 'user', text: 'QUERY_ONLY' }])
    const reply = await f.server.reverseRequest('item/tool/call', reverseCall(run.active, {
      callId: 'exec-query', tool: 'dsh_list_subagent_models', arguments: { provider: 'huoshan' },
    }))
    assert.equal(reply.success, true, JSON.stringify(reply))
    assert.equal(f.acceptedSummary(), undefined)
    const done = await run.finish('')
    assert.equal(done.error?.code, 'EMPTY_RESPONSE')
  }
  // Listing continuation targets is also read-only and supplies no receipt.
  {
    const f = adapterFixture()
    const run = await f.start([{ role: 'user', text: 'LIST_AGENTS_ONLY' }])
    const reply = await f.server.reverseRequest('item/tool/call', reverseCall(run.active, {
      callId: 'exec-list-only', tool: 'dsh_list_agents', arguments: {},
    }))
    assert.equal(reply.success, true, JSON.stringify(reply))
    assert.equal(f.acceptedSummary(), undefined)
    const done = await run.finish('')
    assert.equal(done.error?.code, 'EMPTY_RESPONSE')
  }
  // A refused send never supplies a delivery receipt.
  {
    const f = adapterFixture()
    f.setSendSucceeds(false)
    const run = await f.start([{ role: 'user', text: 'REFUSED_SEND' }])
    const reply = await f.server.reverseRequest('item/tool/call', reverseCall(run.active, {
      callId: 'exec-refused-send', tool: 'dsh_send_message', arguments: { agent: 'dsh-abcdef123456', message: '继续' },
    }))
    assert.equal(reply.success, false)
    assert.equal(f.acceptedSummary(), undefined)
    const done = await run.finish('')
    assert.equal(done.error?.code, 'EMPTY_RESPONSE')
  }
  // A refused dsh_delegate never supplies an acceptance summary.
  {
    const f = adapterFixture()
    f.setDelegateSucceeds(false)
    const run = await f.start([{ role: 'user', text: 'REFUSED' }])
    const reply = await f.server.reverseRequest('item/tool/call', reverseCall(run.active, { callId: 'exec-refused' }))
    assert.equal(reply.success, false)
    assert.equal(f.acceptedSummary(), undefined)
    const done = await run.finish('')
    assert.equal(done.error?.code, 'EMPTY_RESPONSE')
  }
  // Accepted task, but the Codex turn itself fails or is interrupted: no fallback.
  for (const [status, code] of [['failed', 'SERVER'], ['interrupted', 'ABORTED']]) {
    const f = adapterFixture()
    const run = await f.start([{ role: 'user', text: 'ACCEPTED_THEN_' + status }])
    const reply = await f.server.reverseRequest('item/tool/call', reverseCall(run.active, { callId: 'exec-' + status }))
    assert.equal(reply.success, true, JSON.stringify(reply))
    const done = await run.finish('', status)
    assert.equal(done.error?.code, code, status)
    assert.equal(done.chunks.filter(c => c.type === 'text-delta').length, 0)
  }
})

await import('./v038-delegation-dispatch-check.mjs')
if (failed) { console.error(failed + ' FAILED'); process.exitCode = 1 }
