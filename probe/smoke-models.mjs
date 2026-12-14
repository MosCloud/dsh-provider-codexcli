import { spawn } from 'node:child_process'
const child = spawn('codex', ['app-server'], { stdio: ['pipe','pipe','ignore'] })
let buf = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (c) => {
  buf += c
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    if (!line.trim()) continue
    const msg = JSON.parse(line)
    if (msg.id === 1) child.stdin.write(JSON.stringify({ id: 2, method: 'model/list', params: {} }) + '\n')
    if (msg.id === 2) {
      const m = msg.result.data.find(x => x.id === 'gpt-6.2-sol') ?? msg.result.data[0]
      console.log(JSON.stringify(m, null, 1).slice(0, 1800))
      child.kill('SIGTERM'); process.exit(0)
    }
  }
})
setTimeout(() => { child.kill('SIGKILL'); process.exit(2) }, 20000)
child.stdin.write(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'dsh-probe', title: 'probe', version: '0.0.0' } } }) + '\n')
