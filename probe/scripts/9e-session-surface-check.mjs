#!/usr/bin/env node
// Step 3 wire-shape check: DSH owns the surface, and every turn carries it.
//
// This stub proves the exact arguments the adapter puts on the wire and its
// fail-visible behavior. Actual filesystem/network effects of the policy shape
// are established by the real-CLI experiments i2/i4 and their recorded evidence.
//
// Run: node probe/scripts/9e-session-surface-check.mjs
import { isDeepStrictEqual } from 'node:util'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { validateNotification, validateRequest, validateResponse } from '../../scripts/lib/codex-schema.mjs'
import { threadResumeResponse, threadStartResponse } from '../../scripts/lib/codex-fixtures.mjs'

let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}

const READ_ONLY = { type: 'readOnly', networkAccess: false }
const WORKSPACE_WRITE = {
  type: 'workspaceWrite', writableRoots: [], networkAccess: false,
  excludeSlashTmp: false, excludeTmpdirEnvVar: false,
}
const DANGER = { type: 'dangerFullAccess' }
const POLICY = { 'read-only': READ_ONLY, 'workspace-write': WORKSPACE_WRITE, 'danger-full-access': DANGER }

function makeServer({ threadProfile, resumeProfile } = {}) {
  let seq = 0
  const calls = []
  const listeners = []
  const emit = (method, params) => { for (const listener of listeners) listener(method, params) }
  const checkedResponse = (method, result) => {
    const invalid = validateResponse(method, result)
    if (invalid.length > 0) {
      failures += 1
      console.log(`FAIL  schema-invalid ${method} response: ${invalid.join('; ')}`)
    }
    return result
  }
  return {
    running: true,
    userAgent: 'stub/0.0.0',
    calls,
    onNotification(handler) {
      const checked = (method, params) => {
        const invalid = validateNotification(method, params)
        if (invalid.length > 0) {
          failures += 1
          console.log(`FAIL  schema-invalid notification ${method}: ${invalid.join('; ')}`)
        }
        handler(method, params)
      }
      listeners.push(checked)
      return () => { const at = listeners.indexOf(checked); if (at >= 0) listeners.splice(at, 1) }
    },
    async request(method, params) {
      calls.push({ method, params })
      const invalid = validateRequest(method, params)
      if (invalid.length > 0) {
        failures += 1
        console.log(`FAIL  schema-invalid request ${method}: ${invalid.join('; ')}`)
      }
      if (method === 'thread/start') {
        seq += 1
        const result = threadStartResponse(`thread-${seq}`, {
          ephemeral: params.ephemeral === true,
          cwd: params.cwd ?? '/tmp',
        })
        if (threadProfile !== undefined) result.activePermissionProfile = threadProfile
        return checkedResponse(method, result)
      }
      if (method === 'thread/resume') {
        const result = threadResumeResponse(params.threadId, { ephemeral: false })
        if (resumeProfile !== undefined) result.activePermissionProfile = resumeProfile
        return checkedResponse(method, result)
      }
      if (method === 'turn/start') {
        const turnId = `turn-${calls.length}`
        setTimeout(() => {
          emit('item/agentMessage/delta', { threadId: params.threadId, turnId, itemId: 'item-1', delta: 'ok' })
          emit('turn/completed', { threadId: params.threadId, turn: { id: turnId, status: 'completed', items: [] } })
        }, 0)
        return checkedResponse(method, { turn: { id: turnId, status: 'inProgress', items: [] } })
      }
      return {}
    },
  }
}

