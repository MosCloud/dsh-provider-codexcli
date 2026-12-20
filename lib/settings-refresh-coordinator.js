/** Web Locks adapter retained as a no-write interface for callers that inspect capability. */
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
/**
 * Deliberate temporary no-op coordinator. It never acquires a lock, reads a
 * catalogue, touches storage or sends a settings mutation. Its three legacy
 * validation hooks are pure conservative answers: full-catalogue normalization
 * and marker cleanup are not authorized in this build.
 */
export class SettingsRefreshCoordinator {
    constructor(_controller, _storage, _catalog, _options) { }
    /** No fetch, no lift, no marker, no lock, no mutation. */
    refresh() {
        return Promise.resolve({ catalogue: 'not-read', selection: 'not-applied', failure: 'disabled' });
    }
    /** Never auto-restore an old marker. Explicit user recovery lives in the client UI. */
    recover() {
        return Promise.resolve(undefined);
    }
    hasPendingInvalidation() { return false; }
    /** Never authorize `models: []` normalization from this coordinator. */
    ensureExplicitAllSafe(_token) { return false; }
    retryPendingInvalidation() { return false; }
    dispose() { }
    whenIdle() { return Promise.resolve(); }
}
