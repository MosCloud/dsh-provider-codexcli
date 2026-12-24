/**
 * Validation against a self-contained Codex v2 protocol schema.
 *
 * The default validator reads the committed schema named by the protocol
 * anchor. Upgrade audits can pass a freshly generated candidate schema to
 * `createProtocolValidator` and replay the same mappings and checks without
 * touching the repository baseline.
 *
 * Ajv handles structural validation. The generated schemas intentionally allow
 * unknown properties in many places, so a top-level allowed-key check catches a
 * misspelled adapter field that the schema alone would accept.
 */
import { createRequire } from 'node:module'
import { isDeepStrictEqual } from 'node:util'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const Ajv = require('ajv')

export const REQUEST_SCHEMAS = Object.freeze({
  initialize: 'InitializeParams',
  'account/read': 'GetAccountParams',
  'configRequirements/read': null, // optional literal null in ClientRequest, no named params
  'experimentalFeature/list': 'ExperimentalFeatureListParams',
  'model/list': 'ModelListParams',
  'thread/start': 'ThreadStartParams',
  'thread/resume': 'ThreadResumeParams',
  'thread/list': 'ThreadListParams',
  'thread/read': 'ThreadReadParams',
  'thread/readState/update': 'ThreadReadStateUpdateParams',
  'thread/name/set': 'ThreadSetNameParams',
  'thread/delete': 'ThreadDeleteParams',
  'thread/turns/list': 'ThreadTurnsListParams',
  'thread/section/move': 'ThreadSectionMoveParams',
  'threadSection/list': 'ThreadSectionListParams',
  'threadSection/create': 'ThreadSectionCreateParams',
  'turn/start': 'TurnStartParams',
  'turn/interrupt': 'TurnInterruptParams',
})

export const NOTIFICATION_SCHEMAS = Object.freeze({
  'account/updated': 'AccountUpdatedNotification',
  'account/login/completed': 'AccountLoginCompletedNotification',
  'item/agentMessage/delta': 'AgentMessageDeltaNotification',
  'item/started': 'ItemStartedNotification',
  'item/completed': 'ItemCompletedNotification',
  'turn/completed': 'TurnCompletedNotification',
  'thread/tokenUsage/updated': 'ThreadTokenUsageUpdatedNotification',
  'thread/readState/changed': 'ThreadReadStateChangedNotification',
  error: 'ErrorNotification',
})

export const RESPONSE_SCHEMAS = Object.freeze({
  'account/read': 'GetAccountResponse',
  'configRequirements/read': 'ConfigRequirementsReadResponse',
  'experimentalFeature/list': 'ExperimentalFeatureListResponse',
  'model/list': 'ModelListResponse',
  'thread/start': 'ThreadStartResponse',
  'thread/resume': 'ThreadResumeResponse',
  'thread/list': 'ThreadListResponse',
  'thread/read': 'ThreadReadResponse',
  'thread/readState/update': 'ThreadReadStateUpdateResponse',
  'thread/name/set': 'ThreadSetNameResponse',
  'thread/turns/list': 'ThreadTurnsListResponse',
  'thread/delete': 'ThreadDeleteResponse',
  'turn/start': 'TurnStartResponse',
  'turn/interrupt': 'TurnInterruptResponse',
  'threadSection/list': 'ThreadSectionListResponse',
  'threadSection/create': 'ThreadSectionCreateResponse',
  'thread/section/move': 'ThreadSectionMoveResponse',
})

// Known notifications the adapter deliberately ignores, plus our synthetic close
// event. Unknown methods are not silently accepted; they are listed here explicitly.
const EXEMPT_NOTIFICATIONS = new Set([
  'transport/closed',
  'account/rateLimits/updated',
  'fs/changed',
  'configWarning',
  'skills/changed',
])
const SANDBOX_KEYS = Object.freeze({
  dangerFullAccess: ['type'],
  readOnly: ['type', 'networkAccess'],
  externalSandbox: ['type', 'networkAccess'],
  workspaceWrite: ['type', 'writableRoots', 'networkAccess', 'excludeTmpdirEnvVar', 'excludeSlashTmp'],
})

