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
const raw = createWriteStream(new URL('../logs/review-glm2-notice-parallel.ndjson', import.meta.url))
const say = (...a) => console.log(s(), ...a)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const st = {}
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
    if (m.id !== undefined && m.method === 'item/tool/call') { (st.callsAll ??= []).push(m); say(`item/tool/call ${p.tool} ${JSON.stringify(p.arguments)}`); if (ev.call) ev.call(m); continue }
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
  baseInstructions: 'You are a tool-calling harness under test. You have exactly two tools: dsh_a (secret word for an x) and dsh_b (secret word for a y). Keep answers under twelve words.',
  dynamicTools: [
    { type: 'function', name: 'dsh_a', description: 'Returns the secret word for the given x.', inputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } },
    { type: 'function', name: 'dsh_b', description: 'Returns the secret word for the given y.', inputSchema: { type: 'object', properties: { y: { type: 'string' } }, required: ['y'] } },
  ] })
const threadId = th.result.thread.id
say('thread', threadId)

// A tool step: start a turn, take the first tool call, defer + interrupt immediately.
async function toolStep(label, input) {
  reset(); interruptedText = ''
  st.callsAll = []
  const callP = waitEv('call', 180000)
  const t = await call('turn/start', { threadId, effort: 'low', input: [{ type: 'text', text: input, text_elements: [] }] })
  const turnId = t.result.turn.id
  await callP
  await sleep(500)                                     // collect same-tick parallel calls
  const batch = st.callsAll.slice(-Math.max(1, st.callsAll.length - (st.callsBefore ?? 0)))
  const tCall = Date.now()
  const toolDoneP = waitEv('toolDone', 30000)
  for (const c of st.callsAll) if (!st.answered?.has(c.id)) send({ id: c.id, result: { errorMessage: 'deferred', success: false } })
  st.answered = new Set([...(st.answered ?? []), ...st.callsAll.map(c => c.id)])
  await toolDoneP
  const turnDoneP = waitEv('turnDone', 60000)
  const iv = await call('turn/interrupt', { threadId, turnId })
  const d = await turnDoneP
  say(`[${label}] turn=${turnId.slice(0, 8)} newCalls=${batch.length} defer+interrupt ${Date.now() - tCall} ms; turn=${d?.status}; usageFlushes=${flushes}`)
  return { turnId, batch, c: batch[0] }
}
async function plainTurn(label, input) {
  reset()
  const doneP = waitEv('turnDone', 180000)
  const t = await call('turn/start', { threadId, effort: 'low', input: [{ type: 'text', text: input, text_elements: [] }] })
  const d = await doneP
  say(`[${label}] turn=${t.result.turn.id.slice(0, 8)} status=${d?.status ?? 'TIMEOUT'} usageFlushes=${flushes} text=${JSON.stringify(text).slice(0, 200)}`)
  return t.result.turn.id
}

const st1 = await toolStep('step1', 'Call dsh_a with x=1 and dsh_b with y=2 at the same time (in parallel). Then tell me both secret words in the form A+B.')
for (const c of st1.batch) await inject(threadId, c, c.params.tool === 'dsh_a' ? 'SECRET1=ALPHA' : 'SECRET2=BRAVO')
say('[step1] batch ->', JSON.stringify(st1.batch.map(c => [c.params.tool, c.params.arguments])))
const notice1 = `[Harness notice] Your tool calls ${st1.batch.map(c => `${c.params.tool}(${JSON.stringify(c.params.arguments)})`).join(' and ')} did NOT fail on the harness side: the harness executed them out-of-band and appended their outputs to this conversation as function_call_output items. Do not call those tools again for the same inputs. Continue the original task.`
const st2 = await toolStep('step2', notice1)
say(`[step2] calls issued after notice -> ${JSON.stringify(st2.batch.map(c => [c.params.tool, c.params.arguments]))}`)
await sleep(2500)
child.kill('SIGKILL'); raw.end(); process.exit(0)
