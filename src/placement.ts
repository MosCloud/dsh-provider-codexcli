/**
 * Persisted placement state and strict validation for v0.1.1.
 *
 * This module is deliberately data-only. The storage coordinator owns writes,
 * revisions and load/recovery policy; the Step 3B placement runner owns RPCs.
 * Keeping the shape here lets both validate the same immutable contract.
 *
 * @module dsh-provider-codexcli/placement
 */

export const PLACEMENT_VERSION = 1

export interface PlacementScope {
  sectionName: string
  historyName: string
  sectionId: string
  historySectionId: string | null
}

export interface PlacementTarget {
  generation: number
  threadId: string
  lastTurnId: string
}

export interface PlacementCurrent {
  generation: number
  threadId: string
  lastTurnId: string
  sectionId: string
}

export type PromotionSource =
  | { kind: 'history'; sectionId: string }
  | { kind: 'unfiled' }

export interface PendingPromotion {
  generation: number
  threadId: string
  sectionId: string
  source: PromotionSource
}

export interface PendingRetirement {
  threadId: string
  retiredGeneration: number
  expectedTurnId: string
  expectedStatus: 'completed'
  sectionId: string
  historySectionId: string
}

export type PlacementIssueReason =
  | 'scope_changed'
  | 'display_disabled'
  | 'section_unavailable'
  | 'section_ambiguous'
  | 'section_create_uncertain'
  | 'promotion_uncertain'
  | 'promotion_failed'
  | 'promotion_superseded'
  | 'retirement_ineligible'
  | 'retirement_uncertain'
  | 'retirement_superseded'
  | 'old_not_in_current_section'
  | 'old_already_retired'
  | 'old_not_managed'
  | 'target_not_confirmed'
  | 'target_not_current'
  | 'persist_outcome_unknown'
  | 'clean_evidence_missing'
  | 'mutation_interrupted'
  | 'binding_expired'
  | 'binding_missing'
  | 'binding_unusable'
  | 'store_recovery'

const ISSUE_REASONS: ReadonlySet<string> = new Set([
  'scope_changed', 'display_disabled', 'section_unavailable', 'section_ambiguous',
  'section_create_uncertain', 'promotion_uncertain', 'promotion_failed', 'promotion_superseded',
  'retirement_ineligible', 'retirement_uncertain', 'retirement_superseded',
  'old_not_in_current_section', 'old_already_retired', 'old_not_managed',
  'target_not_confirmed', 'target_not_current', 'persist_outcome_unknown',
  'clean_evidence_missing', 'mutation_interrupted', 'binding_expired', 'binding_missing',
  'binding_unusable', 'store_recovery',
])

export interface PlacementIssue {
  threadId?: string
  generation?: number
  reason: PlacementIssueReason
  at: number
}

export type SuspendedReason = 'scope_changed' | 'display_disabled' | 'persist_outcome_unknown' | 'mutation_interrupted'

export interface PlacementSession {
  generation: number
  revision: number
  status: 'active' | 'suspended'
  suspendedReason?: SuspendedReason
  scope: PlacementScope
  target: PlacementTarget
  confirmedCurrent: PlacementCurrent | null
  pendingPromotion: PendingPromotion | null
  pendingRetirements: PendingRetirement[]
  unresolved: PlacementIssue[]
}

export type InactiveReason = 'binding_expired' | 'binding_missing' | 'binding_unusable'

export interface InactivePlacement {
  archiveId: string
  sessionId: string
  generation: number
  scope: PlacementScope
  reason: InactiveReason
  preserved: {
    pendingPromotion: PendingPromotion | null
    pendingRetirements: PendingRetirement[]
  }
  issues: PlacementIssue[]
  archivedAt: number
}

export type InFlightPlacementOperation =
  | {
      token: string
      kind: 'move'
      purpose: 'stage' | 'promote' | 'retire'
      sessionId?: string
      generation?: number
      threadId: string
      sourceSectionId: string | null
      targetSectionId: string
      startedAt: number
    }
  | {
      token: string
      kind: 'create'
      sectionName: string
      startedAt: number
    }

export interface PersistedPlacement {
  version: 1
  revision: number
  sessions: Record<string, PlacementSession>
  inactive: Record<string, InactivePlacement>
  inFlight: InFlightPlacementOperation[]
}

export function emptyPlacement(revision = 0): PersistedPlacement {
  return { version: PLACEMENT_VERSION, revision, sessions: {}, inactive: {}, inFlight: [] }
}

type UnknownRecord = Record<string, unknown>

