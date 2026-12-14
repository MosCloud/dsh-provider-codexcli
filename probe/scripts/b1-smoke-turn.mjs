// Real end-to-end turn smoke: thread/start -> turn/start -> deltas -> usage -> finish.
// Cheap by policy: gpt-6.1-terra at effort 'low'.
import { brandString } from '@deepseek-ai/dsh-brand'
import { CodexAppServer } from '../../lib/appserver.js'
import { ModelCatalog } from '../../lib/catalog.js'
import { CodexChatAdapter } from '../../lib/adapter.js'

const MODEL = 'gpt-6.1-terra'
const EFFORT = 'low'
const logger = { debug: m => console.log('[debug]', m), warn: m => console.log('[warn]', m) }

const server = new CodexAppServer({ bin: 'codex', cwd: '/tmp', logger, clientVersion: '0.177.3' })
const catalog = new ModelCatalog(() => server, () => 60_000)
await server.start()
await catalog.refresh()

const adapter = new CodexChatAdapter(
  { provider: 'codex-cli-chat', displayName: 'Smoke', serviceTier: 'default' },
  () => server, catalog, '/tmp', 600_000, 8,
)

const t0 = Date.now()
const s = () => `+${((Date.now() - t0) / 1000).toFixed(2)}s`

function options(sessionId, text) {
  const base = {
    provider: 'codex-cli-chat',
    model: MODEL,
    reasoningEffort: brandString(EFFORT),
    messages: [{ role: 'user', content: [{ type: 'text', text }] }],
  }
  return sessionId === undefined ? base : { ...base, sessionId: brandString(sessionId) }
}

async function run(label, opts) {
  console.log(`\n--- ${label} ---`)
  let text = ''
  let usage
  let finish
  for await (const chunk of adapter.stream(opts)) {
    if (chunk.type === 'text-delta') { text += chunk.text; process.stdout.write(chunk.text) }
    else if (chunk.type === 'usage') usage = chunk.usage
    else if (chunk.type === 'finish') finish = chunk.reason
  }
  console.log(`\n${s()} ${label}: finish=${JSON.stringify(finish)}`)
  console.log(`   usage=${JSON.stringify(usage)}`)
  console.log(`   text=${JSON.stringify(text.slice(0, 60))}`)
  return { text, usage, finish }
}

const first = await run('stateless #1', options(undefined, 'Reply with exactly: PONG'))
if (first.usage === undefined) { console.log('FAIL: no usage emitted'); process.exitCode = 1 }
if (first.finish?.kind !== 'stop') { console.log('FAIL: finish was not stop'); process.exitCode = 1 }

// Same session twice: the second call must reuse the thread and send only new text.
const sid = 'smoke-session-1'
const a = await run('persistent #1', options(sid, 'Remember the number 41. Reply: OK'))
const b = await run('persistent #2', options(sid, 'What number did I ask you to remember? Answer with digits only.'))
if (!b.text.includes('41')) { console.log('WARN: thread memory not demonstrated'); }
console.log(`\n${s()} thread reuse test done; first=${JSON.stringify(a.text.slice(0, 20))} second=${JSON.stringify(b.text.slice(0, 20))}`)

await server.stop()
console.log(s(), 'stopped')
