/**
 * Pure instant-settings controller for v0.2.3.
 *
 * No React, Remote, DOM or storage imports: the client bridge injects a Host
 * face and the UI only reads snapshots and dispatches intents. All writes for
 * the namespace pass through this one serial arbiter.
 */
function clone(value) { return structuredClone(value); }
function same(field, left, right) {
    return field === 'cli' ? (left ?? null) === (right ?? null) : JSON.stringify(left) === JSON.stringify(right);
}
function valueOf(snapshot, field) {
    if (field === 'profile')
        return snapshot.value.injectThirdPartyProfile ?? false;
    if (field === 'models')
        return clone(snapshot.value.models ?? []);
    return snapshot.value.codexBin ?? null;
}
function opsOf(field, target) {
    if (field === 'profile')
        return [{ op: 'set', path: ['injectThirdPartyProfile'], value: Boolean(target) }];
    if (field === 'models')
        return [{ op: 'set', path: ['models'], value: clone(target) }];
    return target === null ? [{ op: 'unset', path: ['codexBin'] }] : [{ op: 'set', path: ['codexBin'], value: target }];
}
function conforms(snapshot, ns) {
    return snapshot.ns === ns && Number.isInteger(snapshot.revision) && snapshot.revision >= 0 && typeof snapshot.writable === 'boolean';
}
/**
 * One writer, one namespace. A rejected intent cancels every queued model
 * intent derived from that optimistic baseline; only an explicit retry may
 * start a new baseline from the latest confirmed document.
 */
