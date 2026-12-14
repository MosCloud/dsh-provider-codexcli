// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Reviewer probe (rev-glm): zero-inference `thread/start` checks for dynamicTools.
// No turn is ever started, so no model request is made.
import { spawn } from 'node:child_process'

const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'notify=[]'], { stdio: ['pipe', 'pipe', 'pipe'] })
let buf = ''
const pending = new Map()
let idc = 5000
const send = o => child.stdin.write(JSON.stringify(o) + '\n')
child.stdout.on('data', d => {
  buf += d.toString()
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    if (!line.trim()) continue
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.id !== undefined && m.method === undefined) { const r = pending.get(m.id); pending.delete(m.id); if (r) r(m) }
  }
})
const call = (method, params) => new Promise((res, rej) => {
  const id = idc++
  pending.set(id, res)
  send({ id, method, params })
  setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } }, 60000)
})
const fn = (name, extra = {}) => ({ type: 'function', name, description: `desc ${name}`, inputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] }, ...extra })

async function start(label, dynamicTools, extra = {}) {
  const t0 = Date.now()
  try {
    const r = await call('thread/start', {
      model: 'gpt-6.3-astra', cwd: '/tmp/dsh-hold-probe', sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true,
      dynamicTools, ...extra,
    })
    if (r.error) console.log(`${label.padEnd(34)} ERROR ${Date.now() - t0}ms ${JSON.stringify(r.error).slice(0, 260)}`)
    else console.log(`${label.padEnd(34)} OK ${Date.now() - t0}ms`)
    return r
  } catch (e) { console.log(`${label.padEnd(34)} THROW ${e.message}`) }
}

const main = async () => {
  await call('initialize', { clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' }, capabilities: { experimentalApi: true } })
  await start('Z0 control (1 tool)', [fn('dsh_a')])
  await start('Z1 built-in collisions', ['exec_command', 'apply_patch', 'wait', 'spawn_agent', 'list_agent_models', 'request_user_input_async', 'web_search', 'sleep', 'js'].map(n => fn(n)))
  await start('Z2 DSH-style collisions', ['bash', 'wait', 'wait_agent', 'web_search', 'web_fetch', 'ask_user_question', 'todo_write'].map(n => fn(n)))
  await start('Z3 duplicate name', [fn('dsh_x'), fn('dsh_x')])
  await start('Z4 dotted/colon/space names', [fn('mcp__srv__tool'), fn('a.b'), fn('a:b'), fn('a b'), fn('a/b')])
  await start('Z5 70-char + empty name', [fn('a'.repeat(70)), fn('')])
  await start('Z6 no description', [{ type: 'function', name: 'dsh_nodesc', inputSchema: { type: 'object', properties: {} } }])
  await start('Z7 inputSchema not object', [{ type: 'function', name: 'dsh_bool', description: 'd', inputSchema: true }])
  await start('Z8 no inputSchema', [{ type: 'function', name: 'dsh_noschema', description: 'd' }])
  await start('Z9 $defs/$ref schema', [{ type: 'function', name: 'dsh_ref', description: 'd', inputSchema: { type: 'object', properties: { a: { $ref: '#/$defs/T' } }, $defs: { T: { type: 'object', properties: { b: { type: 'string' } } } } } }])
  await start('Z10 deferLoading', [fn('dsh_defer', { deferLoading: true })])
  await start('Z11 namespace spec', [{ type: 'namespace', name: 'dshns', description: 'ns', tools: [{ type: 'function', name: 'inner', description: 'd', inputSchema: { type: 'object', properties: {} } }] }])
  const big = Array.from({ length: 80 }, (_, i) => fn(`dsh_tool_${i}`, { description: 'd'.repeat(1500), inputSchema: { type: 'object', properties: Object.fromEntries(Array.from({ length: 12 }, (_, k) => [`f${k}`, { type: 'string', description: 'p'.repeat(120) }])) } }))
  await start('Z12 80 tools x ~3KB', big)
  const big2 = Array.from({ length: 300 }, (_, i) => fn(`dsh_tool_${i}`))
  await start('Z13 300 small tools', big2)
  await start('Z14 wrong type', [{ type: 'function', name: 'ok' }, { type: 'bogus', name: 'bad' }])
  child.kill('SIGKILL'); process.exit(0)
}
main().catch(e => { console.log('FAIL', e.message); child.kill('SIGKILL'); process.exit(1) })
