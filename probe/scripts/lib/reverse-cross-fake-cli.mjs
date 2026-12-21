#!/usr/bin/env node
/** Recording protocol child for reverse-request + ACK cross matrix. */
import { appendFileSync, existsSync } from 'node:fs'
import readline from 'node:readline'
const mode = process.env.V024_CROSS_MODE
const logFile = process.env.V024_CROSS_LOG
const log = row => { if (logFile) appendFileSync(logFile, JSON.stringify({ mode, pid: process.pid, ...row }) + '\n') }
if (process.argv.includes('--version')) { console.log('codex-cli 0.179.0'); process.exit(0) }
log({ kind: 'invoke' })
const send = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\n')
const waits = new Map(); let turnCount = 0; let threadCount = 0
const waitForResponse = id => new Promise(resolve => waits.set(id, resolve))
const reverse = (id, method, params) => { log({ kind: 'reverse-request', id, method }); send({ id, method, params }) }
const approval = { threadId: 't1', turnId: 'u', itemId: 'i', startedAtMs: 1 }
const emitSuccess = (threadId = 't1', turnId = 'u1') => {
  log({ kind: 'emit-success', threadId, turnId })
  send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'm1', delta: 'PONG' } })
  send({ method: 'item/completed', params: { threadId, turnId, completedAtMs: Date.now(), item: { type: 'agentMessage', id: 'm1', text: 'PONG', phase: 'final_answer' } } })
  send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [] } } })
}
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', async line => {
  let m; try { m = JSON.parse(line) } catch { return }
  if (m.id !== undefined && (m.result !== undefined || m.error !== undefined)) { log({ kind: 'reverse-response', id: m.id, result: m.result, error: m.error }); waits.get(m.id)?.(m); return }
  if (m.method === 'initialize') { send({ id: m.id, result: { userAgent: 'codex-cli/0.179.0' } }); return }
  if (m.method === 'model/list') { send({ id: m.id, result: { data: [{ id: 'approved-model', model: 'approved-model', displayName: 'Approved', hidden: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }], nextCursor: null } }); return }
  if (m.method === 'thread/start') { threadCount += 1; const threadId = 't' + threadCount; log({ kind: 'thread-start', threadId }); send({ id: m.id, result: { thread: { id: threadId }, activePermissionProfile: null } }); return }
  if (m.method === 'thread/resume') { send({ id: m.id, result: { thread: { id: m.params?.threadId ?? 't1' }, activePermissionProfile: null } }); return }
  if (m.method === 'turn/interrupt') { send({ id: m.id, result: {} }); return }
  if (m.method === 'turn/start') {
    turnCount += 1; const seq = turnCount; const threadId = m.params?.threadId ?? 't1'; const turnId = 'u-' + threadId
    log({ kind: 'turn-start', seq, threadId })
    if (mode === 'beforeAckSilent') {
      if (threadId === 't1') {
        reverse(902, 'item/commandExecution/requestApproval', { ...approval, threadId })
        return // reverse answered, but A turn/start ACK remains intentionally silent forever
      }
      // B: acknowledge first, stay in progress until the probe releases it after observing isolation of A.
      send({ id: m.id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } }); log({ kind: 'b-acked', threadId, turnId })
      const releaseFile = process.env.V024_CROSS_RELEASE_B
      while (!releaseFile || !existsSync(releaseFile)) await new Promise(r => setTimeout(r, 5))
      send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'm1', delta: 'PONG' } })
      log({ kind: 'b-complete', threadId, turnId })
      emitSuccess(threadId, turnId); return
    }
    if (mode === 'beforeAckSuccess') {
      reverse(900, 'item/commandExecution/requestApproval', approval)
      const response = await waitForResponse(900); log({ kind: 'continue-after-reverse', id: 900, hasResult: response.result !== undefined })
      send({ id: m.id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } }); setTimeout(() => emitSuccess(threadId, turnId), 5); return
    }
    if (mode === 'afterAckFailed') {
      send({ id: m.id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } })
      reverse(901, 'item/fileChange/requestApproval', approval)
      const response = await waitForResponse(901); log({ kind: 'continue-after-reverse', id: 901, hasError: response.error !== undefined })
      send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'failed', error: { message: 'injected failed turn after reverse' } } } }); return
    }
    if (mode === 'afterAckEOF') {
      send({ id: m.id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } })
      reverse(903, 'item/commandExecution/requestApproval', approval)
      const response = await waitForResponse(903); log({ kind: 'continue-after-reverse', id: 903, hasResult: response.result !== undefined })
      log({ kind: 'eof-after-reverse' }); process.exit(0)
    }
    send({ id: m.id, error: { code: -32601, message: 'unexpected mode' } })
  }
})
process.on('SIGTERM', () => process.exit(0)); process.on('SIGINT', () => process.exit(0))
