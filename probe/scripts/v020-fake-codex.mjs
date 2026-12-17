#!/usr/bin/env node
// Offline Codex CLI app-server fixture for S3 integration. No network/model.
import { appendFileSync } from 'node:fs'
import readline from 'node:readline'

if (process.argv.includes('--version')) {
  console.log('codex-cli 0.178.0')
  process.exit(0)
}

const trace = process.env.V020_CODEX_TRACE
const log = value => { if (trace) appendFileSync(trace, JSON.stringify(value) + '\n') }
let threads = 0
let turns = 0
let activeTurn
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n')
const model = {
  id: 'gpt-6.3-astra', model: 'gpt-6.3-astra', displayName: 'Codex fixture',
  description: 'offline S3 fixture', hidden: false, isDefault: true, defaultReasoningEffort: 'low',
  supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }],
}

const rl = readline.createInterface({ input: process.stdin })
rl.on('line', line => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (message.id === undefined || typeof message.method !== 'string') return
  const { id, method, params = {} } = message
  log({ method, params: method === 'turn/start' ? { ...params, input: undefined } : params })
  if (method === 'initialize') {
    send({ id, result: { userAgent: 'codex-cli/0.178.0' } })
    return
  }
  if (method === 'model/list') {
    send({ id, result: { data: [model], nextCursor: null } })
    return
  }
  if (method === 'thread/start') {
    threads += 1
    const threadId = `fake-thread-${threads}`
    log({
      kind: 'thread-start', threadId, ephemeral: params.ephemeral, dynamicTools: params.dynamicTools,
      cwd: params.cwd, model: params.model, sandbox: params.sandbox, approvalPolicy: params.approvalPolicy,
    })
    send({ id, result: { thread: { id: threadId }, activePermissionProfile: null } })
    return
  }
  if (method === 'thread/resume') {
    send({ id, result: { thread: { id: params.threadId } } })
    return
  }
  if (method === 'turn/start') {
    turns += 1
    const turnId = `fake-turn-${turns}`
    const text = Array.isArray(params.input) ? params.input.map(x => x?.text ?? '').join('\n') : ''
    const answer = text.includes('s0-child-followup') ? 'CHILD_FOLLOWUP_OK' : text.includes('codex-chat-negative') ? 'CHAT_OK' : 'CHILD_OK'
    log({
      kind: 'turn-start', threadId: params.threadId, turnId, answer,
      containsDepthNotice: text.includes('Delegation depth for subagent_codex_local'),
    })
    send({ id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } })
    if (process.env.V020_FAKE_CODEX_MODE === 'hang') {
      activeTurn = { threadId: params.threadId, turnId }
      return
    }
    setTimeout(() => {
      const threadId = params.threadId
      const itemId = `fake-message-${turns}`
      if (process.env.V020_FAKE_CODEX_MODE === 'disconnect') {
        const command = {
          type: 'commandExecution', id: 'fake-command-1', command: 'echo done', cwd: '/tmp',
          status: 'completed', source: 'agent', commandActions: [{ type: 'unknown', command: 'echo done' }],
          aggregatedOutput: 'done', exitCode: 0, durationMs: 1, pluginId: null, scriptPath: null, processId: null,
        }
        send({ method: 'item/completed', params: { threadId, turnId, completedAtMs: Date.now(), item: command } })
        setTimeout(() => process.exit(0), 5)
        return
      }
      const startedCommand = {
        type: 'commandExecution', id: 'fake-command-1', command: '/bin/echo secret-arg-output', cwd: '/tmp',
        status: 'inProgress', source: 'agent', commandActions: [{ type: 'unknown', command: '/bin/echo secret-arg-output' }],
        aggregatedOutput: null, exitCode: null, durationMs: null, pluginId: null, scriptPath: null, processId: null,
      }
      const doneCommand = {
        ...startedCommand, status: 'completed', aggregatedOutput: 'secret-output', exitCode: 0, durationMs: 7,
      }
      const startedFile = {
        type: 'fileChange', id: 'fake-file-1', changes: [{ path: '/secret/private.txt', kind: { type: 'add' }, diff: '+secret-diff' }],
        status: 'inProgress',
      }
      const doneFile = { ...startedFile, status: 'completed' }
      send({ method: 'item/started', params: { threadId, turnId, startedAtMs: Date.now(), item: startedCommand } })
      send({ method: 'item/completed', params: { threadId, turnId, completedAtMs: Date.now(), item: doneCommand } })
      send({ method: 'item/started', params: { threadId, turnId, startedAtMs: Date.now(), item: startedFile } })
      send({ method: 'item/completed', params: { threadId, turnId, completedAtMs: Date.now(), item: doneFile } })
      const usage = { inputTokens: 12, outputTokens: 3, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 15 }
      send({ method: 'thread/tokenUsage/updated', params: { threadId, turnId, tokenUsage: { last: usage, total: usage, modelContextWindow: 1000 } } })
      send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId, delta: answer } })
      send({ method: 'item/completed', params: { threadId, turnId, completedAtMs: Date.now(), item: { type: 'agentMessage', id: itemId, text: answer, phase: 'final_answer' } } })
      send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [] } } })
    }, 5)
    return
  }
  if (method === 'turn/interrupt') {
    log({ kind: 'turn-interrupted', threadId: params.threadId, turnId: params.turnId })
    send({ id, result: {} })
    if (activeTurn !== undefined) {
      const interrupted = activeTurn
      activeTurn = undefined
      send({ method: 'turn/completed', params: { threadId: interrupted.threadId, turn: { id: interrupted.turnId, status: 'interrupted', items: [] } } })
    }
    return
  }
  send({ error: { code: -32601, message: `unsupported fixture method ${method}` }, id })
})
process.on('SIGTERM', () => process.exit(0))
process.on('SIGINT', () => process.exit(0))
