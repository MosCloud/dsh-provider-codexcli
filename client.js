/**
 * Client half: a Settings section for this bundle, plus its navigation icon.
 *
 * `settings.section` is the Settings dialog's own navigation list — the place
 * neighbouring plugins (sidebar cards, prompt enhancement) occupy — so the
 * panel lands beside them instead of inside Settings → Models, whose provider
 * editors are curated per adapter family and never open for a third-party
 * adapter.
 *
 * Values and writes come from the Host settings document through
 * `ctx.remote.settings`: `describe()` reports every live namespace with its
 * value and revision, `mutate()` submits path operations under that revision.
 */
window.__ModuleLoader__.load({
  id: 'dsh-provider-codexcli',
  factory(require) {
    const React = require('react')

    /* @generated v023-settings-runtime:start */
    const SETTINGS_RUNTIME = (() => {
      const factories = {
"./settings-refresh.js": function(module, exports, require) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.refreshMarkerKey = void 0;
exports.parseMarker = parseMarker;
exports.parseLegacyMarker = parseLegacyMarker;
exports.liftOps = liftOps;
exports.decideRestore = decideRestore;
exports.describeOutcome = describeOutcome;
const refreshMarkerKey = (ns, token) => `dsh-codexcli-refresh:${ns}:${token}`;
exports.refreshMarkerKey = refreshMarkerKey;
function parseMarker(raw) {
    if (raw === null || typeof raw !== 'object')
        return undefined;
    const value = raw;
    if (typeof value.ns !== 'string' || value.ns.trim().length === 0 || value.ns !== value.ns.trim())
        return undefined;
    if (typeof value.token !== 'number' || !Number.isSafeInteger(value.token) || value.token <= 0)
        return undefined;
    if (typeof value.started !== 'number' || !Number.isFinite(value.started) || value.started <= 0)
        return undefined;
    if (!Array.isArray(value.previousModels) || !value.previousModels.every(id => typeof id === 'string' && id.length > 0 && id.trim() === id))
        return undefined;
    if (new Set(value.previousModels).size !== value.previousModels.length)
        return undefined;
    return { ns: value.ns, token: value.token, previousModels: [...value.previousModels], started: value.started };
}
function parseLegacyMarker(raw, ns, now = Date.now()) {
    if (raw === null || typeof raw !== 'object' || ns.trim().length === 0)
        return undefined;
    const value = raw;
    if (typeof value.token !== 'number' || !Number.isFinite(value.token) || value.token <= 0)
        return undefined;
    if (!Array.isArray(value.models))
        return undefined;
    if (!value.models.every(id => typeof id === 'string' && id.length > 0 && id.trim() === id))
        return undefined;
    if (new Set(value.models).size !== value.models.length)
        return undefined;
    return { ns, token: value.token, previousModels: [...value.models], started: now };
}
function liftOps(token) {
    if (!Number.isSafeInteger(token) || token <= 0)
        throw new RangeError('refresh token must be a positive safe integer');
    return [{ op: 'set', path: ['models'], value: [] }, { op: 'set', path: ['refreshToken'], value: token }];
}
function decideRestore(snapshot, marker) {
    if (snapshot.ns !== marker.ns)
        return { kind: 'keep', reason: 'wrong-namespace' };
    if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0)
        return { kind: 'keep', reason: 'invalid-revision' };
    if (snapshot.writable !== true)
        return { kind: 'keep', reason: 'readonly' };
    if (snapshot.value.refreshToken !== marker.token)
        return { kind: 'keep', reason: 'foreign-token' };
    if (snapshot.modelsOrigin === 'unset')
        return { kind: 'keep', reason: 'unset-models' };
    if (snapshot.modelsOrigin !== 'explicit')
        return { kind: 'keep', reason: 'unknown-models-origin' };
    const models = snapshot.value.models;
    if (!Array.isArray(models) || !models.every(id => typeof id === 'string' && id.length > 0 && id.trim() === id))
        return { kind: 'keep', reason: 'unexpected-model-state' };
    if (models.length === 0) {
        if (marker.previousModels.length === 0)
            return { kind: 'clear', reason: 'already-restored' };
        return { kind: 'restore', ops: [{ op: 'set', path: ['models'], value: [...marker.previousModels] }], expectedRevision: snapshot.revision };
    }
    if (modelsEqual(models, marker.previousModels))
        return { kind: 'clear', reason: 'already-restored' };
    return { kind: 'clear', reason: 'foreign-selection' };
}
function modelsEqual(left, right) {
    return left.length === right.length && left.every((id, index) => id === right[index]);
}
function describeOutcome(outcome) {
    return [`catalogue:${outcome.catalogue}`, `selection:${outcome.selection}`];
}

},
"./settings-controller.js": function(module, exports, require) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SettingsController = void 0;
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
class SettingsController {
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
            }
            else if (active !== undefined && same(field, active.target, remote)) {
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
    whenIdle() {
        if (this.disposed)
            return Promise.resolve();
        return this.waitIdle().then(() => undefined);
    }
    dispose() { this.disposed = true; this.epochValue += 1; this.queue.length = 0; this.listeners.clear(); }
    admit(snapshot, trustedEvent = false) {
        if (this.disposed || !conforms(snapshot, this.options.ns))
            return false;
        if (this.snapshot === undefined)
            return true;
        if (snapshot.revision > this.snapshot.revision)
            return true;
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
    setProfile(target) { this.enqueue('profile', target); }
    toggleProfile() { if (this.status === 'ready')
        this.setProfile(!Boolean(this.effective('profile'))); }
    get modelScope() {
        const value = this.effective('models');
        return Array.isArray(value) && value.length > 0 ? { mode: 'custom', ids: value } : { mode: 'all', ids: [] };
    }
    confirmedCatalog() { return this.options.getCatalog?.() ?? []; }
    setAllModels() { this.enqueue('models', []); }
    setCustomFromCatalog() {
        const ids = this.confirmedCatalog();
        if (ids.length === 0) {
            this.setError('models', 'catalogue-required');
            this.notify();
            return;
        }
        this.enqueue('models', [...ids]);
    }
    toggleModel(id) {
        const scope = this.modelScope;
        if (scope.mode === 'all') {
            const catalog = this.confirmedCatalog();
            if (!catalog.includes(id))
                return;
            if (catalog.length <= 1) {
                this.setError('models', 'last-model');
                this.notify();
                return;
            }
            this.enqueue('models', catalog.filter(item => item !== id));
            return;
        }
        if (scope.ids.includes(id)) {
            const next = scope.ids.filter(item => item !== id);
            const confirmed = next.filter(item => this.confirmedCatalog().includes(item));
            if (next.length === 0 || confirmed.length === 0) {
                this.setError('models', 'last-model');
                this.notify();
                return;
            }
            this.enqueue('models', next);
        }
        else
            this.enqueue('models', [...scope.ids, id]);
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
        this.enqueue(field, record.target, record.baseline);
    }
    setDeferred(field, deferred) {
        if (deferred)
            this.deferred.add(field);
        else
            this.deferred.delete(field);
        if (!deferred)
            this.kick();
    }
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
    enqueue(field, target, baselineOverride) {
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
        this.queue.push({ field, sequence: ++this.nextSequence, generation, baseGeneration, target: clone(target), baseline: clone(baseline) });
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
                const verdict = this.options.validateModels(reply.value, Array.isArray(target) ? target : [], intent.baseline);
                if (verdict !== true) {
                    this.reject(field, intent, typeof verdict === 'string' ? verdict : 'models-context-changed');
                    return;
                }
            }
            const base = valueOf(reply.value, field);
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
                if (field === 'models' && this.options.validateModels !== undefined) {
                    const verdict = this.options.validateModels(check.value, Array.isArray(target) ? target : [], intent.baseline);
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
            this.retryTargets[field] = { target: clone(intent.target), baseline: clone(intent.baseline) };
        }
        if (field === 'cli' && this.cliDraftValue !== undefined && this.cliDraftValue.trim() === (intent.target ?? '')) {
            this.cliDraftValue = undefined;
            this.cliBase = undefined;
        }
        this.notify();
    }
}
exports.SettingsController = SettingsController;

},
"./settings-refresh-coordinator.js": function(module, exports, require) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SettingsRefreshCoordinator = void 0;
exports.createWebLocksAdapter = createWebLocksAdapter;
const settings_refresh_ts_1 = require("./settings-refresh.ts");
function createWebLocksAdapter(manager) {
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
class SettingsRefreshCoordinator {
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
            catch { }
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
                if (!current.writable) {
                    return { catalogue: 'not-read', selection: 'pending-verification', recoveryRequired: true, previousModels: [...recovery.marker.previousModels] };
                }
                found = recovery.marker;
                const selection = await this.restoreWithIO(io, recovery.key, recovery.marker);
                return outcomeWithRecovery({ catalogue: 'not-read', selection }, recovery.marker);
            });
        }
        catch {
            if (found !== undefined) {
                return {
                    catalogue: 'not-read',
                    selection: 'restore-failed',
                    recoveryRequired: true,
                    previousModels: [...found.previousModels],
                };
            }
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
            return { catalogue: 'not-read', selection: 'not-applied' };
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
            return { catalogue: 'not-read', selection: 'not-applied' };
        }
        if (release === undefined || this.disposed) {
            this.controller.endRefreshWindow();
            release?.();
            return { catalogue: 'not-read', selection: 'not-applied' };
        }
        if (this.options.canRefresh !== undefined && !this.options.canRefresh()) {
            this.controller.endRefreshWindow();
            release?.();
            return { catalogue: 'not-read', selection: 'not-applied' };
        }
        try {
            return await this.run();
        }
        finally {
            this.controller.endRefreshWindow();
            try {
                release();
            }
            catch { }
        }
    }
    async run() {
        let marker;
        let key = '';
        let lifted = false;
        let recovered;
        let recoveryMarker;
        try {
            await this.controller.withExclusive(async (io) => {
                const current = await io.describe();
                if (!current.writable)
                    throw new Error('readonly');
                if (this.disposed)
                    throw new Error('disposed-before-lift');
                if (this.options.canRefresh !== undefined && !this.options.canRefresh(current))
                    throw new Error('refresh-not-applicable');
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
                    key = (0, settings_refresh_ts_1.refreshMarkerKey)(this.options.ns, token);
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
                if ((0, settings_refresh_ts_1.parseMarker)(candidate) === undefined)
                    throw new Error('invalid-marker');
                this.storage.setItem(key, JSON.stringify(candidate));
                marker = candidate;
                const ops = previousModels.length === 0
                    ? [{ op: 'set', path: ['refreshToken'], value: token }]
                    : (0, settings_refresh_ts_1.liftOps)(token);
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
                    return;
                }
                let checked;
                try {
                    checked = await io.describe();
                }
                catch {
                    throw new Error('lift-not-verified');
                }
                if (owns(checked)) {
                    lifted = true;
                    return;
                }
                throw new Error(reply.ok ? 'lift-not-observed' : (reply.error?.code ?? 'lift-failed'));
            });
        }
        catch {
            if (recovered !== undefined)
                return recovered;
            if (recoveryMarker !== undefined) {
                return { catalogue: 'not-read', selection: 'restore-failed', recoveryRequired: true, previousModels: [...recoveryMarker.previousModels] };
            }
            if (marker !== undefined) {
                const pendingMarker = marker;
                try {
                    return await this.controller.withExclusive(async (io) => {
                        const check = await io.describe();
                        if (check.value.refreshToken !== pendingMarker.token) {
                            this.invalidateMarker(key, pendingMarker);
                            return { catalogue: 'not-read', selection: 'not-applied' };
                        }
                        const selection = await this.restoreWithIO(io, key, pendingMarker);
                        return outcomeWithRecovery({ catalogue: 'not-read', selection }, pendingMarker);
                    });
                }
                catch { }
            }
            return marker === undefined
                ? { catalogue: 'not-read', selection: 'not-applied' }
                : { catalogue: 'not-read', selection: 'pending-verification', recoveryRequired: true, previousModels: [...marker.previousModels] };
        }
        if (recovered !== undefined)
            return recovered;
        if (!lifted || marker === undefined)
            return { catalogue: 'not-read', selection: 'not-applied' };
        const liftedMarker = marker;
        let catalogue = 'read';
        try {
            const read = await this.catalog.read();
            if (read.ok && Array.isArray(read.models)
                && read.models.every(id => typeof id === 'string' && id.length > 0 && id.trim() === id)
                && new Set(read.models).size === read.models.length) {
                this.options.onCatalog?.([...read.models]);
            }
            else if (read.ok && read.models === undefined) {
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
        const key = (0, settings_refresh_ts_1.refreshMarkerKey)(this.options.ns, token);
        if (this.completedMarkers.has(key)) {
            try {
                this.storage.removeItem(key);
                this.completedMarkers.delete(key);
            }
            catch { }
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
                catch { }
                return { kind: 'none' };
            }
            try {
                const parsedLegacy = JSON.parse(legacyRaw);
                if (parsedLegacy !== null && typeof parsedLegacy === 'object' && parsedLegacy.completed === true) {
                    if (parsedLegacy.ns === this.options.ns) {
                        try {
                            this.storage.removeItem(legacyKey);
                        }
                        catch { }
                        return { kind: 'none' };
                    }
                    return { kind: 'unreadable' };
                }
                const marker = (0, settings_refresh_ts_1.parseLegacyMarker)(parsedLegacy, this.options.ns);
                if (marker === undefined)
                    return { kind: 'unreadable' };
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
                    try {
                        this.storage.removeItem(key);
                    }
                    catch { }
                    return { kind: 'none' };
                }
                return { kind: 'unreadable' };
            }
            const marker = (0, settings_refresh_ts_1.parseMarker)(parsed);
            if (marker === undefined || marker.ns !== this.options.ns || marker.token !== token
                || key !== (0, settings_refresh_ts_1.refreshMarkerKey)(marker.ns, marker.token))
                return { kind: 'unreadable' };
            return { kind: 'found', key, marker };
        }
        catch {
            return { kind: 'unreadable' };
        }
    }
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
        let decision = (0, settings_refresh_ts_1.decideRestore)(snapshot, marker);
        for (let attempt = 0; decision.kind === 'restore' && attempt < 2; attempt += 1) {
            const reply = await io.mutate(decision.ops, decision.expectedRevision);
            if (reply.ok && JSON.stringify(reply.value.value.models) === JSON.stringify(marker.previousModels)
                && reply.value.value.refreshToken === marker.token) {
                this.invalidateMarker(key, marker);
                return 'restored';
            }
            snapshot = toRefreshSnapshot(await io.describe());
            if (snapshot.ns !== this.options.ns)
                return 'restore-failed';
            decision = (0, settings_refresh_ts_1.decideRestore)(snapshot, marker);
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
    invalidateMarker(key, marker) {
        try {
            this.storage.removeItem(key);
            this.completedMarkers.delete(key);
            return true;
        }
        catch { }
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
    hasPendingInvalidation() { return this.pendingInvalidations.size > 0; }
    ensureExplicitAllSafe(token) {
        this.retryPendingInvalidation();
        if (this.pendingInvalidations.size > 0)
            return false;
        if (typeof token !== 'number' || !Number.isFinite(token) || token <= 0)
            return true;
        const key = (0, settings_refresh_ts_1.refreshMarkerKey)(this.options.ns, token);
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
                catch { }
            }
            else {
                const marker = (0, settings_refresh_ts_1.parseMarker)(parsed);
                if (marker === undefined || marker.ns !== this.options.ns || marker.token !== token || key !== (0, settings_refresh_ts_1.refreshMarkerKey)(marker.ns, marker.token))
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
                catch { }
            }
            else {
                const marker = (0, settings_refresh_ts_1.parseLegacyMarker)(parsed, this.options.ns);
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
    retryPendingInvalidation() {
        for (const [key, marker] of [...this.pendingInvalidations]) {
            try {
                this.storage.removeItem(key);
                this.pendingInvalidations.delete(key);
                this.completedMarkers.delete(key);
                continue;
            }
            catch { }
            try {
                this.storage.setItem(key, JSON.stringify({ ns: marker.ns, token: marker.token, completed: true }));
                this.pendingInvalidations.delete(key);
            }
            catch { }
        }
        return this.pendingInvalidations.size === 0;
    }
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
exports.SettingsRefreshCoordinator = SettingsRefreshCoordinator;
function outcomeWithRecovery(outcome, marker) {
    if (outcome.selection !== 'pending-verification' && outcome.selection !== 'restore-failed')
        return outcome;
    return { ...outcome, recoveryRequired: true, previousModels: [...marker.previousModels] };
}
function toRefreshSnapshot(snapshot) {
    return { ...snapshot, modelsOrigin: snapshot.modelsOrigin ?? 'unknown' };
}

},
"./settings-client-bridge.js": function(module, exports, require) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.findNamespace = findNamespace;
exports.modelsOriginOf = modelsOriginOf;
exports.snapshotFromEntry = snapshotFromEntry;
exports.createSettingsHost = createSettingsHost;
exports.createRefreshCatalog = createRefreshCatalog;
function record(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}
function remoteError(error) {
    const row = record(error);
    const code = typeof row?.['code'] === 'string' ? row['code'] : undefined;
    const message = typeof row?.['message'] === 'string' ? row['message'] : code;
    if (code !== undefined && code.startsWith('settings/'))
        return message === undefined ? { code } : { code, message };
    return message === undefined ? { code: 'transport/unknown' } : { code: 'transport/unknown', message };
}
function findNamespace(view, ns) {
    const namespaces = record(view)?.['namespaces'];
    if (!Array.isArray(namespaces))
        return undefined;
    return namespaces.find(entry => {
        const row = record(entry);
        return row !== undefined && row['ns'] === ns;
    });
}
function modelsOriginOf(entry) {
    const user = record(entry.user);
    if (user === undefined)
        return 'unknown';
    if (!Object.hasOwn(user, 'models'))
        return 'unset';
    const models = user['models'];
    return Array.isArray(models) && models.every(id => typeof id === 'string' && id.length > 0) ? 'explicit' : 'unknown';
}
function snapshotFromEntry(entry, ns, writable) {
    if (entry.ns !== ns || !Number.isInteger(entry.revision) || typeof entry.revision !== 'number' || entry.revision < 0)
        return undefined;
    const value = record(entry.value);
    if (value === undefined)
        return undefined;
    return { ns, revision: entry.revision, writable, value, modelsOrigin: modelsOriginOf(entry) };
}
function createSettingsHost(face, ns) {
    return {
        async describe() {
            try {
                const reply = await face.describe();
                if (reply.ok !== true)
                    return { ok: false, error: remoteError(reply.error) };
                const entry = findNamespace(reply.value, ns);
                if (entry === undefined)
                    return { ok: false, error: { code: 'settings/missing-namespace', message: ns } };
                const snapshot = snapshotFromEntry(entry, ns, reply.value.writable === true);
                return snapshot === undefined ? { ok: false, error: { code: 'settings/malformed', message: ns } } : { ok: true, value: snapshot };
            }
            catch (error) {
                return { ok: false, error: { code: 'transport/unknown', message: error instanceof Error ? error.message : String(error) } };
            }
        },
        async mutate(nsArg, ops, revision) {
            if (nsArg !== ns)
                return { ok: false, error: { code: 'settings/missing-namespace', message: nsArg } };
            try {
                const reply = await face.mutate(ns, ops, revision);
                if (reply.ok !== true)
                    return { ok: false, error: remoteError(reply.error) };
                const snapshot = snapshotFromEntry(reply.value, ns, true);
                return snapshot === undefined ? { ok: false, error: { code: 'settings/malformed', message: ns } } : { ok: true, value: snapshot };
            }
            catch (error) {
                return { ok: false, error: { code: 'transport/unknown', message: error instanceof Error ? error.message : String(error) } };
            }
        },
    };
}
function createRefreshCatalog(face, ns, getPublicIds) {
    return {
        async read() {
            const publicIds = getPublicIds === undefined ? [ns, 'codex-cli-work'].filter((id, index, all) => all.indexOf(id) === index) : [...new Set(getPublicIds())];
            if (publicIds.length === 0)
                return { ok: true, models: [] };
            if (face === undefined)
                return { ok: false };
            try {
                const reply = await face.catalog();
                if (reply.ok !== true)
                    return { ok: false };
                const groups = record(reply.value)?.['groups'];
                if (!Array.isArray(groups))
                    return { ok: false };
                const failures = record(reply.value)?.['failures'];
                if (Array.isArray(failures) && failures.some(failure => publicIds.includes(String(record(failure)?.['id'] ?? ''))))
                    return { ok: false };
                const ids = [];
                for (const group of groups) {
                    const row = record(group);
                    if (row === undefined || typeof row['id'] !== 'string' || !publicIds.includes(row['id']))
                        continue;
                    const models = row['models'];
                    if (!Array.isArray(models))
                        continue;
                    for (const model of models) {
                        const id = record(model)?.['id'];
                        if (typeof id === 'string' && id.length > 0 && !ids.includes(id))
                            ids.push(id);
                    }
                }
                return { ok: true, models: ids };
            }
            catch {
                return { ok: false };
            }
        },
    };
}

}
      }
      const cache = Object.create(null)
      const load = rawId => {
        const id = rawId.endsWith(".ts") ? rawId.slice(0, -3) + ".js" : rawId
        if (cache[id] !== undefined) return cache[id].exports
        const factory = factories[id]
        if (factory === undefined) throw new Error(`generated runtime: missing module ${id}`)
        const module = { exports: {} }; cache[id] = module; factory(module, module.exports, load)
        return module.exports
      }
      return { refresh: load("./settings-refresh.js"), controller: load("./settings-controller.js"), coordinator: load("./settings-refresh-coordinator.js"), bridge: load("./settings-client-bridge.js") }
    })()
    /* @generated v023-settings-runtime:end */
    const h = React.createElement

    const NS = 'dsh-provider-codexcli'
    /** The row id this bundle's patch declares; the Host keys its settings entry by it. */
    const ROW_ID = 'llm-codex-cli'
    // @sync package.json version
    const PLUGIN_VERSION = '0.2.3'

    const zh = {
      nav: 'Codex CLI',
      title: 'Codex CLI 模型路由',
      pluginVersion: '当前插件版本',
      intro: '通过本机 Codex CLI 提供模型路由。不向 Codex 注入 DSH 工具，凭证由 CLI 自己持有。',
      profile: '第三方 Profile',
      thirdPartyProfile: '第三方 Profile 提示词注入',
      thirdPartyProfileHelp: '允许将已识别的第三方插件提示词传递给 Codex。默认关闭，以减少额外上下文。切换即更新设置，于下一轮生效，可能重建当前 Codex 线程。',
      routeWorkHelp: '普通会话可直接选择 · 可使用 Codex 原生工具，不调用 DSH 工具',
      routeAgentHelp: '仅供子智能体委派 · 由支持 DSH 工具的父 Agent 通过 subagent_codex_local 启动，不在普通模型菜单显示',
      routeCustomHelp: '自定义路由 · 仅在配置中声明',
      cli: 'CLI',
      codexBin: 'codex 可执行文件',
      codexBinHelp: '用 nvm、Homebrew 或 pnpm 安装时，填 `which codex` 输出的完整路径。',
      loading: '正在读取设置…',
      readOnly: '当前设置不可写。',
      failed: '读取设置失败',
      models: '模型',
      modelsFailed: '读不到模型目录',
      modelsLoading: '正在读取模型目录…',
      modelsEmpty: 'CLI 当前没有报告任何可见模型。',
      modelsDelegatedOnly: '当前只配置了委派 Agent；它不出现在普通模型目录，由委派工具固定使用。',
      modelsNoRoutes: '当前没有配置任何路由；模型目录不适用。',
      fetchModels: '获取可用模型',
      fetching: '读取中…',
      routeConfig: '路由配置',
      routesEmpty: '未配置路由。',
      configured: '配置中',
      modelsAll: '全部',
      modelsCustom: '自选',
      modelsAllCount: '全部 {n} 个',
      modelsCustomCount: '自选 {n} 个',
      modelsAllHelp: '包含以后新增的模型，关闭任一项会切换到自选。',
      modelsCustomHelp: '只使用所选模型，未来新增默认关闭。',
      modelSeenEarlier: '上次见过 · 当前未确认',
      modelScopeLabel: '模型范围',
      modelsShowAll: '展开全部模型（{n}）',
      modelsShowLess: '收起模型列表',
      enableModelPrefix: '启用模型',
      refreshUnsupported: '当前浏览器不支持安全刷新，已禁用。',
      refreshStorageUnavailable: '浏览器存储不可用，已禁用刷新。',
      outcomeLabel: '刷新结果',
      catalogueRead: '模型目录已读取',
      catalogueFailed: '模型目录读取失败',
      catalogueNotRead: '未读取模型目录',
      selectionRestored: '已恢复原模型选择',
      selectionConfirmedOriginal: '原选择为全部模型，已确认',
      selectionPendingVerification: '无法核对模型选择，已保留恢复标记',
      selectionKeptForeign: '检测到外部改动，已保留外部选择',
      selectionRestoreFailed: '恢复原模型选择失败，已保留恢复标记',
      selectionNotApplied: '刷新未提交，原模型选择未变',
      recoveredNotice: '上次刷新被中断，已恢复原模型选择',
      retry: '重试',
      pendingWrite: '写入中…',
      errorExternalEdit: '设置已被外部修改，请重新选择',
      errorRejected: '写入被拒绝，请重试',
      errorConflict: '设置版本冲突，请重试',
      errorTransport: '连接异常，结果未知',
      errorUncertain: '无法确认写入结果，已重新读取',
      errorDescribeFailed: '读取最新设置失败',
      errorReadOnly: '当前设置不可写',
      errorStaleResponse: '收到过期响应，请重试',
      errorUnexpectedResponse: '写入结果与预期不符',
      errorLastModel: '至少保留一个已确认的模型',
      errorCatalogueRequired: '尚未读取模型目录，无法切换为自选',
      errorNoConfirmedModel: '至少保留一个已确认的模型',
      errorDependentCancelled: '此前的修改失败，后续修改已取消',
      errorModelsContextChanged: '模型目录或路由已变化，请重新选择',
      errorMarkerCleanupPending: '刷新恢复标记尚未清理，请稍后重试',
      errorGeneric: '操作失败',
      fieldProfile: '第三方 Profile',
      fieldModels: '模型',
      fieldCli: 'CLI',
      agentSteps: 'Codex 执行步骤',
      agentStepsUnavailable: 'Codex 执行步骤不可用',
      agentStepsOmitted: '另有省略步骤',
      agentStepsEmpty: '本回合没有可展示的 Codex 原生活动',
      stepStateCompleted: '已完成',
      stepStateFailed: '未完成',
      turnStateCompleted: '完成',
      turnStateFailed: '失败',
      turnStateInterrupted: '已停止',
      turnStateUnknown: '结果未知',
    }
    const en = {
      nav: 'Codex CLI',
      title: 'Codex CLI model route',
      pluginVersion: 'Plugin version',
      intro: 'Model routes backed by the local Codex CLI. DSH tools are not injected into Codex; the CLI keeps the credentials.',
      profile: 'Third-party profile',
      thirdPartyProfile: 'Third-party profile prompt injection',
      thirdPartyProfileHelp: 'Allow recognized third-party plugin prompts to be sent to Codex. Off by default to reduce extra context. The switch updates immediately and applies on the next turn; it may rebuild the current Codex thread.',
      routeWorkHelp: 'Ordinary sessions can select it · Codex-native tools allowed, no DSH tool calls',
      routeAgentHelp: 'Delegated child sessions only · started by a DSH-tool-capable parent through subagent_codex_local · hidden from the ordinary model menu',
      routeCustomHelp: 'Custom route · declared in configuration',
      cli: 'CLI',
      codexBin: 'codex executable',
      codexBinHelp: 'With nvm, Homebrew or pnpm, paste the full path printed by `which codex`.',
      loading: 'Reading settings…',
      readOnly: 'These settings are read-only here.',
      failed: 'Reading settings failed',
      models: 'Models',
      modelsFailed: 'The model catalogue is unavailable',
      modelsLoading: 'Reading the model catalogue…',
      modelsEmpty: 'The CLI reports no visible models right now.',
      modelsDelegatedOnly: 'Only the delegation Agent is configured; it is not published to the ordinary model catalog and is used by the fixed delegation tool.',
      modelsNoRoutes: 'No routes are configured, so there is no model catalogue to read.',
      fetchModels: 'Fetch available models',
      fetching: 'Reading…',
      routeConfig: 'Route configuration',
      routesEmpty: 'No routes configured.',
      configured: 'Configured',
      modelsAll: 'All',
      modelsCustom: 'Custom',
      modelsAllCount: 'All {n}',
      modelsCustomCount: 'Custom {n}',
      modelsAllHelp: 'Includes models added later; turning any off switches to Custom.',
      modelsCustomHelp: 'Only selected models are used; future additions stay off by default.',
      modelSeenEarlier: 'Seen earlier · not currently confirmed',
      modelScopeLabel: 'Model scope',
      modelsShowAll: 'Show all models ({n})',
      modelsShowLess: 'Show fewer models',
      enableModelPrefix: 'Enable model',
      refreshUnsupported: 'Safe refresh is disabled because this browser has no Web Locks.',
      refreshStorageUnavailable: 'Refresh is disabled because browser storage is unavailable.',
      outcomeLabel: 'Refresh result',
      catalogueRead: 'Model catalogue read',
      catalogueFailed: 'Model catalogue read failed',
      catalogueNotRead: 'Model catalogue was not read',
      selectionRestored: 'Original model selection restored',
      selectionConfirmedOriginal: 'Original selection was All models; confirmed',
      selectionPendingVerification: 'Could not verify the model selection; recovery marker kept',
      selectionKeptForeign: 'External change detected; the external selection was kept',
      selectionRestoreFailed: 'Restoring the original model selection failed; recovery marker kept',
      selectionNotApplied: 'Refresh did not apply; the model selection is unchanged',
      recoveredNotice: 'The previous refresh was interrupted; the original model selection was restored',
      retry: 'Retry',
      pendingWrite: 'Writing…',
      errorExternalEdit: 'Settings changed externally; choose again',
      errorRejected: 'The write was rejected; try again',
      errorConflict: 'Settings revision conflict; try again',
      errorTransport: 'Connection error; the outcome is unknown',
      errorUncertain: 'Could not confirm the write; settings were re-read',
      errorDescribeFailed: 'Reading the latest settings failed',
      errorReadOnly: 'These settings are read-only',
      errorStaleResponse: 'A stale response arrived; try again',
      errorUnexpectedResponse: 'The write result did not match the request',
      errorLastModel: 'Keep at least one confirmed model',
      errorCatalogueRequired: 'The model catalogue has not been read yet; cannot switch to Custom',
      errorNoConfirmedModel: 'Keep at least one confirmed model',
      errorDependentCancelled: 'An earlier change failed, so later changes were cancelled',
      errorModelsContextChanged: 'Model catalogue or routes changed; choose again',
      errorMarkerCleanupPending: 'The refresh recovery marker could not be cleared yet; try again',
      errorGeneric: 'Operation failed',
      fieldProfile: 'Third-party profile',
      fieldModels: 'Models',
      fieldCli: 'CLI',
      agentSteps: 'Codex steps',
      agentStepsUnavailable: 'Codex steps are unavailable',
      agentStepsOmitted: 'more steps omitted',
      agentStepsEmpty: 'No displayable Codex-native activity for this turn',
      stepStateCompleted: 'done',
      stepStateFailed: 'not completed',
      turnStateCompleted: 'completed',
      turnStateFailed: 'failed',
      turnStateInterrupted: 'stopped',
      turnStateUnknown: 'outcome unknown',
    }

    /**
     * Design tokens of the running application.
     *
     * Every value resolves through a `--dsw-*` custom property so the page follows
     * the active theme instead of hard-coding colours; the fallbacks keep it
     * legible if a token is absent.
     */
    // Every value resolves through a `--dsw-*`/`--ds-*` custom property so the
    // panel follows the active theme. The fallbacks mirror the values in
    // `dsh-client-ui-theme/src/styles/base.css` and only apply when a token is
    // absent; they are not a second source of truth and must be re-checked when
    // the theme changes.
    const T = {
      label: 'var(--dsw-alias-label-primary, currentColor)',
      secondary: 'var(--dsw-alias-label-secondary, currentColor)',
      tertiary: 'var(--dsw-alias-label-tertiary, currentColor)',
      border: 'var(--dsw-alias-border-l2, rgba(127,127,127,0.25))',
      cardStroke: 'var(--dsw-alias-settings-card-stroke, rgba(127,127,127,0.25))',
      cardFill: 'var(--dsw-alias-settings-card-fill, rgba(127,127,127,0.05))',
      // Every thin border goes through this: a raw half-pixel stroke is only right
      // at DPR 2. The theme publishes `--dsh-hairline-width` as
      // `max(1, floor(0.5 * dpr)) / dpr` — exactly one device pixel at any DPR — and
      // recomputes it when the resolution changes, which is what keeps a card's
      // layout width equal to what it actually paints.
      //
      // The fallback stays at half a pixel. A positive border width keeps a one
      // device pixel minimum (measured in Chromium at DPR 1, 1.25, 1.5 and 2: all
      // one device pixel, no smearing), and the only two system files that use this
      // token pass the same fallback. `1px` would be twice as heavy at DPR 2.
      hairline: 'var(--dsh-hairline-width, 0.5px)',
      radiusSm: 'var(--dsw-radius-sm, 8px)',
      radiusLg: 'var(--dsw-radius-lg, 16px)',
      radiusXl: 'var(--dsw-radius-xl, 20px)',
      success: 'var(--dsw-alias-state-success-primary, #30a46c)',
      error: 'var(--dsw-alias-state-error-primary, #e5484d)',
      // `--dsh-font-family-code` is the *user* list and is usually unset; the
      // theme composes it into `--ds-font-family-code`, which is the value to use.
      code: 'var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace)',
    }

    // One generated-shape descriptor for our single session-scoped read. The
    // client transport only checks codec modes; the Host owns schema validation.
    const strictCodec = typeSymbol => ({ mode: 'strict', typeSymbol, create: () => null })
    const AGENT_ACTIVITY_REMOTE = {
      package: NS,
      descriptors: [{
        id: `${NS}#codexCliAgentActivity/read`,
        service: 'codexCliAgentActivity',
        namespace: 'codexCliAgentActivity',
        method: 'read',
        description: 'Read bounded Codex-native activity summaries for one DSH session.',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'request',
          wire: 'request',
          source: 'json',
          codec: strictCodec(`${NS}#AgentActivityReadRequest`),
          strictCodec: strictCodec(`${NS}#AgentActivityReadRequest`),
        }],
        cancellation: { parameter: 'signal' },
        result: strictCodec(`${NS}#AgentActivityView`),
      }],
    }

    /** Per-tab cache: reuse one session read until a newer turn asks for more. */
    const activityCache = new Map()
    function readAgentActivity(sessionId, expectedTurn, readFace, signal) {
      const cached = activityCache.get(sessionId)
      if (cached?.value !== undefined) {
        const turns = Array.isArray(cached.value.turns)
          ? cached.value.turns.filter(entry => entry?.state !== 'running')
          : []
        const maxTurn = turns.reduce((max, entry) => Math.max(max, Number(entry?.turn) || 0), -1)
        if (turns.some(entry => entry?.turn === expectedTurn) || maxTurn >= expectedTurn) {
          return Promise.resolve({ ok: true, value: cached.value })
        }
      }
      let entry = cached?.promise !== undefined ? cached : undefined
      if (entry === undefined) {
        const controller = new AbortController()
        const promise = Promise.resolve().then(() => readFace({ sessionId }, controller.signal)).then(result => {
          const current = activityCache.get(sessionId)
          if (result?.ok === true && result.value?.available === true) {
            if (current?.promise === promise) activityCache.set(sessionId, { value: result.value })
          } else if (current?.promise === promise) {
            activityCache.delete(sessionId)
          }
          return result
        }).catch(error => {
          if (activityCache.get(sessionId)?.promise === promise) activityCache.delete(sessionId)
          throw error
        })
        entry = { promise, expected: expectedTurn, controller, waiters: new Set() }
        activityCache.set(sessionId, entry)
      }
      return new Promise((resolve, reject) => {
        if (signal?.aborted === true) {
          reject(signal.reason ?? new Error('aborted'))
          return
        }
        const onAbort = () => {
          entry.waiters.delete(waiter)
          if (entry.waiters.size === 0 && activityCache.get(sessionId) === entry) {
            entry.controller.abort()
            activityCache.delete(sessionId)
          }
          reject(signal.reason ?? new Error('aborted'))
        }
        const waiter = { signal }
        entry.waiters.add(waiter)
        signal?.addEventListener('abort', onAbort, { once: true })
        entry.promise.then(result => {
          entry.waiters.delete(waiter)
          signal?.removeEventListener('abort', onAbort)
          if (signal?.aborted !== true) resolve(result)
        }, error => {
          entry.waiters.delete(waiter)
          signal?.removeEventListener('abort', onAbort)
          if (signal?.aborted !== true) reject(error)
        })
      })
    }

    // Typography mirrors the system settings sections: 18/28/500 for the page
    // title (`GeneralSection.module.css:14-18`), 13/22/500 for a group title
    // (`:37-42`), 14/22 for a page-level description (`ModelsSection.module.css:22-27`).
    const pageTitle = { margin: 0, fontSize: 18, lineHeight: '28px', fontWeight: 500, color: T.label }
    const muted = { margin: '6px 0 0', fontSize: 12, lineHeight: '18px', color: T.tertiary }
    const agentTail = { margin: '6px 0', fontSize: 12, lineHeight: '18px', color: T.secondary }
    const agentTailToggle = {
      display: 'inline-flex',
      alignItems: 'center',
      gap: 6,
      padding: '4px 8px',
      border: `${T.hairline} solid ${T.border}`,
      borderRadius: T.radiusSm,
      background: T.cardFill,
      color: T.secondary,
      font: 'inherit',
      cursor: 'pointer',
    }
    const agentTailList = {
      display: 'grid',
      gap: 4,
      marginTop: 6,
      padding: '6px 8px',
      border: `${T.hairline} solid ${T.border}`,
      borderRadius: T.radiusSm,
      background: T.cardFill,
    }
    const agentTailRow = { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }

    /** Completed-turn summary. It is display-only and never a tool-call card. */
    function AgentStepsTail(props) {
      const t = props.t ?? (key => key)
      const turnNumber = props.turn?.turn
      const origin = typeof props.useSessions === 'function'
        ? props.useSessions(state => state?.byId?.[props.sessionId]?.origin)
        : undefined
      const [snapshot, setSnapshot] = React.useState({
        status: 'idle', record: undefined, sessionId: undefined, turn: undefined,
      })
      const [open, setOpen] = React.useState(false)
      React.useEffect(() => {
        if (origin !== 'subagent' || typeof props.sessionId !== 'string'
          || typeof turnNumber !== 'number' || props.turn?.status === 'open'
          || typeof props.readActivity !== 'function') {
          setSnapshot({ status: 'idle', record: undefined, sessionId: undefined, turn: undefined })
          return undefined
        }
        let active = true
        const controller = new AbortController()
        Promise.resolve(readAgentActivity(props.sessionId, turnNumber, props.readActivity, controller.signal))
          .then(result => {
            if (!active) return
            if (result?.ok !== true) {
              setSnapshot({ status: 'unavailable', record: undefined, sessionId: props.sessionId, turn: turnNumber })
              return
            }
            if (result.value?.available !== true) {
              setSnapshot({ status: 'unavailable', record: undefined, sessionId: props.sessionId, turn: turnNumber })
              return
            }
            const turns = Array.isArray(result.value?.turns) ? result.value.turns : []
            const record = turns.find(entry => entry?.turn === turnNumber && entry?.sessionId === props.sessionId)
            if (record === undefined || record.state === 'running') {
              setSnapshot({ status: 'idle', record: undefined, sessionId: undefined, turn: undefined })
            } else {
              setSnapshot({ status: 'ready', record, sessionId: props.sessionId, turn: turnNumber })
            }
          })
          .catch(() => {
            if (active) setSnapshot({ status: 'unavailable', record: undefined, sessionId: props.sessionId, turn: turnNumber })
          })
        return () => { active = false; controller.abort() }
      }, [origin, props.sessionId, turnNumber, props.turn?.status, props.readActivity])
      const sameIdentity = snapshot.sessionId === props.sessionId && snapshot.turn === turnNumber
      if (origin !== 'subagent' || !sameIdentity) return null
      if (snapshot.status === 'unavailable') {
        return h('div', { style: muted }, t('agentStepsUnavailable'))
      }
      if (snapshot.status !== 'ready') return null
      const record = snapshot.record
      const steps = Array.isArray(record.steps) ? record.steps : []
      const omitted = Number.isInteger(record.omittedSteps) && record.omittedSteps > 0 ? record.omittedSteps : 0
      const count = steps.length + omitted
      const stateName = typeof record.state === 'string' && record.state.length > 0 ? record.state : 'unknown'
      const turnLabel = t(`turnState${stateName.charAt(0).toUpperCase()}${stateName.slice(1)}`)
      return h('div', { style: agentTail },
        h('button', {
          type: 'button',
          'aria-expanded': open,
          onClick: () => setOpen(value => !value),
          style: agentTailToggle,
        }, `${open ? '▾' : '▸'} ${t('agentSteps')} · ${count} · ${turnLabel}`),
        open
          ? h('div', { style: agentTailList },
            steps.length === 0 && omitted === 0
              ? h('div', { style: muted }, t('agentStepsEmpty'))
              : steps.map((step, index) => h('div', { key: `${step.id}-${index}`, style: agentTailRow },
                h('span', null, step.label),
                h('span', { style: { color: step.state === 'failed' ? T.error : T.tertiary } },
                  t(step.state === 'failed' ? 'stepStateFailed' : 'stepStateCompleted')))),
            omitted > 0 ? h('div', { style: muted }, `${t('agentStepsOmitted')}: ${omitted}`) : null)
          : null)
    }

    /**
     * Surface a render failure as text.
     *
     * The shell renders nothing when a section throws, which reads exactly like
     * "no content" and hides the cause. This boundary keeps the message on screen.
     */
    const RenderBoundary = typeof React.Component === 'function'
      ? class RenderBoundary extends React.Component {
          constructor(props) {
            super(props)
            this.state = { error: undefined }
          }

          static getDerivedStateFromError(error) {
            return { error }
          }

          render() {
            if (this.state.error !== undefined) {
              const detail = this.state.error instanceof Error
                ? `${this.state.error.message}`
                : String(this.state.error)
              return h('div', null,
                h('h2', { style: pageTitle }, this.props.title ?? 'Codex CLI'),
                h('p', { style: muted }, `render failed: ${detail}`))
            }
            return this.props.children
          }
        }
      : undefined

    /** Navigation glyph; the shell sizes it. */
    /**
     * Settings navigation glyph: the route's `</>` mark.
     *
     * Drawn with `currentColor` and no background plate, so the shell's own label
     * colour decides the tone and the icon follows the active theme — white on the
     * dark theme, dark on the light one — exactly like the built-in section icons.
     */
    function NavIcon({ size = 16, className } = {}) {
      const stroke = {
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        fill: 'none',
      }
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        className,
        fill: 'none',
        xmlns: 'http://www.w3.org/2000/svg',
        'aria-hidden': true,
        style: { display: 'block', flex: 'none' },
      },
      // A shell prompt reads as "CLI" at 16px, where a `</>` mark crowds.
      h('path', { d: 'M5 7l5 5-5 5', ...stroke }),
      h('path', { d: 'M13 17h6', ...stroke }))
    }

    const V023_ERROR_KEYS = {
      'external-edit': 'errorExternalEdit',
      'settings/rejected': 'errorRejected',
      rejected: 'errorRejected',
      'settings/conflict': 'errorConflict',
      conflict: 'errorConflict',
      'transport/unknown': 'errorTransport',
      uncertain: 'errorUncertain',
      'describe-failed': 'errorDescribeFailed',
      readonly: 'errorReadOnly',
      'stale-response': 'errorStaleResponse',
      'unexpected-response': 'errorUnexpectedResponse',
      'last-model': 'errorLastModel',
      'catalogue-required': 'errorCatalogueRequired',
      'no-confirmed-model': 'errorNoConfirmedModel',
      'dependent-cancelled': 'errorDependentCancelled',
      'models-context-changed': 'errorModelsContextChanged',
      'marker-cleanup-pending': 'errorMarkerCleanupPending',
    }
    const V023_OUTCOME_KEYS = {
      catalogue: { read: 'catalogueRead', failed: 'catalogueFailed', 'not-read': 'catalogueNotRead' },
      selection: {
        'not-applied': 'selectionNotApplied',
        restored: 'selectionRestored',
        'confirmed-original': 'selectionConfirmedOriginal',
        'pending-verification': 'selectionPendingVerification',
        'kept-foreign': 'selectionKeptForeign',
        'restore-failed': 'selectionRestoreFailed',
      },
    }
    function v023ErrorText(t, error) {
      if (error === undefined) return ''
      const key = V023_ERROR_KEYS[error.code]
      return key === undefined ? `${t('errorGeneric')} (${error.code})` : t(key)
    }

    const V023_STYLE_ID = 'dsh-codexcli-v023-styles'
    const V023_CSS = `
.dsh-cx023-root { container-type: inline-size; min-width: 0; overflow-wrap: anywhere; }
.dsh-cx023-header { display: flex; align-items: baseline; gap: 12px; }
.dsh-cx023-scope { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.dsh-cx023-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 18px; align-items: center; }
.dsh-cx023-cli-row { grid-template-columns: minmax(0, 1fr) auto; }
.dsh-cx023-side { min-width: 0; display: flex; align-items: center; justify-content: flex-end; }
.dsh-cx023-input { width: min(330px, 46cqw); min-width: 0; box-sizing: border-box; }
.dsh-cx023-control { font: inherit; }
.dsh-cx023-control:focus-visible, .dsh-cx023-input:focus-visible, .dsh-cx023-link:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-link, currentColor)); outline-offset: 2px; }
.dsh-cx023-link { border: 0; background: transparent; color: var(--dsw-alias-label-secondary, currentColor); padding: 4px 0; cursor: pointer; font-size: 12px; }
.dsh-cx023-link:hover { color: var(--dsw-alias-label-primary, currentColor); }
.dsh-cx023-segmented { display: inline-flex; align-items: center; gap: 2px; padding: 4px; border-radius: var(--dsw-radius-md, 12px); background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.08)); }
.dsh-cx023-radio { box-sizing: border-box; height: 28px; padding: 0 16px; border: 0; border-radius: var(--dsw-radius-sm, 8px); background: transparent; color: var(--dsw-alias-label-secondary, currentColor); font: inherit; font-size: 13px; line-height: 20px; font-weight: 500; white-space: nowrap; cursor: pointer; transition: color 120ms ease, background 120ms ease; }
.dsh-cx023-radio[aria-checked="true"] { color: var(--dsw-alias-label-primary, currentColor); background: var(--dsw-alias-bg-layer-1, rgba(127,127,127,0.08)); box-shadow: var(--dsw-elevation-soft, 0 1px 2px rgba(0,0,0,0.14)); }
.dsh-cx023-radio:disabled { cursor: default; opacity: 0.4; }
.dsh-cx023-button { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 28px; padding: 0 10px; border: 0; border-radius: var(--dsw-radius-sm, 8px); background: transparent; color: var(--dsw-alias-label-primary, currentColor); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsh-button-outline-color, var(--dsw-alias-border-l3, rgba(127,127,127,0.35))); transition: background 120ms ease; }
.dsh-cx023-button:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, rgba(127,127,127,0.12)); }
.dsh-cx023-button:disabled { cursor: not-allowed; opacity: 0.4; }
@media (hover: hover) {
  .dsh-cx023-radio:hover:not(:disabled):not([aria-checked="true"]) { color: var(--dsw-alias-label-primary, currentColor); }
  .dsh-cx023-button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.08)); }
}
@container (max-width: 620px) {
  .dsh-cx023-header { flex-wrap: wrap; gap: 4px 12px; }
  .dsh-cx023-version { width: 100%; margin-left: 0 !important; }
  .dsh-cx023-cli-row { grid-template-columns: minmax(0, 1fr); }
  .dsh-cx023-cli-row > .dsh-cx023-side { justify-self: stretch; }
  .dsh-cx023-cli-row .dsh-cx023-input { width: 100%; }
  .dsh-cx023-row { gap: 6px 12px; }
  .dsh-cx023-scope { align-items: flex-start; }
}
@media (max-width: 620px) {
  .dsh-cx023-header { flex-wrap: wrap; gap: 4px 12px; }
  .dsh-cx023-version { width: 100%; margin-left: 0 !important; }
  .dsh-cx023-cli-row { grid-template-columns: minmax(0, 1fr); }
  .dsh-cx023-cli-row > .dsh-cx023-side { justify-self: stretch; }
  .dsh-cx023-cli-row .dsh-cx023-input { width: 100%; }
  .dsh-cx023-row { gap: 6px 12px; }
  .dsh-cx023-scope { align-items: flex-start; }
}
`
    /** v0.2.3 A · Flat Ledger. Uses the embedded tested runtime; no save/revert draft. */
    let v023SectionSeq = 0
    function V023Section(props) {
      const generatedId = typeof React.useId === 'function' ? React.useId() : undefined
      const instanceIdRef = React.useRef(undefined)
      if (instanceIdRef.current === undefined) instanceIdRef.current = generatedId !== undefined ? generatedId.replace(/[^a-zA-Z0-9_-]/g, '') : 'seq-' + (++v023SectionSeq)
      const instanceId = 'dsh-cx023-' + instanceIdRef.current
      const modelsHelpId = instanceId + '-models-help'
      const profileHelpId = instanceId + '-profile-help'
      const cliHelpId = instanceId + '-cli-help'
      const t = props.t ?? (key => key)
      const [, forceView] = React.useReducer(n => n + 1, 0)
      const [engine, setEngine] = React.useState(null)
      const composingRef = React.useRef(false)
      const blurPendingRef = React.useRef(false)
      const scopeRef = React.useRef(null)
      const scopeFocusRef = React.useRef(false)
      const scopeFocusDesiredRef = React.useRef(null)
      const listIdRef = React.useRef(null)
      if (listIdRef.current === null) {
        const doc = typeof document === 'undefined' ? undefined : document
        const seq = doc === undefined ? 1 : (Number(doc.__dshCodexV023Seq ?? 0) + 1)
        if (doc !== undefined) doc.__dshCodexV023Seq = seq
        listIdRef.current = 'dsh-codexcli-models-list-' + seq
      }
      React.useEffect(() => {
        if (typeof document === 'undefined') return undefined
        let style = document.getElementById(V023_STYLE_ID)
        if (style === null) {
          style = document.createElement('style')
          style.id = V023_STYLE_ID
          style.textContent = V023_CSS
          document.head.appendChild(style)
        }
        style.dataset.refs = String(Number(style.dataset.refs ?? '0') + 1)
        return () => {
          const element = document.getElementById(V023_STYLE_ID)
          if (element === null) return
          const remaining = Math.max(0, Number(element.dataset.refs ?? '1') - 1)
          element.dataset.refs = String(remaining)
          if (remaining === 0 && element.parentNode) element.parentNode.removeChild(element)
        }
      }, [])
      React.useEffect(() => {
        if (typeof document === 'undefined') return undefined
        const outside = event => {
          const node = scopeRef.current
          if (node !== null && event.target instanceof Node && node.contains(event.target)) return
          scopeFocusRef.current = false
          scopeFocusDesiredRef.current = null
        }
        document.addEventListener('focusin', outside, true)
        document.addEventListener('pointerdown', outside, true)
        return () => {
          document.removeEventListener('focusin', outside, true)
          document.removeEventListener('pointerdown', outside, true)
        }
      }, [])
      React.useEffect(() => {
        if (props.settings === undefined) { setEngine(null); return undefined }
        let alive = true
        const runtime = SETTINGS_RUNTIME
        const eng = {
          knownIds: [], confirmedIds: [], catalogError: false, catalogStatus: 'idle',
          connectionGen: 0, catalogGen: 0, refreshConnGen: undefined, refreshContextKey: undefined,
          heldModels: undefined, lastOutcome: undefined, recoveryNotice: false,
          pendingRecovery: false, refreshInFlight: false, recoveryCheckInFlight: false, modelsExpanded: false, foreignLift: false, lastStableModels: [],
          storageOk: true, lock: undefined, session: undefined, controller: undefined, coordinator: undefined,
          catalogRoutesKey: undefined, catalogCliKey: undefined, catalogSelectionKey: undefined,
          confirmedFull: false, confirmedContextKey: undefined, confirmedSelectionKey: undefined, catalogPending: false,
          lastConfirmedIds: [], lastConfirmedFull: false, lastConfirmedContextKey: undefined, lastConfirmedSelectionKey: undefined,
        }
        const publicIdsOf = snapshot => {
          const routes = snapshot?.value?.routes
          if (routes === null || typeof routes !== 'object') return []
          return Object.entries(routes)
            .filter(([id, route]) => id !== 'codex-cli-agent' && route?.mode !== 'agent')
            .map(([id]) => id)
        }
        const contextKeyOf = snapshot => publicIdsOf(snapshot).slice().sort().join(',') + '|' + String(snapshot?.value?.codexBin ?? '')
        const selectionKeyOf = snapshot => JSON.stringify(Array.isArray(snapshot?.value?.models) ? snapshot.value.models : [])
        eng.host = runtime.bridge.createSettingsHost(props.settings, ROW_ID)
        eng.getPublicIds = () => publicIdsOf(eng.controller?.getState().snapshot)
        const makeCatalog = () => runtime.bridge.createRefreshCatalog(props.models, ROW_ID, eng.getPublicIds)
        let storage
        try { storage = window.localStorage } catch { storage = undefined }
        if (storage === undefined) {
          eng.storageOk = false
          storage = {
            getItem() { throw new Error('storage unavailable') },
            setItem() { throw new Error('storage unavailable') },
            removeItem() { throw new Error('storage unavailable') },
          }
        }
        let lock
        try {
          if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
            lock = runtime.coordinator.createWebLocksAdapter(navigator.locks)
          }
        } catch { lock = undefined }
        eng.lock = lock
        const force = () => { if (alive) forceView() }
        const cacheKeyFor = context => 'dsh-codexcli.catalogue.v2:' + context
        const readCachedKnown = context => {
          try {
            const raw = storage.getItem(cacheKeyFor(context))
            if (raw === null) return []
            const parsed = JSON.parse(raw)
            return Array.isArray(parsed) ? parsed.filter(id => typeof id === 'string' && id.length > 0) : []
          } catch { return [] }
        }
        const writeCachedKnown = (context, ids) => {
          try { storage.setItem(cacheKeyFor(context), JSON.stringify(ids)) } catch { /* cache is optional */ }
        }
        const effectiveModelsOf = state => {
          if ((state.refreshing || eng.pendingRecovery) && eng.heldModels !== undefined) return eng.heldModels
          if (Array.isArray(state.optimistic.models)) return state.optimistic.models
          return Array.isArray(state.snapshot?.value?.models) ? state.snapshot.value.models : []
        }
        let syncCatalogContext
        let maybeRecheckRecovery = () => {}
        const loadCatalog = () => {
          const session = eng.session
          if (!session || !session.active || session.controller !== eng.controller) return
          const snapshot = session.controller.getState().snapshot
          eng.catalogPending = true
          eng.catalogStatus = 'loading'
          force()
          const gen = ++eng.catalogGen
          const conn = eng.connectionGen
          const context = contextKeyOf(snapshot)
          const selectionKey = selectionKeyOf(snapshot)
          const mode = selectionKey === '[]' ? 'all' : 'custom'
          void makeCatalog().read().then(read => {
            if (!alive || !session.active || session !== eng.session || gen !== eng.catalogGen || conn !== eng.connectionGen) return
            const current = session.controller.getState().snapshot
            if (context !== contextKeyOf(current)) return
            if (selectionKey !== selectionKeyOf(current)) return
            eng.catalogPending = false
            eng.catalogStatus = read.ok && Array.isArray(read.models) ? 'ready' : 'failed'
            if (read.ok && Array.isArray(read.models)) {
              if (mode === 'all') {
                eng.knownIds = [...new Set([...readCachedKnown(context), ...read.models])]
                eng.confirmedIds = [...read.models]
                eng.confirmedFull = true
                writeCachedKnown(context, read.models)
              } else {
                eng.knownIds = [...new Set([...readCachedKnown(context), ...eng.knownIds, ...read.models])]
                eng.confirmedIds = [...read.models]
                eng.confirmedFull = false
              }
              eng.confirmedContextKey = context
              eng.confirmedSelectionKey = selectionKey
              eng.lastConfirmedIds = [...eng.confirmedIds]
              eng.lastConfirmedFull = eng.confirmedFull
              eng.lastConfirmedContextKey = context
              eng.lastConfirmedSelectionKey = selectionKey
              eng.catalogError = false
            } else if (!read.ok) eng.catalogError = true
            force()
          }).catch(() => {
            if (!alive || !session.active || session !== eng.session || gen !== eng.catalogGen || conn !== eng.connectionGen) return
            const current = session.controller.getState().snapshot
            if (context !== contextKeyOf(current)) return
            if (selectionKey !== selectionKeyOf(current)) return
            eng.catalogPending = false
            eng.catalogStatus = 'failed'
            eng.catalogError = true; force()
          })
        }
        syncCatalogContext = () => {
          const session = eng.session
          if (!session || !session.active || session.controller !== eng.controller) return
          const state = session.controller.getState()
          // Host catalogue reads are filtered by the persisted selection. Never
          // key them off optimistic state or transient lift/restore snapshots.
          if (state.refreshing || eng.refreshInFlight || eng.pendingRecovery) return
          const snapshot = state.snapshot
          if (!snapshot) return
          const routesKey = publicIdsOf(snapshot).join('|')
          const cliKey = snapshot.value.codexBin ?? null
          const selectionKey = selectionKeyOf(snapshot)
          const first = eng.catalogRoutesKey === undefined
          const contextChanged = !first && (eng.catalogRoutesKey !== routesKey || eng.catalogCliKey !== cliKey)
          const selectionChanged = !first && eng.catalogSelectionKey !== selectionKey
          eng.catalogRoutesKey = routesKey; eng.catalogCliKey = cliKey; eng.catalogSelectionKey = selectionKey
          if (first) return
          if (contextChanged) {
            eng.catalogGen += 1
            eng.knownIds = []; eng.confirmedIds = []; eng.catalogError = false
            eng.confirmedFull = false; eng.confirmedContextKey = undefined; eng.confirmedSelectionKey = undefined
            eng.lastConfirmedIds = []; eng.lastConfirmedFull = false; eng.lastConfirmedContextKey = undefined; eng.lastConfirmedSelectionKey = undefined
            eng.catalogPending = false
            eng.catalogStatus = 'idle'
            if (!eng.pendingRecovery) { eng.lastOutcome = undefined; eng.recoveryNotice = false }
            if (routesKey !== '') loadCatalog()
            return
          }
          if (selectionChanged && routesKey !== '') {
            // The persisted selection changed, so the previous filtered/full
            // confirmation is no longer evidence for the new scope.
            eng.confirmedIds = []
            eng.confirmedFull = false; eng.confirmedContextKey = undefined; eng.confirmedSelectionKey = undefined
            // Ordinary selection changes invalidate an earlier refresh result;
            // a recovery explanation is kept so its new catalogue read can
            // report loading/failure alongside it.
            if (!eng.pendingRecovery && !eng.recoveryNotice) eng.lastOutcome = undefined
            loadCatalog()
          }
        }
        const markerForLift = snapshot => {
          const models = snapshot?.value?.models
          if (!Array.isArray(models) || models.length !== 0) return { kind: 'none' }
          const token = snapshot?.value?.refreshToken
          if (typeof token !== 'number' || !Number.isFinite(token) || token <= 0) return { kind: 'none' }
          try {
            const raw = storage.getItem(`dsh-codexcli-refresh:${ROW_ID}:${token}`)
            if (raw !== null) {
              const parsed = JSON.parse(raw)
              if (parsed !== null && typeof parsed === 'object' && parsed.completed === true) return { kind: 'none' }
              const marker = runtime.refresh.parseMarker(parsed)
              if (marker !== undefined && marker.ns === ROW_ID && marker.token === token) return { kind: 'found', marker }
              return { kind: 'unreadable' }
            }
            const legacyRaw = storage.getItem(`dsh-codexcli.pending.${ROW_ID}`)
            if (legacyRaw !== null) {
              const parsed = JSON.parse(legacyRaw)
              if (parsed !== null && typeof parsed === 'object' && parsed.completed === true) return { kind: 'none' }
              const legacy = runtime.refresh.parseLegacyMarker(parsed, ROW_ID)
              if (legacy !== undefined) return legacy.token === token ? { kind: 'found', marker: legacy } : { kind: 'none' }
              return { kind: 'unreadable' }
            }
          } catch { return { kind: 'unreadable' } }
          return { kind: 'none' }
        }
        const onStateChange = () => {
          if (!alive) return
          const session = eng.session
          if (session !== undefined && session.active && session.controller === eng.controller) {
            const state = session.controller.getState()
            if (state.status === 'ready' && state.snapshot !== undefined) {
              const models = state.snapshot.value.models
              if (Array.isArray(models) && models.length > 0 && !eng.pendingRecovery && !eng.foreignLift) eng.lastStableModels = [...models]
              if (!state.refreshing && !eng.refreshInFlight && !eng.pendingRecovery && !eng.foreignLift) {
                const lift = markerForLift(state.snapshot)
                if (lift.kind !== 'none') {
                  // Any snapshot admission path (external event, Profile
                  // describe/ACK, start) must protect against a foreign lift,
                  // not only the pull path.
                  eng.foreignLift = true
                  eng.pendingRecovery = true
                  eng.heldModels = lift.kind === 'found' ? [...lift.marker.previousModels] : [...eng.lastStableModels]
                  eng.lastOutcome = undefined; eng.recoveryNotice = false
                  maybeRecheckRecovery(session)
                }
              }
            }
          }
          syncCatalogContext()
          forceView()
        }
        const pull = async () => {
          if (!alive) return
          const session = eng.session
          if (!session || !session.active) return
          if (session.controller.getState().status !== 'ready') { session.pullAfterReady = true; return }
          if (session.pulling) { session.pendingPull = true; return }
          session.pulling = true
          try {
            do {
              session.pendingPull = false
              const gen = eng.connectionGen
              let reply
              try { reply = await eng.host.describe() } catch { reply = undefined }
              if (!alive || !session.active || session !== eng.session || gen !== eng.connectionGen) break
              if (reply?.ok) {
                const state = session.controller.getState()
                const passive = state.status === 'ready' && !state.refreshing && !eng.refreshInFlight && !eng.pendingRecovery && !eng.foreignLift
                const lift = passive ? markerForLift(reply.value) : { kind: 'none' }
                if (lift.kind !== 'none') {
                  // Another tab has lifted the document and owns a matching
                  // marker (or its marker cannot be read). Protect the original
                  // selection immediately instead of treating temporary [] as
                  // a normal All scope.
                  eng.foreignLift = true
                  eng.pendingRecovery = true
                  eng.heldModels = lift.kind === 'found' ? [...lift.marker.previousModels] : [...eng.lastStableModels]
                  eng.lastOutcome = undefined; eng.recoveryNotice = false
                  session.controller.acceptExternal(reply.value)
                  maybeRecheckRecovery(session)
                  continue
                }
                session.controller.acceptExternal(reply.value)
                if (reply.value.writable === true && eng.pendingRecovery) maybeRecheckRecovery(session)
              }
            } while (alive && session.active && session === eng.session && session.pendingPull)
          } finally {
            if (session === eng.session) session.pulling = false
          }
        }
        const applyOutcome = (outcome, options) => {
          const resolved = outcome.selection === 'restored' || outcome.selection === 'confirmed-original' || outcome.selection === 'kept-foreign'
          let keepPreviousOutcome = false
          if (outcome.recoveryRequired === true) {
            eng.pendingRecovery = true
            if (Array.isArray(outcome.previousModels)) eng.heldModels = [...outcome.previousModels]
          } else if (eng.pendingRecovery && !resolved) {
            // A re-check that failed before obtaining fresh evidence cannot
            // dissolve an existing restore obligation; keep the lock, held
            // selection and the last explanatory outcome until a resolved
            // result arrives.
            keepPreviousOutcome = true
          } else {
            eng.pendingRecovery = false
            eng.heldModels = undefined
            if (resolved) eng.foreignLift = false
          }
          if (!keepPreviousOutcome) {
            eng.lastOutcome = outcome
            if (outcome.catalogue === 'failed') eng.catalogStatus = 'failed'
            else if (outcome.catalogue === 'read') eng.catalogStatus = 'ready'
          }
          if (options?.recoveryNotice === true) eng.recoveryNotice = true
          if (resolved && !keepPreviousOutcome) {
            // A resolved restore only exempts its own selection transition, and
            // only when a full catalogue for the same routes/CLI is already
            // confirmed. Real routes/CLI changes and unconfirmed/old filtered
            // requests still flow through syncCatalogContext's invalidation and
            // reload path.
            const snap = eng.controller?.getState().snapshot
            if (snap !== undefined && eng.confirmedIds.length > 0 && eng.confirmedFull === true
              && eng.confirmedContextKey === contextKeyOf(snap)) {
              eng.catalogGen += 1
              eng.catalogSelectionKey = selectionKeyOf(snap)
              eng.catalogPending = false
              eng.catalogStatus = outcome.catalogue === 'failed' ? 'failed' : 'ready'
              eng.catalogError = false
            }
          }
          syncCatalogContext()
          forceView()
        }
        maybeRecheckRecovery = session => {
          if (!alive || !session.active || session !== eng.session) return
          if (eng.recoveryCheckInFlight || !eng.pendingRecovery) return
          if (lock === undefined || !eng.storageOk) return
          const state = session.controller.getState()
          if (state.snapshot?.writable !== true || publicIdsOf(state.snapshot).length === 0) return
          eng.recoveryCheckInFlight = true
          const wasPending = eng.pendingRecovery
          void session.coordinator.recover().then(outcome => {
            eng.recoveryCheckInFlight = false
            if (!alive || !session.active || session !== eng.session) return
            if (outcome === undefined) {
              if (eng.foreignLift || eng.pendingRecovery) {
                // Verified no remaining obligation (owner finished, marker gone
                // or storage readable without a matching marker): adopt the
                // current snapshot and unlock the protected selection.
                eng.foreignLift = false
                eng.pendingRecovery = false
                eng.heldModels = undefined
                if (eng.lastOutcome?.recoveryRequired === true || eng.lastOutcome?.selection === 'pending-verification' || eng.lastOutcome?.selection === 'restore-failed') {
                  eng.lastOutcome = undefined
                  eng.recoveryNotice = false
                }
                syncCatalogContext()
                forceView()
              }
              return
            }
            applyOutcome(outcome, { recoveryNotice: wasPending && outcome.selection === 'restored' })
          }).catch(() => { eng.recoveryCheckInFlight = false })
        }
        const startSession = session => {
          void session.controller.start().then(() => {
            if (!alive || !session.active || session !== eng.session) return
            if (session.controller.getState().status !== 'ready') return
            const initialSnap = session.controller.getState().snapshot
            if (initialSnap !== undefined && eng.catalogRoutesKey === undefined) {
              eng.catalogRoutesKey = publicIdsOf(initialSnap).join('|')
              eng.catalogCliKey = initialSnap.value.codexBin ?? null
              eng.catalogSelectionKey = selectionKeyOf(initialSnap)
            }
            syncCatalogContext()
            if (publicIdsOf(session.controller.getState().snapshot).length > 0) loadCatalog()
            if (session.pullAfterReady) { session.pullAfterReady = false; void pull() }
            if (lock !== undefined && eng.storageOk && !eng.recoveryCheckInFlight) {
              void session.coordinator.recover().then(outcome => {
                if (!alive || !session.active || session !== eng.session || outcome === undefined) return
                applyOutcome(outcome, { recoveryNotice: true })
              }).catch(() => {})
            }
          })
        }
        const createSession = () => {
          const session = { active: true, controller: undefined, coordinator: undefined, pulling: false, pendingPull: false, pullAfterReady: false }
          const controller = new runtime.controller.SettingsController(eng.host, {
            ns: ROW_ID, getCatalog: () => eng.confirmedIds, onChange: onStateChange,
            validateModels: (snapshot, target, baseline) => {
              if (eng.pendingRecovery || eng.foreignLift) return false
              const lift = markerForLift(snapshot)
              if (lift.kind !== 'none') return false
              const coordinator = eng.session?.coordinator
              if (publicIdsOf(snapshot).length === 0) return false
              if (target.length === 0) {
                return coordinator?.ensureExplicitAllSafe?.(snapshot.value.refreshToken) === true ? true : 'marker-cleanup-pending'
              }
              if (coordinator?.hasPendingInvalidation?.() === true && coordinator.retryPendingInvalidation?.() !== true) return 'marker-cleanup-pending'
              const context = contextKeyOf(snapshot)
              if (eng.confirmedIds.length > 0 && eng.confirmedContextKey === context
                && (eng.confirmedFull === true || eng.confirmedSelectionKey === selectionKeyOf(snapshot))
                && target.some(id => eng.confirmedIds.includes(id))) return true
              // Successor along a confirmed chain: the fresh snapshot is exactly
              // this intent's baseline, routes/CLI are unchanged, and the target
              // either shrinks a previously filtered selection or uses a full
              // catalog confirmation. Never allow reconstructing an old filtered
              // set from an All baseline.
              if (eng.lastConfirmedIds.length > 0 && eng.lastConfirmedContextKey === context
                && baseline !== undefined && selectionKeyOf(snapshot) === JSON.stringify(baseline)) {
                if (eng.lastConfirmedFull === true) return target.some(id => eng.lastConfirmedIds.includes(id))
                const baseIds = Array.isArray(baseline) ? baseline : []
                // A non-empty All→Custom reconstruction from an old filtered set
                // stays forbidden. A real custom baseline may carry unconfirmed
                // historical ids: successors may keep or remove them, and may
                // re-add an id confirmed earlier in this chain, but can never add
                // an unknown id that is neither in the baseline nor previously
                // confirmed.
                if (baseIds.length === 0) return false
                if (target.length === 0) return false
                if (!target.every(id => baseIds.includes(id) || eng.lastConfirmedIds.includes(id))) return false
                return target.some(id => eng.lastConfirmedIds.includes(id))
              }
              return false
            },
          })
          const coordinator = new runtime.coordinator.SettingsRefreshCoordinator(
            controller, storage, makeCatalog(),
            {
              ns: ROW_ID, lock, requireLock: true,
              canRefresh: snapshot => publicIdsOf(snapshot ?? controller.getState().snapshot).length > 0,
              onCatalog: ids => {
                if (!alive || !session.active || session !== eng.session) return
                // A catalog read that started under another connection or route
                // context is not authoritative for the current document.
                if (eng.refreshContextKey !== undefined && eng.refreshContextKey !== contextKeyOf(controller.getState().snapshot)) return
                eng.catalogGen += 1
                const context = contextKeyOf(controller.getState().snapshot)
                eng.knownIds = [...ids]; eng.confirmedIds = [...ids]; eng.catalogError = false
                eng.confirmedFull = true; eng.confirmedContextKey = context; eng.confirmedSelectionKey = '[]'
                eng.lastConfirmedIds = [...ids]; eng.lastConfirmedFull = true; eng.lastConfirmedContextKey = context; eng.lastConfirmedSelectionKey = '[]'
                eng.catalogPending = false
                eng.catalogStatus = 'ready'
                eng.catalogError = false
                writeCachedKnown(context, ids)
                forceView()
              },
            },
          )
          session.controller = controller; session.coordinator = coordinator
          eng.session = session; eng.controller = controller; eng.coordinator = coordinator
          return session
        }
        const resetSession = () => {
          if (!alive) return
          eng.connectionGen += 1
          eng.catalogGen += 1
          eng.knownIds = []; eng.confirmedIds = []; eng.catalogError = false
          eng.catalogRoutesKey = undefined; eng.catalogCliKey = undefined; eng.catalogSelectionKey = undefined
          eng.heldModels = undefined; eng.lastOutcome = undefined; eng.recoveryNotice = false
          eng.pendingRecovery = false; eng.refreshInFlight = false; eng.recoveryCheckInFlight = false; eng.foreignLift = false; eng.lastStableModels = []
          eng.confirmedFull = false; eng.confirmedContextKey = undefined; eng.confirmedSelectionKey = undefined; eng.catalogPending = false; eng.catalogStatus = 'idle'
          eng.lastConfirmedIds = []; eng.lastConfirmedFull = false; eng.lastConfirmedContextKey = undefined; eng.lastConfirmedSelectionKey = undefined
          eng.refreshConnGen = undefined; eng.refreshContextKey = undefined
          const old = eng.session
          if (old) {
            old.active = false
            old.coordinator.dispose()
            // A reconnect is a new document: old intents and ACKs are void and
            // the old transaction must not issue further IO against it. Any
            // already-written marker remains for the new session's recovery.
            old.controller.dispose()
          }
          const session = createSession()
          forceView()
          startSession(session)
        }
        let offSettings, offReset
        try {
          offSettings = typeof props.onSettingsUpdated === 'function' ? props.onSettingsUpdated(() => { void pull() }) : undefined
          offReset = typeof props.onConnectionReset === 'function' ? props.onConnectionReset(() => {
            if (!alive) {
              // While a normal unmount is draining accepted writes, keep the
              // connection-invalidations guard alive until the queue settles.
              const draining = eng.session
              if (draining) {
                draining.active = false
                draining.coordinator.dispose()
                draining.controller.dispose()
              }
              return
            }
            resetSession()
          }) : undefined
        } catch { offSettings = undefined; offReset = undefined }
        const runRefresh = () => {
          const session = eng.session
          if (!session || !session.active) return
          const current = session.controller.getState()
          if (!eng.lock || !eng.storageOk || current.refreshing || !current.snapshot?.writable || publicIdsOf(current.snapshot).length === 0) return
          const visual = effectiveModelsOf(current)
          eng.heldModels = Array.isArray(visual) ? [...visual] : []
          eng.refreshConnGen = eng.connectionGen
          eng.refreshContextKey = contextKeyOf(current.snapshot)
          eng.refreshInFlight = true
          if (!eng.pendingRecovery) { eng.lastOutcome = undefined; eng.recoveryNotice = false }
          forceView()
          void session.coordinator.refresh().then(outcome => {
            if (!alive || session !== eng.session || !session.active) return
            eng.refreshInFlight = false
            eng.refreshConnGen = undefined; eng.refreshContextKey = undefined
            applyOutcome(outcome)
          }).catch(() => {
            if (!alive || session !== eng.session) return
            eng.refreshInFlight = false
            eng.refreshConnGen = undefined; eng.refreshContextKey = undefined
            forceView()
          })
        }
        eng.runRefresh = runRefresh
        const initial = createSession()
        setEngine(eng)
        startSession(initial)
        return () => {
          alive = false
          if (typeof offSettings === 'function') { try { offSettings() } catch {} }
          const session = eng.session
          if (session) {
            session.active = false
            session.coordinator.dispose()
            // Normal close keeps the same document: finish an already-lifted
            // restore, then drain accepted ordinary intents before disposing.
            // Keep the connection-reset listener until this drain settles so a
            // reconnect during unmount still invalidates the old intent.
            void session.coordinator.whenIdle()
              .then(() => session.controller.whenIdle())
              .then(() => { try { session.controller.dispose() } catch {} })
              .finally(() => { if (typeof offReset === 'function') { try { offReset() } catch {} } })
          } else if (typeof offReset === 'function') { try { offReset() } catch {} }
        }
      }, [props.settings, props.models])
      const sectionHeader = () => h('header', { className: 'dsh-cx023-header' },
        h('h1', { style: { margin: 0, fontSize: 22, lineHeight: '30px', fontWeight: 600 } }, 'Codex CLI'),
        h('span', { className: 'dsh-cx023-version', style: { marginLeft: 'auto', fontSize: 12, color: T.tertiary } }, `${t('pluginVersion')} v${PLUGIN_VERSION}`))
      const frame = content => h('div', { className: 'dsh-cx023-root', style: { padding: '4px 0 24px', color: T.label }, 'data-dsh-codex-ui': 'v023-flat-ledger' }, sectionHeader(), ...(Array.isArray(content) ? content : [content]))
      if (engine === null) {
        if (props.settings === undefined) return frame(h('div', { role: 'alert', style: { padding: '18px 0', color: T.error } }, t('failed')))
        return frame(h('p', { role: 'status', style: { color: T.secondary, fontSize: 13, margin: 0 } }, t('loading')))
      }
      const controller = engine.controller
      const state = controller.getState()
      const p = { padding: '18px 0', color: T.label }
      if (state.status === 'loading' || state.status === 'idle') return frame(h('div', { style: p, role: 'status' }, t('loading')))
      if (state.status === 'failed' || state.snapshot === undefined) return frame(h('div', { style: { ...p, color: T.error }, role: 'alert' }, t('failed')))
      const snapshot = state.snapshot
      const routes = snapshot.value.routes ?? {}
      const routeRank = id => id === 'codex-cli-work' ? 0 : id === 'codex-cli-agent' ? 1 : 2
      const entries = Object.entries(routes).sort(([left], [right]) => routeRank(left) - routeRank(right))
      const publicIds = engine.getPublicIds()
      const hasPublicRoute = publicIds.length > 0
      const writable = snapshot.writable === true
      const snapshotModels = Array.isArray(snapshot.value.models) ? snapshot.value.models : []
      const scopeIds = (state.refreshing || engine.pendingRecovery) && engine.heldModels !== undefined
        ? engine.heldModels
        : (Array.isArray(state.optimistic.models) ? state.optimistic.models : snapshotModels)
      const custom = scopeIds.length > 0
      const visibleIds = [...new Set([...(custom ? engine.knownIds : engine.confirmedIds), ...scopeIds])]
      const enabled = id => !custom || scopeIds.includes(id)
      const catalogFailed = engine.catalogStatus === 'failed'
      const modelsLocked = !writable || state.refreshing || !hasPublicRoute || engine.pendingRecovery || engine.catalogPending || catalogFailed
      const refreshDisabled = !engine.lock || !engine.storageOk || state.refreshing || !writable || !hasPublicRoute || engine.recoveryCheckInFlight
      const profileOn = state.optimistic.profile !== undefined ? Boolean(state.optimistic.profile) : Boolean(snapshot.value.injectThirdPartyProfile)
      const cli = state.cliDraft !== undefined ? state.cliDraft : (snapshot.value.codexBin ?? '')
      const row = { alignItems: 'center', padding: '13px 0', borderBottom: `${T.hairline} solid ${T.border}` }
      const desc = { color: T.secondary, fontSize: 12, lineHeight: '18px', marginTop: 3 }
      const sw = (checked, label, action, key, disabled, describedBy) => h('button', {
        key, type: 'button', role: 'switch', 'aria-checked': checked, 'aria-label': label, ...(describedBy === undefined ? {} : { 'aria-describedby': describedBy }),
        className: 'dsh-cx023-control dsh-cx023-switch',
        disabled: Boolean(disabled), onClick: () => { if (!disabled) action() },
        style: { width: 36, height: 21, boxSizing: 'border-box', borderRadius: 999, border: `${T.hairline} solid ${checked ? 'transparent' : 'var(--dsw-alias-border-l4, ' + T.border + ')'}`, padding: 0, cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.45 : 1, background: checked ? 'var(--dsw-alias-state-business-primary)' : 'var(--dsw-alias-border-l3, rgba(127,127,127,0.35))', position: 'relative' },
      }, h('span', { style: { position: 'absolute', width: 17, height: 17, borderRadius: '50%', top: 1, left: checked ? 16 : 1, background: checked ? 'var(--dsw-alias-label-on-color, currentColor)' : 'var(--dsw-alias-switch-thumb, currentColor)' } }))
      const radio = (selected, label, action, disabled, tabbable) => h('button', {
        type: 'button', role: 'radio', 'aria-checked': selected, disabled: Boolean(disabled),
        tabIndex: tabbable && !disabled ? 0 : -1,
        className: 'dsh-cx023-control dsh-cx023-radio',
        onClick: () => { if (!disabled) action() },
      }, label)
      const setScopeNode = node => {
        scopeRef.current = node
        if (node === null || typeof document === 'undefined') return
        const active = document.activeElement
        if (!scopeFocusRef.current) return
        const items = [...node.querySelectorAll('[role=radio]')]
        const desiredLabel = scopeFocusDesiredRef.current === 'all' ? t('modelsAll') : scopeFocusDesiredRef.current === 'custom' ? t('modelsCustom') : undefined
        const desired = desiredLabel === undefined ? undefined : items.find(item => (item.textContent ?? item.innerText ?? '').trim() === desiredLabel)
        if (desired !== undefined && !desired.disabled && desired.tabIndex === 0) {
          if (active !== desired && (active === null || active === document.body || node.contains(active))) desired.focus()
          return
        }
        if (active === null || active === document.body || (node.contains(active) && active.disabled)) {
          const fallback = items.find(item => !item.disabled && item.tabIndex === 0)
          if (fallback !== undefined && active !== fallback) fallback.focus()
        }
      }
      const onScopeFocus = () => { scopeFocusRef.current = true }
      const onScopeBlur = event => {
        const next = event.relatedTarget
        if (next !== null && next !== undefined && !event.currentTarget.contains(next)) {
          scopeFocusRef.current = false
          scopeFocusDesiredRef.current = null
        }
      }
      const onScopeKeyDown = event => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
        const items = [...event.currentTarget.querySelectorAll('[role=radio]')]
        if (items.length === 0 || items.every(item => item.disabled)) return
        event.preventDefault()
        const currentIndex = Math.max(0, items.indexOf(document.activeElement))
        let nextIndex
        if (event.key === 'Home') nextIndex = 0
        else if (event.key === 'End') nextIndex = items.length - 1
        else {
          const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1
          nextIndex = (currentIndex + delta + items.length) % items.length
          for (let tries = 0; tries < items.length && items[nextIndex].disabled; tries += 1) nextIndex = (nextIndex + delta + items.length) % items.length
        }
        const target = items[nextIndex]
        if (target.disabled) return
        target.focus()
        if (target.getAttribute('aria-checked') !== 'true') target.click()
      }
      const section = (title, children, meta) => h('section', { style: { marginTop: 22 } },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 6 } }, h('h2', { style: { margin: 0, fontSize: 13, fontWeight: 600 } }, title), meta ? h('span', { style: { fontSize: 12, color: T.tertiary } }, meta) : null),
        children)
      const errorBox = field => {
        const error = state.errors[field]
        if (error === undefined) return null
        const canRetry = state.retry[field] !== undefined && writable && !(field === 'models' && (state.refreshing || !hasPublicRoute || engine.pendingRecovery || engine.catalogPending))
        return h('div', { 'data-field-error': field, style: { marginTop: 6, color: T.error, fontSize: 12, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
          h('span', null, v023ErrorText(t, error)),
          canRetry ? h('button', { type: 'button', className: 'dsh-cx023-control dsh-cx023-button', onClick: () => controller.retry(field) }, t('retry')) : null)
      }
      const pending = field => state.pending[field] ? h('span', { style: { marginLeft: 8, fontSize: 11, color: T.tertiary } }, t('pendingWrite')) : null
      const outcome = engine.lastOutcome
      const outcomeText = outcome === undefined ? undefined : [
        t(V023_OUTCOME_KEYS.catalogue[outcome.catalogue] ?? 'catalogueNotRead'),
        t(V023_OUTCOME_KEYS.selection[outcome.selection] ?? 'selectionPendingVerification'),
      ].join(' · ')
      const outcomeDisplay = outcomeText === undefined
        ? ''
        : t('outcomeLabel') + ': ' + (engine.recoveryNotice && outcome.selection === 'restored' ? t('recoveredNotice') : outcomeText)
      const catalogNote = engine.catalogStatus === 'loading'
        ? t('modelsLoading')
        : engine.catalogStatus === 'failed'
          ? (outcome?.catalogue === 'failed' && !engine.recoveryNotice ? '' : t('modelsFailed'))
          : engine.catalogStatus === 'ready' && hasPublicRoute && visibleIds.length === 0
            ? t('modelsEmpty')
            : ''
      const statusAnnouncement = state.refreshing
        ? t('fetching')
        : [outcomeDisplay, catalogNote].filter(Boolean).join(' · ')
      const fieldLabel = field => t(field === 'profile' ? 'fieldProfile' : field === 'models' ? 'fieldModels' : 'fieldCli')
      const errorSummary = Object.entries(state.errors).map(([field, error]) => `${fieldLabel(field)}: ${v023ErrorText(t, error)}`).join(' · ')
      const srOnly = { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 }
      const refreshTitle = !engine.lock ? t('refreshUnsupported') : !engine.storageOk ? t('refreshStorageUnavailable') : undefined
      const commitCli = () => { if (writable) controller.commitCli() }
      const collapsible = visibleIds.length > 12
      const shownIds = collapsible && !engine.modelsExpanded ? visibleIds.slice(0, 8) : visibleIds
      const scopeAllDisabled = !writable || state.refreshing || !hasPublicRoute || engine.pendingRecovery || state.pending.models === true
      const scopeCustomDisabled = scopeAllDisabled || engine.catalogPending || engine.confirmedIds.length === 0
      const scopeDisabled = [scopeAllDisabled, scopeCustomDisabled]
      const selectedScopeIndex = custom ? 1 : 0
      const scopeTabbable = !scopeDisabled[selectedScopeIndex] ? selectedScopeIndex : scopeDisabled.findIndex(disabled => !disabled)
      const listId = listIdRef.current
      return frame([
        h('p', { style: { ...desc, marginTop: 6 } }, t('intro')),
        !writable ? h('div', { role: 'status', style: { marginTop: 12, padding: '9px 11px', border: `${T.hairline} solid ${T.border}`, borderRadius: T.radiusSm } }, t('readOnly')) : null,
        h('div', { role: 'alert', 'aria-live': 'assertive', 'aria-atomic': 'true', 'data-dsh-cx-alert': true, style: srOnly }, errorSummary),
        section(t('routeConfig'), h('div', null,
          entries.length === 0 ? h('p', { style: desc }, t('routesEmpty')) : entries.map(([id, route]) => h('div', { key: id, className: 'dsh-cx023-row', style: row },
            h('div', { style: { minWidth: 0 } }, h('div', { style: { fontSize: 14, fontWeight: 550 } }, h('span', { style: { marginRight: 8 } }, route?.displayName ?? id), h('code', { style: { fontSize: 11.5, color: T.tertiary, fontFamily: T.code } }, id)),
              h('div', { style: desc }, t(id === 'codex-cli-work' ? 'routeWorkHelp' : id === 'codex-cli-agent' ? 'routeAgentHelp' : 'routeCustomHelp'))),
            h('span', { style: { fontSize: 11, color: T.tertiary } }, t('configured')))))),
        section(`${t('models')} · ${custom ? t('modelsCustomCount').replace('{n}', String(scopeIds.length)) : t('modelsAllCount').replace('{n}', String(engine.confirmedIds.length))}`, h('div', null,
          h('div', { className: 'dsh-cx023-scope', style: { padding: '10px 0', borderBottom: `${T.hairline} solid ${T.border}` } },
            h('span', { id: modelsHelpId, style: { flex: '1 1 180px', ...desc, marginTop: 0 } }, custom ? t('modelsCustomHelp') : t('modelsAllHelp'), pending('models')),
            h('div', { ref: setScopeNode, role: 'radiogroup', 'aria-label': t('modelScopeLabel'), 'aria-describedby': modelsHelpId, className: 'dsh-cx023-segmented', onKeyDown: onScopeKeyDown, onFocus: onScopeFocus, onBlur: onScopeBlur, style: { background: `var(--dsw-alias-interactive-bg-hover, ${T.cardFill})` } },
              radio(!custom, t('modelsAll'), () => { scopeFocusDesiredRef.current = 'all'; if (custom) controller.setAllModels() }, scopeAllDisabled, scopeTabbable === 0),
              radio(custom, t('modelsCustom'), () => { scopeFocusDesiredRef.current = 'custom'; if (!custom) controller.setCustomFromCatalog() }, scopeCustomDisabled, scopeTabbable === 1)),
            h('button', { type: 'button', className: 'dsh-cx023-control dsh-cx023-button', disabled: refreshDisabled, title: refreshTitle, onClick: () => engine.runRefresh() }, state.refreshing ? t('fetching') : t('fetchModels'))),
          h('div', { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true', 'data-dsh-cx-status': true, style: { ...desc, marginTop: statusAnnouncement === '' ? 0 : 8 } }, statusAnnouncement),
          (entries.length === 0 ? t('modelsNoRoutes') : !hasPublicRoute ? t('modelsDelegatedOnly') : '')
            ? h('p', { style: desc }, entries.length === 0 ? t('modelsNoRoutes') : t('modelsDelegatedOnly')) : null,
          visibleIds.length > 0
            ? h('div', { id: listId }, shownIds.map(id => h('div', { key: id, className: 'dsh-cx023-row', style: row },
              h('div', { style: { minWidth: 0 } }, h('code', { style: { fontFamily: T.code, fontSize: 13.5 } }, id), !engine.confirmedIds.includes(id) ? h('span', { style: { ...desc, display: 'block' } }, t('modelSeenEarlier')) : null),
              h('div', { className: 'dsh-cx023-side' }, sw(enabled(id), `${t('enableModelPrefix')} ${id}`, () => controller.toggleModel(id), id, modelsLocked))))) : null,
          collapsible ? h('div', { style: { padding: '10px 0', borderBottom: `${T.hairline} solid ${T.border}` } },
            h('button', { type: 'button', className: 'dsh-cx023-link', 'aria-expanded': engine.modelsExpanded, 'aria-controls': listId, onClick: () => { engine.modelsExpanded = !engine.modelsExpanded; forceView() } }, engine.modelsExpanded ? t('modelsShowLess') : t('modelsShowAll').replace('{n}', String(visibleIds.length)))) : null,
          errorBox('models'))),
        section(t('profile'), h('div', null,
          h('div', { className: 'dsh-cx023-row', style: row },
            h('div', { style: { minWidth: 0 } }, h('div', { style: { fontSize: 14, fontWeight: 550 } }, t('thirdPartyProfile'), pending('profile')), h('div', { id: profileHelpId, style: desc }, t('thirdPartyProfileHelp'))),
            h('div', { className: 'dsh-cx023-side' }, sw(profileOn, t('thirdPartyProfile'), () => controller.toggleProfile(), 'profile', !writable, profileHelpId))),
          errorBox('profile'))),
        section(t('cli'), h('div', null,
          h('div', { className: 'dsh-cx023-row dsh-cx023-cli-row', style: row },
            h('div', { style: { minWidth: 0 } }, h('div', { style: { fontSize: 14, fontWeight: 550 } }, t('codexBin'), pending('cli')), h('div', { id: cliHelpId, style: desc }, t('codexBinHelp'))),
            h('div', { className: 'dsh-cx023-side' }, h('input', { type: 'text', className: 'dsh-cx023-input', value: cli, spellCheck: false, autoComplete: 'off', 'aria-label': t('codexBin'), 'aria-describedby': cliHelpId, placeholder: 'PATH', disabled: !writable,
              onChange: event => controller.editCli(event.target.value),
              onFocus: () => { blurPendingRef.current = false },
              onCompositionStart: () => { composingRef.current = true; blurPendingRef.current = false },
              onCompositionEnd: () => {
                composingRef.current = false
                if (blurPendingRef.current) { blurPendingRef.current = false; commitCli() }
              },
              onBlur: () => {
                if (composingRef.current) { blurPendingRef.current = true; return }
                blurPendingRef.current = false
                commitCli()
              },
              onKeyDown: event => {
                if (!composingRef.current && event.key === 'Enter' && !event.nativeEvent?.isComposing && !event.isComposing && event.keyCode !== 229) {
                  event.preventDefault(); commitCli()
                }
              },
              style: { padding: '6px 9px', border: `${T.hairline} solid ${T.border}`, borderRadius: T.radiusSm, background: 'transparent', color: T.label } }))),
          errorBox('cli')))])
    }

    return {
      // `remote` supplies the service itself; `remote.settings` is a separate
      // injection key. Listing only the sub-namespace made the slot's inject
      // thunk throw while building props, which rendered nothing at all.
      inject: ['slots', 'locale', 'remote', 'remote.settings', 'remote.models'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'codex-cli settings locale')
        const t = ctx.locale.bind(NS)
        let resolveActivityReady
        const activityReady = new Promise(resolve => { resolveActivityReady = resolve })
        let activityFace
        let disposedClient = false
        let disposeActivityMount
        let disposeActivityInject
        if (typeof ctx.remote?.$mount === 'function') {
          void ctx.remote.$mount(AGENT_ACTIVITY_REMOTE).then(dispose => {
            disposeActivityMount = dispose
            if (disposedClient) return
            // The mounted namespace is a dynamically registered service. Read it
            // through inject; an un-injected property access throws in Cordis.
            if (typeof ctx.inject === 'function') {
              disposeActivityInject = ctx.inject(['remote.codexCliAgentActivity'], scope => {
                if (disposedClient) return
                activityFace = scope.remote.codexCliAgentActivity
                resolveActivityReady()
              })
            } else {
              activityFace = ctx.remote.codexCliAgentActivity
              resolveActivityReady()
            }
          }).catch(() => { resolveActivityReady() })
        } else {
          resolveActivityReady()
        }
        const readActivity = (request, signal) => activityReady.then(() => activityFace === undefined
          ? { ok: false, error: { code: 'gateway/internal', message: 'agent activity is unavailable' } }
          : activityFace.read(request, signal))
        ctx.effect(() => () => {
          disposedClient = true
          activityFace = undefined
          resolveActivityReady()
          if (typeof disposeActivityInject === 'function') void disposeActivityInject()
          if (typeof disposeActivityMount === 'function') void disposeActivityMount()
        }, 'codex-cli agent activity remote')
        // Bound here so the component never touches a service getter during
        // render: an un-injected namespace throws at property access. A failure
        // here must not stop the section from registering — the panel reports it
        // instead of rendering nothing.
        // Each namespace is resolved on its own: one the client cannot reach
        // must leave the section working with the others, and an unreachable
        // name in the module's `inject` list would stop the plugin applying at
        // all — so nothing beyond the declared four is touched here.
        let settingsFace
        let modelsFace
        try {
          settingsFace = ctx.remote.settings
        } catch {
          settingsFace = undefined
        }
        try {
          modelsFace = ctx.remote.models
        } catch {
          modelsFace = undefined
        }
        ctx.effect(() => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: NS,
          order: 120,
          label: () => t('nav'),
        }, NavIcon)))

        // A minimal class boundary only when the module table really provides
        // one; otherwise register the section directly rather than risk the
        // wrapper itself throwing.
        const Boundary = typeof React.Component === 'function' ? RenderBoundary : undefined
        const SectionEntry = Boundary === undefined
          ? V023Section
          : props => h(Boundary, { title: t('title') }, h(V023Section, props))

        ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: NS,
          order: 120,
          label: () => t('nav'),
          // The client half cannot see the Host plugin's variables: provider
          // ids come from the settings value, not from `config`.
          inject: () => ({
            t, settings: settingsFace, models: modelsFace,
            onSettingsUpdated: handler => {
              try {
                if (typeof ctx.remote?.$on === 'function') return ctx.remote.$on('settings/document-updated', (ns, revision) => { if (ns === ROW_ID) handler(revision) })
              } catch {}
              return undefined
            },
            onConnectionReset: handler => {
              try {
                if (typeof ctx.on === 'function') return ctx.on('connection/reset', handler)
              } catch {}
              return undefined
            },
          }),
        }, SectionEntry)))

        ctx.effect(() => ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
          name: 'conversation.chat.turnTail',
          id: NS,
          order: 30,
          label: () => t('agentSteps'),
          inject: () => ({ t, readActivity }),
        }, AgentStepsTail)), 'codex-cli agent activity turn tail')
      },
    }
  },
})
