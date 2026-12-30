/**
 * Bundle entry: registers the tool-free chat route backed by the local codex
 * CLI.
 *
 * @module dsh-provider-codexcli
 */
import { execFile } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import z from '@deepseek-ai/schemastery';
import { CodexAppServer } from "./appserver.js";
import { CodexChatAdapter, DEFAULT_IDLE_TIMEOUT_MS } from "./adapter.js";
import { AgentActivityRemote } from "./agent-activity-remote.js";
import { Speed, SpeedRemote } from "./speed.js";
import { liveSpeedModel } from "./speed-target.js";
import { CatalogRemote } from "./catalog-remote.js";
import { registerCommands } from "./delegation-commands.js";
import { createDelegationGateway } from "./delegation-call.js";
import { DelegationDefaultsRemote } from "./delegation-defaults-remote.js";
import { collectDelegationDefaultsWitness, createPresetLifecycleTracker } from "./delegation-defaults-witness.js";
import { AgentActivityStore, agentActivityDomain } from "./agent-activity-store.js";
import { ArchiveLinker, ArchiveLinkStore, archiveLinkDomain } from "./archive-link.js";
import { BindingStore } from "./binding-store.js";
import { randomUUID } from 'node:crypto';
import { ModelCatalog } from "./catalog.js";
import { installModelScopeGuard, ModelScopeRemote } from "./model-scope.js";
import { PlacementManager } from "./placement-manager.js";
import { AGENT_ROUTE_ID, UNIFIED_ROUTE_ID, migrateRawRouteDefaults, planRawRouteMigration, ROUTE_DEFAULTS_VERSION, } from "./route-migration.js";
import { SessionCoordinator } from "./session-coordinator.js";
import { desiredThreadTitle, ThreadTitleSync } from "./thread-title.js";
export { AGENT_ROUTE_ID, UNIFIED_ROUTE_ID, BUILT_IN_ROUTE_DEFAULTS, LEGACY_CHAT_ROUTE_ID, LEGACY_CHAT_DISPLAY_NAME, LEGACY_ROUTE_DEFAULTS_VERSION, mergeRouteDefaults, migrateRouteDefaults, planRouteDefaults, ROUTE_DEFAULTS_VERSION, routeDefaultsMigrationOps, routeDefaultsVersionOf, WORK_DISPLAY_NAME, WORK_ROUTE_ID, } from "./route-migration.js";
/** Host services this bundle requires before `apply` runs. */
export const inject = ['llm'];
/** Row id this bundle's patch declares; also the settings namespace. */
const name = 'dsh-provider-codexcli';
/** Validated schema for {@link Config}. */
export const Config = z.object({
    routes: z.dict(z.object({
        displayName: z.string(),
        // Do not materialize a default here: the reserved Agent route must tell an
        // explicit non-agent mode apart from an omitted one after interpolation.
        mode: z.union([z.const('chat'), z.const('agent')]),
        tools: z.boolean().default(false),
        serviceTier: z.string().default('default'),
    })).default({}).volatile(),
    // Missing on every profile written before v0.2.1: the schema default marks
    // it as a legacy v1 snapshot; a missing routes map inherits package defaults.
    routeDefaultsVersion: z.number().min(1).default(1)
        .description('Built-in route defaults already applied; legacy profiles omit it')
        .volatile(),
    disabledDefaultRoutes: z.array(z.string()).default([])
        .description('Built-in route ids to keep disabled, e.g. codex-cli')
        .volatile(),
    codexBin: z.string().description('codex executable; leave empty to use PATH').volatile(),
    // Also chooses where the app-server child starts; each session turn overrides its cwd
    // and runtime root with the harness workspace.
    cwd: z.string().description('Directory for starting the app-server and for calls without a session; sessions use their own').volatile(),
    modelCacheTtlMinutes: z.number().min(1).default(60).volatile(),
    // An hour, not ten minutes: a recycled binding costs a `thread/resume` at worst, but
    // the window it leaves is what turns one conversation into several in the Codex app.
    idleRecycleMinutes: z.number().min(1).default(60).volatile(),
    // Bindings are ~200 bytes each and hold no CLI-side resource: a thread lives in the
    // rollout store whether or not this map remembers it. 32 is enough that ordinary
    // session churn never evicts a conversation that is still being resumed.
    maxThreads: z.number().min(1).default(32).volatile(),
    models: z.array(z.string()).default([]).volatile(),
    refreshToken: z.number().default(0).volatile(),
    threadSection: z.string().default('DSH')
        .description('Group the Codex app files these threads under; empty leaves them unfiled')
        .volatile(),
    injectThirdPartyProfile: z.boolean().default(false)
        .description('Forward recognized third-party profile prompt sections to Codex')
        .volatile(),
});
const execFileAsync = promisify(execFile);
async function readCodexVersion(bin) {
    try {
        const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 15_000 });
        const match = /(\d+\.\d+\.\d+)/.exec(stdout);
        if (match?.[1] !== undefined)
            return match[1];
    }
    catch {
        // Falls through to the unknown marker below.
    }
    return '0.0.0';
}
/** Extract the CLI product version from an initialize userAgent, ignoring OS/client tails. */
function codexCliVersionFromUserAgent(userAgent) {
    if (typeof userAgent !== 'string')
        return undefined;
    const match = /^[^\s/]+\/(\d+\.\d+\.\d+)(?:\s|$)/.exec(userAgent.trim());
    return match?.[1];
}
/**
 * The executable to spawn for a configured `codexBin` value.
 *
 * A missing, empty, or whitespace-only setting means the binary on PATH; surrounding
 * whitespace around a real path is ignored. Kept exportable so the probe can exercise
 * this exact rule instead of grepping for it in source text.
 */
