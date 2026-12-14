// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Review probe (1 turn, low effort): the experiment MASTER's §13 does NOT contain.
// Question: with the `// @exec: {"yield_time_ms": ...}` pragma, how long can a
// dynamic tool call be left unanswered before answering no longer resumes the turn?
// Prior evidence: 45s and 75s resume fine (review-glm2-pragma*.log); 660s fails
// (review-glm-hold.log). 300s is the untested middle, and it decides whether DSH
// bash tools (5-min default) can use the pause/resume main path at all.
//
// Usage: HOLD_MS=300000 node a3-review-master-longhold.mjs
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'

const HOLD_MS = Number(process.env.HOLD_MS ?? 300000)
const SCRATCH = '/tmp/dsh-review-longhold'
mkdirSync(SCRATCH, { recursive: true })
const T0 = Date.now()
const s = () => `+${((Date.now() - T0) / 1000).toFixed(2)}s`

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

const log = []
const say = (...a) => { const line = a.join(' '); log.push(line); console.log(s(), line) }

let buf = ''
const pending = new Map()
const held = []
let holdStartMs = 0
let resumedAtMs = 0
let completed = null
let flushesDuringHold = 0
const events = []

child.stdout.on('data', (d) => {
  buf += d.toString()
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    if (!line.trim()) continue
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.id !== undefined && m.method === undefined) {
      const p = pending.get(m.id); pending.delete(m.id); if (p) p(m); continue
    }
    if (m.id !== undefined && m.method) {
      // server->client request
      if (m.method === 'item/tool/call') {
        held.push(m)
        holdStartMs = Date.now()
        say(`TOOL-CALL callId=${m.params.callId} tool=${m.params.tool} namespace=${m.params.namespace} args=${JSON.stringify(m.params.arguments)}`)
        say(`HOLDING ${HOLD_MS} ms (answering at ${new Date(holdStartMs + HOLD_MS).toISOString()})`)
        setTimeout(() => {
          resumedAtMs = Date.now()
          say(`RESUME answering callId=${m.params.callId} heldFor=${resumedAtMs - holdStartMs} ms`)
          child.stdin.write(JSON.stringify({
            id: m.id,
            result: { contentItems: [{ type: 'inputText', text: 'hello' }], success: true },
          }) + '\n')
        }, HOLD_MS)
        continue
      }
      say('SERVER-REQUEST', m.method)
      child.stdin.write(JSON.stringify({ id: m.id, result: {} }) + '\n')
      continue
    }
    const p = m.params ?? {}
    events.push({ t: Date.now() - T0, method: m.method, params: p })
    if (m.method === 'rawResponseItem/completed') {
      const it = p.item ?? p
      if (it.type === 'custom_tool_call') say('RAW custom_tool_call', JSON.stringify(it.input ?? it.arguments ?? '').slice(0, 300))
      if (it.type === 'custom_tool_call_output') say('RAW custom_tool_call_output', JSON.stringify(it.output ?? '').slice(0, 200))
      if (it.type === 'function_call') say('RAW function_call', it.name, JSON.stringify(it.arguments ?? '').slice(0, 200))
    }
    if (m.method === 'item/agentMessage/delta') process.stdout.write(p.delta)
    if (m.method === 'item/started' && p.item && p.item.type !== 'userMessage') say('item/started', p.item.type, p.item.tool ?? '')
    if (m.method === 'item/completed' && p.item?.type === 'dynamicToolCall') say('item/completed dynamicToolCall status=' + p.item.status + ' success=' + p.item.success)
    if (m.method === 'thread/tokenUsage/updated') {
      const last = p.tokenUsage?.last
      const duringHold = holdStartMs && Date.now() < holdStartMs + HOLD_MS
      if (duringHold) flushesDuringHold++
      say(`USAGE in=${last?.inputTokens} out=${last?.outputTokens} cached=${last?.cachedInputTokens}${duringHold ? ' [DURING HOLD]' : ''}`)
    }
    if (m.method === 'turn/completed') { completed = p.turn; say('TURN/COMPLETED status=' + p.turn?.status + ' error=' + JSON.stringify(p.turn?.error)) }
    if (m.method === 'error') say('ERROR NOTIFICATION', JSON.stringify(p).slice(0, 300))
  }
})
let stderr = ''
child.stderr.on('data', (d) => { const t = d.toString(); stderr += t; for (const l of t.split('\n')) if (l.includes('ERROR')) say('STDERR', l.slice(0, 150)) })

const call = (method, params, ms = 120000) => new Promise((res) => {
  const id = Math.floor(Math.random() * 1e9)
  pending.set(id, res)
  child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
  setTimeout(() => { if (pending.has(id)) { pending.delete(id); res({ __timeout: true }) } }, ms)
})

const BASE = [
  'You are a coding agent with exactly one tool: dsh_echo.',
  'Every tool call MUST go through code mode: write a small JavaScript snippet in a code block that awaits the tool,',
  'and put this exact line as the FIRST line of that snippet:',
  '// @exec: {"yield_time_ms": 600000}',
  'Never call any other tool. After the tool returns, reply with the single word DONE.',
].join(' ')

const main = async () => {
  say('init', JSON.stringify(await call('initialize', {
    clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' },
    capabilities: { experimentalApi: true },
  })))
  const th = await call('thread/start', {
    model: 'gpt-6.3-astra',
    cwd: SCRATCH,
    sandbox: 'read-only',
    approvalPolicy: 'never',
    baseInstructions: BASE,
    dynamicTools: [{
      type: 'function',
      name: 'dsh_echo',
      description: 'Echo text back to the caller.',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    }],
  })
  const threadId = th?.result?.thread?.id
  say('thread', threadId, 'err=', JSON.stringify(th?.error ?? null))
  if (!threadId) { child.kill('SIGKILL'); return }

  const t = await call('turn/start', {
    threadId,
    effort: 'low',
    input: [{ type: 'text', text: 'Echo "hello" with dsh_echo, then say DONE.', text_elements: [] }],
  })
  say('turn/start ->', JSON.stringify(t?.result?.turn?.id ?? t).slice(0, 120))

  const deadline = Date.now() + HOLD_MS + 240000
  while (Date.now() < deadline) {
    if (completed) break
    await new Promise((r) => setTimeout(r, 500))
  }
  const verdict = completed
    ? `completed status=${completed.status} text=${JSON.stringify(completed.items?.find(i => i.type === 'agentMessage')?.text ?? '')}`
    : 'NO turn/completed before deadline'
  say('OUTCOME', verdict, `heldMs=${HOLD_MS}`, `resumed=${!!resumedAtMs}`, `flushesDuringHold=${flushesDuringHold}`)

  writeFileSync(`/tmp/dsh-review-longhold/result-${HOLD_MS}.json`, JSON.stringify({
    heldMs: HOLD_MS, verdict, resumed: !!resumedAtMs, flushesDuringHold,
    callId: held[0]?.params?.callId ?? null, tool: held[0]?.params?.tool ?? null,
    namespace: held[0]?.params?.namespace ?? null,
    rawCustomToolCall: events.filter(e => e.method === 'rawResponseItem/completed').map(e => e.params?.item?.type).slice(0, 10),
    stderrTail: stderr.split('\n').filter(Boolean).slice(-5),
    log,
  }, null, 1))
  child.kill('SIGKILL')
  process.exit(0)
}

main().catch((e) => { console.error('FAIL', e); child.kill('SIGKILL'); process.exit(1) })
