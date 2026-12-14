// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// E0: measure the REAL DSH tool-schema cost in codex input tokens.
// One process, two ephemeral threads, one trivial turn each:
//   A = control (0 dynamicTools)      B = experiment (real DSH ToolSchema[], 53 tools)
// Identical tamed flags / baseInstructions / effort as the r1 calibration, so A is comparable to 9,475.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'

const real = JSON.parse(readFileSync(new URL('../logs/e0-real-tools.json', import.meta.url), 'utf8'))
// codex reserves nothing for built-in namespace members, but a colliding name is silently shadowed.
// The real adapter must rename it; do the same here so the measurement is of a legal tool set.
const RENAMES = { apply_patch: 'dsh_apply_patch' }
const tools = real.tools.map(t => ({ ...t, name: RENAMES[t.name] ?? t.name }))
const chars = JSON.stringify(tools).length
console.log(`experiment tool set: ${tools.length} tools, ${chars} JSON chars (renamed: ${Object.keys(RENAMES).join(', ')})`)

const child = spawn('codex', ['app-server', '--listen', 'stdio://',
  '--disable', 'plugins', '--disable', 'hooks', '--disable', 'apps', '--disable', 'memories',
  '--disable', 'browser_use', '--disable', 'computer_use',
  '-c', 'notify=[]', '-c', 'mcp_servers.node_repl.enabled=false',
  '-c', 'include_permissions_instructions=false', '-c', 'include_apps_instructions=false',
  '-c', 'include_collaboration_mode_instructions=false', '-c', 'include_environment_context=false'],
  { stdio: ['pipe', 'pipe', 'pipe'], cwd: '/tmp' })
let buf = '', err = ''
child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8'); child.stderr.on('data', c => { err += c })
const t0 = Date.now(); const s = () => `+${((Date.now() - t0) / 1000).toFixed(1)}s`
const send = o => child.stdin.write(JSON.stringify(o) + '\n')

const BASE = 'You are a bare chat completion endpoint. Answer directly in plain text. Never call tools.'
const results = []
let step = 0
child.stdout.on('data', c => {
  buf += c; let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.method && m.id !== undefined) { console.log(s(), 'SERVER-REQ', m.method); continue }
    if (m.method) {
      const p = m.params ?? {}
      if (m.method === 'thread/tokenUsage/updated') {
        const l = p.tokenUsage.last
        results.push({ step, in: l.inputTokens, cached: l.cachedInputTokens, uncached: l.inputTokens - l.cachedInputTokens, out: l.outputTokens })
        console.log(s(), `USAGE ${step === 0 ? 'CONTROL' : 'EXPERIMENT'} in=${l.inputTokens} cached=${l.cachedInputTokens} uncached=${l.inputTokens - l.cachedInputTokens} out=${l.outputTokens}`)
      } else if (m.method === 'error') console.log(s(), 'ERROR', JSON.stringify(p).slice(0, 200))
      else if (m.method === 'turn/completed' && step < 2) {
        console.log(s(), 'TURN', step === 0 ? 'CONTROL' : 'EXPERIMENT', p.turn?.status)
        if (step === 0) {
          step = 1
          send({ id: 20, method: 'thread/start', params: { model: 'gpt-6.3-astra', cwd: '/tmp', sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true, baseInstructions: BASE, developerInstructions: null, dynamicTools: tools, config: { model_reasoning_effort: 'low' } } })
        }
        else {
          const a = results.find(r => r.step === 0), b = results.find(r => r.step === 1)
          console.log('\n===== RESULT =====')
          console.log(`control   (0 tools)          : in=${a.in} cached=${a.cached} uncached=${a.uncached}`)
          console.log(`experiment(${tools.length} tools, ${chars} ch): in=${b.in} cached=${b.cached} uncached=${b.uncached}`)
          console.log(`delta inputTokens            : ${b.in - a.in}`)
          console.log(`delta uncached              : ${b.uncached - a.uncached}`)
          console.log(`tokens per tool             : ${((b.in - a.in) / tools.length).toFixed(1)}`)
          console.log(`tokens per JSON char        : ${((b.in - a.in) / chars).toFixed(4)}`)
          child.kill(); process.exit(0)
        }
      }
      continue
    }
    if (m.id === 1) { console.log(s(), 'init ok'); send({ id: 10, method: 'thread/start', params: { model: 'gpt-6.3-astra', cwd: '/tmp', sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true, baseInstructions: BASE, developerInstructions: null, config: { model_reasoning_effort: 'low' } } }) }
    else if (m.id === 10 || m.id === 20) {
      if (m.error) { console.log('thread/start ERROR', JSON.stringify(m.error)); child.kill(); process.exit(1) }
      console.log(s(), 'thread', m.result.thread.id, m.id === 10 ? '(control)' : '(experiment)')
      send({ id: m.id + 1, method: 'turn/start', params: { threadId: m.result.thread.id, effort: 'low', input: [{ type: 'text', text: 'reply with exactly: PONG', text_elements: [] }] } })
    }
  }
})
send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' }, capabilities: { experimentalApi: true } } })
setTimeout(() => { console.log('\nTIMEOUT', err.slice(-400)); child.kill('SIGKILL'); process.exit(2) }, 240000)
