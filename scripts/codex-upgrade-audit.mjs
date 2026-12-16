#!/usr/bin/env node
/**
 * Zero-inference audit of a candidate Codex CLI against the committed anchor.
 *
 * Reads the old baseline from the repository and writes candidate schemas only
 * to a temporary directory. It never edits generated artifacts or the anchor,
 * never changes runtime code, and never starts a model turn.
 *
 * Exit codes: 0 = PASS or PASS_WITH_REVIEW, 1 = FAIL, 2 = cannot audit.
 * Usage: `CODEX_BIN=/path/to/codex npm run upgrade:audit` or run this file.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkCodexAnchor, readCodexAnchor } from './lib/codex-anchor.mjs'
import { codexBin } from './lib/codex-bin.mjs'
import { runProtocolChecks } from './lib/codex-protocol-checks.mjs'
import {
  NOTIFICATION_SCHEMAS, REQUEST_SCHEMAS, RESPONSE_SCHEMAS, createProtocolValidator,
} from './lib/codex-schema.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SCHEMA_FILE = 'codex_app_server_protocol.v2.schemas.json'
const HELP = `Usage: CODEX_BIN=/path/to/codex npm run upgrade:audit

Generates candidate Codex app-server schemas in a temporary directory and
compares them with the committed anchor. Does not write the repository, update
the anchor, or call a model. Exit: 0 = PASS/PASS_WITH_REVIEW, 1 = FAIL, 2 = ERROR.`

const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) {
  console.log(HELP)
  process.exit(0)
}
if (args.length > 0) {
  console.error(`unknown argument: ${args[0]}\n\n${HELP}`)
  process.exit(2)
}

const sha256 = value => createHash('sha256').update(value).digest('hex')
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))

function walk(directory, base = directory) {
  const out = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) out.push(...walk(path, base))
    else if (entry.isFile()) out.push(relative(base, path).split(sep).join('/'))
  }
  return out.sort()
}

function fileChanges(before, after) {
  const oldFiles = new Map(walk(before).map(file => [file, sha256(readFileSync(join(before, file)))]))
  const newFiles = new Map(walk(after).map(file => [file, sha256(readFileSync(join(after, file)))]))
  const added = [...newFiles.keys()].filter(file => !oldFiles.has(file))
  const removed = [...oldFiles.keys()].filter(file => !newFiles.has(file))
  const changed = [...oldFiles.keys()].filter(file => newFiles.has(file) && oldFiles.get(file) !== newFiles.get(file))
  return { oldCount: oldFiles.size, newCount: newFiles.size, added, removed, changed }
}

function definitionChanges(before, after) {
  const oldNames = Object.keys(before.definitions)
  const newNames = Object.keys(after.definitions)
  const oldSet = new Set(oldNames)
  const newSet = new Set(newNames)
  return {
    oldCount: oldNames.length,
    newCount: newNames.length,
    added: newNames.filter(name => !oldSet.has(name)).sort(),
    removed: oldNames.filter(name => !newSet.has(name)).sort(),
    changed: oldNames.filter(name => newSet.has(name)
      && JSON.stringify(before.definitions[name]) !== JSON.stringify(after.definitions[name])).sort(),
  }
}

function reachableDefinitions(schema, roots) {
  const seen = new Set()
  const collectRefs = (node, refs) => {
    if (node === null || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const item of node) collectRefs(item, refs)
      return
    }
    if (typeof node.$ref === 'string') {
      const match = /^#\/definitions\/(.+)$/.exec(node.$ref)
      if (match !== null) refs.add(match[1])
    }
    for (const value of Object.values(node)) collectRefs(value, refs)
  }
  const pending = [...roots]
  while (pending.length > 0) {
    const name = pending.pop()
    if (seen.has(name) || !Object.hasOwn(schema.definitions, name)) continue
    seen.add(name)
    const refs = new Set()
    collectRefs(schema.definitions[name], refs)
    for (const ref of refs) if (!seen.has(ref)) pending.push(ref)
  }
  return seen
}

function schemaImpact(before, after, oldRoots, newRoots) {
  const oldNames = reachableDefinitions(before, oldRoots)
  const newNames = reachableDefinitions(after, newRoots)
  const directRefs = (schema, names) => {
    const refs = new Set()
    for (const name of names) {
      const def = schema.definitions[name]
      if (def === undefined) continue
      const visit = node => {
        if (node === null || typeof node !== 'object') return
        if (Array.isArray(node)) { for (const child of node) visit(child); return }
        if (typeof node.$ref === 'string') {
          const match = /^#\/definitions\/(.+)$/.exec(node.$ref)
          if (match !== null) refs.add(match[1])
        }
        for (const child of Object.values(node)) visit(child)
      }
      visit(def)
    }
    return refs
  }
  const oldDirect = directRefs(before, oldRoots)
  const newDirect = directRefs(after, newRoots)
  return {
    changed: [...oldNames].filter(name => newNames.has(name)
      && JSON.stringify(before.definitions[name]) !== JSON.stringify(after.definitions[name])).sort(),
    added: [...newNames].filter(name => !oldNames.has(name)).sort(),
    removed: [...oldNames].filter(name => !newNames.has(name)).sort(),
    addedDirect: [...newDirect].filter(name => !oldNames.has(name)).sort(),
    removedDirect: [...oldDirect].filter(name => !newNames.has(name)).sort(),
  }
}

function methodBranches(schema, definition) {
  const branches = schema.definitions?.[definition]?.oneOf
  const methods = new Map()
  if (!Array.isArray(branches)) return methods
  for (const branch of branches) {
    const values = branch?.properties?.method?.enum
    if (Array.isArray(values)) {
      for (const value of values) if (typeof value === 'string') methods.set(value, branch)
    }
  }
  return methods
}

function paramDefinitions(branches, methods) {
  const names = []
  for (const method of methods) {
    const ref = branches.get(method)?.properties?.params?.$ref
    if (typeof ref !== 'string') continue
    const match = /^#\/definitions\/(.+)$/.exec(ref)
    if (match !== null) names.push(match[1])
  }
  return names
}

function changedMethodBranches(before, after, methods) {
  return methods.filter(method => before.has(method) && after.has(method)
    && JSON.stringify(before.get(method)) !== JSON.stringify(after.get(method))).sort()
}

function binaryLabel(bin) {
  if (bin.includes('/') || bin.includes('\\')) {
    try { return realpathSync(bin) } catch { return resolve(bin) }
  }
  try {
    const lookup = process.platform === 'win32' ? 'where' : 'which'
    return execFileSync(lookup, [bin], { encoding: 'utf8', timeout: 15_000 }).trim().split(/\r?\n/)[0] || bin
  } catch {
    return bin
  }
}

function countText(changes) {
  return `+${changes.added.length} added, -${changes.removed.length} removed, ${changes.changed.length} changed`
}

function listNames(names, max = 10) {
  if (names.length === 0) return 'none'
  return names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')}, … (+${names.length - max} more)`
}

function impactLine(label, impact) {
  const parts = []
  if (impact.changed.length > 0) parts.push(`changed [${listNames(impact.changed)}]`)
  if (impact.added.length > 0) {
    const shown = impact.addedDirect.length > 0 ? impact.addedDirect : impact.added.length <= 8 ? impact.added : []
    parts.push(`${impact.added.length} added${shown.length === 0 ? '' : ` [${listNames(shown)}]`}`)
  }
  if (impact.removed.length > 0) {
    const shown = impact.removedDirect.length > 0 ? impact.removedDirect : impact.removed.length <= 8 ? impact.removed : []
    parts.push(`${impact.removed.length} removed${shown.length === 0 ? '' : ` [${listNames(shown)}]`}`)
  }
  return `  ${label.padEnd(14)}: ${parts.length === 0 ? 'no consumed schema change' : parts.join('; ')}`
}

function printCheckFailures(results) {
  for (const result of results.filter(item => !item.ok)) {
    console.log(`  FAIL  ${result.label}${result.detail === '' ? '' : `  ${result.detail}`}`)
  }
}

let workdir
let exitCode = 0
try {
  const bin = codexBin()
  const anchor = readCodexAnchor(root)
  const baselineProblems = checkCodexAnchor(root, anchor)
  console.log('Codex upgrade audit')
  console.log(`baseline  : ${anchor.codexVersion}`)
  if (baselineProblems.length > 0) {
    console.log('baseline anchor: INVALID')
    for (const problem of baselineProblems) console.log(`  - ${problem}`)
    console.log('\nSTATIC RESULT: ERROR')
    console.log('The committed baseline is inconsistent; fix the repository before auditing a candidate.')
    process.exitCode = 2
  } else {
    console.log('baseline anchor: OK')
    console.log(`candidate : ${bin}`)

    const versionText = execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 15_000 }).trim()
    const versionMatch = /^codex-cli\s+(\d+\.\d+\.\d+)$/.exec(versionText)
    if (versionMatch?.[1] === undefined) {
      throw new Error(`cannot read an exact codex-cli X.Y.Z version from "${versionText}"`)
    }
    const candidateVersion = versionMatch[1]
    console.log(`version   : ${candidateVersion}${candidateVersion === anchor.codexVersion
      ? ' (same as anchor; auditing identical version)' : ` (${anchor.codexVersion} → ${candidateVersion})`}`)
    console.log(`path      : ${binaryLabel(bin)}`)

    workdir = mkdtempSync(join(tmpdir(), 'codex-upgrade-audit-'))
    const jsonDir = join(workdir, 'codex-schema')
    const tsDir = join(workdir, 'app-server-ts')
    execFileSync(bin, ['app-server', 'generate-json-schema', '--experimental', '--out', jsonDir], {
      encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'],
    })
    execFileSync(bin, ['app-server', 'generate-ts', '--out', tsDir], {
      encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'],
    })

    const baselineSchema = readJson(join(root, 'probe/codex-schema', SCHEMA_FILE))
    const candidateSchema = readJson(join(jsonDir, SCHEMA_FILE))
    const jsonFiles = fileChanges(join(root, 'probe/codex-schema'), jsonDir)
    const tsFiles = fileChanges(join(root, 'probe/app-server-ts'), tsDir)
    const definitions = definitionChanges(baselineSchema, candidateSchema)

    console.log('\nEvidence files')
    console.log(`  JSON schema (experimental): ${jsonFiles.oldCount} -> ${jsonFiles.newCount} files (${countText(jsonFiles)})`)
    console.log(`  TS bindings (default)     : ${tsFiles.oldCount} -> ${tsFiles.newCount} files (${countText(tsFiles)})`)
    console.log(`  definitions               : ${definitions.oldCount} -> ${definitions.newCount} (${countText(definitions)})`)

    const validator = createProtocolValidator(candidateSchema)
    const results = runProtocolChecks(validator, { codexVersion: candidateVersion })
    const failedChecks = results.filter(result => !result.ok)
    const requestMethods = methodBranches(candidateSchema, 'ClientRequest')
    const notificationMethods = methodBranches(candidateSchema, 'ServerNotification')
    const baselineRequests = methodBranches(baselineSchema, 'ClientRequest')
    const baselineNotifications = methodBranches(baselineSchema, 'ServerNotification')
    const usedRequestMethods = Object.keys(REQUEST_SCHEMAS)
    const usedNotificationMethods = Object.keys(NOTIFICATION_SCHEMAS)
    const missingRequests = usedRequestMethods.filter(method => !requestMethods.has(method))
    const missingNotifications = usedNotificationMethods.filter(method => !notificationMethods.has(method))
    const changedRequests = changedMethodBranches(baselineRequests, requestMethods, usedRequestMethods)
    const changedNotifications = changedMethodBranches(baselineNotifications, notificationMethods, usedNotificationMethods)

    console.log('\nExisting protocol checks (shared with node scripts/check-codex-schema.mjs)')
    console.log(`  mapped surface: ${Object.keys(REQUEST_SCHEMAS).length} requests, ${Object.keys(RESPONSE_SCHEMAS).length} responses, ${Object.keys(NOTIFICATION_SCHEMAS).length} notifications`)
    console.log(`  missing request methods     : ${missingRequests.length === 0 ? 'none' : missingRequests.join(', ')}`)
    console.log(`  missing notification methods: ${missingNotifications.length === 0 ? 'none' : missingNotifications.join(', ')}`)
    console.log(`  positive/negative checks    : ${results.length - failedChecks.length}/${results.length} passed`)
    printCheckFailures(failedChecks)

    console.log('\nUsed method dispatch changes')
    console.log(`  request branches changed    : ${listNames(changedRequests)}`)
    console.log(`  notification branches changed: ${listNames(changedNotifications)}`)

    const requestImpact = schemaImpact(
      baselineSchema, candidateSchema,
      [...paramDefinitions(baselineRequests, usedRequestMethods), 'SandboxPolicy'],
      [...paramDefinitions(requestMethods, usedRequestMethods), 'SandboxPolicy'],
    )
    const responseImpact = schemaImpact(
      baselineSchema, candidateSchema, Object.values(RESPONSE_SCHEMAS), Object.values(RESPONSE_SCHEMAS),
    )
    const notificationImpact = schemaImpact(
      baselineSchema, candidateSchema,
      paramDefinitions(baselineNotifications, usedNotificationMethods),
      paramDefinitions(notificationMethods, usedNotificationMethods),
    )
    console.log('\nConsumed definition impact (transitive over $ref)')
    console.log(impactLine('requests', requestImpact))
    console.log(impactLine('responses', responseImpact))
    console.log(impactLine('notifications', notificationImpact))

    const staticFailures = failedChecks.length + missingRequests.length + missingNotifications.length
    const reviewNeeded = changedRequests.length > 0 || changedNotifications.length > 0
      || [requestImpact, responseImpact, notificationImpact]
      .some(impact => impact.changed.length > 0 || impact.added.length > 0 || impact.removed.length > 0)

    console.log('')
    if (staticFailures > 0) {
      console.log('STATIC RESULT: FAIL')
      console.log('Resolve the failed used-surface or protocol checks before promoting this candidate.')
      exitCode = 1
    } else if (reviewNeeded) {
      console.log('STATIC RESULT: PASS_WITH_REVIEW')
      console.log('No used method or wire sample failed, but consumed definitions changed.')
      console.log('Review those changes and run real verification before changing runtime code or the anchor.')
    } else {
      console.log('STATIC RESULT: PASS')
      console.log('No consumed protocol change detected. Run real handshake/turn checks before promotion.')
    }

    console.log('\nNext (see docs/CODEX-UPGRADE.md)')
    console.log('  no-inference real handshake: npm run upgrade:check')
    console.log('  one real model turn        : node probe/scripts/9b-upgrade-compat-check.mjs --live')
    const touched = [...requestImpact.changed, ...responseImpact.changed, ...notificationImpact.changed,
      ...requestImpact.added, ...responseImpact.added, ...notificationImpact.added].join(' ')
    if (/Resume|TurnsList|ThreadListTurn|ThreadListItem|turn\/turns\/list/.test(touched)) {
      console.log('  if resume semantics changed: node probe/scripts/i7-idle-resume-check.mjs --live')
    }
    if (/Sandbox|ThreadStart|TurnStart|Workspace|Environment/.test(touched)) {
      console.log('  if policy/cwd semantics changed: node probe/scripts/i2-policy-matrix-check.mjs --json; node probe/scripts/i5-adapter-switch-check.mjs --json')
    }
  }
} catch (error) {
  console.log(`\nSTATIC RESULT: ERROR`)
  console.log(`Could not audit candidate: ${error instanceof Error ? error.message : String(error)}`)
  exitCode = 2
} finally {
  if (workdir !== undefined) rmSync(workdir, { recursive: true, force: true })
}
if (exitCode !== 0 || process.exitCode === undefined) process.exitCode = exitCode
