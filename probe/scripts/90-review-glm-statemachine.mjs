// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Reviewer probe (rev-glm, round 1): pause/resume state-machine attack.
//
// MODE=hold   : one turn, hold item/tool/call for HOLD_MS (default 660 s = 11 min),
//               poll thread/read + thread/turns/list during the hold, then answer.
// MODE=steer  : hold a tool call, then issue turn/start on the SAME thread while the
//               turn is still inProgress (does it steer the active turn?).
//               Then: interrupt a held turn, answer late, reuse the thread, empty input.
// MODE=gap    : experimentalRawEvents thread; two tool calls where the second has a long
//               argument -> measures the gap between item/tool/call requests and the
//               ordering of rawResponse/completed + tokenUsage notifications.
//
// Every inbound frame is appended to logs/review-glm-<mode>.ndjson with a ms timestamp.
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'

const MODE = process.env.MODE ?? 'hold'
const HOLD_MS = Number(process.env.HOLD_MS ?? 660000)
const T0 = Date.now()
const s = () => `+${((Date.now() - T0) / 1000).toFixed(2)}s`
const log = createWriteStream(new URL(`../logs/review-glm-${MODE}.ndjson`, import.meta.url))
const say = (...a) => console.log(s(), ...a)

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
child.stderr.on('data', d => { const t = d.toString().trim(); if (t) say('STDERR', t.slice(0, 200)) })

let buf = ''
const pending = new Map()
let nextId = 1000
const send = o => child.stdin.write(JSON.stringify(o) + '\n')
const call = (method, params) => new Promise((res, rej) => {
  const id = nextId++
  pending.set(id, res)
  send({ id, method, params })
  setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } }, 120000)
})
const sleep = ms => new Promise(r => setTimeout(r, ms))
const toolCalls = []            // every item/tool/call frame ( unanswered )
const held = new Map()          // callId -> frame
let lastAgentText = ''
let turnDone                                   // resolved on turn/completed
const waiters = []
const note = m => { for (const w of waiters.splice(0)) w(m) }

child.stdout.on('data', d => {
  buf += d.toString()
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    if (!line.trim()) continue
    let m; try { m = JSON.parse(line) } catch { continue }
    const tMs = Date.now() - T0
    log.write(JSON.stringify({ t: tMs, ...m }) + '\n')

    // response to our request
    if (m.id !== undefined && m.method === undefined) {
      const r = pending.get(m.id); pending.delete(m.id); if (r) r(m); continue
    }
    // server -> client request
    if (m.id !== undefined && m.method !== undefined) {
      if (m.method === 'item/tool/call') {
        held.set(m.params.callId, m)
        toolCalls.push({ tMs, ...m.params, rpcId: m.id })
        say(`TOOL-CALL #${toolCalls.length} tool=${m.params.tool} callId=${m.params.callId} args=${JSON.stringify(m.params.arguments).slice(0, 80)}`)
        onToolCall(m, tMs)
        continue
      }
      say('SERVER-REQUEST(OTHER)', m.method, JSON.stringify(m.params).slice(0, 160))
      send({ id: m.id, result: {} })
      continue
    }
    const p = m.params ?? {}
    switch (m.method) {
      case 'item/agentMessage/delta': lastAgentText += p.delta; break
      case 'item/started':
        if (p.item?.type !== 'userMessage') say('item/started', p.item?.type, p.item?.tool ?? '', `turn=${p.turnId?.slice(0, 8)}`)
        break
      case 'item/completed':
        if (p.item?.type !== 'userMessage') say('item/completed', p.item?.type, `status=${p.item?.status ?? ''}`, `success=${p.item?.success ?? ''}`, `phase=${p.item?.phase ?? ''}`, `turn=${p.turnId?.slice(0, 8)}`)
        break
      case 'thread/tokenUsage/updated': {
        const l = p.tokenUsage?.last ?? {}
        say('tokenUsage/updated', `in=${l.inputTokens} out=${l.outputTokens} cached=${l.cachedInputTokens}`, `turn=${p.turnId?.slice(0, 8)}`)
        break
      }
      case 'thread/status/changed': say('thread/status/changed', JSON.stringify(p.status)); break
      case 'turn/started': say('turn/started', p.turn?.id); break
      case 'turn/completed': {
        const lastItem = p.turn?.items?.at(-1)
        say('turn/completed', `status=${p.turn?.status}`, `error=${JSON.stringify(p.turn?.error)}`, `items=${(p.turn?.items ?? []).map(x => x.type).join(',')}`, `lastText=${JSON.stringify(lastItem?.text ?? '').slice(0, 160)}`)
        if (turnDone) { const r = turnDone; turnDone = undefined; r(p) }
        break
      }
      case 'error': say('ERROR-NOTIFICATION', JSON.stringify(p).slice(0, 400)); break
      case 'rawResponse/completed': say('rawResponse/completed', JSON.stringify(p).slice(0, 300)); break
      case 'rawResponseItem/completed': say('rawResponseItem/completed', p.item?.type, JSON.stringify(p.item).slice(0, 200)); break
      case 'turn/moderationMetadata': case 'account/rateLimits/updated': break
      default: say('notify', m.method)
    }
    note(m)
  }
})
child.on('exit', (code, sig) => say('app-server EXIT', code, sig))

