#!/usr/bin/env node
// Do the factory defaults in the bundle patch agree with the real Config schema?
//
// Use the YAML parser for the patch so duplicate keys, flow/style changes, extra
// plugin blocks, and malformed indentation cannot be skipped by a line regex. The
// numeric defaults come from the compiled Config's own metadata.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { Config, LEGACY_ROUTE_DEFAULTS_VERSION, ROUTE_DEFAULTS_VERSION } from '../lib/index.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')

/**
 * The bundle patch deliberately states these numeric factory settings. `refreshToken`
 * is an internal change token with default 0 and is not a factory setting in the patch.
 */
const EXPECTED = ['modelCacheTtlMinutes', 'idleRecycleMinutes', 'maxThreads']
const BOOLEAN_DEFAULTS = { injectThirdPartyProfile: false }
const VERSION_DEFAULTS = ['routeDefaultsVersion']

const failures = []
let document
try {
  document = parse(patch)
} catch (error) {
  failures.push(`YAML could not be parsed: ${error instanceof Error ? error.message : String(error)}`)
}

const rows = []
if (Array.isArray(document)) {
  for (const block of document) {
    if (!Array.isArray(block?.insert)) continue
    for (const row of block.insert) {
      if (row?.id === 'llm-codex-cli' && row?.name === 'dsh-provider-codexcli') rows.push(row)
    }
  }
}

if (failures.length === 0) {
  if (rows.length !== 1) failures.push(`expected exactly one llm-codex-cli row, found ${rows.length}`)
  else if (rows[0].config === null || typeof rows[0].config !== 'object' || Array.isArray(rows[0].config)) {
    failures.push('llm-codex-cli row has no config mapping')
  }
}

const config = rows.length === 1 ? rows[0].config : undefined
if (config !== null && typeof config === 'object' && !Array.isArray(config)) {
  for (const [key, value] of Object.entries(config)) {
    if (typeof value !== 'number') continue
    if (!Number.isFinite(value)) {
      failures.push(`${key}: non-finite numeric value in the patch`)
      continue
    }
    if (!EXPECTED.includes(key) && !VERSION_DEFAULTS.includes(key)) failures.push(`${key}: unexpected numeric key in the patch (${value})`)
  }
}

if (failures.length === 0) {
  const schema = Config.dict?.['routeDefaultsVersion']
  const legacy = schema?.type === 'number' ? schema.meta?.default : undefined
  if (legacy !== LEGACY_ROUTE_DEFAULTS_VERSION) {
    failures.push(`routeDefaultsVersion: compiled schema default ${String(legacy)} must equal legacy marker ${LEGACY_ROUTE_DEFAULTS_VERSION}`)
  } else if (config.routeDefaultsVersion !== ROUTE_DEFAULTS_VERSION) {
    failures.push(`routeDefaultsVersion: patch ${String(config.routeDefaultsVersion)} must equal current defaults ${ROUTE_DEFAULTS_VERSION}`)
  } else {
    console.log(`routeDefaultsVersion: legacy schema ${legacy}, patch current ${config.routeDefaultsVersion}`)
  }
}

if (failures.length === 0) {
  for (const key of EXPECTED) {
    if (!Object.hasOwn(config, key)) {
      failures.push(`${key}: expected factory default is missing from the patch`)
      continue
    }
    const patchValue = config[key]
    if (typeof patchValue !== 'number' || !Number.isFinite(patchValue)) {
      failures.push(`${key}: patch value is not a number (${JSON.stringify(patchValue)})`)
      continue
    }
    const schema = Config.dict?.[key]
    const declared = schema?.type === 'number' ? schema.meta?.default : undefined
    if (typeof declared !== 'number' || !Number.isFinite(declared)) {
      failures.push(`${key}: compiled Config does not declare a numeric default`)
      continue
    }
    if (patchValue !== declared) {
      failures.push(`${key}: patch says ${patchValue}, Config says ${declared}`)
    } else {
      console.log(`${key}: patch ${patchValue} == Config ${declared}`)
    }
  }
}

if (failures.length === 0) {
  for (const [key, expected] of Object.entries(BOOLEAN_DEFAULTS)) {
    const schema = Config.dict?.[key]
    const declared = schema?.type === 'boolean' ? schema.meta?.default : undefined
    const volatile = schema?.type === 'boolean' ? schema.meta?.volatile : undefined
    if (typeof declared !== 'boolean' || declared !== expected || volatile !== true) {
      failures.push(`${key}: compiled Config must declare volatile boolean default ${expected}`)
    } else if (Object.hasOwn(config, key) && config[key] !== expected) {
      failures.push(`${key}: patch explicitly says ${JSON.stringify(config[key])}, expected ${expected}`)
    } else {
      console.log(`${key}: Config volatile boolean default ${declared}${Object.hasOwn(config, key) ? ' == patch' : ' (patch omits; schema default applies)'}`)
    }
  }
}

if (failures.length > 0) {
  console.log('the factory defaults disagree with the compiled Config schema:')
  for (const line of failures) console.log(`  ${line}`)
  process.exit(1)
}
console.log('factory defaults match the compiled Config schema')
