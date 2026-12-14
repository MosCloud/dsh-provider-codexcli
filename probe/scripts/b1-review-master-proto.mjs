// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Reviewer probe (rev-glm, MASTER review). 5 model requests total.
//  P3  what does the model actually see when DSH tools are named like codex built-ins (shadowing evidence)?
//  P4  do two fresh threads with an IDENTICAL dynamicTools prefix share prompt cache on their first request?
//  P5  does thread/fork with a new baseInstructions take effect on the fork (cheaper than new thread + transcript)?
import { spawn } from 'node:child_process'
const T0 = Date.now(); const s = () => `+${((Date.now() - T0) / 1000).toFixed(1)}s`
const say = (...a) => console.log(s(), ...a)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'notify=[]', '-c', 'include_permissions_instructions=false', '-c', 'include_apps_instructions=false', '-c', 'include_collaboration_mode_instructions=false', '-c', 'include_environment_context=false'], { stdio: ['pipe', 'pipe', 'pipe'] })
let buf = ''; const pending = new Map(); let idc = 1000
const send = o => child.stdin.write(JSON.stringify(o) + '\n')
const ev = {}
const emit = (k, v) => { if (ev[k]) ev[k](v) }
child.stdout.on('data', d => {
  buf += d.toString(); let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.id !== undefined && m.method === undefined) { const r = pending.get(m.id); pending.delete(m.id); if (r) r(m); continue }
    const p = m.params ?? {}
    if (m.id !== undefined) { send({ id: m.id, result: { contentItems: [{ type: 'inputText', text: 'x' }], success: true } }); continue }
    if (m.method === 'thread/tokenUsage/updated') emit('usage:' + p.threadId, p.tokenUsage.last)
    if (m.method === 'turn/completed') { emit('done:' + p.threadId, p.turn); if (p.threadId === cur) curText = JSON.stringify(p.turn.items?.at(-1)?.text ?? '') }
    if (m.method === 'rawResponseItem/completed' && p.item?.type === 'additional_tools') emit('tools:' + p.threadId, p.item)
    if (m.method === 'item/completed' && p.item?.type === 'agentMessage') emit('text:' + p.threadId, p.item.text)
  }
})
let cur = null, curText = ''
const call = (method, params) => new Promise((res, rej) => { const id = idc++; pending.set(id, res); send({ id, method, params }); setTimeout(() => { if (pending.has(id)); { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } } }, 120000) })
const waitEv = (k, ms = 120000) => new Promise(r => { ev[k] = v => { delete ev[k]; r(v) }; setTimeout(() => { if (ev[k]) { delete ev[k]; r(null) } }, ms) })
const BASE = { model: 'gpt-6.3-astra', cwd: '/tmp/dsh-hold-probe', sandbox: 'read-only', approvalPolicy: 'never' }
const fn = (name, description = `DSH tool ${name}.`) => ({ type: 'function', name, description, inputSchema: { type: 'object', properties: { x: { type: 'string', description: 'argument' } }, required: ['x'] } })
async function turn(threadId, text) {
  cur = threadId; curText = ''
  const u = waitEv('usage:' + threadId, 90000); const d = waitEv('done:' + threadId)
  await call('turn/start', { threadId, effort: 'low', input: [{ type: 'text', text, text_elements: [] }] })
  const t = await waitEv('text:' + threadId, 90000); const done = await d
  return { text: t, status: done?.status, usage: await u }
}
await call('initialize', { clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' }, capabilities: { experimentalApi: true } })

// ---------- P3
{
  const names = ['web_search', 'wait_agent', 'apply_patch', 'exec_command', 'view_image', 'write_stdin', 'clock__curr_time', 'list_mcp_resources']
  const th = await call('thread/start', { ...BASE, ephemeral: true, experimentalRawEvents: true, baseInstructions: 'Answer with the single word OK. Never call tools.', dynamicTools: names.map(n => fn(n, `DSH-side tool named ${n}.`)) })
  const id = th.result.thread.id
  const toolsP = waitEv('tools:' + id, 120000)
  const r = await turn(id, 'Reply with the single word OK.')
  const item = await toolsP
  say('[P3] turn ->', r.text, r.status)
  if (item) {
    const execT = item.tools.flatMap(ns => ns.tools ?? []).find(t => t.name === 'exec')
    const desc = execT?.description ?? ''
    const headers = [...desc.matchAll(/^### `?([^\n`]+)`?\s*$/gm)].map(m => m[1])
    const decls = [...desc.matchAll(/tools\.\{?\s*([A-Za-z0-9_.]+)/g)].map(m => m[1])
    const toolsObj = [...desc.matchAll(/tools\.([A-Za-z0-9_]+)\(/g)].map(m => m[1])
    const dup = names.filter(n => headers.filter(h => h.trim() === n).length > 1)
    say('[P3] exec description length', desc.length)
    say('[P3] ### headers:', JSON.stringify(headers))
    say('[P3] declare tools.X names:', JSON.stringify([...new Set(decls)]))
    say('[P3] DSH names with DUPLICATE declaration headers:', JSON.stringify(dup))
    for (const n of ['web_search', 'apply_patch', 'wait_agent']) {
      const idx = [...desc.matchAll(new RegExp('^### `?(' + n + ')`?\\s*$', 'gm'))].map(m => m.index)
      for (const i of idx) say(`[P3]   ${n} @${i}:`, JSON.stringify(desc.slice(i, i + 260)))
    }
    const ns = item.tools.map(ns => ({ name: ns.name, n: (ns.tools ?? []).length, names: (ns.tools ?? []).map(t => t.name).slice(0, 20) }))
    say('[P3] namespaces:', JSON.stringify(ns))
  } else say('[P3] no additional_tools echo captured')
}

// ---------- P4
{
  const tools = Array.from({ length: 30 }, (_, i) => fn(`dsh_tool_${i}`, `Executes operation ${i} on the workspace. Use this when the user asks for operation ${i}. It accepts a small set of parameters and returns structured output.`))
  const base = 'Answer with the single word OK. Never call tools.'
  const res = []
  for (const k of [1, 2]) {
    const th = await call('thread/start', { ...BASE, ephemeral: true, baseInstructions: base, dynamicTools: tools })
    const id = th.result.thread.id
    const r = await turn(id, 'Reply with the single word OK.')
    await sleep(1500)
    res.push(r.usage)
    say(`[P4] fresh thread #${k} (identical 30 tools): input=${r.usage?.inputTokens} cached=${r.usage?.cachedInputTokens} text=${r.text} status=${r.status}`)
  }
  say('[P4] cross-thread prefix cache on first request: thread#2 cached =', res[1]?.cachedInputTokens, 'of', res[1]?.inputTokens)
}

// ---------- P5
{
  const a = await call('thread/start', { ...BASE, ephemeral: false, baseInstructions: 'You must always answer with the single word ALPHA and nothing else.' })
  const idA = a.result.thread.id
  const r1 = await turn(idA, 'Say your word.')
  say('[P5] parent turn ->', JSON.stringify(r1.text), r1.status)
  await sleep(2500)
  const fk = await call('thread/fork', { threadId: idA, ephemeral: true, baseInstructions: 'You must always answer with the single word BRAVO and nothing else.' })
  if (fk.error) say('[P5] fork error', JSON.stringify(fk.error))
  else {
    const idF = fk.result.thread.id
    say('[P5] fork ->', idF.slice(0, 8), 'forkedFromId=', fk.result.thread.forkedFromId?.slice(0, 8))
    const r2 = await turn(idF, 'Say your word.')
    say('[P5] fork turn (new baseInstructions=BRAVO) ->', JSON.stringify(r2.text), r2.status, 'usage', JSON.stringify(r2.usage))
  }
}
child.kill('SIGKILL'); process.exit(0)
