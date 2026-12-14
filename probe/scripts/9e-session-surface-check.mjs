#!/usr/bin/env node
// Does the route run where the reader works, and with the file policy they chose?
//
// Two defects are covered, both found by measuring the running app:
//   1. Every conversation was pinned to the harness's own profile directory, because the
//      route fell back to `process.cwd()`. With a writable policy that means the model can
//      edit the harness's own configuration.
//   2. The file policy was hardcoded to read-only, so the reader's choice in the
//      conversation was silently overridden while the model was still told otherwise.
//
// Assertions read the arguments the adapter actually put on the wire, because a resume that
// "worked" with the wrong working directory looks fine from the outside.
//
// Run: node probe/scripts/9e-session-surface-check.mjs
import { CodexChatAdapter } from '../../lib/adapter.js'

let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}

function makeServer() {
  let seq = 0
  const calls = []
  const listeners = []
  const emit = (method, params) => { for (const listener of listeners) listener(method, params) }
  return {
    running: true,
    userAgent: 'stub/0.0.0',
    calls,
    onNotification(handler) {
      listeners.push(handler)
      return () => { const at = listeners.indexOf(handler); if (at >= 0) listeners.splice(at, 1) }
    },
    async request(method, params) {
      calls.push({ method, params })
      if (method === 'thread/start') { seq += 1; return { thread: { id: `thread-${seq}` } } }
      if (method === 'thread/resume') return { thread: { id: params.threadId } }
      if (method === 'turn/start') {
        const turnId = `turn-${calls.length}`
        setTimeout(() => {
          emit('item/agentMessage/delta', { threadId: params.threadId, turnId, delta: 'ok' })
          emit('turn/completed', { threadId: params.threadId, turnId, turn: { id: turnId, status: 'completed', items: [] } })
        }, 0)
        return { turn: { id: turnId } }
      }
      return {}
    },
  }
}

/**
 * One adapter over a stub child.
 *
 * `sandboxFor` and `cwdFor` stand in for the harness services: what matters here is that
 * the route passes their answers through, not how the harness resolves them.
 */
