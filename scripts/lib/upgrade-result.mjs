/** Structured stage results for upgrade audit/handshake/apply gates (U2a). */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

export const STAGE_STATUSES = Object.freeze(['PASS', 'PASS_WITH_REVIEW', 'FAIL', 'ERROR', 'NOT_RUN'])
export const STAGE_SOURCES = Object.freeze(['real', 'fixture', 'unknown'])
export class UpgradeResultError extends Error {}

export function makeStage({ status, source = 'unknown', changedDefinitions = [], reviewItems = [], evidence = [], exitCode, error } = {}) {
  if (!STAGE_STATUSES.includes(status)) throw new UpgradeResultError(`invalid stage status: ${String(status)}`)
  if (!STAGE_SOURCES.includes(source)) throw new UpgradeResultError(`invalid stage source: ${String(source)}`)
  if (!Array.isArray(changedDefinitions) || !Array.isArray(reviewItems) || !Array.isArray(evidence)) throw new UpgradeResultError('stage list fields must be arrays')
  return { status, source, changedDefinitions: [...changedDefinitions], reviewItems: [...reviewItems], evidence: [...evidence], ...(typeof arguments[0]?.candidateVersion === 'string' ? { candidateVersion: arguments[0].candidateVersion } : {}), ...(exitCode === undefined ? {} : { exitCode }), ...(error === undefined ? {} : { error: String(error) }) }
}

/** Assemble L0..L3, preserving earlier review/failure evidence; unexecuted later stages are NOT_RUN. */
export function assembleUpgradeResult({ stages = {}, requiredStages = ['L0', 'L1', 'L2'], identity = {}, reviewResolutions = [] } = {}) {
  const normalized = {}
  for (const name of ['L0', 'L1', 'L2', 'L3']) normalized[name] = makeStage(stages[name] ?? { status: 'NOT_RUN', source: 'unknown' })
  const allReviewItems = []
  for (const [stageName, stage] of Object.entries(normalized)) {
    for (const item of stage.reviewItems) allReviewItems.push({ stage: stageName, item })
  }
  const hasEvidence = e => (typeof e === 'string' && e.trim().length > 0) || (Array.isArray(e) && e.length > 0 && e.every(x => typeof x === 'string' && x.trim().length > 0))
  const resolvedItems = new Set(reviewResolutions
    .filter(r => r !== null && typeof r === 'object' && typeof r.stage === 'string' && typeof r.item === 'string' && typeof r.approvedBy === 'string' && r.approvedBy.trim().length > 0 && typeof r.reason === 'string' && r.reason.trim().length > 0 && hasEvidence(r.evidence))
    .map(r => `${r.stage}\u0000${r.item}`))
  // All declared review items (and every stage carrying PASS_WITH_REVIEW) need explicit stage+item evidence-bound resolution.
  const unresolvedReviewItems = allReviewItems.filter(entry => !resolvedItems.has(`${entry.stage}\u0000${entry.item}`))
  const missingReviewItemStages = []
  const invalidReviewItems = []
  for (const [stageName, stage] of Object.entries(normalized)) {
    if (stage.status !== 'PASS_WITH_REVIEW') continue
    if (stage.reviewItems.length === 0 || stage.reviewItems.some(item => typeof item !== 'string' || item.trim().length === 0)) { missingReviewItemStages.push(stageName); continue }
    if (!stage.reviewItems.every(item => resolvedItems.has(`${stageName}\u0000${item}`))) invalidReviewItems.push(stageName)
  }
  // Every PASS_WITH_REVIEW stage independently needs a non-empty valid item list, all explicitly resolved with evidence.
  const stageReviewsResolved = missingReviewItemStages.length === 0 && invalidReviewItems.length === 0
  const reviewsResolved = stageReviewsResolved && unresolvedReviewItems.length === 0
  const reviewRequired = !reviewsResolved
  const failures = Object.entries(normalized).filter(([, s]) => s.status === 'FAIL').map(([name]) => name)
  const errors = Object.entries(normalized).filter(([, s]) => s.status === 'ERROR').map(([name]) => name)
  const required = [...new Set(['L0', 'L1', 'L2', ...requiredStages])]
  const missingRequired = required.filter(name => normalized[name] === undefined || !['PASS', 'PASS_WITH_REVIEW'].includes(normalized[name].status))
  const allRequiredPass = missingRequired.length === 0
  const requiredReal = required.every(name => normalized[name]?.source === 'real')
  const identityBound = identity?.bound === true && typeof identity?.candidateSha === 'string' && /^[0-9a-f]{40}$/i.test(identity.candidateSha)
    && typeof identity?.artifactDigest === 'string' && /^[0-9a-f]{64}$/i.test(identity.artifactDigest)
  const promotionReady = allRequiredPass && requiredReal && reviewsResolved && !reviewRequired && identityBound && failures.length === 0 && errors.length === 0
  return {
    schemaVersion: 1, stages: normalized, requiredStages: required, reviewRequired,
    unresolvedReviewItems, missingReviewItemStages, invalidReviewItems, reviewResolutions: [...reviewResolutions], failures, errors, missingRequired,
    checksPassed: failures.length === 0 && errors.length === 0,
    promotionReady: promotionReady === true, identityBound,
  }
}

export function exitCodeForResult(result) {
  if (result?.stages && Object.values(result.stages).some(s => s.status === 'ERROR')) return 2
  if (result?.stages && Object.values(result.stages).some(s => s.status === 'FAIL')) return 1
  if (result?.checksPassed === false) return 1
  return 0
}

export function formatUpgradeSummary(result) {
  const line1 = ['L0', 'L1', 'L2', 'L3'].map(name => {
    const stage = result.stages[name]
    return `${name}=${stage.status}${stage.status !== 'NOT_RUN' && stage.source !== 'unknown' ? `(${stage.source})` : ''}`
  }).join(' ')
  const line2 = `reviewRequired=${result.reviewRequired} promotionReady=${result.promotionReady}`
  let final
  if (result.errors.length > 0) final = 'UPGRADE CHECK ERROR'
  else if (result.failures.length > 0) final = 'UPGRADE CHECK FAIL'
  else if (result.reviewRequired) final = 'UPGRADE CHECK REVIEW'
  else if (!result.promotionReady) final = 'CHECKS PASSED — PROMOTION NOT READY'
  else final = 'UPGRADE CHECK PASS'
  return `${line1}\n${line2}\n${final}`
}

/** Child-to-parent protocol via an explicit temporary JSON file (never scrape human logs). */
export function writeStageResult(file, stage) {
  if (typeof file !== 'string' || file.length === 0) throw new UpgradeResultError('stage result file path is required')
  const normalized = makeStage(stage)
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, ...normalized }, null, 2) + '\n')
}
export function readStageResult(file) {
  if (typeof file !== 'string' || !existsSync(file)) throw new UpgradeResultError(`missing stage result file: ${String(file)}`)
  let raw
  try { raw = JSON.parse(readFileSync(file, 'utf8')) } catch (error) { throw new UpgradeResultError(`corrupt stage result file: ${error.message}`) }
  if (raw?.schemaVersion !== 1) throw new UpgradeResultError('invalid stage result schemaVersion')
  return makeStage(raw)
}
