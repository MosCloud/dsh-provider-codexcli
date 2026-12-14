// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Round-2 reviewer probe (rev-glm): visibility and durability of thread/inject_items.
//  E1  inject a foreign function_call/output pair after a COMPLETED turn -> is it model-visible?
//  E2  thread/revert the following turn -> are earlier injected items still model-visible?
//  E3  inject right after an INTERRUPTED turn (the rev-minimax flow) -> model-visible?
//  E4  new app-server process + thread/resume -> are injected items still there?
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
const T0 = Date.now(); const s = () => `+${((Date.now() - T0) / 1000).toFixed(2)}s`
const say = (...a) => console.log(s(), ...a)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const raw = createWriteStream(new URL('../logs/review-glm2-inject-visibility.ndjson', import.meta.url))
function client() {
  const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'notify=[]', '-c', 'include_permissions_instructions=false', '-c', 'include_environment_context=false'], { stdio: ['pipe', 'pipe', 'pipe'] })
  let buf = ''; const pending = new Map(); let idc = 1000; const st = { text: '', done: null, call: null }
  const send = o => child.stdin.write(JSON.stringify(o) + '\n')
  child.stdout.on('data', d => {
    buf += d.toString(); let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue
      let m; try { m = JSON.parse(line) } catch { continue }
      raw.write(JSON.stringify({ t: Date.now() - T0, pid: child.pid, ...m }) + '\n')
      if (m.id !== undefined && m.method === undefined) { const r = pending.get(m.id); pending.delete(m.id); if (r) r(m); continue }
      const p = m.params ?? {}
      if (m.id !== undefined && m.method === 'item/tool/call') { st.call = m; if (st.onCall) st.onCall(m); continue }
      if (m.id !== undefined) { send({ id: m.id, result: {} }); continue }
      if (m.method === 'item/agentMessage/delta') st.text += p.delta
      if (m.method === 'turn/completed' && st.done) { const r = st.done; st.done = null; r(p.turn) }
    }
  })
  const call = (method, params) => new Promise((res, rej) => { const id = idc++; pending.set(id, res); send({ id, method, params }); setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } }, 120000) })
  return { child, call, st, send, init: () => call('initialize', { clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' }, capabilities: { experimentalApi: true } }) }
}
async function ask(c, threadId, q) {
  c.st.text = ''
  const d = new Promise(r => { c.st.done = r })
  const t = await c.call('turn/start', { threadId, effort: 'low', input: [{ type: 'text', text: q, text_elements: [] }] })
  const out = await Promise.race([d, sleep(150000).then(() => null)])
  await sleep(1200)
  return { turnId: t.result.turn.id, status: out?.status ?? 'TIMEOUT', text: c.st.text }
}
const Q = 'According to the conversation history, what output did the tool dsh_a return? Answer with the value only, or NONE if no tool output exists.'
const TOOL = { type: 'function', name: 'dsh_a', description: 'Tool A.', inputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } }

let a = client(); await a.init()
const th = await a.call('thread/start', { model: 'gpt-6.3-astra', cwd: '/tmp/dsh-hold-probe', sandbox: 'read-only', approvalPolicy: 'never', ephemeral: false, baseInstructions: 'You are a test harness. Answer questions about the conversation history literally and briefly.', dynamicTools: [TOOL] })
const threadId = th.result.thread.id
say('thread', threadId)
let A = await ask(a, threadId, 'Reply with the single word OK. Do not call any tool.')
if (A.status !== 'completed') A = await ask(a, threadId, 'Reply with the single word OK. Do not call any tool.')
say('[A] completed turn ->', A.status, JSON.stringify(A.text))
const inj = await a.call('thread/inject_items', { threadId, items: [
  { type: 'function_call', name: 'dsh_a', arguments: '{"x":"9"}', call_id: 'call_dsh_vis_001' },
  { type: 'function_call_output', call_id: 'call_dsh_vis_001', output: 'CODE=KIWI' },
] })
say('[inject after completed turn] ->', JSON.stringify(inj.result ?? inj.error))
const il0 = await a.call('thread/items/list', { threadId, limit: 50 })
say('[items/list after inject, raw] ->', JSON.stringify(il0.result ?? il0.error).slice(0, 900))
const B = await ask(a, threadId, Q)
say('[E1] after inject (no revert):', B.status, JSON.stringify(B.text))
const rv = await a.call('thread/revert', { threadId, beforeTurnId: B.turnId })
say('[E2] revert before turn B ->', JSON.stringify(rv.result?.thread?.status ?? rv.error))
const C = await ask(a, threadId, Q)
say('[E2] after revert of the following turn:', C.status, JSON.stringify(C.text))
a.child.kill('SIGKILL'); await sleep(1500)

let b = client(); await b.init()
const rs = await b.call('thread/resume', { threadId })
say('[E4] resume in new process ->', JSON.stringify(rs.result?.thread?.status ?? rs.error))
const D = await ask(b, threadId, Q)
say('[E4] after resume:', D.status, JSON.stringify(D.text))

b.child.kill('SIGKILL'); raw.end(); process.exit(0)