function startTurn(threadId, input, extra = {}) {
  lastAgentText = ''
  const done = new Promise(r => { turnDone = r })
  return call('turn/start', { threadId, input, ...extra }).then(r => ({ r, done }))
}

const TOOLS = [
  { type: 'function', name: 'dsh_a', description: 'Tool A.', inputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } },
  { type: 'function', name: 'dsh_b', description: 'Tool B.', inputSchema: { type: 'object', properties: { y: { type: 'string' } }, required: ['y'] } },
]

async function initThread(extra = {}) {
  await call('initialize', {
    clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' },
    capabilities: { experimentalApi: true },
  })
  const th = await call('thread/start', {
    model: 'gpt-6.3-astra',
    cwd: '/tmp/dsh-hold-probe',
    sandbox: 'read-only',
    approvalPolicy: 'never',
    ephemeral: false,
    baseInstructions: 'You are a tool-calling harness under test. You have exactly two tools: dsh_a and dsh_b. Never use any other tool. When asked to call a tool, call it with the requested arguments and nothing else. Keep every final answer under five words.',
    dynamicTools: TOOLS,
    ...extra,
  })
  if (th.error) throw new Error('thread/start failed: ' + JSON.stringify(rh => rh))
  return th
}

const answer = (f, text) => send({ id: f.rpcId ?? f.id, result: { contentItems: [{ type: 'inputText', text }], success: true } })

let onToolCall = () => {}

async function modeHold() {
  const th = await initThread()
  const threadId = th.result.thread.id
  say('thread', threadId, 'ephemeral=', th.result.thread.ephemeral, 'instructionSources=', JSON.stringify(th.result.instructionSources))
  const { r, done } = await startTurn(threadId, [{ type: 'text', text: 'Call dsh_a with x=1 exactly once. After the tool returns, reply with the single word DONE.', text_elements: [] }], { effort: 'low' })
  const turnId = r.result?.turn?.id
  say('turn/start ->', JSON.stringify(r).slice(0, 200))

  const polls = [3000, 30000, 120000, 330000, 600000]
  let first = null
  onToolCall = f => { first = f }
  ;(async () => {
    const start = Date.now()
    for (const at of polls) {
      const wait = at - (Date.now() - start)
      if (wait > 0) await sleep(wait)
      try {
        const rd = await call('thread/read', { threadId })
        say(`poll@${at}ms thread/read status=`, JSON.stringify(rd.result?.thread?.status), 'err=', JSON.stringify(rd.error ?? null))
        const tl = await call('thread/turns/list', { threadId, limit: 5 })
        say(`poll@${at}ms turns/list ->`, JSON.stringify((tl.result?.data ?? tl.result?.turns ?? []).map(t => ({ id: t.id?.slice(0, 8), status: t.status, items: (t.items ?? []).map(x => `${x.type}:${x.status ?? ''}`) }))).slice(0, 400), 'err=', JSON.stringify(tl.error ?? null))
      } catch (e) { say('poll failed', e.message) }
    }
  })()

  // wait for the first tool call
  while (!first) await sleep(50)
  const holdStart = Date.now()
  say(`HOLDING ${HOLD_MS} ms ...`)
  await sleep(HOLD_MS)
  say('RESUME: answering held call', `heldAfterMs=${Date.now() - holdStart}`, 'heldSize=', held.size)
  answer(toolCalls[0], 'A-OK')
  const out = await Promise.race([done, sleep(180000).then(() => null)])
  say('after resume: turn outcome =', JSON.stringify(out?.turn?.status ?? 'TIMEOUT'), 'agentText=', JSON.stringify(lastAgentText).slice(0, 200), 'toolCallsSeen=', toolCalls.length)
  child.kill('SIGKILL'); log.end(); process.exit(0)
}

