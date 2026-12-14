// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Probe: does codex issue MULTIPLE item/tool/call requests for one assistant
// message (parallel tool calls), and does it block until all are answered?
// This decides the adapter's bookkeeping: end the stream after the assistant
// message completes with >=1 pending call, then answer all pending on resume.
import { spawn } from 'node:child_process'

const t0 = Date.now()
const s = () => `+${((Date.now() - t0) / 1000).toFixed(1)}s`

const child = spawn('codex', [
  'app-server', '--listen', 'stdio://',
  '--disable', 'plugins', '--disable', 'hooks', '--disable', 'apps',
  '--disable', 'memories', '--disable', 'browser_use', '--disable', 'computer_use',
  '-c', 'notify=[]',
  '-c', 'include_permissions_instructions=false',
  '-c', 'include_apps_instructions=false',
  '-c', 'include_collaboration_mode_instructions=false',
  '-c', 'include_environment_context=false',
], { stdio: ['pipe', 'pipe', 'pipe'] })

let buf = ''
const pending = new Map()
const held = []
const send = (o) => child.stdin.write(JSON.stringify(o) + '\n')

child.stdout.on('data', (d) => {
  buf += d.toString()
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    if (!line.trim()) continue
    let m; try { m = JSON.parse(line) } catch { continue }

    if (m.method && m.id !== undefined) {
      if (m.method === 'item/tool/call') {
        held.push(m)
        console.log(s(), `HELD #${held.length}`, m.params.tool, JSON.stringify(m.params.arguments), 'callId=', m.params.callId.slice(0, 12))
        // Answer only after a beat, so we can observe whether more arrive first.
        setTimeout(() => {
          if (held.length === 1) {
            console.log(s(), 'answering the only held call')
            send({ id: m.id, result: { contentItems: [{ type: 'inputText', text: 'R' + m.params.tool }], success: true } })
          }
        }, 4000)
        continue
      }
      console.log(s(), 'SERVER-REQUEST', m.method)
      send({ id: m.id, result: {} })
      continue
    }

    if (m.id !== undefined) {
      const r = pending.get(m.id); pending.delete(m.id); if (r) r(m); continue
    }

    const p = m.params ?? {}
    if (m.method === 'item/agentMessage/delta') process.stdout.write(p.delta)
    else if (m.method === 'item/started' && p.item?.type !== 'userMessage') console.log(s(), 'item/started', p.item?.type, p.item?.tool ?? '')
    else if (m.method === 'turn/completed') console.log('\n' + s(), 'TURN', p.turn?.status, 'items=', p.turn?.items?.length)
    else if (m.method === 'thread/tokenUsage/updated') { const l = p.tokenUsage?.last; console.log(s(), 'USAGE', l?.inputTokens, l?.outputTokens, 'cached', l?.cachedInputTokens) }
  }
})
child.stderr.on('data', (d) => { const t = d.toString().trim(); if (t) console.log(s(), 'STDERR', t.slice(0, 120)) })

const call = (method, params) => new Promise((res, rej) => {
  const id = Math.floor(Math.random() * 1e9)
  pending.set(id, res)
  send({ id, method, params })
  setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } }, 180000)
})

const main = async () => {
  await call('initialize', { clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' }, capabilities: { experimentalApi: true } })
  const th = await call('thread/start', {
    model: 'gpt-6.3-astra',
    cwd: '/tmp/dsh-hold-probe',
    sandbox: 'read-only',
    approvalPolicy: 'never',
    baseInstructions: 'You have exactly two tools: dsh_a and dsh_b. When told to call both, call BOTH in the same response, in parallel. Never use any other tool. Then reply DONE.',
    dynamicTools: [
      { type: 'function', name: 'dsh_a', description: 'Tool A.', inputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } },
      { type: 'function', name: 'dsh_b', description: 'Tool B.', inputSchema: { type: 'object', properties: { y: { type: 'string' } }, required: ['y'] } },
    ],
  })
  const threadId = th.result.thread.id
  console.log(s(), 'thread', threadId)

  await call('turn/start', { threadId, effort: 'low', input: [{ type: 'text', text: 'Call dsh_a with x=1 and dsh_b with y=2, both at once. Then say DONE.' }] })

  await new Promise(r => setTimeout(r, 90000))
  console.log('\n', s(), 'held total =', held.length)
  child.kill('SIGKILL'); process.exit(0)
}
main().catch(e => { console.error('FAIL', e); child.kill('SIGKILL'); process.exit(1) })
