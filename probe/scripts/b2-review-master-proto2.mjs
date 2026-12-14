// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Reviewer probe (rev-glm, MASTER review), follow-ups. ~6 model requests.
//  P3b which handler answers when a DSH dynamic tool has the same name as a codex built-in (apply_patch)?
//  P4b two fresh threads with identical tools/instructions, 30 s apart, with the request echo captured: does the
//      first request of thread #2 hit cache, and if not, which input item first differs?
//  P5  thread/fork with new baseInstructions (excludeTurns:true) - does the fork obey the new instructions?
import { spawn } from 'node:child_process'
const T0 = Date.now(); const s = () => `+${((Date.now() - T0) / 1000).toFixed(1)}s`
const say = (...a) => console.log(s(), ...a)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'notify=[]', '-c', 'include_permissions_instructions=false', '-c', 'include_apps_instructions=false', '-c', 'include_collaboration_mode_instructions=false', '-c', 'include_environment_context=false'], { stdio: ['pipe', 'pipe', 'pipe'] })
let buf = ''; const pending = new Map(); let idc = 1000
const send = o => child.stdin.write(JSON.stringify(o) + '\n')
const ev = {}; const emit = (k, v) => { if (ev[k]) ev[k](v) }
const items = {}
child.stdout.on('data', d => {
  buf += d.toString(); let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.id !== undefined && m.method === undefined) { const r = pending.get(m.id); pending.delete(m.id); if (r) r(m); continue }
    const p = m.params ?? {}
    if (m.id !== undefined && m.method === 'item/tool/call') { emit('call:' + p.threadId, p); continue }
    if (m.id !== undefined) { send({ id: m.id, result: {} }); continue }
    if (m.method === 'thread/tokenUsage/updated') emit('usage:' + p.threadId, p.tokenUsage.last)
    if (m.method === 'turn/completed') emit('done:' + p.threadId, p.turn)
    if (m.method === 'rawResponseItem/completed') (items[p.threadId] ??= []).push(p.item)
    if (m.method === 'item/completed' && ['agentMessage', 'fileChange', 'commandExecution', 'dynamicToolCall'].includes(p.item?.type)) emit('ic:' + p.threadId + ':' + p.item.type, p.item)
    if (m.method === 'item/agentMessage/delta') emit('delta:' + p.threadId, p.delta)
    if (m.method === 'item/started' && !['userMessage', 'agentMessage', 'reasoning'].includes(p.item?.type)) say('   item/started', p.item?.type, JSON.stringify(p.item?.tool ?? p.item?.command ?? '').slice(0, 80))
  }
})
const call = (method, params) => new Promise((res, rej) => { const id = idc++; pending.set(id, res); send({ id, method, params }); setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } }, 120000) })
const waitEv = (k, ms = 120000) => new Promise(r => { ev[k] = v => { delete ev[k]; r(v) }; setTimeout(() => { if (ev[k]) { delete ev[k]; r(null) } }, ms) })
const BASE = { model: 'gpt-6.3-astra', cwd: '/tmp/dsh-hold-probe', sandbox: 'read-only', approvalPolicy: 'never' }
const fn = (name, description = `DSH tool ${name}.`) => ({ type: 'function', name, description, inputSchema: { type: 'object', properties: { x: { type: 'string', description: 'argument' } }, required: ['x'] } })
async function start(threadId, text) {
  let txt = ''
  ev['delta:' + threadId] = d => { txt += d }
  const u = waitEv('usage:' + threadId, 150000); const d = waitEv('done:' + threadId)
  await call('turn/start', { threadId, effort: 'low', input: [{ type: 'text', text, text_elements: [] }] })
  const done = await d
  await sleep(1500)
  delete ev['delta:' + threadId]
  return { text: txt, status: done?.status, error: done?.error, usage: await u }
}
await call('initialize', { clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' }, capabilities: { experimentalApi: true } })

// ---------- P3b
{
  const th = await call('thread/start', { ...BASE, ephemeral: true, baseInstructions: 'You are a tool-calling harness. When asked, call the apply_patch tool exactly once with x set to "hello", then reply with the single word DONE. If the tool fails, reply with the single word FAILED.', dynamicTools: [fn('apply_patch', 'DSH-side patch tool taking an object with field x.')] })
  const id = th.result.thread.id
  const got = {}
  ev['call:' + id] = v => { got.call = v }
  ev['ic:' + id + ':fileChange'] = v => { got.fileChange = v }
  ev['ic:' + id + ':dynamicToolCall'] = v => { got.failedTool = { status: v.status, success: v.success } }
  child.stdout.on('data', () => {})
  const p = start(id, 'Call apply_patch with x="hello" now, then reply DONE.')
  const firstP = (async () => {
    const out = []
    for (let t = 0; t < 90; t += 0.5) {
      if (got.call) return 'dsh item/tool/call ' + JSON.stringify(got.call.arguments)
      if (got.fileChange) return 'native fileChange item (codex built-in apply_patch ran)'
      if (got.failedTool) return 'dynamicToolCall item completed: ' + JSON.stringify(got.failedTool)
      await sleep(500)
    }
    return 'none within 45s'
  })()
  const first = await firstP
  say('[P3b] first observable ->', first)
  if (first.startsWith('dsh item/tool/call')) { send({ id: got.call.id, result: { contentItems: [{ type: 'inputText', text: 'patched' }], success: true } }) }
  const r = await p
  say('[P3b] outcome ->', JSON.stringify(r.text).slice(0, 160), r.status, JSON.stringify(r.error ?? null))
  say('[P3b] items seen ->', JSON.stringify([...new Set((items[id] ?? []).map(i => i.type))]))
  delete ev['call:' + id]; delete ev['ic:' + id + ':fileChange']; delete ev['ic:' + id + ':dynamicToolCall']
}

// ---------- P4b
{
  const tools = Array.from({ length: 30 }, (_, i) => fn(`dsh_tool_${i}`, `Executes operation ${i} on the workspace. Use this when the user asks for operation ${i}. It accepts a small set of parameters and returns structured output.`))
  const base = 'Answer with the single word OK. Never call tools.'
  const echoes = []
  for (const k of [1, 2]) {
    if (k === 2) await sleep(30000)
    const th = await call('thread/start', { ...BASE, ephemeral: true, experimentalRawEvents: true, baseInstructions: base, dynamicTools: tools })
    const id = th.result.thread.id; items[id] = []
    const r = await start(id, 'Reply with the single word OK.')
    say(`[P4b] fresh thread #${k}: input=${r.usage?.inputTokens} cached=${r.usage?.cachedInputTokens} status=${r.status}`)
    echoes.push(items[id])
  }
  const sig = it => it.type + ':' + JSON.stringify(it).length
  let i = 0; while (i < Math.min(echoes[0].length, echoes[1].length) && JSON.stringify(echoes[0][i]) === JSON.stringify(echoes[1][i])) i++
  say(`[P4b] echo item counts: ${echoes[0].length} vs ${echoes[1].length}; first differing item index = ${i}`)
  if (i < echoes[0].length) { say('[P4b]   #1 ->', JSON.stringify(echoes[0][i]).slice(0, 420)); say('[P4b]   #2 ->', JSON.stringify(echoes[1][i]).slice(0, 420)) }
  if (i > 0) say('[P4b] identical prefix item types:', JSON.stringify(echoes[0].slice(0, i).map(x => x.type)))
}

// ---------- P5
{
  const a = await call('thread/start', { ...BASE, ephemeral: false, baseInstructions: 'You must always answer with the single word ALPHA and nothing else.' })
  const idA = a.result.thread.id
  const r1 = await start(idA, 'Say your word.')
  say('[P5] parent turn ->', JSON.stringify(r1.text), r1.status)
  await sleep(3000)
  const fk = await call('thread/fork', { threadId: idA, ephemeral: true, excludeTurns: true, baseInstructions: 'You must always answer with the single word BRAVO and nothing else.' })
  if (fk.error) say('[P5] fork error', JSON.stringify(fk.error))
  else {
    const idF = fk.result.thread.id
    say('[P5] fork ->', idF.slice(0, 8), 'forkedFromId=', fk.result.thread.forkedFromId?.slice(0, 8), 'historyMode=', fk.result.thread.historyMode)
    const r2 = await start(idF, 'Say your word.')
    say('[P5] fork turn (baseInstructions=BRAVO) ->', JSON.stringify(r2.text), r2.status, 'usage', JSON.stringify(r2.usage))
  }
}
child.kill('SIGKILL'); process.exit(0)
