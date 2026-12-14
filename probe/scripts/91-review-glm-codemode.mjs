// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Reviewer probe (rev-glm): can code mode be switched off so that dynamicTools are
// advertised as plain function tools (no `functions.exec` wrapper, hence no 30 s exec yield)?
// Each variant starts one turn with experimentalRawEvents and interrupts the turn as soon as
// the request's `additional_tools` item is echoed back, to keep the token cost minimal.
import { spawn } from 'node:child_process'

const VARIANTS = {
  baseline: [],
  'disable-code_mode': ['--disable', 'code_mode'],
  'disable-code_mode_only': ['--disable', 'code_mode_only'],
  'disable-both': ['--disable', 'code_mode', '--disable', 'code_mode_only'],
  'cfg-features.code_mode=false': ['-c', 'features.code_mode=false'],
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

async function run(name, extra) {
  const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'notify=[]', ...extra], { stdio: ['pipe', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', d => { stderr += d.toString() })
  let buf = ''
  const pending = new Map()
  let idc = 1
  const send = o => child.stdin.write(JSON.stringify(o) + '\n')
  const call = (method, params) => new Promise((res, rej) => {
    const id = idc++
    pending.set(id, res)
    send({ id, method, params })
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } }, 60000)
  })
  let sawTools = null
  let sawExecCall = false
  child.stdout.on('data', d => {
    buf += d.toString()
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1)
      if (!line.trim()) continue
      let m; try { m = JSON.parse(line) } catch { continue }
      if (m.id !== undefined && m.method === undefined) { const r = pending.get(m.id); pending.delete(m.id); if (r) r(m); continue }
      if (m.id !== undefined && m.method !== undefined) { send({ id: m.id, result: { contentItems: [{ type: 'inputText', text: 'x' }], success: true } }); continue }
      const p = m.params ?? {}
      if (m.method === 'rawResponseItem/completed' && p.item?.type === 'additional_tools' && !sawTools) {
        sawTools = p.item.tools
      }
      if (m.method === 'rawResponseItem/completed' && p.item?.type === 'custom_tool_call') sawExecCall = true
      if (m.method === 'item/started' && p.item?.type === 'dynamicToolCall') {
        console.log(`   dynamicToolCall dispatched: tool=${p.item.tool} id=${p.item.id}`)
      }
    }
  })
  try {
    await call('initialize', { clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' }, capabilities: { experimentalApi: true } })
    const th = await call('thread/start', {
      model: 'gpt-6.3-astra', cwd: '/tmp/dsh-hold-probe', sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true,
      experimentalRawEvents: true,
      baseInstructions: 'You are a tool-calling harness under test. Call the requested tool, then reply DONE.',
      dynamicTools: [
        { type: 'function', name: 'dsh_a', description: 'Tool A.', inputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } },
        { type: 'function', name: 'dsh_b', description: 'Tool B.', inputSchema: { type: 'object', properties: { y: { type: 'string' } }, required: ['y'] } },
      ],
    })
    if (th.error) { console.log(`[${name}] thread/start error: ${JSON.stringify(th.error)}`); child.kill('SIGKILL'); return }
    const threadId = th.result.thread.id
    const t = await call('turn/start', { threadId, effort: 'low', input: [{ type: 'text', text: 'Call dsh_a with x=1 once, then reply with the single word DONE.', text_elements: [] }] })
    const turnId = t.result?.turn?.id
    // wait (max 45 s) until the tools echo is seen and the model answered something
    const tEnd = Date.now() + 45000
    while (Date.now() < tEnd && !(sawTools && (sawExecCall || Date.now() > tEnd - 20000))) await sleep(100)
    await call('turn/interrupt', { threadId, turnId }).catch(() => {})
    await sleep(500)
    if (!sawTools) { console.log(`[${name}] no additional_tools echo seen`); }
    else {
      const summary = sawTools.flatMap(ns => (ns.tools ?? []).map(x => `${ns.name}.${x.name}(${x.type})`))
      const hasExec = summary.some(x => /\.exec\(/.test(x))
      const dshTop = summary.filter(x => /dsh_[ab]/.test(x))
      console.log(`[${name}] tools=${summary.join(' ')} | exec-wrapper=${hasExec} | dynamic-as-top-level=${dshTop.join(',') || 'none'} | model-used-exec=${sawExecCall}`)
    }
    const errLines = stderr.split('\n').filter(l => /error|unknown|invalid/i.test(l)).slice(0, 3)
    if (errLines.length) console.log(`   stderr: ${errLines.join(' | ').slice(0, 400)}`)
  } catch (e) { console.log(`[${name}] FAILED: ${e.message.slice(0, 200)} | stderr: ${stderr.slice(-300).replace(/\n/g, ' ')}`) }
  child.kill('SIGKILL')
}

const only = process.env.VARIANT
for (const [name, extra] of Object.entries(VARIANTS)) {
  if (only && name !== only) continue
  await run(name, extra)
}
process.exit(0)
