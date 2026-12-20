/** U2b protocol adoption evidence: manifest binding, validation and isolated staged preparation. */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { ANCHOR_ALGORITHM, REQUIRED_ANCHOR_DIRECTORIES, checkCodexAnchor, digestDirectory, readCodexAnchor } from './codex-anchor.mjs'
import { assembleUpgradeResult } from './upgrade-result.mjs'
import ts from 'typescript'

const TREE_FILES = Object.freeze({ 'probe/codex-schema': 'codex-schema', 'probe/app-server-ts': 'app-server-ts' })
const SCHEMA_KEY_FILES = Object.freeze([
  'codex_app_server_protocol.schemas.json',
  'codex_app_server_protocol.v2.schemas.json',
  'ClientRequest.json',
  'ServerRequest.json',
  'ServerNotification.json',
  'JSONRPCError.json',
  'v1/InitializeResponse.json',
  'CommandExecutionRequestApprovalResponse.json',
  'FileChangeRequestApprovalResponse.json',
  'ToolRequestUserInputResponse.json',
  'McpServerElicitationRequestResponse.json',
  'PermissionsRequestApprovalResponse.json',
  'DynamicToolCallResponse.json',
  'ChatgptAuthTokensRefreshResponse.json',
  'AttestationGenerateResponse.json',
  'ApplyPatchApprovalResponse.json',
  'ExecCommandApprovalResponse.json',
])
const TS_KEY_FILES = Object.freeze(['ClientRequest.ts', 'ServerRequest.ts', 'ServerNotification.ts', 'InitializeResponse.ts'])
export class AdoptionError extends Error {}
export class AdoptionInterrupted extends Error {}
const digestOfText = text => createHash('sha256').update(text).digest('hex')
const manifestIdentity = (candidateSha, trees) => ({ bound: true, candidateSha, artifactDigest: digestOfText(JSON.stringify(canonical(trees))) })
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value
const approvalText = a => (typeof a === 'string' && a.trim().length > 0) || (Array.isArray(a) && a.length > 0 && a.every(x => typeof x === 'string' && x.trim().length > 0))

