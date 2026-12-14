// Read-only probe: confirm codex app-server JSON-RPC framing + model/list.
import { spawn } from 'node:child_process'
const child = spawn('codex', ['app-server'], { stdio: ['pipe','pipe','inherit'] })
let buf = ''
const seen = []
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buf += chunk
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    if (!line.trim()) continue
    try {
      const msg = JSON.parse(line)
      seen.push(msg)
      if (msg.id === 1) {
        logs('initialize reply:', JSON.stringify(msg.result).slice(0, 300))
        child.stdin.write(JSON.stringify({ id: 2, method: 'model/list', params: {} }) + '\n')
      } else if (msg.id === 2) {
        const data = msg.result?.data ?? []
        logs('model/list count:', data.length)
        for (const m of data.slice(0, 4)) logs(' -', m.id, '|', m.displayName, '| efforts:', (m.supportedReasoningEfforts ?? []).map(e => e.effort ?? e).join(','), '| mod:', (m.inputModalities ?? []).join(','))
        child.kill('SIGTERM'); process.exit(0)
      }
    } catch (e) { logs('non-JSON line:', line.slice(0, 120)) }
  }
})
function logs(...a) { console.log(...a) }
setTimeout(() => { console.log('TIMEOUT; seen ids:', JSON.stringify(seen.map(m => m.id ?? m.method)).slice(0,300)); child.kill('SIGKILL'); process.exit(2) }, 20000)
child.stdin.write(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'dsh-probe', title: 'DSH probe', version: '0.0.0' } } }) + '\n')
