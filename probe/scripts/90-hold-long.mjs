// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Decisive probe: hold the item/tool/call server-request open for N seconds,
// then answer. If the turn continues, a DSH adapter can pause mid-turn,
// surrender the tool call to DSH's own agent loop, and resume on the next
// adapter stream() call.
import { spawn } from 'node:child_process'

const HOLD_MS = Number(process.env.HOLD_MS ?? 180000)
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
const send = (o) => child.stdin.write(JSON.stringify(o) + '\n')

child.stdout.on('data', (d) => {
  buf += d.toString()
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    if (!line.trim()) continue
    let m; try { m = JSON.parse(line) } catch { continue }

    // Server -> client request
    if (m.method && m.id !== undefined) {
      if (m.method === 'item/tool/call') {
        console.log(s(), 'HOLDING item/tool/call', m.params.tool, JSON.stringify(m.params.arguments))
        console.log(s(), '  -> not answering for', HOLD_MS, 'ms (simulating DSH taking over the loop)')
        setTimeout(() => {
          console.log(s(), 'RESUMING: answering held tool call with DSH-side result')
          send({
            id: m.id,
            result: {
              contentItems: [{ type: 'inputText', text: 'DSH-EXECUTED-OK' }],
              success: true,
            },
          })
        }, HOLD_MS)
        continue
      }
      // Any other server request: answer benignly so the turn cannot hang.
      console.log(s(), 'SERVER-REQUEST', m.method)
      send({ id: m.id, result: {} })
      continue
    }

    if (m.id !== undefined) {
      const r = pending.get(m.id); pending.delete(m.id)
      if (r) r(m)
      continue
    }

    const p = m.params ?? {}
    if (m.method === 'item/agentMessage/delta') process.stdout.write(p.delta)
    else if (m.method === 'turn/completed') { console.log('\n' + s(), 'TURN completed status=', p.turn?.status) }
    else if (m.method === 'thread/tokenUsage/updated') {
      const l = p.tokenUsage?.last
      console.log(s(), 'USAGE in/out/cached=', l?.inputTokens, l?.outputTokens, l?.cachedInputTokens)
    } else if (m.method === 'item/started' && p.item?.type !== 'userMessage') {
      console.log(s(), 'item/started', p.item?.type, p.item?.tool ?? '')
    }
  }
})
child.stderr.on('data', (d) => {
  const t = d.toString().trim()
  if (t) console.log(s(), 'STDERR', t.slice(0, 160))
})

const call = (method, params) => new Promise((res, rej) => {
  const id = Math.floor(Math.random() * 1e9)
  pending.set(id, res)
  send({ id, method, params })
  setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } }, 180000)
})

const main = async () => {
  await call('initialize', {
    clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' },
    capabilities: { experimentalApi: true },
  })
  console.log(s(), 'initialized')

  const th = await call('thread/start', {
    model: 'gpt-6.3-astra',
    cwd: '/tmp/dsh-hold-probe',
    sandbox: 'read-only',
    approvalPolicy: 'never',
    baseInstructions: 'You have exactly one tool: dsh_echo. When asked to echo, call it. Never use any other tool. After the tool returns, reply with the single word DONE.',
    dynamicTools: [{
      type: 'function',
      name: 'dsh_echo',
      description: 'Echo text back to the caller.',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    }],
  })
  console.log(s(), "thread/start RAW", JSON.stringify(th).slice(0,600))
  const threadId = th.result?.thread?.id
  console.log(s(), 'thread', threadId)

  await call('turn/start', {
    threadId,
    effort: 'low',
    input: [{ type: 'text', text: 'Echo "hello" with dsh_echo, then say DONE.' }],
  })

  // Wait long enough to cover the hold plus completion.
  await new Promise(r => setTimeout(r, HOLD_MS + 60000))
  console.log('\n', s(), '=== done, killing ===')
  child.kill('SIGKILL')
  process.exit(0)
}

main().catch(e => { console.error('FAIL', e); child.kill('SIGKILL'); process.exit(1) })
