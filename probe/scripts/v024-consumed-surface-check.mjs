#!/usr/bin/env node
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { REVERSE_RESPONSE_SCHEMAS, REVERSE_METHODS, createConsumedSurfaceValidator } from '../../scripts/lib/codex-schema.mjs'
import { runProtocolChecks } from '../../scripts/lib/codex-protocol-checks.mjs'
import { CodexAppServer } from '../../lib/appserver.js'
let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const dir = join(process.cwd(), 'probe/codex-schema'); const read = rel => JSON.parse(readFileSync(join(dir, rel), 'utf8'))
const v2 = read('codex_app_server_protocol.v2.schemas.json'); const full = read('codex_app_server_protocol.schemas.json'); const v1Initialize = read('v1/InitializeResponse.json'); const serverRequest = read('ServerRequest.json'); const jsonRpcError = read('JSONRPCError.json')
const reverseResponses = Object.fromEntries(REVERSE_METHODS.map(method => [method, read(`${REVERSE_RESPONSE_SCHEMAS[method]}.json`)]))
const validator = createConsumedSurfaceValidator({ v2, full, v1Initialize, serverRequest, reverseResponses, jsonRpcError })
const capDir = mkdtempSync(join(tmpdir(), 'v024-consumed-capture-')); const capLog = join(capDir, 'reverse.log'); process.env.V024_REVERSE_LOG = capLog
const server = new CodexAppServer({ bin: join(process.cwd(), 'probe/scripts/lib/reverse-request-fake-cli.mjs'), cwd: capDir, clientVersion: '0.179.0', logger: { debug() {}, warn() {} } })
await server.start(); await server.request('model/list', {}); await new Promise(r => setTimeout(r, 80)); await server.stop()
const captured = existsSync(capLog) ? readFileSync(capLog, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
const captureRequests = captured.filter(r => r.direction === 'request').map(({ direction, ...frame }) => frame); const captureResponses = captured.filter(r => r.direction === 'response').map(({ direction, ...frame }) => frame)
rmSync(capDir, { recursive: true, force: true })
const legacy = runProtocolChecks(validator.legacy, { codexVersion: '0.179.0' })
check(legacy.length === 102 && legacy.every(r => r.ok), 'forward protocol checks including speed remain independently 102 PASS', JSON.stringify({ count: legacy.length, failed: legacy.filter(r => !r.ok).map(r => r.label) }))
const pairedKnown = [100, 101, 102, 103, 104, 105, 106, 107, 108, 109].map(id => { const req = captureRequests.find(r => r.id === id); const res = captureResponses.find(r => r.id === id); return { id, req, res } })
check(pairedKnown.every(p => p.req && p.res && validator.validateServerRequest(p.req).length === 0 && validator.validateFullNamed('ServerRequest', p.req).length === 0 && validator.validateReverseResponse(p.req.method, p.id, p.res).length === 0 && (p.id <= 105 ? validator.validateFullNamed(REVERSE_RESPONSE_SCHEMAS[p.req.method], p.res.result).length === 0 : validator.validateFullNamed('JSONRPCError', p.res).length === 0)), 'real Step27 serialized requests/responses pair by ID for ten known methods and validate against both standalone files and full aggregate definitions', JSON.stringify(pairedKnown.map(p => [p.id, p.req?.method, p.res?.error?.code])))
const capturedUnknown = [110, 111, 112].map(id => ({ req: captureRequests.find(r => r.id === id), res: captureResponses.find(r => r.id === id) }))
check(capturedUnknown.every(p => p.req && p.res && p.res.error?.code === -32603 && validator.validateJsonRpcError(p.res).length === 0 && validator.validateFullNamed('JSONRPCError', p.res).length === 0 && validator.validateReverseResponse(p.req.method, p.req.id, p.res).length > 0 && validator.validateServerRequest(p.req).length > 0), 'unknown/constructor/__proto__ captured frames are not counted as consumed methods; they carry valid sanitized JSONRPCError only')
check(REVERSE_METHODS.length === 10 && REVERSE_METHODS.every(m => typeof REVERSE_RESPONSE_SCHEMAS[m] === 'string'), 'reverse methods derive from ten response mappings (no second list)')
const approval = { threadId: 't', turnId: 'u', itemId: 'i', startedAtMs: 1 }; const old = { callId: 'c', conversationId: 't' }; const item = { threadId: 't', turnId: 'u', itemId: 'i' }
const requestFixtures = {
  'item/commandExecution/requestApproval': approval,
  'item/fileChange/requestApproval': approval,
  'item/tool/requestUserInput': { ...item, isBlocking: true, questions: [{ id: 'one', question: 'Test?', header: 'Test', isOther: false, isSecret: false, options: null }] },
  'mcpServer/elicitation/request': { threadId: 't', turnId: 'u', serverName: 's', mode: 'openai/form', message: 'synthetic', requestedSchema: {} },
  'item/permissions/requestApproval': { ...approval, cwd: '/tmp', permissions: {} },
  'item/tool/call': { threadId: 't', turnId: 'u', callId: 'call', tool: 'offline', arguments: {} },
  'account/chatgptAuthTokens/refresh': { reason: 'unauthorized' },
  'attestation/generate': {},
  'applyPatchApproval': { ...old, fileChanges: {} },
  'execCommandApproval': { ...old, command: ['offline'], cwd: '/tmp', parsedCmd: [] },
}
check(REVERSE_METHODS.every((m, i) => validator.validateServerRequest({ id: i + 1, method: m, params: requestFixtures[m] }).length === 0), 'all ten rc.4 reverse request fixtures validate against candidate ServerRequest')
const expected = {
  'item/commandExecution/requestApproval': { decision: 'decline' }, 'item/fileChange/requestApproval': { decision: 'decline' }, 'mcpServer/elicitation/request': { action: 'decline' },
  'item/tool/call': { success: false, errorMessage: 'dynamic tool calls are unsupported by dsh-provider-codexcli' }, 'applyPatchApproval': { decision: { denied: { rejection: 'unsupported' } } }, 'execCommandApproval': { decision: { denied: { rejection: 'unsupported' } } },
}
check(Object.entries(expected).every(([m, result], i) => validator.validateReverseResponse(m, String(i + 1), { id: String(i + 1), result }).length === 0), 'six valid declining/legacy denied results pass exact semantics plus rc.4 response schemas')
const unsupported = ['item/tool/requestUserInput', 'item/permissions/requestApproval', 'account/chatgptAuthTokens/refresh', 'attestation/generate']
check(unsupported.every((m, i) => validator.validateReverseResponse(m, i + 1, { id: i + 1, error: { code: -32603, message: `unsupported by dsh-provider-codexcli: ${m}` } }).length === 0), 'four unsupported methods accept only fixed sanitized JSONRPCError frames')
const neg = [
  validator.validateReverseResponse('item/commandExecution/requestApproval', 1, { id: 2, result: { decision: 'decline' } }),
  validator.validateReverseResponse('item/commandExecution/requestApproval', 1, { id: 1, result: { decision: 'decline' }, error: { code: -32603, message: 'x' } }),
  validator.validateReverseResponse('item/commandExecution/requestApproval', 1, { id: 1, result: { decision: 'approved' } }),
  validator.validateReverseResponse('item/tool/requestUserInput', 1, { id: 1, result: { answers: {} } }),
  validator.validateReverseResponse('account/chatgptAuthTokens/refresh', 1, { id: 1, result: { accessToken: 'TOKEN_SENTINEL' } }),
  validator.validateReverseResponse('attestation/generate', 1, { id: 1, error: { code: -32603, message: 'wrong' } }),
  validator.validateReverseResponse('attestation/generate', 1, { id: 1, error: { code: -32603, message: 'unsupported by dsh-provider-codexcli: attestation/generate', data: { accessToken: 'TOKEN_SENTINEL' } } }),
  validator.validateReverseResponse('item/commandExecution/requestApproval', 1, { id: 1, result: { decision: 'decline' }, accessToken: 'TOKEN_SENTINEL' }),
  validator.validateReverseResponse('item/commandExecution/requestApproval', undefined, { result: { decision: 'decline' } }),
]
check(neg.every(errors => errors.length > 0), 'wrong id, double result/error, approved outcome, fabricated success, credential payload and non-fixed error are all rejected', JSON.stringify(neg))
const init = { userAgent: 'codex-cli/0.179.0', codexHome: '/tmp/codex-home', platformFamily: 'unix', platformOs: 'macos' }
check(validator.validateInitializeResponse(init).length === 0 && validator.validateInitializeResponse({ ...init, extraOptional: true }).length === 0 && validator.validateInitializeResponse({ ...init, userAgent: 7 }).length > 0 && validator.validateInitializeResponse({ userAgent: init.userAgent, codexHome: init.codexHome, platformFamily: 'unix' }).length > 0, 'v1 InitializeResponse accepts required/optional shape and rejects wrong type/missing required')
const rpcErr = { id: 1, error: { code: -32603, message: 'unsupported' } }
check(validator.validateJsonRpcError(rpcErr).length === 0 && validator.validateJsonRpcError({ id: 1, error: { code: 'x', message: 7 } }).length > 0 && validator.validateFullNamed('JSONRPCError', rpcErr).length === 0, 'JSONRPCError validates from standalone and full aggregate definitions with negatives')
const omitted = { ...reverseResponses }; delete omitted['item/tool/call']; const nulled = { ...reverseResponses, 'item/tool/call': null }
const constructionRefusals = [{ v2, full }, { v2, full, v1Initialize, serverRequest, jsonRpcError, reverseResponses: {} }, { v2, full, v1Initialize, serverRequest, jsonRpcError, reverseResponses: nulled }, { v2, full, v1Initialize, serverRequest, jsonRpcError, reverseResponses: omitted }].every(input => { try { createConsumedSurfaceValidator(input); return false } catch (e) { return /incomplete|reverse response schema/.test(e.message) } })
check(constructionRefusals && validator.validateReverseResponse('unknown/method', 1, { id: 1, error: rpcErr }).length > 0, 'candidate-binding refuses omitted/empty/null reply schema sets including unsupported methods; unknown reverse method rejected')
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