/** Build a validator bound to one protocol schema object. */
export function createProtocolValidator(schema) {
  if (schema === null || typeof schema !== 'object'
    || schema.definitions === null || typeof schema.definitions !== 'object') {
    throw new TypeError('protocol schema must be an object with definitions')
  }
  const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false })
  ajv.addSchema(schema, 'codex-v2')

  function validateNamed(name, value) {
    if (!Object.hasOwn(schema.definitions, name)) return [`schema definition ${name} is missing`]
    const def = schema.definitions[name]
    const validator = ajv.getSchema(`codex-v2#/definitions/${name}`)
    if (validator === undefined) return [`schema definition ${name} did not compile`]
    const errors = []
    if (!validator(value)) {
      for (const error of validator.errors ?? []) {
        errors.push(`${name}${error.instancePath || '/'} ${error.message ?? 'is invalid'}`)
      }
    }
    if (value !== null && typeof value === 'object' && !Array.isArray(value)
      && def.properties !== undefined && def.additionalProperties !== true) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(def.properties, key)) errors.push(`${name}: unknown field "${key}"`)
      }
    }
    if (name === 'SandboxPolicy' && value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const allowed = SANDBOX_KEYS[value.type]
      if (allowed === undefined) errors.push(`SandboxPolicy: unknown policy type "${String(value.type)}"`)
      else {
        for (const key of Object.keys(value)) {
          if (!allowed.includes(key)) errors.push(`SandboxPolicy(${value.type}): unknown field "${key}"`)
        }
      }
    }
    return errors
  }

  function validateRequest(method, params) {
    const name = REQUEST_SCHEMAS[method]
    if (name === undefined) return [`unknown request method "${method}"`]
    if (name === null) return params === null || params === undefined ? [] : [method + ': expected null or absent params']
    const errors = validateNamed(name, params)
    if (params !== null && typeof params === 'object' && params.permissions !== null && params.permissions !== undefined
      && ((params.sandbox !== null && params.sandbox !== undefined)
        || (params.sandboxPolicy !== null && params.sandboxPolicy !== undefined))) {
      errors.push(`${name}: permissions cannot be combined with sandbox/sandboxPolicy`)
    }
    if (params !== null && typeof params === 'object' && params.sandboxPolicy !== null && params.sandboxPolicy !== undefined) {
      for (const error of validateNamed('SandboxPolicy', params.sandboxPolicy)) {
        errors.push(`request.sandboxPolicy: ${error}`)
      }
    }
    return errors
  }

  function validateNotification(method, params) {
    const name = NOTIFICATION_SCHEMAS[method]
    if (name !== undefined) return validateNamed(name, params)
    if (EXEMPT_NOTIFICATIONS.has(method)) return []
    return [`unknown notification method "${method}"`]
  }

  function validateResponse(method, result) {
    const name = RESPONSE_SCHEMAS[method]
    return name === undefined ? [`unknown response method "${method}"`] : validateNamed(name, result)
  }

  function hasSchemaDefinition(name) {
    return Object.hasOwn(schema.definitions, name)
  }

  return { validateRequest, validateNotification, validateResponse, validateNamed, hasSchemaDefinition }
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const defaultSchema = JSON.parse(readFileSync(
  join(root, 'probe/codex-schema/codex_app_server_protocol.v2.schemas.json'), 'utf8',
))
const defaultValidator = createProtocolValidator(defaultSchema)

export const validateRequest = (method, params) => defaultValidator.validateRequest(method, params)
export const validateNotification = (method, params) => defaultValidator.validateNotification(method, params)
export const validateResponse = (method, result) => defaultValidator.validateResponse(method, result)
export const validateNamed = (name, value) => defaultValidator.validateNamed(name, value)
export const hasSchemaDefinition = name => defaultValidator.hasSchemaDefinition(name)

/** Reverse response schemas keyed by the ten rc.4 ServerRequest methods (single source for methods too). */
export const REVERSE_RESPONSE_SCHEMAS = Object.freeze({
  'item/commandExecution/requestApproval': 'CommandExecutionRequestApprovalResponse',
  'item/fileChange/requestApproval': 'FileChangeRequestApprovalResponse',
  'item/tool/requestUserInput': 'ToolRequestUserInputResponse',
  'mcpServer/elicitation/request': 'McpServerElicitationRequestResponse',
  'item/permissions/requestApproval': 'PermissionsRequestApprovalResponse',
  'item/tool/call': 'DynamicToolCallResponse',
  'account/chatgptAuthTokens/refresh': 'ChatgptAuthTokensRefreshResponse',
  'attestation/generate': 'AttestationGenerateResponse',
  'applyPatchApproval': 'ApplyPatchApprovalResponse',
  'execCommandApproval': 'ExecCommandApprovalResponse',
})
export const REVERSE_METHODS = Object.freeze(Object.keys(REVERSE_RESPONSE_SCHEMAS))

/**
 * Independent consumed-surface validator bound explicitly to candidate schema files.
 * It never falls back to repository baseline files and keeps the forward
 * protocol validator separate from reverse/initialization coverage.
 */
