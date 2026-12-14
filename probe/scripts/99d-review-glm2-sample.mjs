// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Round-2 reviewer probe (rev-glm): is thread/sample usable for the no-tool chat route?
// Checks: needs a finished source turn; streaming notification; whether the prompt/response is
// persisted into thread history (multi-turn memory); usage fields.
import { spawn } from 'node:child_process'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'notify=[]', '-c', 'include_permissions_instructions=false', '-c', 'include_environment_context=false'], { stdio: ['pipe', 'pipe', 'pipe'] })
let buf = ''; const pending = new Map(); let idc = 1; let sampleText = ''
const send = o => child.stdin.write(JSON.stringify(o) + '\n')
child.stdout.on('data', d => {
  buf += d.toString(); let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue
    let m; try { m = JSON.parse(l) } catch { continue }
    if (m.id !== undefined && m.method === undefined) { const r = pending.get(m.id); pending.delete(m.id); if (r) r(m); continue }
    if (m.id !== undefined) { send({ id: m.id, result: {} }); continue }
    if (m.method === 'thread/sample/textDelta') sampleText += m.params?.delta ?? ''
    if (m.method === 'thread/started' || /sample/.test(m.method)) console.log('  notify', m.method, JSON.stringify(m.params).slice(0, 160))
  }
})
const call = (method, params) => new Promise((res, rej) => { const id = idc++; pending.set(id, res); send({ id, method, params }); setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } }, 150000) })
const brief = r => r.error ? 'ERROR ' + JSON.stringify(r.error).slice(0, 200) : JSON.stringify({ ...r.result, inputTokens: Number(r.result?.inputTokens), outputTokens: Number(r.result?.outputTokens), cachedInputTokens: Number(r.result?.cachedInputTokens) })
const done = () => new Promise(r => { sampleText = ''; child.stdout.on('data', function h(d) { if (turnStatus) { child.stdout.off('data', h); r() } }) })
let turnStatus = null
child.stdout.on('data', d => { for (const l of d.toString().split('\n')) { if (!l.includes('"turn/completed"')) continue; try { turnStatus = JSON.parse(l).params.turn.status } catch {} } })
await call('initialize', { clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' }, capabilities: { experimentalApi: true } })
const th = await call('thread/start', { model: 'gpt-6.3-astra', cwd: '/tmp/dsh-hold-probe', sandbox: 'read-only', approvalPolicy: 'never', ephemeral: false, baseInstructions: 'You are a memory test harness. Answer each question in at most six words.' })
const threadId = th.result.thread.id
console.log('[0] sample on a thread with NO turn ->', brief(await call('thread/sample', { threadId, expectedTurnId: 'none', prompt: 'say OK', stream: true })))
turnStatus = null
const t1 = await call('turn/start', { threadId, effort: 'low', input: [{ type: 'text', text: 'Remember the codeword ZEBRA. Reply with the single word OK.', text_elements: [] }] })
await done()
const turn1 = t1.result.turn.id
console.log('[1] turn1', turn1, turnStatus)
sampleText = ''
const s1 = await call('thread/sample', { threadId, expectedTurnId: turn1, prompt: 'What codeword did I give you? One word.', stream: true })
console.log('[2] sample#1 ->', brief(s1), 'streamedText=', JSON.stringify(sampleText))
sampleText = ''
const s2 = await call('thread/sample', { threadId, expectedTurnId: s1.result?.sourceTurnId ?? turn1, prompt: 'What was your answer to my previous question? One word.', stream: true })
console.log('[3] sample#2 (memory of sample#1?) ->', brief(s2), 'streamedText=', JSON.stringify(sampleText))
turnStatus = null
await call('turn/start', { threadId, effort: 'low', input: [{ type: 'text', text: 'How many questions have I asked you in this conversation? Answer with a number only.', text_elements: [] }] })
await done()
const tl = await call('thread/turns/list', { threadId, limit: 10 })
console.log('[5] turns/list ->', JSON.stringify((tl.result?.data ?? []).map(t => ({ id: t.id.slice(-6), status: t.status, items: (t.items ?? []).map(x => x.type + ':' + String(x.text ?? '').slice(0, 40)) }))).slice(0, 600))
child.kill('SIGKILL'); process.exit(0)
