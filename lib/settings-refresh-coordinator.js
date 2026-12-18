import { decideRestore, liftOps, parseMarker, parseLegacyMarker, refreshMarkerKey, } from "./settings-refresh.js";
/** Web Locks adapter. If the platform lacks locks, callers must not enable refresh. */
export function createWebLocksAdapter(manager) {
    return {
        acquire(name, signal) {
            if (signal.aborted)
                return Promise.resolve(undefined);
            return new Promise(resolve => {
                let release;
                let released = false;
                let settled = false;
                const finish = () => {
                    if (released || release === undefined)
                        return;
                    released = true;
                    release();
                };
                const abort = () => {
                    finish();
                    if (!settled) {
                        settled = true;
                        resolve(undefined);
                    }
                };
                signal.addEventListener('abort', abort, { once: true });
                void manager.request(name, { mode: 'exclusive', signal }, async () => {
                    if (signal.aborted)
                        return;
                    // Once the lock is held, aborting a later dispose must not release it
                    // while the transaction still owns the critical section.
                    signal.removeEventListener('abort', abort);
                    await new Promise(done => {
                        release = done;
                        if (!settled) {
                            settled = true;
                            resolve(() => finish());
                        }
                    });
                }).catch(() => {
                    if (!settled) {
                        settled = true;
                        resolve(undefined);
                    }
                    signal.removeEventListener('abort', abort);
                });
            });
        },
    };
}
export class SettingsRefreshCoordinator {
    controller;
    storage;
    catalog;
    options;
    active;
    recovery;
    disposed = false;
    abort = new AbortController();
    now;
    createToken;
    completedMarkers = new Set();
    pendingInvalidations = new Map();
    constructor(controller, storage, catalog, options) {
        this.controller = controller;
        this.storage = storage;
        this.catalog = catalog;
        this.options = options;
        this.now = options.now ?? Date.now;
        let fallback = Math.max(1, Math.floor(this.now()));
        this.createToken = options.createToken ?? (() => {
            const candidate = Math.floor(this.now());
            fallback = Math.max(fallback + 1, candidate);
            if (!Number.isSafeInteger(fallback) || fallback <= 0)
                throw new RangeError('refresh token exhausted');
            return fallback;
        });
    }
    /** Coalesces repeated clicks while one refresh owns the marker. */
    refresh() {
        if (this.disposed)
            return Promise.resolve({ catalogue: 'not-read', selection: 'not-applied' });
        if (this.options.canRefresh !== undefined && !this.options.canRefresh())
            return Promise.resolve({ catalogue: 'not-read', selection: 'not-applied' });
        if (this.active !== undefined)
            return this.active;
        const running = this.runLocked();
        this.active = running;
        void running.finally(() => { if (this.active === running)
            this.active = undefined; });
        return running;
    }
    /**
     * Startup recovery probe: restores an interrupted transaction if the fresh
     * Host snapshot still owns its marker, and never lifts a healthy selection.
     */
    recover() {
        if (this.disposed)
            return Promise.resolve(undefined);
        if (this.options.canRefresh !== undefined && !this.options.canRefresh())
            return Promise.resolve(undefined);
        if (this.active !== undefined)
            return this.active.then(() => undefined);
        if (this.recovery !== undefined)
            return this.recovery;
        const running = this.runRecovery();
        this.recovery = running;
        void running.finally(() => { if (this.recovery === running)
            this.recovery = undefined; });
        return running;
    }
    hasLiftToken() {
        const token = this.controller.getState().snapshot?.value?.refreshToken;
        return typeof token === 'number' && Number.isFinite(token) && token > 0;
    }
    unavailableRecovery() {
        const snapshot = this.controller.getState().snapshot;
        if (snapshot === undefined)
            return undefined;
        const token = snapshot.value.refreshToken;
        if (typeof token !== 'number' || !Number.isFinite(token) || token <= 0)
            return undefined;
        // A positive historical token alone is not evidence of an interrupted
        // lift. When the lock cannot be acquired, readable local marker evidence is
        // required to keep the recovery lock; unreadable storage stays conservative.
        const recovery = this.findRecovery(snapshot);
        if (recovery.kind === 'found') {
            return { catalogue: 'not-read', selection: 'pending-verification', recoveryRequired: true, previousModels: [...recovery.marker.previousModels] };
        }
        if (recovery.kind === 'unreadable')
            return { catalogue: 'not-read', selection: 'pending-verification', recoveryRequired: true };
        return undefined;
    }
    async runRecovery() {
        const lock = this.options.lock;
        if (lock === undefined && this.options.requireLock === true)
            return this.unavailableRecovery();
        // Recovery may write a restore, so models are protected while it waits for
        // the cross-tab lock; Profile may still interleave and CLI is deferred.
        this.controller.beginRefreshWindow();
        if (lock === undefined) {
            try {
                return await this.recoverOnce();
            }
            finally {
                this.controller.endRefreshWindow();
            }
        }
        let release;
        try {
            release = await lock.acquire(`dsh-codexcli-refresh:${this.options.ns}`, this.abort.signal);
        }
        catch {
            this.controller.endRefreshWindow();
            return this.unavailableRecovery();
        }
        if (release === undefined || this.disposed) {
            this.controller.endRefreshWindow();
            release?.();
            return this.unavailableRecovery();
        }
        try {
            return await this.recoverOnce();
        }
        finally {
            this.controller.endRefreshWindow();
            try {
                release();
            }
            catch { /* lock already released */ }
        }
    }
    async recoverOnce() {
        let found;
        try {
            return await this.controller.withExclusive(async (io) => {
                const current = await io.describe();
                if (this.options.canRefresh !== undefined && !this.options.canRefresh(current))
                    return undefined;
                const recovery = this.findRecovery(current);
                if (recovery.kind === 'unreadable')
                    return { catalogue: 'not-read', selection: 'pending-verification', recoveryRequired: true };
                if (recovery.kind !== 'found')
                    return undefined;
                // Read-only does not erase an existing restore obligation: identify the
                // matching marker and keep the UI locked until a writable check can
                // restore it.
                if (!current.writable) {
                    return { catalogue: 'not-read', selection: 'pending-verification', recoveryRequired: true, previousModels: [...recovery.marker.previousModels] };
                }
                found = recovery.marker;
                const selection = await this.restoreWithIO(io, recovery.key, recovery.marker);
                return outcomeWithRecovery({ catalogue: 'not-read', selection }, recovery.marker);
            });
        }
        catch {
            // Once a matching marker was found, a later read failure cannot dissolve
            // the restore obligation: report it with the original selection so the
            // UI keeps the recovery lock instead of exposing temporary [].
            if (found !== undefined) {
                return {
                    catalogue: 'not-read',
                    selection: 'restore-failed',
                    recoveryRequired: true,
                    previousModels: [...found.previousModels],
                };
            }
            // The first describe failed too: if the cached startup snapshot names a
            // token with a local marker, that evidence is still enough to keep the
            // lock rather than exposing a possibly lifted document as editable.
            const cached = this.controller.getState().snapshot;
            if (cached !== undefined) {
                const recovery = this.findRecovery(cached);
                if (recovery.kind === 'found') {
                    return { catalogue: 'not-read', selection: 'restore-failed', recoveryRequired: true, previousModels: [...recovery.marker.previousModels] };
                }
                if (recovery.kind === 'unreadable')
                    return { catalogue: 'not-read', selection: 'pending-verification', recoveryRequired: true };
            }
            return undefined;
        }
    }
    async runLocked() {
        const lock = this.options.lock;
        if (lock === undefined && this.options.requireLock === true)
            return { catalogue: 'not-read', selection: 'not-applied', failure: 'lock' };
        this.controller.beginRefreshWindow();
        if (lock === undefined) {
            try {
                return await this.run();
            }
            finally {
                this.controller.endRefreshWindow();
            }
        }
        let release;
        try {
            release = await lock.acquire(`dsh-codexcli-refresh:${this.options.ns}`, this.abort.signal);
        }
        catch {
            this.controller.endRefreshWindow();
            return { catalogue: 'not-read', selection: 'not-applied', failure: 'lock' };
        }
        if (release === undefined || this.disposed) {
            this.controller.endRefreshWindow();
            release?.();
            return { catalogue: 'not-read', selection: 'not-applied', failure: this.disposed ? undefined : 'lock' };
        }
        if (this.options.canRefresh !== undefined && !this.options.canRefresh()) {
            this.controller.endRefreshWindow();
            release?.();
            return { catalogue: 'not-read', selection: 'not-applied', failure: 'rejected' };
        }
        try {
            return await this.run();
        }
        finally {
            this.controller.endRefreshWindow();
            try {
                release();
            }
            catch { /* lock already released */ }
        }
    }
    async run() {
        let marker;
        let key = '';
        let lifted = false;
        let liftRevision;
        let recovered;
        let recoveryMarker;
        try {
            await this.controller.withExclusive(async (io) => {
                const current = await io.describe();
                if (!current.writable)
                    throw new Error('readonly');
                // Before committing a lift, a disposed/unmounted coordinator has not
                // taken on any restore obligation yet: stop here with zero writes.
                if (this.disposed)
                    throw new Error('disposed-before-lift');
                // Routes can change while waiting for the lock; the fresh exclusive
                // snapshot is the only authority for whether a public route exists.
                if (this.options.canRefresh !== undefined && !this.options.canRefresh(current))
                    throw new Error('refresh-not-applicable');
                // Recovery ownership is decided from the fresh post-drain Host snapshot,
                // never from the controller cache read before entering exclusivity.
                const recovery = this.findRecovery(current);
                if (recovery.kind === 'unreadable') {
                    recovered = { catalogue: 'not-read', selection: 'pending-verification', recoveryRequired: true };
                    return;
                }
                if (recovery.kind === 'found') {
                    recoveryMarker = recovery.marker;
                    const selection = await this.restoreWithIO(io, recovery.key, recovery.marker);
                    recovered = outcomeWithRecovery({ catalogue: 'not-read', selection }, recovery.marker);
                    return;
                }
                const previousModels = Array.isArray(current.value.models) ? [...current.value.models] : [];
                const origin = current.modelsOrigin ?? 'unknown';
                if (previousModels.length > 0 && origin !== 'explicit')
                    throw new Error('unsafe-models-origin');
                let token = 0;
                let attempts = 0;
                while (true) {
                    if (++attempts > 8)
                        throw new Error('token-generation-exhausted');
                    token = this.createToken();
                    key = refreshMarkerKey(this.options.ns, token);
                    if (token === current.value.refreshToken)
                        continue;
                    let occupied;
                    try {
                        occupied = this.storage.getItem(key);
                    }
                    catch {
                        throw new Error('storage-unreadable');
                    }
                    if (occupied === null)
                        break;
                }
                const candidate = { ns: this.options.ns, token, previousModels, started: this.now() };
                if (parseMarker(candidate) === undefined)
                    throw new Error('invalid-marker');
                // Marker is written only after the exclusive drain, from the exact
                // snapshot/revision that the lift will use. Only a persisted marker can
                // create a recovery obligation; a failed write has not issued a lift.
                try {
                    this.storage.setItem(key, JSON.stringify(candidate));
                }
                catch {
                    throw new Error('storage-write-failed');
                }
                marker = candidate;
                const ops = previousModels.length === 0
                    ? [{ op: 'set', path: ['refreshToken'], value: token }]
                    : liftOps(token);
                const owns = (snapshot) => snapshot.value.refreshToken === token
                    && Array.isArray(snapshot.value.models) && snapshot.value.models.length === 0
                    && (previousModels.length === 0 || snapshot.modelsOrigin === 'explicit');
                let reply;
                try {
                    reply = await io.mutate(ops, current.revision);
                }
                catch {
                    reply = { ok: false };
                }
                if (reply.ok && owns(reply.value)) {
                    lifted = true;
                    liftRevision = reply.value.revision;
                    return;
                }
                // A lost/thrown ACK or a carrier error does not disprove that the Host
                // committed the lift. Re-read inside the same exclusive lease; if the
                // token + explicit [] prove ownership, continue this transaction to
                // catalog read and restore instead of abandoning a lifted document.
                let checked;
                try {
                    checked = await io.describe();
                }
                catch {
                    throw new Error('lift-not-verified');
                }
                if (owns(checked)) {
                    lifted = true;
                    liftRevision = checked.revision;
                    return;
                }
                throw new Error(reply.ok ? 'lift-not-observed' : (reply.error?.code ?? 'lift-failed'));
            });
        }
        catch (error) {
            if (recovered !== undefined)
                return recovered;
            if (recoveryMarker !== undefined) {
                return { catalogue: 'not-read', selection: 'restore-failed', recoveryRequired: true, previousModels: [...recoveryMarker.previousModels] };
            }
            // Every successful reconciliation read enters the ownership decision.
            // If this second read proves the lift token is ours, restore immediately
            // through the same exclusive IO; if the token is foreign/unchanged, the
            // unused marker is removed. Unverifiable outcomes keep the marker.
            if (marker !== undefined) {
                const pendingMarker = marker;
                try {
                    return await this.controller.withExclusive(async (io) => {
                        const check = await io.describe();
                        if (check.value.refreshToken !== pendingMarker.token) {
                            this.invalidateMarker(key, pendingMarker);
                            return { catalogue: 'not-read', selection: 'not-applied', failure: 'rejected' };
                        }
                        const selection = await this.restoreWithIO(io, key, pendingMarker);
                        return outcomeWithRecovery({ catalogue: 'not-read', selection }, pendingMarker);
                    });
                }
                catch { /* keep marker for recheck */ }
            }
            const message = error instanceof Error ? error.message : String(error);
            const failure = message === 'storage-unreadable' || message === 'storage-write-failed' ? 'storage' : 'rejected';
            return marker === undefined
                ? { catalogue: 'not-read', selection: 'not-applied', failure }
                : { catalogue: 'not-read', selection: 'pending-verification', recoveryRequired: true, previousModels: [...marker.previousModels] };
        }
        if (recovered !== undefined)
            return recovered;
        if (!lifted || marker === undefined)
            return { catalogue: 'not-read', selection: 'not-applied', failure: 'rejected' };
        const liftedMarker = marker;
        let catalogue = 'read';
        try {
            const read = await this.catalog.read();
            if (read.ok && Array.isArray(read.models)
                && read.models.every(id => typeof id === 'string' && id.length > 0 && id.trim() === id)
                && new Set(read.models).size === read.models.length) {
                await this.options.onCatalog?.([...read.models], { token: liftedMarker.token, ...(liftRevision === undefined ? {} : { revision: liftRevision }) });
            }
            else if (read.ok && read.models === undefined) {
                // A read-only probe may only confirm reachability; no candidate set to submit.
            }
            else
                catalogue = 'failed';
        }
        catch {
            catalogue = 'failed';
        }
        try {
            const selection = await this.controller.withExclusive(async (io) => await this.restoreWithIO(io, key, liftedMarker));
            return outcomeWithRecovery({ catalogue, selection }, liftedMarker);
        }
        catch {
            return outcomeWithRecovery({ catalogue, selection: 'restore-failed' }, liftedMarker);
        }
    }
    findRecovery(snapshot) {
        if (snapshot?.ns !== this.options.ns)
            return { kind: 'unreadable' };
        const token = snapshot.value.refreshToken;
        if (typeof token !== 'number' || !Number.isFinite(token) || token <= 0)
            return { kind: 'none' };
        const key = refreshMarkerKey(this.options.ns, token);
        if (this.completedMarkers.has(key)) {
            try {
                this.storage.removeItem(key);
                this.completedMarkers.delete(key);
            }
            catch { /* still completed in memory */ }
            return { kind: 'none' };
        }
        let raw;
        try {
            raw = this.storage.getItem(key);
        }
        catch {
            return { kind: 'unreadable' };
        }
        if (raw === null) {
            // Compatibility with the v0.2.2 single-key marker; only the marker whose
            // exact token matches the fresh Host value is eligible for recovery.
            const legacyKey = `dsh-codexcli.pending.${this.options.ns}`;
            let legacyRaw;
            try {
                legacyRaw = this.storage.getItem(legacyKey);
            }
            catch {
                return { kind: 'unreadable' };
            }
            if (legacyRaw === null)
                return { kind: 'none' };
            if (this.completedMarkers.has(legacyKey)) {
                try {
                    this.storage.removeItem(legacyKey);
                    this.completedMarkers.delete(legacyKey);
                }
                catch { /* completed */ }
                return { kind: 'none' };
            }
            try {
                const parsedLegacy = JSON.parse(legacyRaw);
                if (parsedLegacy !== null && typeof parsedLegacy === 'object' && parsedLegacy.completed === true) {
                    // A completed legacy tombstone stays completed across later tokens;
                    // a valid tombstone for this namespace is never a recovery obligation.
                    if (parsedLegacy.ns === this.options.ns) {
                        try {
                            this.storage.removeItem(legacyKey);
                        }
                        catch { /* keep tombstone */ }
                        return { kind: 'none' };
                    }
                    return { kind: 'unreadable' };
                }
                const marker = parseLegacyMarker(parsedLegacy, this.options.ns);
                if (marker === undefined)
                    return { kind: 'unreadable' };
                // A well-formed legacy marker for a different token belongs to an
                // older completed/foreign lift, not to the current Host token. It must
                // not lock the panel; only corrupt markers stay conservative.
                if (marker.token !== token)
                    return { kind: 'none' };
                return { kind: 'found', key: legacyKey, marker };
            }
            catch {
                return { kind: 'unreadable' };
            }
        }
        try {
            const parsed = JSON.parse(raw);
            if (parsed !== null && typeof parsed === 'object' && parsed.completed === true) {
                if (parsed.ns === this.options.ns && parsed.token === token) {
                    // A completed tombstone may be cleaned lazily; it is never a recovery obligation.
                    try {
                        this.storage.removeItem(key);
                    }
                    catch { /* keep tombstone */ }
                    return { kind: 'none' };
                }
                return { kind: 'unreadable' };
            }
            const marker = parseMarker(parsed);
            if (marker === undefined || marker.ns !== this.options.ns || marker.token !== token
                || key !== refreshMarkerKey(marker.ns, marker.token))
                return { kind: 'unreadable' };
            return { kind: 'found', key, marker };
        }
        catch {
            return { kind: 'unreadable' };
        }
    }
    /** Recovers an interrupted transaction; never starts another lift over it. */
    async recoverMarker(key, marker) {
        try {
            const selection = await this.controller.withExclusive(async (io) => await this.restoreWithIO(io, key, marker));
            return { catalogue: 'not-read', selection };
        }
        catch {
            return { catalogue: 'not-read', selection: 'restore-failed' };
        }
    }
    async restoreWithIO(io, key, marker) {
        let snapshot = toRefreshSnapshot(await io.describe());
        if (snapshot.ns !== this.options.ns)
            return 'restore-failed';
        if (marker.previousModels.length === 0) {
            if (snapshot.value.refreshToken !== marker.token)
                return 'pending-verification';
            this.invalidateMarker(key, marker);
            return Array.isArray(snapshot.value.models) && snapshot.value.models.length === 0
                ? 'confirmed-original' : 'kept-foreign';
        }
        let decision = decideRestore(snapshot, marker);
        for (let attempt = 0; decision.kind === 'restore' && attempt < 2; attempt += 1) {
            const reply = await io.mutate(decision.ops, decision.expectedRevision);
            if (reply.ok && JSON.stringify(reply.value.value.models) === JSON.stringify(marker.previousModels)
                && reply.value.value.refreshToken === marker.token) {
                this.invalidateMarker(key, marker);
                return 'restored';
            }
            // Bound retries: a fresh read may safely authorise one more expected
            // revision; a still-conflicting or unknown second outcome keeps marker.
            snapshot = toRefreshSnapshot(await io.describe());
            if (snapshot.ns !== this.options.ns)
                return 'restore-failed';
            decision = decideRestore(snapshot, marker);
        }
        if (decision.kind === 'clear') {
            this.invalidateMarker(key, marker);
            return decision.reason === 'already-restored' ? 'restored' : 'kept-foreign';
        }
        if (decision.kind === 'restore')
            return 'restore-failed';
        if (decision.reason === 'foreign-token' || decision.reason === 'unset-models' || decision.reason === 'unknown-models-origin')
            return 'pending-verification';
        return 'restore-failed';
    }
    /**
     * Completed recovery must never regain write eligibility even when the
     * browser refuses removeItem. Try removal first; if that fails, overwrite the
     * marker with a non-recoverable tombstone (when setItem still works) and keep
     * an in-memory completed set so this coordinator ignores the stale marker.
     */
    invalidateMarker(key, marker) {
        try {
            this.storage.removeItem(key);
            this.completedMarkers.delete(key);
            return true;
        }
        catch { /* fall through to tombstone */ }
        this.completedMarkers.add(key);
        try {
            this.storage.setItem(key, JSON.stringify({ ns: marker.ns, token: marker.token, completed: true }));
            this.pendingInvalidations.delete(key);
        }
        catch {
            this.pendingInvalidations.set(key, marker);
        }
        return false;
    }
    /** True while a completed recovery marker could not be persisted as invalid. */
    hasPendingInvalidation() { return this.pendingInvalidations.size > 0; }
    /**
     * Explicit All writes must not race a still-recoverable marker left by a
     * completed refresh whose cleanup failed. Check the shared storage for the
     * current Host token and persist invalidation before allowing models: [].
     */
    ensureExplicitAllSafe(token) {
        this.retryPendingInvalidation();
        if (this.pendingInvalidations.size > 0)
            return false;
        if (typeof token !== 'number' || !Number.isFinite(token) || token <= 0)
            return true;
        const key = refreshMarkerKey(this.options.ns, token);
        let raw;
        try {
            raw = this.storage.getItem(key);
        }
        catch {
            return false;
        }
        if (raw !== null) {
            let parsed;
            try {
                parsed = JSON.parse(raw);
            }
            catch {
                return false;
            }
            if (parsed !== null && typeof parsed === 'object' && parsed.completed === true) {
                const row = parsed;
                if (row.ns !== this.options.ns || row.token !== token)
                    return false;
                try {
                    this.storage.removeItem(key);
                }
                catch { /* tombstone is already non-recoverable */ }
            }
            else {
                const marker = parseMarker(parsed);
                if (marker === undefined || marker.ns !== this.options.ns || marker.token !== token || key !== refreshMarkerKey(marker.ns, marker.token))
                    return false;
                this.invalidateMarker(key, marker);
                if (this.pendingInvalidations.has(key))
                    return false;
            }
        }
        const legacyKey = `dsh-codexcli.pending.${this.options.ns}`;
        let legacyRaw;
        try {
            legacyRaw = this.storage.getItem(legacyKey);
        }
        catch {
            return false;
        }
        if (legacyRaw !== null) {
            let parsed;
            try {
                parsed = JSON.parse(legacyRaw);
            }
            catch {
                return false;
            }
            if (parsed !== null && typeof parsed === 'object' && parsed.completed === true) {
                if (parsed.ns !== this.options.ns)
                    return false;
                try {
                    this.storage.removeItem(legacyKey);
                }
                catch { /* tombstone is already non-recoverable */ }
            }
            else {
                const marker = parseLegacyMarker(parsed, this.options.ns);
                if (marker === undefined)
                    return false;
                if (marker.token === token) {
                    this.invalidateMarker(legacyKey, marker);
                    if (this.pendingInvalidations.has(legacyKey))
                        return false;
                }
            }
        }
        return true;
    }
    /** Retry durable invalidation; false means explicit All writes must stay blocked. */
    retryPendingInvalidation() {
        for (const [key, marker] of [...this.pendingInvalidations]) {
            try {
                this.storage.removeItem(key);
                this.pendingInvalidations.delete(key);
                this.completedMarkers.delete(key);
                continue;
            }
            catch { /* try tombstone */ }
            try {
                this.storage.setItem(key, JSON.stringify({ ns: marker.ns, token: marker.token, completed: true }));
                this.pendingInvalidations.delete(key);
            }
            catch { /* still unresolved */ }
        }
        return this.pendingInvalidations.size === 0;
    }
    /** Stops new work and aborts lock waits; an already-lifted run keeps its restore obligation. */
    dispose() { this.disposed = true; this.abort.abort(); }
    whenIdle() {
        const waits = [];
        if (this.active !== undefined)
            waits.push(this.active);
        if (this.recovery !== undefined)
            waits.push(this.recovery);
        if (waits.length === 0)
            return Promise.resolve();
        return Promise.allSettled(waits).then(() => undefined);
    }
}
function outcomeWithRecovery(outcome, marker) {
    if (outcome.selection !== 'pending-verification' && outcome.selection !== 'restore-failed')
        return outcome;
    return { ...outcome, recoveryRequired: true, previousModels: [...marker.previousModels] };
}
function toRefreshSnapshot(snapshot) {
    return { ...snapshot, modelsOrigin: snapshot.modelsOrigin ?? 'unknown' };
}
