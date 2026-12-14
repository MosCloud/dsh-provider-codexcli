// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Round-2 reviewer probe (rev-glm): can a baseInstructions rule push the exec yield past 30 s?
// The exec tool description says the model may start its code with
//   // @exec: {"yield_time_ms": N}
// If the model complies, a held dynamic tool call produces NO extra model request during a long hold,
// which removes the main cost of pause/resume (F1). experimentalRawEvents shows the actual exec input.
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
const HOLD_MS = Number(process.env.HOLD_MS ?? 75000)
const T0 = Date.now(); const s = () => `+${((Date.now() - T0) / 1000).toFixed(2)}s`
const raw = createWriteStream(new URL('../logs/review-glm2-pragma.ndjson', import.meta.url))
const say = (...a) => console.log(s(), ...a)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'notify=[]', '-c', 'include_permissions_instructions=false', '-c', 'include_apps_instructions=false', '-c', 'include_collaboration_mode_instructions=false', '-c', 'include_environment_context=false'], { stdio: ['pipe', 'pipe', 'pipe'] })
let buf = ''; const pending = new Map(); let idc = 1000
const send = o => child.stdin.write(JSON.stringify(o) + '\n')
const call = (method, params) => new Promise((res, rej) => { const id = idc++; pending.set(id, res); send({ id, method, params }); setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } }, 120000) })
let held = null; let flushes = 0; let text = ''; let done
child.stdout.on('data', d => {
  buf += d.toString(); let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue
    let m; try { m = JSON.parse(line) } catch { continue }
    raw.write(JSON.stringify({ t: Date.now() - T0, ...m }) + '\n')
    if (m.id !== undefined && m.method === undefined) { const r = pending.get(m.id); pending.delete(m.id); if (r) r(m); continue }
    const p = m.params ?? {}
    if (m.id !== undefined && m.method === 'item/tool/call') { held = m; say(`item/tool/call ${p.tool} ${JSON.stringify(p.arguments)}`); continue }
    if (m.id !== undefined) { send({ id: m.id, result: {} }); continue }
    if (m.method === 'item/agentMessage/delta') { text += p.delta; continue }
    if (m.method === 'thread/tokenUsage/updated') { flushes++; const l = p.tokenUsage.last; say(`usage flush #${flushes}: in=${l.inputTokens} out=${l.outputTokens} cached=${l.cachedInputTokens}`) }
    if (m.method === 'rawResponseItem/completed' && ['custom_tool_call', 'custom_tool_call_output'].includes(p.item?.type)) say('raw', p.item.type, JSON.stringify(p.item.input ?? p.item.output).slice(0, 160))
    if (m.method === 'item/started' && !['userMessage'].includes(p.item?.type)) say('item/started', p.item?.type)
    if (m.method === 'item/completed' && p.item?.type !== 'userMessage') say('item/completed', p.item?.type, `status=${p.item.status ?? ''}`, `success=${p.item.success ?? ''}`, JSON.stringify(p.item.text ?? '').slice(0, 120))
    if (m.method === 'error') say('ERROR', JSON.stringify(p).slice(0, 300))
    if (m.method === 'turn/completed') { say('turn/completed', p.turn.status); if (done) done(p.turn) }
  }
})
await call('initialize', { clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' }, capabilities: { experimentalApi: true } })
const th = await call('thread/start', { model: 'gpt-6.3-astra', cwd: '/tmp/dsh-hold-probe', sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true, experimentalRawEvents: true,
  baseInstructions: 'You are a tool-calling harness under test with exactly one tool, dsh_a. HARD REQUIREMENT: every single time you run code, the first line of the code must be exactly\n// @exec: {"yield_time_ms": 600000}\nwith no other keys and no spaces around the colon. This is required because tool calls in this environment can take several minutes to return. When asked, call the tool once and then reply with the single word DONE.',
  dynamicTools: [{ type: 'function', name: 'dsh_a', description: 'Tool A.', inputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } }] })
const threadId = th.result.thread.id
const d = new Promise(r => { done = r })
await call('turn/start', { threadId, effort: 'low', input: [{ type: 'text', text: 'Call dsh_a with x=1 once, then reply with the single word DONE.', text_elements: [] }] })
while (!held) await sleep(50)
const h0 = Date.now(); const f0 = flushes
say(`HOLDING ${HOLD_MS} ms`)
await sleep(HOLD_MS)
say(`during hold: usageFlushes=${flushes - f0} (0 means no extra model request)`)
send({ id: held.id, result: { contentItems: [{ type: 'inputText', text: 'A-OK' }], success: true } })
const out = await Promise.race([d, sleep(180000).then(() => null)])
say(`after answer (+${Date.now() - h0} ms): turn=${out?.status ?? 'TIMEOUT'} text=${JSON.stringify(text)} flushesTotal=${flushes}`)
child.kill('SIGKILL'); raw.end(); process.exit(0)
