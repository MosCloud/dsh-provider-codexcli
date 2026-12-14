// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// E1 scorer (rev-glm): score pragma compliance and hold behaviour from reviewer-format NDJSON logs
// (one JSON object per line: {t: <ms since start>, ...frame}). No model requests are made.
//
//   node probe/scripts/e1-score.mjs probe/logs/e1-*.ndjson [--yield-min 240000] [--strict 600000] [--min-n 40]
//
// Per `custom_tool_call` (name = "exec") block, i.e. per code block the model ran:
//   strict    : first line is exactly `// @exec: {"yield_time_ms": <strict>}`
//   effective : first line is an @exec pragma whose yield_time_ms >= --yield-min (functionally sufficient)
//   hasTool   : the block calls a nested tool (tools.<name>( ... )) -> counts in the denominator
// Per `item/tool/call` (one dynamic tool call dispatched to the client):
//   holdMs            : from the call to its item/completed(dynamicToolCall)
//   flushDuringHold   : thread/tokenUsage/updated frames for that thread inside the hold window (yield signal)
//   yieldSeen         : a custom_tool_call_output starting with "Script running" inside the hold window
import { readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const files = args.filter(a => !a.startsWith('--'))
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? Number(args[i + 1]) : def }
const YIELD_MIN = opt('yield-min', 240000)
const STRICT = opt('strict', 600000)
const MIN_N = opt('min-n', 40)

const blocks = []      // {t, thread, turn, first, strict, effective, hasTool}
const calls = []       // {t, thread, turn, id, doneT}
const flushes = []     // {t, thread}
const yields = []      // {t, thread}
for (const f of files) {
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    if (!line.trim()) continue
    let m; try { m = JSON.parse(line) } catch { continue }
    const p = m.params ?? {}
    if (m.method === 'rawResponseItem/completed' && p.item?.type === 'custom_tool_call' && p.item.name === 'exec') {
      const first = String(p.item.input ?? '').split('\n')[0].trim()
      const pragma = first.match(/^\/\/\s*@exec:\s*(\{.*\})\s*$/)
      let y = null
      if (pragma) { try { y = JSON.parse(pragma[1]).yield_time_ms } catch { y = null } }
      blocks.push({ t: m.t ?? 0, thread: p.threadId, turn: p.turnId, first, strict: first === `// @exec: {"yield_time_ms": ${STRICT}}`, effective: typeof y === 'number' && y >= YIELD_MIN, hasTool: /tools\.[A-Za-z0-9_]+\(/.test(String(p.item.input ?? '')) })
    } else if (m.method === 'rawResponseItem/completed' && p.item?.type === 'custom_tool_call_output' && String(p.item.output ?? '').startsWith('Script running')) {
      yields.push({ t: m.t ?? 0, thread: p.threadId })
    } else if (m.method === 'item/tool/call') {
      calls.push({ t: m.t ?? 0, thread: p.threadId, turn: p.turnId, id: p.callId, doneT: undefined })
    } else if (m.method === 'item/completed' && p.item?.type === 'dynamicToolCall') {
      const c = calls.findLast(c => c.id === p.item.id); if (c) c.doneT = m.t ?? 0
    } else if (m.method === 'thread/tokenUsage/updated') {
      flushes.push({ t: m.t ?? 0, thread: p.threadId })
    }
  }
}
const wilson = (k, n) => { if (!n) return 0; const z = 1.96, p = k / n, d = 1 + z * z / n; const c = p + z * z / (2 * n); const r = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return ((c - r) / d) }

