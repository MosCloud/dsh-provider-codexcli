// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Review probe (zero inference): validate MASTER §6.1 name rules, §6.2 builtin
// shadowing, §5.4 settings mutability, and §4.1 experimental method gating.
// No turn/start is ever sent => no model tokens are consumed.
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'

const T0 = Date.now()
const s = () => `+${((Date.now() - T0) / 1000).toFixed(2)}s`
const SCRATCH = '/tmp/dsh-review-master'
mkdirSync(SCRATCH, { recursive: true })

function connect({ experimental, label }) {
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

  let buf = ''
  const pending = new Map()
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
        // server->client request; always answer so nothing hangs
        child.stdin.write(JSON.stringify({ id: m.id, result: m.method.includes('Approval') ? { decision: 'decline' } : {} }) + '\n')
      }
    }
  })
  let stderr = ''
  child.stderr.on('data', (d) => { stderr += d.toString() })

  const call = (method, params, ms = 60000) => new Promise((res) => {
    const id = Math.floor(Math.random() * 1e9)
    pending.set(id, res)
    child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); res({ __timeout: true }) } }, ms)
  })

  return {
    child, call, label,
    stderr: () => stderr,
    init: () => call('initialize', {
      clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' },
      capabilities: experimental ? { experimentalApi: true } : { experimentalApi: false },
    }),
    kill: () => { try { child.kill('SIGKILL') } catch {} },
  }
}

const verdict = (r) => {
  if (r?.__timeout) return 'TIMEOUT'
  if (r?.error) return 'ERR ' + (r.error.message || JSON.stringify(r.error)).slice(0, 160)
  if (r?.result?.thread) return 'OK thread=' + r.result.thread.id.slice(0, 8)
  return 'OK ' + JSON.stringify(r?.result).slice(0, 120)
}

const tool = (over) => ({
  type: 'function',
  name: 'dsh_x',
  description: 'probe',
  inputSchema: { type: 'object', properties: { a: { type: 'string' } } },
  ...over,
})

const results = []

async function main() {
  // ---------- connection A: experimental API on ----------
  const A = connect({ experimental: true, label: 'exp' })
  console.log(s(), 'init', verdict(await A.init()))

  const startThread = async (label, dynamicTools, extra = {}) => {
    const r = await A.call('thread/start', {
      model: 'gpt-6.3-astra', cwd: SCRATCH, sandbox: 'read-only', approvalPolicy: 'never',
      ephemeral: true, dynamicTools, ...extra,
    })
    const row = { label, toolCount: dynamicTools?.length ?? 0, verdict: verdict(r) }
    results.push(row)
    console.log(s(), '  thread/start', label.padEnd(28), row.verdict)
    return r
  }

  await startThread('baseline-no-tools', undefined)
  await startThread('valid-bash', [tool({ name: 'bash' })])
  await startThread('name-with-dot', [tool({ name: 'my.tool' })])
  await startThread('name-with-space', [tool({ name: 'my tool' })])
  await startThread('name-slash', [tool({ name: 'fs/read' })])
  await startThread('name-colon', [tool({ name: 'a:b' })])
  await startThread('name-empty', [tool({ name: '' })])
  await startThread('name-128chars', [tool({ name: 'a'.repeat(128) })])
  await startThread('name-129chars', [tool({ name: 'a'.repeat(129) })])
  await startThread('name-mcp__prefix', [tool({ name: 'mcp__foo' })])
  await startThread('name-mcp__srv__tool', [tool({ name: 'mcp__server__search' })])
  await startThread('name-mcp__bare', [tool({ name: 'mcp__' })])
  await startThread('deferLoading-no-ns', [tool({ name: 'dsh_defer', deferLoading: true })])
  await startThread('namespace-spec', [{
    type: 'namespace', name: 'dshns', description: 'ns',
    tools: [{ type: 'function', name: 'inner', description: 'x', inputSchema: { type: 'object' } }],
  }])
  await startThread('duplicate-names', [tool({ name: 'dup' }), tool({ name: 'dup' })])

  // builtin shadowing candidates (MASTER §6.2 list + my own additions)
  const builtins = [
    'exec', 'apply_patch', 'exec_command', 'view_image', 'write_stdin', 'wait_agent',
    'web_search', 'clock__curr_time', 'list_mcp_resources',
    // names actually seen in the model's native tool table (my 2026-12-12 capture)
    'wait', 'sleep', 'clock.sleep', 'list_agents', 'send_message', 'spawn_agent',
    'interrupt_agent', 'followup_task', 'request_user_input_async',
    'send_message_to_user_async', 'list_agent_models', 'update_plan', 'read_file',
  ]
  for (const n of builtins) await startThread('builtin:' + n, [tool({ name: n })])

  // ---------- §5.4: can settings/update change instructions or tools? ----------
  const th = await startThread('settings-target', [tool({ name: 'dsh_x' })])
  const threadId = th?.result?.thread?.id
  if (threadId) {
    const cases = {
      'thread/settings/update model': { threadId, model: 'gpt-6.2-sol' },
      'thread/settings/update effort': { threadId, effort: 'low' },
      'thread/settings/update +dynamicTools': { threadId, dynamicTools: [tool({ name: 'dsh_y' })] },
      'thread/settings/update +baseInstructions': { threadId, baseInstructions: 'changed' },
      'thread/settings/update +config': { threadId, config: { x: 1 } },
      'turn/settings/update (no turn)': { threadId, turnId: 'nope', effort: 'high' },
      'thread/resume +baseInstructions': { threadId, baseInstructions: 'resumed instructions' },
      'thread/fork +dynamicTools': { threadId, dynamicTools: [tool({ name: 'dsh_z' })], ephemeral: true },
      'thread/sample': { threadId, expectedTurnId: 'nope', prompt: 'x' },
      'thread/inject_items': { threadId, items: [{ type: 'nope' }] },
    }
    for (const [label, params] of Object.entries(cases)) {
      const method = label.split(' ')[0]
      const r = await A.call(method, params)
      const row = { label, verdict: verdict(r) }
      results.push(row)
      console.log(s(), '  rpc', label.padEnd(42), row.verdict)
    }
  }
  A.kill()

  // ---------- connection B: experimental API OFF ----------
  const B = connect({ experimental: false, label: 'noexp' })
  console.log(s(), 'init(no exp)', verdict(await B.init()))
  const gateCases = {
    'thread/settings/update': { threadId: 'x', effort: 'low' },
    'thread/sample': { threadId: 'x', expectedTurnId: 'y', prompt: 'p' },
    'collaborationMode/list': {},
    'project/list': {},
    'mock/experimentalMethod': {},
  }
  for (const [method, params] of Object.entries(gateCases)) {
    const r = await B.call(method, params)
    const row = { label: 'noexp ' + method, verdict: verdict(r) }
    results.push(row)
    console.log(s(), '  gate', method.padEnd(28), row.verdict)
  }
  // legacy TS-only methods must still be accepted
  for (const [method, params] of Object.entries({ getAuthStatus: { includeToken: false, refreshToken: false }, gitDiffToRemote: { cwd: SCRATCH } })) {
    const r = await B.call(method, params)
    const row = { label: 'legacy ' + method, verdict: verdict(r) }
    results.push(row)
    console.log(s(), '  legacy', method.padEnd(24), row.verdict)
  }
  B.kill()

  console.log('\n===SUMMARY===')
  console.log(JSON.stringify(results, null, 1))
}

main().catch((e) => { console.error('FAIL', e); process.exit(1) })
