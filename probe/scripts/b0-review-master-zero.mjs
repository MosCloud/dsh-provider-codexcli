// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Reviewer probe (rev-glm, MASTER review), zero inference:
//  (1) count server-accepted client methods: non-experimental TS vs experimental TS vs JSON Schema
//  (2) generator file counts with / without --experimental
//  (3) ThreadForkParams / ThreadResumeParams property counts and whether they carry baseInstructions / dynamicTools
//  (4) which "built-in nested tool" names thread/start accepts as dynamicTools
import { spawn } from 'node:child_process'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'

const walk = d => existsSync(d) ? readdirSync(d, { recursive: true }).map(String).filter(f => statSync(join(d, f)).isFile()) : []
const tmp = '/tmp/rv-master-zero'
rmSync(tmp, { recursive: true, force: true })
for (const [label, args] of [['schema-plain', ['generate-json-schema', '--out', `${tmp}/schema-plain`]], ['schema-exp', ['generate-json-schema', '--experimental', '--out', `${tmp}/schema-exp`]], ['ts-plain', ['generate-ts', '--out', `${tmp}/ts-plain`]], ['ts-exp', ['generate-ts', '--experimental', '--out', `${tmp}/ts-exp`]]]) {
  execFileSync('codex', ['app-server', ...args], { stdio: 'ignore' })
  const root = `${tmp}/${label}`
  const files = walk(root)
  const hasDyn = files.filter(f => /\.ts$|\.json$/.test(f)).some(f => { const t = readFileSync(join(root, f), 'utf8'); return t.includes('dynamicTools') })
  console.log(`${label.padEnd(14)} files=${files.length}  contains dynamicTools=${hasDyn}`)
}
const methodsOf = (ts) => [...readFileSync(ts, 'utf8').matchAll(/"method":\s*"([a-zA-Z]+\/[a-zA-Z/]+)"/g)].map(m => m[1])
const schemaMethods = (file) => { const j = JSON.parse(readFileSync(file, 'utf8')); const oneOf = j.oneOf ?? j.anyOf ?? []; return oneOf.map(v => v.properties?.method?.const ?? v.properties?.method?.enum?.[0]).filter(Boolean) }
console.log('ClientRequest methods: ts-plain', new Set(methodsOf(`${tmp}/ts-plain/ClientRequest.ts`)).size, '| ts-exp', new Set(methodsOf(`${tmp}/ts-exp/ClientRequest.ts`)).size, '| schema-exp', new Set(schemaMethods(`${tmp}/schema-exp/ClientRequest.json`)).size, '| schema-plain', new Set(schemaMethods(`${tmp}/schema-plain/ClientRequest.json`)).size)
console.log('ServerRequest methods: schema-exp', schemaMethods(`${tmp}/schema-exp/ServerRequest.json`).length, schemaMethods(`${tmp}/schema-exp/ServerRequest.json`).join(' '))
for (const t of ['ThreadForkParams', 'ThreadResumeParams', 'ThreadStartParams']) {
  const src = readFileSync(`${tmp}/ts-exp/v2/${t}.ts`, 'utf8').replace(/\/\*\*[\s\S]*?\*\//g, '')
  const body = src.slice(src.indexOf('= {') + 3)
  const props = [...body.matchAll(/([A-Za-z_]+)\?:/g)].map(m => m[1])
  console.log(`${t}: ${props.length} props; baseInstructions=${props.includes('baseInstructions')} dynamicTools=${props.includes('dynamicTools')} config=${props.includes('config')}`)
}

// (4) built-in names as dynamicTools
const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'notify=[]'], { stdio: ['pipe', 'pipe', 'pipe'] })
let buf = ''; const pending = new Map(); let idc = 1
const send = o => child.stdin.write(JSON.stringify(o) + '\n')
child.stdout.on('data', d => { buf += d.toString(); let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; let m; try { m = JSON.parse(l) } catch { continue } if (m.id !== undefined && m.method === undefined) { const r = pending.get(m.id); pending.delete(m.id); if (r) r(m) } } })
const call = (method, params) => new Promise((res, rej) => { const id = idc++; pending.set(id, res); send({ id, method, params }); setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)) } }, 60000) })
await call('initialize', { clientInfo: { name: 'codex_exec', title: 'codex', version: '0.177.3' }, capabilities: { experimentalApi: true } })
for (const n of ['exec', 'apply_patch', 'exec_command', 'view_image', 'write_stdin', 'wait_agent', 'web_search', 'clock__curr_time', 'list_mcp_resources', 'functions.wait', 'collaboration.wait_agent', 'clock.sleep']) {
  const r = await call('thread/start', { model: 'gpt-6.3-astra', cwd: '/tmp/dsh-hold-probe', sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true, baseInstructions: 'x', dynamicTools: [{ type: 'function', name: n, description: 'd', inputSchema: { type: 'object', properties: {} } }] })
  console.log(`dynamicTool name ${JSON.stringify(n).padEnd(26)} -> ${r.error ? 'REJECT ' + String(r.error.message).slice(0, 70) : 'ACCEPT'}`)
}
child.kill('SIGKILL'); process.exit(0)
