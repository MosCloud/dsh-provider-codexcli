/**
 * Bundle entry: registers the tool-free chat route backed by the local codex
 * CLI.
 *
 * @module dsh-provider-codexcli
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-settings'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

import { CodexAppServer } from './appserver.ts'
import { CodexChatAdapter, DEFAULT_IDLE_TIMEOUT_MS } from './adapter.ts'
import type { RouteMode, RouteProfile } from './adapter.ts'
import type { AgentActivitySink } from './agent-activity.ts'
import { AgentActivityRemote } from './agent-activity-remote.ts'
import { AgentActivityStore, agentActivityDomain } from './agent-activity-store.ts'
import { BindingStore } from './binding-store.ts'
import { ModelCatalog } from './catalog.ts'
import { PlacementManager } from './placement-manager.ts'
import {
  AGENT_ROUTE_ID,
  LEGACY_CHAT_ROUTE_ID,
  migrateRouteDefaults,
  planRouteDefaults,
  ROUTE_DEFAULTS_VERSION,
  routeDefaultsVersionOf,
  type RouteMigrationLogger,
  type RouteSettingsLike,
} from './route-migration.ts'
import { SessionCoordinator } from './session-coordinator.ts'

export {
  AGENT_ROUTE_ID,
  BUILT_IN_ROUTE_DEFAULTS,
  LEGACY_CHAT_ROUTE_ID,
  LEGACY_CHAT_DISPLAY_NAME,
  LEGACY_ROUTE_DEFAULTS_VERSION,
  mergeRouteDefaults,
  migrateRouteDefaults,
  planRouteDefaults,
  ROUTE_DEFAULTS_VERSION,
  routeDefaultsMigrationOps,
  routeDefaultsVersionOf,
  WORK_DISPLAY_NAME,
  WORK_ROUTE_ID,
} from './route-migration.ts'

/** The file policy the harness keeps per session, as far as this route needs it. */
interface SandboxPolicyService {
  resolve(request: { session?: unknown; mode?: string }): {
    mode: string
    workspaceRoot: string
  }
}

interface AgentProjectionService {
  turnBoundaryOf(session: unknown): {
    readonly openTurnStartSeq: number | null
    readonly lastTurn: number
  }
}

/** Host services this bundle requires before `apply` runs. */
export const inject = ['llm']

/** Row id this bundle's patch declares; also the settings namespace. */
const name = 'dsh-provider-codexcli'

/** One route this bundle registers. */
export interface RouteConfig {
  /** Label the model selector shows. */
  displayName: string
  /** Explicit route contract; omitted keeps the original chat behavior. */
  mode?: RouteMode
  /** Whether the route declares the harness's tools to the model. This release ships `false`. */
  tools: boolean
  /** Codex service tier id; `default` unless Fast is enabled deliberately. */
  serviceTier: string
}

/**
 * Bundle settings.
 *
 * Every field is volatile on purpose: a settings document describes volatile
 * references only, and this bundle's configuration surface reads its values from
 * that description. Reading through `Volatile#get()` per operation also means a
 * saved change applies without re-running `apply`.
 */
export interface Config {
  /** Routes to register, keyed by the provider id they appear under. */
  routes: Volatile<Record<string, RouteConfig>>
  /** Highest built-in route-default version already applied to this profile. */
  routeDefaultsVersion: Volatile<number>
  /** Built-in route ids this profile explicitly refuses (for example `codex-cli-agent`). */
  disabledDefaultRoutes: Volatile<string[]>
  /** `codex` executable; unset uses `PATH`. */
  codexBin: Volatile<string | undefined>
  /** Thread working directory; unset uses the workspace. */
  cwd: Volatile<string | undefined>
  /** Minutes a catalogue snapshot stays usable before a background re-probe. */
  modelCacheTtlMinutes: Volatile<number>
  /** Minutes an unused thread stays pooled. */
  idleRecycleMinutes: Volatile<number>
  /** Upper bound on pooled threads. */
  maxThreads: Volatile<number>
  /** Model ids this route serves; empty serves every model the CLI reports. */
  models: Volatile<string[]>
  /** Token the configuration surface bumps to ask for a real CLI re-probe. */
  refreshToken: Volatile<number>
  /**
   * Group name the Codex app should file this route's threads under.
   *
   * Empty leaves them where they land, which is what makes them show up beside the
   * reader's own conversations.
   */
  threadSection: Volatile<string>
  /** Forward recognized third-party profile prompt sections to Codex. */
  injectThirdPartyProfile: Volatile<boolean>
}

