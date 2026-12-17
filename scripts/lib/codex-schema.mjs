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
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const Ajv = require('ajv')

export const REQUEST_SCHEMAS = Object.freeze({
  initialize: 'InitializeParams',
  'model/list': 'ModelListParams',
  'thread/start': 'ThreadStartParams',
  'thread/resume': 'ThreadResumeParams',
  'thread/list': 'ThreadListParams',
  'thread/read': 'ThreadReadParams',
  'thread/delete': 'ThreadDeleteParams',
  'thread/turns/list': 'ThreadTurnsListParams',
  'thread/section/move': 'ThreadSectionMoveParams',
  'threadSection/list': 'ThreadSectionListParams',
  'threadSection/create': 'ThreadSectionCreateParams',
  'turn/start': 'TurnStartParams',
  'turn/interrupt': 'TurnInterruptParams',
})

export const NOTIFICATION_SCHEMAS = Object.freeze({
  'item/agentMessage/delta': 'AgentMessageDeltaNotification',
  'item/started': 'ItemStartedNotification',
  'item/completed': 'ItemCompletedNotification',
  'turn/completed': 'TurnCompletedNotification',
  'thread/tokenUsage/updated': 'ThreadTokenUsageUpdatedNotification',
  error: 'ErrorNotification',
})

export const RESPONSE_SCHEMAS = Object.freeze({
  'model/list': 'ModelListResponse',
  'thread/start': 'ThreadStartResponse',
  'thread/resume': 'ThreadResumeResponse',
  'thread/list': 'ThreadListResponse',
  'thread/read': 'ThreadReadResponse',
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