export function resolveCodexBin(value) {
    return value?.trim() || 'codex';
}
/**
 * Register one adapter instance per configured route.
 *
 * Instances must stay separate: `LlmRuntime` passes `replayState` between a
 * historical provider and the target only when both are served by the exact
 * same adapter instance, so one shared instance would hand a tool-free
 * `threadId` to a tool-bearing route.
 * @param ctx - plugin context providing `llm`.
 * @param config - validated bundle settings.
 */
export function apply(ctx, config) {
    // Registering the namespace is what puts this entry into the settings
    // document that `describe()` reports; without it the Client half cannot find
    // our values at all. `auto: false` suppresses the *auto-generated* form, which
    // is right here because the bundle ships its own Settings section.
    // The settings namespace is the loader row id, which is what configuration
    // surfaces address; the plugin name is only the fallback for a bare mount.
    const settingsNs = ctx.fiber.entry?.options.id ?? name;
    const modelScopePermits = new AsyncLocalStorage();
    installModelScopeGuard(ctx, modelScopePermits);
    const routeState = {
        registered: [],
        rejected: [],
    };
    ctx.inject(['settings'], (child) => {
        child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
        const settings = child.settings;
        if (typeof settings.describe === 'function' && typeof settings.mutate === 'function') {
            queueMicrotask(() => {
                const run = async () => {
                    const lookup = (name) => {
                        for (const target of [child, ctx]) {
                            try {
                                const value = target.get?.(name);
                                if (value !== undefined)
                                    return value;
                            }
                            catch { }
                            try {
                                const value = target[name];
                                if (value !== undefined)
                                    return value;
                            }
                            catch { }
                        }
                        return undefined;
                    };
                    const editor = lookup('configEditor');
                    const profileContext = lookup('profileContext');
                    if (editor === undefined || profileContext === undefined || ctx.fiber.entry === undefined) {
                        ctx.logger.warn('codex-cli: raw route migration services unavailable; running without persistence');
                        return;
                    }
                    try {
                        await migrateRawRouteDefaults({
                            settings,
                            editor: editor,
                            entry: ctx.fiber.entry,
                            profileContext: profileContext,
                            ns: settingsNs,
                            logger: ctx.logger,
                        });
                    }
                    catch {
                        ctx.logger.warn('codex-cli: raw route migration failed; running without persistence');
                    }
                };
                void run().catch(() => { ctx.logger.warn('codex-cli: route migration task failed'); });
            });
        }
    });
    // Adapter registration is fixed until reload. Dedicated delegation must still
    // prove builtin ownership against the current entry and volatile settings.
    function currentRoutePlan() {
        // Unversioned minimal contexts keep their exact configured map.
        const routeDefaultsVersion = config.routeDefaultsVersion?.get?.();
        if (routeDefaultsVersion === undefined)
            return undefined;
        const raw = ctx.fiber.entry?.options.config;
        return planRawRouteMigration({
            rawConfig: raw !== null && typeof raw === 'object' && !Array.isArray(raw)
                ? raw : undefined,
            effectiveConfig: {
                routes: config.routes.get(), routeDefaultsVersion,
                disabledDefaultRoutes: config.disabledDefaultRoutes?.get?.() ?? [],
            },
            layerProven: false,
            targetLayer: 'unknown',
        });
    }
    const routePlan = currentRoutePlan();
    if (routePlan !== undefined && routePlan.conflicts.length > 0) {
        ctx.logger.warn(`codex-cli: route migration conflict (${routePlan.conflicts.join(', ')}); preserving declared routes; review custom ids and select the unified v4 defaults manually`);
    }
    const routeConfig = routePlan?.runtimeRoutes ?? config.routes.get();
    const builtin = routePlan?.builtin === true;
    /**
     * Re-probe the CLI when the configuration surface asks for a refresh.
     *
     * The settings document reports its own updates, so a token bump becomes a
     * catalogue read without the plugin ever writing configuration itself.
     */
    /** The configured binary, read live: saving it must not need a reload. */
    // A blank value means "whatever is on PATH". `??` alone let the empty string through, so
    // clearing the field in the panel produced `spawn("")` — an ENOENT on every request, with
    // the panel's own hint saying the opposite.
    const configuredBin = () => resolveCodexBin(config.codexBin.get());
    let seenRefreshToken = config.refreshToken.get();
    // Bound to the token generation, not a wall-clock window: a delayed settings
    // read must still see a failed refresh instead of reporting the stale cache.
    let settingsRefresh;
    let sourceEpoch = 0;
    let lastConfiguredBin = configuredBin();
    let lastSourceBin = lastConfiguredBin;
    const instanceId = randomUUID();
    let registeredRoutes = [];
    const catalogSource = () => {
        const bin = configuredBin();
        // Read-only source evidence invalidation only: never consumes the settings-event
        // change marker and never starts/stops a child. Retirement stays in event/hot path.
        if (bin !== lastSourceBin) {
            lastSourceBin = bin;
            sourceEpoch += 1;
            settingsRefresh = undefined;
            catalog.invalidate();
        }
        const activeServer = server !== undefined && runningBin === bin ? server : undefined;
        return {
            instanceId, configuredBin: bin, sourceEpoch, server: activeServer,
            routes: registeredRoutes.map(route => ({ ...route })),
        };
    };
    const bumpSource = () => {
        sourceEpoch += 1;
        lastConfiguredBin = configuredBin();
        lastSourceBin = lastConfiguredBin;
        settingsRefresh = undefined;
        catalog.invalidate();
    };
    let scopeEpoch = 0;
    ctx.on('settings/document-updated', (ns) => {
        if (ns === settingsNs)
            scopeEpoch++;
        const bin = configuredBin();
        const sourceChanged = bin !== lastConfiguredBin;
        if (sourceChanged) {
            // Source comparison first: invalidate old evidence even when no child exists yet.
            lastConfiguredBin = bin;
            lastSourceBin = bin;
            sourceEpoch += 1;
            settingsRefresh = undefined;
            catalog.invalidate();
            if (server !== undefined || runningBin !== undefined) {
                ctx.logger.warn(`codex-cli: binary changed to "${bin}"; restarting the app-server`);
                retire(`the codex binary changed to "${bin}", so this turn was cancelled`, false);
            }
            else {
                retireStarting(`the codex binary changed to "${bin}" during startup`);
            }
        }
        if (sourceChanged) {
            seenRefreshToken = config.refreshToken.get();
            return;
        }
        const token = config.refreshToken.get();
        if (token !== seenRefreshToken) {
            seenRefreshToken = token;
            settingsRefresh = { token, promise: catalog.refresh(undefined, { background: true }) };
        }
    });
    const cwd = config.cwd.get() ?? process.cwd();
    /** The bin the running child was started with, to notice a change of setting. */
    let runningBin;
    /** Told to the turn that dies because its child was swapped underneath it. */
    const stopNotices = new WeakMap();
    const retiredInstances = new Set();
    /** Set once the plugin is being unloaded, so a start in flight cleans up after itself. */
    let disposed = false;
    let server;
    let starting;
    let speed;
    const imageReader = () => {
        try {
            const attachments = ctx.get?.('attachments');
            return attachments !== undefined && typeof attachments.readImage === 'function'
                ? attachments
                : undefined;
        }
        catch {
            return undefined;
        }
    };
    const catalog = new ModelCatalog(catalogSource, () => config.modelCacheTtlMinutes.get() * 60_000, {
        onList: (active, generation) => speed?.onList(active, generation),
        sharedBudgetMs: () => 30_000,
        defaultWaitMs: () => 6_000,
        imageTransportAvailable: () => imageReader() !== undefined,
    });
    // Read-only, owner-only catalogue Remote; degrade when the host lacks Cordis
    // service registration (minimal host), but never swallow real duplicate errors.
    if (typeof ctx.reflect?.provide === 'function') {
        // The Web transport cannot distinguish an uninstalled tool from a failed
        // settings request. Report actual plugin ownership on each Owner read.
        new CatalogRemote(ctx, () => catalog.snapshot(), () => ({
            ...routeState,
            // Registration is fixed until reload; the current configuration may no longer select it.
            builtinPlanned: currentRoutePlan()?.builtin,
            ...(builtin ? { dedicatedRegistered: !!ctx.get('codexCliDedicated') } : {}),
        }), () => {
            const bin = configuredBin();
            if (server === undefined || !server.accepting || runningBin !== bin)
                return undefined;
            return codexCliVersionFromUserAgent(server.userAgent);
        });
        new ModelScopeRemote(ctx, settingsNs, modelScopePermits);
        // One optional lifecycle tracker for preset availability; lazily read only after owner authorization.
        const delegationPresetTracker = createPresetLifecycleTracker(ctx);
        try {
            ctx.effect(() => () => delegationPresetTracker.dispose(), 'codex-cli: delegation preset tracker cleanup');
        }
        catch { }
        // Lazy owner-only witness registration: no host evidence/service is touched during apply.
        new DelegationDefaultsRemote(ctx, guard => collectDelegationDefaultsWitness({
            ctx, guard, presetTracker: delegationPresetTracker,
            readCatalog: () => catalog.snapshot(),
            readRouteState: () => routeState,
            readModels: () => config.models.get(),
        }));
    }
    /**
     * Give up the current child, remembering why.
     *
     * Shared by the settings handler and by the start-up race: both discover that the
     * child on hand is the wrong one, and both owe a running turn an explanation.
     * @param reason - appended to the failure a running turn reports.
     */
    const stopRetiredInstance = (instance, reason) => {
        stopNotices.set(instance, instance.closureNotice ?? reason);
        retiredInstances.add(instance);
        void instance.stop().catch(() => { }).finally(() => {
            if (instance.processTerminated)
                retiredInstances.delete(instance);
            else
                void instance.waitForTermination().then(() => { retiredInstances.delete(instance); });
        });
    };
    const detachDrainingInstance = (instance, reason) => {
        stopNotices.set(instance, instance.closureNotice ?? reason);
        retiredInstances.add(instance);
        void instance.waitForTermination().then(() => { retiredInstances.delete(instance); });
    };
    const retireStarting = (reason) => {
        const instance = starting?.instance;
        if (instance !== undefined) {
            starting = undefined;
            stopRetiredInstance(instance, reason);
        }
    };
    const retire = (reason, invalidateSource = true) => {
        const stale = server;
        if (invalidateSource)
            bumpSource();
        if (stale === undefined)
            return;
        if (server === stale) {
            server = undefined;
            runningBin = undefined;
        }
        stopRetiredInstance(stale, reason);
    };
    /** Lazily spawn the child so a dormant bundle costs nothing. */
    const ensureServer = async () => {
        // Hot-path source check: a changed configured bin must never reuse the old child.
        const requestedBin = configuredBin();
        if (server !== undefined && server.running && !server.accepting && server.isolatedReason !== undefined) {
            const draining = server;
            ctx.logger.warn('codex-cli: app-server isolated after a timed-out acknowledgement; starting a fresh instance while admitted work drains');
            server = undefined;
            runningBin = undefined;
            sourceEpoch += 1;
            lastConfiguredBin = requestedBin;
            lastSourceBin = requestedBin;
            settingsRefresh = undefined;
            catalog.invalidate();
            detachDrainingInstance(draining, draining.isolatedReason ?? 'the app-server was isolated after a timeout');
        }
        if (server !== undefined && runningBin !== requestedBin) {
            ctx.logger.warn(`codex-cli: configured binary changed to "${requestedBin}"; recycling the app-server`);
            retire(`the codex binary changed to "${requestedBin}", so this turn was cancelled`);
        }
        // A child that has exited cannot answer anything: retire it and advance source.
        if (server !== undefined && !server.running) {
            ctx.logger.warn('codex-cli: the app-server is gone; starting a new one');
            retire('the codex app-server is no longer running');
        }
        if (server !== undefined && runningBin === requestedBin && server.accepting)
            return server;
        if (disposed)
            throw new Error('codex-cli: the plugin is shutting down');
        for (let attempt = 0; attempt < 2; attempt += 1) {
            if (disposed)
                break;
            const bin = configuredBin();
            // Re-check a ready child at every loop entry: an old task may have completed
            // after another task already published the current source.
            if (server !== undefined && runningBin === bin && server.accepting)
                return server;
            const epoch = sourceEpoch;
            let task = starting;
            if (task !== undefined && (task.epoch !== epoch || task.bin !== bin)) {
                retireStarting(`the startup attempt for "${task.bin}" was superseded`);
            }
            if (task === undefined || task.epoch !== epoch || task.bin !== bin) {
                const newTask = {
                    epoch, bin, promise: Promise.resolve(),
                };
                newTask.promise = (async () => {
                    const current = () => !disposed && sourceEpoch === epoch && configuredBin() === bin;
                    let instance;
                    try {
                        const version = await readCodexVersion(bin);
                        if (!current())
                            return;
                        instance = new CodexAppServer({ bin, cwd, logger: ctx.logger, clientVersion: version, onIsolated: (reason) => {
                                if (server !== instance || instance === undefined)
                                    return;
                                server = undefined;
                                runningBin = undefined;
                                sourceEpoch += 1;
                                lastConfiguredBin = configuredBin();
                                lastSourceBin = lastConfiguredBin;
                                settingsRefresh = undefined;
                                catalog.invalidate();
                                detachDrainingInstance(instance, reason);
                            } });
                        newTask.instance = instance;
                        instance.onNotification((method) => {
                            if (server === instance && (method === 'account/updated' || method === 'account/login/completed'))
                                speed?.invalidate();
                            if (method === 'transport/closed') {
                                const wasCurrent = instance !== undefined && server === instance;
                                if (wasCurrent) {
                                    server = undefined;
                                    runningBin = undefined;
                                    sourceEpoch += 1;
                                    lastConfiguredBin = configuredBin();
                                    lastSourceBin = lastConfiguredBin;
                                    settingsRefresh = undefined;
                                    catalog.invalidate();
                                }
                                if (instance !== undefined)
                                    stopRetiredInstance(instance, instance.closureNotice ?? (wasCurrent ? 'the codex app-server exited' : 'an isolated app-server closed'));
                            }
                        });
                        await instance.start();
                        if (disposed) {
                            await instance.stop();
                            return;
                        }
                        if (!current() || !instance.accepting) {
                            await instance.stop().catch(() => { });
                            return;
                        }
                        server = instance;
                        runningBin = bin;
                        if (starting?.instance === instance)
                            starting.instance = undefined;
                        stopNotices.delete(instance);
                        ctx.logger.debug(`codex-cli: app-server ready (${instance.userAgent ?? 'no user agent'})`);
                        await catalog.refresh(undefined, { background: true });
                        if (!current() && server === instance) {
                            server = undefined;
                            runningBin = undefined;
                            await instance.stop().catch(() => { });
                        }
                    }
                    catch (error) {
                        if (instance !== undefined && server !== instance)
                            await instance.stop().catch(() => { });
                        throw error;
                    }
                })().finally(() => {
                    if (starting === newTask)
                        starting = undefined;
                });
                starting = newTask;
                task = newTask;
            }
            try {
                await task.promise;
            }
            catch (error) {
                // Preserve current-generation startup failures (including typed codes such as
                // INVALID_CONFIG); retry only when a source change invalidated this attempt.
                if (!disposed && sourceEpoch === epoch && configuredBin() === bin)
                    throw error;
                continue;
            }
            const ready = server;
            if (ready !== undefined && ready.accepting && runningBin === configuredBin())
                return ready;
            if (ready !== undefined && runningBin !== configuredBin()) {
                retire(`the codex binary changed to "${configuredBin()}", so this turn was cancelled`);
            }
        }
        throw new Error('codex-cli: app-server failed to start');
    };
    const routes = Object.entries(routeConfig);
    const profiles = [];
    let warnedReservedMode = false;
    for (const [provider, route] of routes) {
        // Schema validation preserves whether `mode` was declared, so the resolved
        // value distinguishes an explicit non-agent mode from an omitted one even
        // when a dynamic expression produced the row, table, or root config.
        if (provider === AGENT_ROUTE_ID && route.mode !== undefined && route.mode !== 'agent') {
            if (!warnedReservedMode) {
                warnedReservedMode = true;
                ctx.logger.warn('codex-cli: route "codex-cli-agent" has an explicit non-agent mode; refusing to register the reserved delegation route');
            }
            routeState.rejected.push({ provider: AGENT_ROUTE_ID, reason: 'reserved-agent-mode' });
            continue;
        }
        profiles.push({
            provider,
            builtin: builtin && provider === UNIFIED_ROUTE_ID,
            displayName: route.displayName,
            serviceTier: route.serviceTier,
            // The reserved id has an execution identity as well as a name: schema
            // defaults must never turn a customised Agent entry into a chat route.
            mode: provider === AGENT_ROUTE_ID ? 'agent' : route.mode ?? 'chat',
        });
    }
    registeredRoutes = profiles.map(profile => ({ provider: profile.provider, mode: profile.mode === 'agent' ? 'agent' : 'chat' }));
    const hasActivity = profiles.length > 0;
    // The reader picks one of three file policies in the conversation; the harness keeps it
    // per session and enforces it on its own tools. Reading it here is what makes the choice
    // mean the same thing on this route instead of being silently overridden.
    let sessionSurface;
    let sessionIdentity;
    let sessionRole;
    let sessionTurn;
    let sessionTitle;
    let delegation;
    ctx.inject(['sessions', 'sandboxPolicy'], (scope) => {
        sessionIdentity = id => scope.sessions.get(id);
        sessionRole = (sessionId) => {
            if (sessionId === undefined)
                return undefined;
            const session = scope.sessions.get(sessionId);
            if (session === undefined)
                return undefined;
            return session.header.origin ?? 'ordinary';
        };
        sessionSurface = (sessionId) => {
            if (sessionId === undefined)
                return undefined;
            const session = scope.sessions.get(sessionId);
            if (session === undefined)
                return undefined;
            // Keep this hot path on the small local service interface rather than importing
            // the package's full declaration graph; the returned fields are narrowed here.
            const service = scope.get('sandboxPolicy');
            const resolved = service?.resolve({ session });
            if (resolved === undefined)
                return undefined;
            const mode = resolved.mode;
            if (mode !== 'read-only' && mode !== 'workspace-write' && mode !== 'danger-full-access')
                return undefined;
            // `workspaceRoot` is the session's own directory — the same root the harness enforces
            // on its tools, and the one its own text tells the model about. Reading it here keeps
            // the CLI in the same tree instead of the deployment directory.
            const cwd = resolved.workspaceRoot;
            if (typeof cwd !== 'string' || cwd.length === 0)
                return undefined;
            return { mode, cwd };
        };
        sessionTurn = (sessionId) => {
            if (sessionId === undefined)
                return undefined;
            const session = scope.sessions.get(sessionId);
            if (session === undefined)
                return undefined;
            const agents = scope.get('agents');
            try {
                const boundary = agents?.turnBoundaryOf(session);
                const turn = boundary?.lastTurn;
                return boundary?.openTurnStartSeq !== null && boundary?.openTurnStartSeq !== undefined
                    && typeof turn === 'number' && Number.isInteger(turn) && turn > 0 ? turn : undefined;
            }
            catch {
                return undefined;
            }
        };
        sessionTitle = (sessionId) => {
            const session = scope.sessions.get(sessionId);
            if (session === undefined)
                return undefined;
            const projections = scope.get('sessionProjections');
            try {
                return desiredThreadTitle(session, projections === undefined ? undefined : {
                    getProjections: keys => ({ values: projections.getProjections(session, keys).values }),
                });
            }
            catch {
                return undefined;
            }
        };
        ctx.on('session/event', (session, event) => {
            const titleEvent = event;
            if (titleEvent.type !== 'session/title' || (session.header.origin ?? 'ordinary') !== 'ordinary')
                return;
            const title = typeof titleEvent.data?.title === 'string' ? titleEvent.data.title.trim() : '';
            const source = titleEvent.data?.source;
            if (title)
                titleSync.observeTitle(session.id, title, source?.kind === 'user');
        }, { global: true });
        ctx.on('session/disposed', (session) => { titleSync.forget(session.id); }, { global: true });
    });
    // One plugin-wide store and coordinator own every durable commit, the shared
    // session gate and cross-adapter attempted-dirty state.
    const bindingStore = new BindingStore();
    const sessionCoordinator = new SessionCoordinator(bindingStore);
    const titleSync = new ThreadTitleSync(() => server, ctx.logger, sessionId => adapters[profiles.findIndex(profile => profile.builtin)]?.committedThreadId(sessionId));
    // Step 20: one process-local epoch for effective threadSection changes only.
    const normalizeSection = (value) => typeof value === 'string' ? value.trim() : '';
    let lastSectionName = '';
    let sectionEpoch = 0;
    let sectionHealthy = false;
    try {
        lastSectionName = normalizeSection(config.threadSection.get());
        sectionHealthy = true;
    }
    catch {
        sectionHealthy = false;
        sectionEpoch += 1;
    }
    const readSectionState = () => {
        try {
            const name = normalizeSection(config.threadSection.get());
            if (!sectionHealthy) {
                sectionHealthy = true;
                sectionEpoch += 1;
            }
            if (name !== lastSectionName) {
                lastSectionName = name;
                sectionEpoch += 1;
            }
            return { name, epoch: sectionEpoch, usable: true };
        }
        catch {
            if (sectionHealthy) {
                sectionHealthy = false;
                sectionEpoch += 1;
            }
            return { name: '', epoch: sectionEpoch, usable: false };
        }
    };
    try {
        const events = ctx;
        events.on?.('loader/volatile-update', () => { readSectionState(); });
    }
    catch { /* simplified hosts rely on getter re-reads at capture/check */ }
    const placementManager = new PlacementManager({
        store: bindingStore,
        coordinator: sessionCoordinator,
        logger: ctx.logger,
        scopeName: () => readSectionState().name,
    });
    let activityStore;
    const activityWarning = (error) => {
        ctx.logger.warn(`codex-cli: agent activity unavailable: ${error instanceof Error ? error.message : String(error)}`);
    };
    const activity = {
        startTurn: input => { void activityStore?.startTurn(input).catch(activityWarning); },
        step: input => {
            if (!activityStore)
                return false;
            void activityStore.applyStep(input).catch(activityWarning);
        },
        finishTurn: input => { void activityStore?.finishTurn(input).catch(activityWarning); },
    };
    // Activity is independent of answer selection. Minimal hosts can still answer.
    if (hasActivity && typeof ctx.provide === 'function') {
        ctx.inject(['storageDomain'], (scope) => {
            let closed = false;
            let instance;
            const opening = scope.storageDomain.open(agentActivityDomain);
            scope.effect(() => async () => {
                closed = true;
                activityStore = undefined;
                await opening.then(async (domain) => {
                    if (instance !== undefined)
                        await instance.flush();
                    await domain.close();
                }).catch(() => { });
            }, 'codex-cli: agent activity domain');
            void opening.then((domain) => {
                if (closed) {
                    void domain.close().catch(() => { });
                    return;
                }
                instance = new AgentActivityStore(domain, ctx.logger);
                activityStore = instance;
            }).catch(error => {
                ctx.logger.warn('codex-cli: agent activity storage is unavailable');
                ctx.logger.warn(error);
            });
        });
        new AgentActivityRemote(ctx, () => activityStore);
    }
    const adapters = [];
    let ready = Promise.resolve();
    for (const profile of profiles) {
        if (routeConfig[profile.provider]?.tools === true) {
            // The tool route is not in this release; refuse loudly rather than silently
            // running a chat-shaped thread under a tools label.
            ctx.logger.warn(`codex-cli: route "${profile.provider}" requests tools, which this release does not implement; registering it as tool-free`);
        }
        const adapter = new CodexChatAdapter(profile, () => server, catalog, {
            // Getters, not snapshots: a settings write updates these volatile
            // references in place, so the change applies without a reload.
            cwd: () => config.cwd.get() ?? process.cwd(),
            idleRecycleMs: () => config.idleRecycleMinutes.get() * 60_000,
            maxThreads: () => config.maxThreads.get(),
            enabledModels: () => config.models.get(),
            speed: () => speed,
            threadSection: () => readSectionState().name,
            threadSectionState: () => readSectionState(),
            injectThirdPartyProfile: () => config.injectThirdPartyProfile.get(),
            sessionCoordinator,
            placementManager,
            bindingsReady: () => ready,
            sessionSurface: (sessionId) => sessionSurface?.(sessionId),
            sessionIdentity: id => sessionIdentity?.(id),
            sessionRole: (sessionId) => sessionRole?.(sessionId),
            sessionTurn: (sessionId) => sessionTurn?.(sessionId),
            sessionTitle: (sessionId) => sessionTitle?.(sessionId),
            delegation: (sessionId, ownsTurn) => delegation?.(sessionId, ownsTurn),
            ...profile.builtin ? { titleSync } : {},
            activity,
            ensureServer,
            pendingSettingsRefresh: () => settingsRefresh?.promise,
            clearSettingsRefresh: promise => { if (settingsRefresh?.promise === promise)
                settingsRefresh = undefined; },
            serverStopNotice: (instance) => instance === undefined ? undefined : stopNotices.get(instance),
            imageReader: () => imageReader(),
        }, DEFAULT_IDLE_TIMEOUT_MS, ctx.logger);
        adapters.push(adapter);
        ctx.effect(() => {
            const dispose = ctx.llm.registerAdapter([profile.provider], adapter);
            routeState.registered.push({
                provider: profile.provider, displayName: profile.displayName,
                mode: profile.mode === 'agent' ? 'agent' : 'chat',
                ...(profile.builtin ? { builtin: true } : {}),
            });
            return dispose;
        }, `codex-cli: route ${profile.provider}`);
    }
    // DSH archive / restore follow-up for currently managed Codex threads
    // (v0.3.13). Follow the activity domain's lifecycle: the storage scope is
    // awaited by ctx.inject (it may arrive after apply), and owns the linker,
    // host-event subscriptions and cleanup together. No startup scan or polling.
    if (hasActivity && typeof ctx.provide === 'function') {
        ctx.inject(['storageDomain'], (scope) => {
            let closed = false;
            let archiveRecords;
            const opening = scope.storageDomain.open(archiveLinkDomain);
            const recordsReady = opening.then((domain) => {
                if (closed)
                    return undefined;
                try {
                    archiveRecords = new ArchiveLinkStore(domain);
                    return archiveRecords;
                }
                catch (error) {
                    ctx.logger.warn(`codex-cli: archive link storage could not be read: ${error instanceof Error ? error.message : String(error)}`);
                    return undefined;
                }
            }, (error) => {
                ctx.logger.warn(`codex-cli: archive link storage unavailable: ${error instanceof Error ? error.message : String(error)}`);
                return undefined;
            });
            const linker = new ArchiveLinker({
                store: bindingStore,
                coordinator: sessionCoordinator,
                placement: placementManager,
                adapters: () => adapters,
                ensureServer: () => ensureServer(),
                records: async () => await recordsReady,
                host: {
                    liveHeader: (id) => {
                        try {
                            const sessions = ctx.get?.('sessions');
                            const session = sessions?.get?.(id);
                            return session?.header;
                        }
                        catch {
                            return undefined;
                        }
                    },
                    storedHeader: async (id) => {
                        const persistence = ctx.get?.('sessionPersistence');
                        if (persistence === undefined || typeof persistence.stat !== 'function')
                            throw new Error('session persistence unavailable');
                        return (await persistence.stat(id))?.header;
                    },
                    descendants: async (rootId) => {
                        const subagents = ctx.get?.('subagents');
                        if (subagents === undefined || typeof subagents.listDescendants !== 'function')
                            throw new Error('subagent catalog unavailable');
                        return await subagents.listDescendants(rootId);
                    },
                    archivedSessionIds: () => {
                        try {
                            const registry = ctx.get?.('workspaceRegistry');
                            const ids = registry?.archivedSessionIds;
                            return Array.isArray(ids) ? ids : undefined;
                        }
                        catch {
                            return undefined;
                        }
                    },
                    agentStatus: (id) => {
                        try {
                            const agents = ctx.get?.('agents');
                            const status = agents?.get?.(id)?.status;
                            return typeof status === 'string' ? status : undefined;
                        }
                        catch {
                            return undefined;
                        }
                    },
                    sectionState: () => readSectionState(),
                },
                logger: ctx.logger,
            });
            // Host events dispatch from the plugin's root Cordis context.
            const events = ctx;
            events.on?.('workspace/session-archived', (payload) => {
                const sessionId = payload?.sessionId;
                if (typeof sessionId === 'string' && sessionId.length > 0)
                    linker.onArchived(sessionId);
            }, { global: true });
            events.on?.('workspace/session-unarchiving', (payload) => {
                const sessionId = payload?.sessionId;
                if (typeof sessionId !== 'string' || sessionId.length === 0)
                    return undefined;
                return linker.onUnarchiving(sessionId);
            }, { global: true });
            scope.effect(() => async () => {
                closed = true;
                await linker.stop();
                archiveRecords = undefined;
                await opening.then(async (domain) => { await domain.close(); }).catch(() => { });
            }, 'codex-cli: archive link domain');
        });
    }
    if (profiles.length > 0) {
        const adaptersByProvider = new Map(profiles.map((profile, index) => [profile.provider, adapters[index]]));
        ctx.on('llm/stream', (options, next) => {
            const adapter = options.provider === undefined ? undefined : adaptersByProvider.get(options.provider);
            if (adapter === undefined)
                return next();
            const refusal = adapter.preflightRawRequest(options);
            if (refusal === undefined)
                return next();
            return (async function* () {
                const failure = refusal.failure;
                yield {
                    type: 'finish',
                    reason: failure.code === 'ABORTED' ? { kind: 'aborted', failure } : { kind: 'error', failure },
                };
            })();
        });
    }
    // The optional delegation row depends on this actual registration, not just a matching id.
    if (builtin && typeof ctx.provide === 'function') {
        const source = {
            commandChecks: new WeakMap(),
            snapshot: () => {
                if (!currentRoutePlan()?.builtin) {
                    throw new Error('Codex CLI built-in route disabled or changed; restore it and reload DSH before delegating.');
                }
                return { catalog: catalog.snapshot(), models: config.models.get(), scopeEpoch };
            },
        };
        ctx.provide('codexCliBuiltin', source);
        const adapter = adapters[profiles.findIndex(profile => profile.builtin)];
        ctx.inject(['agents', 'sessions', 'tools', 'subagents', 'llm'], scope => {
            const gateway = createDelegationGateway(scope, source);
            const resolve = (sessionId, ownsTurn) => gateway.begin(sessionId, ownsTurn);
            delegation = resolve;
            scope.effect(() => () => { if (delegation === resolve)
                delegation = undefined; });
        });
        ctx.inject(['profileContext', 'typertGateway', 'agents', 'sessions'], scope => {
            const dir = scope.get?.('profileContext')?.dir;
            if (!dir || !isAbsolute(dir) || !scope.get('typertGateway'))
                return;
            const live = new Speed(dir, catalog, () => {
                if (disposed || speed !== live || !currentRoutePlan()?.builtin)
                    return;
                return { server: catalogSource().server, models: config.models.get(), scopeEpoch };
            }, (id, active, prepared) => {
                const thread = adapter.speedThread(id, active);
                if (thread && !prepared && (!thread.cwd || thread.cwd !== sessionSurface?.(id)?.cwd))
                    return { threadId: thread.threadId };
                return thread;
            }, session => liveSpeedModel(scope, session));
            speed = live;
            new SpeedRemote(scope, live);
            scope.effect(() => () => { if (speed === live)
                speed = undefined; });
        });
        ctx.inject(['commands', 'agents', 'sessions', 'tools', 'subagents', 'typertGateway'], scope => {
            if (scope.commands)
                registerCommands(scope, source);
        });
    }
    // The Host rejects an empty directory; an explicitly disabled/empty route
    // set is valid configuration and simply contributes no configurable rows.
    if (profiles.length > 0) {
        ctx.effect(() => ctx.llm.registerConfigurableProviders(profiles.map(profile => ({
            provider: profile.provider,
            displayName: profile.displayName,
            settingsNs,
            settingsPath: ['routes', profile.provider],
            // The route ships with defaults, so it is the adapter's own, not a route
            // that only configuration introduced. `declared: true` means the latter and
            // makes the page treat the row as a user-added candidate.
            declared: false,
            // Authentication lives entirely in the CLI; nothing to sign in to here.
            nativeAuth: { env: [], oauth: false },
        }))), 'codex-cli: provider directory');
    }
    // Bindings outlive this process (idle age never expires them under 09a A).
    // The store normalizes legacy/invalid placement without overwriting an unreadable file.
    ready = bindingStore.load().then(loaded => {
        for (const adapter of adapters)
            adapter.importBindings(loaded.bindings);
        if (Object.keys(loaded.bindings).length > 0) {
            ctx.logger.debug(`codex-cli: restored ${Object.keys(loaded.bindings).length} thread binding(s)`);
        }
        if (!loaded.storeReadable) {
            ctx.logger.warn('codex-cli: binding store is unreadable; session turns are blocked until the file is repaired');
        }
        else if (loaded.placementStatus === 'invalid' || loaded.placementStatus === 'unknown_version'
            || loaded.placementStatus === 'read_failed') {
            ctx.logger.warn(`codex-cli: placement state is ${loaded.placementStatus}; management is disabled and its raw value is preserved`);
        }
    }).catch((error) => {
        ctx.logger.warn('codex-cli: could not load binding store');
        ctx.logger.warn(error);
    });
    ctx.effect(() => () => {
        bindingStore.close();
        void bindingStore.flush().then((ack) => {
            if (!ack.ok && ack.code !== 'not_loaded' && ack.code !== 'closed' && ack.code !== 'unavailable') {
                ctx.logger.warn(`codex-cli: final binding flush failed (${ack.code})`);
            }
        }).catch((error) => {
            ctx.logger.warn('codex-cli: final binding flush failed');
            ctx.logger.warn(error);
        });
    }, 'codex-cli: persist thread bindings');
    if (profiles.length > 0) {
        // Warm the child and the catalog once, so the first user turn does not pay
        // cold start. Failures stay logged instead of blocking activation.
        void ensureServer().catch((error) => {
            ctx.logger.warn('codex-cli: app-server did not start during activation');
            ctx.logger.warn(error);
        });
        ctx.effect(() => {
            // A fixed beat, not the TTL: the TTL is a live setting, and rebuilding the timer
            // on every save would be a second copy of the same state.
            const timer = setInterval(() => {
                // Bringing the child back is part of the tick: a stopped or crashed process must
                // not leave the route serving an empty catalogue forever.
                void ensureServer().then(() => catalog.refreshIfStale()).catch(() => { });
            }, 15_000);
            timer.unref?.();
            return () => { clearInterval(timer); };
        }, 'codex-cli: catalog refresh');
    }
    ctx.effect(() => () => {
        disposed = true;
        sourceEpoch += 1;
        catalog.invalidate();
        settingsRefresh = undefined;
        const instance = server;
        server = undefined;
        if (instance !== undefined) {
            stopNotices.set(instance, 'the plugin is shutting down');
            retiredInstances.add(instance);
        }
        retireStarting('the plugin is shutting down');
        for (const retired of retiredInstances)
            void retired.stop().catch(() => { });
        runningBin = undefined;
        if (instance !== undefined)
            void instance.stop();
    }, 'codex-cli: app-server shutdown');
    // No credential is ever resolved here: the route reports `nativeAuth` with an
    // empty environment so the Models page never offers one.
}
