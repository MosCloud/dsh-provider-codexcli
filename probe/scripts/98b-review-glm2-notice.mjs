// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Round-2 reviewer probe (rev-glm): inject flow with an EXPLICIT harness notice (variant of 98).
// Variant of the rev-minimax flow where the adapter does NOT wait for the model's reaction:
//   item/tool/call -> answer {errorMessage:"deferred", success:false} -> wait item/completed
//   -> turn/interrupt -> wait turn/completed -> (next DSH step) inject_items [function_call,
//   function_call_output] -> turn/start with a minimal synthetic user text.
// Also checks where injected items live relative to thread/revert.
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'

const T0 = Date.now()
const s = () => `+${((Date.now() - T0) / 1000).toFixed(2)}s`
const raw = createWriteStream(new URL('../logs/review-glm2-notice.ndjson', import.meta.url))
const say = (...a) => console.log(s(), ...a)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'notify=[]',
  '-c', 'include_permissions_instructions=false', '-c', 'include_apps_instructions=false',
  '-c', 'include_collaboration_mode_instructions=false', '-c', 'include_environment_context=false'], { stdio: ['pipe', 'pipe', 'pipe'] })
child.stderr.on('data', d => { const t = d.toString().trim(); if (t && !/models_manager/.test(t)) say('STDERR', t.slice(0, 200)) })
let buf = ''; const pending = new Map(); let idc = 1000
const send = o => child.stdin.write(JSON.stringify(o) + '\n')
const call = (method, params) => new Promise((res, rej) => { const id = idc++; pending.set(id, res); send({ id, method, params }); setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } }, 120000) })
const ev = {}
const waitEv = (name, ms = 240000) => new Promise(r => { ev[name] = r; setTimeout(() => { if (ev[name] === r) { delete ev[name]; r(null) } }, ms) })
let text = ''; let flushes = 0; let interruptedText = ''
child.stdout.on('data', d => {
  buf += d.toString(); let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue
    let m; try { m = JSON.parse(line) } catch { continue }
    raw.write(JSON.stringify({ t: Date.now() - T0, ...m }) + '\n')
    if (m.id !== undefined && m.method === undefined) { const r = pending.get(m.id); pending.delete(m.id); if (r) r(m); continue }
    const p = m.params ?? {}
    if (m.id !== undefined && m.method === 'item/tool/call') { say(`item/tool/call ${p.tool} ${JSON.stringify(p.arguments)}`); if (ev.call) ev.call(m); continue }
    if (m.id !== undefined) { send({ id: m.id, result: {} }); continue }
    if (m.method === 'item/agentMessage/delta') { text += p.delta; interruptedText += p.delta; continue }
    if (m.method === 'item/completed' && p.item?.type !== 'userMessage') {
      say('item/completed', p.item.type, `status=${p.item.status ?? ''}`, `success=${p.item.success ?? ''}`, JSON.stringify(p.item.text ?? p.item.contentItems ?? '').slice(0, 140))
      if (p.item.type === 'dynamicToolCall' && ev.toolDone) ev.toolDone(p)
    }
    if (m.method === 'thread/tokenUsage/updated') { flushes++; const l = p.tokenUsage.last; say(`usage flush #${flushes}: in=${l.inputTokens} out=${l.outputTokens} cached=${l.cachedInputTokens}`) }
    if (m.method === 'error') say('ERROR willRetry=', p.willRetry, JSON.stringify(p.error).slice(0, 300))
    if (m.method === 'turn/completed') {
      say('turn/completed', p.turn.status, JSON.stringify(p.turn.error), 'textSoFar=' + JSON.stringify(text).slice(0, 160))
      if (ev.turnDone) ev.turnDone(p.turn)
    }
  }
})
const reset = () => { text = ''; flushes = 0 }
const inject = (threadId, c, output) => call('thread/inject_items', { threadId, items: [
  { type: 'function_call', name: c.tool, arguments: JSON.stringify(c.arguments), call_id: c.callId },
  { type: 'function_call_output', call_id: c.callId, output },
] })

