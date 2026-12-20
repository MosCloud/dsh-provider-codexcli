/** Pure refresh protocol decisions. No timers, Remote or storage access. */

export interface RefreshMarker {
  readonly ns: string
  readonly token: number
  readonly previousModels: readonly string[]
  readonly started: number
}

export type RefreshOp =
  | { readonly op: 'set'; readonly path: readonly string[]; readonly value: unknown }
  | { readonly op: 'unset'; readonly path: readonly string[] }

export interface RefreshSnapshot {
  readonly ns: string
  readonly revision: number
  readonly writable: boolean
  readonly value: { readonly models?: readonly string[]; readonly refreshToken?: unknown; readonly [key: string]: unknown }
  /** Bridge evidence from raw user layer; effective [] alone is insufficient. */
  readonly modelsOrigin?: 'explicit' | 'unset' | 'unknown'
}

export type RestoreDecision =
  | { readonly kind: 'restore'; readonly ops: readonly RefreshOp[]; readonly expectedRevision: number }
  | { readonly kind: 'clear'; readonly reason: 'already-restored' | 'foreign-selection' }
  | { readonly kind: 'keep'; readonly reason:
      | 'wrong-namespace' | 'invalid-revision' | 'readonly' | 'foreign-token'
      | 'unset-models' | 'unknown-models-origin' | 'unexpected-model-state' }

export const refreshMarkerKey = (ns: string, token: number): string => `dsh-codexcli-refresh:${ns}:${token}`

export function parseMarker(raw: unknown): RefreshMarker | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const value = raw as Record<string, unknown>
  if (typeof value.ns !== 'string' || value.ns.trim().length === 0 || value.ns !== value.ns.trim()) return undefined
  if (typeof value.token !== 'number' || !Number.isSafeInteger(value.token) || value.token <= 0) return undefined
  if (typeof value.started !== 'number' || !Number.isFinite(value.started) || value.started <= 0) return undefined
  if (!Array.isArray(value.previousModels) || !value.previousModels.every(id => typeof id === 'string' && id.length > 0 && id.trim() === id)) return undefined
  if (new Set(value.previousModels).size !== value.previousModels.length) return undefined
  return { ns: value.ns, token: value.token, previousModels: [...value.previousModels], started: value.started }
}

/**
 * Legacy v0.2.2 marker: `{ models, token }` under `dsh-codexcli.pending.<ns>`.
 * Its token was `Date.now()+Math.random()` and may be fractional, so it must
 * never pass through the strict new-format parser. Decode conservatively and
 * preserve the exact token for equality against Host refreshToken.
 */
export function parseLegacyMarker(raw: unknown, ns: string, now = Date.now()): RefreshMarker | undefined {
  if (raw === null || typeof raw !== 'object' || ns.trim().length === 0) return undefined
  const value = raw as Record<string, unknown>
  if (typeof value.token !== 'number' || !Number.isFinite(value.token) || value.token <= 0) return undefined
  // v0.2.2 wrote `models: []` for an All-mode refresh; an empty previous
  // selection is a valid legacy marker and restores to All once verified.
  if (!Array.isArray(value.models)) return undefined
  if (!value.models.every(id => typeof id === 'string' && id.length > 0 && id.trim() === id)) return undefined
  if (new Set(value.models).size !== value.models.length) return undefined
  return { ns, token: value.token, previousModels: [...value.models], started: now }
}

/** The only refresh write that is atomic: temporary [] and ownership token together. */
export function liftOps(token: number): readonly RefreshOp[] {
  if (!Number.isSafeInteger(token) || token <= 0) throw new RangeError('refresh token must be a positive safe integer')
  return [{ op: 'set', path: ['models'], value: [] }, { op: 'set', path: ['refreshToken'], value: token }]
}

export function decideRestore(snapshot: RefreshSnapshot, marker: RefreshMarker): RestoreDecision {
  if (snapshot.ns !== marker.ns) return { kind: 'keep', reason: 'wrong-namespace' }
  if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0) return { kind: 'keep', reason: 'invalid-revision' }
  if (snapshot.writable !== true) return { kind: 'keep', reason: 'readonly' }
  if (snapshot.value.refreshToken !== marker.token) return { kind: 'keep', reason: 'foreign-token' }
  if (snapshot.modelsOrigin === 'unset') return { kind: 'keep', reason: 'unset-models' }
  if (snapshot.modelsOrigin !== 'explicit') return { kind: 'keep', reason: 'unknown-models-origin' }
  const models = snapshot.value.models
  if (!Array.isArray(models) || !models.every(id => typeof id === 'string' && id.length > 0 && id.trim() === id)) return { kind: 'keep', reason: 'unexpected-model-state' }
  if (models.length === 0) {
    if (marker.previousModels.length === 0) return { kind: 'clear', reason: 'already-restored' }
    return { kind: 'restore', ops: [{ op: 'set', path: ['models'], value: [...marker.previousModels] }], expectedRevision: snapshot.revision }
  }
  if (modelsEqual(models, marker.previousModels)) return { kind: 'clear', reason: 'already-restored' }
  // The token still matched but another writer installed a nonempty selection.
  // Never overwrite it; release our marker.
  return { kind: 'clear', reason: 'foreign-selection' }
}

function modelsEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

/** Results are independent: a failed catalogue read does not hide a successful restore. */
export interface RefreshOutcome {
  readonly catalogue: 'not-read' | 'read' | 'failed'
  readonly selection: 'not-applied' | 'pending-verification' | 'restored' | 'confirmed-original' | 'kept-foreign' | 'restore-failed'
  /** True only when an unresolved restore obligation/marker still exists. */
  readonly recoveryRequired?: boolean
  /** Original selection from the matching marker, when known. */
  readonly previousModels?: readonly string[]
  /** Why an active fetch was not applied (no recovery obligation implied). */
  readonly failure?: 'lock' | 'storage' | 'rejected' | 'disabled'
}
export function describeOutcome(outcome: RefreshOutcome): readonly string[] {
  return [`catalogue:${outcome.catalogue}`, `selection:${outcome.selection}`]
}