/** Validated schema for {@link Config}. */
export const Config = z.object({
  routes: z.dict(z.object({
    displayName: z.string(),
    mode: z.union([z.const('chat'), z.const('agent')]).default('chat'),
    tools: z.boolean().default(false),
    serviceTier: z.string().default('default'),
  })).default({}).volatile(),
  // Missing on every profile written before v0.2.1: the schema default marks
  // it as the legacy v1 snapshot so the new v2 agent route is migrated in.
  routeDefaultsVersion: z.number().min(1).default(1)
    .description('Built-in route defaults already applied; legacy profiles omit it')
    .volatile(),
  disabledDefaultRoutes: z.array(z.string()).default([])
    .description('Built-in route ids to keep disabled, e.g. codex-cli-agent')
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
})

const execFileAsync = promisify(execFile)

async function readCodexVersion(bin: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 15_000 })
    const match = /(\d+\.\d+\.\d+)/.exec(stdout)
    if (match?.[1] !== undefined) return match[1]
  } catch {
    // Falls through to the unknown marker below.
  }
  return '0.0.0'
}

/**
 * The executable to spawn for a configured `codexBin` value.
 *
 * A missing, empty, or whitespace-only setting means the binary on PATH; surrounding
 * whitespace around a real path is ignored. Kept exportable so the probe can exercise
 * this exact rule instead of grepping for it in source text.
 */
