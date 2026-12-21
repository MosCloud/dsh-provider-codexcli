/**
 * Settings refresh orchestration is temporarily write-disabled (Step 8S).
 *
 * The former implementation lifted `models` to `[]` with an ownership token and
 * later restored it. That write can widen the executable model scope and can
 * overwrite a concurrent user selection, so this build exposes no refresh or
 * automatic recovery writes at all. The read-only trusted catalogue service
 * replaces this surface in Step 8R.
 */
import type { SettingsController, SettingsSnapshot } from './settings-controller.ts'
import type { RefreshOutcome } from './settings-refresh.ts'

export interface RefreshStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  keys?(): readonly string[]
}

export interface RefreshCatalog {
  read(signal?: AbortSignal): Promise<{ readonly ok: boolean; readonly models?: readonly string[] }>
}
export interface RefreshLock {
  /** Must resolve undefined when unavailable/cancelled; release is idempotent. */
  acquire(name: string, signal: AbortSignal): Promise<(() => void) | undefined>
}
export interface LockManagerLike {
  request(name: string, options: { mode: 'exclusive'; signal?: AbortSignal }, callback: (lock: unknown) => Promise<void>): Promise<unknown>
}

/** Web Locks adapter retained as a no-write interface for callers that inspect capability. */
export function createWebLocksAdapter(manager: LockManagerLike): RefreshLock {
  return {
    acquire(name, signal) {
      if (signal.aborted) return Promise.resolve(undefined)
      return new Promise(resolve => {
        let release: (() => void) | undefined
        let released = false
        let settled = false
        const finish = (): void => {
          if (released || release === undefined) return
          released = true; release()
        }
        const abort = (): void => {
          finish()
          if (!settled) { settled = true; resolve(undefined) }
        }
        signal.addEventListener('abort', abort, { once: true })
        void manager.request(name, { mode: 'exclusive', signal }, async () => {
          if (signal.aborted) return
          signal.removeEventListener('abort', abort)
          await new Promise<void>(done => {
            release = done
            if (!settled) { settled = true; resolve(() => finish()) }
          })
        }).catch(() => {
          if (!settled) { settled = true; resolve(undefined) }
          signal.removeEventListener('abort', abort)
        })
      })
    },
  }
}

export interface RefreshCoordinatorOptions {
  readonly ns: string
  readonly now?: () => number
  readonly createToken?: () => number
  readonly lock?: RefreshLock
  readonly onCatalog?: (models: readonly string[], meta?: { readonly token: number; readonly revision?: number }) => void | Promise<void>
  readonly requireLock?: boolean
  readonly canRefresh?: (snapshot?: SettingsSnapshot) => boolean
}

/**
 * Deliberate temporary no-op coordinator. It never acquires a lock, reads a
 * catalogue, touches storage or sends a settings mutation. Its three legacy
 * validation hooks are pure conservative answers: full-catalogue normalization
 * and marker cleanup are not authorized in this build.
 */
export class SettingsRefreshCoordinator {
  constructor(
    _controller: SettingsController,
    _storage: RefreshStorage,
    _catalog: RefreshCatalog,
    _options: RefreshCoordinatorOptions,
  ) {}

  /** No fetch, no lift, no marker, no lock, no mutation. */
  refresh(): Promise<RefreshOutcome> {
    return Promise.resolve({ catalogue: 'not-read', selection: 'not-applied', failure: 'disabled' })
  }

  /** Never auto-restore an old marker. Explicit user recovery lives in the client UI. */
  recover(): Promise<undefined> {
    return Promise.resolve(undefined)
  }

  hasPendingInvalidation(): boolean { return false }

  /** Never authorize `models: []` normalization from this coordinator. */
  ensureExplicitAllSafe(_token: unknown): boolean { return false }

  retryPendingInvalidation(): boolean { return false }

  dispose(): void {}

  whenIdle(): Promise<void> { return Promise.resolve() }
}