export class SettingsController {
    host;
    options;
    snapshot;
    status = 'idle';
    optimistic = {};
    pending = {};
    errors = {};
    retryTargets = {};
    startToken = 0;
    activeIntent;
    exclusiveHeld = false;
    exclusiveTail = Promise.resolve();
    refreshWindows = 0;
    activeLease;
    nextSequence = 0;
    pendingExclusives = 0;
    exclusiveBarrier;
    generation = {};
    failedUpTo = {};
    deferred = new Set();
    queue = [];
    listeners = new Set();
    epochValue = 0;
    worker;
    disposed = false;
    cliDraftValue;
    cliBase;
    now;
    constructor(host, options) {
        this.host = host;
        this.options = options;
        this.now = options.now ?? Date.now;
    }
    get epoch() { return this.epochValue; }
    getState() {
        return {
            status: this.status,
            snapshot: this.snapshot,
            optimistic: { ...this.optimistic },
            pending: { ...this.pending },
            errors: { ...this.errors },
            cliDraft: this.cliDraftValue,
            busy: this.worker !== undefined,
            epoch: this.epochValue,
            retry: Object.fromEntries(Object.entries(this.retryTargets).map(([field, record]) => [field, clone(record.target)])),
            refreshing: this.refreshWindows > 0,
        };
    }
    subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
    notify() { if (this.disposed)
        return; for (const listener of this.listeners)
        listener(); this.options.onChange?.(); }
    async start() {
        if (this.disposed)
            return;
        const token = ++this.startToken;
        this.status = 'loading';
        this.notify();
        try {
            const reply = await this.host.describe();
            if (this.disposed || token !== this.startToken)
                return;
            if (reply.ok && this.admit(reply.value)) {
                this.snapshot = reply.value;
                this.status = 'ready';
            }
            else if (!this.disposed && token === this.startToken)
                this.status = 'failed';
        }
        catch {
            if (!this.disposed && token === this.startToken)
                this.status = 'failed';
        }
        this.notify();
    }
    /** Inject a real settings/document-updated or reconnect snapshot. */
    acceptExternal(snapshot) {
        if (this.disposed || this.snapshot === undefined || !this.admit(snapshot, true))
            return;
        const old = this.snapshot;
        this.snapshot = snapshot;
        this.invalidateStaleRetries(snapshot);
        if (!snapshot.writable) {
            this.cancelForReadonly();
            this.notify();
            return;
        }
        // Retire old errors first; a newly detected conflict below must survive.
        for (const field of Object.keys(this.errors)) {
            if (!same(field, valueOf(old, field), valueOf(snapshot, field)))
                this.clearError(field);
        }
        for (const field of Object.keys(this.optimistic)) {
            const remote = valueOf(snapshot, field);
            const oldValue = valueOf(old, field);
            const active = this.activeIntent?.field === field ? this.activeIntent : undefined;
            const target = this.optimistic[field];
            if (same(field, oldValue, remote)) {
                // No new value evidence: same-revision or unrelated snapshots cannot cancel intent.
            }
            else if (active !== undefined && same(field, active.target, remote)) {
                // Event for our own in-flight write may precede its ACK. Keep newer final intent.
                if (field === 'cli' && this.cliDraftValue !== undefined)
                    this.cliBase = remote;
                this.clearError(field);
            }
            else if (same(field, target, remote)) {
                this.cancelDependents(field);
                this.clearError(field);
            }
            else {
                this.cancelDependents(field);
                this.setError(field, 'external-edit');
            }
        }
        if (this.cliDraftValue !== undefined && !this.pending.cli && !same('cli', valueOf(old, 'cli'), valueOf(snapshot, 'cli'))) {
            this.cliDraftValue = undefined;
            this.cliBase = undefined;
            this.setError('cli', 'external-edit');
        }
        this.notify();
    }
    setWritableSnapshot(snapshot) { this.acceptExternal(snapshot); }
    /** Resolves once every accepted, currently eligible intent has settled. */
    whenIdle() {
        if (this.disposed)
            return Promise.resolve();
        return this.waitIdle().then(() => undefined);
    }
    dispose() { this.disposed = true; this.epochValue += 1; this.queue.length = 0; this.listeners.clear(); }
    /** Monotonic snapshot admission shared by start, external events and every await. */
    admit(snapshot, trustedEvent = false) {
        if (this.disposed || !conforms(snapshot, this.options.ns))
            return false;
        if (this.snapshot === undefined)
            return true;
        if (snapshot.revision > this.snapshot.revision)
            return true;
        // Same-revision reads are allowed, but a late response can never widen a read-only capability.
        return snapshot.revision === this.snapshot.revision && (trustedEvent || !(snapshot.writable && !this.snapshot.writable));
    }
    invalidateStaleRetries(snapshot) {
        for (const field of Object.keys(this.retryTargets)) {
            const retry = this.retryTargets[field];
            if (retry !== undefined && !same(field, retry.baseline, valueOf(snapshot, field)))
                this.clearError(field);
        }
    }
    cancelForReadonly() {
        this.queue.length = 0;
        for (const field of Object.keys(this.optimistic))
            this.cancelDependents(field);
        this.cliDraftValue = undefined;
        this.cliBase = undefined;
    }
    // --- UI-facing intents -------------------------------------------------
    setProfile(target) { this.enqueue('profile', target); }
    toggleProfile() { if (this.status === 'ready')
        this.setProfile(!Boolean(this.effective('profile'))); }
    confirmedCatalog() { return this.catalogInfo().ids; }
    catalogInfo() {
        const info = this.options.getCatalogInfo?.();
        if (info !== undefined)
            return info;
        // Probe-only shorthand: callers without evidence still get the pure
        // controller, but production always supplies the full evidence object.
        return { ids: this.options.getCatalog?.() ?? [], full: true };
    }
    /**
     * One switch per model. Persisted semantics stay `[]` = unrestricted and a
     * non-empty array = explicit allowlist. Turning any model off from `[]`
     * materializes the remaining complete catalogue. Turning a model back on
     * normalizes to `[]` only when the intent can carry a complete-catalogue
     * enable proof; every other enable stays explicit.
     */
    toggleModel(id) {
        if (this.disposed || this.status !== 'ready' || !this.snapshot?.writable)
            return;
        if (typeof id !== 'string' || id.length === 0)
            return;
        const effective = this.effective('models');
        const raw = Array.isArray(effective) ? effective.filter((item) => typeof item === 'string' && item.length > 0) : [];
        const explicit = [...new Set(raw)];
        const info = this.catalogInfo();
        const ids = [...new Set(info.ids)];
        const unrestricted = explicit.length === 0;
        const on = unrestricted || explicit.includes(id);
        if (on) {
            if (unrestricted) {
                if (!info.full || ids.length === 0 || !ids.includes(id)) {
                    this.setError('models', 'catalogue-required');
                    this.notify();
                    return;
                }
                if (ids.length <= 1) {
                    this.setError('models', 'last-model');
                    this.notify();
                    return;
                }
                const proof = {
                    action: 'disable', id, baseline: [],
                    ...(info.contextKey === undefined ? {} : { contextKey: info.contextKey }),
                    ...(info.generation === undefined ? {} : { generation: info.generation }),
                };
                this.enqueue('models', ids.filter(item => item !== id), undefined, proof);
                return;
            }
            const next = explicit.filter(item => item !== id);
            const confirmed = next.filter(item => ids.includes(item));
            if (next.length === 0 || confirmed.length === 0) {
                this.setError('models', 'last-model');
                this.notify();
                return;
            }
            this.enqueue('models', next);
            return;
        }
        const next = [...explicit, id];
        const completesFull = info.full && ids.length > 0
            && ids.every(candidate => next.includes(candidate))
            && next.every(candidate => ids.includes(candidate));
        if (completesFull) {
            const proof = {
                action: 'enable', id, baseline: [...explicit],
                ...(info.contextKey === undefined ? {} : { contextKey: info.contextKey }),
                ...(info.generation === undefined ? {} : { generation: info.generation }),
            };
            this.enqueue('models', [], undefined, proof);
        }
        else {
            this.enqueue('models', next);
        }
    }
    editCli(text) {
        if (this.disposed || this.status !== 'ready' || !this.snapshot?.writable)
            return;
        if (this.cliDraftValue === undefined)
            this.cliBase = this.snapshot === undefined ? undefined : valueOf(this.snapshot, 'cli');
        this.cliDraftValue = text;
        this.notify();
    }
    commitCli() {
        if (this.cliDraftValue === undefined || this.snapshot === undefined)
            return;
        const target = this.cliDraftValue.trim() === '' ? null : this.cliDraftValue.trim();
        if (this.cliBase !== undefined && !same('cli', valueOf(this.snapshot, 'cli'), this.cliBase)
            && !same('cli', target, valueOf(this.snapshot, 'cli'))) {
            this.cliDraftValue = undefined;
            this.cliBase = undefined;
            this.setError('cli', 'external-edit');
            this.notify();
            return;
        }
        if (same('cli', target, valueOf(this.snapshot, 'cli')) && !this.pending.cli) {
            this.cliDraftValue = undefined;
            this.cliBase = undefined;
            this.notify();
            return;
        }
        this.enqueue('cli', target);
    }
    retry(field) {
        const record = this.retryTargets[field];
        if (record === undefined || !this.snapshot?.writable || !same(field, record.baseline, valueOf(this.snapshot, field)))
            return;
        // A retry replays the exact intent, including its enable proof. There is
        // no fallback to a different target when that proof is no longer valid.
        this.enqueue(field, record.target, record.baseline, record.proof);
    }
    /** Clear a local field error without starting a write (used after a successful refresh). */
    clearFieldError(field) {
        if (this.disposed)
            return;
        this.clearError(field);
        this.notify();
    }
    setDeferred(field, deferred) {
        if (deferred)
            this.deferred.add(field);
        else
            this.deferred.delete(field);
        if (!deferred)
            this.kick();
    }
    /** Refresh guards: reject model intents/retry immediately, defer CLI writes, allow Profile. */
    beginRefreshWindow() {
        if (this.disposed)
            return;
        this.refreshWindows += 1;
        this.deferred.add('cli');
        this.notify();
    }
    endRefreshWindow() {
        this.refreshWindows = Math.max(0, this.refreshWindows - 1);
        if (this.refreshWindows === 0)
            this.deferred.delete('cli');
        this.kick();
        this.notify();
    }
    /**
     * Single arbiter entry for atomic multi-field work such as refresh
     * lift/restore. It drains ordinary intents, then excludes new ones until the
     * task settles. I/O returned here uses the same snapshot admission rules.
     *
     * Non-reentrant: a task must never await another `withExclusive` on this
     * controller (that waits on its own lease). Refresh orchestration should
     * also coalesce repeated refresh requests instead of nesting exclusives.
     */
    async withExclusive(task) {
        if (this.disposed)
            throw new Error('controller disposed');
        if (this.pendingExclusives === 0)
            this.exclusiveBarrier = this.nextSequence;
        this.pendingExclusives += 1;
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        const previous = this.exclusiveTail;
        this.exclusiveTail = previous.then(() => gate);
        await previous;
        try {
            while (true) {
                await this.waitIdle();
                if (this.disposed)
                    throw new Error('controller disposed');
                this.exclusiveHeld = true;
                if (this.worker === undefined && !this.queue.some(intent => this.eligible(intent)))
                    break;
                this.exclusiveHeld = false;
            }
            const epoch = this.epochValue;
            const lease = { state: 'open' };
            this.activeLease = lease;
            let ioBusy = false;
            const pendingIO = new Set();
            const ensure = () => {
                if (this.disposed || this.epochValue !== epoch || this.activeLease !== lease)
                    throw new Error('exclusive lease no longer owns controller');
            };
            const operation = async (body) => {
                ensure();
                if (lease.state !== 'open')
                    throw new Error('exclusive lease is draining and rejects new IO');
                if (ioBusy)
                    throw new Error('exclusive IO operations must be serial');
                ioBusy = true;
                const running = body();
                pendingIO.add(running);
                try {
                    const value = await running;
                    ensure();
                    return value;
                }
                finally {
                    pendingIO.delete(running);
                    ioBusy = false;
                }
            };
            const io = {
                describe: () => operation(async () => {
                    const reply = await this.host.describe();
                    ensure();
                    if (!reply.ok || !this.admit(reply.value))
                        throw new Error('snapshot not admitted');
                    if (!reply.value.writable)
                        this.cancelForReadonly();
                    this.snapshot = reply.value;
                    this.invalidateStaleRetries(reply.value);
                    this.notify();
                    return reply.value;
                }),
                mutate: async (ops, expectedRevision) => {
                    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
                        return { ok: false, error: { code: 'settings/invalid-revision' } };
                    if (this.snapshot?.revision !== expectedRevision || !this.snapshot.writable)
                        return { ok: false, error: { code: 'settings/conflict' } };
                    try {
                        return await operation(async () => {
                            ensure();
                            const current = this.snapshot;
                            if (current === undefined || !current.writable || current.revision !== expectedRevision)
                                return { ok: false, error: { code: 'settings/conflict' } };
                            const reply = await this.host.mutate(this.options.ns, ops, expectedRevision);
                            ensure();
                            if (reply.ok) {
                                if (!this.admit(reply.value))
                                    return { ok: false, error: { code: 'settings/stale-response' } };
                                if (!reply.value.writable)
                                    this.cancelForReadonly();
                                this.snapshot = reply.value;
                                this.invalidateStaleRetries(reply.value);
                                this.notify();
                            }
                            return reply;
                        });
                    }
                    catch (error) {
                        return { ok: false, error: { code: 'controller/exclusive-io', message: error instanceof Error ? error.message : String(error) } };
                    }
                },
            };
            let result;
            let taskError;
            try {
                result = await task(io);
            }
            catch (error) {
                taskError = error;
            }
            // Stop accepting new IO first, but keep the lease valid while already
            // issued Host operations receive their ACK. Then release only after drain.
            lease.state = 'draining';
            while (pendingIO.size > 0)
                await Promise.allSettled([...pendingIO]);
            lease.state = 'released';
            if (taskError !== undefined)
                throw taskError;
            return result;
        }
        finally {
            this.pendingExclusives = Math.max(0, this.pendingExclusives - 1);
            if (this.pendingExclusives === 0)
                this.exclusiveBarrier = undefined;
            if (this.activeLease !== undefined) {
                this.activeLease.state = 'released';
                this.activeLease = undefined;
            }
            this.exclusiveHeld = false;
            release();
            if (!this.disposed) {
                this.kick();
                this.notify();
            }
        }
    }
    // --- Single serial writer ---------------------------------------------
    effective(field) {
        return Object.hasOwn(this.optimistic, field) ? this.optimistic[field] : this.snapshot ? valueOf(this.snapshot, field) : undefined;
    }
    clearError(field) { delete this.errors[field]; delete this.retryTargets[field]; }
    setError(field, code, detail) { this.errors[field] = detail === undefined ? { code } : { code, detail }; }
    cancelDependents(field) {
        this.failedUpTo[field] = Math.max(this.failedUpTo[field] ?? 0, this.generation[field] ?? 0);
        delete this.optimistic[field];
        delete this.pending[field];
        this.generation[field] = (this.generation[field] ?? 0) + 1;
    }
    enqueue(field, target, baselineOverride, proof) {
        if (this.disposed || this.status !== 'ready' || !this.snapshot?.writable)
            return;
        if (field === 'models' && this.refreshWindows > 0)
            return;
        if (field === 'models' && Array.isArray(target) && target.length > 0) {
            const catalog = this.confirmedCatalog();
            if (!target.some(id => catalog.includes(id))) {
                this.setError('models', 'no-confirmed-model');
                this.notify();
                return;
            }
        }
        if (this.pending[field] && same(field, target, this.optimistic[field]))
            return;
        if (field === 'cli' && this.cliBase !== undefined && !same('cli', valueOf(this.snapshot, 'cli'), this.cliBase)
            && !same('cli', target, valueOf(this.snapshot, 'cli'))) {
            this.cliDraftValue = undefined;
            this.cliBase = undefined;
            this.setError('cli', 'external-edit');
            this.notify();
            return;
        }
        const baseGeneration = this.generation[field] ?? 0;
        const baseline = baselineOverride === undefined ? this.effective(field) : clone(baselineOverride);
        this.generation[field] = baseGeneration + 1;
        const generation = this.generation[field];
        this.optimistic[field] = clone(target);
        this.pending[field] = true;
        this.clearError(field);
        const savedProof = proof === undefined ? undefined : clone(proof);
        this.queue.push({ field, sequence: ++this.nextSequence, generation, baseGeneration, target: clone(target), baseline: clone(baseline), ...(savedProof === undefined ? {} : { proof: savedProof }) });
        this.kick();
        this.notify();
    }
    kick() {
        if (this.worker !== undefined || this.disposed || this.exclusiveHeld)
            return;
        if (!this.queue.some(intent => this.eligible(intent)))
            return;
        this.worker = this.runWorker().finally(() => {
            this.worker = undefined;
            if (!this.disposed) {
                this.kick();
                this.notify();
            }
        });
    }
    async waitIdle() {
        while (!this.disposed && (this.worker !== undefined || this.queue.some(intent => this.eligible(intent)))) {
            if (this.worker === undefined)
                this.kick();
            const worker = this.worker;
            if (worker === undefined)
                break;
            await worker.catch(() => { });
        }
    }
    async runWorker() {
        while (!this.disposed && !this.exclusiveHeld) {
            const index = this.queue.findIndex(intent => this.eligible(intent));
            if (index < 0)
                return;
            const intent = this.queue.splice(index, 1)[0];
            await this.flush(intent);
        }
    }
    eligible(intent) {
        if (this.deferred.has(intent.field))
            return false;
        return this.pendingExclusives === 0 || this.exclusiveBarrier === undefined || intent.sequence <= this.exclusiveBarrier;
    }
    async flush(intent) {
        const { field, generation, target } = intent;
        const epoch = this.epochValue;
        this.activeIntent = intent;
        try {
            if (this.failedUpTo[field] !== undefined && intent.baseGeneration <= this.failedUpTo[field])
                return;
            let reply;
            try {
                reply = await this.host.describe();
            }
            catch {
                reply = { ok: false };
            }
            if (this.disposed || this.epochValue !== epoch)
                return;
            if (!reply.ok || !this.admit(reply.value)) {
                this.reject(field, intent, 'describe-failed');
                return;
            }
            this.snapshot = reply.value;
            this.invalidateStaleRetries(reply.value);
            if (!reply.value.writable) {
                this.reject(field, intent, 'readonly');
                return;
            }
            if (same(field, target, valueOf(reply.value, field))) {
                this.settle(field, intent);
                return;
            }
            if (field === 'models' && this.options.validateModels !== undefined) {
                const verdict = this.options.validateModels(reply.value, Array.isArray(target) ? target : [], intent.baseline, intent.proof);
                if (verdict !== true) {
                    this.reject(field, intent, typeof verdict === 'string' ? verdict : 'models-context-changed');
                    return;
                }
            }
            const base = valueOf(reply.value, field);
            // The field must still look as it did when this intent's optimistic baseline
            // was formed. A newer revision acquired by re-reading is not permission to
            // overwrite a same-field external change.
            if (!same(field, intent.baseline, base) && !same(field, target, base)) {
                this.reject(field, intent, 'external-edit');
                return;
            }
            let result;
            try {
                result = await this.host.mutate(this.options.ns, opsOf(field, target), reply.value.revision);
            }
            catch {
                result = { ok: false, error: { code: 'transport/unknown' } };
            }
            if (this.disposed || this.epochValue !== epoch)
                return;
            if (result.ok) {
                if (!this.admit(result.value)) {
                    if (this.generation[field] === generation)
                        this.reject(field, intent, 'stale-response');
                    return;
                }
                this.snapshot = result.value;
                this.invalidateStaleRetries(result.value);
                if (!same(field, target, valueOf(result.value, field))) {
                    this.reject(field, intent, 'unexpected-response');
                    return;
                }
                if (this.generation[field] === generation)
                    this.settle(field, intent);
                else if (field === 'cli' && this.cliBase !== undefined)
                    this.cliBase = valueOf(result.value, 'cli');
                return;
            }
            const code = result.error?.code;
            if (code === 'settings/rejected') {
                this.reject(field, intent, 'settings/rejected', result.error?.message);
                return;
            }
            // Only settings/rejected proves the Host did not apply the write. Carrier
            // failures (gateway/internal), thrown transports, malformed success-shaped
            // ACKs and conflicts must all be reconciled against a fresh describe first.
            const definiteReject = code === 'settings/missing-namespace' || code === 'settings/invalid-revision' || code === 'settings/forbidden';
            {
                let check;
                try {
                    check = await this.host.describe();
                }
                catch {
                    check = { ok: false };
                }
                if (this.disposed || this.epochValue !== epoch)
                    return;
                if (!check.ok || !this.admit(check.value)) {
                    this.reject(field, intent, 'uncertain');
                    return;
                }
                this.snapshot = check.value;
                this.invalidateStaleRetries(check.value);
                if (same(field, target, valueOf(check.value, field))) {
                    this.settle(field, intent);
                    return;
                }
                if (code !== 'settings/conflict' || this.generation[field] !== generation
                    || !same(field, base, valueOf(check.value, field)) || !check.value.writable || this.deferred.has(field)) {
                    this.reject(field, intent, definiteReject ? code : code === 'settings/conflict' ? 'conflict' : 'uncertain');
                    return;
                }
                // A conflict retry is another model mutate against a newer snapshot: the
                // same context validation must gate it before the retry is sent.
                if (field === 'models' && this.options.validateModels !== undefined) {
                    const verdict = this.options.validateModels(check.value, Array.isArray(target) ? target : [], intent.baseline, intent.proof);
                    if (verdict !== true) {
                        this.reject(field, intent, typeof verdict === 'string' ? verdict : 'models-context-changed');
                        return;
                    }
                }
                let retried;
                try {
                    retried = await this.host.mutate(this.options.ns, opsOf(field, target), check.value.revision);
                }
                catch {
                    retried = { ok: false, error: { code: 'transport/unknown' } };
                }
                if (this.disposed || this.epochValue !== epoch)
                    return;
                if (retried.ok && this.admit(retried.value) && same(field, target, valueOf(retried.value, field))) {
                    this.snapshot = retried.value;
                    this.invalidateStaleRetries(retried.value);
                    this.settle(field, intent);
                    return;
                }
                // Every retry attempt shares the same unknown-outcome reconciliation path.
                let finalCheck;
                try {
                    finalCheck = await this.host.describe();
                }
                catch {
                    finalCheck = { ok: false };
                }
                if (this.disposed || this.epochValue !== epoch)
                    return;
                if (finalCheck.ok && this.admit(finalCheck.value)) {
                    this.snapshot = finalCheck.value;
                    this.invalidateStaleRetries(finalCheck.value);
                    if (same(field, target, valueOf(finalCheck.value, field))) {
                        this.settle(field, intent);
                        return;
                    }
                }
                const retryCode = retried.ok ? 'uncertain' : (retried.error?.code ?? 'uncertain');
                this.reject(field, intent, retryCode === 'settings/rejected' ? 'settings/rejected' : 'uncertain');
                return;
            }
            const failure = result;
            this.reject(field, intent, failure.error?.code ?? 'rejected', failure.error?.message);
        }
        finally {
            if (this.activeIntent === intent)
                this.activeIntent = undefined;
        }
    }
    settle(field, intent) {
        if (this.generation[field] === intent.generation) {
            delete this.optimistic[field];
            delete this.pending[field];
            this.clearError(field);
        }
        if (field === 'cli' && this.cliDraftValue !== undefined) {
            if (this.cliDraftValue.trim() === (intent.target ?? '')) {
                this.cliDraftValue = undefined;
                this.cliBase = undefined;
            }
            else
                this.cliBase = intent.target;
        }
    }
    reject(field, intent, code, detail) {
        if (this.generation[field] !== intent.generation) {
            if (field === 'models') {
                this.cancelDependents(field);
                this.setError(field, 'dependent-cancelled', code);
                this.notify();
            }
            return;
        }
        this.cancelDependents(field);
        this.setError(field, code, detail);
        if (code === 'settings/rejected' && this.snapshot !== undefined
            && same(field, intent.baseline, valueOf(this.snapshot, field))
            && !same(field, intent.target, valueOf(this.snapshot, field))) {
            this.retryTargets[field] = { target: clone(intent.target), baseline: clone(intent.baseline), ...(intent.proof === undefined ? {} : { proof: clone(intent.proof) }) };
        }
        if (field === 'cli' && this.cliDraftValue !== undefined && this.cliDraftValue.trim() === (intent.target ?? '')) {
            this.cliDraftValue = undefined;
            this.cliBase = undefined;
        }
        this.notify();
    }
}
