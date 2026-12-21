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
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkCodexAnchor, readCodexAnchor } from './lib/codex-anchor.mjs'
import { codexBin } from './lib/codex-bin.mjs'
import { makeStage, writeStageResult } from './lib/upgrade-result.mjs'
import { artifactTreeProblems, createAdoptionManifest, digestArtifacts } from './lib/protocol-adoption.mjs'
import { classifyConsumedSurface, canonicalize, stripSchemaDescriptions } from './lib/consumed-surface-diff.mjs'
import { REVERSE_METHODS, REVERSE_RESPONSE_SCHEMAS } from './lib/codex-schema.mjs'
import { runProtocolChecks } from './lib/codex-protocol-checks.mjs'
import {
  NOTIFICATION_SCHEMAS, REQUEST_SCHEMAS, RESPONSE_SCHEMAS, createProtocolValidator, createConsumedSurfaceValidator,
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
let evidenceDir
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--evidence-dir') {
    if (evidenceDir !== undefined) { console.error('duplicate --evidence-dir'); process.exit(2) }
    const value = args[i + 1]; if (typeof value !== 'string' || value.length === 0 || value.startsWith('--')) { console.error('--evidence-dir requires an absolute repository-external new directory path'); process.exit(2) }
    evidenceDir = resolve(value); i += 1
  } else { console.error(`unknown argument: ${args[i]}\n\n${HELP}`); process.exit(2) }
}
if (evidenceDir !== undefined) {
  let probe = evidenceDir; const tail = []
  while (!existsSync(probe)) { const parent = dirname(probe); if (parent === probe) break; tail.unshift(probe.slice(parent.length).replace(/^\/+/, '')); probe = parent }
  if (!existsSync(probe) || !statSync(probe).isDirectory()) { console.error('--evidence-dir parent must resolve to an existing directory (not a file)'); process.exit(2) }
  const canonical = join(realpathSync(probe), ...tail); const rel = relative(realpathSync(root), canonical)
  if (rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !/^[A-Za-z]:/.test(rel) && !rel.startsWith('/'))) { console.error('--evidence-dir must resolve outside the repository (including symlink parents)'); process.exit(2) }
  try { if (lstatSync(evidenceDir) !== undefined) { console.error('--evidence-dir must be a new directory (already exists)'); process.exit(2) } } catch (e) { if (e?.code !== 'ENOENT') { console.error('--evidence-dir cannot be inspected'); process.exit(2) } }
}

