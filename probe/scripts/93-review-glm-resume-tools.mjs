// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Reviewer probe (rev-glm): are `dynamicTools` persisted with a non-ephemeral thread,
// so that `thread/resume` in a NEW app-server process (DSH restart / respawn) still has them?
// Costs exactly one model turn. `ThreadResumeParams` has no `dynamicTools` field.
import { spawn } from 'node:child_process'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const TOOLS = [{ type: 'function', name: 'dsh_a', description: 'Tool A.', inputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } }]
const BASE = { model: 'gpt-6.3-astra', cwd: '/tmp/dsh-hold-probe', sandbox: 'read-only', approvalPolicy: 'never' }
function client() {
  const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'notify=[]'], { stdio: ['pipe', 'pipe', 'pipe'] })
  let buf = ''; const pending = new Map(); let idc = 1
  const send = o => child.stdin.write(JSON.stringify(o) + '\n')
  const events = []
  child.stdout.on('data', d => {
    buf += d.toString(); let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue
      let m; try { m = JSON.parse(line) } catch { continue }
      if (m.id !== undefined && m.method === undefined) { const r = pending.get(m.id); pending.delete(m.id); if (r) r(m); continue }
      events.push(m)
      if (m.id !== undefined && m.method === 'item/tool/call') {
        console.log('   item/tool/call ->', m.params.tool, JSON.stringify(m.params.arguments))
        send({ id: m.id, result: { contentItems: [{ type: 'inputText', text: 'RESUMED-OK' }], success: true } })
      } else if (m.id !== undefined && m.method !== undefined) send({ id: m.id, result: {} })
      if (m.method === 'item/completed' && m.params.item?.type === 'agentMessage') console.log('   agentMessage:', JSON.stringify(m.params.item.text).slice(0, 200))
      if (m.method === 'turn/completed') { console.log('   turn/completed', m.params.turn.status, JSON.stringify(m.params.turn.error)); events.done = true }
      if (m.method === 'error') console.log('   error', JSON.stringify(m.params).slice(0, 300))
    }
  })
  const call = (method, params) => new Promise((res, rej) => { const id = idc++; pending.set(id, res); send({ id, method, params }); setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } }, 90000) })
  const init = () => call('initialize', { clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' }, capabilities: { experimentalApi: true } })
  return { child, call, init, events }
}
const threadId = process.env.THREAD_ID
console.log('resuming existing thread', threadId, '(created by probe 90 in another process, with dynamicTools)')
let b = client()
await b.init()
const rs = await b.call('thread/resume', { threadId })
console.log('process B: thread/resume ->', rs.error ? 'ERROR ' + JSON.stringify(rs.error) : `OK status=${JSON.stringify(rs.result?.thread?.status)} model=${rs.result?.thread?.model} canAcceptDirectInput=${rs.result?.thread?.canAcceptDirectInput}`)
if (!rs.error) {
  const t = await b.call('turn/start', { threadId, effort: 'low', input: [{ type: 'text', text: 'Call dsh_a with x=1 exactly once, then reply with the single word DONE. If you cannot find any tool named dsh_a, reply with the single word NOTOOL.', text_elements: [] }] })
  console.log('process B: turn/start ->', t.error ? JSON.stringify(t.error) : t.result.turn.id)
  const tEnd = Date.now() + 100000
  while (!b.events.done && Date.now() < tEnd) await sleep(200)
  console.log('process B: done=', !!b.events.done)
}
b.child.kill('SIGKILL'); process.exit(0)