// attribute each call to the latest exec block of the same thread at or before the call
const turnOrder = {}
const turnIndex = {}     // thread:turnId -> order of the turn within its thread (first appearance)
for (const b of blocks) { const k = b.thread + ':' + b.turn; if (!(k in turnIndex)) turnIndex[k] = Object.keys(turnIndex).filter(x => x.startsWith(b.thread + ':')).length + 1 }
for (const c of calls.sort((a, b) => a.t - b.t)) {
  const b = blocks.filter(b => b.thread === c.thread && b.t <= c.t + 5).sort((a, b2) => b2.t - a.t)[0]
  c.block = b
  c.turnIndex = turnIndex[c.thread + ':' + c.turn]
  const key = c.thread + ':' + c.turn
  turnOrder[key] = (turnOrder[key] ?? 0) + 1
  c.step = turnOrder[key]
  if (c.doneT !== undefined) {
    c.holdMs = c.doneT - c.t
    c.flushDuringHold = flushes.filter(f => f.thread === c.thread && f.t > c.t + 2000 && f.t < c.doneT - 2000).length
    c.yieldSeen = yields.some(y => y.thread === c.thread && y.t > c.t && y.t < c.doneT)
  }
}
console.log('tool calls (one per dispatched item/tool/call):')
console.log('  #  turn step holdMs  blockStrict blockEffective flushDuringHold yieldSeen  firstLine')
calls.forEach((c, i) => {
  console.log(`  ${String(i + 1).padStart(2)}  t${String(c.turnIndex ?? '?').padStart(2)} s${String(c.step ?? '?').padStart(2)} ${String(c.holdMs ?? '-').padStart(6)}  ${String(c.block?.strict ?? 'n/a').padEnd(12)} ${String(c.block?.effective ?? 'n/a').padEnd(15)} ${String(c.flushDuringHold ?? '-').padStart(16)}  ${String(c.yieldSeen ?? '-').padStart(9)}  ${JSON.stringify(c.block?.first ?? '(no raw events)')}`)
})
const toolBlocks = blocks.filter(b => b.hasTool)
const kS = toolBlocks.filter(b => b.strict).length
const kE = toolBlocks.filter(b => b.effective).length
const n = toolBlocks.length
const longCalls = calls.filter(c => c.holdMs !== undefined && c.holdMs >= 40000)
const late = calls.filter(c => (c.turnIndex ?? 1) >= 6)                 // 6th and later turns of a conversation thread
const kLate = late.filter(c => c.block?.effective).length
const early = calls.filter(c => (c.turnIndex ?? 1) <= 3)
const kEarly = early.filter(c => c.block?.effective).length
const turnsClean = Object.values(Object.groupBy(toolBlocks, b => b.thread + ':' + b.turn)).filter(g => g.every(b => b.effective)).length
const turnsTotal = new Set(toolBlocks.map(b => b.thread + ':' + b.turn)).size
console.log('\nsummary')
console.log(`  exec blocks: ${blocks.length}; tool-calling blocks (denominator): ${n}`)
console.log(`  strict compliance    : ${kS}/${n} = ${n ? (100 * kS / n).toFixed(1) : '-'}%`)
console.log(`  effective compliance : ${kE}/${n} = ${n ? (100 * kE / n).toFixed(1) : '-'}%  (yield_time_ms >= ${YIELD_MIN}); Wilson 95% lower bound = ${n ? (100 * wilson(kE, n)).toFixed(1) : '-'}%`)
console.log(`  long holds (>= 40 s): ${longCalls.length}; with a usage flush during the hold: ${longCalls.filter(c => c.flushDuringHold > 0).length}; with "Script running" output: ${longCalls.filter(c => c.yieldSeen).length}`)
console.log(`     among compliant blocks : ${longCalls.filter(c => c.block?.effective).length} holds, ${longCalls.filter(c => c.block?.effective && (c.flushDuringHold > 0 || c.yieldSeen)).length} yielded`)
console.log(`     among non-compliant    : ${longCalls.filter(c => c.block && !c.block?.effective).length} holds, ${longCalls.filter(c => c.block && !c.block?.effective && (c.flushDuringHold > 0 || c.yieldSeen)).length} yielded`)
console.log(`  early turns (1-3): effective ${kEarly}/${early.length}; late turns (6+): effective ${kLate}/${late.length}; turns with every tool-calling block compliant: ${turnsClean}/${turnsTotal}`)
if (n) {
  const p = kE / n, lb = wilson(kE, n)
  const verdict = n < MIN_N ? `INSUFFICIENT SAMPLE (n < ${MIN_N})` : p >= 0.9 && lb >= 0.75 ? 'PASS (point >= 90% and lower bound >= 75%)' : p < 0.7 ? 'FAIL (point < 70%)' : 'GRAY (70%..90%)'
  console.log(`  verdict: ${verdict}`)
}
