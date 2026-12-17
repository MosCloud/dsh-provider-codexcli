/**
 * Versioned built-in route defaults and profile migration.
 *
 * DSH profile blocks replace bundle blocks, so an older explicit `routes`
 * snapshot can mask newer built-ins. v3 also renames the original Chat route
 * to Work without changing its execution semantics or touching Agent.
 */

import { isDeepStrictEqual } from 'node:util'
import type { RouteMode } from './adapter.ts'

/** First released built-in table: old profiles without a marker are treated as this. */
export const LEGACY_ROUTE_DEFAULTS_VERSION = 1
/** Current built-in table and route-name generation. */
export const ROUTE_DEFAULTS_VERSION = 3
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
export const BUILT_IN_ROUTE_DEFAULTS: readonly BuiltInRouteDefault[] = Object.freeze([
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

export type RouteMigrationResult = 'migrated' | 'not-needed' | 'unavailable' | 'failed'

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
  for (const entry of BUILT_IN_ROUTE_DEFAULTS) {
    if (entry.sinceVersion <= fromVersion || entry.sinceVersion > toVersion) continue
    if (disabledDefaultRoutes.includes(entry.id)) continue
    if (Object.hasOwn(routes, entry.id)) continue
    merged[entry.id] = { ...entry.config }
  }
  return merged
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

/** Pure path operations for one migration decision; empty means no write is needed. */
export function routeDefaultsMigrationOps(
  descriptor: RouteSettingsDescriptorLike,
  toVersion: number = ROUTE_DEFAULTS_VERSION,
  options: RouteMigrationOptions = {},
): SettingsPathOpLike[] {
  return migrationDecision(descriptor, toVersion, options).ops as SettingsPathOpLike[]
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
