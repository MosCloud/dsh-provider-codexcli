/**
 * Versioned built-in route defaults and the one-time profile migration.
 *
 * DSH profiles may contain an explicit `routes` snapshot from an older plugin
 * version. Patch layering keeps that user snapshot over the bundle defaults, so
 * adding a route only to `cordis.patch.yml` is invisible after an upgrade.
 * This module merges new built-ins into the runtime view immediately and asks
 * the settings service to persist the same merge atomically.
 */
/** First released built-in table: old profiles without a marker are treated as this. */
export const LEGACY_ROUTE_DEFAULTS_VERSION = 1;
/** Current built-in table. Bump when a new bundled route default is introduced. */
export const ROUTE_DEFAULTS_VERSION = 2;
/**
 * Code-owned defaults. A route is introduced at one version and never
 * re-added after that version, so an explicit deletion at the current version
 * remains authoritative. `disabledDefaultRoutes` additionally protects a
 * legacy or custom profile that wants to opt out of a specific built-in.
 */
export const BUILT_IN_ROUTE_DEFAULTS = Object.freeze([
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
]);
function asRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value
        : undefined;
}
/** Normalize the schema/default view of the persisted marker; anything malformed is legacy. */
export function routeDefaultsVersionOf(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1
        ? value
        : LEGACY_ROUTE_DEFAULTS_VERSION;
}
/**
 * Merge built-in routes introduced after `fromVersion`, never replacing an
 * explicit route with the same id. Unknown/disabled ids are ignored and the
 * input map is never mutated.
 */
export function mergeRouteDefaults(routes, fromVersion, disabledDefaultRoutes = [], toVersion = ROUTE_DEFAULTS_VERSION) {
    const merged = { ...routes };
    for (const entry of BUILT_IN_ROUTE_DEFAULTS) {
        if (entry.sinceVersion <= fromVersion || entry.sinceVersion > toVersion)
            continue;
        if (disabledDefaultRoutes.includes(entry.id))
            continue;
        if (Object.hasOwn(routes, entry.id))
            continue;
        merged[entry.id] = { ...entry.config };
    }
    return merged;
}
/** Pure path operations for one migration decision; empty means no write is needed. */
export function routeDefaultsMigrationOps(descriptor, toVersion = ROUTE_DEFAULTS_VERSION) {
    const user = asRecord(descriptor.user);
    const hasUserRoutes = user !== undefined && Object.hasOwn(user, 'routes');
    const explicit = user !== undefined && Object.hasOwn(user, 'routeDefaultsVersion')
        ? routeDefaultsVersionOf(user['routeDefaultsVersion'])
        : undefined;
    // A profile that never overrides routes inherits the current bundle defaults.
    if (explicit === undefined && !hasUserRoutes)
        return [];
    const fromVersion = explicit ?? LEGACY_ROUTE_DEFAULTS_VERSION;
    if (fromVersion >= toVersion)
        return [];
    const value = asRecord(descriptor.value);
    const routes = asRecord(value?.['routes']) ?? {};
    const disabled = Array.isArray(value?.['disabledDefaultRoutes'])
        ? value['disabledDefaultRoutes'].filter((entry) => typeof entry === 'string')
        : [];
    const merged = mergeRouteDefaults(routes, fromVersion, disabled, toVersion);
    const ops = [];
    for (const entry of BUILT_IN_ROUTE_DEFAULTS) {
        if (!Object.hasOwn(merged, entry.id) || Object.hasOwn(routes, entry.id))
            continue;
        ops.push({ op: 'set', path: ['routes', entry.id], value: { ...entry.config } });
    }
    ops.push({ op: 'set', path: ['routeDefaultsVersion'], value: toVersion });
    return ops;
}
/**
 * Persist the route-default migration once. A concurrent settings edit causes
 * a bounded re-read; any other failure is reported and never blocks plugin load.
 */
export async function migrateRouteDefaults(settings, ns, logger, toVersion = ROUTE_DEFAULTS_VERSION) {
    if (settings === undefined || typeof settings.describe !== 'function' || typeof settings.mutate !== 'function') {
        return 'unavailable';
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
        let descriptor;
        try {
            descriptor = settings.describe().find(entry => entry.ns === ns);
        }
        catch (error) {
            logger?.warn(`codex-cli: route defaults migration could not read settings: ${error instanceof Error ? error.message : String(error)}`);
            return 'failed';
        }
        if (descriptor === undefined)
            return 'unavailable';
        const ops = routeDefaultsMigrationOps(descriptor, toVersion);
        if (ops.length === 0)
            return 'not-needed';
        try {
            await settings.mutate(ns, ops, descriptor.revision);
            logger?.info?.(`codex-cli: migrated built-in route defaults through version ${toVersion}`);
            return 'migrated';
        }
        catch (error) {
            const code = asRecord(error)?.['code'];
            if (code === 'SETTINGS_CONFLICT' && attempt < 2)
                continue;
            logger?.warn(`codex-cli: route defaults migration failed: ${error instanceof Error ? error.message : String(error)}`);
            return 'failed';
        }
    }
    return 'failed';
}
