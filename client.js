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
    confirmedCatalog() { return this.catalogInfo().ids; }
    catalogInfo() {
        const info = this.options.getCatalogInfo?.();
        if (info !== undefined)
            return info;
        return { ids: this.options.getCatalog?.() ?? [], full: true };
    }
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
        this.enqueue(field, record.target, record.baseline, record.proof);
    }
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
            catch { }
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
                try {
                    this.storage.setItem(key, JSON.stringify(candidate));
                }
                catch {
                    throw new Error('storage-write-failed');
                }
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
                    liftRevision = reply.value.revision;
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
                catch { }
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
      modelsDelegatedOnly: '当前只配置了委派 Agent；它不出现在普通模型目录，由委派工具固定使用。',
      modelsNoRoutes: '当前没有配置任何路由；模型目录不适用。',
      fetchModels: '获取可用模型',
      fetching: '获取中…',
      routeConfig: '路由配置',
      routesEmpty: '未配置路由。',
      configured: '配置中',
      modelsHelpAuto: '新模型也会自动启用。',
      modelsHelpDisabled: '关闭的模型不会出现在对话的模型列表中。',
      modelsHelpPartial: '获取可用模型，查看其他选项。',
      modelsNeedFetch: '请先获取可用模型。',
      modelsFetchFailed: '获取失败，请检查 Codex CLI 后重试。',
      modelsFetchNotApplied: '未能获取模型，请重试。',
      modelsFetchLockFailed: '未能获取模型：无法取得刷新锁，请重试。',
      modelsFetchStorageFailed: '未能获取模型：浏览器存储不可用，请重试。',
      modelsRecoverPending: '模型设置尚未恢复，请重新获取。',
      modelsUpdated: '模型列表已更新，共 {n} 个。',
      modelKeepOne: '至少保留一个可用模型',
      modelUnavailable: '当前不可用',
      modelsShowAll: '展开全部模型（{n}）',
      modelsShowLess: '收起模型列表',
      enableModelPrefix: '启用模型',
      refreshUnsupported: '当前浏览器不支持安全刷新，已禁用。',
      refreshStorageUnavailable: '浏览器存储不可用，已禁用刷新。',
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
      errorModelRejected: '未能保存模型设置，请重试。',
      errorModelConflict: '模型设置已在别处修改，请重新选择。',
      errorModelUncertain: '暂时无法确认模型设置，请稍后再试。',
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
      modelsDelegatedOnly: 'Only the delegation Agent is configured; it is not published to the ordinary model catalog and is used by the fixed delegation tool.',
      modelsNoRoutes: 'No routes are configured, so there is no model catalogue to read.',
      fetchModels: 'Fetch available models',
      fetching: 'Fetching…',
      routeConfig: 'Route configuration',
      routesEmpty: 'No routes configured.',
      configured: 'Configured',
      modelsHelpAuto: 'New models are enabled automatically.',
      modelsHelpDisabled: "Disabled models won't appear in the chat model picker.",
      modelsHelpPartial: 'Fetch available models to see more options.',
      modelsNeedFetch: 'Fetch available models first.',
      modelsFetchFailed: "Couldn't load models. Check Codex CLI and try again.",
      modelsFetchNotApplied: "Couldn't fetch models. Try again.",
      modelsFetchLockFailed: "Couldn't fetch models: the refresh lock is unavailable. Try again.",
      modelsFetchStorageFailed: "Couldn't fetch models: browser storage is unavailable. Try again.",
      modelsRecoverPending: "Model settings haven't been restored. Fetch again to retry.",
      modelsUpdated: 'Model list updated. {n} models available.',
      modelKeepOne: 'Keep at least one available model enabled.',
      modelUnavailable: 'Currently unavailable',
      modelsShowAll: 'Show all models ({n})',
      modelsShowLess: 'Show fewer models',
      enableModelPrefix: 'Enable model',
      refreshUnsupported: 'Safe refresh is disabled because this browser has no Web Locks.',
      refreshStorageUnavailable: 'Refresh is disabled because browser storage is unavailable.',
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
      errorModelRejected: "Couldn't save model settings. Try again.",
      errorModelConflict: 'Model settings changed elsewhere. Select again.',
      errorModelUncertain: "Couldn't confirm the model settings. Try again later.",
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
    }
    function modelErrorText(t, error) {
      if (error === undefined) return ''
      switch (error.code) {
        case 'settings/rejected': case 'rejected': return t('errorModelRejected')
        case 'settings/conflict': case 'conflict': case 'external-edit': case 'models-context-changed': case 'stale-response': case 'unexpected-response': return t('errorModelConflict')
        case 'last-model': return t('modelKeepOne')
        case 'catalogue-required': case 'no-confirmed-model': return t('modelsNeedFetch')
        case 'dependent-cancelled': return t('errorModelConflict')
        default: return t('errorModelUncertain')
      }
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
.dsh-cx023-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 18px; align-items: center; }
.dsh-cx023-cli-row { grid-template-columns: minmax(0, 1fr) auto; }
.dsh-cx023-side { min-width: 0; display: flex; align-items: center; justify-content: flex-end; }
.dsh-cx023-input { width: min(330px, 46cqw); min-width: 0; box-sizing: border-box; }
.dsh-cx023-control { font: inherit; }
.dsh-cx023-control:focus-visible, .dsh-cx023-input:focus-visible, .dsh-cx023-link:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-link, currentColor)); outline-offset: 2px; }
.dsh-cx023-link { border: 0; background: transparent; color: var(--dsw-alias-label-secondary, currentColor); padding: 4px 0; cursor: pointer; font-size: 12px; }
.dsh-cx023-link:hover { color: var(--dsw-alias-label-primary, currentColor); }
.dsh-cx023-button { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 28px; padding: 0 10px; border: 0; border-radius: var(--dsw-radius-sm, 8px); background: transparent; color: var(--dsw-alias-label-primary, currentColor); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsh-button-outline-color, var(--dsw-alias-border-l3, rgba(127,127,127,0.35))); transition: background 120ms ease; }
.dsh-cx023-button:active:not(:disabled):not([aria-disabled="true"]) { background: var(--dsw-alias-interactive-bg-active, rgba(127,127,127,0.12)); }
.dsh-cx023-button:disabled { cursor: not-allowed; opacity: 0.4; }
.dsh-cx023-button[aria-disabled="true"] { opacity: 0.4; cursor: not-allowed; }
.dsh-cx023-models-note { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; margin: 0 0 4px; min-height: 18px; font-size: 12px; line-height: 18px; }
.dsh-cx023-models-note .dsh-cx023-link { padding: 0; font-size: inherit; line-height: inherit; color: inherit; text-decoration: underline; }
@media (hover: hover) {
  .dsh-cx023-button:hover:not(:disabled):not([aria-disabled="true"]) { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.08)); }
}
@container (max-width: 620px) {
  .dsh-cx023-header { flex-wrap: wrap; gap: 4px 12px; }
  .dsh-cx023-version { width: 100%; margin-left: 0 !important; }
  .dsh-cx023-cli-row { grid-template-columns: minmax(0, 1fr); }
  .dsh-cx023-cli-row > .dsh-cx023-side { justify-self: stretch; }
  .dsh-cx023-cli-row .dsh-cx023-input { width: 100%; }
  .dsh-cx023-row { gap: 6px 12px; }
}
@media (max-width: 620px) {
  .dsh-cx023-header { flex-wrap: wrap; gap: 4px 12px; }
  .dsh-cx023-version { width: 100%; margin-left: 0 !important; }
  .dsh-cx023-cli-row { grid-template-columns: minmax(0, 1fr); }
  .dsh-cx023-cli-row > .dsh-cx023-side { justify-self: stretch; }
  .dsh-cx023-cli-row .dsh-cx023-input { width: 100%; }
  .dsh-cx023-row { gap: 6px 12px; }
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
      const modelsTitleId = instanceId + '-models-title'
      const keepOneId = instanceId + '-model-keep-one'
      const unavailableId = instanceId + '-model-unavailable'
      const profileHelpId = instanceId + '-profile-help'
      const cliHelpId = instanceId + '-cli-help'
      const t = props.t ?? (key => key)
      const [, forceView] = React.useReducer(n => n + 1, 0)
      const [engine, setEngine] = React.useState(null)
      const composingRef = React.useRef(false)
      const blurPendingRef = React.useRef(false)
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
        if (props.settings === undefined) { setEngine(null); return undefined }
        let alive = true
        const runtime = SETTINGS_RUNTIME
        const eng = {
          // Inventory for rendering (stable order): a complete read replaces it;
          // ordinary switches never shrink or reorder it. Evidence lives apart.
          knownIds: [], confirmedIds: [], catalogError: false, catalogStatus: 'idle',
          connectionGen: 0, catalogGen: 0, refreshConnGen: undefined, refreshContextKey: undefined,
          heldModels: undefined, lastOutcome: undefined, recoveryNotice: false,
          pendingRecovery: false, refreshInFlight: false, recoveryCheckInFlight: false, modelsExpanded: false, foreignLift: false, lastStableModels: [],
          storageOk: true, lock: undefined, session: undefined, controller: undefined, coordinator: undefined,
          catalogRoutesKey: undefined, catalogCliKey: undefined, catalogSelectionKey: undefined, catalogTokenKey: undefined,
          confirmedFull: false, confirmedContextKey: undefined, confirmedToken: undefined, confirmedSelectionKey: undefined, evidenceValid: false, catalogPending: false,
          fetchFailure: undefined, refreshAnnouncementCount: undefined, pendingRefreshAnnouncement: undefined, lastModelErrorSig: undefined,
        }
        const uniqueIds = ids => [...new Set((Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string' && id.length > 0))]
        const sameIdSet = (left, right) => left.length === right.length && left.every(id => right.includes(id))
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
          // A refresh or pending recovery shields the confirmed/held selection:
          // a leftover optimistic value must never paint over it.
          if ((state.refreshing || eng.pendingRecovery) && eng.heldModels !== undefined) return eng.heldModels
          if (Array.isArray(state.optimistic.models)) return state.optimistic.models
          return Array.isArray(state.snapshot?.value?.models) ? state.snapshot.value.models : []
        }
        let syncCatalogContext
        let maybeRecheckRecovery = () => {}
        const invalidateEvidence = (keepIds = true) => {
          // The last observed ids stay as a display hint (unrestricted rows keep
          // their ON/OFF appearance through a failed refresh), but they are no
          // longer evidence: no normalization, disable-from-[] or last-model
          // proof may use them until a fresh successful read sets evidenceValid.
          eng.evidenceValid = false
          if (!keepIds) eng.confirmedIds = []
          eng.confirmedFull = false
          eng.confirmedContextKey = undefined
          eng.confirmedToken = undefined
          eng.confirmedSelectionKey = undefined
        }
        const freshHostSnapshot = async () => {
          try {
            const reply = await eng.host.describe()
            return reply?.ok === true ? reply.value : undefined
          } catch { return undefined }
        }
        const commitFullInventory = (returned, context, token, stored, selectionKey) => {
          // Trusted complete result: replace stale inventory rows, append only
          // ids still named by the in-flight/current selection for removal.
          eng.knownIds = uniqueIds([...returned, ...uniqueIds(stored)])
          eng.confirmedIds = [...returned]
          eng.confirmedFull = true
          eng.confirmedContextKey = context
          eng.confirmedToken = token
          eng.confirmedSelectionKey = selectionKey
          eng.evidenceValid = true
          eng.catalogTokenKey = token
          eng.catalogError = false
          eng.catalogStatus = 'ready'
          writeCachedKnown(context, eng.knownIds)
        }
        const commitPartialCandidate = (returned, context, token, stored, selectionKey) => {
          // A suspicious/filtered result may be a subset. Never overwrite a
          // still-trusted complete catalogue for the same context/token; keep
          // every displayed row and record only partial evidence otherwise.
          const hadTrustedFull = eng.evidenceValid === true && eng.confirmedFull === true
            && eng.confirmedContextKey === context && eng.confirmedToken === token && eng.confirmedIds.length > 0
          eng.knownIds = uniqueIds([...eng.knownIds, ...readCachedKnown(context), ...returned, ...uniqueIds(stored)])
          if (!hadTrustedFull) {
            eng.confirmedIds = [...returned]
            eng.confirmedFull = false
            eng.confirmedContextKey = context
            eng.confirmedToken = token
            eng.confirmedSelectionKey = selectionKey
            eng.evidenceValid = true
          }
          eng.catalogError = false
          eng.catalogStatus = 'ready'
          writeCachedKnown(context, eng.knownIds)
        }
        const loadCatalog = (retryDepth = 0, revisionOverride) => {
          const session = eng.session
          if (!session || !session.active || session.controller !== eng.controller) return
          const snapshot = session.controller.getState().snapshot
          if (snapshot === undefined) return
          const baselineRevision = typeof revisionOverride === 'number' ? revisionOverride : snapshot.revision
          const context = contextKeyOf(snapshot)
          const token = snapshot.value.refreshToken
          const selectionKey = selectionKeyOf(snapshot)
          const mode = selectionKey === '[]' ? 'all' : 'custom'
          eng.catalogPending = true
          eng.catalogStatus = 'loading'
          eng.catalogTokenKey = token
          force()
          const gen = ++eng.catalogGen
          const conn = eng.connectionGen
          void makeCatalog().read().then(async read => {
            if (!alive || !session.active || session !== eng.session || gen !== eng.catalogGen || conn !== eng.connectionGen) return
            const current = session.controller.getState().snapshot
            if (current === undefined || context !== contextKeyOf(current) || token !== current.value.refreshToken) return
            if (mode === 'custom' && selectionKey !== selectionKeyOf(current)) {
              // The filtered response describes a selection that is no longer
              // current. Discard it and take the fresh decision (full for [],
              // filtered for the new explicit list).
              eng.catalogPending = false
              if (publicIdsOf(current).length > 0) loadCatalog()
              else force()
              return
            }
            const ok = read.ok === true && Array.isArray(read.models)
            if (ok && mode === 'all') {
              // A complete read is only a candidate until a fresh describe
              // proves the Host was still unrestricted with the same token and
              // routes when the result arrived. A late external explicit
              // selection filters the public catalogue; treating that subset as
              // complete would later normalize [] and enable unseen models.
              const fresh = await freshHostSnapshot()
              if (!alive || !session.active || session !== eng.session || gen !== eng.catalogGen || conn !== eng.connectionGen) return
              const currentNow = session.controller.getState().snapshot
              if (currentNow === undefined) return
              const freshContext = fresh === undefined ? undefined : contextKeyOf(fresh)
              const freshToken = fresh?.value?.refreshToken
              const freshModels = Array.isArray(fresh?.value?.models) ? fresh.value.models : undefined
              const sameGeneration = fresh !== undefined && freshContext === context && freshToken === token && freshModels !== undefined
              const returnedIds = uniqueIds(read.models)
              const storedNow = uniqueIds([...uniqueIds(currentNow.value.models), ...(freshModels ?? [])])
              if (sameGeneration && freshModels.length === 0) {
                // Same selection/token at the end is not enough: an external
                // [A,B] → [] ABA while the read was in flight can return a
                // filtered subset even though the final snapshot is []. Require
                // the revision to be unchanged from before the read; otherwise
                // retry once from the fresh revision, then downgrade to partial.
                if (fresh.revision === baselineRevision) {
                  eng.catalogPending = false
                  eng.refreshAnnouncementCount = undefined; eng.pendingRefreshAnnouncement = undefined
                  commitFullInventory(returnedIds, context, token, storedNow, selectionKeyOf(currentNow))
                  force()
                  return
                }
                if (retryDepth < 1) {
                  // Keep pending/loading; the retry supersedes this generation.
                  loadCatalog(1, fresh.revision)
                  return
                }
                eng.catalogPending = false
                eng.refreshAnnouncementCount = undefined; eng.pendingRefreshAnnouncement = undefined
                commitPartialCandidate(returnedIds, context, token, storedNow, selectionKeyOf(currentNow))
                force()
                return
              }
              eng.catalogPending = false
              eng.refreshAnnouncementCount = undefined; eng.pendingRefreshAnnouncement = undefined
              if (sameGeneration) {
                commitPartialCandidate(returnedIds, context, token, storedNow, selectionKeyOf(currentNow))
              } else {
                invalidateEvidence()
                eng.catalogError = true
                eng.catalogStatus = 'failed'
              }
              force()
              return
            }
            eng.catalogPending = false
            if (ok) {
              const returnedIds = uniqueIds(read.models)
              if (mode === 'all') {
                // Defensive fallback: the async branch above handles mode all.
                commitFullInventory(returnedIds, context, token, uniqueIds([...uniqueIds(current.value.models), ...returnedIds]), selectionKeyOf(current))
              } else {
                // Filtered public catalogue: only a subset, never proof of a
                // complete list. Keep every displayed/configured row in place.
                eng.knownIds = uniqueIds([...eng.knownIds, ...readCachedKnown(context), ...returnedIds, ...uniqueIds(current.value.models)])
                eng.confirmedIds = returnedIds
                eng.confirmedFull = false
                eng.confirmedContextKey = context
                eng.confirmedToken = token
                eng.confirmedSelectionKey = selectionKeyOf(current)
                eng.evidenceValid = true
                eng.catalogError = false
                eng.catalogStatus = 'ready'
                eng.refreshAnnouncementCount = undefined; eng.pendingRefreshAnnouncement = undefined
                writeCachedKnown(context, eng.knownIds)
              }
            } else {
              // Failed reads keep the displayed inventory and user selection,
              // but no model can be treated as confirmed until a later success.
              eng.refreshAnnouncementCount = undefined; eng.pendingRefreshAnnouncement = undefined
              invalidateEvidence()
              eng.catalogError = true
              eng.catalogStatus = 'failed'
            }
            force()
          }).catch(() => {
            if (!alive || !session.active || session !== eng.session || gen !== eng.catalogGen || conn !== eng.connectionGen) return
            const current = session.controller.getState().snapshot
            if (current === undefined || context !== contextKeyOf(current) || token !== current.value.refreshToken) return
            eng.catalogPending = false
            eng.refreshAnnouncementCount = undefined; eng.pendingRefreshAnnouncement = undefined
            invalidateEvidence()
            eng.catalogStatus = 'failed'
            eng.catalogError = true
            force()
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
          const token = snapshot.value.refreshToken
          const selectionKey = selectionKeyOf(snapshot)
          const first = eng.catalogRoutesKey === undefined
          if (first) {
            eng.catalogRoutesKey = routesKey; eng.catalogCliKey = cliKey
            eng.catalogSelectionKey = selectionKey; eng.catalogTokenKey = token
            return
          }
          const contextChanged = eng.catalogRoutesKey !== routesKey || eng.catalogCliKey !== cliKey
          const tokenChanged = eng.catalogTokenKey !== token
          const selectionChanged = eng.catalogSelectionKey !== selectionKey
          eng.catalogRoutesKey = routesKey; eng.catalogCliKey = cliKey
          eng.catalogSelectionKey = selectionKey; eng.catalogTokenKey = token
          if (contextChanged) {
            eng.catalogGen += 1
            eng.refreshAnnouncementCount = undefined; eng.pendingRefreshAnnouncement = undefined
            eng.fetchFailure = undefined
            const staleModelError = session.controller.getState().errors?.models
            if (staleModelError !== undefined && staleModelError.code !== 'models-context-changed') {
              try { session.controller.clearFieldError('models') } catch {}
            }
            eng.knownIds = []
            invalidateEvidence(false)
            eng.catalogPending = false
            eng.catalogStatus = 'idle'
            eng.catalogError = false
            if (!eng.pendingRecovery) { eng.lastOutcome = undefined; eng.recoveryNotice = false }
            if (routesKey !== '') loadCatalog()
            return
          }
          if (tokenChanged) {
            // Another tab refreshed (or an external writer changed the token):
            // complete evidence belongs to the previous generation and must
            // not authorize normalization. Re-confirm the current selection
            // quietly once the foreign transaction is no longer pending.
            eng.catalogGen += 1
            eng.refreshAnnouncementCount = undefined; eng.pendingRefreshAnnouncement = undefined
            eng.fetchFailure = undefined
            const staleModelError = session.controller.getState().errors?.models
            if (staleModelError !== undefined && staleModelError.code !== 'models-context-changed') {
              try { session.controller.clearFieldError('models') } catch {}
            }
            invalidateEvidence()
            if (routesKey !== '') loadCatalog()
            else { eng.catalogPending = false; eng.catalogStatus = 'idle'; eng.catalogError = false }
            return
          }
          if (selectionChanged && routesKey !== '') {
            eng.refreshAnnouncementCount = undefined
            if (!eng.pendingRecovery && !eng.recoveryNotice) eng.lastOutcome = undefined
            // Ordinary model switches never change what the CLI offers. Keep
            // complete evidence and the inventory stable; do not reload or
            // flash a loading state. Only genuinely missing evidence forces a
            // silent read: external [] without complete proof, or unknown ids.
            const selected = uniqueIds(snapshot.value.models)
            const known = new Set([...eng.knownIds, ...eng.confirmedIds])
            const evidenceFresh = eng.evidenceValid === true && eng.confirmedContextKey === contextKeyOf(snapshot) && eng.confirmedToken === token && eng.confirmedIds.length > 0
            const needFull = selected.length === 0 && !(eng.confirmedFull === true && evidenceFresh)
            const unknownEnabled = selected.some(id => !known.has(id))
            const needPartial = selected.length > 0 && (!evidenceFresh || unknownEnabled)
            // Supersede a stale in-flight filtered read when the selection
            // really needs different evidence; ordinary switches never reach
            // this branch because their evidence/inventory is already valid.
            if (needFull || needPartial) loadCatalog()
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
            const latestState = session.controller.getState()
            if (latestState.optimistic.models !== undefined || latestState.pending.models === true || latestState.errors?.models !== undefined) {
              eng.refreshAnnouncementCount = undefined
            }
            const modelError = latestState.errors?.models
            if (modelError !== undefined) {
              const sig = String(modelError.code ?? '') + ':' + String(modelError.detail ?? '')
              if (sig !== eng.lastModelErrorSig) eng.fetchFailure = undefined
              eng.lastModelErrorSig = sig
            } else {
              eng.lastModelErrorSig = undefined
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
          const ownRefresh = options?.ownRefresh === true
          if (ownRefresh) {
            eng.fetchFailure = outcome.selection === 'not-applied'
              ? (outcome.failure === 'lock' ? 'lock' : outcome.failure === 'storage' ? 'storage' : 'not-applied')
              : undefined
          }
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
            // A resolved restore exempts its own selection transition from the
            // "external selection" path. Evidence is reusable only for the exact
            // context and refresh-token generation that produced it.
            const snap = eng.controller?.getState().snapshot
            if (snap !== undefined) {
              const snapToken = snap.value.refreshToken
              const evidenceMatchesSnap = eng.evidenceValid === true && eng.confirmedIds.length > 0
                && eng.confirmedContextKey === contextKeyOf(snap) && eng.confirmedToken === snapToken
              if (outcome.catalogue === 'failed') {
                invalidateEvidence()
                eng.catalogSelectionKey = selectionKeyOf(snap)
                if (ownRefresh) eng.catalogTokenKey = snapToken
                eng.catalogPending = false
                eng.catalogStatus = 'failed'
                eng.catalogError = true
              } else if (evidenceMatchesSnap) {
                eng.catalogSelectionKey = selectionKeyOf(snap)
                eng.catalogPending = false
                eng.catalogStatus = 'ready'
                eng.catalogError = false
                if (ownRefresh) eng.catalogTokenKey = snapToken
              } else {
                // The selection was restored without obtaining evidence for this
                // snapshot/token (for example a lost ACK resolved by describe,
                // catalogue 'not-read'). Drop stale evidence but keep inventory
                // and selection; do NOT record the new token/selection baseline,
                // so syncCatalogContext triggers one silent confirmation before
                // model switches become editable again.
                invalidateEvidence()
              }
            }
          }
          if (ownRefresh) {
            const snap = eng.controller?.getState().snapshot
            const canAnnounce = resolved && outcome.catalogue === 'read' && eng.pendingRefreshAnnouncement !== undefined
              && snap !== undefined && eng.evidenceValid === true && eng.confirmedFull === true
              && eng.confirmedContextKey === contextKeyOf(snap) && eng.confirmedToken === snap.value.refreshToken
            eng.refreshAnnouncementCount = canAnnounce ? eng.pendingRefreshAnnouncement : undefined
            eng.pendingRefreshAnnouncement = undefined
          } else {
            eng.pendingRefreshAnnouncement = undefined
            eng.refreshAnnouncementCount = undefined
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
              eng.catalogTokenKey = initialSnap.value.refreshToken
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
            ns: ROW_ID, onChange: onStateChange,
            getCatalogInfo: () => {
              const current = eng.controller?.getState().snapshot
              const context = current === undefined ? undefined : contextKeyOf(current)
              const ids = eng.evidenceValid === true ? uniqueIds(eng.confirmedIds) : []
              const full = eng.evidenceValid === true && eng.confirmedFull === true && context !== undefined
                && eng.confirmedContextKey === context && eng.confirmedToken === current?.value?.refreshToken && ids.length > 0
              return { ids, full, generation: eng.catalogGen, ...(context === undefined ? {} : { contextKey: context }) }
            },
            validateModels: (snapshot, target, baseline, proof) => {
              if (eng.pendingRecovery || eng.foreignLift) return false
              const lift = markerForLift(snapshot)
              if (lift.kind !== 'none') return false
              const coordinator = eng.session?.coordinator
              if (publicIdsOf(snapshot).length === 0) return false
              const context = contextKeyOf(snapshot)
              const token = snapshot.value.refreshToken
              const evidenceIds = uniqueIds(eng.confirmedIds)
              const evidenceFresh = eng.evidenceValid === true && evidenceIds.length > 0 && eng.confirmedContextKey === context && eng.confirmedToken === token
              const targetIds = uniqueIds(target)
              if (targetIds.length !== target.length || targetIds.length === 0 && target.length !== 0) return 'models-context-changed'
              const baselineIds = Array.isArray(baseline) ? uniqueIds(baseline) : []
              if (Array.isArray(baseline) && baselineIds.length !== baseline.length) return 'models-context-changed'
              if (targetIds.length === 0) {
                // Per-model normalization must carry an enable proof:
                // baseline ∪ {id} equals the complete catalogue for this exact
                // context, token generation and catalog generation. A bare []
                // intent is never accepted on the production path.
                if (proof === undefined) return 'models-context-changed'
                if (proof.action !== 'enable' || typeof proof.id !== 'string' || proof.id.length === 0 || !Array.isArray(proof.baseline)) return 'models-context-changed'
                if (eng.confirmedFull !== true || !evidenceFresh) return 'models-context-changed'
                if (proof.contextKey !== context || proof.generation !== eng.catalogGen) return 'models-context-changed'
                const rawBase = proof.baseline.filter(id => typeof id === 'string' && id.length > 0)
                const base = uniqueIds(rawBase)
                if (rawBase.length !== proof.baseline.length || base.length !== rawBase.length) return 'models-context-changed'
                if (base.includes(proof.id) || !evidenceIds.includes(proof.id)) return 'models-context-changed'
                if (base.length + 1 !== evidenceIds.length || !base.every(id => evidenceIds.includes(id))) return 'models-context-changed'
                const snapshotModels = Array.isArray(snapshot.value.models) ? snapshot.value.models : []
                const snapIds = uniqueIds(snapshotModels)
                if (snapIds.length !== snapshotModels.length || !sameIdSet(snapIds, base)) return 'models-context-changed'
                return coordinator?.ensureExplicitAllSafe?.(snapshot.value.refreshToken) === true ? true : 'marker-cleanup-pending'
              }
              if (coordinator?.hasPendingInvalidation?.() === true && coordinator.retryPendingInvalidation?.() !== true) return 'marker-cleanup-pending'
              if (!evidenceFresh) return 'models-context-changed'
              if (proof !== undefined) {
                // [] → explicit (turning one model off) is only valid while the
                // target is exactly the complete catalogue minus that id for the
                // same context/token/catalog generation. A stale retry must not
                // silently disable a model the user has never seen.
                if (proof.action !== 'disable' || typeof proof.id !== 'string' || proof.id.length === 0 || !Array.isArray(proof.baseline) || proof.baseline.length !== 0) return 'models-context-changed'
                if (eng.confirmedFull !== true || proof.contextKey !== context || proof.generation !== eng.catalogGen) return 'models-context-changed'
                const snapshotModels = Array.isArray(snapshot.value.models) ? snapshot.value.models : []
                if (snapshotModels.length !== 0) return 'models-context-changed'
                if (!evidenceIds.includes(proof.id) || evidenceIds.length < 2) return 'models-context-changed'
                const expected = evidenceIds.filter(id => id !== proof.id)
                if (!sameIdSet(targetIds, expected)) return 'models-context-changed'
                return true
              }
              const snapshotModels = Array.isArray(snapshot.value.models) ? snapshot.value.models : []
              const snapIds = uniqueIds(snapshotModels)
              if (snapIds.length !== snapshotModels.length) return 'models-context-changed'
              if (baselineIds.length === 0) return 'models-context-changed'
              if (!sameIdSet(snapIds, baselineIds)) return 'models-context-changed'
              if (!targetIds.some(id => evidenceIds.includes(id))) return 'models-context-changed'
              const inventory = uniqueIds(eng.knownIds)
              const added = targetIds.filter(id => !baselineIds.includes(id))
              if (!added.every(id => evidenceIds.includes(id) || inventory.includes(id))) return 'models-context-changed'
              return true
            },
          })
          const coordinator = new runtime.coordinator.SettingsRefreshCoordinator(
            controller, storage, makeCatalog(),
            {
              ns: ROW_ID, lock, requireLock: true,
              canRefresh: snapshot => publicIdsOf(snapshot ?? controller.getState().snapshot).length > 0,
              onCatalog: async (ids, meta) => {
                if (!alive || !session.active || session !== eng.session) return
                const current = controller.getState().snapshot
                if (current === undefined) return
                const refreshContext = eng.refreshContextKey ?? contextKeyOf(current)
                const expectedToken = meta?.token ?? current.value.refreshToken
                let baselineRevision = typeof meta?.revision === 'number' ? meta.revision : undefined
                let candidateIds = uniqueIds(ids)
                const validIds = raw => Array.isArray(raw) && raw.every(id => typeof id === 'string' && id.length > 0 && id.trim() === id) && new Set(raw).size === raw.length
                const failUnverified = () => {
                  eng.catalogGen += 1
                  eng.pendingRefreshAnnouncement = undefined
                  invalidateEvidence()
                  eng.catalogError = true
                  eng.catalogStatus = 'failed'
                  eng.catalogPending = false
                  forceView()
                  // Report a failed catalogue to the coordinator so a later
                  // describe failure cannot be reported as a successful fetch;
                  // the coordinator still restores the lifted selection.
                  throw new Error('catalogue-unverified')
                }
                let fresh = await freshHostSnapshot()
                if (!alive || !session.active || session !== eng.session) return
                for (let attempt = 0; attempt < 2; attempt += 1) {
                  if (fresh === undefined) failUnverified()
                  const freshContext = contextKeyOf(fresh)
                  const freshToken = fresh?.value?.refreshToken
                  const freshModels = Array.isArray(fresh?.value?.models) ? fresh.value.models : undefined
                  if (freshContext !== refreshContext || freshToken !== expectedToken || freshModels === undefined) failUnverified()
                  const stored = uniqueIds([
                    ...(Array.isArray(eng.heldModels) ? eng.heldModels : []),
                    ...uniqueIds(current.value.models),
                    ...uniqueIds(freshModels),
                  ])
                  if (freshModels.length !== 0) {
                    // A concurrent external explicit write filtered the public
                    // catalogue: partial evidence only, never a complete grant.
                    eng.catalogGen += 1
                    eng.pendingRefreshAnnouncement = undefined
                    commitPartialCandidate(candidateIds, refreshContext, expectedToken, stored, selectionKeyOf(fresh))
                    try { controller.clearFieldError('models') } catch {}
                    eng.catalogPending = false
                    forceView()
                    return
                  }
                  const expectedRevision = typeof baselineRevision === 'number' ? baselineRevision : fresh.revision
                  if (fresh.revision === expectedRevision) {
                    eng.catalogGen += 1
                    eng.pendingRefreshAnnouncement = candidateIds.length
                    commitFullInventory(candidateIds, refreshContext, expectedToken, stored, selectionKeyOf(fresh))
                    try { controller.clearFieldError('models') } catch {}
                    eng.catalogPending = false
                    forceView()
                    return
                  }
                  if (attempt === 0) {
                    // Revision changed while the final snapshot is still []:
                    // an external [A,B] → [] ABA may have filtered this result
                    // even though the token and final selection look identical.
                    // Retry the actual probe once from the fresh revision before
                    // deciding; a Profile write during the read then only costs
                    // this bounded re-read.
                    baselineRevision = fresh.revision
                    let reread
                    try { reread = await makeCatalog().read() } catch { reread = undefined }
                    if (!alive || !session.active || session !== eng.session) return
                    if (reread?.ok !== true || !validIds(reread.models)) failUnverified()
                    candidateIds = uniqueIds(reread.models)
                    fresh = await freshHostSnapshot()
                    if (!alive || !session.active || session !== eng.session) return
                    continue
                  }
                  // Still unstable after the bounded retry: refuse the grant.
                  failUnverified()
                }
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
          eng.catalogRoutesKey = undefined; eng.catalogCliKey = undefined; eng.catalogSelectionKey = undefined; eng.catalogTokenKey = undefined
          eng.heldModels = undefined; eng.lastOutcome = undefined; eng.recoveryNotice = false
          eng.pendingRecovery = false; eng.refreshInFlight = false; eng.recoveryCheckInFlight = false; eng.foreignLift = false; eng.lastStableModels = []
          eng.confirmedFull = false; eng.confirmedContextKey = undefined; eng.confirmedToken = undefined; eng.confirmedSelectionKey = undefined; eng.catalogPending = false; eng.catalogStatus = 'idle'
          eng.refreshConnGen = undefined; eng.refreshContextKey = undefined
          eng.fetchFailure = undefined; eng.refreshAnnouncementCount = undefined; eng.pendingRefreshAnnouncement = undefined; eng.lastModelErrorSig = undefined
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
          if (!eng.lock || !eng.storageOk || current.refreshing || eng.refreshInFlight || eng.recoveryCheckInFlight || eng.catalogPending === true || !current.snapshot?.writable || publicIdsOf(current.snapshot).length === 0) return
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
            applyOutcome(outcome, { ownRefresh: true })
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
      // Refresh/pending recovery shows the protected (held) selection; a stale
      // optimistic value must never paint over it. Otherwise optimistic > snapshot.
      const modelIds = (state.refreshing || engine.pendingRecovery) && engine.heldModels !== undefined
        ? engine.heldModels
        : (Array.isArray(state.optimistic.models) ? state.optimistic.models : snapshotModels)
      const unrestricted = modelIds.length === 0
      // Stable inventory rows (never re-ordered or removed by ordinary toggles).
      const rowIds = [...new Set([...engine.knownIds, ...modelIds])]
      const isOn = id => unrestricted ? engine.confirmedIds.includes(id) : modelIds.includes(id)
      const catalogFailed = engine.catalogStatus === 'failed'
      const refreshUnavailable = !engine.lock || !engine.storageOk || !writable || !hasPublicRoute
      const modelsBusy = state.refreshing || engine.refreshInFlight || engine.recoveryCheckInFlight || engine.catalogPending === true
      const fullEvidence = engine.evidenceValid === true && engine.confirmedFull === true
      const modelsLocked = !writable || modelsBusy || engine.pendingRecovery || !hasPublicRoute || catalogFailed
        || engine.evidenceValid !== true || (unrestricted && !fullEvidence)
      const profileOn = state.optimistic.profile !== undefined ? Boolean(state.optimistic.profile) : Boolean(snapshot.value.injectThirdPartyProfile)
      const cli = state.cliDraft !== undefined ? state.cliDraft : (snapshot.value.codexBin ?? '')
      const row = { alignItems: 'center', padding: '13px 0', borderBottom: `${T.hairline} solid ${T.border}` }
      const desc = { color: T.secondary, fontSize: 12, lineHeight: '18px', marginTop: 3 }
      const sw = (checked, label, action, key, locked, describedBy, softDisabled = false, title) => {
        const inactive = Boolean(locked) || Boolean(softDisabled)
        return h('button', {
          key, type: 'button', role: 'switch', 'aria-checked': checked, 'aria-label': label,
          ...(describedBy === undefined ? {} : { 'aria-describedby': describedBy }),
          ...(softDisabled ? { 'aria-disabled': 'true' } : {}),
          ...(title === undefined ? {} : { title }),
          className: 'dsh-cx023-control dsh-cx023-switch',
          disabled: Boolean(locked), onClick: () => { if (locked || softDisabled) return; action() },
          style: { width: 36, height: 21, boxSizing: 'border-box', borderRadius: 999, border: `${T.hairline} solid ${checked ? 'transparent' : 'var(--dsw-alias-border-l4, ' + T.border + ')'}`, padding: 0, cursor: inactive ? 'not-allowed' : 'pointer', opacity: inactive ? 0.45 : 1, background: checked ? 'var(--dsw-alias-state-business-primary)' : 'var(--dsw-alias-border-l3, rgba(127,127,127,0.35))', position: 'relative' },
        }, h('span', { style: { position: 'absolute', width: 17, height: 17, borderRadius: '50%', top: 1, left: checked ? 16 : 1, background: checked ? 'var(--dsw-alias-label-on-color, currentColor)' : 'var(--dsw-alias-switch-thumb, currentColor)' } }))
      }
      const section = (title, children, meta, action, titleId) => h('section', { style: { marginTop: 22 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 } },
          h('h2', { id: titleId, style: { margin: 0, fontSize: 13, fontWeight: 600 } }, title),
          meta ? h('span', { style: { fontSize: 12, color: T.tertiary } }, meta) : null,
          action ? h('span', { style: { marginLeft: 'auto' } }, action) : null),
        children)
      const errorBox = field => {
        const error = state.errors[field]
        if (error === undefined) return null
        const canRetry = state.retry[field] !== undefined && writable && field !== 'models'
        return h('div', { 'data-field-error': field, style: { marginTop: 6, color: T.error, fontSize: 12, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
          h('span', null, v023ErrorText(t, error)),
          canRetry ? h('button', { type: 'button', className: 'dsh-cx023-control dsh-cx023-button', onClick: () => controller.retry(field) }, t('retry')) : null)
      }
      const pending = field => state.pending[field] ? h('span', { style: { marginLeft: 8, fontSize: 11, color: T.tertiary } }, t('pendingWrite')) : null
      const fieldLabel = field => t(field === 'profile' ? 'fieldProfile' : field === 'models' ? 'fieldModels' : 'fieldCli')
      const errorSummary = Object.entries(state.errors).map(([field, error]) => `${fieldLabel(field)}: ${field === 'models' ? modelErrorText(t, error) : v023ErrorText(t, error)}`).join(' · ')
      const srOnly = { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 }
      const refreshTitle = !engine.lock ? t('refreshUnsupported') : !engine.storageOk ? t('refreshStorageUnavailable') : undefined
      const commitCli = () => { if (writable) controller.commitCli() }
      const collapsible = rowIds.length > 12
      const shownIds = collapsible && !engine.modelsExpanded ? rowIds.slice(0, 8) : rowIds
      const listId = listIdRef.current
      const refreshButton = h('button', {
        type: 'button', className: 'dsh-cx023-control dsh-cx023-button', 'data-dsh-cx-refresh': true,
        disabled: refreshUnavailable ? true : undefined,
        'aria-busy': modelsBusy ? 'true' : undefined,
        'aria-disabled': modelsBusy && !refreshUnavailable ? 'true' : undefined,
        ...(refreshTitle === undefined ? {} : { title: refreshTitle }),
        onClick: () => { if (refreshUnavailable || modelsBusy) return; engine.runRefresh() },
      }, modelsBusy ? t('fetching') : t('fetchModels'))
      const modelFieldError = state.errors.models
      const modelsErrorView = (() => {
        if (engine.pendingRecovery && !modelsBusy) return { text: t('modelsRecoverPending'), error: true, kind: 'recovery' }
        if (!hasPublicRoute) return null
        if (engine.fetchFailure !== undefined && !modelsBusy) {
          const key = engine.fetchFailure === 'lock' ? 'modelsFetchLockFailed' : engine.fetchFailure === 'storage' ? 'modelsFetchStorageFailed' : 'modelsFetchNotApplied'
          return { text: t(key), error: true, kind: 'fetch' }
        }
        if (catalogFailed && !modelsBusy) return { text: t('modelsFetchFailed'), error: true, kind: 'fetch' }
        if (modelFieldError !== undefined) return { text: modelErrorText(t, modelFieldError), error: true, kind: 'write' }
        return null
      })()
      const routeNote = entries.length === 0 ? t('modelsNoRoutes') : !hasPublicRoute ? t('modelsDelegatedOnly') : undefined
      const refreshBlockedNote = !writable ? undefined : !engine.lock ? t('refreshUnsupported') : !engine.storageOk ? t('refreshStorageUnavailable') : undefined
      const needFetch = hasPublicRoute && !refreshUnavailable && unrestricted && !fullEvidence && !modelsBusy && catalogFailed !== true
      const readonlyHelp = unrestricted ? t('modelsHelpAuto') : t('modelsHelpDisabled')
      const normalNote = routeNote ?? refreshBlockedNote ?? (needFetch ? t('modelsNeedFetch') : writable ? (unrestricted ? t('modelsHelpAuto') : fullEvidence ? t('modelsHelpDisabled') : t('modelsHelpPartial')) : readonlyHelp)
      const noteText = modelsErrorView === null ? normalNote : modelsErrorView.text
      const retryTarget = state.retry.models
      const retryNeedsFull = Array.isArray(retryTarget) && retryTarget.length === 0
      const modelsRetryExecutable = writable && hasPublicRoute && !modelsBusy && !engine.pendingRecovery && engine.catalogStatus !== 'failed'
        && engine.evidenceValid === true && (!retryNeedsFull || fullEvidence)
      const canRetryModels = modelsErrorView?.kind === 'write' && modelFieldError !== undefined && retryTarget !== undefined && modelsRetryExecutable
      const politeStatus = !modelsBusy && !engine.pendingRecovery && engine.refreshAnnouncementCount !== undefined
        ? t('modelsUpdated').replace('{n}', String(engine.refreshAnnouncementCount))
        : ''
      // Merge the current visible model error with other field errors, de-duplicated.
      const alertParts = Object.entries(state.errors).flatMap(([field, error]) => {
        if (field === 'models') {
          if (modelsErrorView !== null) return []
          if (!hasPublicRoute && error.code !== 'models-context-changed') return []
          return [`${fieldLabel(field)}: ${modelErrorText(t, error)}`]
        }
        return [`${fieldLabel(field)}: ${v023ErrorText(t, error)}`]
      })
      if (modelsErrorView !== null) alertParts.push(`${fieldLabel('models')}: ${modelsErrorView.text}`)
      const alertText = [...new Set(alertParts.filter(Boolean))].join(' · ')
      const lastProtected = id => {
        if (!isOn(id) || modelsLocked) return false
        if (unrestricted) return fullEvidence && engine.confirmedIds.length <= 1 && engine.confirmedIds.includes(id)
        const next = modelIds.filter(item => item !== id)
        return next.length === 0 || !next.some(item => engine.confirmedIds.includes(item))
      }
      return frame([
        h('p', { style: { ...desc, marginTop: 6 } }, t('intro')),
        !writable ? h('div', { role: 'status', style: { marginTop: 12, padding: '9px 11px', border: `${T.hairline} solid ${T.border}`, borderRadius: T.radiusSm } }, t('readOnly')) : null,
        h('div', { role: 'alert', 'aria-live': 'assertive', 'aria-atomic': 'true', 'data-dsh-cx-alert': true, style: srOnly }, alertText),
        h('div', { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true', 'data-dsh-cx-status': true, style: srOnly }, politeStatus),
        section(t('routeConfig'), h('div', null,
          entries.length === 0 ? h('p', { style: desc }, t('routesEmpty')) : entries.map(([id, route]) => h('div', { key: id, className: 'dsh-cx023-row', style: row },
            h('div', { style: { minWidth: 0 } }, h('div', { style: { fontSize: 14, fontWeight: 550 } }, h('span', { style: { marginRight: 8 } }, route?.displayName ?? id), h('code', { style: { fontSize: 11.5, color: T.tertiary, fontFamily: T.code } }, id)),
              h('div', { style: desc }, t(id === 'codex-cli-work' ? 'routeWorkHelp' : id === 'codex-cli-agent' ? 'routeAgentHelp' : 'routeCustomHelp'))),
            h('span', { style: { fontSize: 11, color: T.tertiary } }, t('configured')))))),
        section(t('models'), h('div', { role: 'group', 'aria-labelledby': modelsTitleId, 'aria-describedby': modelsHelpId, 'data-dsh-cx-models': true },
          h('div', { id: modelsHelpId, className: 'dsh-cx023-models-note', 'data-dsh-cx-note': modelsErrorView === null ? 'help' : 'error', style: { color: modelsErrorView === null ? T.secondary : T.error } },
            h('span', null, noteText),
            canRetryModels ? h('button', { type: 'button', className: 'dsh-cx023-link', onClick: () => controller.retry('models') }, t('retry')) : null),
          rowIds.length > 0 ? h('div', { id: listId }, shownIds.map(id => {
            const checked = isOn(id)
            const unavailableHistorical = unrestricted && !checked && fullEvidence && !engine.confirmedIds.includes(id)
            const soft = unavailableHistorical ? true : lastProtected(id)
            const softReason = unavailableHistorical ? unavailableId : soft ? keepOneId : undefined
            const softTitle = unavailableHistorical ? t('modelUnavailable') : soft ? t('modelKeepOne') : undefined
            return h('div', { key: id, className: 'dsh-cx023-row', style: row },
              h('div', { style: { minWidth: 0 } }, h('code', { style: { fontFamily: T.code, fontSize: 13.5 } }, id)),
              h('div', { className: 'dsh-cx023-side' }, sw(checked, `${t('enableModelPrefix')} ${id}`, () => controller.toggleModel(id), id, modelsLocked, softReason, soft, softTitle)))
          })) : null,
          collapsible ? h('div', { style: { padding: '10px 0', borderBottom: `${T.hairline} solid ${T.border}` } },
            h('button', { type: 'button', className: 'dsh-cx023-link', 'aria-expanded': engine.modelsExpanded, 'aria-controls': listId, onClick: () => { engine.modelsExpanded = !engine.modelsExpanded; forceView() } }, engine.modelsExpanded ? t('modelsShowLess') : t('modelsShowAll').replace('{n}', String(rowIds.length)))) : null,
          h('span', { id: keepOneId, style: srOnly }, t('modelKeepOne')),
          h('span', { id: unavailableId, style: srOnly }, t('modelUnavailable'))
        ), undefined, refreshButton, modelsTitleId),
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