await call('initialize', { clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' }, capabilities: { experimentalApi: true } })
const th = await call('thread/start', { model: 'gpt-6.3-astra', cwd: '/tmp/dsh-hold-probe', sandbox: 'read-only', approvalPolicy: 'never', ephemeral: false,
  baseInstructions: 'You are a tool-calling harness under test. You have exactly one tool, dsh_a, which returns a secret word for each x. Call tools strictly one at a time (never in parallel). Keep answers under twelve words.',
  dynamicTools: [{ type: 'function', name: 'dsh_a', description: 'Returns the secret word for the given x.', inputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } }] })
const threadId = th.result.thread.id
say('thread', threadId)

// A tool step: start a turn, take the first tool call, defer + interrupt immediately.
async function toolStep(label, input) {
  reset(); interruptedText = ''
  const callP = waitEv('call', 180000)
  const t = await call('turn/start', { threadId, effort: 'low', input: [{ type: 'text', text: input, text_elements: [] }] })
  const turnId = t.result.turn.id
  const c = await callP
  const tCall = Date.now()
  if (st.lastInjected && JSON.stringify(c.params.arguments) === JSON.stringify(st.lastInjected.args) && c.params.tool === st.lastInjected.tool) st.identicalRetry = true
  const toolDoneP = waitEv('toolDone', 30000)
  send({ id: c.id, result: { errorMessage: 'deferred', success: false } })
  await toolDoneP
  const turnDoneP = waitEv('turnDone', 60000)
  const iv = await call('turn/interrupt', { threadId, turnId })
  const d = await turnDoneP
  say(`[${label}] turn=${turnId.slice(0, 8)} defer+interrupt took ${Date.now() - tCall} ms; interrupt=${JSON.stringify(iv.result ?? iv.error)}; turn=${d?.status}; usageFlushes=${flushes}; reactionText=${JSON.stringify(interruptedText).slice(0, 120)}`)
  return { turnId, c }
}
async function plainTurn(label, input) {
  reset()
  const doneP = waitEv('turnDone', 180000)
  const t = await call('turn/start', { threadId, effort: 'low', input: [{ type: 'text', text: input, text_elements: [] }] })
  const d = await doneP
  say(`[${label}] turn=${t.result.turn.id.slice(0, 8)} status=${d?.status ?? 'TIMEOUT'} usageFlushes=${flushes} text=${JSON.stringify(text).slice(0, 200)}`)
  return t.result.turn.id
}

const st = { identicalRetry: false }
async function step(input, output) {
  st.identicalRetry = false
  const r = await toolStep('step', input)
  if (output !== undefined) {
    await inject(threadId, r.c, output)
    st.lastInjected = { tool: r.c.params.tool, args: r.c.params.arguments }
  }
  return r
}
const notice = (c, out) => `[Harness notice] Your tool call ${c.params.tool}(${JSON.stringify(c.params.arguments)}) did NOT fail on the harness side: the harness executed it out-of-band and appended its output (${out}) to this conversation as the function_call_output of call_id ${c.callId ?? ''}. Do not call that tool again for the same input. Continue the original task from where that result left off.`
const st1 = await step('Call dsh_a with x=1, then call dsh_a with x=2, then tell me both secret words in the form A+B.', 'SECRET1=ALPHA')
say('[step2 input] explicit notice')
const r1 = st1
const r2 = await toolStep('step2', `[Harness notice] Your previous tool call dsh_a({"x":"1"}) was executed by the harness; its output is SECRET1=ALPHA and is already in this conversation as a function_call_output. Do not repeat that call. Continue the original task.`)
say(`[step2] identical retry of x=1? ${st.identicalRetry}; call args=${JSON.stringify(r2.c.params.arguments)}`)
await inject(threadId, r2.c, 'SECRET2=BRAVO')
await plainTurn('step3', `[Harness notice] Your previous tool call dsh_a(${JSON.stringify(r2.c.params.arguments)}) was executed by the harness; its output is SECRET2=BRAVO and is already in this conversation as a function_call_output. Do not repeat that call. Give the final answer to the original task.`)
const tl = await call('thread/turns/list', { threadId, limit: 10 })
say('turns/list at end ->', JSON.stringify((tl.result?.data ?? []).map(t => ({ id: t.id.slice(-6), status: t.status }))))
child.kill('SIGKILL'); raw.end(); process.exit(0)