export function assertRegularTree(root, dir) {
  const base = join(root, dir)
  const walk = absolute => {
    for (const name of readdirSync(absolute)) { const p = join(absolute, name); const st = lstatSync(p); if (st.isSymbolicLink()) throw new AdoptionError(`artifact tree contains symlink: ${relative(root, p)}`); if (st.isDirectory()) walk(p); else if (!st.isFile()) throw new AdoptionError(`artifact tree contains non-regular file: ${relative(root, p)}`) }
  }
  if (!existsSync(base)) throw new AdoptionError(`artifact tree missing: ${dir}`)
  const rootStat = lstatSync(base); if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new AdoptionError(`artifact tree root must be a real directory: ${dir}`)
  walk(base)
}
export function artifactTreeProblems(root, layout = 'artifacts') {
  const problems = []
  for (const [treePath, dirName] of Object.entries(TREE_FILES)) {
    const relativeDir = layout === 'staged' ? treePath : dirName
    try { assertRegularTree(root, relativeDir) } catch (error) { problems.push(`${treePath}: ${error.message}`); continue }
    const base = join(root, relativeDir)
    const files = []
    const walk = absolute => {
      for (const name of readdirSync(absolute)) {
        const path = join(absolute, name)
        if (lstatSync(path).isDirectory()) walk(path)
        else if (lstatSync(path).isFile()) files.push({ absolute: path, relative: relative(root, path).replaceAll('\\', '/') })
      }
    }
    walk(base)
    if (files.length === 0) { problems.push(`${treePath}: empty artifact tree`); continue }
    const expectedExtension = treePath === 'probe/codex-schema' ? '.json' : '.ts'
    const wrongType = files.filter(file => !file.relative.endsWith(expectedExtension)).map(file => file.relative)
    if (wrongType.length > 0) problems.push(`${treePath}: unexpected artifact type(s): ${wrongType.slice(0, 8).join(', ')}`)
    const keys = treePath === 'probe/codex-schema' ? SCHEMA_KEY_FILES : TS_KEY_FILES
    for (const key of keys) {
      const file = join(base, key)
      if (!existsSync(file)) { problems.push(`${treePath}: missing key entry ${key}`); continue }
      let size
      try { size = statSync(file).size } catch (error) { problems.push(`${treePath}: unreadable key entry ${key}`); continue }
      if (size <= 0) { problems.push(`${treePath}: empty key entry ${key}`); continue }
      try {
        if (expectedExtension === '.json') {
          const parsed = JSON.parse(readFileSync(file, 'utf8'))
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length === 0) problems.push(`${treePath}: key entry ${key} is not a non-empty JSON object`)
          else if (key.startsWith('codex_app_server_protocol.') && (parsed.definitions === null || typeof parsed.definitions !== 'object' || Array.isArray(parsed.definitions))) problems.push(`${treePath}: key entry ${key} lacks a definitions object`)
        } else if (readFileSync(file, 'utf8').trim().length === 0) problems.push(`${treePath}: key entry ${key} is empty`)
      } catch (error) { problems.push(`${treePath}: key entry ${key} is not readable (${error instanceof Error ? error.message : String(error)})`) }
    }
    if (expectedExtension === '.ts') {
      for (const file of files) {
        const display = `${treePath}/${relative(base, file.absolute).replaceAll('\\', '/')}`
        let text
        try { text = readFileSync(file.absolute, 'utf8') } catch (error) { problems.push(`${display}: not readable (${error instanceof Error ? error.message : String(error)})`); continue }
        let diagnostics
        try {
          const result = ts.transpileModule(text, { fileName: file.absolute, reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext, isolatedModules: true, noEmit: true } })
          diagnostics = (result.diagnostics ?? []).filter(d => d.category === ts.DiagnosticCategory.Error)
        } catch (error) { problems.push(`${display}: TypeScript syntax check failed (${error instanceof Error ? error.message : String(error)})`); continue }
        for (const d of diagnostics) {
          let location = '1:1'
          if (d.file !== undefined && d.start !== undefined) { const pos = ts.getLineAndCharacterOfPosition(d.file, d.start); location = `${pos.line + 1}:${pos.character + 1}` }
          const message = ts.flattenDiagnosticMessageText(d.messageText, ' ')
          problems.push(`${display}:${location} TS${d.code} ${message}`)
        }
      }
    }
  }
  return problems
}
export function digestArtifacts(root) {
  const trees = {}
  for (const [relativePath, dir] of Object.entries(TREE_FILES)) { assertRegularTree(root, dir); trees[relativePath] = { path: relativePath, ...digestDirectory(root, dir), algorithm: ANCHOR_ALGORITHM } }
  return trees
}
export function candidateFingerprint(manifest) {
  const core = { schemaVersion: manifest.schemaVersion, baselineSha: manifest.baselineSha, candidateSha: manifest.candidateSha, candidateBinary: manifest.candidateBinary, generationArgs: manifest.generationArgs, trees: manifest.trees, baselineAnchor: manifest.baselineAnchor, candidateAnchor: manifest.candidateAnchor, stages: manifest.stages, requiredStages: manifest.requiredStages, reviewResolutions: manifest.reviewResolutions }
  return digestOfText(JSON.stringify(canonical(core)))
}
export function createAdoptionManifest({ artifactsRoot, baselineRoot, baselineSha, candidateSha, binary, generationArgs, stages, reviewResolutions = [], approval, candidateAnchor, requiredStages = ['L0', 'L1', 'L2'] }) {
  if (!existsSync(artifactsRoot)) throw new AdoptionError('artifactsRoot does not exist')
  for (const sha of [baselineSha, candidateSha]) if (sha !== null && !/^[0-9a-f]{40}$/i.test(sha)) throw new AdoptionError('baselineSha/candidateSha must be full 40-hex identities or null when unknown')
  if (typeof binary?.realpath !== 'string' || typeof binary?.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(binary.version) || !['real', 'fixture', 'unknown'].includes(binary.source)) throw new AdoptionError('candidateBinary requires realpath, exact version and source')
  const trees = digestArtifacts(artifactsRoot)
  const oldAnchor = readCodexAnchor(baselineRoot)
  const baselineAnchor = { codexVersion: oldAnchor.codexVersion, algorithm: oldAnchor.algorithm, directories: oldAnchor.directories }
  const candidate = candidateAnchor ?? { codexVersion: binary.version, algorithm: ANCHOR_ALGORITHM, directories: Object.fromEntries(Object.entries(trees).map(([k, v]) => [k, { files: v.files, sha256: v.sha256 }])) }
  const required = [...new Set(['L0', 'L1', 'L2', ...requiredStages])]
  const assembled = assembleUpgradeResult({ stages, requiredStages: required, reviewResolutions, identity: manifestIdentity(candidateSha, trees) })
  const manifest = { schemaVersion: 1, baselineSha, candidateSha, candidateBinary: binary, generationArgs, trees, baselineAnchor, candidateAnchor: candidate, stages: assembled.stages, requiredStages: required, reviewResolutions, approval, adoptionEligible: false, hostIdentity: 'unknown', package: 'NOT_RUN' }
  manifest.approvalBinding = candidateFingerprint(manifest)
  manifest.adoptionEligible = computeAdoptionEligibility(manifest).eligible
  return manifest
}
export function validateGenerationArgs(args, candidateRealpath) {
  if (!Array.isArray(args) || args.length !== 2) return false
  if (!args.every(a => a && typeof a.command === 'string' && a.command === candidateRealpath && Array.isArray(a.args) && a.args.every(x => typeof x === 'string'))) return false
  const outOk = value => typeof value === 'string' && value.trim().length > 0 && !value.startsWith('-')
  const isJson = a => a.args.length === 5 && a.args[0] === 'app-server' && a.args[1] === 'generate-json-schema' && a.args[2] === '--experimental' && a.args[3] === '--out' && outOk(a.args[4])
  const isTs = a => a.args.length === 4 && a.args[0] === 'app-server' && a.args[1] === 'generate-ts' && a.args[2] === '--out' && outOk(a.args[3])
  const json = args.filter(isJson), ts = args.filter(isTs)
  return json.length === 1 && ts.length === 1
}
export function computeAdoptionEligibility(manifest) {
  const reasons = []
  const combined = assembleUpgradeResult({ stages: manifest.stages, requiredStages: manifest.requiredStages, reviewResolutions: manifest.reviewResolutions, identity: manifestIdentity(manifest.candidateSha, manifest.trees ?? {}) })
  if (!combined.promotionReady) reasons.push('stages-not-promotion-ready')
  for (const stageName of combined.invalidStages ?? []) {
    for (const problem of combined.stageProblems?.[stageName] ?? []) reasons.push(`stage-${problem}:${stageName}`)
  }
  if (manifest.candidateBinary?.source !== 'real') reasons.push('candidate-source-not-real')
  if (typeof manifest.candidateBinary?.realpath !== 'string' || manifest.candidateBinary.realpath === 'unknown' || !manifest.candidateBinary.realpath.startsWith('/')) reasons.push('candidate-binary-path-unknown')
  if (!/^[0-9a-f]{40}$/i.test(manifest.baselineSha ?? '') || !/^[0-9a-f]{40}$/i.test(manifest.candidateSha ?? '')) reasons.push('identity-sha-missing')
  if (!validateGenerationArgs(manifest.generationArgs, manifest.candidateBinary?.realpath)) reasons.push('generation-args-missing-or-invalid')
  const versionBoundStageNames = new Set(['L0', 'L1', 'L2', ...(manifest.requiredStages ?? [])])
  for (const stageName of versionBoundStageNames) {
    const st = manifest.stages?.[stageName]
    if (st === undefined || st.status === 'NOT_RUN') { if (!reasons.includes('required-stage-not-run')) reasons.push('required-stage-not-run'); continue }
    if (st.candidateVersion !== manifest.candidateBinary?.version) reasons.push(`stage-version-mismatch:${stageName}`)
  }
  for (const [stageName, st] of Object.entries(combined.stages ?? {})) {
    if (!versionBoundStageNames.has(stageName) && ['PASS', 'PASS_WITH_REVIEW'].includes(st.status) && st.candidateVersion !== manifest.candidateBinary?.version) reasons.push(`stage-version-mismatch:${stageName}`)
  }
  const fingerprint = candidateFingerprint(manifest)
  if (manifest.approvalBinding !== fingerprint) reasons.push('approval-binding-mismatch')
  const approval = manifest.approval
  if (approval === null || typeof approval !== 'object' || typeof approval.approver !== 'string' || approval.approver.trim().length === 0 || approval.decision !== 'approve' || typeof approval.reason !== 'string' || approval.reason.trim().length === 0 || !approvalText(approval.evidence) || approval.fingerprint !== fingerprint || approval.baselineSha !== manifest.baselineSha || approval.candidateSha !== manifest.candidateSha) reasons.push('approval-missing-or-mismatched')
  // Candidate anchor must be exactly the digest of the manifest trees; mismatch is refused rather than recomputed.
  for (const [treePath, tree] of Object.entries(TREE_FILES)) {
    const expected = manifest.trees?.[treePath]; const anchor = manifest.candidateAnchor?.directories?.[treePath]
    if (expected === undefined || !Number.isInteger(expected.files) || expected.files <= 0) reasons.push(`artifact-tree-empty:${treePath}`)
    if (expected === undefined || anchor === undefined || expected.files !== anchor.files || expected.sha256 !== anchor.sha256 || expected.algorithm !== ANCHOR_ALGORITHM) reasons.push(`anchor-tree-mismatch:${treePath}`)
  }
  if (manifest.candidateAnchor?.algorithm !== ANCHOR_ALGORITHM || manifest.candidateAnchor?.codexVersion !== manifest.candidateBinary?.version) reasons.push('candidate-anchor-metadata-mismatch')
  if (manifest.baselineAnchor?.algorithm !== ANCHOR_ALGORITHM) reasons.push('baseline-anchor-invalid')
  return { eligible: reasons.length === 0, reasons, fingerprint, combined }
}
function verifyArtifactsAgainstManifest(manifest, artifactsRoot) {
  for (const [treePath, dir] of Object.entries(TREE_FILES)) {
    const expected = manifest.trees?.[treePath]; if (expected === undefined) throw new AdoptionError(`manifest tree missing ${treePath}`)
    assertRegularTree(artifactsRoot, dir); const actual = digestDirectory(artifactsRoot, dir)
    if (actual.files !== expected.files || actual.sha256 !== expected.sha256) throw new AdoptionError(`artifact tree digest mismatch ${treePath}`)
    if (manifest.candidateAnchor?.directories?.[treePath]?.files !== actual.files || manifest.candidateAnchor?.directories?.[treePath]?.sha256 !== actual.sha256) throw new AdoptionError(`candidate anchor digest mismatch ${treePath}`)
  }
}
/** Prepare reviewed trees + candidate anchor in an isolated staging copy; never touches target/repository. */
export function prepareStagedAdoption({ manifest, artifactsRoot, interruptAfter } = {}) {
  const eligibility = computeAdoptionEligibility(manifest)
  if (!eligibility.eligible) throw new AdoptionError(`adoption not eligible: ${eligibility.reasons.join(', ')}`)
  const sourceProblems = artifactTreeProblems(artifactsRoot, 'artifacts')
  if (sourceProblems.length > 0) throw new AdoptionError(`artifact tree incomplete: ${sourceProblems.join('; ')}`)
  verifyArtifactsAgainstManifest(manifest, artifactsRoot)
  const stagingDir = mkdtempSync(join(tmpdir(), 'protocol-adoption-stage-'))
  try {
    mkdirSync(join(stagingDir, 'probe'), { recursive: true })
    // First tree
    cpSync(join(artifactsRoot, 'codex-schema'), join(stagingDir, 'probe/codex-schema'), { recursive: true }); assertRegularTree(stagingDir, 'probe/codex-schema'); let check = digestDirectory(stagingDir, 'probe/codex-schema'); if (check.files !== manifest.trees['probe/codex-schema'].files || check.sha256 !== manifest.trees['probe/codex-schema'].sha256) throw new AdoptionError('staged codex-schema digest mismatch')
    if (interruptAfter === 'first-tree') throw new AdoptionInterrupted('injected interruption after first tree; staging discarded, target untouched')
    // Second tree
    cpSync(join(artifactsRoot, 'app-server-ts'), join(stagingDir, 'probe/app-server-ts'), { recursive: true }); assertRegularTree(stagingDir, 'probe/app-server-ts'); check = digestDirectory(stagingDir, 'probe/app-server-ts'); if (check.files !== manifest.trees['probe/app-server-ts'].files || check.sha256 !== manifest.trees['probe/app-server-ts'].sha256) throw new AdoptionError('staged app-server-ts digest mismatch')
    if (interruptAfter === 'before-anchor') throw new AdoptionInterrupted('injected interruption before anchor; staging discarded, target untouched')
    const stagedProblems = artifactTreeProblems(stagingDir, 'staged')
    if (stagedProblems.length > 0) throw new AdoptionError(`staged artifact tree incomplete: ${stagedProblems.join('; ')}`)
    const anchor = manifest.candidateAnchor
    writeFileSync(join(stagingDir, 'probe/codex-schema.anchor.json'), JSON.stringify(anchor, null, 2) + '\n')
    const anchorProblems = checkCodexAnchor(stagingDir, anchor); if (anchorProblems.length > 0) throw new AdoptionError(`staged anchor verification failed: ${anchorProblems.join('; ')}`)
    return { status: 'STAGED', stagingDir, fingerprint: eligibility.fingerprint, trees: manifest.trees, candidateAnchor: anchor, targetModified: false }
  } catch (error) { rmSync(stagingDir, { recursive: true, force: true }); throw error }
}
export { TREE_FILES }
