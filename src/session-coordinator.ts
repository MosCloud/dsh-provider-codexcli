/**
 * Plugin-wide execution coordination for v0.1.1 Step 3A.
 *
 * It owns the shared session gate, the cross-adapter attempted-dirty set and
 * server-generation identities. Placement RPCs are deliberately absent here;
 * Step 3B layers them on this same gate/store/ownership foundation.
 *
 * @module dsh-provider-codexcli/session-coordinator
 */

import type { CodexAppServer } from './appserver.ts'
import type { BindingStore, PersistAck } from './binding-store.ts'
import type { PersistedBinding } from './bindings.ts'

export interface SessionLease {
  readonly sessionId: string
  readonly token: symbol
}

export interface PreparedSession {
  readonly blocked: boolean
  readonly binding?: PersistedBinding
  readonly dirtyThreadIds: ReadonlySet<string>
}

export class SessionCoordinator {
  private readonly busy = new Map<string, symbol>()
  private readonly dirtyThreads = new Map<string, Set<string>>()
  private readonly cleanKeys = new Map<string, string>()
  private readonly serverGenerations = new WeakMap<object, number>()
  private nextServerGeneration = 0

  constructor(private readonly store: BindingStore) {}

  /** Acquire the one plugin-wide execution lease for a chat session. */
  tryEnter(sessionId: string): SessionLease | undefined {
    if (this.busy.has(sessionId)) return undefined
    const token = Symbol(sessionId)
    this.busy.set(sessionId, token)
    return { sessionId, token }
  }

  leave(lease: SessionLease): void {
    if (this.busy.get(lease.sessionId) === lease.token) this.busy.delete(lease.sessionId)
  }

  isBusy(sessionId: string): boolean {
    return this.busy.has(sessionId)
  }

  /** Sanitized persistence refusal for adapter diagnostics (never raw records). */
  persistenceBlock(sessionId: string): { readonly permanent: boolean; readonly detail?: string } | undefined {
    if (!this.store.isReadable() || this.store.isPersistFenced(sessionId) || this.store.isPersistFenced()) {
      const detail = this.store.getPersistenceDiagnostic()
      return { permanent: this.store.isPermanentlyFenced(), ...(detail === undefined ? {} : { detail }) }
    }
    return undefined
  }

  /**
   * Snapshot what an adapter needs under the gate before issuing any RPC.
   * A pending persistence fence blocks new work for this session; a broken
   * top-level store also blocks rather than silently using memory only.
   */
  prepareSession(sessionId: string): PreparedSession {
    const dirtyThreadIds = new Set(this.dirtyThreads.get(sessionId) ?? [])
    if (!this.store.isReadable() || this.store.isPersistFenced(sessionId) || this.store.isPersistFenced()) {
      return { blocked: true, dirtyThreadIds }
    }
    const binding = this.store.getBindings()[sessionId]
    return {
      blocked: false,
      ...binding === undefined ? {} : { binding },
      dirtyThreadIds,
    }
  }

  /** Record that any adapter is about to try a turn on this persistent thread. */
  markAttemptDirty(sessionId: string, threadId: string): void {
    let set = this.dirtyThreads.get(sessionId)
    if (set === undefined) {
      set = new Set()
      this.dirtyThreads.set(sessionId, set)
    }
    set.add(threadId)
    this.revokeClean(sessionId, threadId)
  }

  /**
   * Only a successful durable commit in this process may clear the thread's
   * dirty mark. Other failed threads remain dirty for their lifetime.
   */
  markCommitSucceeded(sessionId: string, threadId: string): void {
    const set = this.dirtyThreads.get(sessionId)
    if (set === undefined) return
    set.delete(threadId)
    if (set.size === 0) this.dirtyThreads.delete(sessionId)
  }

  isAttemptDirty(sessionId: string, threadId: string): boolean {
    return this.dirtyThreads.get(sessionId)?.has(threadId) === true
  }

  private cleanKey(serverGeneration: number, sessionId: string, generation: number, threadId: string, lastTurnId: string): string {
    return JSON.stringify([serverGeneration, sessionId, generation, threadId, lastTurnId])
  }

  /**
   * Clean-for-retirement is intentionally process-local and never restored from
   * disk. Only a complete successful turn + durable placement ack records it.
   */
  recordClean(serverGeneration: number, sessionId: string, generation: number, threadId: string, lastTurnId: string): void {
    const key = this.cleanKey(serverGeneration, sessionId, generation, threadId, lastTurnId)
    this.cleanKeys.set(key, JSON.stringify([sessionId, threadId]))
  }

  isClean(serverGeneration: number, sessionId: string, generation: number, threadId: string, lastTurnId: string): boolean {
    return this.cleanKeys.has(this.cleanKey(serverGeneration, sessionId, generation, threadId, lastTurnId))
  }

  revokeClean(sessionId: string, threadId: string): void {
    const owner = JSON.stringify([sessionId, threadId])
    for (const [key, value] of this.cleanKeys) {
      if (value === owner) this.cleanKeys.delete(key)
    }
  }

  clearCleanSession(sessionId: string): void {
    for (const [key, value] of this.cleanKeys) {
      if (value.startsWith(`[${JSON.stringify(sessionId)},`)) this.cleanKeys.delete(key)
    }
  }

  /**
   * Step 3A commits only unmanaged/legacy bindings. An existing managed
   * placement needs the Step 3B placement transaction and is rejected here
   * instead of silently desynchronising its target.
   */
  async commitBinding(sessionId: string, binding: PersistedBinding): Promise<PersistAck> {
    if (!this.store.isReadable()) return { ok: false, code: 'unavailable', detail: 'binding store is not readable' }
    if (this.store.getPlacement(sessionId) !== undefined) {
      return { ok: false, code: 'unavailable', detail: 'managed placement commit is not available before Step 3B' }
    }
    return await this.store.commitBinding({ sessionId, binding })
  }

  /** Stable identity for one CodexAppServer object; a new object is a new generation. */
  serverGeneration(server: CodexAppServer | object): number {
    let generation = this.serverGenerations.get(server)
    if (generation === undefined) {
      this.nextServerGeneration += 1
      generation = this.nextServerGeneration
      this.serverGenerations.set(server, generation)
    }
    return generation
  }
}
