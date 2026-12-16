#!/usr/bin/env node
// Do the protocol payloads used by the route still match the committed Codex
// schema? The samples and negative controls live in a shared module so a
// candidate upgrade audit runs exactly the same checks.
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readCodexAnchor } from './lib/codex-anchor.mjs'
import { runProtocolChecks } from './lib/codex-protocol-checks.mjs'
import {
  validateNamed, validateNotification, validateRequest, validateResponse, hasSchemaDefinition,
} from './lib/codex-schema.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const codexVersion = readCodexAnchor(root).codexVersion
const validator = {
  validateRequest, validateNotification, validateResponse, validateNamed, hasSchemaDefinition,
}
const results = runProtocolChecks(validator, { codexVersion })

let failures = 0
for (const result of results) {
  console.log(`${result.ok ? 'PASS' : 'FAIL'}  ${result.label}${result.detail === '' ? '' : `  ${result.detail}`}`)
  if (!result.ok) failures += 1
}
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
