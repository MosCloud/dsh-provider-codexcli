/**
 * Versioned built-in route defaults and profile migration.
 *
 * DSH profile blocks replace bundle blocks, so an older explicit `routes`
 * snapshot can mask newer built-ins. v4 unifies only proven factory snapshots;
 * the v1–v3 tables remain evidence, not a fallback registry.
 */

import { isDeepStrictEqual } from 'node:util'
import { lstatSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { RouteMode } from './adapter.ts'

/** First released built-in table: old profiles without a marker are treated as this. */
export const LEGACY_ROUTE_DEFAULTS_VERSION = 1
/** Current built-in table and route-name generation. */
export const ROUTE_DEFAULTS_VERSION = 4
export const UNIFIED_ROUTE_ID = 'codex-cli'
export const LEGACY_CHAT_ROUTE_ID = 'codex-cli-chat'
export const WORK_ROUTE_ID = 'codex-cli-work'
export const AGENT_ROUTE_ID = 'codex-cli-agent'
export const LEGACY_CHAT_DISPLAY_NAME = 'OpenAI (Codex CLI) · Chat'
export const WORK_DISPLAY_NAME = 'OpenAI (Codex CLI) · Work'

export interface RouteDefaultConfig {
  readonly displayName: string
  readonly mode: RouteMode
  readonly tools: boolean
  readonly serviceTier: string
}

export interface BuiltInRouteDefault {
  readonly id: string
  readonly sinceVersion: number
  readonly config: RouteDefaultConfig
}

/**
 * Code-owned defaults. Work is the renamed v1 Chat route; Agent was introduced
 * at v2. A route is only added when crossing its introduction version and when
 * it is absent and not explicitly disabled.
 */
const V3_DEFAULTS: readonly BuiltInRouteDefault[] = Object.freeze([
  {
    id: WORK_ROUTE_ID,
    sinceVersion: 1,
    config: Object.freeze({
      displayName: WORK_DISPLAY_NAME,
      mode: 'chat',
      tools: false,
      serviceTier: 'default',
    }),
  },
  {
    id: AGENT_ROUTE_ID,
    sinceVersion: 2,
    config: Object.freeze({
      displayName: 'OpenAI (Codex CLI) · Agent',
      mode: 'agent',
      tools: false,
      serviceTier: 'default',
    }),
  },
])

const unified = Object.freeze({
  displayName: 'OpenAI (Codex CLI)', mode: 'chat', tools: false, serviceTier: 'default',
} as const)
export const BUILT_IN_ROUTE_DEFAULTS: readonly BuiltInRouteDefault[] = Object.freeze([
  { id: UNIFIED_ROUTE_ID, sinceVersion: 4, config: unified },
])

export interface RouteLike {
  readonly displayName: string
  readonly mode?: RouteMode
  readonly tools: boolean
  readonly serviceTier: string
}

export interface SettingsPathOpLike {
  readonly op: 'set' | 'unset'
  readonly path: readonly string[]
  readonly value?: unknown
}

export interface RouteSettingsDescriptorLike {
  readonly ns: string
  readonly revision: number
  readonly value?: unknown
  readonly user?: unknown
}

export interface RouteSettingsLike {
  describe(): readonly RouteSettingsDescriptorLike[]
  mutate(ns: string, ops: readonly SettingsPathOpLike[], expectedRevision?: number): Promise<unknown>
}

export interface RouteMigrationLogger {
  info?(message: string): void
  warn(message: string): void
}

export interface RouteMigrationOptions {
  /** Whether the raw profile entry explicitly declared a `routes` property. */
  readonly routesDeclared?: boolean
}

export interface RouteDefaultsPlan<T extends RouteLike = RouteLike> {
  readonly routes: Record<string, T | RouteDefaultConfig>
  readonly disabledDefaultRoutes: readonly string[]
  readonly conflicts: readonly string[]
}

export type RouteMigrationResult = 'migrated' | 'not-needed' | 'unavailable' | 'failed' | 'manual' | 'skipped'

interface MigrationDecision {
  readonly ops: readonly SettingsPathOpLike[]
  readonly conflicts: readonly string[]
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function isExpression(value: unknown): boolean {
  const record = asRecord(value)
  return record !== undefined && typeof record['__jsExpr'] === 'string'
}

function containsExpression(value: unknown, seen = new Set<unknown>()): boolean {
  if (isExpression(value)) return true
  if (value === null || typeof value !== 'object' || seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) return value.some(entry => containsExpression(entry, seen))
  return Object.values(value).some(entry => containsExpression(entry, seen))
}

/** Normalize the schema/default view of the persisted marker; anything malformed is legacy. */
export function routeDefaultsVersionOf(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1
    ? value
    : LEGACY_ROUTE_DEFAULTS_VERSION
}

/**
 * Merge built-in routes introduced after `fromVersion`, never replacing an
 * explicit route with the same id. Unknown/disabled ids are ignored and the
 * input map is never mutated.
 */
export function mergeRouteDefaults<T extends RouteLike>(
  routes: Readonly<Record<string, T>>,
  fromVersion: number,
  disabledDefaultRoutes: readonly string[] = [],
  toVersion: number = ROUTE_DEFAULTS_VERSION,
): Record<string, T | RouteDefaultConfig> {
  const merged: Record<string, T | RouteDefaultConfig> = { ...routes }
  if (toVersion === 4) return planUnified(routes, fromVersion, disabledDefaultRoutes).routes
  for (const entry of V3_DEFAULTS) {
    if (entry.sinceVersion <= fromVersion || entry.sinceVersion > toVersion) continue
    if (disabledDefaultRoutes.includes(entry.id)) continue
    if (Object.hasOwn(routes, entry.id)) continue
    merged[entry.id] = { ...entry.config }
  }
  return merged
}

/** Never run the old "add missing defaults" rule before establishing ownership. */
function planUnified<T extends RouteLike>(
  routes: Readonly<Record<string, T>>, version: number, disabled: readonly string[],
): RouteDefaultsPlan<T> {
  const keep = (reason?: string): RouteDefaultsPlan<T> => ({
    routes: { ...routes }, disabledDefaultRoutes: [...disabled], conflicts: reason ? [reason] : [],
  })
  if (!Number.isInteger(version) || version < 0 || version > 4) return keep('unsupported-route-version')
  const oldIds = [LEGACY_CHAT_ROUTE_ID, WORK_ROUTE_ID, AGENT_ROUTE_ID]
  const has = (id: string) => Object.hasOwn(routes, id)
  const blocked = (id: string) => disabled.includes(id)
  if (version === 4) {
    if (has(UNIFIED_ROUTE_ID) && blocked(UNIFIED_ROUTE_ID)) {
      const active = { ...routes }
      delete active[UNIFIED_ROUTE_ID]
      return { ...keep('unified-route-disabled'), routes: active }
    }
    if (oldIds.some(has) || (has(UNIFIED_ROUTE_ID) &&
      !isDeepStrictEqual(routes[UNIFIED_ROUTE_ID], unified))) return keep('custom-or-mixed-unified-route')
    return keep()
  }
  if (has(UNIFIED_ROUTE_ID)) return keep('custom-unified-id')
  const expected = version === 3 ? [WORK_ROUTE_ID, AGENT_ROUTE_ID]
    : version === 2 ? [LEGACY_CHAT_ROUTE_ID, AGENT_ROUTE_ID] : [LEGACY_CHAT_ROUTE_ID]
  const active = oldIds.filter(has)
  const off = oldIds.filter(blocked)
  if (off.length > 0) {
    if (active.length || !expected.every(blocked) || off.some(id => !expected.includes(id))) return keep('partial-or-conflicting-disable')
    return { ...keep(), disabledDefaultRoutes: [...new Set([...disabled.filter(id => !expected.includes(id)), UNIFIED_ROUTE_ID])] }
  }
  if (blocked(UNIFIED_ROUTE_ID)) return keep(active.length ? 'unified-route-disabled' : undefined)
  if (version !== 0 && !active.length) return keep() // explicit empty or entirely custom
  if (version !== 0) {
    if (active.length !== expected.length || !expected.every(has)) return keep('partial-or-mixed-defaults')
    for (const id of expected) {
      const row = routes[id]!
      // v3 renamed Chat to Work by spreading the old row, preserving its
      // omitted mode. Both ran as chat; the Agent row must still match exactly.
      const wanted = id === LEGACY_CHAT_ROUTE_ID
        ? { ...V3_DEFAULTS[0]!.config, displayName: LEGACY_CHAT_DISPLAY_NAME }
        : V3_DEFAULTS.find(entry => entry.id === id)!.config
      const actual = id === LEGACY_CHAT_ROUTE_ID || id === WORK_ROUTE_ID ? { mode: 'chat', ...row } : row
      if (!isDeepStrictEqual(actual, wanted)) return keep('custom-legacy-route')
    }
  } else if (active.length) return keep('unproven-defaults')
  const next = { ...routes }
  for (const id of expected) delete next[id]
  return { ...keep(), routes: { ...next, [UNIFIED_ROUTE_ID]: { ...unified } } }
}

/**
 * Upgrade a route snapshot in one pure step. Crossing v3 renames an explicit
 * legacy Chat route to Work (preserving customizations and updating only the
 * exact old default label), remaps its disabled entry, then adds any built-in
 * defaults introduced after the starting version. Conflicting legacy/canonical
 * routes are reported rather than overwritten.
 */
export function planRouteDefaults<T extends RouteLike>(
  routes: Readonly<Record<string, T>>,
  fromVersion: number,
  disabledDefaultRoutes: readonly string[] = [],
  toVersion: number = ROUTE_DEFAULTS_VERSION,
): RouteDefaultsPlan<T> {
  if (toVersion === 4) return planUnified(routes, fromVersion, disabledDefaultRoutes)
  let nextRoutes: Record<string, T | RouteDefaultConfig> = { ...routes }
  const nextDisabled: string[] = []
  const conflicts: string[] = []
  for (const id of disabledDefaultRoutes) {
    const mapped = fromVersion < 3 && id === LEGACY_CHAT_ROUTE_ID ? WORK_ROUTE_ID : id
    if (!nextDisabled.includes(mapped)) nextDisabled.push(mapped)
  }
  if (fromVersion < 3 && toVersion >= 3 && Object.hasOwn(nextRoutes, LEGACY_CHAT_ROUTE_ID)) {
    const legacy = nextRoutes[LEGACY_CHAT_ROUTE_ID] as T
    const role = legacy.mode ?? 'chat'
    if (role === 'chat') {
      if (!Object.hasOwn(nextRoutes, WORK_ROUTE_ID)) {
        delete nextRoutes[LEGACY_CHAT_ROUTE_ID]
        nextRoutes[WORK_ROUTE_ID] = {
          ...legacy,
          displayName: legacy.displayName === LEGACY_CHAT_DISPLAY_NAME ? WORK_DISPLAY_NAME : legacy.displayName,
        }
      } else if (isDeepStrictEqual(legacy, nextRoutes[WORK_ROUTE_ID])) {
        delete nextRoutes[LEGACY_CHAT_ROUTE_ID]
      } else {
        conflicts.push('legacy-chat-and-custom-work-conflict')
      }
    } else {
      conflicts.push('legacy-chat-route-is-not-a-chat-route')
    }
  }
  if (conflicts.length > 0) {
    return { routes: { ...routes }, disabledDefaultRoutes: [...disabledDefaultRoutes], conflicts }
  }
  nextRoutes = mergeRouteDefaults(nextRoutes, fromVersion, nextDisabled, toVersion)
  return { routes: nextRoutes, disabledDefaultRoutes: nextDisabled, conflicts: [] }
}

function migrationDecision(
  descriptor: RouteSettingsDescriptorLike,
  toVersion: number,
  options: RouteMigrationOptions,
): MigrationDecision {
  const user = asRecord(descriptor.user)
  if (user !== undefined) {
    if (isExpression(user)) return { ops: [], conflicts: ['dynamic-user-config-expression'] }
    if (Object.hasOwn(user, 'routeDefaultsVersion') && typeof user['routeDefaultsVersion'] !== 'number') {
      return { ops: [], conflicts: ['dynamic-route-defaults-version'] }
    }
    if (Object.hasOwn(user, 'routes') && isExpression(user['routes'])) {
      return { ops: [], conflicts: ['dynamic-routes-expression'] }
    }
    if (Object.hasOwn(user, 'disabledDefaultRoutes')) {
      const disabled = user['disabledDefaultRoutes']
      if (!Array.isArray(disabled) || disabled.some(entry => typeof entry !== 'string')) {
        return { ops: [], conflicts: ['dynamic-disabled-default-routes'] }
      }
    }
    const rawRoutes = asRecord(user['routes'])
    if (rawRoutes !== undefined && Object.hasOwn(rawRoutes, LEGACY_CHAT_ROUTE_ID)
      && containsExpression(rawRoutes[LEGACY_CHAT_ROUTE_ID])) {
      return { ops: [], conflicts: ['dynamic-legacy-chat-route'] }
    }
  }
  const descriptorRoutesDeclared = user !== undefined && Object.hasOwn(user, 'routes')
  // A re-read after conflict reflects newer user intent in both directions:
  // a declaration present at startup may have been removed by another writer.
  // The startup snapshot is only a fallback when no projected user block exists.
  const routesDeclared = user !== undefined
    ? descriptorRoutesDeclared
    : options.routesDeclared === true
  if (toVersion === 4 && (!routesDeclared || !user || containsExpression(user))) {
    return { ops: [], conflicts: [] } // only the raw runner may infer layer ownership
  }
  const explicit = user !== undefined && Object.hasOwn(user, 'routeDefaultsVersion')
    ? routeDefaultsVersionOf(user['routeDefaultsVersion'])
    : undefined
  if (routesDeclared && explicit !== undefined && explicit >= toVersion) {
    return { ops: [], conflicts: [] }
  }
  const fromVersion = routesDeclared ? (explicit ?? LEGACY_ROUTE_DEFAULTS_VERSION) : 0
  const value = asRecord(descriptor.value)
  // Prefer the projected user block so untouched routes keep unevaluated
  // `!!js` expressions; effective value is only a fallback when no raw route
  // declaration exists (schema/application defaults).
  const routes = asRecord(user?.['routes']) ?? asRecord(value?.['routes']) ?? {}
  const disabledSource = Array.isArray(user?.['disabledDefaultRoutes'])
    ? user['disabledDefaultRoutes']
    : value?.['disabledDefaultRoutes']
  const disabled = Array.isArray(disabledSource)
    ? disabledSource.filter((entry): entry is string => typeof entry === 'string')
    : []
  const plan = planRouteDefaults(routes as Record<string, RouteDefaultConfig>, fromVersion, disabled, toVersion)
  if (plan.conflicts.length > 0) return { ops: [], conflicts: plan.conflicts }
  const ops: SettingsPathOpLike[] = []
  if (!isDeepStrictEqual(routes, plan.routes)) {
    for (const key of Object.keys(routes)) {
      if (!Object.hasOwn(plan.routes, key)) ops.push({ op: 'unset', path: ['routes', key] })
    }
    for (const [key, value] of Object.entries(plan.routes)) {
      if (!Object.hasOwn(routes, key) || !isDeepStrictEqual(routes[key], value)) {
        ops.push({ op: 'set', path: ['routes', key], value })
      }
    }
  }
  if (!isDeepStrictEqual(disabled, plan.disabledDefaultRoutes)) {
    ops.push({ op: 'set', path: ['disabledDefaultRoutes'], value: plan.disabledDefaultRoutes })
  }
  if (explicit === undefined || explicit < toVersion) {
    ops.push({ op: 'set', path: ['routeDefaultsVersion'], value: toVersion })
  }
  return { ops, conflicts: [] }
}

export interface RawRouteLayerEvidence {
  /** Active entry raw config, captured before any migration write. */
  readonly rawConfig?: unknown
  /** Raw inherited/override layers when available from ConfigEditor. */
  readonly inherited?: unknown
  readonly override?: unknown
  /** Effective evaluated config (used for runtime when raw contains expressions). */
  readonly effectiveConfig?: unknown
  /** True only when the persistence target can be proven within the edit lock. */
  readonly layerProven?: boolean
  /** Proven write target; shared home or unknown targets are never safe. */
  readonly targetLayer?: 'profile' | 'shared-home' | 'unknown'
  readonly entryMatches?: boolean
  readonly revisionMatches?: boolean
}

export interface RawRoutePersistenceDecision {
  readonly kind: 'not-needed' | 'safe' | 'manual'
  readonly ops: readonly SettingsPathOpLike[]
  readonly reason?: string
}

export interface RawRouteMigrationDecision<T extends RouteLike = RouteLike> {
  /** Proven built-in ownership, not just the spelling of the provider id. */
  readonly builtin: boolean
  readonly runtimeRoutes: Record<string, T | RouteDefaultConfig>
  readonly runtimeDisabled: readonly string[]
  readonly runtimeVersion: number
  readonly conflicts: readonly string[]
  readonly persistence: RawRoutePersistenceDecision
}

/**
 * Pure raw-layer route planner. Runtime routes follow effective values; writes
 * require explicit raw-layer proof. Anything that cannot be expressed without
 * changing other fields or resurrecting inherited routes stays runtime-only.
 */
export function planRawRouteMigration<T extends RouteLike = RouteLike>(
  evidence: RawRouteLayerEvidence,
  toVersion: number = ROUTE_DEFAULTS_VERSION,
): RawRouteMigrationDecision<T> {
  const raw = asRecord(evidence.rawConfig)
  const effective = asRecord(evidence.effectiveConfig)
  const manual = (runtimeRoutes: Record<string, T | RouteDefaultConfig>, runtimeDisabled: readonly string[], runtimeVersion: number, conflicts: readonly string[], reason: string): RawRouteMigrationDecision<T> => ({
    builtin: false, runtimeRoutes, runtimeDisabled, runtimeVersion, conflicts, persistence: { kind: 'manual', ops: [], reason },
  })
  const validateRows = (value: unknown): value is Record<string, T> => {
    const map = asRecord(value)
    if (map === undefined) return false
    return Object.values(map).every(row => {
      const r = asRecord(row) as Record<string, unknown> | undefined
      return r !== undefined
        && (r['displayName'] === undefined || typeof r['displayName'] === 'string')
        && (r['mode'] === undefined || r['mode'] === 'chat' || r['mode'] === 'agent')
        && (r['tools'] === undefined || typeof r['tools'] === 'boolean')
        && (r['serviceTier'] === undefined || typeof r['serviceTier'] === 'string')
    })
  }
  // Runtime path always uses effective evaluated business values, never raw expressions.
  const effRoutesRaw = effective?.['routes']
  const effRoutesValid = effRoutesRaw === undefined || validateRows(effRoutesRaw)
  const effRoutes = effRoutesValid ? (asRecord(effRoutesRaw) as Record<string, T> | undefined) : undefined
  const rawRoutesOwn = raw !== undefined && Object.hasOwn(raw, 'routes')
  const effDisabled = Array.isArray(effective?.['disabledDefaultRoutes'])
    ? (effective!['disabledDefaultRoutes'] as unknown[]).filter((x): x is string => typeof x === 'string')
    : []
  const effVersionNumber = typeof effective?.['routeDefaultsVersion'] === 'number' && Number.isInteger(effective['routeDefaultsVersion'])
    ? effective['routeDefaultsVersion'] as number : undefined
  const rawDynamicRoot = raw !== undefined && isExpression(raw)
  const runtimeDeclared = rawRoutesOwn || rawDynamicRoot || (raw === undefined && effRoutes !== undefined)
  const runtimeFrom = runtimeDeclared ? (effVersionNumber ?? (raw !== undefined && typeof raw['routeDefaultsVersion'] === 'number' ? raw['routeDefaultsVersion'] as number : LEGACY_ROUTE_DEFAULTS_VERSION)) : 0
  if (rawRoutesOwn && effRoutes === undefined && !validateRows(raw['routes'])) {
    return manual({}, [], toVersion, ['invalid-route-entry'], 'invalid-route-entry')
  }
  // Missing routes means inherit, except when a disabled set refers to an older table.
  const origin = (declared: boolean, version: number, disabled: readonly string[]) => {
    const oldDisable = disabled.some(id => [WORK_ROUTE_ID, LEGACY_CHAT_ROUTE_ID, AGENT_ROUTE_ID].includes(id))
    return declared || (toVersion === 4 && oldDisable) ? version : 0
  }
  const runtimePlan = planRouteDefaults(effRoutes ?? {}, origin(runtimeDeclared, runtimeFrom || effVersionNumber || 1, effDisabled), effDisabled, toVersion)
  if (runtimePlan.conflicts.length > 0) {
    return manual(runtimePlan.routes, runtimePlan.disabledDefaultRoutes, runtimeFrom, runtimePlan.conflicts, runtimePlan.conflicts[0]!)
  }
  const runtimeDone = (reason: string, persistence?: RawRoutePersistenceDecision, runtimeVersion = runtimeFrom): RawRouteMigrationDecision<T> => ({
    builtin: toVersion === 4 && Object.hasOwn(runtimePlan.routes, UNIFIED_ROUTE_ID),
    runtimeRoutes: runtimePlan.routes,
    runtimeDisabled: runtimePlan.disabledDefaultRoutes,
    runtimeVersion,
    conflicts: [],
    persistence: persistence ?? { kind: 'manual', ops: [], reason },
  })
  // In v4 ownership requires both raw and effective evidence. A layer which
  // cannot be persisted may still run after that proof, never before it.
  const unproven = (reason: string, version = runtimeFrom) => toVersion === 4
    ? manual(effRoutes ?? {}, effDisabled, runtimeFrom, [reason], reason)
    : runtimeDone(reason, undefined, version)
  if (raw === undefined) return unproven('raw-config-unavailable', toVersion)
  // Dynamic config is never rewritten. Only a dynamic root or routing input
  // prevents v4 runtime identification; e.g. a dynamic cwd is independent.
  const layers = [raw, evidence.inherited, evidence.override]
  const dynamic = layers.some(layer => containsExpression(layer))
  if (dynamic && (toVersion !== 4 || layers.some(layer => {
    const config = asRecord(layer)
    return isExpression(layer) || containsExpression(config?.routes)
      || containsExpression(config?.routeDefaultsVersion) || containsExpression(config?.disabledDefaultRoutes)
  }))) return unproven('dynamic-raw-config', toVersion)
  const rawVersionNode = raw['routeDefaultsVersion']
  const rawVersionExpr = isExpression(rawVersionNode)
  const rawVersionExplicit = Object.hasOwn(raw, 'routeDefaultsVersion')
  if (!rawVersionExpr && rawVersionExplicit && (typeof rawVersionNode !== 'number' || !Number.isInteger(rawVersionNode) || rawVersionNode < 1)) {
    return unproven('invalid-route-defaults-version')
  }
  if (!rawVersionExpr && rawVersionExplicit && (rawVersionNode as number) > toVersion) return unproven('unsupported-future-version')
  if (rawRoutesOwn && asRecord(raw['routes']) === undefined) return unproven('invalid-routes-shape')
  if (rawRoutesOwn && !validateRows(raw['routes'])) return unproven('invalid-route-entry')
  const disabledRaw = raw['disabledDefaultRoutes']
  if (disabledRaw !== undefined && (!Array.isArray(disabledRaw) || disabledRaw.some(v => typeof v !== 'string'))) return unproven('invalid-disabled-default-routes')
  // v3 explicit routes are preserved exactly; runtime above already uses effective defaults.
  if (toVersion < 4 && rawRoutesOwn && !rawVersionExpr && rawVersionExplicit && (rawVersionNode as number) >= toVersion) {
    return runtimeDone('', { kind: 'not-needed', ops: [] }, rawVersionNode as number)
  }
  const rawStaticRoutes = rawRoutesOwn ? asRecord(raw['routes']) : undefined
  // Safe persistence requires coherent effective evidence; schema defaults may add fields but keys/declared values must agree.
  if (effective === undefined || effRoutesRaw === undefined || effRoutes === undefined) return unproven('effective-evidence-missing', toVersion)
  const expectedVersion = rawVersionExplicit ? rawVersionNode as number : LEGACY_ROUTE_DEFAULTS_VERSION
  if (effVersionNumber !== expectedVersion) return unproven('effective-mismatch', toVersion)
  if (rawRoutesOwn) {
    const effKeys = Object.keys(effRoutes)
    if (rawStaticRoutes !== undefined) {
      const rawKeys = Object.keys(rawStaticRoutes)
      if (rawKeys.length !== effKeys.length || rawKeys.some(k => !Object.hasOwn(effRoutes, k))) return unproven('effective-mismatch', toVersion)
      for (const key of rawKeys) {
        const rawRow = asRecord(rawStaticRoutes[key]) as Record<string, unknown> | undefined
        const effRow = asRecord(effRoutes[key]) as Record<string, unknown> | undefined
        if (rawRow === undefined || effRow === undefined) return unproven('effective-mismatch', toVersion)
        for (const [field, value] of Object.entries(rawRow)) if (!isDeepStrictEqual(effRow[field], value)) return unproven('effective-mismatch', toVersion)
      }
    }
  }
  else if (Object.keys(effRoutes).length > 0) return unproven('effective-mismatch', toVersion)
  const effDisabledRaw = effective['disabledDefaultRoutes']
  if (disabledRaw === undefined) {
    if (effDisabledRaw !== undefined && !(Array.isArray(effDisabledRaw) && effDisabledRaw.length === 0)) return unproven('effective-mismatch', toVersion)
  } else {
    if (!Array.isArray(effDisabledRaw) || !isDeepStrictEqual(effDisabledRaw, disabledRaw)) return unproven('effective-mismatch', toVersion)
  }
  const rawRoutes = rawRoutesOwn ? asRecord(raw['routes']) as Record<string, T> : {}
  const rawDisabled = Array.isArray(disabledRaw) ? disabledRaw as string[] : []
  const fromVersion = origin(rawRoutesOwn, expectedVersion, rawDisabled)
  const plan = planRouteDefaults(rawRoutes, fromVersion, rawDisabled, toVersion)
  if (plan.conflicts.length > 0) return unproven(plan.conflicts[0]!, toVersion)
  if (dynamic) return runtimeDone('dynamic-raw-config', undefined, toVersion)
  if (toVersion === 4) {
    // The package already supplies U. Do not manufacture a user override just
    // because an unrelated setting replaced the inherited config block.
    if (fromVersion === 0 || expectedVersion === 4) return runtimeDone('', { kind: 'not-needed', ops: [] }, 4)
  }
  const ops: SettingsPathOpLike[] = []
  if (!isDeepStrictEqual(rawRoutes, plan.routes)) {
    for (const key of Object.keys(rawRoutes)) if (!Object.hasOwn(plan.routes, key)) ops.push({ op: 'unset', path: ['routes', key] })
    for (const [key, value] of Object.entries(plan.routes)) {
      if (!Object.hasOwn(rawRoutes, key) || !isDeepStrictEqual(rawRoutes[key], value)) ops.push({ op: 'set', path: ['routes', key], value })
    }
  }
  if (!isDeepStrictEqual(rawDisabled, plan.disabledDefaultRoutes)) ops.push({ op: 'set', path: ['disabledDefaultRoutes'], value: plan.disabledDefaultRoutes })
  if (!rawVersionExplicit || (rawVersionNode as number) < toVersion) ops.push({ op: 'set', path: ['routeDefaultsVersion'], value: toVersion })
  if (ops.length === 0) return runtimeDone('', { kind: 'not-needed', ops: [] }, toVersion)
  const inheritedRecord = asRecord(evidence.inherited)
  const inheritedRoutes = asRecord(inheritedRecord?.['routes'])
  const hasUnset = ops.some(op => op.op === 'unset')
  if (hasUnset && inheritedRecord === undefined) return runtimeDone('inherited-unknown', undefined, toVersion)
  if (hasUnset && inheritedRecord !== undefined && Object.hasOwn(inheritedRecord, 'routes') && inheritedRoutes === undefined) return runtimeDone('invalid-inherited-routes', undefined, toVersion)
  if (ops.some(op => op.op === 'unset' && op.path[0] === 'routes' && inheritedRoutes !== undefined && Object.hasOwn(inheritedRoutes, op.path[1]))) {
    return runtimeDone('inherited-route-cannot-delete', undefined, toVersion)
  }
  if (evidence.targetLayer === 'shared-home') return runtimeDone('shared-home-target', undefined, toVersion)
  if (evidence.targetLayer === 'unknown') return runtimeDone('layer-target-unproven', undefined, toVersion)
  if (evidence.layerProven !== true || evidence.targetLayer !== 'profile') return runtimeDone('layer-target-unproven', undefined, toVersion)
  if (evidence.entryMatches !== true || evidence.revisionMatches !== true) return runtimeDone('snapshot-changed', undefined, toVersion)
  return runtimeDone('', { kind: 'safe', ops }, toVersion)
}

/** Pure path operations for one migration decision; empty means no write is needed. */
export function routeDefaultsMigrationOps(
  descriptor: RouteSettingsDescriptorLike,
  toVersion: number = ROUTE_DEFAULTS_VERSION,
  options: RouteMigrationOptions = {},
): SettingsPathOpLike[] {
  return migrationDecision(descriptor, toVersion, options).ops as SettingsPathOpLike[]
}

/** Apply only a previously approved key-level migration plan to a detached raw config copy. */
export function applyRawRouteOps(rawConfig: Readonly<Record<string, unknown>>, ops: readonly SettingsPathOpLike[]): Record<string, unknown> {
  const next = structuredClone(rawConfig) as Record<string, unknown>
  for (const op of ops) {
    if (op.path.length === 2 && op.path[0] === 'routes') {
      let routes = asRecord(next['routes'])
      if (routes === undefined) {
        if (next['routes'] !== undefined || op.op !== 'set') throw new Error('applyRawRouteOps: routes layer invalid for operation')
        routes = {}; next['routes'] = routes
      }
      if (op.op === 'set') routes[op.path[1]!] = structuredClone(op.value)
      else delete routes[op.path[1]!]
    } else if (op.path.length === 1) {
      if (op.op === 'set') next[op.path[0]!] = structuredClone(op.value)
      else delete next[op.path[0]!]
    } else {
      throw new Error('applyRawRouteOps: unsupported migration path')
    }
  }
  return next
}

export interface RawRouteMigrationEditor {
  readonly documentPath: string
  entries(): Iterable<unknown>
  configuration(): readonly { readonly entry: unknown; readonly inherited?: unknown; readonly override?: unknown; readonly inserted?: boolean }[]
  edit(entry: unknown, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>): Promise<void>
}

export interface RawRouteMigrationEnv {
  readonly settings?: RouteSettingsLike
  readonly editor?: RawRouteMigrationEditor
  readonly entry?: { readonly options?: { readonly id?: unknown; readonly config?: unknown }; readonly fiber?: unknown }
  readonly profileContext?: { readonly home?: unknown; readonly patchPath?: unknown; readonly overlayPaths?: unknown }
  readonly ns: string
  readonly logger?: RouteMigrationLogger
  readonly toVersion?: number
}

class RawRouteEditSkip extends Error {
  constructor(readonly reason: string) { super(`route migration skipped: ${reason}`) }
}

interface ProfileTargetProof {
  readonly inherited: Record<string, unknown>
  readonly override: Record<string, unknown>
  readonly inserted: boolean
  readonly fiber: unknown
  readonly revision: number
  readonly descriptorValue: unknown
}
function proveProfileTarget(env: RawRouteMigrationEnv): { ok: true; proof: ProfileTargetProof } | { ok: false; reason: string } {
  const editor = env.editor
  const entry = env.entry
  const pc = env.profileContext
  if (editor === undefined || entry === undefined || pc === undefined || env.settings === undefined) return { ok: false, reason: 'layer-target-unproven' }
  if (typeof pc.home !== 'string' || pc.home.length === 0 || !isAbsolute(pc.home) || typeof pc.patchPath !== 'string' || pc.patchPath.length === 0 || !isAbsolute(pc.patchPath) || !Array.isArray(pc.overlayPaths) || pc.overlayPaths.length > 0) return { ok: false, reason: 'overlay-target-unknown' }
  if (typeof editor.documentPath !== 'string' || editor.documentPath !== pc.patchPath) return { ok: false, reason: 'profile-path-mismatch' }
  try {
    lstatSync(join(pc.home, 'cordis.patch.yml'))
    return { ok: false, reason: 'shared-home-target' }
  } catch (error) {
    if ((error as { code?: unknown } | undefined)?.code !== 'ENOENT') return { ok: false, reason: 'shared-home-unknown' }
  }
  let descriptors: readonly RouteSettingsDescriptorLike[]
  try { descriptors = env.settings.describe() } catch { return { ok: false, reason: 'settings-unavailable' } }
  const matches = descriptors.filter(item => item.ns === env.ns)
  if (matches.length !== 1) return { ok: false, reason: 'descriptor-unproven' }
  const revision = matches[0]!.revision
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) return { ok: false, reason: 'revision-unproven' }
  let entries: unknown[]
  try { entries = [...editor.entries()].filter(item => asRecord(asRecord(item)?.options)?.['id'] === env.ns) } catch { return { ok: false, reason: 'entry-identity-unproven' } }
  if (entries.length !== 1 || entries[0] !== entry || entry.fiber === undefined) return { ok: false, reason: 'entry-identity-unproven' }
  let configs: readonly { readonly entry: unknown; readonly inherited?: unknown; readonly override?: unknown; readonly inserted?: boolean }[]
  try { configs = editor.configuration() } catch { return { ok: false, reason: 'layer-configuration-unproven' } }
  const matching = configs.filter(item => item.entry === entry)
  if (matching.length !== 1) return { ok: false, reason: 'layer-configuration-unproven' }
  const cfg = matching[0]!
  const inherited = asRecord(cfg.inherited)
  const override = asRecord(cfg.override)
  if (inherited === undefined || override === undefined || typeof cfg.inserted !== 'boolean') return { ok: false, reason: 'layer-configuration-unproven' }
  return { ok: true, proof: { inherited, override, inserted: cfg.inserted, fiber: entry.fiber, revision, descriptorValue: matches[0]!.value } }
}

/** Production candidate: prove the active profile layer, recompute in the edit lock and persist only safe key-level ops. */
export async function migrateRawRouteDefaults(env: RawRouteMigrationEnv): Promise<RouteMigrationResult> {
  const toVersion = env.toVersion ?? ROUTE_DEFAULTS_VERSION
  if (env.settings === undefined || env.editor === undefined || env.entry === undefined) return 'unavailable'
  let initialProofResult: ReturnType<typeof proveProfileTarget>
  try { initialProofResult = proveProfileTarget(env) } catch { initialProofResult = { ok: false, reason: 'layer-configuration-unproven' } }
  if (!initialProofResult.ok) {
    env.logger?.warn(`codex-cli: route migration left runtime-only (${initialProofResult.reason})`)
    return 'manual'
  }
  const proof = initialProofResult.proof
  const entryConfig = asRecord(env.entry.options?.config)
  if (entryConfig === undefined) {
    env.logger?.warn('codex-cli: route migration left runtime-only (raw-config-unavailable)')
    return 'manual'
  }
  const initialPlan = planRawRouteMigration({ rawConfig: entryConfig, inherited: proof.inherited, override: proof.override, effectiveConfig: proof.descriptorValue, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true }, toVersion)
  if (initialPlan.persistence.kind === 'not-needed') return 'not-needed'
  if (initialPlan.persistence.kind === 'manual') {
    env.logger?.warn(`codex-cli: route migration left runtime-only (${initialPlan.persistence.reason ?? 'manual'})`)
    return 'manual'
  }
  const baselineRevision = proof.revision
  const baselineRaw = structuredClone(entryConfig)
  const baselineInherited = structuredClone(proof.inherited)
  const baselineOverride = structuredClone(proof.override)
  const plannedOps = initialPlan.persistence.ops
  try {
    await env.editor.edit(env.entry, (current, inherited) => {
      const again = proveProfileTarget(env)
      if (!again.ok) throw new RawRouteEditSkip(again.reason)
      if (again.proof.fiber !== proof.fiber) throw new RawRouteEditSkip('fiber-changed')
      if (again.proof.inserted !== proof.inserted) throw new RawRouteEditSkip('layer-source-changed')
      if (again.proof.revision !== baselineRevision) throw new RawRouteEditSkip('snapshot-changed')
      if (!isDeepStrictEqual(again.proof.override, baselineOverride)) throw new RawRouteEditSkip('override-source-changed')
      if (!isDeepStrictEqual(current, baselineRaw)) throw new RawRouteEditSkip('raw-current-changed')
      if (!isDeepStrictEqual(inherited, baselineInherited)) throw new RawRouteEditSkip('inherited-changed')
      const replan = planRawRouteMigration({ rawConfig: current, inherited, override: again.proof.override, effectiveConfig: again.proof.descriptorValue, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true }, toVersion)
      if (replan.persistence.kind !== 'safe' || !isDeepStrictEqual(replan.persistence.ops, plannedOps)) throw new RawRouteEditSkip(replan.persistence.reason ?? 'plan-changed')
      return applyRawRouteOps(current, replan.persistence.ops)
    })
  } catch (error) {
    if (error instanceof RawRouteEditSkip) {
      env.logger?.warn(`codex-cli: route migration skipped (${error.reason})`)
      return 'manual'
    }
    env.logger?.warn('codex-cli: route migration failed (edit-failed)')
    return 'failed'
  }
  let finalProof: ReturnType<typeof proveProfileTarget>
  try { finalProof = proveProfileTarget(env) } catch { finalProof = { ok: false, reason: 'layer-configuration-unproven' } }
  if (!finalProof.ok || !isDeepStrictEqual(asRecord(finalProof.proof.descriptorValue)?.['routes'], initialPlan.runtimeRoutes)
    || !isDeepStrictEqual(asRecord(finalProof.proof.descriptorValue)?.['disabledDefaultRoutes'] ?? [], initialPlan.runtimeDisabled)
    || asRecord(finalProof.proof.descriptorValue)?.['routeDefaultsVersion'] !== toVersion) {
    env.logger?.warn('codex-cli: route migration post-read did not match runtime plan')
    return 'failed'
  }
  env.logger?.info?.(`codex-cli: migrated route defaults through version ${toVersion}`)
  return 'migrated'
}

/**
 * Persist the route migration once. A concurrent settings edit causes a
 * bounded re-read; conflicts and other failures are reported without blocking
 * plugin load.
 */
export async function migrateRouteDefaults(
  settings: RouteSettingsLike | undefined,
  ns: string,
  logger?: RouteMigrationLogger,
  options: RouteMigrationOptions = {},
  toVersion: number = ROUTE_DEFAULTS_VERSION,
): Promise<RouteMigrationResult> {
  if (settings === undefined || typeof settings.describe !== 'function' || typeof settings.mutate !== 'function') {
    return 'unavailable'
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let descriptor: RouteSettingsDescriptorLike | undefined
    try {
      descriptor = settings.describe().find(entry => entry.ns === ns)
    } catch (error) {
      logger?.warn(`codex-cli: route migration could not read settings: ${error instanceof Error ? error.message : String(error)}`)
      return 'failed'
    }
    if (descriptor === undefined) return 'unavailable'
    const decision = migrationDecision(descriptor, toVersion, options)
    if (decision.conflicts.length > 0) {
      logger?.warn(`codex-cli: route migration skipped: ${decision.conflicts.join(', ')}`)
      return 'failed'
    }
    if (decision.ops.length === 0) return 'not-needed'
    try {
      await settings.mutate(ns, decision.ops, descriptor.revision)
      logger?.info?.(`codex-cli: migrated route defaults through version ${toVersion}`)
      return 'migrated'
    } catch (error) {
      const code = asRecord(error)?.['code']
      if (code === 'SETTINGS_CONFLICT' && attempt < 2) continue
      logger?.warn(`codex-cli: route migration failed: ${error instanceof Error ? error.message : String(error)}`)
      return 'failed'
    }
  }
  return 'failed'
}
