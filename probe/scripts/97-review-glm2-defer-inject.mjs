// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Round-2 reviewer probe (rev-glm): evaluate the alternative flow proposed by rev-minimax:
//   item/tool/call -> answer IMMEDIATELY {errorMessage:"deferred", success:false}
//   -> let the turn end -> next stream(): thread/inject_items [function_call, function_call_output]
//   -> turn/start with a minimal user text.
// Measures: how the model reacts to the deferred error (does the turn end? does it retry the tool?
// how many extra model requests?), whether the injected pair is honoured afterwards, whether the
// prompt cache survives, and whether thread/revert can remove the dirty turn.
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'

const MODE = process.env.MODE ?? 'defer'   // defer | hold (control: classic pause/resume on the same script)
const T0 = Date.now()
const s = () => `+${((Date.now() - T0) / 1000).toFixed(2)}s`
const raw = createWriteStream(new URL(`../logs/review-glm2-${MODE}.ndjson`, import.meta.url))
const say = (...a) => console.log(s(), ...a)
const sleep = ms => new Promise(r => setTimeout(r, ms))

const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'notify=[]',
  '-c', 'include_permissions_instructions=false', '-c', 'include_apps_instructions=false',
  '-c', 'include_collaboration_mode_instructions=false', '-c', 'include_environment_context=false'], { stdio: ['pipe', 'pipe', 'pipe'] })
child.stderr.on('data', d => { const t = d.toString().trim(); if (t && !/models_manager/.test(t)) say('STDERR', t.slice(0, 200)) })

let buf = ''
const pending = new Map(); let idc = 1000
const send = o => child.stdin.write(JSON.stringify(o) + '\n')
const call = (method, params) => new Promise((res, rej) => {
  const id = idc++
  pending.set(id, res); send({ id, method, params })
  setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } }, 120000)
})

const st = { calls: [], text: '', requests: 0, done: null }
child.stdout.on('data', d => {
  buf += d.toString(); let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue
    let m; try { m = JSON.parse(line) } catch { continue }
    raw.write(JSON.stringify({ t: Date.now() - T0, ...m }) + '\n')
    if (m.id !== undefined && m.method === undefined) { const r = pending.get(m.id); pending.delete(m.id); if (r) r(m); continue }
    const p = m.params ?? {}
    if (m.id !== undefined && m.method === 'item/tool/call') {
      st.calls.push({ rpcId: m.id, ...m.params })
      say(`item/tool/call ${p.tool} callId=${p.callId} args=${JSON.stringify(p.arguments)}`)
      if (MODE === 'defer') send({ id: m.id, result: { errorMessage: 'deferred', success: false } })
      else st.held = m
      continue
    }
    if (m.id !== undefined) { send({ id: m.id, result: {} }); continue }
    if (m.method === 'item/agentMessage/delta') { st.text += p.delta; continue }
    if (m.method === 'item/completed' && p.item?.type !== 'userMessage') {
      say('item/completed', p.item.type, `status=${p.item.status ?? ''}`, `success=${p.item.success ?? ''}`, JSON.stringify(p.item.text ?? p.item.contentItems ?? '').slice(0, 160))
      if (p.item.type === 'agentMessage') st.turnText = (st.turnText ?? '') + p.item.text
    }
    if (m.method === 'item/started' && !['userMessage', 'agentMessage'].includes(p.item?.type)) say('item/started', p.item?.type)
    if (m.method === 'thread/tokenUsage/updated') { st.requests++; const l = p.tokenUsage.last; say(`model-request flush #${st.requests}: in=${l.inputTokens} out=${l.outputTokens} cached=${l.cachedInputTokens}`) }
    if (m.method === 'error') say('ERROR willRetry=', p.willRetry, JSON.stringify(p.error).slice(0, 300))
    if (m.method === 'turn/completed') {
      say('turn/completed', p.turn.status, JSON.stringify(p.turn.error), 'items=' + p.turn.items.map(x => `${x.type}:${x.status ?? ''}:${x.success ?? ''}`).join(','), 'text=' + JSON.stringify(st.turnText ?? '').slice(0, 200))
      if (st.done) { const r = st.done; st.done = null; r(p.turn) }
    }
  }
})

const waitDone = () => Promise.race([new Promise(r => { st.done = r }), sleep(240000).then(() => null)])
const begin = (threadId, input) => { st.text = ''; st.turnText = ''; st.requests = 0; return call('turn/start', { threadId, effort: 'low', input: [{ type: 'text', text: input, text_elements: [] }] }) }