async function modeSteer() {
  const th = await initThread()
  const threadId = th.result.thread.id
  say('thread', threadId)

  // ---- B: steer an in-progress (held) turn
  let release
  const gotCall = new Promise(r => { release = r })
  onToolCall = () => release()
  let { r } = await startTurn(threadId, [{ type: 'text', text: 'Call dsh_a with x=2 exactly once. After the tool returns, reply with the single word DONE.', text_elements: [] }], { effort: 'low' })
  const turnB = r.result?.turn?.id
  say('[B] turn/start ->', turnB)
  await gotCall
  await sleep(6000)
  const st = await call('turn/start', {
    threadId, effort: 'medium',
    input: [{ type: 'text', text: 'STEERED MESSAGE: ignore the earlier DONE instruction and reply with the single word PINEAPPLE.', text_elements: [] }],
  })
  say('[B] second turn/start while held ->', JSON.stringify(st).slice(0, 400), 'sameTurnId=', st.result?.turn?.id === turnB)
  await sleep(6000)
  answer(toolCalls[0], 'A-OK')
  const dB = await Promise.race([turnDone, sleep(120000).then(() => null)])
  say('[B] outcome status=', dB?.turn?.status ?? 'TIMEOUT', 'text=', JSON.stringify(lastAgentText), 'turnId=', dB?.turn?.id)
  const tl = await call('thread/turns/list', { threadId, limit: 5 })
  say('[B] turns/list ->', JSON.stringify((tl.result?.data ?? tl.result?.turns ?? []).map(t => ({ id: t.id?.slice(0, 8), status: t.status, items: (t.items ?? []).map(x => `${x.type}:${x.status ?? ''}`) }))).slice(0, 600))

  // ---- C: interrupt a held turn, answer late, then reuse the thread
  release = undefined
  const gotCallC = new Promise(r => { release = r })
  ;({ r } = await startTurn(threadId, [{ type: 'text', text: 'Call dsh_a with x=3 exactly once. After the tool returns, reply with the single word DONE.', text_elements: [] }], { effort: 'low' }))
  const turnC = r.result?.turn?.id
  say('[C] turn/start ->', turnC)
  await gotCallC
  await sleep(5000)
  const iv = await call('turn/interrupt', { threadId, turnId: turnC })
  say('[C] turn/interrupt ->', JSON.stringify(iv).slice(0, 300))
  await sleep(3000)
  const late = toolCalls.at(-1)
  say('[C] sending LATE answer for rpcId=', late.rpcId, 'callId=', late.callId)
  send({ id: late.rpcId, result: { contentItems: [{ type: 'inputText', text: 'LATE' }], success: true } })
  await sleep(3000)
  const rd = await call('thread/read', { threadId })
  say('[C] thread/read status=', JSON.stringify(rd.result?.thread?.status))
  lastAgentText = ''
  ;({ r } = await startTurn(threadId, [{ type: 'text', text: 'Reply with the single word OK.', text_elements: [] }], { effort: 'low' }))
  const dC2 = await Promise.race([turnDone, sleep(120000).then(() => null)])
  say('[C2] reuse after interrupt: status=', dC2?.turn?.status ?? 'TIMEOUT', 'error=', JSON.stringify(dC2?.turn?.error), 'text=', JSON.stringify(lastAgentText))

  // ---- D: empty input array
  try {
    const e = await call('turn/start', { threadId, input: [] })
    say('[D] turn/start input:[] ->', JSON.stringify(e).slice(0, 300))
  } catch (e) { say('[D] turn/start input:[] threw', e.message) }
  await sleep(20000)
  child.kill('SIGKILL'); log.end(); process.exit(0)
}

async function modeGap() {
  const th = await initThread({ experimentalRawEvents: true })
  const threadId = th.result.thread.id
  say('thread', threadId)
  const both = new Promise(r => { onToolCall = () => { if (held.size >= 2) r(true) } })
  const { r, done } = await startTurn(threadId, [{ type: 'text', text: 'Make exactly two tool calls in the same response, in this order and with no commentary at all: (1) dsh_a with x="first". (2) dsh_b with y set to an original 900-word story about the ocean (write the full story into the argument).', text_elements: [] }], { effort: 'low' })
  say('[E] turn/start ->', r.result?.turn?.id)
  const ok = await Promise.race([both, sleep(240000).then(() => false)])
  if (ok) {
    say(`[E] two calls collected; gap between item/tool/call frames = ${toolCalls[1].tMs - toolCalls[0].tMs} ms; y-arg length=${JSON.stringify(toolCalls[1].arguments?.y ?? '').length}`)
    await sleep(3000)
    for (const f of toolCalls) answer(f, 'OK')
  } else say('[E] did not receive two tool calls; count=', toolCalls.length)
  const d = await Promise.race([done, sleep(180000).then(() => null)])
  say('[E] outcome status=', d?.turn?.status ?? 'TIMEOUT', 'text=', JSON.stringify(lastAgentText).slice(0, 200))
  child.kill('SIGKILL'); log.end(); process.exit(0)
}

const main = { hold: modeHold, steer: modeSteer, gap: modeGap }[MODE]
main().catch(e => { say('FAIL', e.stack ?? e.message); child.kill('SIGKILL'); log.end(); process.exit(1) })
setTimeout(() => { say('GLOBAL WATCHDOG'); child.kill('SIGKILL'); log.end(); process.exit(2) }, HOLD_MS + 15 * 60 * 1000)
