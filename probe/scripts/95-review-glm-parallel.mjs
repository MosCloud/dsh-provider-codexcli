// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Reviewer probe (rev-glm): parallel dynamic tool calls inside one `functions.exec` program.
//  V1: hold both calls for 5 s, then answer BOTH  -> does the turn continue?
//  V2: hold both calls, answer ONLY the first     -> what happens to the second and to the turn?
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
const log = createWriteStream(new URL('../logs/review-glm-parallel.ndjson', import.meta.url))
const T0 = Date.now(); const s = () => `+${((Date.now() - T0) / 1000).toFixed(2)}s`
const say = (...a) => console.log(s(), ...a)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'notify=[]', '-c', 'include_permissions_instructions=false', '-c', 'include_environment_context=false'], { stdio: ['pipe', 'pipe', 'pipe'] })
child.stderr.on('data', d => { const t = d.toString().trim(); if (t && !/models_manager/.test(t)) say('STDERR', t.slice(0, 220)) })
let buf = ''; const pending = new Map(); let idc = 1; const calls = []; let text = ''; let turnDone; let onCall = () => {}
const send = o => child.stdin.write(JSON.stringify(o) + '\n')
child.stdout.on('data', d => {
  buf += d.toString(); let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue
    let m; try { m = JSON.parse(line) } catch { continue }
    log.write(JSON.stringify({ t: Date.now() - T0, ...m }) + '\n')
    if (m.id !== undefined && m.method === undefined) { const r = pending.get(m.id); pending.delete(m.id); if (r) r(m); continue }
    if (m.id !== undefined && m.method === 'item/tool/call') { calls.push({ t: Date.now() - T0, rpcId: m.id, ...m.params }); say(`item/tool/call ${m.params.tool} callId=${m.params.callId} args=${JSON.stringify(m.params.arguments)}`); onCall(); continue }
    if (m.id !== undefined) { send({ id: m.id, result: {} }); continue }
    const p = m.params ?? {}
    if (m.method === 'item/agentMessage/delta') text += p.delta
    else if (m.method === 'item/completed' && p.item?.type !== 'userMessage') say('item/completed', p.item?.type, `status=${p.item?.status ?? ''}`, `success=${p.item?.success ?? ''}`, JSON.stringify(p.item?.text ?? '').slice(0, 120))
    else if (m.method === 'item/started' && p.item?.type !== 'userMessage') say('item/started', p.item?.type)
    else if (m.method === 'thread/tokenUsage/updated') say('tokenUsage/updated', JSON.stringify(p.tokenUsage.last))
    else if (m.method === 'error') say('ERROR willRetry=', p.willRetry, JSON.stringify(p.error).slice(0, 300))
    else if (m.method === 'turn/completed') { say('turn/completed', p.turn.status, JSON.stringify(p.turn.error), 'items=' + p.turn.items.map(x => `${x.type}:${x.status ?? ''}:${x.success ?? ''}`).join(','), 'text=' + JSON.stringify(text)); if (turnDone) { const r = turnDone; turnDone = undefined; r(p) } }
  }
})
const call = (method, params) => new Promise((res, rej) => { const id = idc++; pending.set(id, res); send({ id, method, params }); setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } }, 120000) })
const ans = (c, t) => send({ id: c.rpcId, result: { contentItems: [{ type: 'inputText', text: t }], success: true } })
await call('initialize', { clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' }, capabilities: { experimentalApi: true } })
const th = await call('thread/start', {
  model: 'gpt-6.3-astra', cwd: '/tmp/dsh-hold-probe', sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true,
  baseInstructions: 'You are a tool-calling harness under test. You have exactly two tools, dsh_a and dsh_b. When asked to call both, call both in parallel with Promise.all inside ONE exec program. After the tools return, reply with the single word DONE.',
  dynamicTools: [
    { type: 'function', name: 'dsh_a', description: 'Tool A.', inputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } },
    { type: 'function', name: 'dsh_b', description: 'Tool B.', inputSchema: { type: 'object', properties: { y: { type: 'string' } }, required: ['y'] } },
  ],
})
const threadId = th.result.thread.id
async function turn(label, prompt, act) {
  calls.length = 0; text = ''
  const done = new Promise(r => { turnDone = r })
  const two = new Promise(r => { onCall = () => { if (calls.length >= 2) r(true) } })
  await call('turn/start', { threadId, effort: 'low', input: [{ type: 'text', text: prompt, text_elements: [] }] })
  const got = await Promise.race([two, sleep(90000).then(() => false)])
  say(`[${label}] collected=${calls.length}`)
  if (got) await act()
  const d = await Promise.race([done, sleep(150000).then(() => null)])
  say(`[${label}] OUTCOME status=${d?.turn?.status ?? 'TIMEOUT'}`)
}
await turn('V1 answer both', 'Call dsh_a with x=1 and dsh_b with y=2 in parallel now. Then reply DONE.', async () => { await sleep(5000); ans(calls[0], 'A1'); ans(calls[1], 'B1'); say('[V1] answered both') })
await turn('V2 answer only first', 'Now do it again with x=3 and y=4, in parallel. Then reply DONE.', async () => { await sleep(5000); ans(calls[0], 'A3'); say('[V2] answered ONLY the first call; second left unanswered') })
child.kill('SIGKILL'); log.end(); process.exit(0)
