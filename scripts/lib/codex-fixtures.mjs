/**
 * Shared schema-valid thread start/resume responses for the deterministic probes.
 * Only the fields the adapter reads are exercised by the tests, but a response
 * fixture should still be a legal value of the committed wire schema.
 */
export function threadStartResponse(threadId, options = {}) {
  const model = options.model ?? 'gpt-6.3-astra'
  const cwd = options.cwd ?? '/tmp'
  return {
    approvalPolicy: 'never',
    approvalsReviewer: 'user',
    cwd,
    model,
    modelProvider: 'openai',
    sandbox: { type: 'readOnly', networkAccess: false },
    thread: {
      id: threadId,
      cliVersion: '0.179.0',
      createdAt: 0,
      cwd,
      // Chat threads are non-ephemeral by default; auxiliary/sessionless probes
      // pass `ephemeral: true` explicitly so ownership stays visible at call sites.
      ephemeral: options.ephemeral ?? false,
      modelProvider: 'openai',
      preview: '',
      projectId: null,
      sessionId: `session-${threadId}`,
      source: 'appServer',
      status: { type: 'idle' },
      turns: [],
      updatedAt: 0,
    },
  }
}

export function threadResumeResponse(threadId, options = {}) {
  return threadStartResponse(threadId, options)
}
