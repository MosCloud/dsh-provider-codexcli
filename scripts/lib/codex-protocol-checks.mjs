/**
 * Representative wire payloads and negative controls for the Codex protocol.
 *
 * `scripts/check-codex-schema.mjs` runs this against the committed schema.
 * `scripts/codex-upgrade-audit.mjs` runs the same checks against a candidate
 * CLI's schema, so there is only one definition of what the route sends and
 * what it consumes.
 */
import { threadResumeResponse, threadStartResponse } from './codex-fixtures.mjs'
import { NOTIFICATION_SCHEMAS, REQUEST_SCHEMAS, RESPONSE_SCHEMAS } from './codex-schema.mjs'

export function runProtocolChecks(validator, { codexVersion }) {
  const results = []
  const valid = (label, errors) => {
    const ok = errors.length === 0
    results.push({ ok, label, detail: ok ? '' : errors.join('; ') })
  }
  const invalid = (label, errors, pattern) => {
    const ok = errors.length > 0 && (pattern === undefined || pattern.test(errors.join('; ')))
    results.push({
      ok,
      label,
      detail: ok ? (errors[0] ?? '') : 'accepted an invalid shape',
    })
  }
  const { hasSchemaDefinition } = validator

  for (const name of [
    ...Object.values(REQUEST_SCHEMAS).filter(name => name !== null), ...Object.values(NOTIFICATION_SCHEMAS),
    ...Object.values(RESPONSE_SCHEMAS), 'SandboxPolicy',
  ]) {
    valid(`schema ${name} exists`, hasSchemaDefinition(name) ? [] : [`missing definition ${name}`])
  }

  // Outgoing requests mirror what the adapter actually puts on the wire.
  valid('initialize request', validator.validateRequest('initialize', {
    clientInfo: { name: 'codex_exec', title: 'codex', version: codexVersion },
    capabilities: { experimentalApi: true, requestAttestation: false },
  }))
  valid('speed account', validator.validateRequest('account/read', { refreshToken: false }))
  valid('speed policy', validator.validateRequest('configRequirements/read', null))
  invalid('speed policy cannot carry an object', validator.validateRequest('configRequirements/read', {}))
  valid('speed flags', validator.validateRequest('experimentalFeature/list', { threadId: 'thread-1', cursor: 'next' }))
  for (const serviceTierForTurn of ['default', 'priority', 'ultrafast']) {
    valid('one-turn speed ' + serviceTierForTurn, validator.validateRequest('turn/start', {
      threadId: 'thread-1', input: [{ type: 'text', text: 'hi' }], serviceTierForTurn,
    }))
  }
  valid('model/list request', validator.validateRequest('model/list', {}))
  valid('thread/start request', validator.validateRequest('thread/start', {
    model: 'gpt-6.3-astra', cwd: '/work', ephemeral: false,
    runtimeWorkspaceRoots: ['/work'], sandbox: 'workspace-write',
    approvalPolicy: 'never', serviceTier: 'default', baseInstructions: 'be brief',
  }))
  valid('thread/resume request', validator.validateRequest('thread/resume', {
    threadId: 'thread-1', excludeTurns: true,
  }))
  valid('thread/list request', validator.validateRequest('thread/list', {
    includedThreadIds: ['thread-1'], archived: false, sectionId: 'section-1', limit: 10,
  }))
  valid('thread/list unfiled filter request', validator.validateRequest('thread/list', {
    includedThreadIds: ['thread-1'], archived: false, sectionId: null,
  }))
  valid('thread/list filterless request', validator.validateRequest('thread/list', {}))
  valid('thread/read request', validator.validateRequest('thread/read', {
    threadId: 'thread-1', includeTurns: false,
  }))
  valid('thread/readState/update request', validator.validateRequest('thread/readState/update', {
    threadId: 'thread-1', expectedRevision: 'rev-1', operation: { type: 'read' },
  }))
  valid('thread/name/set request', validator.validateRequest('thread/name/set', {
    threadId: 'thread-1', name: '主会话标题',
  }))
  valid('thread/turns/list request', validator.validateRequest('thread/turns/list', {
    threadId: 'thread-1', limit: 1, sortDirection: 'desc',
  }))
  valid('thread/turns/list paginated request', validator.validateRequest('thread/turns/list', {
    threadId: 'thread-1', cursor: 'turn-page-2', limit: 20, sortDirection: 'desc',
  }))
  valid('thread/delete request', validator.validateRequest('thread/delete', { threadId: 'thread-1' }))
  valid('thread section requests', [
    ...validator.validateRequest('threadSection/list', { cursor: 'section-page-2', limit: 50 }),
    ...validator.validateRequest('threadSection/create', { name: 'DSH' }),
    ...validator.validateRequest('thread/section/move', { threadId: 'thread-1', sectionId: 'section-1' }),
    ...validator.validateRequest('thread/section/move', { threadId: 'thread-1', sectionId: null }),
  ])
  valid('turn/start request', validator.validateRequest('turn/start', {
    threadId: 'thread-1',
    input: [{ type: 'text', text: 'hello', text_elements: [] }],
    model: 'gpt-6.3-astra', cwd: '/work',
    runtimeWorkspaceRoots: ['/work'],
    sandboxPolicy: {
      type: 'workspaceWrite', writableRoots: [], networkAccess: false,
      excludeSlashTmp: false, excludeTmpdirEnvVar: false,
    },
    approvalPolicy: 'never', effort: 'high',
  }))
  valid('turn/interrupt request', validator.validateRequest('turn/interrupt', {
    threadId: 'thread-1', turnId: 'turn-1',
  }))
  valid('model/list response', validator.validateResponse('model/list', { data: [] }))
  valid('thread/start response', validator.validateResponse('thread/start', threadStartResponse('thread-1')))
  valid('thread/resume response', validator.validateResponse('thread/resume', threadResumeResponse('thread-1')))
  const listThread = {
    id: 'thread-1',
    cliVersion: codexVersion,
    createdAt: 1,
    updatedAt: 1,
    cwd: '/work',
    ephemeral: false,
    modelProvider: 'openai',
    preview: 'hello',
    projectId: null,
    sessionId: 'session-1',
    source: 'appServer',
    status: { type: 'idle' },
    turns: [],
    section: { id: 'section-1', name: 'DSH', appearance: null },
    sectionEnteredAt: 1,
  }
  valid('thread/list response', validator.validateResponse('thread/list', {
    data: [{ ...listThread, section: null }],
    nextCursor: 'thread-page-2',
    backwardsCursor: 'thread-page-1',
  }))
  valid('thread/read response', validator.validateResponse('thread/read', {
    thread: { ...listThread, status: { type: 'active', activeFlags: [] }, ephemeral: true },
  }))
  valid('thread/readState/update response', validator.validateResponse('thread/readState/update', {
    readState: { firstUnread: null, revision: 'rev-2' },
  }))
  valid('thread/name/set response', validator.validateResponse('thread/name/set', {}))
  valid('turn/start response', validator.validateResponse('turn/start', {
    turn: { id: 'turn-1', status: 'inProgress', items: [] },
  }))
  valid('thread/turns/list response', validator.validateResponse('thread/turns/list', {
    data: [{
      id: 'turn-1', status: 'completed',
      items: [{ id: 'item-1', type: 'userMessage', content: [{ type: 'text', text: 'q1' }] }],
    }],
    nextCursor: 'turn-page-2',
    backwardsCursor: null,
  }))
  valid('threadSection responses', [
    ...validator.validateResponse('threadSection/list', {
      data: [{ id: 'section-1', name: 'DSH' }], nextCursor: 'section-page-2',
    }),
    ...validator.validateResponse('threadSection/create', { section: { id: 'section-1', name: 'DSH' } }),
    ...validator.validateResponse('thread/section/move', {}),
  ])

  // Notifications consumed by the adapter.
  valid('delta notification', validator.validateNotification('item/agentMessage/delta', {
    threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-1', delta: 'hello',
  }))
  valid('completed agentMessage notification', validator.validateNotification('item/completed', {
    threadId: 'thread-1', turnId: 'turn-1', completedAtMs: 1,
    item: { type: 'agentMessage', id: 'item-1', text: 'done', phase: 'final_answer' },
  }))
  valid('started command notification', validator.validateNotification('item/started', {
    threadId: 'thread-1', turnId: 'turn-1', startedAtMs: 1,
    item: {
      type: 'commandExecution', id: 'item-1', command: 'echo ok', cwd: '/work',
      status: 'inProgress', source: 'agent', commandActions: [{ type: 'unknown', command: 'echo ok' }],
      aggregatedOutput: null, exitCode: null, durationMs: null, pluginId: null, scriptPath: null, processId: null,
    },
  }))
  valid('completion notification', validator.validateNotification('turn/completed', {
    threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', items: [] },
  }))
  valid('usage notification', validator.validateNotification('thread/tokenUsage/updated', {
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
  valid('error notification', validator.validateNotification('error', {
    threadId: 'thread-1', turnId: 'turn-1', willRetry: false, error: { message: 'upstream said no' },
  }))
  valid('read state notification', validator.validateNotification('thread/readState/changed', {
    threadId: 'thread-1',
    readState: { firstUnread: { type: 'turn', turnId: 'turn-1' }, revision: 'rev-1' },
  }))
  valid('manual unread notification', validator.validateNotification('thread/readState/changed', {
    threadId: 'thread-1',
    readState: { firstUnread: { type: 'threadStart' }, revision: 'rev-2' },
  }))

  // Sandbox policies the route emits.
  valid('readOnly policy', validator.validateNamed('SandboxPolicy', { type: 'readOnly', networkAccess: false }))
  valid('workspaceWrite policy', validator.validateNamed('SandboxPolicy', {
    type: 'workspaceWrite', writableRoots: [], networkAccess: false,
    excludeSlashTmp: false, excludeTmpdirEnvVar: false,
  }))
  valid('dangerFullAccess policy', validator.validateNamed('SandboxPolicy', { type: 'dangerFullAccess' }))

  // Negative controls: a schema or fixture change that loses a required field must fail.
  invalid('completion without turn.id is rejected',
    validator.validateNotification('turn/completed', { threadId: 'thread-1', turn: { status: 'completed', items: [] } }),
    /required property 'id'/)
  invalid('delta without itemId is rejected',
    validator.validateNotification('item/agentMessage/delta', { threadId: 'thread-1', turnId: 'turn-1', delta: 'x' }),
    /required property 'itemId'/)
  invalid('completed agentMessage without item.id is rejected',
    validator.validateNotification('item/completed', {
      threadId: 'thread-1', turnId: 'turn-1', completedAtMs: 1,
      item: { type: 'agentMessage', text: 'done', phase: 'final_answer' },
    }), /required property 'id'/)
  invalid('started command without turnId is rejected',
    validator.validateNotification('item/started', {
      threadId: 'thread-1', startedAtMs: 1,
      item: {
        type: 'commandExecution', id: 'item-1', command: 'echo ok', cwd: '/work',
        status: 'inProgress', source: 'agent', commandActions: [{ type: 'unknown', command: 'echo ok' }],
        aggregatedOutput: null, exitCode: null, durationMs: null, pluginId: null, scriptPath: null, processId: null,
      },
    }), /required property 'turnId'/)
  invalid('completion with a top-level stray field is rejected',
    validator.validateNotification('turn/completed', {
      threadId: 'thread-1', turnId: 'stray', turn: { id: 'turn-1', status: 'completed', items: [] },
    }), /unknown field "turnId"/)
  invalid('misspelled turn/start field is rejected',
    validator.validateRequest('turn/start', {
      threadId: 'thread-1', input: [{ type: 'text', text: 'x', text_elements: [] }], sandboxPolic: {},
    }), /unknown field "sandboxPolic"/)
  invalid('turn/start with a non-array input is rejected',
    validator.validateRequest('turn/start', { threadId: 'thread-1', input: 'hello' }), /input/)
  invalid('unknown request method is rejected',
    validator.validateRequest('turn/strat', { threadId: 'thread-1' }), /unknown request method/)
  invalid('permissions and sandboxPolicy cannot be combined',
    validator.validateRequest('turn/start', {
      threadId: 'thread-1', input: [{ type: 'text', text: 'x', text_elements: [] }],
      permissions: 'profile', sandboxPolicy: { type: 'dangerFullAccess' },
    }), /permissions cannot be combined/)
  invalid('nested sandboxPolicy misspelling is rejected on turn/start',
    validator.validateRequest('turn/start', {
      threadId: 'thread-1', input: [{ type: 'text', text: 'x', text_elements: [] }],
      sandboxPolicy: { type: 'workspaceWrite', networkAcces: true },
    }), /networkAcces/)
  invalid('a misspelled sandbox policy field is rejected',
    validator.validateNamed('SandboxPolicy', { type: 'readOnly', networkAcces: true }), /unknown field "networkAcces"/)
  invalid('turn/start response without turn items/status is rejected',
    validator.validateResponse('turn/start', { turn: { id: 'turn-1' } }), /required property/)
  invalid('a minimal thread/start response is rejected',
    validator.validateResponse('thread/start', { thread: { id: 'thread-1' } }), /required property/)
  invalid('a malformed thread/resume response is rejected',
    validator.validateResponse('thread/resume', {
      ...threadResumeResponse('thread-1'),
      approvalPolicy: 7,
      thread: { ...threadResumeResponse('thread-1').thread, turns: 'not-an-array' },
    }), /approvalPolicy|turns/)
  invalid('an unknown response method is rejected',
    validator.validateResponse('thread/strat', {}), /unknown response method/)
  invalid('thread/list rejects a non-string section id',
    validator.validateRequest('thread/list', { sectionId: 7 }), /sectionId/)
  invalid('thread/list rejects a non-array includedThreadIds',
    validator.validateRequest('thread/list', { includedThreadIds: 'thread-1' }), /includedThreadIds/)
  invalid('thread/list rejects an unknown filter field',
    validator.validateRequest('thread/list', { includeArchived: true }), /unknown field "includeArchived"/)
  invalid('thread/read rejects a missing threadId',
    validator.validateRequest('thread/read', { includeTurns: false }), /required property 'threadId'/)
  invalid('thread/read response rejects a missing thread',
    validator.validateResponse('thread/read', {}), /required property 'thread'/)
  invalid('thread/list response rejects a missing data array',
    validator.validateResponse('thread/list', { nextCursor: null }), /required property 'data'/)
  invalid('thread section move rejects a missing destination',
    validator.validateRequest('thread/section/move', { threadId: 'thread-1' }), /required property 'sectionId'/)
  invalid('thread/turns/list rejects an unknown turn status',
    validator.validateResponse('thread/turns/list', {
      data: [{ id: 'turn-1', status: 'cancelled', items: [] }],
    }), /status/)
  invalid('thread/list rejects an unknown thread status',
    validator.validateResponse('thread/list', {
      data: [{ ...listThread, status: { type: 'running' } }],
    }), /status/)
  invalid('error notification without willRetry is rejected',
    validator.validateNotification('error', {
      threadId: 'thread-1', turnId: 'turn-1', error: { message: 'x' },
    }), /willRetry/)
  invalid('read state update without expectedRevision is rejected',
    validator.validateRequest('thread/readState/update', {
      threadId: 'thread-1', operation: { type: 'read' },
    }), /required property 'expectedRevision'/)
  invalid('read state update with an unknown operation is rejected',
    validator.validateRequest('thread/readState/update', {
      threadId: 'thread-1', expectedRevision: 'rev-1', operation: { type: 'delete' },
    }), /operation/)
  invalid('read state notification without revision is rejected',
    validator.validateNotification('thread/readState/changed', {
      threadId: 'thread-1', readState: { firstUnread: { type: 'turn', turnId: 'turn-1' } },
    }), /required property 'revision'/)

  return results
}