await call('initialize', { clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' }, capabilities: { experimentalApi: true } })
const th = await call('thread/start', {
  model: 'gpt-6.3-astra', cwd: '/tmp/dsh-hold-probe', sandbox: 'read-only', approvalPolicy: 'never', ephemeral: false,
  baseInstructions: 'You are a tool-calling harness under test. You have exactly one tool, dsh_a, which returns a secret word. When asked, call it once and then tell me the secret word the tool returned. Keep answers under ten words.',
  dynamicTools: [{ type: 'function', name: 'dsh_a', description: 'Returns the secret word.', inputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } }],
})
const threadId = th.result.thread.id
say('thread', threadId, 'historyMode=', th.result.thread.historyMode)

const t1 = await begin(threadId, 'Call dsh_a with x=1, then tell me the secret word it returns.')
const turn1 = t1.result.turn.id
say('turn1', turn1)

if (MODE === 'hold') {
  while (!st.held) await sleep(50)
  say('control: holding the call for 5 s, then answering with the real result')
  await sleep(5000)
  send({ id: st.held.id, result: { contentItems: [{ type: 'inputText', text: 'SECRET=WALRUS' }], success: true } })
  const d = await waitDone()
  say(`[control] outcome=${d?.status ?? 'TIMEOUT'} model-requests=${st.requests} finalText=${JSON.stringify(st.turnText)}`)
  child.kill('SIGKILL'); raw.end(); process.exit(0)
}

const d1 = await waitDone()
say(`[defer] turn1 outcome=${d1?.status ?? 'TIMEOUT'} toolCalls=${st.calls.length} model-requests=${st.requests} turnText=${JSON.stringify(st.turnText)}`)
await sleep(6000)                       // let late usage flushes arrive
const tl1 = await call('thread/turns/list', { threadId, limit: 5 })
say('[defer] turns/list after turn1 ->', JSON.stringify((tl1.result?.data ?? []).map(t => ({ id: t.id.slice(0, 8), status: t.status, items: (t.items ?? []).map(x => `${x.type}:${x.status ?? ''}:${x.success ?? ''}`) }))))

// step 2: inject the DSH-executed pair, then start a new turn with a minimal user text
const callId = 'call_dsh_' + st.calls[0].callId.replace(/[^a-zA-Z0-9_-]/g, '').slice(-24)
const inj = await call('thread/inject_items', { threadId, items: [
  { type: 'function_call', name: 'dsh_a', arguments: JSON.stringify(st.calls[0].arguments), call_id: callId },
  { type: 'function_call_output', call_id: callId, output: 'SECRET=WALRUS' },
] })
say('[defer] inject_items ->', JSON.stringify(inj).slice(0, 200))
await begin(threadId, '[tool results delivered] Continue where you left off and answer the original request.')
const d2 = await waitDone()
await sleep(3000)
say(`[defer] turn2 outcome=${d2?.status ?? 'TIMEOUT'} toolCalls(total)=${st.calls.length} model-requests=${st.requests} turnText=${JSON.stringify(st.turnText)}`)
const tl2 = await call('thread/turns/list', { threadId, limit: 5 })
say('[defer] turns/list after turn2 ->', JSON.stringify((tl2.result?.data ?? []).map(t => ({ id: t.id.slice(0, 8), status: t.status, items: (t.items ?? []).map(x => `${x.type}:${x.status ?? ''}:${x.success ?? ''}`) }))))
const il = await call('thread/items/list', { threadId, limit: 50 })
say('[defer] items/list ->', JSON.stringify((il.result?.data ?? il.result?.items ?? []).map(x => x.type)).slice(0, 400))

// step 3: can thread/revert drop the dirty turn?
const turn2 = t1.result.turn.id && (tl2.result?.data ?? []).map(t => t.id).find(id => id !== turn1)
if (turn2) {
  const rv = await call('thread/revert', { threadId, beforeTurnId: turn2 })
  say('[defer] thread/revert before turn2 ->', JSON.stringify(rv.error ?? { ok: true, status: rv.result?.thread?.status }).slice(0, 200))
  const tl3 = await call('thread/turns/list', { threadId, limit: 5 })
  say('[defer] turns/list after revert ->', JSON.stringify((tl3.result?.data ?? []).map(t => ({ id: t.id.slice(0, 8), status: t.status }))))
}
child.kill('SIGKILL'); raw.end(); process.exit(0)
