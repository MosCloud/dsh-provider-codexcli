// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Reviewer probe (rev-glm): how does an upstream transport failure surface on a turn?
// Zero quota: chatgpt_base_url points at a closed local port (connection refused, never a 401,
// so the CLI's 401-recovery / token rotation is NOT triggered).
import { spawn } from 'node:child_process'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'notify=[]', '-c', 'chatgpt_base_url="http://127.0.0.1:9"'], { stdio: ['pipe', 'pipe', 'pipe'] })
const T0 = Date.now(); const s = () => `+${((Date.now() - T0) / 1000).toFixed(2)}s`
let buf = ''; const pending = new Map(); let idc = 1
const send = o => child.stdin.write(JSON.stringify(o) + '\n')
child.stderr.on('data', d => { const t = d.toString().trim(); if (t && !/models_manager/.test(t)) console.log(s(), 'STDERR', t.slice(0, 220)) })
child.stdout.on('data', d => {
  buf += d.toString(); let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.id !== undefined && m.method === undefined) { const r = pending.get(m.id); pending.delete(m.id); if (r) r(m); continue }
    if (m.id !== undefined) { send({ id: m.id, result: {} }); continue }
    const p = m.params ?? {}
    if (['thread/tokenUsage/updated', 'account/rateLimits/updated', 'turn/moderationMetadata', 'thread/status/changed', 'thread/started', 'mcpServer/startupStatus/updated', 'thread/settings/updated', 'remoteControl/status/changed', 'account/updated'].includes(m.method)) continue
    if (m.method === 'item/started' || m.method === 'item/completed') { if (p.item?.type === 'userMessage') continue; console.log(s(), m.method, p.item?.type, JSON.stringify(p.item?.text ?? '').slice(0, 120)); continue }
    if (m.method === 'turn/completed') console.log(s(), 'turn/completed', p.turn.status, JSON.stringify(p.turn.error))
    else if (m.method === 'error') console.log(s(), 'error willRetry=', p.willRetry, JSON.stringify(p.error).slice(0, 420))
    else console.log(s(), 'notify', m.method)
  }
})
const call = (method, params) => new Promise((res, rej) => { const id = idc++; pending.set(id, res); send({ id, method, params }); setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } }, 120000) })
await call('initialize', { clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' }, capabilities: { experimentalApi: true } })
const g = await call('getAuthStatus', { includeToken: false, refreshToken: false })
console.log(s(), 'getAuthStatus ->', JSON.stringify(g.result ?? g.error))
const th = await call('thread/start', { model: 'gpt-6.3-astra', cwd: '/tmp/dsh-hold-probe', sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true, baseInstructions: 'Answer briefly.' })
console.log(s(), 'thread/start ->', th.error ? JSON.stringify(th.error) : 'OK')
const t = await call('turn/start', { threadId: th.result.thread.id, effort: 'low', input: [{ type: 'text', text: 'say OK', text_elements: [] }] })
console.log(s(), 'turn/start ->', t.error ? JSON.stringify(t.error) : 'OK status=' + t.result.turn.status)
await sleep(150000)
const rd = await call('thread/read', { threadId: th.result.thread.id }).catch(e => ({ error: e.message }))
console.log(s(), 'thread/read ->', JSON.stringify(rd.result?.thread?.status ?? rd.error))
child.kill('SIGKILL'); process.exit(0)
