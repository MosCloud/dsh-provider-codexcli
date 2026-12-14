// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Zero-cost: prove our usage mapping survives DSH's own meter, and that the
// two failure modes we designed against are genuinely rejected.
//
// Imports the installed `deriveTurnTokenUsage` directly, so this is the real
// validator, not a paraphrase of it.

const METER = new URL('../tmp/turn-usage.ts', import.meta.url).href
const { deriveTurnTokenUsage } = await import(METER)

const TURN = 1
const STEP = 1

/** Build the minimal event sequence one assistant attempt produces. */
function events(usage, stream) {
  return [
    { type: 'turn/start', data: { turn: TURN } },
    { type: 'step/start', data: { turn: TURN, step: STEP } },
    {
      type: 'assistant/message',
      data: {
        turn: TURN,
        step: STEP,
        message: { source: { provider: 'codex-cli-chat', model: 'gpt-6.1-terra' } },
        ...(usage === undefined ? {} : { usage }),
        ...(stream === undefined ? {} : { stream }),
      },
    },
    { type: 'step/end', data: { turn: TURN, step: STEP } },
    { type: 'turn/end', data: { turn: TURN } },
  ]
}

function run(label, usage, stream) {
  let result
  try {
    result = deriveTurnTokenUsage(events(usage, stream))
  } catch (error) {
    console.log(`${label}\n   THREW: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  const verdict = result === undefined ? 'DROPPED (undefined)' : `ACCEPTED -> ${JSON.stringify(result)}`
  console.log(`${label}\n   ${verdict}`)
}

// Real numbers observed from the M0 real-turn smoke (persistent #2).
const RAW = { input: 13894, cached: 13696, output: 5, total: 13899 }

console.log('=== 对照 1：我们的映射（inputTokens 减缓存、给 totalTokens、不报 cacheWriteTokens）===')
run('', {
  inputTokens: RAW.input - RAW.cached,     // 197
  outputTokens: RAW.output,                // 5
  totalTokens: RAW.total,                  // 13899
  cacheReadTokens: RAW.cached,             // 13696
})

console.log('\n=== 对照 2：直接透传 codex 原始 inputTokens（即双算）===')
run('', {
  inputTokens: RAW.input,                  // 13893 （已含 cached）
  outputTokens: RAW.output,
  totalTokens: RAW.total,
  cacheReadTokens: RAW.cached,
})

console.log('\n=== 对照 3：漏掉 totalTokens ===')
run('', {
  inputTokens: RAW.input - RAW.cached,
  outputTokens: RAW.output,
  cacheReadTokens: RAW.cached,
})

console.log('\n=== 对照 4：漏报 cacheReadTokens（把缓存当普通输入）===')
run('', {
  inputTokens: RAW.input,                  // 含 cached 且不单列
  outputTokens: RAW.output,
  totalTokens: RAW.total,
})

console.log('\n=== 对照 5：报 cacheWriteTokens: 0（审查警告的雷）===')
run('', {
  inputTokens: RAW.input - RAW.cached,
  outputTokens: RAW.output,
  totalTokens: RAW.total,
  cacheReadTokens: RAW.cached,
  cacheWriteTokens: 0,
})

console.log('\n=== 对照 6：有 stream 但其中无 usage 块（工具步缺 usage 的真实形状）===')
run('', undefined, { records: [] })

console.log('\n=== 对照 7：完全缺 stream 字段（合成事件不忠实，仅供对照）===')
run('', undefined)