function isRecord(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasOnlyKeys(value: UnknownRecord, allowed: readonly string[]): boolean {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) return false
  return true
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isScope(value: unknown): value is PlacementScope {
  if (!isRecord(value) || !hasOnlyKeys(value, ['sectionName', 'historyName', 'sectionId', 'historySectionId'])) return false
  return isNonEmptyString(value.sectionName)
    && isNonEmptyString(value.historyName)
    && isNonEmptyString(value.sectionId)
    && (value.historySectionId === null || isNonEmptyString(value.historySectionId))
}

function isTarget(value: unknown): value is PlacementTarget {
  if (!isRecord(value) || !hasOnlyKeys(value, ['generation', 'threadId', 'lastTurnId'])) return false
  return isPositiveInt(value.generation) && isNonEmptyString(value.threadId) && isNonEmptyString(value.lastTurnId)
}

function isCurrent(value: unknown, target: PlacementTarget, scope: PlacementScope): value is PlacementCurrent {
  if (!isRecord(value) || !hasOnlyKeys(value, ['generation', 'threadId', 'lastTurnId', 'sectionId'])) return false
  return isPositiveInt(value.generation)
    && value.generation <= target.generation
    && isNonEmptyString(value.threadId)
    && isNonEmptyString(value.lastTurnId)
    && value.sectionId === scope.sectionId
}

function isSource(value: unknown, scope: PlacementScope): value is PromotionSource {
  if (!isRecord(value)) return false
  if (value.kind === 'unfiled') return hasOnlyKeys(value, ['kind'])
  return value.kind === 'history'
    && hasOnlyKeys(value, ['kind', 'sectionId'])
    && scope.historySectionId !== null
    && value.sectionId === scope.historySectionId
}

function isPendingPromotion(value: unknown, target: PlacementTarget, scope: PlacementScope): value is PendingPromotion {
  if (!isRecord(value) || !hasOnlyKeys(value, ['generation', 'threadId', 'sectionId', 'source'])) return false
  return value.generation === target.generation
    && value.threadId === target.threadId
    && value.sectionId === scope.sectionId
    && isSource(value.source, scope)
}

function isPendingRetirement(value: unknown, scope: PlacementScope): value is PendingRetirement {
  if (!isRecord(value) || !hasOnlyKeys(value,
    ['threadId', 'retiredGeneration', 'expectedTurnId', 'expectedStatus', 'sectionId', 'historySectionId'])) return false
  return isNonEmptyString(value.threadId)
    && isPositiveInt(value.retiredGeneration)
    && isNonEmptyString(value.expectedTurnId)
    && value.expectedStatus === 'completed'
    && value.sectionId === scope.sectionId
    && scope.historySectionId !== null
    && value.historySectionId === scope.historySectionId
}

function isIssue(value: unknown): value is PlacementIssue {
  if (!isRecord(value) || !hasOnlyKeys(value, ['threadId', 'generation', 'reason', 'at'])) return false
  return (value.threadId === undefined || isNonEmptyString(value.threadId))
    && (value.generation === undefined || isPositiveInt(value.generation))
    && typeof value.reason === 'string' && ISSUE_REASONS.has(value.reason)
    && isTimestamp(value.at)
}

function isPendingRetirementArray(value: unknown, scope: PlacementScope): value is PendingRetirement[] {
  if (!Array.isArray(value)) return false
  const seen = new Set<string>()
  for (const entry of value) {
    if (!isPendingRetirement(entry, scope) || seen.has(entry.threadId)) return false
    seen.add(entry.threadId)
  }
  return true
}

function isIssueArray(value: unknown): value is PlacementIssue[] {
  return Array.isArray(value) && value.every(isIssue)
}

/** Validate one session placement, including its target/scope invariants. */
export function isPlacementSession(value: unknown): value is PlacementSession {
  if (!isRecord(value) || !hasOnlyKeys(value, [
    'generation', 'revision', 'status', 'suspendedReason', 'scope', 'target',
    'confirmedCurrent', 'pendingPromotion', 'pendingRetirements', 'unresolved',
  ])) return false
  if (!isPositiveInt(value.generation) || !isPositiveInt(value.revision)) return false
  if (value.status !== 'active' && value.status !== 'suspended') return false
  const suspendedReason = value.suspendedReason
  if (value.status === 'suspended') {
    if (suspendedReason !== 'scope_changed' && suspendedReason !== 'display_disabled'
      && suspendedReason !== 'persist_outcome_unknown' && suspendedReason !== 'mutation_interrupted') return false
  } else if (suspendedReason !== undefined) return false
  if (!isScope(value.scope)) return false
  const scope = value.scope
  if (!isTarget(value.target)) return false
  const target = value.target
  if (target.generation !== value.generation) return false
  if (value.status === 'suspended'
    && (value.pendingPromotion !== null
      || !Array.isArray(value.pendingRetirements) || value.pendingRetirements.length !== 0)) return false
  if (!Array.isArray(value.pendingRetirements) || !isPendingRetirementArray(value.pendingRetirements, scope)) return false
  if (value.confirmedCurrent !== null) {
    if (!isCurrent(value.confirmedCurrent, target, scope)) return false
    if (value.confirmedCurrent.generation === target.generation
      && (value.confirmedCurrent.threadId !== target.threadId
        || value.confirmedCurrent.lastTurnId !== target.lastTurnId)) return false
  }
  if (value.pendingPromotion !== null
    && !isPendingPromotion(value.pendingPromotion, target, scope)) return false
  for (const retirement of value.pendingRetirements) {
    if (retirement.threadId === target.threadId) return false
    if (retirement.retiredGeneration >= target.generation) return false
  }
  if (!isIssueArray(value.unresolved)) return false
  return true
}

function isInactivePlacement(value: unknown): value is InactivePlacement {
  if (!isRecord(value) || !hasOnlyKeys(value, [
    'archiveId', 'sessionId', 'generation', 'scope', 'reason', 'preserved', 'issues', 'archivedAt',
  ])) return false
  if (!isNonEmptyString(value.archiveId) || !isNonEmptyString(value.sessionId)
    || !isPositiveInt(value.generation) || !isTimestamp(value.archivedAt)) return false
  if (!isScope(value.scope)) return false
  if (value.reason !== 'binding_expired' && value.reason !== 'binding_missing'
    && value.reason !== 'binding_unusable') return false
  if (!isRecord(value.preserved) || !hasOnlyKeys(value.preserved, ['pendingPromotion', 'pendingRetirements'])) return false
  const preserved = value.preserved
  if (!Object.hasOwn(preserved, 'pendingPromotion') || !Object.hasOwn(preserved, 'pendingRetirements')) return false
  if (preserved.pendingPromotion !== null) {
    // Validate against a synthetic target; generation/thread/section/source still must be self-consistent.
    if (!isRecord(preserved.pendingPromotion) || !hasOnlyKeys(preserved.pendingPromotion,
      ['generation', 'threadId', 'sectionId', 'source'])) return false
    const p = preserved.pendingPromotion
    if (!isPositiveInt(p.generation) || !isNonEmptyString(p.threadId) || !isNonEmptyString(p.sectionId)
      || p.sectionId !== value.scope.sectionId || !isSource(p.source, value.scope)) return false
  }
  if (!isPendingRetirementArray(preserved.pendingRetirements, value.scope)) return false
  if (!isIssueArray(value.issues)) return false
  return true
}

export function isInFlightPlacementOperation(value: unknown): value is InFlightPlacementOperation {
  if (!isRecord(value) || !isNonEmptyString(value.token) || !isTimestamp(value.startedAt)) return false
  if (value.kind === 'move') {
    if (!hasOnlyKeys(value, [
      'token', 'kind', 'purpose', 'sessionId', 'generation', 'threadId',
      'sourceSectionId', 'targetSectionId', 'startedAt',
    ])) return false
    const purpose = value.purpose
    return (purpose === 'stage' || purpose === 'promote' || purpose === 'retire')
      && (value.sessionId === undefined || isNonEmptyString(value.sessionId))
      && (value.generation === undefined || isPositiveInt(value.generation))
      && isNonEmptyString(value.threadId)
      && (value.sourceSectionId === null || isNonEmptyString(value.sourceSectionId))
      && isNonEmptyString(value.targetSectionId)
  }
  if (value.kind === 'create') {
    return hasOnlyKeys(value, ['token', 'kind', 'sectionName', 'startedAt'])
      && isNonEmptyString(value.sectionName)
  }
  return false
}

/** Structural validation for the `placement` subtree. */
export function isPersistedPlacement(value: unknown): value is PersistedPlacement {
  if (!isRecord(value) || !hasOnlyKeys(value, ['version', 'revision', 'sessions', 'inactive', 'inFlight'])) return false
  if (value.version !== PLACEMENT_VERSION || !isNonNegativeInt(value.revision)) return false
  if (!isRecord(value.sessions) || !isRecord(value.inactive) || !Array.isArray(value.inFlight)) return false
  for (const [sessionId, session] of Object.entries(value.sessions)) {
    if (!isNonEmptyString(sessionId) || !isPlacementSession(session)) return false
  }
  for (const [archiveId, inactive] of Object.entries(value.inactive)) {
    if (!isNonEmptyString(archiveId) || !isInactivePlacement(inactive) || inactive.archiveId !== archiveId) return false
  }
  const tokens = new Set<string>()
  const movingThreads = new Set<string>()
  const creatingSections = new Set<string>()
  for (const operation of value.inFlight) {
    if (!isInFlightPlacementOperation(operation) || tokens.has(operation.token)) return false
    tokens.add(operation.token)
    if (operation.kind === 'move') {
      if (movingThreads.has(operation.threadId)) return false
      movingThreads.add(operation.threadId)
    } else {
      if (creatingSections.has(operation.sectionName)) return false
      creatingSections.add(operation.sectionName)
    }
  }
  return true
}

/** Scope fields are immutable for an existing session once stored. */
export function isScopeCompatible(previous: PlacementScope, next: PlacementScope): boolean {
  return previous.sectionName === next.sectionName
    && previous.historyName === next.historyName
    && previous.sectionId === next.sectionId
    && (previous.historySectionId === null || previous.historySectionId === next.historySectionId)
}

/** Check that every active/suspended placement has its matching live binding. */
export function placementMatchesBindings(
  placement: PersistedPlacement,
  bindings: Record<string, { readonly threadId: string; readonly lastTurnId: string }>,
): boolean {
  for (const [sessionId, session] of Object.entries(placement.sessions)) {
    const binding = bindings[sessionId]
    if (binding === undefined) return false
    if (session.target.threadId !== binding.threadId || session.target.lastTurnId !== binding.lastTurnId) return false
  }
  return true
}