export function resolveCodexBin(value: string | undefined): string {
  return value?.trim() || 'codex'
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
export function apply(ctx: Context, config: Config): void {
  // Registering the namespace is what puts this entry into the settings
  // document that `describe()` reports; without it the Client half cannot find
  // our values at all. `auto: false` suppresses the *auto-generated* form, which
  // is right here because the bundle ships its own Settings section.
  // The settings namespace is the loader row id, which is what configuration
  // surfaces address; the plugin name is only the fallback for a bare mount.
  const settingsNs = ctx.fiber.entry?.options.id ?? name
  const rawEntryConfig = (ctx.fiber.entry?.options as unknown as { config?: unknown } | undefined)?.config
  const routesDeclared = rawEntryConfig !== null && typeof rawEntryConfig === 'object'
    && !Array.isArray(rawEntryConfig) && Object.hasOwn(rawEntryConfig, 'routes')
  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
    const settings = child.settings as unknown as RouteSettingsLike
    if (typeof settings.describe === 'function' && typeof settings.mutate === 'function') {
      // The current fiber becomes visible to describe() after apply returns.
      queueMicrotask(() => {
        void migrateRouteDefaults(
          settings,
          settingsNs,
          ctx.logger as unknown as RouteMigrationLogger,
          { routesDeclared },
        )
      })
    }
  })

  // A save that only touches volatile fields does NOT recompose the plugin — the
  // loader commits the new values in place (cordis-plugin-loader/src/config/entry.ts:158-166)
  // — so anything captured at activation keeps that value until the row is reloaded.
  // `routes` is the one value that genuinely needs a reload (it decides which adapters
  // exist); everything the panel edits is read through `Volatile#get()` at use time.
  const configuredRoutes = config.routes.get()
  // Minimal test contexts predate the versioned fields and keep their exact
  // configured map. Real DSH schemas materialize routeDefaultsVersion (legacy
  // profiles default to 1), so old snapshots receive newly introduced defaults.
  const routeDefaultsVersion = typeof config.routeDefaultsVersion?.get === 'function'
    ? routeDefaultsVersionOf(config.routeDefaultsVersion.get())
    : undefined
  const disabledDefaultRoutes = typeof config.disabledDefaultRoutes?.get === 'function'
    && Array.isArray(config.disabledDefaultRoutes.get())
    ? config.disabledDefaultRoutes.get()
    : []
  const routePlan = routeDefaultsVersion === undefined
    ? undefined
    : planRouteDefaults(
        configuredRoutes,
        routesDeclared ? routeDefaultsVersion : 0,
        disabledDefaultRoutes,
      )
  if (routePlan !== undefined && routePlan.conflicts.length > 0) {
    ctx.logger.warn(`codex-cli: route migration conflict (${routePlan.conflicts.join(', ')}); preserving settings and not registering legacy chat id`)
  }
  const routeConfig = routePlan === undefined
    ? configuredRoutes
    : Object.fromEntries(Object.entries(routePlan.routes).filter(([id]) => !(
        routePlan.conflicts.length > 0 && id === LEGACY_CHAT_ROUTE_ID
      )))
  /**
   * Re-probe the CLI when the configuration surface asks for a refresh.
   *
   * The settings document reports its own updates, so a token bump becomes a
   * catalogue read without the plugin ever writing configuration itself.
   */
  let seenRefreshToken = config.refreshToken.get()
  // Bound to the token generation, not a wall-clock window: a delayed settings
  // read must still see a failed refresh instead of reporting the stale cache.
  let settingsRefresh: { token: number; promise: Promise<boolean> } | undefined
  ctx.on('settings/document-updated', () => {
    const token = config.refreshToken.get()
    if (token !== seenRefreshToken) {
      seenRefreshToken = token
      settingsRefresh = { token, promise: catalog.refresh() }
    }
    // The binary is a live setting. A child started from the previous one cannot be
    // re-pointed, so it is stopped and the next request starts the new one; the
    // threads live in that child, which is the honest cost of changing it.
    if (server !== undefined && runningBin !== undefined && runningBin !== configuredBin()) {
      ctx.logger.warn(`codex-cli: binary changed to "${configuredBin()}"; restarting the app-server`)
      // A cached catalogue belongs to the retired binary and must never be served
      // as confirmation for the new one. Any token-refresh evidence from the old
      // child is void too; the next settings read must probe the new child cold.
      catalog.invalidate()
      settingsRefresh = undefined
      // The notice is kept until the replacement starts, so a turn that was already
      // running can say why it died instead of reporting an anonymous transport error.
      retire(`the codex binary changed to "${configuredBin()}", so this turn was cancelled`)
    }
  })

  const cwd = config.cwd.get() ?? process.cwd()
  /** The bin the running child was started with, to notice a change of setting. */
  let runningBin: string | undefined
  /** Told to the turn that dies because its child was swapped underneath it. */
  let stopNotice: string | undefined
  /** Set once the plugin is being unloaded, so a start in flight cleans up after itself. */
  let disposed = false
  let server: CodexAppServer | undefined
  let starting: Promise<void> | undefined
  const catalog = new ModelCatalog(() => server, () => config.modelCacheTtlMinutes.get() * 60_000)
  /** The configured binary, read live: saving it must not need a reload. */
  // A blank value means "whatever is on PATH". `??` alone let the empty string through, so
  // clearing the field in the panel produced `spawn("")` — an ENOENT on every request, with
  // the panel's own hint saying the opposite.
  const configuredBin = (): string => resolveCodexBin(config.codexBin.get())
  /**
   * Give up the current child, remembering why.
   *
   * Shared by the settings handler and by the start-up race: both discover that the
   * child on hand is the wrong one, and both owe a running turn an explanation.
   * @param reason - appended to the failure a running turn reports.
   */
  const retire = (reason: string): void => {
    const stale = server
    if (stale === undefined) return
    server = undefined
    runningBin = undefined
    stopNotice = reason
    void stale.stop().catch(() => { /* the child may already be gone */ })
  }

  /** Lazily spawn the child so a dormant bundle costs nothing. */
  const ensureServer = async (): Promise<CodexAppServer> => {
    // A child that has exited cannot answer anything: reuse would fail every turn
    // until the plugin is reloaded, and nothing else clears this reference.
    if (server !== undefined && !server.running) {
      ctx.logger.warn('codex-cli: the app-server is gone; starting a new one')
      server = undefined
      runningBin = undefined
    }
    if (server !== undefined) return server
    if (disposed) throw new Error('codex-cli: the plugin is shutting down')
    // Two attempts: the child can be retired while it is starting (the binary changed
    // mid-start), and the caller deserves a working child rather than a failure that
    // only a later request would repair.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (disposed) break
      if (starting === undefined) {
        starting = (async () => {
          const bin = configuredBin()
          const version = await readCodexVersion(bin)
          const instance = new CodexAppServer({ bin, cwd, logger: ctx.logger, clientVersion: version })
          await instance.start()
          if (disposed) {
            // The plugin was unloaded while this child was starting. Nobody owns it now,
            // so it is stopped here — writing it into `server` would leak a process that
            // the shutdown effect has already run past.
            ctx.logger.debug('codex-cli: started during shutdown; stopping the child')
            await instance.stop()
            return
          }
          server = instance
          runningBin = bin
          stopNotice = undefined
          ctx.logger.debug(`codex-cli: app-server ready (${instance.userAgent ?? 'no user agent'})`)
          if (configuredBin() !== bin) {
            // The setting changed while this child was starting: it is already stale, so
            // retire it here instead of waiting for a request to notice.
            ctx.logger.warn(`codex-cli: binary changed to "${configuredBin()}" during start; restarting`)
            retire(`the codex binary changed to "${configuredBin()}", so this turn was cancelled`)
            return
          }
          await catalog.refresh()
        })().finally(() => { starting = undefined })
      }
      await starting
      if (server !== undefined) return server
    }
    throw new Error('codex-cli: app-server failed to start')
  }

  const rawEntryRecord = rawEntryConfig !== null && typeof rawEntryConfig === 'object'
    && !Array.isArray(rawEntryConfig)
    ? rawEntryConfig as Record<string, unknown>
    : undefined
  const rawRoutesValue = rawEntryRecord?.['routes']
  const rawRoutesRecord = rawRoutesValue !== null && typeof rawRoutesValue === 'object'
    && !Array.isArray(rawRoutesValue)
    ? rawRoutesValue as Record<string, unknown>
    : undefined
  const rawReservedAgent = rawRoutesRecord?.[AGENT_ROUTE_ID]
  const rawReservedAgentRecord = rawReservedAgent !== null && typeof rawReservedAgent === 'object'
    && !Array.isArray(rawReservedAgent)
    ? rawReservedAgent as Record<string, unknown>
    : undefined
  const rawReservedAgentModeDeclared = rawReservedAgentRecord !== undefined
    && Object.hasOwn(rawReservedAgentRecord, 'mode')
  const routes = Object.entries(routeConfig)
  const profiles: RouteProfile[] = []
  let warnedReservedMode = false
  for (const [provider, route] of routes) {
    // A dynamic `!!js` mode is judged by its resolved value, not its raw node.
    if (provider === AGENT_ROUTE_ID && rawReservedAgentModeDeclared && route.mode !== 'agent') {
      if (!warnedReservedMode) {
        warnedReservedMode = true
        ctx.logger.warn('codex-cli: route "codex-cli-agent" has an explicit non-agent mode; refusing to register the reserved delegation route')
      }
      continue
    }
    profiles.push({
      provider,
      displayName: route.displayName,
      serviceTier: route.serviceTier,
      // The reserved id has an execution identity as well as a name: schema
      // defaults must never turn a customised Agent entry into a chat route.
      mode: provider === AGENT_ROUTE_ID ? 'agent' : route.mode ?? 'chat',
    })
  }
  const hasAgentRoute = profiles.some(profile => profile.mode === 'agent')

  // The reader picks one of three file policies in the conversation; the harness keeps it
  // per session and enforces it on its own tools. Reading it here is what makes the choice
  // mean the same thing on this route instead of being silently overridden.
  let sessionSurface: ((sessionId: string | undefined) => {
    mode: 'read-only' | 'workspace-write' | 'danger-full-access'
    cwd: string
  } | undefined) | undefined
  let sessionRole: ((sessionId: string | undefined) => 'subagent' | 'ordinary' | 'side' | 'rewind' | undefined) | undefined
  let sessionTurn: ((sessionId: string | undefined) => number | undefined) | undefined
  ctx.inject(['sessions', 'sandboxPolicy'], (scope) => {
    sessionRole = (sessionId) => {
      if (sessionId === undefined) return undefined
      const session = scope.sessions.get(sessionId as never)
      if (session === undefined) return undefined
      return session.header.origin ?? 'ordinary'
    }
    sessionSurface = (sessionId) => {
      if (sessionId === undefined) return undefined
      const session = scope.sessions.get(sessionId as never)
      if (session === undefined) return undefined
      // Keep this hot path on the small local service interface rather than importing
      // the package's full declaration graph; the returned fields are narrowed here.
      const service = scope.get('sandboxPolicy') as SandboxPolicyService | undefined
      const resolved = service?.resolve({ session })
      if (resolved === undefined) return undefined
      const mode = resolved.mode
      if (mode !== 'read-only' && mode !== 'workspace-write' && mode !== 'danger-full-access') return undefined
      // `workspaceRoot` is the session's own directory — the same root the harness enforces
      // on its tools, and the one its own text tells the model about. Reading it here keeps
      // the CLI in the same tree instead of the deployment directory.
      const cwd = resolved.workspaceRoot
      if (typeof cwd !== 'string' || cwd.length === 0) return undefined
      return { mode, cwd }
    }
    sessionTurn = (sessionId) => {
      if (sessionId === undefined) return undefined
      const session = scope.sessions.get(sessionId as never)
      if (session === undefined) return undefined
      const agents = scope.get('agents') as AgentProjectionService | undefined
      try {
        const boundary = agents?.turnBoundaryOf(session)
        const turn = boundary?.lastTurn
        return boundary?.openTurnStartSeq !== null && boundary?.openTurnStartSeq !== undefined
          && typeof turn === 'number' && Number.isInteger(turn) && turn > 0 ? turn : undefined
      } catch {
        return undefined
      }
    }
  })
  // One plugin-wide store and coordinator own every durable commit, the shared
  // session gate and cross-adapter attempted-dirty state.
  const bindingStore = new BindingStore()
  const sessionCoordinator = new SessionCoordinator(bindingStore)
  const placementManager = new PlacementManager({
    store: bindingStore,
    coordinator: sessionCoordinator,
    logger: ctx.logger,
    scopeName: () => config.threadSection.get(),
  })
  let activityStore: AgentActivityStore | undefined
  const activityWarning = (error: unknown): void => {
    ctx.logger.warn(`codex-cli: agent activity unavailable: ${error instanceof Error ? error.message : String(error)}`)
  }
  const activity: AgentActivitySink = {
    startTurn: input => { void activityStore?.startTurn(input).catch(activityWarning) },
    step: input => { void activityStore?.applyStep(input).catch(activityWarning) },
    finishTurn: input => { void activityStore?.finishTurn(input).catch(activityWarning) },
  }
  // Pure chat deployments install no activity facility: old/minimal hosts do not
  // provide storageDomain or Typert remotes, and chat must stay loadable there.
  if (hasAgentRoute) {
    ctx.inject(['storageDomain'], (scope) => {
      let closed = false
      let instance: AgentActivityStore | undefined
      const opening = scope.storageDomain.open(agentActivityDomain)
      scope.effect(() => async () => {
        closed = true
        activityStore = undefined
        await opening.then(async (domain) => {
          if (instance !== undefined) await instance.flush()
          await domain.close()
        }).catch(() => { /* already closed with the facility */ })
      }, 'codex-cli: agent activity domain')
      void opening.then((domain) => {
        if (closed) {
          void domain.close().catch(() => { /* facility already closing */ })
          return
        }
        instance = new AgentActivityStore(domain, ctx.logger)
        activityStore = instance
      }).catch(error => {
        ctx.logger.warn('codex-cli: agent activity storage is unavailable')
        ctx.logger.warn(error)
      })
    })
    new AgentActivityRemote(ctx, () => activityStore)
  }
  const adapters: CodexChatAdapter[] = []
  let ready: Promise<void> = Promise.resolve()
  for (const profile of profiles) {
    if (routeConfig[profile.provider]?.tools === true) {
      // The tool route is not in this release; refuse loudly rather than silently
      // running a chat-shaped thread under a tools label.
      ctx.logger.warn(`codex-cli: route "${profile.provider}" requests tools, which this release does not implement; registering it as tool-free`)
    }
    const adapter = new CodexChatAdapter(
      profile,
      () => server,
      catalog,
      {
        // Getters, not snapshots: a settings write updates these volatile
        // references in place, so the change applies without a reload.
        cwd: () => config.cwd.get() ?? process.cwd(),
        idleRecycleMs: () => config.idleRecycleMinutes.get() * 60_000,
        maxThreads: () => config.maxThreads.get(),
        enabledModels: () => config.models.get(),
        threadSection: () => config.threadSection.get(),
        injectThirdPartyProfile: () => config.injectThirdPartyProfile.get(),
        sessionCoordinator,
        placementManager,
        bindingsReady: () => ready,
        sessionSurface: (sessionId) => sessionSurface?.(sessionId),
        sessionRole: (sessionId) => sessionRole?.(sessionId),
        sessionTurn: (sessionId) => sessionTurn?.(sessionId),
        activity,
        ensureServer,
        pendingSettingsRefresh: () => settingsRefresh?.promise,
        clearSettingsRefresh: promise => { if (settingsRefresh?.promise === promise) settingsRefresh = undefined },
        serverStopNotice: () => stopNotice,
      },
      DEFAULT_IDLE_TIMEOUT_MS,
      ctx.logger,
    )
    adapters.push(adapter)
    ctx.effect(() => ctx.llm.registerAdapter([profile.provider], adapter), `codex-cli: route ${profile.provider}`)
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
    }))), 'codex-cli: provider directory')
  }

  // Bindings outlive this process. The store normalizes expired/invalid
  // placement state without overwriting a file it could not read.
  ready = bindingStore.load().then(loaded => {
    for (const adapter of adapters) adapter.importBindings(loaded.bindings)
    if (Object.keys(loaded.bindings).length > 0) {
      ctx.logger.debug(`codex-cli: restored ${Object.keys(loaded.bindings).length} thread binding(s)`)
    }
    if (!loaded.storeReadable) {
      ctx.logger.warn('codex-cli: binding store is unreadable; session turns are blocked until the file is repaired')
    } else if (loaded.placementStatus === 'invalid' || loaded.placementStatus === 'unknown_version'
      || loaded.placementStatus === 'read_failed') {
      ctx.logger.warn(`codex-cli: placement state is ${loaded.placementStatus}; management is disabled and its raw value is preserved`)
    }
  }).catch((error: unknown) => {
    ctx.logger.warn('codex-cli: could not load binding store')
    ctx.logger.warn(error)
  })
  ctx.effect(() => () => {
    bindingStore.close()
    void bindingStore.flush().then((ack) => {
      if (!ack.ok && ack.code !== 'not_loaded' && ack.code !== 'closed' && ack.code !== 'unavailable') {
        ctx.logger.warn(`codex-cli: final binding flush failed (${ack.code})`)
      }
    }).catch((error: unknown) => {
      ctx.logger.warn('codex-cli: final binding flush failed')
      ctx.logger.warn(error)
    })
  }, 'codex-cli: persist thread bindings')

  // Warm the child and the catalog once, so the first user turn does not pay
  // cold start. Failures stay logged instead of blocking activation.
  void ensureServer().catch((error: unknown) => {
    ctx.logger.warn('codex-cli: app-server did not start during activation')
    ctx.logger.warn(error)
  })

  ctx.effect(() => {
    // A fixed beat, not the TTL: the TTL is a live setting, and rebuilding the timer
    // on every save would be a second copy of the same state.
    const timer = setInterval(() => {
      // Bringing the child back is part of the tick: a stopped or crashed process must
      // not leave the route serving an empty catalogue forever.
      void ensureServer().then(() => catalog.refreshIfStale()).catch(() => { /* logged at start */ })
    }, 15_000)
    timer.unref?.()
    return () => { clearInterval(timer) }
  }, 'codex-cli: catalog refresh')

  ctx.effect(() => () => {
    disposed = true
    const instance = server
    server = undefined
    runningBin = undefined
    if (instance !== undefined) void instance.stop()
  }, 'codex-cli: app-server shutdown')

  // No credential is ever resolved here: the route reports `nativeAuth` with an
  // empty environment so the Models page never offers one.
}
