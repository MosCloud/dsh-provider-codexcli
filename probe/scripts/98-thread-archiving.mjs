// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
#!/usr/bin/env node
// What can a client do about the threads it creates showing up in the Codex app?
//
// The app-server exposes archive, section and project RPCs; this probe discovers their
// shapes against an isolated CODEX_HOME, so nothing here touches the reader's real
// Codex state. Every call is attempted and its answer recorded verbatim: the point is
// to find out which of them work, not to assume.
//
// Run: node probe/scripts/98-thread-archiving.mjs
import { CodexAppServer } from "./lib/appserver.mjs";
import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const DEFAULT_HOME = path.join(homedir(), '.codex')
const HOME = '/tmp/codexhome-probe2'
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
  name: 'thread-archive-probe',
})

/** Call a method and describe what came back, without throwing. */
async function attempt(label, method, params, timeoutMs = 15_000) {
  try {
    const result = await server.request(method, params, timeoutMs)
    console.log(`PASS  ${label}  ${JSON.stringify(result)?.slice(0, 220) ?? 'undefined'}`)
    return { ok: true, result }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.log(`FAIL  ${label}  ${message.slice(0, 220)}`)
    return { ok: false, error: message }
  }
}

await server.request('initialize', {
  clientInfo: { name: 'dsh-probe', title: 'DSH Probe', version: '0.0.1' },
  capabilities: { experimentalApi: true, requestAttestation: false },
}, 20_000)

const started = await server.request('thread/start', {
  cwd: CWD, ephemeral: false, sandbox: 'read-only', approvalPolicy: 'never',
}, 30_000)
const threadId = started?.thread?.id
console.log(`thread: ${threadId}`)

// 1. Does the archive flag exist and can a client set it?
await attempt('thread/archive', 'thread/archive', { threadId })
await attempt('thread/list after archive', 'thread/list', { limit: 5 })
await attempt('thread/unarchive', 'thread/unarchive', { threadId })

// 2. Sections: the "put them in their own group" idea.
const section = await attempt('threadSection/create', 'threadSection/create', { name: 'DSH' })
const sectionId = section.result?.section?.id ?? section.result?.id
await attempt('threadSection/list', 'threadSection/list', {})
if (sectionId !== undefined) {
  await attempt('thread/section/move', 'thread/section/move', { threadId, sectionId })
  await attempt('thread/section/move (again)', 'thread/section/move', { threadId, sectionId, position: 0 })
}

// 3. Projects: the "their own project" idea.
const project = await attempt('project/create', 'project/create', { name: 'DSH' })
const projectId = project.result?.project?.id ?? project.result?.id
await attempt('project/list', 'project/list', {})
if (projectId !== undefined) {
  await attempt('thread/project/update', 'thread/project/update', { threadId, projectId })
  await attempt('thread/move', 'thread/move', { threadId, projectId })
}

// 4. What does the app actually list?
await attempt('thread/list (final)', 'thread/list', { limit: 5 })

server.close()