function makeAdapter(server, { mode, cwd, surfaceFn, deploymentCwd = '/deployment', surface = true, idleRecycleMs = 60_000 } = {}) {
  return new CodexChatAdapter(
    { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
    () => server,
    {},
    {
      cwd: () => deploymentCwd,
      ...surface === false ? {} : {
        // A live reading, not a snapshot: these stand or fall on the value the harness
        // answers at the moment of the call.
        sessionSurface: () => (surfaceFn !== undefined
          ? surfaceFn()
          : (mode === undefined || cwd === undefined ? undefined : { mode, cwd })),
      },
      idleRecycleMs: () => idleRecycleMs,
      maxThreads: () => 32,
      enabledModels: () => [],
      threadSection: () => '',
      ensureServer: async () => server,
      serverStopNotice: () => undefined,
    },
    30_000,
    { warn: () => {}, debug: () => {} },
  )
}

const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
const turn = async (adapter, sessionId, text = 'hello', history = []) => {
  for await (const _chunk of adapter.stream({
    model: 'gpt-6.3-astra', messages: [...history, user(text)], sessionId,
  })) { /* drain */ }
}
const first = (server, method) => server.calls.find(call => call.method === method)

// --- 1. the turn runs in the session's directory, not the deployment's -------------
{
  const server = makeServer()
  const adapter = makeAdapter(server, { mode: 'read-only', cwd: '/Users/someone/project' })
  await turn(adapter, 'session-cwd')
  check(first(server, 'thread/start')?.params?.cwd === '/Users/someone/project',
    'the thread starts in the session directory',
    String(first(server, 'thread/start')?.params?.cwd))
  check(first(server, 'turn/start')?.params?.cwd === '/Users/someone/project',
    'and every turn repeats it, so a moved directory follows',
    String(first(server, 'turn/start')?.params?.cwd))
}

// --- 2. a moving directory is followed by the next turn ---------------------------
{
  const server = makeServer()
  let directory = '/work/one'
  const adapter = makeAdapter(server, {
    idleRecycleMs: 1,
    surfaceFn: () => (directory === '' ? undefined : { mode: 'read-only', cwd: directory }),
  })
  await turn(adapter, 'session-move', 'first')
  directory = '/work/two'
  // Carry the earlier message: with nothing new the payload builder rebuilds the thread on
  // its own, and that path would make this assertion pass without the directory ever being
  // compared.
  await turn(adapter, 'session-move', 'second', [user('first')])
  // `thread/start` fixed the writable root, so the thread has to be told the new one — but
  // it is reattached rather than replaced, or every move would leave another conversation
  // behind in the Codex app.
  const starts = server.calls.filter(call => call.method === 'thread/start')
  const resumed = server.calls.filter(call => call.method === 'thread/resume')
  const turns = server.calls.filter(call => call.method === 'turn/start')
  check(starts.length === 1, 'a moved session keeps its thread', `${starts.length} thread/start`)
  check(resumed.length === 1 && resumed[0]?.params?.cwd === '/work/two',
    'and reattaches it in the new directory', String(resumed[0]?.params?.cwd))
  check(turns.at(-1)?.params?.cwd === '/work/two', 'the new turn names that directory',
    String(turns.at(-1)?.params?.cwd))
}

// --- 3. no session directory means the deployment one ------------------------------
{
  const server = makeServer()
  const adapter = makeAdapter(server, { surface: false, deploymentCwd: '/deployment' })
  await turn(adapter, 'session-nodir')
  check(first(server, 'thread/start')?.params?.cwd === '/deployment',
    'without a session directory the deployment one is used',
    String(first(server, 'thread/start')?.params?.cwd))
}

// --- 4. each file policy reaches the wire unchanged --------------------------------
for (const mode of ['read-only', 'workspace-write', 'danger-full-access']) {
  const server = makeServer()
  const adapter = makeAdapter(server, { mode, cwd: '/work' })
  await turn(adapter, `session-${mode}`)
  check(first(server, 'thread/start')?.params?.sandbox === mode,
    `the "${mode}" policy reaches the wire unchanged`,
    String(first(server, 'thread/start')?.params?.sandbox))
}

// --- 5. an unreadable policy stays read-only --------------------------------------
{
  const server = makeServer()
  const adapter = makeAdapter(server, { surface: false })
  await turn(adapter, 'session-unknown')
  check(first(server, 'thread/start')?.params?.sandbox === 'read-only',
    'a session whose policy cannot be read gets the narrowest surface',
    String(first(server, 'thread/start')?.params?.sandbox))
}

// --- 6. a tightened policy reaches an existing thread on resume --------------------
{
  const server = makeServer()
  let mode = 'danger-full-access'
  const adapter = makeAdapter(server, {
    surfaceFn: () => ({ mode, cwd: '/work' }),
  })
  await turn(adapter, 'session-tighten', 'first')
  mode = 'read-only'
  // Idle past the window so the next turn reattaches instead of reusing blindly.
  await new Promise(resolve => setTimeout(resolve, 5))
  await turn(adapter, 'session-tighten', 'second', [user('first')])
  const resumed = server.calls.filter(call => call.method === 'thread/resume')
  check(resumed.length === 1, 'the tightened session reattached', `${resumed.length}`)
  check(resumed[0]?.params?.sandbox === 'read-only',
    'and the new policy went with it, so a tightened mode cannot linger',
    String(resumed[0]?.params?.sandbox))
  check(resumed[0]?.params?.cwd === '/work', 'the directory went with it too',
    String(resumed[0]?.params?.cwd))
}

// --- 6b. the other direction: a widened policy also reaches the thread -----------
//
// Tightening is the safety-critical direction, but widening has its own failure mode: a
// resume that keeps the narrow policy leaves the reader believing the model can write
// while it still reports it cannot.
{
  const server = makeServer()
  let mode = 'read-only'
  const adapter = makeAdapter(server, { idleRecycleMs: 1, surfaceFn: () => ({ mode, cwd: '/work' }) })
  await turn(adapter, 'session-widen', 'first')
  mode = 'workspace-write'
  await new Promise(resolve => setTimeout(resolve, 5))
  await turn(adapter, 'session-widen', 'second', [user('first')])
  const resumed = server.calls.filter(call => call.method === 'thread/resume')
  check(resumed[0]?.params?.sandbox === 'workspace-write',
    'a widened policy reaches the thread too', String(resumed[0]?.params?.sandbox))
}

// --- 6c. a directory move and a policy change in the same turn -------------------
{
  const server = makeServer()
  let surface = { mode: 'workspace-write', cwd: '/work/one' }
  const adapter = makeAdapter(server, { idleRecycleMs: 1, surfaceFn: () => surface })
  await turn(adapter, 'session-both', 'first')
  surface = { mode: 'danger-full-access', cwd: '/work/two' }
  await new Promise(resolve => setTimeout(resolve, 5))
  await turn(adapter, 'session-both', 'second', [user('first')])
  const resumed = server.calls.filter(call => call.method === 'thread/resume')
  check(resumed[0]?.params?.cwd === '/work/two' && resumed[0]?.params?.sandbox === 'danger-full-access',
    'both overrides travel on the same reattach',
    `${String(resumed[0]?.params?.cwd)} / ${String(resumed[0]?.params?.sandbox)}`)
}

// --- 7. approval is never asked for, in any mode ----------------------------------
{
  for (const mode of ['read-only', 'workspace-write', 'danger-full-access']) {
    const server = makeServer()
    const adapter = makeAdapter(server, { mode, cwd: '/work' })
    await turn(adapter, `session-approval-${mode}`)
    const asked = first(server, 'thread/start')?.params?.approvalPolicy
    check(asked === 'never', `"${mode}" never asks for approval this surface cannot answer`,
      String(asked))
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