export function createConsumedSurfaceValidator({ v2, full, v1Initialize, serverRequest, reverseResponses, jsonRpcError }) {
  if (v2 === undefined || full === undefined || v1Initialize === undefined || serverRequest === undefined || jsonRpcError === undefined || reverseResponses === null || typeof reverseResponses !== 'object') throw new TypeError('candidate consumed-surface schema set is incomplete')
  for (const method of REVERSE_METHODS) {
    const schema = reverseResponses[method]
    if (!Object.hasOwn(reverseResponses, method) || schema === null || typeof schema !== 'object' || Array.isArray(schema)) throw new TypeError(`candidate reverse response schema missing or invalid for ${method}`)
  }
  const legacy = createProtocolValidator(v2)
  const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false })
  ajv.addSchema(full, 'codex-full')
  const compiled = new Map()
  const compile = (id, schema) => { if (!compiled.has(id)) compiled.set(id, ajv.compile(schema)); return compiled.get(id) }
  const validateSchema = (id, schema, value) => { const validator = compile(id, schema); const ok = validator(value); return ok ? [] : (validator.errors ?? []).map(error => `${id}${error.instancePath || '/'} ${error.message ?? 'is invalid'}`) }
  const validateInitializeResponse = value => validateSchema('v1/InitializeResponse', v1Initialize, value)
  const validateServerRequest = value => validateSchema('ServerRequest', serverRequest, value)
  const validateJsonRpcError = value => validateSchema('JSONRPCError', jsonRpcError, value)
  function validateFullNamed(name, value) {
    if (!Object.hasOwn(full.definitions ?? {}, name)) return [`full aggregate definition ${name} is missing`]
    const validator = ajv.getSchema(`codex-full#/definitions/${name}`)
    if (validator === undefined) return [`full aggregate definition ${name} did not compile`]
    if (validator(value)) return []
    return (validator.errors ?? []).map(error => `${name}${error.instancePath || '/'} ${error.message ?? 'is invalid'}`)
  }
  const expectedDeclines = Object.freeze({
    'item/commandExecution/requestApproval': { decision: 'decline' },
    'item/fileChange/requestApproval': { decision: 'decline' },
    'mcpServer/elicitation/request': { action: 'decline' },
    'item/tool/call': { success: false, errorMessage: 'dynamic tool calls are unsupported by dsh-provider-codexcli' },
    'applyPatchApproval': { decision: { denied: { rejection: 'unsupported' } } },
    'execCommandApproval': { decision: { denied: { rejection: 'unsupported' } } },
  })
  const unsupported = new Set(['item/tool/requestUserInput', 'item/permissions/requestApproval', 'account/chatgptAuthTokens/refresh', 'attestation/generate'])
  function validateReverseResponse(method, requestId, frame) {
    if (!Object.hasOwn(REVERSE_RESPONSE_SCHEMAS, method)) return [`unknown reverse method ${String(method)}`]
    if (frame === null || typeof frame !== 'object' || Array.isArray(frame)) return ['reverse frame must be an object']
    const errors = []
    if ((typeof requestId !== 'string' || requestId.length === 0) && !(typeof requestId === 'number' && Number.isSafeInteger(requestId))) errors.push('request id must be a string or safe integer')
    if (!Object.hasOwn(frame, 'id') || !isDeepStrictEqual(frame.id, requestId)) errors.push(`reverse response id ${String(frame.id)} does not match request ${String(requestId)}`)
    for (const key of Object.keys(frame)) if (!['id', 'jsonrpc', 'result', 'error'].includes(key)) errors.push(`reverse frame has unexpected top-level field "${key}"`)
    if (Object.hasOwn(frame, 'jsonrpc') && frame.jsonrpc !== '2.0') errors.push('reverse frame jsonrpc must be "2.0" when present')
    const hasResult = Object.hasOwn(frame, 'result'), hasError = Object.hasOwn(frame, 'error')
    if (hasResult === hasError) errors.push('reverse response must have exactly one of result or error')
    if (Object.hasOwn(expectedDeclines, method)) {
      if (!hasResult || hasError) { errors.push(`method ${method} requires valid declining result, not an error`); return errors }
      if (!isDeepStrictEqual(frame.result, expectedDeclines[method])) errors.push(`method ${method} result is not the exact approved declining object`)
      errors.push(...validateSchema(`reverse/${method}`, reverseResponses[method], frame.result))
      return errors
    }
    if (!hasError || hasResult) { errors.push(`unsupported method ${method} must return top-level error, never fabricated success`); return errors }
    if (frame.error === null || typeof frame.error !== 'object' || Array.isArray(frame.error)) { errors.push('reverse error must be an object'); return errors }
    for (const key of Object.keys(frame.error)) if (!['code', 'message'].includes(key)) errors.push(`reverse error has unexpected field "${key}"`)
    errors.push(...validateJsonRpcError({ id: frame.id, error: frame.error }))
    if (frame.error.code !== -32603) errors.push(`unsupported method ${method} error code must be -32603`)
    if (unsupported.has(method) && frame.error.message !== `unsupported by dsh-provider-codexcli: ${method}`) errors.push(`unsupported method ${method} message is not fixed/sanitized`)
    return errors
  }
  return { legacy, validateInitializeResponse, validateServerRequest, validateJsonRpcError, validateFullNamed, validateReverseResponse, validateNamedLegacy: legacy.validateNamed }
}
