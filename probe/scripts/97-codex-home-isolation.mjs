// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
#!/usr/bin/env node
// Does an isolated CODEX_HOME keep DSH's threads out of the user's Codex app?
//
// The question is concrete: a thread started with `ephemeral: false` writes a rollout
// under `$CODEX_HOME/sessions`, and the Codex desktop app lists what it finds in the
// default home. If a second home moves those files, the app stops seeing DSH's threads
// while auth keeps working through a symlinked `auth.json`.
//
// Run: node probe/scripts/97-codex-home-isolation.mjs
import { CodexAppServer } from "./lib/appserver.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const DEFAULT_HOME = path.join(homedir(), ".codex")
const ISOLATED_HOME = "/tmp/codexhome-probe"
const PROMPT = "reply with exactly: PONG"

/** Every rollout file under a Codex home, as a set of paths. */
function rollouts(home) {
  const out = new Set()
  const walk = dir => {
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name)
      const stat = statSync(full)
      if (stat.isDirectory()) walk(full)
      else if (name.endsWith('.jsonl')) out.add(full)
    }
  }
  walk(path.join(home, 'sessions'))
  return out
}

rmSync(ISOLATED_HOME, { recursive: true, force: true })
mkdirSync(ISOLATED_HOME, { recursive: true })
symlinkSync(path.join(DEFAULT_HOME, 'auth.json'), path.join(ISOLATED_HOME, 'auth.json'))

const beforeDefault = rollouts(DEFAULT_HOME)
const beforeIsolated = rollouts(ISOLATED_HOME)

const env = { ...process.env, CODEX_HOME: ISOLATED_HOME }
const server = new CodexAppServer({
  cwd: path.resolve(import.meta.dirname, '..', '..'),
  args: [
    '--disable', 'plugins', '--disable', 'hooks', '--disable', 'apps',
    '--disable', 'memories', '--disable', 'browser_use', '--disable', 'computer_use',
    '-c', 'notify=[]', '-c', 'project_doc_max_bytes=0',
  ],
  env,
  name: 'codex-home-probe',
})

const result = { loggedIn: null, threadId: null, turnFinished: false, error: null }
try {
  await server.request('initialize', {
    clientInfo: { name: 'dsh-probe', title: 'DSH Probe', version: '0.0.1' },
    capabilities: { experimentalApi: true, requestAttestation: false },
  }, 20_000)
  const account = await server.request('account/read', {}, 10_000).catch(() => null)
  result.loggedIn = account?.account ?? null

  const started = await server.request('thread/start', {
    cwd: path.resolve(import.meta.dirname, '..', '..'),
    ephemeral: false,
    sandbox: 'read-only',
    approvalPolicy: 'never',
  }, 30_000)
  result.threadId = started?.thread?.id ?? null

  const turn = await server.request('turn/start', {
    threadId: result.threadId,
    input: [{ type: 'text', text: PROMPT }],
  }, 30_000)
  const turnId = turn?.turn?.id
  // Wait for the turn to settle: the rollout is written as events arrive.
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const state = await server.request('thread/read', { threadId: result.threadId }, 10_000).catch(() => null)
    const turns = state?.thread?.turns ?? []
    const mine = turns.find(entry => entry.id === turnId)
    if (mine !== undefined && mine.status !== 'inProgress') {
      result.turnFinished = true
      break
    }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
} catch (error) {
  result.error = error instanceof Error ? error.message : String(error)
} finally {
  server.close()
}

const newDefault = [...rollouts(DEFAULT_HOME)].filter(file => !beforeDefault.has(file))
const newIsolated = [...rollouts(ISOLATED_HOME)].filter(file => !beforeIsolated.has(file))

console.log(`logged in:            ${JSON.stringify(result.loggedIn)}`)
console.log(`thread started:       ${result.threadId ?? '-'}`)
console.log(`turn finished:        ${result.turnFinished}`)
if (result.error !== null) console.log(`error:                ${result.error}`)
console.log(`new in default home:  ${newDefault.length}${newDefault.length > 0 ? ` → ${newDefault.join(', ')}` : ''}`)
console.log(`new in isolated home: ${newIsolated.length}${newIsolated.length > 0 ? ` → ${newIsolated.map(f => path.relative(ISOLATED_HOME, f)).join(', ')}` : ''}`)

const ok = result.turnFinished && newIsolated.length > 0 && newDefault.length === 0
console.log(`${ok ? 'PASS' : 'FAIL'}  an isolated CODEX_HOME takes the rollouts and leaves the default home alone`)
process.exitCode = ok ? 0 : 1
