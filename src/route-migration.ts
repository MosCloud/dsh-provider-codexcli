/**
 * Versioned built-in route defaults and the one-time profile migration.
 *
 * DSH profiles may contain an explicit `routes` snapshot from an older plugin
 * version. Patch layering keeps that user snapshot over the bundle defaults, so
 * adding a route only to `cordis.patch.yml` is invisible after an upgrade.
 * This module merges new built-ins into the runtime view immediately and asks
 * the settings service to persist the same merge atomically.
 */

import type { RouteMode } from './adapter.ts'

/** First released built-in table: old profiles without a marker are treated as this. */
export const LEGACY_ROUTE_DEFAULTS_VERSION = 1
/** Current built-in table. Bump when a new bundled route default is introduced. */
export const ROUTE_DEFAULTS_VERSION = 2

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
 * Code-owned defaults. A route is introduced at one version and never
 * re-added after that version, so an explicit deletion at the current version
 * remains authoritative. `disabledDefaultRoutes` additionally protects a
 * legacy or custom profile that wants to opt out of a specific built-in.
 */
export const BUILT_IN_ROUTE_DEFAULTS: readonly BuiltInRouteDefault[] = Object.freeze([
  {
    id: 'codex-cli-chat',
    sinceVersion: 1,
    config: Object.freeze({
      displayName: 'OpenAI (Codex CLI) · Chat',
      mode: 'chat',
      tools: false,
      serviceTier: 'default',
    }),
  },
  {
    id: 'codex-cli-agent',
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

export type RouteMigrationResult = 'migrated' | 'not-needed' | 'unavailable' | 'failed'

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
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

/** Pure path operations for one migration decision; empty means no write is needed. */
export function routeDefaultsMigrationOps(
  descriptor: RouteSettingsDescriptorLike,
  toVersion: number = ROUTE_DEFAULTS_VERSION,
  options: RouteMigrationOptions = {},
): SettingsPathOpLike[] {
  const user = asRecord(descriptor.user)
  const descriptorRoutesDeclared = user !== undefined && Object.hasOwn(user, 'routes')
  // A re-read after conflict reflects newer user intent: once it explicitly
  // declares routes, the startup snapshot must not override that declaration.
  const routesDeclared = descriptorRoutesDeclared || options.routesDeclared === true
  const explicit = user !== undefined && Object.hasOwn(user, 'routeDefaultsVersion')
    ? routeDefaultsVersionOf(user['routeDefaultsVersion'])
    : undefined
  // A current-version profile that explicitly declared routes stays authoritative.
  if (routesDeclared && explicit !== undefined && explicit >= toVersion) return []
  // DSH replaces the bundle config block with the profile block. If the raw
  // profile omitted `routes`, schema defaults produce {}, so start from the
  // complete built-in table rather than treating absence as an empty snapshot.
  const fromVersion = routesDeclared ? (explicit ?? LEGACY_ROUTE_DEFAULTS_VERSION) : 0

  const value = asRecord(descriptor.value)
  const routes = asRecord(value?.['routes']) ?? {}
  const disabled = Array.isArray(value?.['disabledDefaultRoutes'])
    ? value['disabledDefaultRoutes'].filter((entry): entry is string => typeof entry === 'string')
    : []
  const merged = mergeRouteDefaults(routes as Record<string, RouteDefaultConfig>, fromVersion, disabled, toVersion)
  const ops: SettingsPathOpLike[] = []
  for (const entry of BUILT_IN_ROUTE_DEFAULTS) {
    if (!Object.hasOwn(merged, entry.id) || Object.hasOwn(routes, entry.id)) continue
    ops.push({ op: 'set', path: ['routes', entry.id], value: { ...entry.config } })
  }
  if (explicit === undefined || explicit < toVersion) {
    ops.push({ op: 'set', path: ['routeDefaultsVersion'], value: toVersion })
  }
  return ops
}

/**
 * Persist the route-default migration once. A concurrent settings edit causes
 * a bounded re-read; any other failure is reported and never blocks plugin load.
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
      logger?.warn(`codex-cli: route defaults migration could not read settings: ${error instanceof Error ? error.message : String(error)}`)
      return 'failed'
    }
    if (descriptor === undefined) return 'unavailable'
    const ops = routeDefaultsMigrationOps(descriptor, toVersion, options)
    if (ops.length === 0) return 'not-needed'
    try {
      await settings.mutate(ns, ops, descriptor.revision)
      logger?.info?.(`codex-cli: migrated built-in route defaults through version ${toVersion}`)
      return 'migrated'
    } catch (error) {
      const code = asRecord(error)?.['code']
      if (code === 'SETTINGS_CONFLICT' && attempt < 2) continue
      logger?.warn(`codex-cli: route defaults migration failed: ${error instanceof Error ? error.message : String(error)}`)
      return 'failed'
    }
  }
  return 'failed'
}
