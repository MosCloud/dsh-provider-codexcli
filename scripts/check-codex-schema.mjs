#!/usr/bin/env node
// Do the protocol payloads used by the route still match the committed Codex
// schema? This checks representative adapter payloads and the negative shapes
// that must be rejected; active probes also import this validator, so a fixture
// or an outgoing request cannot drift silently.
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readCodexAnchor } from './lib/codex-anchor.mjs'
import {
  NOTIFICATION_SCHEMAS, REQUEST_SCHEMAS, RESPONSE_SCHEMAS, hasSchemaDefinition,
  validateNamed, validateNotification, validateRequest, validateResponse,
} from './lib/codex-schema.mjs'
import { threadResumeResponse, threadStartResponse } from './lib/codex-fixtures.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const codexVersion = readCodexAnchor(root).codexVersion

let failures = 0
const valid = (label, errors) => {
  const ok = errors.length === 0
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  ${errors.join('; ')}`}`)
  if (!ok) failures += 1
}
const invalid = (label, errors, pattern) => {
  const ok = errors.length > 0 && (pattern === undefined || pattern.test(errors.join('; ')))
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? `  ${errors[0]}` : '  accepted an invalid shape'}`)
  if (!ok) failures += 1
}

for (const name of [
  ...Object.values(REQUEST_SCHEMAS), ...Object.values(NOTIFICATION_SCHEMAS),
  ...Object.values(RESPONSE_SCHEMAS), 'SandboxPolicy',
]) {
  valid(`schema ${name} exists`, hasSchemaDefinition(name) ? [] : [`missing definition ${name}`])
}

// Outgoing request shapes used by the adapter.
valid('initialize request', validateRequest('initialize', {
  clientInfo: { name: 'codex_exec', title: 'codex', version: codexVersion },
  capabilities: { experimentalApi: true, requestAttestation: false },
}))
valid('model/list request', validateRequest('model/list', {}))
valid('thread/start request', validateRequest('thread/start', {
  model: 'gpt-6.3-astra', cwd: '/work', ephemeral: false, sandbox: 'workspace-write',
  approvalPolicy: 'never', serviceTier: 'default', baseInstructions: 'be brief',
}))
valid('thread/resume request', validateRequest('thread/resume', {
  threadId: 'thread-1', excludeTurns: true, cwd: '/work', sandbox: 'read-only',
}))
valid('thread/turns/list request', validateRequest('thread/turns/list', {
  threadId: 'thread-1', itemsView: 'full', limit: 100,
}))
valid('thread/delete request', validateRequest('thread/delete', { threadId: 'thread-1' }))
valid('thread section requests', [
  ...validateRequest('threadSection/list', {}),
  ...validateRequest('threadSection/create', { name: 'DSH' }),
  ...validateRequest('thread/section/move', { threadId: 'thread-1', sectionId: 'section-1' }),
])
valid('turn/start request', validateRequest('turn/start', {
  threadId: 'thread-1',
  input: [{ type: 'text', text: 'hello', text_elements: [] }],
  model: 'gpt-6.3-astra', cwd: '/work', effort: 'high',
}))
valid('turn/interrupt request', validateRequest('turn/interrupt', {
  threadId: 'thread-1', turnId: 'turn-1',
}))
valid('model/list response', validateResponse('model/list', { data: [] }))
valid('thread/start response', validateResponse('thread/start', threadStartResponse('thread-1')))
valid('thread/resume response', validateResponse('thread/resume', threadResumeResponse('thread-1')))
valid('turn/start response', validateResponse('turn/start', {
  turn: { id: 'turn-1', status: 'inProgress', items: [] },
}))
valid('thread/turns/list response', validateResponse('thread/turns/list', {
  data: [{
    id: 'turn-1', status: 'completed',
    items: [{ id: 'item-1', type: 'userMessage', content: [{ type: 'text', text: 'q1' }] }],
  }],
}))
valid('threadSection responses', [
  ...validateResponse('threadSection/list', { data: [{ id: 'section-1', name: 'DSH' }] }),
  ...validateResponse('threadSection/create', { section: { id: 'section-1', name: 'DSH' } }),
  ...validateResponse('thread/section/move', {}),
])

// Notifications consumed by the adapter.
valid('delta notification', validateNotification('item/agentMessage/delta', {
  threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-1', delta: 'hello',
}))
valid('completion notification', validateNotification('turn/completed', {
  threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', items: [] },
}))
valid('usage notification', validateNotification('thread/tokenUsage/updated', {
  threadId: 'thread-1', turnId: 'turn-1',
  tokenUsage: {
    last: {
      cachedInputTokens: 0, inputTokens: 3, outputTokens: 2,
      reasoningOutputTokens: 0, totalTokens: 5,
    },
    total: {
      cachedInputTokens: 0, inputTokens: 3, outputTokens: 2,
      reasoningOutputTokens: 0, totalTokens: 5,
    },
  },
}))
valid('error notification', validateNotification('error', {
  threadId: 'thread-1', turnId: 'turn-1', willRetry: false, error: { message: 'upstream said no' },
}))

// Sandbox policies the repair will emit.
valid('readOnly policy', validateNamed('SandboxPolicy', { type: 'readOnly', networkAccess: false }))
valid('workspaceWrite policy', validateNamed('SandboxPolicy', {
  type: 'workspaceWrite', writableRoots: [], networkAccess: false,
  excludeSlashTmp: false, excludeTmpdirEnvVar: false,
}))
valid('dangerFullAccess policy', validateNamed('SandboxPolicy', { type: 'dangerFullAccess' }))

// Negative controls: a schema or fixture change that loses a required field must fail.
invalid('completion without turn.id is rejected',
  validateNotification('turn/completed', { threadId: 'thread-1', turn: { status: 'completed', items: [] } }),
  /required property 'id'/)
invalid('delta without itemId is rejected',
  validateNotification('item/agentMessage/delta', { threadId: 'thread-1', turnId: 'turn-1', delta: 'x' }),
  /required property 'itemId'/)
invalid('completion with a top-level stray field is rejected',
  validateNotification('turn/completed', {
    threadId: 'thread-1', turnId: 'stray', turn: { id: 'turn-1', status: 'completed', items: [] },
  }), /unknown field "turnId"/)
invalid('misspelled turn/start field is rejected',
  validateRequest('turn/start', {
    threadId: 'thread-1', input: [{ type: 'text', text: 'x', text_elements: [] }], sandboxPolic: {},
  }), /unknown field "sandboxPolic"/)
invalid('turn/start with a non-array input is rejected',
  validateRequest('turn/start', { threadId: 'thread-1', input: 'hello' }), /input/)
invalid('unknown request method is rejected',
  validateRequest('turn/strat', { threadId: 'thread-1' }), /unknown request method/)
invalid('permissions and sandboxPolicy cannot be combined',
  validateRequest('turn/start', {
    threadId: 'thread-1', input: [{ type: 'text', text: 'x', text_elements: [] }],
    permissions: 'profile', sandboxPolicy: { type: 'dangerFullAccess' },
  }), /permissions cannot be combined/)
invalid('nested sandboxPolicy misspelling is rejected on turn/start',
  validateRequest('turn/start', {
    threadId: 'thread-1', input: [{ type: 'text', text: 'x', text_elements: [] }],
    sandboxPolicy: { type: 'workspaceWrite', networkAcces: true },
  }), /networkAcces/)
invalid('a misspelled sandbox policy field is rejected',
  validateNamed('SandboxPolicy', { type: 'readOnly', networkAcces: true }), /unknown field "networkAcces"/)
invalid('turn/start response without turn items/status is rejected',
  validateResponse('turn/start', { turn: { id: 'turn-1' } }), /required property/)
invalid('a minimal thread/start response is rejected',
  validateResponse('thread/start', { thread: { id: 'thread-1' } }), /required property/)
invalid('a malformed thread/resume response is rejected',
  validateResponse('thread/resume', {
    ...threadResumeResponse('thread-1'),
    approvalPolicy: 7,
    thread: { ...threadResumeResponse('thread-1').thread, turns: 'not-an-array' },
  }), /approvalPolicy|turns/)
invalid('an unknown response method is rejected',
  validateResponse('thread/strat', {}), /unknown response method/)
invalid('error notification without willRetry is rejected',
  validateNotification('error', {
    threadId: 'thread-1', turnId: 'turn-1', error: { message: 'x' },
  }), /willRetry/)

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
