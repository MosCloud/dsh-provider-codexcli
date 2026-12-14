// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
#!/usr/bin/env node
// Pin down what archiving and sectioning actually do to `thread/list`, which is what the
// Codex app renders. Runs against an isolated CODEX_HOME so the reader's own Codex state
// is untouched.
//
// Run: node probe/scripts/99-archive-semantics.mjs
import { CodexAppServer } from "./lib/appserver.mjs";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const DEFAULT_HOME = path.join(homedir(), '.codex')
const HOME = '/tmp/codexhome-probe3'
const CWD = path.resolve(import.meta.dirname, '..', '..')

rmSync(HOME, { recursive: true, force: true })
mkdirSync(HOME, { recursive: true })
symlinkSync(path.join(DEFAULT_HOME, 'auth.json'), path.join(HOME, 'auth.json'))

const server = new CodexAppServer({
  cwd: CWD,
  args: [
    '--disable', 'plugins', '--disable', 'hooks', '--disable', 'apps',
    '--disable', 'memories', '--disable', 'browser_use', '--disable', 'computer_use',
    '-c', 'notify=[]', '-c', 'project_doc_max_bytes=0',
  ],
  env: { ...process.env, CODEX_HOME: HOME },
  name: 'archive-semantics',
})

/** The ids `thread/list` reports — what a client would render. */
async function listed(label) {
  const page = await server.request('thread/list', { limit: 20 }, 15_000)
  const ids = (page?.data ?? []).map(thread => thread.id)
  console.log(`${label.padEnd(34)} ${ids.length === 0 ? '(none)' : ids.map(id => id.slice(0, 8)).join(', ')}`)
  return ids
}

await server.request('initialize', {
  clientInfo: { name: 'dsh-probe', title: 'DSH Probe', version: '0.0.1' },
  capabilities: { experimentalApi: true, requestAttestation: false },
}, 20_000)

const started = await server.request('thread/start', {
  cwd: CWD, ephemeral: false, sandbox: 'read-only', approvalPolicy: 'never',
}, 30_000)
const threadId = started?.thread?.id
console.log(`thread ${threadId}\n`)

await listed('after thread/start')

await server.request('thread/archive', { threadId }, 15_000)
await listed('after thread/archive')

await server.request('thread/unarchive', { threadId }, 15_000)
await listed('after thread/unarchive')

// A section is the "put them in their own group" idea. Creating one twice with the same
// name must not pile up duplicates, or every thread would mint another group.
const first = await server.request('threadSection/create', { name: 'DSH' }, 15_000)
const second = await server.request('threadSection/create', { name: 'DSH' }, 15_000).catch(error => ({ error: String(error) }))
console.log(`section ids: ${first?.section?.id?.slice(0, 8)} / ${second?.section?.id?.slice(0, 8) ?? JSON.stringify(second)}`)
console.log(`${first?.section?.id === second?.section?.id ? 'PASS' : 'NOTE'}  creating the same section name twice ${first?.section?.id === second?.section?.id ? 'reuses one group' : 'makes a second group'}`)

const sectionId = first?.section?.id
await server.request('thread/section/move', { threadId, sectionId }, 15_000)
await listed('after thread/section/move')

// Does the section survive a restart? The app reads this state on launch, so a group that
// only exists in memory would be useless.
server.close()
const restarted = new CodexAppServer({
  cwd: CWD,
  args: [
    '--disable', 'plugins', '--disable', 'hooks', '--disable', 'apps',
    '--disable', 'memories', '--disable', 'browser_use', '--disable', 'computer_use',
    '-c', 'notify=[]', '-c', 'project_doc_max_bytes=0',
  ],
  env: { ...process.env, CODEX_HOME: HOME },
  name: 'archive-semantics-2',
})
await restarted.request('initialize', {
  clientInfo: { name: 'dsh-probe', title: 'DSH Probe', version: '0.0.1' },
  capabilities: { experimentalApi: true, requestAttestation: false },
}, 20_000)
const sections = await restarted.request('threadSection/list', {}, 15_000)
const names = (sections?.data ?? []).map(entry => entry.name)
console.log(`sections after restart: ${names.join(', ') || '(none)'}`)
console.log(`${names.includes('DSH') ? 'PASS' : 'FAIL'}  the section survives a restart`)
const afterRestart = await restarted.request('thread/list', { limit: 20 }, 15_000)
console.log(`thread/list after restart: ${(afterRestart?.data ?? []).length} thread(s)`)
restarted.close()
