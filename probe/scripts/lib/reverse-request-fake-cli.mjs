#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
import readline from 'node:readline'
const log = process.env.V024_REVERSE_LOG
if (process.argv.includes('--version')) { console.log('codex-cli 0.179.0'); process.exit(0) }
const send = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\n')
const ids = { threadId: 'offline', turnId: 'turn' }
const item = { ...ids, itemId: 'i' }
const approval = { ...item, startedAtMs: 12345 }
const old = { callId: 'call', conversationId: 'TOKEN_SENTINEL' }
const requests = [
  ['item/commandExecution/requestApproval', approval],
  ['item/fileChange/requestApproval', approval],
  ['mcpServer/elicitation/request', { ...ids, serverName: 'TOKEN_SENTINEL', mode: 'openai/form', message: 'synthetic', requestedSchema: {} }],
  ['item/tool/call', { ...ids, callId: 'call', tool: 'TOKEN_SENTINEL', arguments: {} }],
  ['applyPatchApproval', { ...old, fileChanges: {} }],
  ['execCommandApproval', { ...old, command: ['offline'], cwd: '/tmp', parsedCmd: [] }],
  ['item/tool/requestUserInput', { ...item, isBlocking: true, questions: [{ id: 'one', question: 'Test?', header: 'Test', isOther: false, isSecret: false, options: null }] }],
  ['item/permissions/requestApproval', { ...approval, cwd: '/tmp', permissions: {} }],
  ['account/chatgptAuthTokens/refresh', { reason: 'unauthorized', previousAccountId: 'ACCOUNT_SENTINEL' }],
  ['attestation/generate', {}],
  ['unknown/method/extension', { token: 'TOKEN_SENTINEL' }],
  ['constructor', { token: 'TOKEN_SENTINEL' }],
  ['__proto__', { token: 'TOKEN_SENTINEL' }],
]
readline.createInterface({ input: process.stdin }).on('line', line => {
  let m; try { m = JSON.parse(line) } catch { return }
  if (m.method === 'initialize' && m.id !== undefined) {
    send({ id: m.id, result: { userAgent: 'codex-cli/0.179.0' } })
    for (let i = 0; i < requests.length; i += 1) {
      const frame = { id: 100 + i, method: requests[i][0], params: requests[i][1] }
      if (log) appendFileSync(log, JSON.stringify({ direction: 'request', ...frame }) + '\n')
      send(frame)
    }
    return
  }
  if (m.method === 'model/list' && m.id !== undefined) { send({ id: m.id, result: { data: [{ id: 'm', model: 'm', displayName: 'M', hidden: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }], nextCursor: null } }); return }
  if (m.id !== undefined && (m.result !== undefined || m.error !== undefined)) {
    if (log) appendFileSync(log, JSON.stringify({ direction: 'response', ...m }) + '\n')
    return
  }
  if (m.method !== undefined && m.id !== undefined) send({ id: m.id, error: { code: -32601, message: 'unsupported fake method' } })
})
process.on('SIGTERM', () => process.exit(0))
