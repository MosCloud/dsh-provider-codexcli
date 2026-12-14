// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Reviewer probe (rev-glm): two turns in flight on ONE app-server process.
// T1 holds a dynamic tool call; T2 (another thread, same process) must run to completion meanwhile.
import { spawn } from 'node:child_process'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const T0 = Date.now(); const s = () => `+${((Date.now() - T0) / 1000).toFixed(2)}s`
const say = (...a) => console.log(s(), ...a)
const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'notify=[]'], { stdio: ['pipe', 'pipe', 'pipe'] })
let buf = ''; const pending = new Map(); let idc = 1
const send = o => child.stdin.write(JSON.stringify(o) + '\n')
const done = {}; const calls = []
child.stdout.on('data', d => {
  buf += d.toString(); let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.id !== undefined && m.method === undefined) { const r = pending.get(m.id); pending.delete(m.id); if (r) r(m); continue }
    const p = m.params ?? {}
    if (m.id !== undefined && m.method === 'item/tool/call') { calls.push({ rpcId: m.id, threadId: p.threadId }); say('item/tool/call on thread', p.threadId.slice(0, 8), p.tool); continue }
    if (m.id !== undefined) { send({ id: m.id, result: {} }); continue }
    if (m.method === 'item/completed' && p.item?.type === 'agentMessage') say('agentMessage on', p.threadId.slice(0, 8), JSON.stringify(p.item.text))
    if (m.method === 'turn/completed') { say('turn/completed on', p.threadId.slice(0, 8), p.turn.status); if (done[p.threadId]) done[p.threadId](p) }
  }
})
const call = (method, params) => new Promise((res, rej) => { const id = idc++; pending.set(id, res); send({ id, method, params }); setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } }, 120000) })
await call('initialize', { clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' }, capabilities: { experimentalApi: true } })
const base = { model: 'gpt-6.3-astra', cwd: '/tmp/dsh-hold-probe', sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true, baseInstructions: 'You are a tool-calling harness under test. Call the requested tool, then reply DONE.' }
const t1 = (await call('thread/start', { ...base, dynamicTools: [{ type: 'function', name: 'dsh_a', description: 'Tool A.', inputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } }] })).result.thread.id
const t2 = (await call('thread/start', { ...base, baseInstructions: 'Answer with the single word OK.' }).result ?? {}).thread?.id ?? (await call('thread/start', { ...base, baseInstructions: 'Answer with the single word OK.' })).result.thread.id
say('threads', t1.slice(0, 8), t2.slice(0, 8))
done[t1] = null; done[t2] = null
const d1 = new Promise(r => { done[t1] = r }); const d2 = new Promise(r => { done[t2] = r })
await call('turn/start', { threadId: t1, effort: 'low', input: [{ type: 'text', text: 'Call dsh_a with x=1 once, then reply DONE.', text_elements: [] }] })
while (calls.length === 0) await sleep(50)
const t2start = Date.now()
await call('turn/start', { threadId: t2, effort: 'low', input: [{ type: 'text', text: 'Reply with the single word OK.', text_elements: [] }] })
const r2 = await Promise.race([d2, sleep(120000).then(() => null)])
say(`T2 completed while T1 held: ${r2 ? r2.turn.status : 'TIMEOUT'} after ${Date.now() - t2start} ms`)
send({ id: calls[0].rpcId, result: { contentItems: [{ type: 'inputText', text: 'A-OK' }], success: true } })
const r1 = await Promise.race([d1, sleep(120000).then(() => null)])
say(`T1 completed after answer: ${r1 ? r1.turn.status : 'TIMEOUT'}`)
child.kill('SIGKILL'); process.exit(0)