const sha256 = value => createHash('sha256').update(value).digest('hex')
const normalizedSchemaEqual = (a, b) => JSON.stringify(canonicalize(stripSchemaDescriptions(a))) === JSON.stringify(canonicalize(stripSchemaDescriptions(b)))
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
      && !normalizedSchemaEqual(before.definitions[name], after.definitions[name])).sort(),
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
      && !normalizedSchemaEqual(before.definitions[name], after.definitions[name])).sort(),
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
    && !normalizedSchemaEqual(before.get(method), after.get(method))).sort()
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
let ownWorkdir
let auditedBin
let exitCode = 0
let stageStatus = 'ERROR'
let stageReview = []
let stageChanged = []
let stageError = 'audit did not complete'
let stageNeeded = false
let stageVersion
let stageEvidence = []
try {
  const bin = codexBin(); auditedBin = bin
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
    stageVersion = candidateVersion
    console.log(`version   : ${candidateVersion}${candidateVersion === anchor.codexVersion
      ? ' (same as anchor; auditing identical version)' : ` (${anchor.codexVersion} → ${candidateVersion})`}`)
    console.log(`path      : ${binaryLabel(bin)}`)

    const candidateRoot = process.env.DSH_UPGRADE_CANDIDATE_ROOT
    ownWorkdir = typeof candidateRoot === 'string' && candidateRoot.length > 0 ? undefined : mkdtempSync(join(tmpdir(), 'codex-upgrade-audit-'))
    if (typeof candidateRoot === 'string' && candidateRoot.length > 0) {
      let entries
      try { entries = readdirSync(candidateRoot) } catch (error) { throw new Error(`DSH_UPGRADE_CANDIDATE_ROOT must exist as a dedicated empty directory: ${error.message}`) }
      if (entries.length !== 0) throw new Error('DSH_UPGRADE_CANDIDATE_ROOT must be a dedicated empty directory')
    }
    workdir = ownWorkdir ?? candidateRoot
    const jsonDir = join(workdir, 'codex-schema')
    const tsDir = join(workdir, 'app-server-ts')
    execFileSync(bin, ['app-server', 'generate-json-schema', '--experimental', '--out', jsonDir], {
      encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'],
    })
    execFileSync(bin, ['app-server', 'generate-ts', '--out', tsDir], {
      encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'],
    })

    const artifactProblems = artifactTreeProblems(workdir, 'artifacts')
    if (artifactProblems.length === 0) {
      try {
        const artifacts = digestArtifacts(workdir)
        stageEvidence = Object.entries(artifacts).map(([treePath, tree]) => `${treePath}:files=${tree.files}:sha256=${tree.sha256}`)
      } catch (error) { artifactProblems.push(`artifact tree digest failed: ${error instanceof Error ? error.message : String(error)}`) }
    }
    const baselineSchema = readJson(join(root, 'probe/codex-schema', SCHEMA_FILE))
    const candidateSchema = readJson(join(jsonDir, SCHEMA_FILE))
    const jsonFiles = fileChanges(join(root, 'probe/codex-schema'), jsonDir)
    const tsFiles = fileChanges(join(root, 'probe/app-server-ts'), tsDir)
    const definitions = definitionChanges(baselineSchema, candidateSchema)

    console.log('\nEvidence files')
    console.log(`  JSON schema (experimental): ${jsonFiles.oldCount} -> ${jsonFiles.newCount} files (${countText(jsonFiles)})`)
    console.log(`  TS bindings (default)     : ${tsFiles.oldCount} -> ${tsFiles.newCount} files (${countText(tsFiles)})`)
    console.log(`  definitions               : ${definitions.oldCount} -> ${definitions.newCount} (${countText(definitions)})`)
    console.log(`  artifact trees            : ${artifactProblems.length === 0 ? 'complete' : `${artifactProblems.length} problem(s)`}`)
    for (const problem of artifactProblems) console.log(`    - ${problem}`)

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

    const loadSurface = (schemaDir, schemaFile) => {
      const read = rel => readJson(join(schemaDir, rel))
      return { v2: read('codex_app_server_protocol.v2.schemas.json'), full: read('codex_app_server_protocol.schemas.json'), serverRequest: read('ServerRequest.json'), v1Initialize: read('v1/InitializeResponse.json'), jsonRpcError: read('JSONRPCError.json'), clientRequest: read('ClientRequest.json'), serverNotification: read('ServerNotification.json'), reverseResponses: Object.fromEntries(REVERSE_METHODS.map(method => [method, read(`${REVERSE_RESPONSE_SCHEMAS[method]}.json`)])) }
    }
    const baselineSurface = loadSurface(join(root, 'probe/codex-schema'), SCHEMA_FILE)
    const candidateSurface = loadSurface(jsonDir, SCHEMA_FILE)
    const consumedSurface = classifyConsumedSurface({ baseline: baselineSurface, candidate: candidateSurface })
    console.log('\nConsumed surface (forward/init/reverse/transitive)')
    console.log(`  status: ${consumedSurface.status}`)
    if (consumedSurface.failures.length > 0) console.log(`  failures: ${consumedSurface.failures.join(', ')}`)
    if (consumedSurface.unusedChanges.length > 0) console.log(`  unconsumed method changes (recorded only): ${consumedSurface.unusedChanges.join(', ')}`)
    if (consumedSurface.reviewItems.length > 0) console.log(`  review items: ${consumedSurface.reviewItems.join(', ')}`)
    console.log(`  description-only annotations: ${consumedSurface.descriptionOnly.length}${consumedSurface.descriptionOnly.length > 0 ? ` (${consumedSurface.descriptionOnly.slice(0, 8).join(', ')}${consumedSurface.descriptionOnly.length > 8 ? ', …' : ''})` : ''}`)
    // Validate pre-collected real SDK/fake serialized reverse frames against candidate standalone + aggregate schemas.
    const consumedValidator = createConsumedSurfaceValidator({ v2: candidateSurface.v2, full: candidateSurface.full, v1Initialize: candidateSurface.v1Initialize, serverRequest: candidateSurface.serverRequest, reverseResponses: candidateSurface.reverseResponses, jsonRpcError: candidateSurface.jsonRpcError })
    const samples = readJson(join(root, 'probe/scripts/fixtures/reverse-serialized-samples.json'))
    const consumedValidationErrors = []
    const uniqueById = byId => new Map(byId.map(row => [row.id, row]))
    if (uniqueById(samples.requests).size !== samples.requests.length) consumedValidationErrors.push('serialized sample request IDs are not unique')
    if (uniqueById(samples.responses).size !== samples.responses.length) consumedValidationErrors.push('serialized sample response IDs are not unique')
    for (const request of samples.requests) {
      const known = REVERSE_METHODS.includes(request.method)
      const matches = samples.responses.filter(item => item.id === request.id)
      if (matches.length !== 1) { consumedValidationErrors.push(`sample request ${request.id} must pair with exactly one response`); continue }
      const response = matches[0]
      if (!known) {
        for (const error of consumedValidator.validateJsonRpcError(response)) consumedValidationErrors.push(`unknown sample response ${request.id}: ${error}`)
        for (const error of consumedValidator.validateFullNamed('JSONRPCError', response)) consumedValidationErrors.push(`unknown full sample response ${request.id}: ${error}`)
        continue
      }
      for (const error of consumedValidator.validateServerRequest(request)) consumedValidationErrors.push(`sample request ${request.id}: ${error}`)
      for (const error of consumedValidator.validateFullNamed('ServerRequest', request)) consumedValidationErrors.push(`full sample request ${request.id}: ${error}`)
      for (const error of consumedValidator.validateReverseResponse(request.method, request.id, response)) consumedValidationErrors.push(`sample response ${request.id}: ${error}`)
      if (response.error !== undefined) for (const error of consumedValidator.validateFullNamed('JSONRPCError', response)) consumedValidationErrors.push(`full sample error ${request.id}: ${error}`)
      else for (const error of consumedValidator.validateFullNamed(REVERSE_RESPONSE_SCHEMAS[request.method], response.result)) consumedValidationErrors.push(`full sample result ${request.id}: ${error}`)
    }
    const initializeSample = { userAgent: 'codex-cli/0.179.0', codexHome: '/tmp/isolated-codex-home', platformFamily: 'unix', platformOs: 'macos' }
    for (const error of consumedValidator.validateInitializeResponse(initializeSample)) consumedValidationErrors.push(`initialize response sample: ${error}`)
    for (const error of consumedValidator.validateFullNamed('InitializeResponse', initializeSample)) consumedValidationErrors.push(`full aggregate initialize sample: ${error}`)
    const staticFailures = failedChecks.length + missingRequests.length + missingNotifications.length + consumedSurface.failures.length + consumedValidationErrors.length + artifactProblems.length
    const reviewNeeded = changedRequests.length > 0 || changedNotifications.length > 0
      || consumedSurface.reviewItems.length > 0
      || [requestImpact, responseImpact, notificationImpact]
      .some(impact => impact.changed.length > 0 || impact.added.length > 0 || impact.removed.length > 0)

    console.log('')
    stageNeeded = true
    stageReview = [
      ...changedRequests.map(n => `requests.branch:${n}`), ...changedNotifications.map(n => `notifications.branch:${n}`),
      ...Object.entries({ requests: requestImpact, responses: responseImpact, notifications: notificationImpact }).flatMap(([kind, impact]) => ['changed', 'added', 'removed'].flatMap(change => impact[change].map(n => `${kind}.${change}:${n}`))),
      ...consumedSurface.reviewItems,
    ]
    stageReview = [...new Set(stageReview)]
    stageChanged = [...requestImpact.changed, ...responseImpact.changed, ...notificationImpact.changed, ...requestImpact.added, ...responseImpact.added, ...notificationImpact.added, ...requestImpact.removed, ...responseImpact.removed, ...notificationImpact.removed]
    if (staticFailures > 0) {
      stageStatus = 'FAIL'
      console.log('STATIC RESULT: FAIL')
      console.log('Resolve the failed used-surface or protocol checks before promoting this candidate.')
      exitCode = 1
    } else if (reviewNeeded) {
      stageStatus = 'PASS_WITH_REVIEW'
      console.log('STATIC RESULT: PASS_WITH_REVIEW')
      console.log('No used method or wire sample failed, but consumed definitions changed.')
      console.log('Review those changes and run real verification before changing runtime code or the anchor.')
    } else {
      stageStatus = 'PASS'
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
  stageStatus = 'ERROR'; stageError = error instanceof Error ? error.message : String(error)
  exitCode = 2
} finally {
  if (evidenceDir !== undefined) {
    try {
      mkdirSync(evidenceDir, { recursive: true })
      const jd = workdir === undefined ? undefined : join(workdir, 'codex-schema'); const td = workdir === undefined ? undefined : join(workdir, 'app-server-ts')
      if (jd !== undefined && existsSync(jd)) cpSync(jd, join(evidenceDir, 'codex-schema'), { recursive: true })
      if (td !== undefined && existsSync(td)) cpSync(td, join(evidenceDir, 'app-server-ts'), { recursive: true })
      let baselineSha = null
      try { const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(); if (/^[0-9a-f]{40}$/i.test(head)) baselineSha = head } catch {}
      const candidateSha = /^[0-9a-f]{40}$/i.test(process.env.DSH_UPGRADE_CANDIDATE_SHA ?? '') ? process.env.DSH_UPGRADE_CANDIDATE_SHA : baselineSha
      let realBin = 'unknown'
      try { let resolved = auditedBin; if (typeof resolved === 'string' && !resolved.includes('/') && !resolved.includes('\\')) resolved = execFileSync('which', [resolved], { encoding: 'utf8' }).trim(); realBin = realpathSync(resolve(resolved)) } catch {}
      const manifest = createAdoptionManifest({ artifactsRoot: evidenceDir, baselineRoot: root, baselineSha, candidateSha, binary: { realpath: realBin, version: stageVersion ?? '0.0.0', source: process.env.DSH_UPGRADE_FIXTURE === '1' ? 'fixture' : 'unknown' }, generationArgs: [{ command: realBin, args: ['app-server', 'generate-json-schema', '--experimental', '--out', '<evidence>/codex-schema'] }, { command: realBin, args: ['app-server', 'generate-ts', '--out', '<evidence>/app-server-ts'] }], stages: { L0: makeStage({ status: stageStatus, source: process.env.DSH_UPGRADE_FIXTURE === '1' ? 'fixture' : 'unknown', ...(typeof stageVersion === 'string' ? { candidateVersion: stageVersion } : {}), changedDefinitions: stageChanged, reviewItems: stageStatus === 'PASS_WITH_REVIEW' ? stageReview : [], evidence: stageEvidence, ...(stageStatus === 'ERROR' ? { error: stageError } : {}) }) }, approval: null })
      writeFileSync(join(evidenceDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
    } catch (error) { console.error(`evidence retention failed: ${error instanceof Error ? error.message : String(error)}`); stageStatus = 'ERROR'; stageError = 'evidence retention failed'; exitCode = 2 }
  }
  if (typeof process.env.DSH_UPGRADE_STAGE_RESULT === 'string' && process.env.DSH_UPGRADE_STAGE_RESULT.length > 0) {
    const source = process.env.DSH_UPGRADE_FIXTURE === '1' ? 'fixture' : 'unknown'
    try {
      writeStageResult(process.env.DSH_UPGRADE_STAGE_RESULT, { status: stageStatus, source, ...(typeof stageVersion === 'string' ? { candidateVersion: stageVersion } : {}), changedDefinitions: stageChanged, reviewItems: stageStatus === 'PASS_WITH_REVIEW' ? stageReview : [], evidence: stageEvidence, ...(stageStatus === 'PASS_WITH_REVIEW' ? { exitCode: 0 } : {}), ...(stageStatus === 'ERROR' ? { error: stageError, exitCode: 2 } : {}) })
    } catch { /* protocol write failure leaves parent with missing/corrupt ERROR */ }
  }
  if (ownWorkdir !== undefined) rmSync(ownWorkdir, { recursive: true, force: true })
}
if (exitCode !== 0 || process.exitCode === undefined) process.exitCode = exitCode
