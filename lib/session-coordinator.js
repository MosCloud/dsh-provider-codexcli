/**
 * Plugin-wide execution coordination for v0.1.1 Step 3A.
 *
 * It owns the shared session gate, the cross-adapter attempted-dirty set and
 * server-generation identities. Placement RPCs are deliberately absent here;
 * Step 3B layers them on this same gate/store/ownership foundation.
 *
 * @module dsh-provider-codexcli/session-coordinator
 */
export class SessionCoordinator {
    store;
    busy = new Map();
    dirtyThreads = new Map();
    cleanKeys = new Map();
    serverGenerations = new WeakMap();
    nextServerGeneration = 0;
    constructor(store) {
        this.store = store;
    }
    /** Acquire the one plugin-wide execution lease for a chat session. */
    tryEnter(sessionId) {
        if (this.busy.has(sessionId))
            return undefined;
        const token = Symbol(sessionId);
        this.busy.set(sessionId, token);
        return { sessionId, token };
    }
    leave(lease) {
        if (this.busy.get(lease.sessionId) === lease.token)
            this.busy.delete(lease.sessionId);
    }
    isBusy(sessionId) {
        return this.busy.has(sessionId);
    }
    /** Sanitized persistence refusal for adapter diagnostics (never raw records). */
    persistenceBlock(sessionId) {
        if (!this.store.isReadable() || this.store.isPersistFenced(sessionId) || this.store.isPersistFenced()) {
            const detail = this.store.getPersistenceDiagnostic();
            return { permanent: this.store.isPermanentlyFenced(), ...(detail === undefined ? {} : { detail }) };
        }
        return undefined;
    }
    /**
     * Snapshot what an adapter needs under the gate before issuing any RPC.
     * A pending persistence fence blocks new work for this session; a broken
     * top-level store also blocks rather than silently using memory only.
     */
    prepareSession(sessionId) {
        const dirtyThreadIds = new Set(this.dirtyThreads.get(sessionId) ?? []);
        if (!this.store.isReadable() || this.store.isPersistFenced(sessionId) || this.store.isPersistFenced()) {
            return { blocked: true, dirtyThreadIds };
        }
        const binding = this.store.getBindings()[sessionId];
        return {
            blocked: false,
            ...binding === undefined ? {} : { binding },
            dirtyThreadIds,
        };
    }
    /** Record that any adapter is about to try a turn on this persistent thread. */
    markAttemptDirty(sessionId, threadId) {
        let set = this.dirtyThreads.get(sessionId);
        if (set === undefined) {
            set = new Set();
            this.dirtyThreads.set(sessionId, set);
        }
        set.add(threadId);
        this.revokeClean(sessionId, threadId);
    }
    /**
     * Only a successful durable commit in this process may clear the thread's
     * dirty mark. Other failed threads remain dirty for their lifetime.
     */
    markCommitSucceeded(sessionId, threadId) {
        const set = this.dirtyThreads.get(sessionId);
        if (set === undefined)
            return;
        set.delete(threadId);
        if (set.size === 0)
            this.dirtyThreads.delete(sessionId);
    }
    isAttemptDirty(sessionId, threadId) {
        return this.dirtyThreads.get(sessionId)?.has(threadId) === true;
    }
    cleanKey(serverGeneration, sessionId, generation, threadId, lastTurnId) {
        return JSON.stringify([serverGeneration, sessionId, generation, threadId, lastTurnId]);
    }
    /**
     * Clean-for-retirement is intentionally process-local and never restored from
     * disk. Only a complete successful turn + durable placement ack records it.
     */
    recordClean(serverGeneration, sessionId, generation, threadId, lastTurnId) {
        const key = this.cleanKey(serverGeneration, sessionId, generation, threadId, lastTurnId);
        this.cleanKeys.set(key, JSON.stringify([sessionId, threadId]));
    }
    isClean(serverGeneration, sessionId, generation, threadId, lastTurnId) {
        return this.cleanKeys.has(this.cleanKey(serverGeneration, sessionId, generation, threadId, lastTurnId));
    }
    revokeClean(sessionId, threadId) {
        const owner = JSON.stringify([sessionId, threadId]);
        for (const [key, value] of this.cleanKeys) {
            if (value === owner)
                this.cleanKeys.delete(key);
        }
    }
    clearCleanSession(sessionId) {
        for (const [key, value] of this.cleanKeys) {
            if (value.startsWith(`[${JSON.stringify(sessionId)},`))
                this.cleanKeys.delete(key);
        }
    }
    /**
     * Step 3A commits only unmanaged/legacy bindings. An existing managed
     * placement needs the Step 3B placement transaction and is rejected here
     * instead of silently desynchronising its target.
     */
    async commitBinding(sessionId, binding) {
        if (!this.store.isReadable())
            return { ok: false, code: 'unavailable', detail: 'binding store is not readable' };
        if (this.store.getPlacement(sessionId) !== undefined) {
            return { ok: false, code: 'unavailable', detail: 'managed placement commit is not available before Step 3B' };
        }
        return await this.store.commitBinding({ sessionId, binding });
    }
    /** Stable identity for one CodexAppServer object; a new object is a new generation. */
    serverGeneration(server) {
        let generation = this.serverGenerations.get(server);
        if (generation === undefined) {
            this.nextServerGeneration += 1;
            generation = this.nextServerGeneration;
            this.serverGenerations.set(server, generation);
        }
        return generation;
    }
}
