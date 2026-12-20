#!/usr/bin/env node
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Ajv from 'ajv'
import { CodexAppServer } from '../../lib/appserver.js'
let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const sleep = ms => new Promise(r => setTimeout(r, ms)); const ajv = new Ajv({ strict: false, allErrors: false, validateFormats: false }); const loadSchema = k => JSON.parse(readFileSync(join(process.cwd(), 'probe/codex-schema', k + '.json'), 'utf8')); const validateRequest = ajv.compile(loadSchema('ServerRequest')); const validateRpcError = ajv.compile(loadSchema('JSONRPCError'))
const T = mkdtempSync(join(tmpdir(), 'v024-reverse-')); const fake = join(process.cwd(), 'probe/scripts/lib/reverse-request-fake-cli.mjs')
async function run(omitLogger) {
  const log = join(T, omitLogger ? 'nolog.log' : 'log.log'); process.env.V024_REVERSE_LOG = log; const warnings = []
  const server = new CodexAppServer({ bin: fake, cwd: T, clientVersion: '0.179.0', ...(omitLogger ? {} : { logger: { debug() {}, warn: m => warnings.push(m) } }) })
  await server.start(); const models = await server.request('model/list', {}); await sleep(80); const raw = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []; await server.stop(); return { models, raw, warnings }
}
try {
  const main = await run(false); const random = await run(true)
  const ids = Array.from({ length: 13 }, (_, i) => 100 + i)
  const responses = main.raw.filter(r => r.direction === 'response'); const requests = main.raw.filter(r => r.direction === 'request')
  const res = new Map(responses.map(r => [r.id, r]))
  const exactlyOnce = ids.every(id => responses.filter(r => r.id === id).length === 1) && responses.every(r => ids.includes(r.id))
  const disjoint = responses.every(r => Object.hasOwn(r, 'result') !== Object.hasOwn(r, 'error') && !(r.result !== undefined && r.error !== undefined))
  const requestsLegal = requests.length === 13 && requests.filter(r => r.id <= 109).length === 10 && requests.filter(r => r.id <= 109).every(r => validateRequest({ id: r.id, method: r.method, params: r.params }))
  const responseSchemas = { 100: 'CommandExecutionRequestApprovalResponse', 101: 'FileChangeRequestApprovalResponse', 102: 'McpServerElicitationRequestResponse', 103: 'DynamicToolCallResponse', 104: 'ApplyPatchApprovalResponse', 105: 'ExecCommandApprovalResponse' }
  const expectedResults = { 100: { decision: 'decline' }, 101: { decision: 'decline' }, 102: { action: 'decline' }, 103: { success: false, errorMessage: 'dynamic tool calls are unsupported by dsh-provider-codexcli' }, 104: { decision: { denied: { rejection: 'unsupported' } } }, 105: { decision: { denied: { rejection: 'unsupported' } } } }
  const valid = Object.entries(responseSchemas).every(([id, schema]) => { const row = res.get(Number(id)); const validate = ajv.compile(loadSchema(schema)); return row?.error === undefined && row?.result !== undefined && validate(row.result) && JSON.stringify(row.result) === JSON.stringify(expectedResults[Number(id)]) })
  const errors = [106, 107, 108, 109, 110, 111, 112].every(id => { const row = res.get(id); return row?.result === undefined && row?.error !== undefined && validateRpcError({ jsonrpc: '2.0', id: row.id, error: row.error }) && row.error.code === -32603 && typeof row.error.message === 'string' && row.error.message.length > 0 })
  const expectedMessages = [106, 107, 108, 109].every((id, i) => { const method = ['item/tool/requestUserInput', 'item/permissions/requestApproval', 'account/chatgptAuthTokens/refresh', 'attestation/generate'][i]; return res.get(id)?.error?.message === `unsupported by dsh-provider-codexcli: ${method}` })
  const unknownOk = [110, 111, 112].every(id => res.get(id)?.error?.message === 'unsupported reverse request method')
  const serialized = JSON.stringify(responses)
  check(requestsLegal, 'all 10 known fake child requests validate against rc.4 ServerRequest schema; 3 unknown methods are deliberately outside schema', JSON.stringify(requests.map(r => [r.id, r.method, validateRequest({ id: r.id, method: r.method, params: r.params }), validateRequest.errors?.map(e => e.instancePath + ':' + e.message)])))
  check(exactlyOnce && disjoint && responses.length === 13, 'each reverse request yields exactly one response with correct ID and mutually exclusive result/error', JSON.stringify({ count: responses.length, ids: responses.map(r => r.id) }))
  check(valid, 'four current valid result schemas and two legacy denied result schemas pass rc.4 response schema validation')
  check(errors && expectedMessages && unknownOk, 'four known unsupported methods and unknown/constructor/__proto__ return legal JSONRPCError top-level errors (no fabricated success)', JSON.stringify([106, 107, 108, 109, 110, 111, 112].map(id => res.get(id)?.error)))
  check(!/TOKEN_SENTINEL|ACCOUNT_SENTINEL|NONCE_SENTINEL/.test(serialized) && main.warnings.length === 7 && main.warnings.every(w => !/TOKEN_SENTINEL|ACCOUNT_SENTINEL|NONCE_SENTINEL/.test(w)), 'responses and warnings never echo planted token/account/nonce material; logger warnings cover only refused methods', JSON.stringify({ warnings: main.warnings }))
  check(main.models?.data?.[0]?.id === 'm' && main.models?.nextCursor === null, 'subsequent model/list request succeeds normally after reverse responses')
  const randomResponses = random.raw.filter(r => r.direction === 'response')
  check(randomResponses.length === 13 && randomResponses.every(r => Object.hasOwn(r, 'result') !== Object.hasOwn(r, 'error')) && ids.every(id => randomResponses.some(r => r.id === id && (id <= 105 || r.error?.code === -32603))), 'missing logger path still answers all reverse requests with identical result/error policy')
  // The same strict judge is used for logger-present and logger-absent frames. Mutating valid captured frames must be rejected.
  const judge = (responded) => {
    if (responded.length !== 13) return false
    const map = new Map(responded.map(r => [r.id, r]))
    if (map.size !== 13) return false
    for (const id of ids) if (responded.filter(r => r.id === id).length !== 1) return false
    if (!responded.every(r => Object.hasOwn(r, 'result') !== Object.hasOwn(r, 'error'))) return false
    for (const [sid, expected] of Object.entries(expectedResults)) { const row = map.get(Number(sid)); const validate = ajv.compile(loadSchema(responseSchemas[sid])); if (!row || row.error !== undefined || !row.result || !validate(row.result) || JSON.stringify(row.result) !== JSON.stringify(expected)) return false }
    const fixedErrors = { 106: 'unsupported by dsh-provider-codexcli: item/tool/requestUserInput', 107: 'unsupported by dsh-provider-codexcli: item/permissions/requestApproval', 108: 'unsupported by dsh-provider-codexcli: account/chatgptAuthTokens/refresh', 109: 'unsupported by dsh-provider-codexcli: attestation/generate', 110: 'unsupported reverse request method', 111: 'unsupported reverse request method', 112: 'unsupported reverse request method' }
    for (const [key, message] of Object.entries(fixedErrors)) { const id = Number(key); const e = map.get(id)?.error; if (map.get(id)?.result !== undefined || !e || e.code !== -32603 || e.message !== message) return false; if (!validateRpcError({ jsonrpc: '2.0', id, error: e })) return false }
    if (JSON.stringify(responded).match(/TOKEN_SENTINEL|ACCOUNT_SENTINEL|NONCE_SENTINEL/)) return false
    return true
  }
  const clone = () => responses.map(r => structuredClone(r)); const mutate = fn => { const x = clone(); fn(x); return judge(x) }
  const mutations = {
    wrongId: mutate(x => { x[0].id = 999 }),
    duplicate: mutate(x => { x[1] = structuredClone(x[0]) }),
    omission: mutate(x => { x.pop() }),
    nestedError: mutate(x => { x[0].result.error = { code: -1 } }),
    bothFields: mutate(x => { x[0].error = { code: -32603, message: 'bad' } }),
    approved: mutate(x => { x[0].result = { decision: 'approved' } }),
    credentials: mutate(x => { x[6].result = { accessToken: 'TOKEN_SENTINEL' }; delete x[6].error }),
    allThrow: mutate(x => { for (const row of x) { delete row.result; row.error = { code: -32603, message: 'unsupported' } } }),
  }
  check(judge(responses) && judge(randomResponses) && Object.values(mutations).every(v => v === false), 'shared strict judge accepts logger/no-logger frames and rejects wrong ID, duplicate, omission, nested error, double fields, approval, credential and all-throw mutations', JSON.stringify(mutations))
} finally { rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