function makeAdapter(server, {
  mode, cwd, surfaceFn, deploymentCwd = '/deployment', surface = true, idleRecycleMs = 60_000,
  onEnsureServer,
} = {}) {
  return new CodexChatAdapter(
    { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
    () => server,
    {},
    {
      cwd: () => deploymentCwd,
      ...surface === false ? {} : {
        sessionSurface: () => (surfaceFn !== undefined
          ? surfaceFn()
          : (mode === undefined || cwd === undefined ? undefined : { mode, cwd })),
      },
      idleRecycleMs: () => idleRecycleMs,
      maxThreads: () => 32,
      enabledModels: () => [],
      threadSection: () => '',
      ensureServer: async () => { onEnsureServer?.(); return server },
      serverStopNotice: () => undefined,
    },
    30_000,
    { warn: () => {}, debug: () => {} },
  )
}

const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
const assistant = text => ({ role: 'assistant', content: [{ type: 'text', text }] })
const turn = async (adapter, sessionId, text = 'hello', history = []) => {
  for await (const _chunk of adapter.stream({
    model: 'gpt-6.3-astra', messages: [...history, user(text)], sessionId,
  })) { /* drain */ }
}
const first = (server, method) => server.calls.find(call => call.method === method)
const all = (server, method) => server.calls.filter(call => call.method === method)

async function rejection(adapter, sessionId, text = 'hello', history = []) {
  try {
    await turn(adapter, sessionId, text, history)
    return undefined
  } catch (error) {
    return error
  }
}

// --- 1. every mode sends a complete policy + cwd + roots on every turn ------------
for (const mode of ['read-only', 'workspace-write', 'danger-full-access']) {
  const server = makeServer()
  const adapter = makeAdapter(server, { mode, cwd: '/work/session' })
  await turn(adapter, `session-${mode}`)
  const start = first(server, 'thread/start')?.params
  const asks = all(server, 'turn/start')
  const ask = asks[0]?.params
  check(start?.cwd === '/work/session'
    && isDeepStrictEqual(start?.runtimeWorkspaceRoots, ['/work/session']),
  `"${mode}" thread start uses the session cwd and only its runtime root`, JSON.stringify(start))
  check(start?.sandbox === mode && start?.approvalPolicy === 'never',
    `"${mode}" thread start carries the initial mode and never asks`, JSON.stringify({ sandbox: start?.sandbox, approval: start?.approvalPolicy }))
  check(ask?.cwd === '/work/session'
    && isDeepStrictEqual(ask?.runtimeWorkspaceRoots, ['/work/session']),
  `"${mode}" turn carries cwd and runtimeWorkspaceRoots:[cwd]`, JSON.stringify({ cwd: ask?.cwd, roots: ask?.runtimeWorkspaceRoots }))
  check(isDeepStrictEqual(ask?.sandboxPolicy, POLICY[mode]),
    `"${mode}" turn carries the complete explicit sandboxPolicy`, JSON.stringify(ask?.sandboxPolicy))
  check(ask?.approvalPolicy === 'never' && ask?.model === 'gpt-6.3-astra'
    && ask?.permissions === undefined,
  `"${mode}" turn never asks, names its model, and does not send permissions`, JSON.stringify({ approval: ask?.approvalPolicy, model: ask?.model, permissions: ask?.permissions }))
  check(asks.length === 1, `"${mode}" sends exactly one turn/start`, `${asks.length}`)
}

// --- 2. directory and policy moves are per-turn inputs, without resume -------------
{
  const server = makeServer()
  let surface = { mode: 'read-only', cwd: '/work/one' }
  const adapter = makeAdapter(server, { idleRecycleMs: 600_000, surfaceFn: () => surface })
  await turn(adapter, 'session-live', 'first')
  surface = { mode: 'workspace-write', cwd: '/work/two' }
  await turn(adapter, 'session-live', 'second', [user('first'), assistant('ok')])
  surface = { mode: 'danger-full-access', cwd: '/work/three' }
  await turn(adapter, 'session-live', 'third', [user('first'), assistant('ok'), user('second'), assistant('ok')])
  const starts = all(server, 'thread/start')
  const resumes = all(server, 'thread/resume')
  const turns = all(server, 'turn/start').map(call => call.params)
  check(starts.length === 1, 'changing cwd/policy does not create another thread', `${starts.length} thread/start`)
  check(resumes.length === 0, 'a live thread needs no resume for a move or policy change', `${resumes.length} thread/resume`)
  check(turns[0]?.cwd === '/work/one' && isDeepStrictEqual(turns[0]?.runtimeWorkspaceRoots, ['/work/one'])
    && isDeepStrictEqual(turns[0]?.sandboxPolicy, READ_ONLY),
  'first live turn carries one/read-only', JSON.stringify({ cwd: turns[0]?.cwd, policy: turns[0]?.sandboxPolicy }))
  check(turns[1]?.cwd === '/work/two' && isDeepStrictEqual(turns[1]?.runtimeWorkspaceRoots, ['/work/two'])
    && isDeepStrictEqual(turns[1]?.sandboxPolicy, WORKSPACE_WRITE),
  'widening plus moving applies on the very next turn', JSON.stringify({ cwd: turns[1]?.cwd, policy: turns[1]?.sandboxPolicy }))
  check(turns[2]?.cwd === '/work/three' && isDeepStrictEqual(turns[2]?.runtimeWorkspaceRoots, ['/work/three'])
    && isDeepStrictEqual(turns[2]?.sandboxPolicy, DANGER),
  'a second move/policy change applies on the next turn too', JSON.stringify({ cwd: turns[2]?.cwd, policy: turns[2]?.sandboxPolicy }))
}

// --- 2b. tightening in the same directory with complete history -------------------
{
  const server = makeServer()
  let surface = { mode: 'danger-full-access', cwd: '/work/same' }
  const adapter = makeAdapter(server, { idleRecycleMs: 600_000, surfaceFn: () => surface })
  const firstPrompt = user('first')
  await turn(adapter, 'session-tighten', 'first')
  surface = { mode: 'read-only', cwd: '/work/same' }
  await turn(adapter, 'session-tighten', 'second', [firstPrompt, assistant('ok')])
  const thirdHistory = [firstPrompt, assistant('ok'), user('second'), assistant('ok')]
  await turn(adapter, 'session-tighten', 'third', thirdHistory)
  const starts = all(server, 'thread/start')
  const resumes = all(server, 'thread/resume')
  const rawTurns = all(server, 'turn/start')
  const turns = rawTurns.map(call => call.params)
  check(starts.length === 1 && resumes.length === 0 && rawTurns.length === 3,
    'same-directory tightening reuses one live thread with three turns',
    JSON.stringify({ starts: starts.length, resumes: resumes.length, turns: rawTurns.length }))
  check(typeof turns[0]?.threadId === 'string' && turns[0].threadId.length > 0
    && turns.every(params => params.threadId === turns[0].threadId),
  'all three turns name the same non-empty threadId', JSON.stringify(turns.map(params => params.threadId)))
  check(isDeepStrictEqual(turns[0]?.sandboxPolicy, DANGER),
    'the first same-directory turn carries dangerFullAccess', JSON.stringify(turns[0]?.sandboxPolicy))
  check(isDeepStrictEqual(turns[1]?.sandboxPolicy, READ_ONLY)
    && turns[1]?.cwd === '/work/same'
    && isDeepStrictEqual(turns[1]?.runtimeWorkspaceRoots, ['/work/same'])
    && turns[1]?.approvalPolicy === 'never',
  'the next same-directory turn carries full read-only policy, root, and never-approval',
  JSON.stringify({ policy: turns[1]?.sandboxPolicy, cwd: turns[1]?.cwd, roots: turns[1]?.runtimeWorkspaceRoots, approval: turns[1]?.approvalPolicy }))
  const { input: _secondInput, ...secondPayload } = turns[1] ?? {}
  const { input: _thirdInput, ...thirdPayload } = turns[2] ?? {}
  check(isDeepStrictEqual(turns[2]?.sandboxPolicy, READ_ONLY)
    && isDeepStrictEqual(thirdPayload, secondPayload),
  'the third same-directory turn repeats the complete read-only payload and never omits it',
  JSON.stringify(turns[2]))
}

// --- 3. no session id is the narrow chat case in the deployment directory ---------
{
  const server = makeServer()
  const adapter = makeAdapter(server, { surface: false, deploymentCwd: '/deployment' })
  await turn(adapter, undefined)
  const start = first(server, 'thread/start')?.params
  const ask = first(server, 'turn/start')?.params
  check(start?.cwd === '/deployment' && start?.sandbox === 'read-only'
    && isDeepStrictEqual(start?.runtimeWorkspaceRoots, ['/deployment']),
  'sessionless call uses the deployment cwd read-only', JSON.stringify(start))
  check(ask?.cwd === '/deployment' && isDeepStrictEqual(ask?.runtimeWorkspaceRoots, ['/deployment'])
    && isDeepStrictEqual(ask?.sandboxPolicy, READ_ONLY),
  'sessionless turn repeats the read-only policy and root', JSON.stringify({ cwd: ask?.cwd, policy: ask?.sandboxPolicy }))
}

// --- 4. unresolved or invalid DSH surface fails before any RPC --------------------
{
  const missing = makeServer()
  const missingAdapter = makeAdapter(missing, { surface: false })
  const missingError = await rejection(missingAdapter, 'session-missing')
  check(missingError?.code === 'INVALID_REQUEST' && /cannot resolve the file policy/.test(String(missingError?.message)),
    'a session with no surface fails the request', JSON.stringify({ code: missingError?.code, message: missingError?.message }))
  check(missing.calls.length === 0, 'missing surface sends no thread/start, thread/resume, or turn/start', `${missing.calls.length} RPC(s)`)
}
{
  let ensured = 0
  const server = makeServer()
  const adapter = makeAdapter(server, {
    surfaceFn: () => null, onEnsureServer: () => { ensured += 1 },
  })
  const error = await rejection(adapter, 'session-null-surface', 'hello', [])
  check(error?.code === 'INVALID_REQUEST' && /cannot resolve the file policy/.test(String(error?.message)),
    'a null surfaced response fails as INVALID_REQUEST, not a TypeError',
    JSON.stringify({ code: error?.code, message: error?.message }))
  check(ensured === 0 && server.calls.length === 0,
    'a null surface prevents even the cold app-server start', JSON.stringify({ ensured, rpc: server.calls.length }))
}
{
  let ensured = 0
  const server = makeServer()
  const adapter = makeAdapter(server, {
    surfaceFn: () => {
      const error = new Error('SANDBOX_INVALID_ROOT: workspace root must be absolute')
      error.code = 'SANDBOX_INVALID_ROOT'
      throw error
    },
    onEnsureServer: () => { ensured += 1 },
  })
  const error = await rejection(adapter, 'session-surface-throws')
  check(error?.code === 'INVALID_REQUEST'
    && /cannot resolve the file policy/.test(String(error?.message))
    && /SANDBOX_INVALID_ROOT/.test(String(error?.message)),
  'a DSH sandbox resolution error is normalized to INVALID_REQUEST', JSON.stringify({ code: error?.code, message: error?.message }))
  check(ensured === 0 && server.calls.length === 0,
    'a thrown surface error prevents cold app-server start and all RPCs',
    JSON.stringify({ ensured, rpc: server.calls.length }))
}
{
  const unknown = makeServer()
  const adapter = makeAdapter(unknown, { surfaceFn: () => ({ mode: 'mystery-mode', cwd: '/work' }) })
  const error = await rejection(adapter, 'session-unknown-mode')
  check(error?.code === 'INVALID_REQUEST' && /unknown file policy/.test(String(error?.message)),
    'an unknown mode fails instead of falling back to read-only', JSON.stringify({ code: error?.code, message: error?.message }))
  check(unknown.calls.length === 0, 'unknown mode sends no RPC', `${unknown.calls.length}`)
}
for (const [label, badCwd] of [['empty', ''], ['blank', '   '], ['relative', 'work/relative'], ['nul', '/work/\0bad']]) {
  const server = makeServer()
  const adapter = makeAdapter(server, { surfaceFn: () => ({ mode: 'workspace-write', cwd: badCwd }) })
  const error = await rejection(adapter, `session-bad-cwd-${label}`)
  check(error?.code === 'INVALID_REQUEST' && /invalid workspace directory/.test(String(error?.message)),
    `a ${label} session cwd fails the request`, JSON.stringify({ code: error?.code, message: error?.message }))
  check(server.calls.length === 0, `a ${label} session cwd sends no RPC`, `${server.calls.length}`)
}
{
  const server = makeServer()
  const adapter = makeAdapter(server, { surface: false, deploymentCwd: 'relative/deployment' })
  const error = await rejection(adapter, undefined)
  check(error?.code === 'INVALID_REQUEST' && /configured cwd is invalid/.test(String(error?.message)),
    'an invalid configured cwd fails a sessionless request', JSON.stringify({ code: error?.code, message: error?.message }))
  check(server.calls.length === 0, 'invalid configured cwd sends no RPC', `${server.calls.length}`)
}
{
  const server = makeServer()
  let available = true
  const adapter = makeAdapter(server, {
    surfaceFn: () => available ? { mode: 'danger-full-access', cwd: '/work' } : undefined,
  })
  await turn(adapter, 'session-lost-surface', 'first')
  available = false
  const error = await rejection(adapter, 'session-lost-surface', 'second', [user('first')])
  const turns = all(server, 'turn/start')
  check(error?.code === 'INVALID_REQUEST' && turns.length === 1,
    'losing the surface after a full-access turn fails without keeping the old permission',
    JSON.stringify({ code: error?.code, turns: turns.length }))
}

// --- 5. activePermissionProfile: built-ins tolerated, unknown fails visibly --------
{
  const server = makeServer({ threadProfile: { id: ':workspace', extends: null } })
  const adapter = makeAdapter(server, { mode: 'workspace-write', cwd: '/work' })
  const error = await rejection(adapter, 'session-builtin-profile')
  check(error === undefined && all(server, 'turn/start').length === 1,
    'a reported built-in profile is tolerated because every turn is explicit', String(error?.message))
}
{
  const server = makeServer({ threadProfile: { id: 'custom-profile', extends: ':workspace' } })
  const adapter = makeAdapter(server, { mode: 'workspace-write', cwd: '/work' })
  const error = await rejection(adapter, 'session-unknown-profile')
  check(error?.code === 'INVALID_CONFIG' && /unsupported active permission profile/.test(String(error?.message)),
    'a user-defined/unknown active profile fails visibly', JSON.stringify({ code: error?.code, message: error?.message }))
  check(all(server, 'turn/start').length === 0, 'unknown active profile sends no turn/start', `${all(server, 'turn/start').length}`)
  const retry = adapter.providerRetryPolicy()
  check(retry.mode === 'normal' && !retry.retryableCodes.includes('INVALID_CONFIG'),
    'INVALID_CONFIG profile failure is not in the route retry set', JSON.stringify(retry.retryableCodes))
}
{
  const server = makeServer({ resumeProfile: { id: 'mystery-on-resume' } })
  const adapter = makeAdapter(server, { idleRecycleMs: 1, mode: 'read-only', cwd: '/work' })
  await turn(adapter, 'session-unknown-resume-profile', 'first')
  await new Promise(resolve => setTimeout(resolve, 5))
  const error = await rejection(adapter, 'session-unknown-resume-profile', 'second', [user('first'), assistant('ok')])
  check(error?.code === 'INVALID_CONFIG' && /unsupported active permission profile/.test(String(error?.message)),
    'an unknown active profile on resume fails visibly', JSON.stringify({ code: error?.code, message: error?.message }))
  check(all(server, 'turn/start').length === 1, 'unknown resume profile sends no second turn/start', `${all(server, 'turn/start').length}`)
}

// --- 6. resume still verifies a thread but never carries a refresh -----------------
{
  const server = makeServer()
  let surface = { mode: 'danger-full-access', cwd: '/work/one' }
  const adapter = makeAdapter(server, { idleRecycleMs: 1, surfaceFn: () => surface })
  await turn(adapter, 'session-resume-wire', 'first')
  surface = { mode: 'read-only', cwd: '/work/two' }
  await new Promise(resolve => setTimeout(resolve, 5))
  await turn(adapter, 'session-resume-wire', 'second', [user('first'), assistant('ok')])
  const resumes = all(server, 'thread/resume')
  const turns = all(server, 'turn/start').map(call => call.params)
  check(resumes.length === 1, 'an idle thread is still resumed for verification', `${resumes.length}`)
  check(isDeepStrictEqual(resumes[0]?.params, { threadId: turns[0]?.threadId, excludeTurns: true }),
    'resume carries only threadId and excludeTurns, never cwd or sandbox',
    JSON.stringify(resumes[0]?.params))
  check(turns[1]?.cwd === '/work/two'
    && isDeepStrictEqual(turns[1]?.runtimeWorkspaceRoots, ['/work/two'])
    && isDeepStrictEqual(turns[1]?.sandboxPolicy, READ_ONLY)
    && turns[1]?.approvalPolicy === 'never',
  'the next turn after resume carries the tightened policy/cwd/root itself',
  JSON.stringify({ cwd: turns[1]?.cwd, roots: turns[1]?.runtimeWorkspaceRoots, policy: turns[1]?.sandboxPolicy }))
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
