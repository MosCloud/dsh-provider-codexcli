/** U1b raw InitializeResponse handshake validation; logs only field names/categories, never home/content. */
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import Ajv from 'ajv'

export class HandshakeValidationError extends Error {
  constructor(category, message) { super(message); this.name = 'HandshakeValidationError'; this.category = category }
}
export function extractUserAgentVersion(userAgent) {
  if (typeof userAgent !== 'string') return undefined
  const first = userAgent.trim().split(/\s+/)[0] ?? ''
  const match = /^[^/]+\/(\d+\.\d+\.\d+)$/.exec(first)
  return match?.[1]
}
export function loadHandshakeSchemas(schemaDir) {
  const v1Path = join(schemaDir, 'v1/InitializeResponse.json'); const fullPath = join(schemaDir, 'codex_app_server_protocol.schemas.json')
  if (!existsSync(v1Path)) throw new HandshakeValidationError('schema-missing', 'candidate v1/InitializeResponse.json is missing')
  if (!existsSync(fullPath)) throw new HandshakeValidationError('schema-missing', 'candidate full aggregate schema is missing')
  let v1Schema, full
  try { v1Schema = JSON.parse(readFileSync(v1Path, 'utf8')) } catch { throw new HandshakeValidationError('schema-corrupt', 'candidate v1/InitializeResponse.json is unreadable') }
  try { full = JSON.parse(readFileSync(fullPath, 'utf8')) } catch { throw new HandshakeValidationError('schema-corrupt', 'full aggregate schema is unreadable') }
  if (full?.definitions?.InitializeResponse === undefined) throw new HandshakeValidationError('schema', 'full aggregate lacks InitializeResponse definition')
  return Object.freeze({ v1Schema, full })
}
export function validateInitializeResponse(raw, { expectedVersion, schemaDir = join(process.cwd(), 'probe/codex-schema'), schemas } = {}) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new HandshakeValidationError('shape', 'initialize response is not an object')
  for (const field of ['userAgent', 'codexHome', 'platformFamily', 'platformOs']) {
    if (typeof raw[field] !== 'string' || raw[field].length === 0) throw new HandshakeValidationError('required-field', `initialize response missing required string field: ${field}`)
  }
  const snapshot = schemas ?? loadHandshakeSchemas(schemaDir)
  const { v1Schema, full } = snapshot
  const ajv = new Ajv({ strict: false, allErrors: false, validateFormats: false })
  const v1 = ajv.compile(v1Schema)
  if (!v1(raw)) throw new HandshakeValidationError('schema', `initialize response violates v1 schema${v1.errors?.[0]?.instancePath ? ` at ${v1.errors[0].instancePath}` : ''}`)
  ajv.addSchema(full, 'candidate-full')
  const validate = ajv.getSchema('candidate-full#/definitions/InitializeResponse')
  if (validate === undefined || !validate(raw)) throw new HandshakeValidationError('schema', 'initialize response violates full aggregate InitializeResponse schema')
  const uaVersion = extractUserAgentVersion(raw.userAgent)
  if (typeof expectedVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(expectedVersion)) throw new HandshakeValidationError('version-input', 'expected binary version is not exact X.Y.Z')
  if (uaVersion === undefined) throw new HandshakeValidationError('user-agent-version', 'userAgent first product token does not carry an exact X.Y.Z version')
  if (uaVersion !== expectedVersion) throw new HandshakeValidationError('version-mismatch', `userAgent product version ${uaVersion} does not equal binary version ${expectedVersion}`)
  return { ok: true, userAgentVersion: uaVersion }
}
