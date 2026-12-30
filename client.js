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
exports.catalogSets = catalogSets;
exports.catalogInfoFromSnapshot = catalogInfoFromSnapshot;
exports.validateCatalogToggleProof = validateCatalogToggleProof;
exports.cliRestoreKind = cliRestoreKind;
function cleanIds(value) {
    if (!Array.isArray(value))
        return undefined;
    const out = [];
    for (const id of value) {
        if (typeof id !== 'string' || id.length === 0 || id.trim() !== id)
            return undefined;
        if (!out.includes(id))
            out.push(id);
    }
    return out;
}
function catalogSets(snapshot, models) {
    let enabled;
    const cleanModels = models === undefined ? [] : cleanIds(models);
    if (cleanModels === undefined)
        enabled = 'invalid';
    else if (cleanModels.length === 0)
        enabled = 'all';
    else
        enabled = cleanModels;
    const rows = snapshot?.visibleRows;
    const rawIds = [];
    let rowsValid = Array.isArray(rows);
    if (Array.isArray(rows)) {
        for (const row of rows) {
            if (typeof row?.id !== 'string' || row.id.length === 0 || row.id.trim() !== row.id) {
                rowsValid = false;
                continue;
            }
            if (!rawIds.includes(row.id))
                rawIds.push(row.id);
        }
    }
    const complete = snapshot?.complete === true && snapshot?.fresh === true && enabled !== 'invalid' && rowsValid;
    const statusUsable = snapshot?.status === 'ready' || snapshot?.status === 'empty' || snapshot?.status === 'all-hidden';
    const usableForConversion = complete && statusUsable && snapshot?.status === 'ready' && snapshot.fresh === true && rawIds.length > 0 && !snapshot?.failure;
    const visibleIds = complete ? rawIds : [];
    let confirmedIds = [];
    if (complete && enabled !== 'invalid') {
        confirmedIds = enabled === 'all' ? [...visibleIds] : visibleIds.filter(id => enabled.includes(id));
    }
    return {
        visibleIds,
        enabled,
        confirmedIds,
        complete,
        usableForConversion,
    };
}
function catalogInfoFromSnapshot(snapshot, contextKey) {
    const sets = catalogSets(snapshot, []);
    let routesKey;
    if (Array.isArray(snapshot?.routes) && snapshot.routes.length > 0) {
        const pairs = [];
        let validRoutes = true;
        for (const route of snapshot.routes) {
            const provider = route?.provider;
            const mode = route?.mode;
            if (typeof provider !== 'string' || provider.length === 0 || provider.trim() !== provider
                || (mode !== 'chat' && mode !== 'agent') || pairs.some(pair => pair[0] === provider)) {
                validRoutes = false;
                break;
            }
            pairs.push([provider, mode]);
        }
        if (validRoutes)
            routesKey = JSON.stringify(pairs.sort((a, b) => a[0].localeCompare(b[0])));
    }
    const instanceId = typeof snapshot?.instanceId === 'string' ? snapshot.instanceId : undefined;
    const sourceEpoch = typeof snapshot?.sourceEpoch === 'number' && Number.isSafeInteger(snapshot.sourceEpoch) ? snapshot.sourceEpoch : undefined;
    const snapshotGeneration = typeof snapshot?.snapshotGeneration === 'number' && Number.isSafeInteger(snapshot.snapshotGeneration) ? snapshot.snapshotGeneration : undefined;
    const effectiveContextKey = contextKey ?? (instanceId !== undefined && sourceEpoch !== undefined && snapshotGeneration !== undefined && routesKey !== undefined
        ? JSON.stringify([instanceId, sourceEpoch, snapshotGeneration, routesKey]) : undefined);
    return {
        ids: [...sets.visibleIds],
        full: sets.usableForConversion === true && routesKey !== undefined && instanceId !== undefined && sourceEpoch !== undefined && snapshotGeneration !== undefined,
        formal: true,
        ...(effectiveContextKey === undefined ? {} : { contextKey: effectiveContextKey }),
        ...(snapshotGeneration === undefined ? {} : { generation: snapshotGeneration }),
        ...(instanceId === undefined ? {} : { instanceId }),
        ...(sourceEpoch === undefined ? {} : { sourceEpoch }),
        ...(snapshotGeneration === undefined ? {} : { snapshotGeneration }),
        ...(routesKey === undefined ? {} : { routesKey }),
        fresh: snapshot?.fresh === true,
        ...(typeof snapshot?.status === 'string' ? { status: snapshot.status } : {}),
    };
}
function proofIdentityMatches(info, proof) {
    if (!info.full)
        return false;
    if (info.formal === true) {
        if (typeof info.instanceId !== 'string' || info.instanceId.length === 0)
            return false;
        if (typeof info.sourceEpoch !== 'number' || !Number.isSafeInteger(info.sourceEpoch) || info.sourceEpoch < 0)
            return false;
        if (typeof info.snapshotGeneration !== 'number' || !Number.isSafeInteger(info.snapshotGeneration) || info.snapshotGeneration < 0)
            return false;
        if (typeof info.routesKey !== 'string' || info.routesKey.length === 0)
            return false;
        if (info.fresh !== true || info.status !== 'ready')
            return false;
        if (proof.instanceId !== info.instanceId || proof.sourceEpoch !== info.sourceEpoch || proof.snapshotGeneration !== info.snapshotGeneration
            || proof.routesKey !== info.routesKey)
            return false;
    }
    else {
        if (info.fresh === false)
            return false;
        if (info.status !== undefined && info.status !== 'ready')
            return false;
        if (info.instanceId !== undefined && proof.instanceId !== info.instanceId)
            return false;
        if (info.sourceEpoch !== undefined && proof.sourceEpoch !== info.sourceEpoch)
            return false;
        if (info.snapshotGeneration !== undefined && proof.snapshotGeneration !== info.snapshotGeneration)
            return false;
        if (info.routesKey !== undefined && proof.routesKey !== info.routesKey)
            return false;
    }
    if (info.ids.length === 0)
        return false;
    if (info.contextKey !== undefined && proof.contextKey !== info.contextKey)
        return false;
    if (info.generation !== undefined && proof.generation !== info.generation)
        return false;
    return true;
}
function validateCatalogToggleProof(info, snapshot, target, baseline, proof) {
    const cleanTarget = cleanIds(target);
    if (cleanTarget === undefined)
        return 'invalid-model-list';
    const snapshotModels = snapshot.value.models === undefined ? [] : cleanIds(snapshot.value.models);
    if (snapshotModels === undefined)
        return 'invalid-model-list';
    const cleanInfo = cleanIds(info.ids);
    if (cleanInfo === undefined)
        return 'invalid-catalog';
    if (cleanTarget.length === 0) {
        if (proof === undefined || proof.action !== 'enable')
            return 'catalogue-required';
        if (!proofIdentityMatches(info, proof))
            return 'models-context-changed';
        const cleanBaseline = cleanIds(proof.baseline);
        if (cleanBaseline === undefined || typeof proof.id !== 'string' || proof.id.length === 0 || cleanBaseline.includes(proof.id))
            return 'models-context-changed';
        if (!info.full || cleanInfo.length === 0 || !cleanInfo.includes(proof.id))
            return 'models-context-changed';
        if (cleanBaseline.length + 1 !== cleanInfo.length || !cleanBaseline.every(id => cleanInfo.includes(id)))
            return 'models-context-changed';
        if (cleanBaseline.length !== proof.baseline.length)
            return 'models-context-changed';
        const argBaseline = cleanIds(baseline);
        if (argBaseline === undefined || JSON.stringify(argBaseline) !== JSON.stringify(cleanBaseline))
            return 'models-context-changed';
        if (JSON.stringify(snapshotModels) !== JSON.stringify(cleanBaseline))
            return 'models-context-changed';
        return true;
    }
    if (proof !== undefined && proof.action === 'disable') {
        if (!proofIdentityMatches(info, proof))
            return 'models-context-changed';
        if (!Array.isArray(proof.baseline) || proof.baseline.length !== 0)
            return 'models-context-changed';
        if (typeof proof.id !== 'string' || proof.id.length === 0 || !cleanInfo.includes(proof.id) || cleanInfo.length < 2)
            return 'models-context-changed';
        const expected = cleanInfo.filter(id => id !== proof.id);
        if (JSON.stringify(cleanTarget) !== JSON.stringify(expected))
            return 'models-context-changed';
        if (snapshotModels.length !== 0)
            return 'models-context-changed';
        const argBaseline = Array.isArray(baseline) ? cleanIds(baseline) : undefined;
        if (argBaseline === undefined || argBaseline.length !== 0)
            return 'models-context-changed';
        return true;
    }
    const argBaselineExplicit = Array.isArray(baseline) ? cleanIds(baseline) : undefined;
    if (argBaselineExplicit === undefined)
        return 'models-context-changed';
    if (argBaselineExplicit.length === 0)
        return 'catalogue-required';
    if (info.formal === true) {
        if (proof === undefined || proof.action !== 'edit')
            return 'models-context-changed';
        if (!proofIdentityMatches(info, proof))
            return 'models-context-changed';
        const proofBaseline = cleanIds(proof.baseline);
        if (proofBaseline === undefined || JSON.stringify(proofBaseline) !== JSON.stringify(argBaselineExplicit))
            return 'models-context-changed';
        if (!info.full || info.fresh !== true || info.status !== 'ready')
            return 'models-context-changed';
        if (typeof info.instanceId !== 'string' || info.instanceId.length === 0)
            return 'models-context-changed';
        if (typeof info.sourceEpoch !== 'number' || !Number.isSafeInteger(info.sourceEpoch) || info.sourceEpoch < 0)
            return 'models-context-changed';
        if (typeof info.snapshotGeneration !== 'number' || !Number.isSafeInteger(info.snapshotGeneration) || info.snapshotGeneration < 0)
            return 'models-context-changed';
        if (typeof info.routesKey !== 'string' || info.routesKey.length === 0)
            return 'models-context-changed';
        if (cleanTarget.length === 0)
            return 'models-context-changed';
        if (!cleanTarget.some(id => cleanInfo.includes(id)))
            return 'no-confirmed-model';
        if (JSON.stringify(snapshotModels) !== JSON.stringify(argBaselineExplicit))
            return 'models-context-changed';
        return true;
    }
    if (cleanTarget.length === 0)
        return 'models-context-changed';
    if (JSON.stringify(snapshotModels) !== JSON.stringify(argBaselineExplicit) && JSON.stringify(snapshotModels) !== JSON.stringify(cleanTarget)) {
        return 'models-context-changed';
    }
    return true;
}
function clone(value) { return structuredClone(value); }
function same(field, left, right) {
    return field === 'cli' ? (left ?? null) === (right ?? null) : JSON.stringify(left) === JSON.stringify(right);
}
function valueOf(snapshot, field) {
    if (field === 'profile')
        return snapshot.value.injectThirdPartyProfile ?? false;
    if (field === 'models')
        return snapshot.value.models === undefined ? [] : clone(snapshot.value.models);
    return snapshot.value.codexBin ?? null;
}
function cliStateKey(snapshot) {
    const effectivePresent = Object.hasOwn(snapshot.value, 'codexBin');
    const encodeOptional = (value) => value === undefined ? { present: false } : { present: true, value };
    return JSON.stringify({
        effective: { present: effectivePresent, value: snapshot.value.codexBin ?? null },
        user: encodeOptional(snapshot.userCodexBin),
        origin: snapshot.cliOrigin ?? null,
        base: encodeOptional(snapshot.baseCodexBin),
    });
}
const EXPLICIT_WRITE_REJECTIONS = new Set(['settings/rejected', 'settings/conflict', 'settings/forbidden', 'settings/missing-namespace', 'settings/invalid-revision']);
const EXPLICIT_CLI_REJECTIONS = new Set(['conflict', ...EXPLICIT_WRITE_REJECTIONS]);
const DEFINITE_WRITE_REJECTIONS = new Set(['settings/forbidden', 'settings/missing-namespace', 'settings/invalid-revision']);
function mapExplicitRejection(code) {
    if (code !== undefined && EXPLICIT_WRITE_REJECTIONS.has(code))
        return code === 'settings/conflict' ? 'conflict' : code;
    return 'uncertain';
}
function cliRestoreKind(snapshot) {
    const effective = valueOf(snapshot, 'cli');
    const origin = snapshot.cliOrigin;
    const base = snapshot.baseCodexBin;
    if (origin === 'unset') {
        if (base === undefined)
            return effective === null ? 'inherited' : 'unknown';
        return effective === base ? 'inherited' : 'unknown';
    }
    if (base !== undefined && effective === base) {
        if (origin === 'explicit' && (snapshot.userCodexBin === undefined || snapshot.userCodexBin === base))
            return 'base-value';
        if (origin === 'unknown' && snapshot.userCodexBin === null && base === null)
            return 'base-value';
    }
    return origin === 'explicit' ? 'explicit' : 'unknown';
}
function targetMatches(snapshot, field, target, writeAttempted = false) {
    if (field !== 'cli')
        return same(field, target, valueOf(snapshot, field));
    const effective = valueOf(snapshot, 'cli');
    const origin = snapshot.cliOrigin;
    if (target === null) {
        if (origin === undefined)
            return effective === null;
        const restore = cliRestoreKind(snapshot);
        return restore === 'inherited' || (writeAttempted && restore === 'base-value');
    }
    if (target === '') {
        if (origin === undefined)
            return effective === '';
        return origin === 'explicit' && snapshot.userCodexBin === '' && effective === '';
    }
    if (effective !== target)
        return false;
    return origin === undefined || (origin === 'explicit' && (snapshot.userCodexBin === undefined || snapshot.userCodexBin === target));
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
    cliDraftPredecessor;
    cliDraftIntent;
    cliEventEvidence;
    cliNeedsReconfirm = false;
    cliDraftInvalidated = false;
    cliDraftCommitted = false;
    confirmedCliRestores = 0;
    authEpoch = 0;
    now;
    constructor(host, options) {
        this.host = host;
        this.options = options;
        this.now = options.now ?? Date.now;
    }
    get epoch() { return this.epochValue; }
    get cliRestoreSerial() { return this.confirmedCliRestores; }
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
        if (old.writable !== snapshot.writable)
            this.authEpoch += 1;
        this.snapshot = snapshot;
        const cliChanged = !same('cli', cliStateKey(old), cliStateKey(snapshot));
        const preserveCliRestore = this.pendingCliRestoreEvidence(snapshot);
        this.invalidateStaleRetries(snapshot);
        if (!snapshot.writable) {
            this.cancelForReadonly();
            this.notify();
            return;
        }
        for (const field of Object.keys(this.errors)) {
            if (field === 'cli' && preserveCliRestore)
                continue;
            if (field === 'cli' && this.cliDraftInvalidated)
                continue;
            if (!same(field, valueOf(old, field), valueOf(snapshot, field)))
                this.clearError(field);
        }
        for (const field of Object.keys(this.optimistic)) {
            const remote = field === 'cli' ? cliStateKey(snapshot) : valueOf(snapshot, field);
            const oldValue = field === 'cli' ? cliStateKey(old) : valueOf(old, field);
            const active = this.activeIntent?.field === field ? this.activeIntent : undefined;
            const target = this.optimistic[field];
            if (same(field, oldValue, remote)) {
            }
            else if (field === 'cli' && preserveCliRestore) {
                if (active !== undefined)
                    this.cliEventEvidence = active;
            }
            else if (field === 'cli' && active !== undefined
                && targetMatches(snapshot, 'cli', active.target, active.attempted === true)) {
                this.cliEventEvidence = active;
                if (!this.cliDraftInvalidated)
                    this.clearError(field);
            }
            else if (field !== 'cli' && active !== undefined && same(field, active.target, remote)) {
                this.clearError(field);
            }
            else if (targetMatches(snapshot, field, target, active !== undefined && active.generation === this.generation[field] && same(field, active.target, target) && active.attempted === true)) {
                this.cancelDependents(field);
                if (!(field === 'cli' && this.cliDraftInvalidated))
                    this.clearError(field);
            }
            else {
                if (field === 'cli') {
                    const cliSourceOnly = same('cli', valueOf(old, 'cli'), valueOf(snapshot, 'cli'));
                    const preservedDraft = cliSourceOnly && this.invalidateIndependentCliDraft(snapshot);
                    if (this.activeIntent?.field === 'cli' && this.activeIntent.status === 'pending')
                        this.activeIntent.status = 'cancelled';
                    for (const queued of this.queue)
                        if (queued.field === 'cli')
                            queued.status = 'cancelled';
                    for (let i = this.queue.length - 1; i >= 0; i -= 1)
                        if (this.queue[i].field === 'cli')
                            this.queue.splice(i, 1);
                    if (!preservedDraft)
                        this.clearCliDraft();
                }
                this.cancelDependents(field);
                this.setError(field, 'external-edit');
            }
        }
        this.clearInvalidatedCliDraftForEffectiveChange(old, snapshot);
        this.invalidateIndependentCliDraft(snapshot);
        const cliEffectiveChanged = !same('cli', valueOf(old, 'cli'), valueOf(snapshot, 'cli'));
        if (this.cliDraftValue !== undefined && !this.pending.cli && cliChanged && (!this.cliDraftInvalidated || cliEffectiveChanged)) {
            this.clearCliDraft();
            this.setError('cli', 'external-edit');
        }
        this.notify();
    }
    pendingCliRestoreEvidence(snapshot) {
        const active = this.activeIntent;
        if (active === undefined || active.field !== 'cli' || active.target !== null || active.attempted !== true)
            return false;
        if (this.generation.cli !== active.generation || this.pending.cli !== true || this.optimistic.cli !== null)
            return false;
        return cliRestoreKind(snapshot) === 'base-value';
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
            if (field === 'cli' && this.cliDraftInvalidated)
                continue;
            const retry = this.retryTargets[field];
            if (retry !== undefined && (field === 'cli' ? !same('cli', retry.baseline, cliStateKey(snapshot)) : !same(field, retry.baseline, valueOf(snapshot, field))))
                this.clearError(field);
        }
    }
    invalidateIndependentCliDraft(snapshot) {
        if (this.cliDraftValue === undefined || this.pending.cli !== true || this.cliDraftCommitted === true)
            return false;
        if (!(this.cliDraftPredecessor === null || this.cliDraftPredecessor === undefined))
            return false;
        if (this.cliBase === undefined || same('cli', cliStateKey(snapshot), this.cliBase))
            return false;
        this.cliDraftInvalidated = true;
        this.cliNeedsReconfirm = true;
        this.setError('cli', 'external-edit');
        return true;
    }
    clearInvalidatedCliDraftForEffectiveChange(previous, snapshot) {
        if (this.cliDraftValue === undefined || !this.cliDraftInvalidated)
            return false;
        if (previous !== undefined && same('cli', valueOf(previous, 'cli'), valueOf(snapshot, 'cli')))
            return false;
        if (this.pending.cli === true) {
            if (this.activeIntent?.field === 'cli' && this.activeIntent.status === 'pending')
                this.activeIntent.status = 'cancelled';
            for (const queued of this.queue)
                if (queued.field === 'cli')
                    queued.status = 'cancelled';
            for (let i = this.queue.length - 1; i >= 0; i -= 1)
                if (this.queue[i].field === 'cli')
                    this.queue.splice(i, 1);
            this.cancelDependents('cli');
        }
        this.clearCliDraft();
        this.setError('cli', 'external-edit');
        return true;
    }
    cancelForReadonly() {
        for (const intent of this.queue)
            if (intent.status === 'pending')
                intent.status = 'cancelled';
        this.queue.length = 0;
        if (this.activeIntent?.status === 'pending')
            this.activeIntent.status = 'cancelled';
        for (const field of Object.keys(this.optimistic))
            this.cancelDependents(field);
        this.clearCliDraft();
    }
    observeSnapshot(snapshot) {
        const previous = this.snapshot;
        if (this.snapshot !== undefined && this.snapshot.writable !== snapshot.writable)
            this.authEpoch += 1;
        this.snapshot = snapshot;
        if (!snapshot.writable) {
            this.cancelForReadonly();
            return false;
        }
        this.clearInvalidatedCliDraftForEffectiveChange(previous, snapshot);
        this.invalidateIndependentCliDraft(snapshot);
        return true;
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
        const state = this.modelToggleState(id);
        if (state === undefined)
            return;
        this.applyModelToggle(id, !state.on, state);
    }
    setModelEnabled(id, enabled) {
        if (this.disposed || this.status !== 'ready' || !this.snapshot?.writable)
            return;
        if (typeof id !== 'string' || id.length === 0)
            return;
        const state = this.modelToggleState(id);
        if (state === undefined)
            return;
        const target = Boolean(enabled);
        if (state.on === target)
            return;
        this.applyModelToggle(id, target, state);
    }
    modelToggleState(id) {
        const effective = this.effective('models');
        if (effective !== undefined && (!Array.isArray(effective) || effective.some(item => typeof item !== 'string' || item.length === 0 || item.trim() !== item))) {
            this.setError('models', 'invalid-model-list');
            this.notify();
            return undefined;
        }
        const raw = Array.isArray(effective) ? effective : [];
        const explicit = [...new Set(raw)];
        const info = this.catalogInfo();
        const ids = [...new Set(info.ids)];
        const unrestricted = explicit.length === 0;
        const on = unrestricted || explicit.includes(id);
        return { explicit, info, ids, unrestricted, on };
    }
    applyModelToggle(id, enable, state) {
        const { explicit, info, ids, unrestricted } = state;
        if (!enable) {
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
                    ...(info.instanceId === undefined ? {} : { instanceId: info.instanceId }),
                    ...(info.sourceEpoch === undefined ? {} : { sourceEpoch: info.sourceEpoch }),
                    ...(info.snapshotGeneration === undefined ? {} : { snapshotGeneration: info.snapshotGeneration }),
                    ...(info.routesKey === undefined ? {} : { routesKey: info.routesKey }),
                };
                this.enqueue('models', ids.filter(item => item !== id), undefined, proof);
                return;
            }
            const next = explicit.filter(item => item !== id);
            const confirmed = next.filter(item => ids.includes(item));
            if (next.length === 0 || confirmed.length === 0) {
                const hadConfirmed = explicit.some(item => ids.includes(item));
                this.setError('models', hadConfirmed ? 'last-model' : 'enable-confirmed-first');
                this.notify();
                return;
            }
            this.enqueue('models', next, undefined, this.editProof(info, explicit));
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
                ...(info.instanceId === undefined ? {} : { instanceId: info.instanceId }),
                ...(info.sourceEpoch === undefined ? {} : { sourceEpoch: info.sourceEpoch }),
                ...(info.snapshotGeneration === undefined ? {} : { snapshotGeneration: info.snapshotGeneration }),
                ...(info.routesKey === undefined ? {} : { routesKey: info.routesKey }),
            };
            this.enqueue('models', [], undefined, proof);
        }
        else {
            this.enqueue('models', next, undefined, this.editProof(info, explicit));
        }
    }
    editProof(info, baseline) {
        if (info.formal !== true)
            return undefined;
        return {
            action: 'edit', baseline: [...baseline],
            ...(info.contextKey === undefined ? {} : { contextKey: info.contextKey }),
            ...(info.generation === undefined ? {} : { generation: info.generation }),
            ...(info.instanceId === undefined ? {} : { instanceId: info.instanceId }),
            ...(info.sourceEpoch === undefined ? {} : { sourceEpoch: info.sourceEpoch }),
            ...(info.snapshotGeneration === undefined ? {} : { snapshotGeneration: info.snapshotGeneration }),
            ...(info.routesKey === undefined ? {} : { routesKey: info.routesKey }),
        };
    }
    editCli(text) {
        if (this.disposed || this.status !== 'ready' || !this.snapshot?.writable)
            return;
        if (this.cliDraftValue === undefined) {
            this.cliBase = this.snapshot === undefined ? undefined : cliStateKey(this.snapshot);
            this.cliDraftPredecessor = this.newCliDraftPredecessor();
            this.cliDraftCommitted = false;
            this.cliNeedsReconfirm = false;
            this.cliDraftInvalidated = false;
            this.cliDraftIntent = undefined;
        }
        else if (this.cliDraftValue !== text && this.cliDraftCommitted) {
            this.cliBase = this.snapshot === undefined ? undefined : cliStateKey(this.snapshot);
            this.cliDraftPredecessor = this.newCliDraftPredecessor();
            this.cliDraftCommitted = false;
            this.cliNeedsReconfirm = false;
            this.cliDraftInvalidated = false;
            this.cliDraftIntent = undefined;
        }
        else if (this.cliDraftValue !== text && (this.cliNeedsReconfirm || this.cliDraftInvalidated)) {
            this.cliBase = this.snapshot === undefined ? undefined : cliStateKey(this.snapshot);
            this.cliDraftPredecessor = this.newCliDraftPredecessor();
            this.cliDraftCommitted = false;
            this.cliDraftIntent = undefined;
            this.cliNeedsReconfirm = false;
            this.cliDraftInvalidated = false;
        }
        this.cliDraftValue = text;
        this.notify();
    }
    commitCli(explicit = true) {
        if (this.cliDraftValue === undefined || this.snapshot === undefined)
            return;
        if (this.cliDraftInvalidated || (this.cliNeedsReconfirm && !explicit))
            return;
        const target = this.cliDraftValue.trim();
        if (this.pending.cli !== true && this.cliBase !== undefined && !same('cli', cliStateKey(this.snapshot), this.cliBase)
            && !targetMatches(this.snapshot, 'cli', target)) {
            this.clearCliDraft();
            this.setError('cli', 'external-edit');
            this.notify();
            return;
        }
        if (targetMatches(this.snapshot, 'cli', target) && !this.pending.cli) {
            this.clearCliDraft();
            this.clearError('cli');
            this.notify();
            return;
        }
        this.enqueue('cli', target);
    }
    cancelCliDraft() {
        if (this.disposed || this.status !== 'ready' || this.cliDraftValue === undefined)
            return;
        this.clearCliDraft();
        if (this.errors.cli?.code === 'external-edit')
            this.clearError('cli');
        this.notify();
    }
    restoreCliInherited() {
        if (this.disposed || this.status !== 'ready' || !this.snapshot?.writable)
            return;
        this.clearCliDraft();
        this.enqueue('cli', null);
    }
    retry(field) {
        const record = this.retryTargets[field];
        if (record === undefined || !this.snapshot?.writable || (field === 'cli' ? !same('cli', record.baseline, cliStateKey(this.snapshot)) : !same(field, record.baseline, valueOf(this.snapshot, field))))
            return;
        if (field === 'cli' && this.cliDraftValue !== undefined) {
            if (record.target === null)
                return;
            const draftTarget = this.cliDraftValue.trim();
            if (!same('cli', record.target, draftTarget))
                return;
        }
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
                    this.observeSnapshot(reply.value);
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
                                this.observeSnapshot(reply.value);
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
        if (field === 'cli' && this.pending.cli !== true && this.cliBase !== undefined && !same('cli', cliStateKey(this.snapshot), this.cliBase)
            && !targetMatches(this.snapshot, 'cli', target)) {
            this.clearCliDraft();
            this.setError('cli', 'external-edit');
            this.notify();
            return;
        }
        let predecessor;
        if (field === 'cli') {
            if (this.cliDraftValue !== undefined && this.cliDraftPredecessor !== undefined) {
                predecessor = this.cliDraftPredecessor === null ? undefined : this.cliDraftPredecessor;
            }
            else {
                predecessor = this.latestPendingCliIntent();
            }
        }
        const baseGeneration = this.generation[field] ?? 0;
        const baseline = baselineOverride === undefined ? (field === 'cli' ? cliStateKey(this.snapshot) : this.effective(field)) : clone(baselineOverride);
        this.generation[field] = baseGeneration + 1;
        const generation = this.generation[field];
        this.optimistic[field] = clone(target);
        this.pending[field] = true;
        this.clearError(field);
        const savedProof = proof === undefined ? undefined : clone(proof);
        if (field === 'cli')
            this.cliEventEvidence = undefined;
        if (field === 'cli' && this.cliDraftValue !== undefined)
            this.cliDraftCommitted = true;
        const intent = { field, sequence: ++this.nextSequence, generation, baseGeneration, target: clone(target), baseline: clone(baseline), status: 'pending', ...(predecessor === undefined ? {} : { predecessor }), ...(savedProof === undefined ? {} : { proof: savedProof }) };
        if (field === 'cli' && this.cliDraftValue !== undefined)
            this.cliDraftIntent = intent;
        this.queue.push(intent);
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
        if (intent.field === 'cli' && intent.predecessor !== undefined && intent.predecessor.status !== 'confirmed')
            return false;
        return this.pendingExclusives === 0 || this.exclusiveBarrier === undefined || intent.sequence <= this.exclusiveBarrier;
    }
    async flush(intent) {
        const { field, generation, target } = intent;
        const epoch = this.epochValue;
        const authEpoch = this.authEpoch;
        this.activeIntent = intent;
        try {
            if (field !== 'cli' && this.failedUpTo[field] !== undefined && intent.baseGeneration <= this.failedUpTo[field])
                return;
            let reply;
            try {
                reply = await this.host.describe();
            }
            catch {
                reply = { ok: false };
            }
            if (this.disposed || this.epochValue !== epoch || authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending'))
                return;
            if (!reply.ok || !this.admit(reply.value)) {
                this.reject(field, intent, 'describe-failed');
                return;
            }
            this.invalidateStaleRetries(reply.value);
            if (!this.observeSnapshot(reply.value)) {
                this.reject(field, intent, 'readonly');
                return;
            }
            if (authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending'))
                return;
            if (targetMatches(reply.value, field, target)) {
                this.settle(field, intent);
                return;
            }
            if (field === 'models') {
                const internal = validateCatalogToggleProof(this.catalogInfo(), reply.value, Array.isArray(target) ? target : [], intent.baseline, intent.proof);
                if (internal !== true) {
                    this.reject(field, intent, internal);
                    return;
                }
                if (this.options.validateModels !== undefined) {
                    const verdict = this.options.validateModels(reply.value, Array.isArray(target) ? target : [], intent.baseline, intent.proof);
                    if (verdict !== true) {
                        this.reject(field, intent, typeof verdict === 'string' ? verdict : 'models-context-changed');
                        return;
                    }
                }
                if (this.options.validateModelsAsync !== undefined) {
                    let live;
                    try {
                        live = await this.options.validateModelsAsync(reply.value, Array.isArray(target) ? target : [], intent.baseline, intent.proof);
                    }
                    catch {
                        live = 'models-read-failed';
                    }
                    if (this.disposed || this.epochValue !== epoch || authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending'))
                        return;
                    if (live !== true) {
                        this.reject(field, intent, typeof live === 'string' ? live : 'models-context-changed');
                        return;
                    }
                }
            }
            const base = field === 'cli' ? cliStateKey(reply.value) : valueOf(reply.value, field);
            const writeChangedState = (snapshot) => !same(field, base, field === 'cli' ? cliStateKey(snapshot) : valueOf(snapshot, field));
            const baselineMatches = same(field, intent.baseline, base);
            const explicitWriteReject = (failureCode) => failureCode !== undefined && EXPLICIT_WRITE_REJECTIONS.has(failureCode);
            if (!baselineMatches && !targetMatches(reply.value, field, target)) {
                this.reject(field, intent, 'external-edit');
                return;
            }
            intent.attempted = true;
            let result;
            try {
                result = await this.host.mutate(this.options.ns, opsOf(field, target), reply.value.revision);
            }
            catch {
                result = { ok: false, error: { code: 'transport/unknown' } };
            }
            if (this.disposed || this.epochValue !== epoch || authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending'))
                return;
            if (result.ok) {
                const ackMatches = targetMatches(result.value, field, target, true);
                if (field === 'cli') {
                    if (!ackMatches) {
                        this.reject(field, intent, 'unexpected-response');
                        return;
                    }
                    this.settleCliAck(intent, result.value);
                    return;
                }
                if (!this.admit(result.value)) {
                    if (this.generation[field] === generation)
                        this.reject(field, intent, 'stale-response');
                    return;
                }
                this.snapshot = result.value;
                this.invalidateStaleRetries(result.value);
                if (!ackMatches) {
                    this.reject(field, intent, 'unexpected-response');
                    return;
                }
                this.settle(field, intent, true);
                return;
            }
            const code = result.error?.code;
            if (code === 'settings/rejected') {
                this.reject(field, intent, 'settings/rejected', result.error?.message);
                return;
            }
            const definiteReject = code !== undefined && DEFINITE_WRITE_REJECTIONS.has(code);
            if (definiteReject) {
                this.reject(field, intent, code);
                return;
            }
            {
                let check;
                try {
                    check = await this.host.describe();
                }
                catch {
                    check = { ok: false };
                }
                if (this.disposed || this.epochValue !== epoch || authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending'))
                    return;
                if (!check.ok || !this.admit(check.value)) {
                    this.reject(field, intent, 'uncertain');
                    return;
                }
                this.invalidateStaleRetries(check.value);
                if (!this.observeSnapshot(check.value)) {
                    this.reject(field, intent, 'readonly');
                    return;
                }
                if (authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending'))
                    return;
                if (targetMatches(check.value, field, target, true)) {
                    if (!explicitWriteReject(code) && writeChangedState(check.value)) {
                        this.settle(field, intent, true);
                        return;
                    }
                    if (this.canConvergeByOther(field, intent, code, check.value)) {
                        this.settleConverged(field, intent);
                        return;
                    }
                    this.reject(field, intent, code === 'settings/conflict' ? 'conflict' : 'uncertain');
                    return;
                }
                if (code !== 'settings/conflict' || this.generation[field] !== generation
                    || (field === 'cli' ? !same(field, base, cliStateKey(check.value)) : !same(field, base, valueOf(check.value, field))) || !check.value.writable || this.deferred.has(field)) {
                    this.reject(field, intent, code === 'settings/conflict' ? 'conflict' : 'uncertain');
                    return;
                }
                if (field === 'models') {
                    const internal = validateCatalogToggleProof(this.catalogInfo(), check.value, Array.isArray(target) ? target : [], intent.baseline, intent.proof);
                    if (internal !== true) {
                        this.reject(field, intent, internal);
                        return;
                    }
                    if (this.options.validateModels !== undefined) {
                        const verdict = this.options.validateModels(check.value, Array.isArray(target) ? target : [], intent.baseline, intent.proof);
                        if (verdict !== true) {
                            this.reject(field, intent, typeof verdict === 'string' ? verdict : 'models-context-changed');
                            return;
                        }
                    }
                    if (this.options.validateModelsAsync !== undefined) {
                        let live;
                        try {
                            live = await this.options.validateModelsAsync(check.value, Array.isArray(target) ? target : [], intent.baseline, intent.proof);
                        }
                        catch {
                            live = 'models-read-failed';
                        }
                        if (this.disposed || this.epochValue !== epoch || authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending'))
                            return;
                        if (live !== true) {
                            this.reject(field, intent, typeof live === 'string' ? live : 'models-context-changed');
                            return;
                        }
                    }
                }
                let retried;
                try {
                    retried = await this.host.mutate(this.options.ns, opsOf(field, target), check.value.revision);
                }
                catch {
                    retried = { ok: false, error: { code: 'transport/unknown' } };
                }
                if (this.disposed || this.epochValue !== epoch || authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending'))
                    return;
                if (retried.ok) {
                    const ackMatches = targetMatches(retried.value, field, target, true);
                    if (field === 'cli') {
                        if (ackMatches) {
                            this.settleCliAck(intent, retried.value);
                            return;
                        }
                    }
                    else if (this.admit(retried.value) && ackMatches) {
                        this.snapshot = retried.value;
                        this.invalidateStaleRetries(retried.value);
                        this.settle(field, intent, true);
                        return;
                    }
                }
                let finalCheck;
                try {
                    finalCheck = await this.host.describe();
                }
                catch {
                    finalCheck = { ok: false };
                }
                if (this.disposed || this.epochValue !== epoch || authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending'))
                    return;
                const retryCode = retried.ok ? 'uncertain' : (retried.error?.code ?? 'uncertain');
                if (finalCheck.ok && this.admit(finalCheck.value)) {
                    this.invalidateStaleRetries(finalCheck.value);
                    if (!this.observeSnapshot(finalCheck.value)) {
                        this.reject(field, intent, 'readonly');
                        return;
                    }
                    if (authEpoch !== this.authEpoch || (intent.field === 'cli' && intent.status !== 'pending'))
                        return;
                    if (!explicitWriteReject(retryCode) && targetMatches(finalCheck.value, field, target, true) && writeChangedState(finalCheck.value)) {
                        this.settle(field, intent, true);
                        return;
                    }
                    if (this.canConvergeByOther(field, intent, retryCode, finalCheck.value)) {
                        this.settleConverged(field, intent);
                        return;
                    }
                }
                this.reject(field, intent, mapExplicitRejection(retryCode));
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
    clearCliDraft() {
        this.cliDraftValue = undefined;
        this.cliBase = undefined;
        this.cliDraftPredecessor = undefined;
        this.cliDraftIntent = undefined;
        this.cliNeedsReconfirm = false;
        this.cliDraftInvalidated = false;
        this.cliDraftCommitted = false;
        this.cliEventEvidence = undefined;
    }
    latestPendingCliIntent() {
        const candidates = [];
        if (this.activeIntent?.field === 'cli' && this.activeIntent.status === 'pending')
            candidates.push(this.activeIntent);
        for (const queued of this.queue)
            if (queued.field === 'cli' && queued.status === 'pending')
                candidates.push(queued);
        return candidates.sort((left, right) => right.sequence - left.sequence)[0];
    }
    newCliDraftPredecessor() {
        if (this.pending.cli !== true)
            return undefined;
        const latest = this.latestPendingCliIntent();
        if (latest === undefined)
            return undefined;
        return this.cliEventEvidence === latest ? null : latest;
    }
    collectCliDependents(root) {
        const result = [];
        const stack = [root];
        while (stack.length > 0) {
            const current = stack.pop();
            for (const queued of this.queue) {
                if (queued.field === 'cli' && queued.predecessor === current && !result.includes(queued)) {
                    result.push(queued);
                    stack.push(queued);
                }
            }
        }
        return result;
    }
    failCliIntent(intent, code) {
        const explicit = EXPLICIT_CLI_REJECTIONS.has(code);
        const previousError = this.errors.cli?.code;
        intent.status = 'rejected';
        if (this.cliEventEvidence === intent)
            this.cliEventEvidence = undefined;
        const dependents = this.collectCliDependents(intent);
        const dependentOnStaleBaseline = dependents.some(dependent => dependent.field === 'cli'
            && this.snapshot !== undefined && !same('cli', dependent.baseline, cliStateKey(this.snapshot)));
        for (const dependent of dependents) {
            dependent.status = 'cancelled';
            const index = this.queue.indexOf(dependent);
            if (index >= 0)
                this.queue.splice(index, 1);
        }
        const invalidated = new Set([intent, ...dependents]);
        const draftDependsOnInvalidated = this.cliDraftValue !== undefined
            && ((this.cliDraftPredecessor !== undefined && this.cliDraftPredecessor !== null && invalidated.has(this.cliDraftPredecessor))
                || (this.cliDraftIntent !== undefined && invalidated.has(this.cliDraftIntent)));
        const surviving = this.queue.some(queued => queued.field === 'cli' && queued.status === 'pending');
        if (!surviving) {
            this.failedUpTo.cli = Math.max(this.failedUpTo.cli ?? 0, this.generation.cli ?? 0);
            delete this.optimistic.cli;
            delete this.pending.cli;
            this.generation.cli = (this.generation.cli ?? 0) + 1;
        }
        this.setError('cli', (this.cliDraftInvalidated && this.cliDraftValue !== undefined) || (explicit && (previousError === 'external-edit' || (code === 'conflict' && dependentOnStaleBaseline))) ? 'external-edit' : code);
        if (explicit) {
            if (draftDependsOnInvalidated) {
                this.cliDraftPredecessor = undefined;
                this.cliDraftCommitted = false;
                this.cliNeedsReconfirm = true;
                this.cliBase = this.snapshot === undefined ? undefined : cliStateKey(this.snapshot);
            }
        }
        else if (draftDependsOnInvalidated)
            this.clearCliDraft();
    }
    settleConverged(field, intent) {
        if (this.generation[field] !== intent.generation)
            return;
        intent.status = 'converged';
        delete this.optimistic[field];
        delete this.pending[field];
        this.clearError(field);
        if (field === 'cli')
            this.cliBase = this.snapshot === undefined ? undefined : cliStateKey(this.snapshot);
    }
    settleCliAck(intent, ack) {
        if (!targetMatches(ack, 'cli', intent.target, true)) {
            this.reject('cli', intent, 'unexpected-response');
            return;
        }
        if (!ack.writable) {
            this.observeSnapshot(ack);
            this.reject('cli', intent, 'readonly');
            return;
        }
        if (this.admit(ack)) {
            this.snapshot = ack;
            this.invalidateStaleRetries(ack);
            this.invalidateIndependentCliDraft(ack);
        }
        if (this.snapshot === undefined || cliStateKey(this.snapshot) !== cliStateKey(ack)) {
            this.failCliIntent(intent, 'external-edit');
            return;
        }
        this.settle('cli', intent, true);
    }
    canConvergeByOther(field, intent, code, snapshot) {
        if (code !== 'settings/conflict')
            return false;
        if (this.generation[field] !== intent.generation)
            return false;
        if (this.queue.some(queued => queued.field === field))
            return false;
        if (!targetMatches(snapshot, field, intent.target, true))
            return false;
        const baseline = field === 'cli' ? cliStateKey(snapshot) : valueOf(snapshot, field);
        if (same(field, intent.baseline, baseline))
            return false;
        if (field === 'cli') {
            if (intent.target !== null || this.cliDraftValue !== undefined)
                return false;
            return cliRestoreKind(snapshot) === 'inherited';
        }
        return true;
    }
    settle(field, intent, confirmedWrite = false) {
        if (field === 'cli') {
            if (!confirmedWrite) {
                if (this.generation.cli !== intent.generation) {
                    this.failCliIntent(intent, 'external-edit');
                    return;
                }
                if (intent.status === 'pending')
                    intent.status = 'converged';
                const key = this.snapshot === undefined ? undefined : cliStateKey(this.snapshot);
                const draftOwnedByIntent = this.cliDraftValue !== undefined && (this.cliDraftIntent === intent || this.cliDraftPredecessor === intent);
                const draftSubmittedByIntent = this.cliDraftIntent === intent;
                delete this.optimistic.cli;
                delete this.pending.cli;
                if (!this.cliDraftInvalidated)
                    this.clearError('cli');
                if (draftOwnedByIntent || this.cliDraftValue === undefined)
                    this.cliBase = key;
                if (draftSubmittedByIntent && intent.target !== null && this.cliDraftValue !== undefined && this.cliDraftValue.trim() === String(intent.target))
                    this.clearCliDraft();
                else if (this.cliDraftValue !== undefined && this.cliDraftPredecessor === intent) {
                    this.cliDraftPredecessor = undefined;
                    this.cliDraftCommitted = false;
                    this.cliNeedsReconfirm = true;
                    this.setError('cli', 'external-edit');
                }
                return;
            }
            if (this.snapshot === undefined)
                return;
            const latest = this.snapshot;
            if (!targetMatches(latest, 'cli', intent.target, true)) {
                this.failCliIntent(intent, 'external-edit');
                return;
            }
            intent.status = 'confirmed';
            if (intent.target === null)
                this.confirmedCliRestores += 1;
            const key = cliStateKey(latest);
            const draftOwnedByIntent = this.cliDraftValue !== undefined && (this.cliDraftIntent === intent || this.cliDraftPredecessor === intent);
            const draftSubmittedByIntent = this.cliDraftIntent === intent;
            if (draftOwnedByIntent || this.cliDraftValue === undefined)
                this.cliBase = key;
            for (const queued of this.queue)
                if (queued.field === 'cli' && queued.predecessor === intent)
                    queued.baseline = key;
            if (this.generation.cli !== intent.generation)
                return;
            delete this.optimistic.cli;
            delete this.pending.cli;
            if (this.cliDraftInvalidated !== true)
                this.clearError('cli');
            if (draftSubmittedByIntent && intent.target !== null && this.cliDraftValue !== undefined && this.cliDraftValue.trim() === String(intent.target))
                this.clearCliDraft();
            else if (draftOwnedByIntent)
                this.cliBase = key;
            return;
        }
        if (this.generation[field] !== intent.generation)
            return;
        if (intent.status === 'pending')
            intent.status = 'confirmed';
        delete this.optimistic[field];
        delete this.pending[field];
        this.clearError(field);
    }
    reject(field, intent, code, detail) {
        if (field === 'cli') {
            const mapped = code === 'settings/conflict' ? 'conflict' : code;
            const retryable = mapped === 'settings/rejected' && this.snapshot !== undefined
                && same('cli', intent.baseline, cliStateKey(this.snapshot)) && !targetMatches(this.snapshot, 'cli', intent.target, true);
            this.failCliIntent(intent, mapped);
            if (retryable)
                this.retryTargets.cli = { target: clone(intent.target), baseline: clone(intent.baseline) };
            this.notify();
            return;
        }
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
            && !targetMatches(this.snapshot, field, intent.target, true)) {
            this.retryTargets[field] = { target: clone(intent.target), baseline: clone(intent.baseline), ...(intent.proof === undefined ? {} : { proof: clone(intent.proof) }) };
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
    constructor(_controller, _storage, _catalog, _options) { }
    refresh() {
        return Promise.resolve({ catalogue: 'not-read', selection: 'not-applied', failure: 'disabled' });
    }
    recover() {
        return Promise.resolve(undefined);
    }
    hasPendingInvalidation() { return false; }
    ensureExplicitAllSafe(_token) { return false; }
    retryPendingInvalidation() { return false; }
    dispose() { }
    whenIdle() { return Promise.resolve(); }
}
exports.SettingsRefreshCoordinator = SettingsRefreshCoordinator;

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
    const user = record(entry.user);
    const base = record(entry.base);
    const baseCodexBin = base !== undefined && Object.hasOwn(base, 'codexBin') && (typeof base['codexBin'] === 'string' || base['codexBin'] === null) ? base['codexBin'] : undefined;
    const userCodexBin = user !== undefined && Object.hasOwn(user, 'codexBin') && (typeof user['codexBin'] === 'string' || user['codexBin'] === null) ? user['codexBin'] : undefined;
    const cliOrigin = user === undefined ? 'unknown' : Object.hasOwn(user, 'codexBin') ? (typeof user['codexBin'] === 'string' ? 'explicit' : 'unknown') : 'unset';
    return { ns, revision: entry.revision, writable, value, modelsOrigin: modelsOriginOf(entry), ...(baseCodexBin === undefined ? {} : { baseCodexBin }), ...(userCodexBin === undefined ? {} : { userCodexBin }), cliOrigin };
}
function createSettingsHost(face, ns, modelScope) {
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
            const touchesModels = ops.some(op => op.path[0] === 'models');
            const modelSet = ops.length === 1 && ops[0]?.op === 'set' && ops[0].path.length === 1 && ops[0].path[0] === 'models';
            if (touchesModels && !modelSet)
                return { ok: false, error: { code: 'settings/rejected', message: 'Model scope writes require the owner model-scope settings' } };
            try {
                const reply = modelSet
                    ? (modelScope === undefined
                        ? { ok: false, error: { code: 'settings/rejected', message: 'Model scope owner writer is unavailable' } }
                        : await modelScope.save({ revision, models: ops[0].value }, undefined))
                    : await face.mutate(ns, ops, revision);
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
            const publicIds = getPublicIds === undefined ? [ns, 'codex-cli', 'codex-cli-work'].filter((id, index, all) => all.indexOf(id) === index) : [...new Set(getPublicIds())];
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

},
"./settings-catalog-client.js": function(module, exports, require) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CatalogViewGate = exports.DEFAULT_CATALOG_TTL_MS = void 0;
exports.parseRemoteCatalogView = parseRemoteCatalogView;
exports.catalogIdentity = catalogIdentity;
exports.sameCatalogEvidence = sameCatalogEvidence;
const STATUS = new Set(['not-ready', 'refreshing', 'ready', 'empty', 'all-hidden', 'partial', 'failed', 'stale']);
const FAILURE = new Set(['source-changed', 'no-server', 'rpc-error', 'timeout', 'invalid-source']);
exports.DEFAULT_CATALOG_TTL_MS = 5_000;
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
const safeInt = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const cleanText = (value) => typeof value === 'string' && value.length > 0 && value.trim() === value;
function parseRemoteCatalogView(raw) {
    const view = record(raw);
    if (view === undefined || view['protocolVersion'] !== 1)
        return undefined;
    const snap = record(view['snapshot']);
    if (snap === undefined || !cleanText(snap['instanceId']) || !safeInt(snap['sourceEpoch']) || !safeInt(snap['snapshotGeneration']))
        return undefined;
    if (typeof snap['status'] !== 'string' || !STATUS.has(snap['status']))
        return undefined;
    if (typeof snap['complete'] !== 'boolean' || typeof snap['fresh'] !== 'boolean')
        return undefined;
    const rawRoutes = snap['routes'];
    if (!Array.isArray(rawRoutes))
        return undefined;
    const routes = [];
    for (const item of rawRoutes) {
        const route = record(item);
        if (route === undefined || !cleanText(route['provider']) || (route['mode'] !== 'chat' && route['mode'] !== 'agent'))
            return undefined;
        if (routes.some(existing => existing.provider === route['provider']))
            return undefined;
        routes.push({ provider: route['provider'], mode: route['mode'] });
    }
    const rawRows = snap['visibleRows'];
    if (!Array.isArray(rawRows))
        return undefined;
    const rows = [];
    for (const item of rawRows) {
        const row = record(item);
        if (row === undefined || !cleanText(row['id']) || !cleanText(row['name']) || !cleanText(row['defaultEffort']))
            return undefined;
        const efforts = row['efforts'];
        if (!Array.isArray(efforts) || efforts.length === 0 || efforts.some(e => !cleanText(e)))
            return undefined;
        if (new Set(efforts).size !== efforts.length || !efforts.includes(row['defaultEffort']))
            return undefined;
        if (rows.some(existing => existing.id === row['id']))
            return undefined;
        rows.push({ id: row['id'], name: row['name'], efforts: [...efforts], defaultEffort: row['defaultEffort'] });
    }
    const failure = snap['failure'];
    if (failure !== undefined && (typeof failure !== 'string' || !FAILURE.has(failure)))
        return undefined;
    const rawCliVersion = view['cliVersion'];
    const cliVersion = typeof rawCliVersion === 'string' && /^\d+\.\d+\.\d+$/.test(rawCliVersion) ? rawCliVersion : undefined;
    let routeState;
    const rawRouteState = view['routeState'];
    if (rawRouteState !== undefined) {
        const state = record(rawRouteState);
        if (state === undefined || !Array.isArray(state['registered']) || !Array.isArray(state['rejected']))
            return undefined;
        const registered = [];
        for (const item of state['registered']) {
            const row = record(item);
            if (row === undefined || !cleanText(row['provider']) || typeof row['displayName'] !== 'string' || row['displayName'].trim().length === 0 || (row['mode'] !== 'chat' && row['mode'] !== 'agent') || registered.some(r => r.provider === row['provider']))
                return undefined;
            if (row['builtin'] !== undefined && (row['builtin'] !== true || row['provider'] !== 'codex-cli' || row['mode'] !== 'chat'))
                return undefined;
            registered.push({ provider: row['provider'], displayName: row['displayName'], mode: row['mode'], ...(row['builtin'] ? { builtin: true } : {}) });
        }
        const rejected = [];
        const reasons = new Set(['reserved-agent-mode', 'legacy-route-conflict']);
        for (const item of state['rejected']) {
            const row = record(item);
            if (row === undefined || !cleanText(row['provider']) || typeof row['reason'] !== 'string' || !reasons.has(row['reason']) || rejected.some(r => r.provider === row['provider']))
                return undefined;
            rejected.push({ provider: row['provider'], reason: row['reason'] });
        }
        if (registered.some(r => rejected.some(x => x.provider === r.provider)))
            return undefined;
        if (registered.length !== routes.length || registered.some(r => !routes.some(x => x.provider === r.provider && x.mode === r.mode)))
            return undefined;
        const builtinPlanned = state['builtinPlanned'];
        if (builtinPlanned !== undefined && typeof builtinPlanned !== 'boolean')
            return undefined;
        const dedicatedRegistered = state['dedicatedRegistered'];
        if (dedicatedRegistered !== undefined && typeof dedicatedRegistered !== 'boolean')
            return undefined;
        routeState = {
            registered, rejected,
            ...(builtinPlanned === undefined ? {} : { builtinPlanned }),
            ...(dedicatedRegistered === undefined ? {} : { dedicatedRegistered }),
        };
    }
    return {
        protocolVersion: 1,
        ...(cliVersion === undefined ? {} : { cliVersion }),
        ...(routeState === undefined ? {} : { routeState }),
        snapshot: {
            instanceId: snap['instanceId'], sourceEpoch: snap['sourceEpoch'], snapshotGeneration: snap['snapshotGeneration'],
            routes, status: snap['status'], complete: snap['complete'], fresh: snap['fresh'], visibleRows: rows,
            ...(failure === undefined ? {} : { failure: failure }),
        },
    };
}
function catalogIdentity(view) {
    if (view === undefined)
        return undefined;
    const { instanceId, sourceEpoch, routes } = view.snapshot;
    return JSON.stringify([instanceId, sourceEpoch, routes.map(r => [r.provider, r.mode]).sort((a, b) => a[0].localeCompare(b[0]))]);
}
function sameCatalogEvidence(previous, current) {
    if (previous === undefined || current === undefined)
        return false;
    return catalogIdentity(previous) === catalogIdentity(current)
        && previous.snapshot.snapshotGeneration === current.snapshot.snapshotGeneration
        && previous.snapshot.status === 'ready' && previous.snapshot.complete === true && previous.snapshot.fresh === true
        && current.snapshot.status === 'ready' && current.snapshot.complete === true && current.snapshot.fresh === true;
}
class CatalogViewGate {
    now;
    ttlMs;
    view;
    expiresAt = 0;
    connection = 0;
    constructor(now = Date.now, ttlMs = exports.DEFAULT_CATALOG_TTL_MS) {
        this.now = now;
        this.ttlMs = ttlMs;
    }
    get lifetimeMs() { return this.ttlMs; }
    get connectionGen() { return this.connection; }
    invalidate() { this.connection += 1; this.view = undefined; this.expiresAt = 0; }
    expireProof() { this.view = undefined; this.expiresAt = 0; }
    accept(raw, connectionGen) {
        if (connectionGen !== this.connection)
            return undefined;
        const parsed = parseRemoteCatalogView(raw);
        if (parsed === undefined) {
            this.view = undefined;
            this.expiresAt = 0;
            return undefined;
        }
        this.view = parsed;
        this.expiresAt = this.now() + Math.max(1, this.ttlMs);
        return parsed;
    }
    current(connectionGen) {
        if (connectionGen !== this.connection || this.view === undefined || this.now() >= this.expiresAt) {
            if (this.view !== undefined && this.now() >= this.expiresAt) {
                this.view = undefined;
                this.expiresAt = 0;
            }
            return undefined;
        }
        return this.view;
    }
    async capture(read) {
        const gen = this.connection;
        let raw;
        try {
            raw = await read();
        }
        catch {
            return undefined;
        }
        if (gen !== this.connection)
            return undefined;
        return this.accept(raw, gen);
    }
    async revalidate(previous, read) {
        if (previous === undefined) {
            this.view = undefined;
            this.expiresAt = 0;
            return undefined;
        }
        const gen = this.connection;
        let raw;
        try {
            raw = await read();
        }
        catch {
            if (gen === this.connection) {
                this.view = undefined;
                this.expiresAt = 0;
            }
            return undefined;
        }
        if (gen !== this.connection)
            return undefined;
        const current = this.accept(raw, gen);
        if (current === undefined || !sameCatalogEvidence(previous, current)) {
            this.view = undefined;
            this.expiresAt = 0;
            return undefined;
        }
        return current;
    }
}
exports.CatalogViewGate = CatalogViewGate;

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
      return { refresh: load("./settings-refresh.js"), controller: load("./settings-controller.js"), coordinator: load("./settings-refresh-coordinator.js"), bridge: load("./settings-client-bridge.js"), catalogClient: load("./settings-catalog-client.js") }
    })()
    /* @generated v023-settings-runtime:end */
    const h = React.createElement

    /** Scoped row/option visuals; archive business state never comes from this CSS. */
    const ARCHIVE_LINK_STYLE = `
          [data-activity-row]:has([data-codex-archive-state="archived"]) > button {interactivity:inert; pointer-events:none; opacity:.55}
          [data-activity-row]:has([data-codex-archive-state="archived"]) [data-activity-time]{display:none}
          [aria-label*="/find-subagent"] [role="option"]:is([aria-label$=" 已归档"],[aria-label$=" Archived"]){opacity:.69; cursor:default; background:transparent}
          [data-codex-archive-state="archived"] [data-codex-archive-hint]{display:inline;width:auto;height:auto;margin:0;padding:0;border:0;border-radius:0;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;cursor:pointer}
          [data-activity-actions]:has([data-codex-archive-state="archived"]){position:static}
          [data-activity-row]:has([data-codex-archive-state="archived"]) [data-codex-archive-hint]::after{content:'';position:absolute;inset:0;border-radius:inherit}
          [data-activity-row]:has([data-codex-archive-state="archived"]) [data-codex-archive-action="toggle"]{position:relative;z-index:1}
          @media (hover:hover){
             [data-activity-row]:not(:hover,:focus-within) [data-codex-archive-state="row"] [data-codex-archive-action="toggle"]{display:none}
             [data-activity-row]:has([data-codex-archive-state="row"] [data-codex-archive-action="toggle"]):is(:hover,:focus-within) [data-activity-time]{display:none}
          }
        `

    const NS = 'dsh-provider-codexcli'
    /** The row id this bundle's patch declares; the Host keys its settings entry by it. */
    const ROW_ID = 'llm-codex-cli'
    // @sync package.json version
    const PLUGIN_VERSION = '1.1.1'

    const zh = {
      speedTitle: '回答速度', speedDefault: '默认速度', speedStandard: '标准',
      speedScope: '用于跟随默认的主、子会话', speedLocal: '仅本会话', speedFollow: '跟随默认',
      speedCost: '加速可能消耗更多额度', speedReset: '恢复跟随默认',
      speedPinStandard: '本会话使用标准速度',
      speedChoose: '选择速度', speedOff: '切回标准', speedOn: '切换到 Fast',
      speedFallback: '上次请求未能加速，已改用标准速度。',
      speedUnavailable: '加速不可用，已使用标准速度。', speedRejected: '加速请求被拒绝，可切回标准后重试。',
      speedChanged: '速度已在别处更改，请核对。', speedFailed: '未能确认速度，请重新读取。',
      nav: 'Codex CLI',
      manage: '管理 Codex CLI →',
      title: 'Codex CLI 模型路由',
      pluginVersion: '当前插件版本',
      cliVersionKnown: 'CLI 版本 {version}',
      cliVersionUnconfirmed: 'CLI 版本未确认',
      cliSourceLabel: '配置来源',
      cliSourcePath: 'PATH',
      cliSourceCustom: '自定义路径',
      intro: '通过本机 Codex CLI 提供模型路由。不向 Codex 注入 DSH 工具，凭证由 CLI 自己持有。',
      profile: '第三方 Profile',
      thirdPartyProfile: '第三方 Profile 提示词注入',
      thirdPartyProfileHelp: '允许将已识别的第三方插件提示词传递给 Codex。默认关闭，以减少额外上下文。切换即更新设置，于下一轮生效，可能重建当前 Codex 线程。',
      dedicated: 'Codex 专用委派',
      dedicatedInfo: '仅用于新建 Codex 子任务，不影响已有会话和普通委派。',
      dedicatedModel: '默认模型', dedicatedEffort: '推理强度', dedicatedAuto: '自动',
      dedicatedFactory: '出厂默认', dedicatedSaved: '已保存', dedicatedSave: '保存组合',
      dedicatedRefresh: '重新读取', dedicatedSaving: '正在保存…', dedicatedDirty: '未保存',
      dedicatedReadonly: '只读', dedicatedActive: '已生效', dedicatedConflict: '配置已变更，请重新读取后确认。',
      dedicatedInvalid: '默认模型不可用，请启用该模型或重新选择。',
      dedicatedChoose: '此模型不支持原档位，请明确选择新的推理强度。', dedicatedEmpty: '选择档位',
      dedicatedFailed: '无法核实专用委派设置，请检查工具并获取模型后重试。',
      dedicatedUnknown: '保存结果未确认，请重新读取，勿重复提交。',
      dedicatedReload: '已保存，运行中尚未确认，请重载后核实。',
      dedicatedDenied: '当前无权访问专用委派设置。', dedicatedKeep: '这是专用委派默认模型，请先更改默认模型。',
      readFile: '读取',
      readingFile: '正在读取',
      listFiles: '浏览目录',
      listingFiles: '正在浏览目录',
      runCommand: '运行命令',
      ranCommands: '运行了 {n} 条命令',
      runningCommand: '正在运行命令',
      searchCode: '搜索代码',
      searchingCode: '正在搜索代码',
      changeFile: '修改 {n} 个文件',
      changingFile: '正在修改 {n} 个文件',
      changeFiles: '修改 {n} 个文件',
      changingFiles: '正在修改 {n} 个文件',
      activityStep: '已执行 {n} 步',
      activitySteps: '已执行 {n} 步',
      activeCount: '{n} 项进行中',
      filesRead: '已读 {n} 个文件',
      stepStateRunning: '执行中',
      routeUnifiedHelp: '主会话和子会话共用模型目录 · 按会话身份执行',
      routeWorkHelp: '普通会话可直接选择 · 可使用 Codex 原生工具，不调用 DSH 工具',
      routeAgentHelp: '旧版委派路由 · 不在普通模型菜单显示',
      routeDelegatedOnlyHelp: '仅委派 · 不发布普通模型目录；固定工具不会自动使用此自定义路由',
      routeRuntimeRegistered: '当前已注册',
      routeRuntimePending: '待重载 / 配置尚未生效',
      routeRuntimeRemoved: '当前仍运行，重载后移除',
      routeRuntimeRejected: '未注册',
      routeRuntimeUnverified: '无法核验当前运行状态',
      routeRuntimeAliasWork: '运行时按 Work 映射已注册',
      routeCustomHelp: '自定义路由 · 仅在配置中声明',
      cli: 'CLI',
      codexBin: 'codex 可执行文件',
      codexBinHelp: '用 nvm、Homebrew 或 pnpm 安装时，填 `which codex` 输出的完整路径。',
      loading: '正在读取设置…',
      readOnly: '当前设置不可写。',
      failed: '读取设置失败',
      models: '模型',
      modelsDelegatedOnly: '当前仅注册委派路由；不发布普通模型目录。固定委派工具仅在其已安装并指向保留 Agent 时可用。',
      modelsNoRoutes: '当前没有配置任何路由；模型目录不适用。',
      modelsNoRegisteredRoutes: '当前实例没有已注册路由；模型目录不可用。',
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
      modelUnconfirmed: '未确认',
      enableConfirmedFirst: '请先启用一个当前可用模型。',
      modelsShowAll: '展开全部模型（{n}）',
      modelsShowLess: '收起模型列表',
      enableModelPrefix: '启用模型',
      refreshUnsupported: '当前浏览器不支持安全刷新，已禁用。',
      refreshStorageUnavailable: '浏览器存储不可用，已禁用刷新。',
      modelsTemporarilyReadOnly: '当前仅可查看，无法修改模型。',
      catalogNotReady: '模型列表尚未加载完成，请稍后重试。',
      catalogPartial: '模型列表尚未加载完成，请稍后重试。',
      catalogStale: '模型列表已过期，请重新获取。',
      catalogFailed: '暂时无法获取模型，请重试。',
      catalogEmpty: '当前没有可用的模型。',
      legacyRecordNotice: '浏览器保存了一条旧版刷新记录：当前为“不限（全部启用）”，记录的中断前范围为 {models}。这只是历史记录，不能证明当前不限范围是误操作；只有你明确点击恢复才会更改。',
      legacyRestoreAction: '恢复为 {models}',
      legacyRestoreBusy: '恢复中…',
      legacyRestoreStale: '恢复未执行：设置或记录已变化，已重新读取；请核对后再决定。',
      legacyRestoreUnknown: '恢复结果未知，已重新读取；请核对当前范围后再决定。',
      cliInheritedNote: '使用上层设置，路径会自动跟随变化。',
      cliBaseValueNote: '与上层路径相同，但不会自动跟随变化。',
      cliExplicitNote: '当前使用自定义路径。',
      cliUnknownNote: '暂时无法确认路径来源。',
      cliBaseRestoredNote: '已恢复基础路径，但当前配置仍保留此路径，不会自动跟随上层变化。',
      retry: '重试',
      restoreBaseValue: '恢复基础值',
      tryRestoreInherited: '尝试恢复继承',
      cancelEdit: '取消编辑',
      pendingWrite: '写入中…',
      modelSaving: '正在保存…',
      modelChecking: '正在检查模型列表…',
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
      errorModelConflict: '设置已在其他窗口修改，请重新选择。',
      errorModelCatalogChanged: '模型列表已更新，请重新选择。',
      errorModelCatalogPartial: '模型列表尚未加载完成，请稍后重试。',
      errorModelCatalogStale: '模型列表已过期，请重新获取。',
      errorModelCatalogEmpty: '当前没有可用的模型。',
      errorModelReadFailed: '暂时无法获取模型，请重试。',
      errorModelReadOnly: '当前仅可查看，无法修改。',
      errorModelForbidden: '没有权限保存此次修改。',
      errorModelUncertain: '暂时无法确认模型设置，请稍后再试。',
      errorGeneric: '操作失败',
      fieldProfile: '第三方 Profile',
      fieldModels: '模型',
      fieldCli: 'CLI',
      agentSteps: '执行步骤',
      activityTotal: '共 {n} 步',
      agentStepsOmitted: '省略 {n} 步',
      stepStateCompleted: '已完成',
      stepStateFailed: '未成功',
      turnStateUnknown: '结果未知',
      tasksCommandLabel: '查找已委派子智能体',
      tasksCommandDescription: '跨会话查找并继续子任务',
      tasksSearchPlaceholder: '搜索任务名或主会话标题…',
      tasksSearchEmpty: '没有可继续的已委派任务',
      tasksSearchNoResults: '没有匹配的任务或主会话',
      tasksStatusRunning: '运行中',
      tasksStatusIdle: '空闲',
      tasksArchivedBadge: '已归档',
      tasksArchivedParentHint: '主会话已归档，请先在工作区取消归档',
      tasksArchivedSubtaskHint: '子任务已归档，请先在原主会话恢复',
      tasksArchivedParentPointer: '在工作区恢复主会话',
      tasksArchivedSubtaskPointer: '在原主会话恢复',
      panelArchivedLabel: '已归档',
      panelArchiveSubtask: '归档子任务',
      panelUnarchiveSubtask: '恢复子任务',
      panelOpenSidebar: '在侧边栏打开',
      panelActionAria: '{action}「{label}」',
      tasksUnavailable: '该任务当前不可继续，请重新打开列表。',
      tasksArchived: '该任务或其主会话已归档，无法继续。',
      tasksNotReady: '会话列表尚未准备好，请稍后重试。',
    }
    const en = {
      speedTitle: 'Response speed', speedDefault: 'Default speed', speedStandard: 'Standard',
      speedScope: 'Main and child sessions following the default', speedLocal: 'This session only', speedFollow: 'Following default',
      speedCost: 'Faster speeds may use more credits', speedReset: 'Follow default',
      speedPinStandard: 'Use Standard for this session',
      speedChoose: 'Choose speed', speedOff: 'Switch to Standard', speedOn: 'Switch to Fast',
      speedFallback: 'The last request used Standard because acceleration was unavailable.',
      speedUnavailable: 'Using Standard because acceleration is unavailable.', speedRejected: 'Request rejected. Switch to Standard and try again.',
      speedChanged: 'Speed changed elsewhere. Check the current choice.', speedFailed: 'Could not confirm speed. Reload to check.',
      nav: 'Codex CLI',
      manage: 'Manage Codex CLI',
      title: 'Codex CLI model route',
      pluginVersion: 'Plugin version',
      cliVersionKnown: 'CLI version {version}',
      cliVersionUnconfirmed: 'CLI version unconfirmed',
      cliSourceLabel: 'Source',
      cliSourcePath: 'PATH',
      cliSourceCustom: 'Custom path',
      intro: 'Model routes backed by the local Codex CLI. DSH tools are not injected into Codex; the CLI keeps the credentials.',
      profile: 'Third-party profile',
      thirdPartyProfile: 'Third-party profile prompt injection',
      thirdPartyProfileHelp: 'Allow recognized third-party plugin prompts to be sent to Codex. Off by default to reduce extra context. The switch updates immediately and applies on the next turn; it may rebuild the current Codex thread.',
      dedicated: 'Codex delegation',
      dedicatedInfo: 'Only for new Codex tasks. Existing sessions and ordinary delegation are unchanged.',
      dedicatedModel: 'Default model', dedicatedEffort: 'Reasoning effort', dedicatedAuto: 'Auto',
      dedicatedFactory: 'Factory default', dedicatedSaved: 'Saved', dedicatedSave: 'Save pair',
      dedicatedRefresh: 'Reload', dedicatedSaving: 'Saving…', dedicatedDirty: 'Unsaved',
      dedicatedReadonly: 'Read-only', dedicatedActive: 'Active', dedicatedConflict: 'Settings changed. Reload and review.',
      dedicatedInvalid: 'Default model unavailable. Enable it or choose another.',
      dedicatedChoose: 'Previous level unsupported. Choose a new effort explicitly.', dedicatedEmpty: 'Choose effort',
      dedicatedFailed: 'Cannot verify delegation settings. Check the tool and fetch models again.',
      dedicatedUnknown: 'Save not confirmed. Reload before trying again.',
      dedicatedReload: 'Saved but not confirmed active. Restart and check again.',
      dedicatedDenied: 'No access to delegation settings.', dedicatedKeep: 'Change the delegation default before disabling this model.',
      readFile: 'Read',
      readingFile: 'Reading',
      listFiles: 'Browse directory',
      listingFiles: 'Browsing directory',
      runCommand: 'Run command',
      ranCommands: 'Ran {n} commands',
      runningCommand: 'Running command',
      searchCode: 'Search code',
      searchingCode: 'Searching code',
      changeFile: 'Edit {n} file',
      changingFile: 'Editing {n} file',
      changeFiles: 'Edit {n} files',
      changingFiles: 'Editing {n} files',
      activityStep: 'Executed {n} step',
      activitySteps: 'Executed {n} steps',
      activeCount: '{n} in progress',
      filesRead: '{n} files read',
      stepStateRunning: 'Running',
      routeUnifiedHelp: 'One model list for main and child sessions · execution follows the session role',
      routeWorkHelp: 'Ordinary sessions can select it · Codex-native tools allowed, no DSH tool calls',
      routeAgentHelp: 'Legacy delegation route · hidden from the ordinary model menu',
      routeDelegatedOnlyHelp: 'Delegation only · not published to the ordinary model catalog; fixed tools do not automatically use this custom route',
      routeRuntimeRegistered: 'Registered in this instance',
      routeRuntimePending: 'Pending reload / config not active yet',
      routeRuntimeRemoved: 'Still running; removed after reload',
      routeRuntimeRejected: 'Not registered',
      routeRuntimeUnverified: 'Current runtime state cannot be verified',
      routeRuntimeAliasWork: 'Registered at runtime through the Work mapping',
      routeCustomHelp: 'Custom route · declared in configuration',
      cli: 'CLI',
      codexBin: 'codex executable',
      codexBinHelp: 'With nvm, Homebrew or pnpm, paste the full path printed by `which codex`.',
      loading: 'Reading settings…',
      readOnly: 'These settings are read-only here.',
      failed: 'Reading settings failed',
      models: 'Models',
      modelsDelegatedOnly: 'Only delegation routes are registered; nothing is published to the ordinary model catalog. Fixed delegation works only when installed and pointing at the reserved Agent.',
      modelsNoRoutes: 'No routes are configured, so there is no model catalogue to read.',
      modelsNoRegisteredRoutes: 'This instance has no registered routes; the model catalogue is unavailable.',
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
      modelUnconfirmed: 'Unconfirmed',
      enableConfirmedFirst: 'Enable a currently available model first.',
      modelsShowAll: 'Show all models ({n})',
      modelsShowLess: 'Show fewer models',
      enableModelPrefix: 'Enable model',
      refreshUnsupported: 'Safe refresh is disabled because this browser has no Web Locks.',
      refreshStorageUnavailable: 'Refresh is disabled because browser storage is unavailable.',
      modelsTemporarilyReadOnly: 'Model settings are read-only right now.',
      catalogNotReady: "The model list hasn't finished loading. Try again shortly.",
      catalogPartial: "The model list hasn't finished loading. Try again shortly.",
      catalogStale: 'The model list is out of date. Fetch it again.',
      catalogFailed: "Couldn't load models right now. Try again.",
      catalogEmpty: 'No models are currently available.',
      legacyRecordNotice: 'A browser-saved legacy refresh record was found: the current scope is All (everything enabled), while the recorded prior scope was {models}. This is history only and does not prove the current All scope was a mistake; nothing changes unless you explicitly restore it.',
      legacyRestoreAction: 'Restore to {models}',
      legacyRestoreBusy: 'Restoring…',
      legacyRestoreStale: 'Restore not applied: settings or the record changed and were re-read; review before deciding again.',
      legacyRestoreUnknown: 'Restore outcome unknown; settings were re-read. Review the current scope before deciding again.',
      cliInheritedNote: 'Uses the upper-layer setting and follows path changes automatically.',
      cliBaseValueNote: "Matches the upper-layer path now, but won't follow later changes automatically.",
      cliExplicitNote: 'A custom CLI path is currently in use.',
      cliUnknownNote: 'The path source cannot be confirmed right now.',
      cliBaseRestoredNote: "The base path was restored, but this path is still stored explicitly and won't follow later upper-layer changes.",
      retry: 'Retry',
      restoreBaseValue: 'Restore base value',
      tryRestoreInherited: 'Try restoring inheritance',
      cancelEdit: 'Cancel edit',
      pendingWrite: 'Writing…',
      modelSaving: 'Saving…',
      modelChecking: 'Checking the model list…',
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
      errorModelConflict: 'Settings were changed in another window. Select again.',
      errorModelCatalogChanged: 'The model list was updated. Select again.',
      errorModelCatalogPartial: "The model list hasn't finished loading. Try again shortly.",
      errorModelCatalogStale: 'The model list is out of date. Fetch it again.',
      errorModelCatalogEmpty: 'No models are currently available.',
      errorModelReadFailed: "Couldn't load models right now. Try again.",
      errorModelReadOnly: 'These settings are read-only right now.',
      errorModelForbidden: "You don't have permission to save this change.",
      errorModelUncertain: "Couldn't confirm the model settings. Try again later.",
      errorGeneric: 'Operation failed',
      fieldProfile: 'Third-party profile',
      fieldModels: 'Models',
      fieldCli: 'CLI',
      agentSteps: 'Execution steps',
      activityTotal: '{n} steps',
      agentStepsOmitted: '{n} omitted',
      stepStateCompleted: 'done',
      stepStateFailed: 'not completed',
      turnStateUnknown: 'outcome unknown',
      tasksCommandLabel: 'Find delegated subagents',
      tasksCommandDescription: 'Find and continue tasks across sessions',
      tasksSearchPlaceholder: 'Search task or main session title…',
      tasksSearchEmpty: 'No delegated tasks available to continue',
      tasksSearchNoResults: 'No matching tasks or main sessions',
      tasksStatusRunning: 'Running',
      tasksStatusIdle: 'Idle',
      tasksArchivedBadge: 'Archived',
      tasksArchivedParentHint: 'The main session is archived. Unarchive it in the workspace first.',
      tasksArchivedSubtaskHint: 'The subtask is archived. Restore it in its original main session first.',
      tasksArchivedParentPointer: 'Restore the main session in the workspace',
      tasksArchivedSubtaskPointer: 'Restore in the original main session',
      panelArchivedLabel: 'Archived',
      panelArchiveSubtask: 'Archive subtask',
      panelUnarchiveSubtask: 'Restore subtask',
      panelOpenSidebar: 'Open in sidebar',
      panelActionAria: '{action} "{label}"',
      tasksUnavailable: 'This task is no longer available to continue. Reopen the list.',
      tasksArchived: 'This task or its main session is archived and cannot be continued.',
      tasksNotReady: 'Sessions are not ready yet. Try again shortly.',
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

    // Generated-shape descriptors, kept in sync with the host. The
    // client transport only checks codec modes; the Host owns schema validation.
    const strictCodec = typeSymbol => ({ mode: 'strict', typeSymbol, create: () => null })
    const AGENT_ACTIVITY_REMOTE = {
      package: NS,
      descriptors: [{
        id: `${NS}#codexCliAgentActivity/readTurn`,
        service: 'codexCliAgentActivity',
        namespace: 'codexCliAgentActivity',
        method: 'readTurn',
        description: 'Read the bounded Codex activity summary of one DSH turn.',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'request',
          wire: 'request',
          source: 'json',
          codec: strictCodec(`${NS}#TurnRequest`),
          strictCodec: strictCodec(`${NS}#TurnRequest`),
        }],
        cancellation: { parameter: 'signal' },
        result: strictCodec(`${NS}#AgentActivityView`),
      }],
    }

    const CATALOG_REMOTE = {
      package: `${NS}-catalog`,
      descriptors: [{
        id: `${NS}#codexCliCatalog/read`,
        service: 'codexCliCatalog',
        namespace: 'codexCliCatalog',
        method: 'read',
        description: 'Read the current owner-only read-only Codex catalogue snapshot.',
        invocation: { kind: 'direct' },
        parameters: [],
        cancellation: { parameter: 'signal' },
        result: strictCodec(`${NS}#CatalogRemoteView`),
      }],
    }

    const DELEGATION_SERVICE = 'codexCliDelegationSettings'
    const DELEGATION_REMOTE = {
      package: NS + '-delegation',
      descriptors: ['read', 'save'].map(method => ({
        ...CATALOG_REMOTE.descriptors[0], method, namespace: DELEGATION_SERVICE,
        service: DELEGATION_SERVICE, id: NS + '#' + DELEGATION_SERVICE + '/' + method,
        description: 'Dedicated delegation defaults (owner only).',
        parameters: method === 'read' ? [] : AGENT_ACTIVITY_REMOTE.descriptors[0].parameters.map(p => ({
          ...p, codec: strictCodec('SelectionChange'), strictCodec: strictCodec('SelectionChange'),
        })),
        result: strictCodec('DelegationResult'),
      })),
    }

    const SPEED_SERVICE = 'codexCliSpeed'
    const SPEED_REMOTE = {
      package: NS + '-speed',
      descriptors: ['read', 'save'].map(method => ({
        ...AGENT_ACTIVITY_REMOTE.descriptors[0], method, namespace: SPEED_SERVICE,
        service: SPEED_SERVICE, id: NS + '#' + SPEED_SERVICE + '/' + method,
        description: 'Codex request speed (owner only).',
        parameters: [{ name: 'request', source: 'json', wire: 'request',
          codec: strictCodec('SpeedRequest'), strictCodec: strictCodec('SpeedRequest') }],
        result: strictCodec('SpeedResult'),
      })),
    }

    const MODEL_SCOPE_SERVICE = 'codexCliModelScope'
    const MODEL_SCOPE_REMOTE = {
      package: NS + '-model-scope',
      descriptors: [{
        ...AGENT_ACTIVITY_REMOTE.descriptors[0],
        id: NS + '#' + MODEL_SCOPE_SERVICE + '/save',
        service: MODEL_SCOPE_SERVICE,
        namespace: MODEL_SCOPE_SERVICE,
        method: 'save',
        description: 'Set this plugin model scope (owner only).',
        parameters: [{ name: 'request', source: 'json', wire: 'request',
          codec: strictCodec('ModelScopeRequest'), strictCodec: strictCodec('ModelScopeRequest') }],
        result: strictCodec(`${NS}#SettingsNamespaceView`),
      }],
    }

    // One live snapshot per target, shared by the composer marker, menu and pane.
    // No browser persistence: dropping the last subscriber also drops its proof.
    function speedViews(call) {
      const entries = new Map()
      function refresh(except) {
        for (const entry of entries.values()) if (entry !== except) entry.invalidate()
      }
      function target(key, sessionId) {
        const request = sessionId ? { sessionId } : {}
        function create() {
          const listeners = new Set()
          let controller, invalidated = false
          const publish = state => {
            entry.state = state
            for (const fn of listeners) fn()
          }
          const entry = {
            listeners,
            invalidate() {
              if (controller) invalidated = true
              else void entry.load()
            },
            async load(selection) {
              if (controller || !listeners.size) return
              const previous = entry.state?.view
              const saving = selection !== undefined
              const ctl = controller = new AbortController()
              let error
              if (saving) {
                publish({ view: previous, busy: true })
                try {
                  const { context, revision } = previous
                  const result = await call('save', { ...request, selection, context, revision }, ctl.signal)
                  if (result?.status !== 'applied') error = result?.status === 'conflict' ? 'speedChanged' : 'speedFailed'
                } catch { error = 'speedFailed' }
                if (ctl.signal.aborted) return
                if (!sessionId) refresh(entry)
              } else publish(undefined)
              try {
                const view = await call('read', request, ctl.signal)
                if (ctl.signal.aborted || invalidated) return
                if (view?.writable !== true || !Array.isArray(view.available) || !view.available.includes('default')
                  || !view.available.includes(view.effective)) throw new Error('Invalid speed view')
                // Focus hides the old view while reading. Keep only the intent for turn-end invalidation.
                entry.wantsAcceleration = view.wantsAcceleration
                entry.updated = Date.now()
                publish({ view, error })
                return !error
              } catch {
                if (!ctl.signal.aborted && !invalidated) publish(saving || previous ? { error: 'speedFailed' } : undefined)
              } finally {
                controller = undefined
                if (invalidated) { invalidated = false; void entry.load() }
              }
            },
            dispose() { controller?.abort(); listeners.clear() },
          }
          return entry
        }
        return {
          subscribe(fn) {
            let entry = entries.get(key)
            if (!entry) entries.set(key, entry = create())
            entry.listeners.add(fn)
            if (entry.listeners.size === 1) void entry.load()
            return () => {
              entry.listeners.delete(fn)
              if (!entry.listeners.size) { entry.dispose(); entries.delete(key) }
            }
          },
          snapshot: () => entries.get(key)?.state,
          reload: () => entries.get(key)?.load(),
          turnEnded() {
            const entry = entries.get(key)
            if (entry?.wantsAcceleration) entry.invalidate()
          },
          open() {
            const entry = entries.get(key)
            if (entry && !entry.back && (!entry.updated || Date.now() - entry.updated > 1000)) void entry.load()
          },
          // The host returns focus to the root button on Esc. Do not replace
          // that button with a loading state in the same pane transition.
          back() {
            const entry = entries.get(key)
            if (!entry) return
            entry.back = true
            queueMicrotask(() => { entry.back = false })
          },
          save: selection => entries.get(key)?.load(selection),
        }
      }
      return { target, refresh: () => refresh(), dispose() {
        for (const entry of entries.values()) entry.dispose()
        entries.clear()
      } }
    }

    const speedCSS = `
.dsh-speed { display:flex; align-items:center; gap:4px; color:var(--dsw-alias-label-primary); }
.dsh-speed button { display:flex; align-items:center; gap:7px; border:none; padding:0 8px; height:34px; font:inherit; font-size:13px; color:inherit; background:transparent; border-radius:var(--dsw-radius-md,8px); cursor:pointer; }
.dsh-speed button:hover,.dsh-speed button:focus-visible { background:var(--dsw-alias-interactive-bg-hover); }
.dsh-speed button:focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:-2px; }
.dsh-speed button:disabled { opacity:.5; cursor:default; }
.dsh-speed-segments { gap:2px; padding:3px; border-radius:10px; background:var(--dsw-alias-interactive-bg-hover); }
.dsh-speed-segments button { justify-content:center; min-width:62px; padding:0 12px; height:28px; color:var(--dsw-alias-label-secondary); }
.dsh-speed-segments button[aria-pressed=true] { background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font-weight:550; box-shadow:0 1px 4px var(--dsw-alias-border-l2); }
`
    const speedPaths = {
      bolt: 'M12.65 .87C13.91 -.56 16.14 .23 15.78 2.25L14.66 7.64H20.79C22.54 7.64 23.35 9.57 22.18 10.94L11.1 23.17C9.84 24.59 7.66 23.63 8.07 21.67L9.23 16.17H3.19C1.47 16.17 .66 14.3 1.79 12.92Z',
      reset: 'M4 4v6h6M4 10a8 8 0 1 1 1 7',
      next: 'm9 5 7 7-7 7', check: 'm4 12 5 5 11-11',
    }
    function speedIcon(name, size, color) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, style: { color },
        ...(name === 'bolt' ? { fill: 'currentColor' } : { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8,
          strokeLinecap: 'round', strokeLinejoin: 'round' }) }, h('path', { d: speedPaths[name] }))
    }

    function SpeedButton({ tip, children, ...props }) {
      const [position, set] = React.useState()
      const show = e => {
        if (!tip || !e.currentTarget.matches(':focus-visible')) return
        const r = (e.currentTarget.closest('[role=menu]') ?? e.currentTarget.closest('.dsh-speed')).getBoundingClientRect()
        set({ left: Math.max(8, Math.min(window.innerWidth - 248, r.left)), top: r.top - 10 })
      }
      return h(React.Fragment, null, h('button', {
        type: 'button', ...props, title: tip,
        // The selected row also receives automatic focus after a pointer drill.
        // Only a keyboard action should open its hint without hovering.
        ...(props.autoFocus ? { onKeyUp: show } : { onFocus: show }),
        onBlur: () => set(undefined), onMouseMove: () => set(undefined),
      }, children), position && tip ? h('span', { 'aria-hidden': true, style: {
        position: 'fixed', ...position, zIndex: 1000, transform: 'translateY(-100%)', maxWidth: 'min(240px, 90vw)',
        whiteSpace: 'normal', pointerEvents: 'none', fontSize: 12, lineHeight: 1.5,
        borderRadius: 7, padding: '5px 8px', color: 'var(--dsw-alias-bg-base)', background: T.label,
      } }, tip) : null)
    }

    // Read the same directory snapshot as the native ModelSelect, including
    // the host's default selection. Never infer the next model from lastUsed.
    function SpeedSession(props) {
      const { directory, generation, sessionId } = props
      const connection = useConnection(generation)
      const state = React.useSyncExternalStore(directory.subscribe, directory.getSnapshot)
      const running = props.useSession(s => s.running)
      if (!connection || !sessionId || !state.routable || state.status !== 'ready'
        || state.current?.provider !== 'codex-cli') return null
      return h(SpeedControl, { ...props, running, identity: JSON.stringify([connection.id, sessionId, state.current.model]) })
    }

    function SpeedDefault(props) {
      const connection = useConnection(props.generation)
      return connection ? h(SpeedControl, { ...props, kind: 'settings', identity: JSON.stringify([connection.id, props.scope]) }) : null
    }

    function SpeedControl({ kind, speed, identity, sessionId, t, locked, openPane, dismiss, running, row }) {
      const store = React.useMemo(() => speed.target(identity, sessionId), [speed, identity, sessionId])
      const state = React.useSyncExternalStore(store.subscribe, store.snapshot)
      const view = state?.view
      const runningStore = React.useRef()
      const panel = React.useRef()
      React.useEffect(() => {
        if (kind === 'options') store.open()
        if (kind === 'pane') return store.back
      }, [kind, store])
      React.useEffect(() => {
        if (kind === 'right' && !running && runningStore.current === store) store.turnEnded()
        runningStore.current = running ? store : undefined
      }, [kind, store, running])
      const settings = kind === 'settings'
      const pane = kind === 'pane'
      const retry = state?.error && h('div', { role: 'alert', style: { color: T.error, fontSize: 12 } },
        t(state.error), ' ', h('button', { type: 'button', role: settings ? undefined : 'menuitem', onClick: store.reload }, t('retry')))
      if (!view) return kind === 'right' || kind === 'notice' ? null : retry ?? null
      const tiers = ['default', 'priority', 'ultrafast'].filter(id => view.available.includes(id))
      const name = id => id === 'priority' ? 'Fast' : id === 'ultrafast' ? 'Ultrafast' : t('speedStandard')
      const active = view.effective !== 'default'
      const custom = view.selection !== 'follow'
      const origin = t(custom ? 'speedLocal' : 'speedFollow')
      const label = t('speedTitle') + ': ' + name(view.effective) + ' · ' + origin
      const warning = view.status === 'unavailable' || view.selection === null ? 'speedUnavailable' : undefined
      if (kind === 'notice') {
        if (view.notice && view.wantsAcceleration) {
          const message = view.notice === 'rejected' ? 'speedRejected' : 'speedFallback'
          return h('div', { role: 'status', style: { fontSize: 12, color: T.secondary, padding: '4px 8px' } }, t(message))
        }
        return null
      }
      if (kind === 'right') return active && !warning ? h('span', {
        role: 'img', title: label, 'aria-label': label,
        style: { display: 'flex', flex: 'none', color: T.label, marginInlineEnd: -6 },
      }, speedIcon('bolt', 12)) : null
      const canPin = !settings && tiers.length === 1 && view.wantsAcceleration
      if (tiers.length === 1 && !canPin && !warning && !retry && (settings || !custom)) return null
      const choose = async id => {
        if (state.busy || locked) return
        const current = panel.current
        if (await store.save(id) && pane && current && panel.current === current) dismiss()
      }
      const button = (attrs, ...children) => h(SpeedButton, {
        disabled: locked, 'aria-disabled': state.busy, ...attrs,
      }, ...children)
      const details = tiers.includes('ultrafast')
      const tip = [t(details ? 'speedChoose' : active ? 'speedOff' : 'speedOn'), origin,
        ...(!active || details ? [t('speedCost')] : [])].join(' · ')
      const scope = settings ? t('speedScope') : t('speedLocal')
      const reset = t('speedReset') + ' · ' + name(view.defaultSpeed)
      const choices = tiers.map(id => {
        const checked = !canPin && view.effective === id
        const info = scope + (id === 'default' ? '' : ' · ' + t('speedCost'))
        return button({ key: id, tip: info, 'aria-label': name(id) + ' · ' + info,
          ...(settings ? { 'aria-pressed': checked } : {
            autoFocus: checked, role: 'menuitemradio', 'aria-checked': checked,
            style: { width: '100%', justifyContent: 'space-between' },
          }),
          onClick: () => choose(id),
        }, name(id), pane && checked ? speedIcon('check', 16) : null)
      })
      const controls = settings || pane
        ? h('div', { className: 'dsh-speed' + (settings ? ' dsh-speed-segments' : ''), role: pane ? 'menu' : 'group', ref: panel,
            'aria-label': t(settings ? 'speedDefault' : 'speedTitle'), style: pane ? { flexDirection: 'column', gap: 0 } : undefined }, ...choices)
        : h('div', { className: 'dsh-speed' },
          tiers.length > 1 ? button({
            tip, 'aria-label': t('speedTitle') + ': ' + name(view.effective) + ' · ' + tip, style: { flex: 1, color: active ? T.label : T.secondary },
            ...(details ? { role: 'menuitem', 'aria-haspopup': true, 'data-model-menu-pane': NS,
              onClick: () => openPane({ key: NS, title: t('speedTitle') }) }
              : { role: 'switch', 'aria-checked': active, onClick: () => choose(active ? 'default' : 'priority') }),
          }, speedIcon('bolt', 13, active ? 'var(--dsw-alias-state-business-primary)' : T.tertiary),
          name(view.effective), details ? speedIcon('next', 12, T.tertiary) : null)
            : canPin ? button({ role: 'menuitem', style: { flex: 1 }, onClick: () => choose('default') }, t('speedPinStandard'))
            : custom ? h('span', { style: { flex: 1, fontSize: 13, paddingInline: 8, color: T.secondary } }, name('default')) : null,
          custom ? button({ role: 'menuitem', 'aria-label': reset, tip: reset, onClick: () => choose('follow'),
            style: { width: 34, justifyContent: 'center', color: T.secondary } }, speedIcon('reset', 16)) : null)
      return h(React.Fragment, null, h('style', null, speedCSS),
        settings ? h('div', { className: 'dsh-cx023-row', style: { ...row, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap' } },
          h('div', { style: { fontSize: 14, fontWeight: 550 } }, t('speedDefault')), controls) : controls,
        warning && !view.notice ? h('div', { role: 'status', style: { fontSize: 12, color: T.secondary, padding: '4px 8px' } }, t(warning)) : null,
        retry)
    }

    // Session + turn is the only read key. Never fetch a session history to render a row.
    // One reader per plugin mount; callers sharing a request cancel independently.
    function activityReader(fetchTurn, generation) {
      const pending = new Map()
      const finished = new Map()
      const tails = new Map()
      function reset() {
        for (const entry of pending.values()) entry.controller.abort()
        pending.clear()
        finished.clear()
        tails.clear()
      }
      function read({ sessionId, turn }, signal, live = false) {
        const key = JSON.stringify([sessionId, turn])
        if (signal.aborted) return Promise.reject(signal.reason)
        if (live) finished.delete(key)
        if (finished.has(key)) return Promise.resolve(finished.get(key))
        let entry = pending.get(key)
        if (!entry) {
          const controller = new AbortController()
          const dispatch = async () => {
            controller.signal.throwIfAborted()
            const result = await fetchTurn({ sessionId, turn }, controller.signal)
            // A steer can start another Codex execution under the same open DSH turn.
            if (!live && !controller.signal.aborted && result?.ok && result.value?.available
              && result.value.turns?.some(r => r.sessionId === sessionId && r.turn === turn && r.state !== 'running')) {
              if (finished.size >= 64) finished.delete(finished.keys().next().value)
              finished.set(key, result)
            }
            return result
          }
          const promise = (tails.get(sessionId) ?? Promise.resolve()).then(dispatch)
          const settled = promise.catch(() => {}).finally(() => {
            if (tails.get(sessionId) === settled) tails.delete(sessionId)
            if (pending.get(key)?.promise === promise) pending.delete(key)
          })
          tails.set(sessionId, settled)
          entry = { controller, promise, users: 0 }
          pending.set(key, entry)
        }
        entry.users++
        return new Promise((resolve, reject) => {
          const abort = () => {
            if (--entry.users === 0 && pending.get(key) === entry) {
              pending.delete(key)
              entry.controller.abort()
            }
            reject(signal.reason)
          }
          signal.addEventListener('abort', abort, { once: true })
          entry.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
        })
      }
      const off = generation?.subscribe?.(reset)
      return { read, dispose: () => { off?.(); reset() } }
    }

    function useConnection(generation) {
      return generation?.subscribe
        ? React.useSyncExternalStore(generation.subscribe, generation.getSnapshot)
        : true
    }

    function useVisible() {
      const [visible, set] = React.useState(() => typeof document === 'undefined' || !document.hidden)
      React.useEffect(() => {
        if (typeof document === 'undefined') return
        const change = () => set(!document.hidden)
        document.addEventListener('visibilitychange', change)
        return () => document.removeEventListener('visibilitychange', change)
      }, [])
      return visible
    }

    const activityKind = 'codex-cli-activity'
    const isCodex = provider => ['codex-cli', 'codex-cli-work', 'codex-cli-agent'].includes(provider)

    // Selection can precede the request, or be changed during an execution.
    // Only veto a stale lastUsed at step admission; never attribute history to a pick.
    function registerActivity(events) {
      const routeKind = 'codex-cli-route'
      const admissionKind = 'codex-cli-admission'
      events.register({
        kind: routeKind,
        match: e => ['request/context', 'request/header', 'model/selection'].includes(e.type)
          ? { id: String(e.seq), role: 'start' } : null,
        start: (_, { event }) => ({ expected: event.data.header?.config?.provider ?? event.data.provider }),
        update: c => c.state,
        publication: () => 'none',
      })
      // A turn can span several model requests. Freeze the predecessor for
      // each step, not the whole turn; later picks only affect the next step.
      events.register({
        kind: admissionKind,
        match: e => e.type === 'step/start' ? { id: String(e.seq), role: 'start' } : null,
        start: (_, { event }, reader) => {
          const value = reader.previous(routeKind)?.state.expected
          return value ? { kind: 'step', turn: event.data.turn, step: event.data.step, key: admissionKind, value } : null
        },
        update: c => c.state,
        buildLocationData: (c, scope) => scope === 'step' ? c.state : null,
      })
      events.register({
        kind: activityKind, target: 'chat',
        // The earliest loaded match owns the key, even on a partial history page.
        match: e => ['step/start', 'assistant/message', 'step/end', 'turn/end'].includes(e.type)
          ? { id: String(e.data.turn), role: 'start' } : null,
        start: () => ({}),
        update: c => c.state,
        buildViewNode: c => {
          const location = c.start?.location
          const turn = location?.turn
          if (!turn) return null
          // History uses the authorized plugin record and last-step time,
          // not a provider allowlist (custom routes have arbitrary IDs).
          const last = turn.steps?.at(-1)
          const expected = last?.data?.get(admissionKind)
          // rc.4 decides whether duration is clickable before the authorized history read.
          const reply = turn.status === 'closed' && c.matches?.findLast(m => m.event.type === 'assistant/message')?.event.data
          const marked = last && reply?.step === last.step
            && reply?.message?.source?.replayState?.response?.codexHasSteps === true
          // Only a sort position: tail of the open transcript, then immediately
          // before the host's final response (or end if the turn has no reply).
          const boundary = turn.data.get('turn-process')?.answerAnchorSeq ?? turn.end?.seq
          const anchorSeq = boundary == null ? Number.MAX_SAFE_INTEGER : boundary - 0.05
          return { key: c.key, kind: activityKind, id: c.id, target: 'chat', location, anchorSeq,
            groupTree: marked ? 'process' : 'turn', visibility: 'visible', data: { expected } }
        },
      })
    }

    // A command label is not display text. Accept only the v1 action grammar
    // from agent-activity.ts, never an old executable, query or arbitrary path.
    function activityAction(step) {
      if (step.kind === 'fileChange') {
        const count = /^(\d+) files? changed$/.exec(step.label)?.[1]
        return { kind: 'edit', count }
      }
      if (step.kind === 'command') {
        if (step.label === '@1:search') return { kind: 'search' }
        const match = /^@1:(read|listFiles)(?::([\p{L}\p{N}\p{M}._+() -]{1,120}))?$/u.exec(step.label)
        if (match) {
          const name = match[2]
          if (!name || (name === name.trim() && !name.endsWith('.') && !name.startsWith('-') && !name.includes(' -'))) {
            return { kind: match[1], name }
          }
        }
      }
      return { kind: 'command' }
    }

    // Group adjacent retained rows only. Omissions belong to the heading.
    function activityDetails(steps) {
      const rows = []
      const success = step => step?.kind === 'command' && step.state === 'completed'
      for (const step of steps) {
        const last = rows.at(-1)
        if (success(step) && success(last)) {
          rows[rows.length - 1] = { ...last, commands: (last.commands ?? 1) + 1 }
        } else rows.push(step)
      }
      return rows
    }

    function activitySummary(steps, omitted, t) {
      const total = steps.length + omitted
      const active = steps.filter(step => step.state === 'running')
      const executed = n => t(n === 1 ? 'activityStep' : 'activitySteps').replace('{n}', n)
      const title = executed(total)
      let suffix
      if (active.length === 1) {
        const current = active[0]
        const prior = steps.slice(0, steps.indexOf(current))
        const names = []
        for (let i = prior.length - 1; i >= 0; i--) {
          const item = prior[i]
          if (item.state !== 'completed' || item.kind !== 'read') break
          names.push(item.name)
        }
        if (!omitted && current.kind === 'read' && current.name && names.length >= 2
          && names.every(Boolean) && new Set([...names, current.name]).size === names.length + 1) {
          suffix = t('filesRead').replace('{n}', names.length)
        } else if (steps.length > 2 && !omitted) suffix = executed(steps.length - 1)
      }
      return { title, active, suffix, total }
    }

    const activityPaths = {
      listFiles: 'M3 6h6l2 2h10v11H3z M3 10h18',
      read: 'M5 3h14v18H5z M9 8h6 M9 12h4',
      search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
      command: 'M3 5h18v14H3z M7 9l3 3-3 3 M13 15h4',
      edit: 'M4 20l4-1L20 7l-3-3L5 16z M14 7l3 3',
      list: 'M10 7h10 M10 17h10 M7 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M7 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
      check: 'M5 12l5 5L20 7',
      down: 'M5 9l7 7 7-7',
    }
    function activityIcon(kind, size = 15) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        style: { flex: 'none' } }, h('path', { d: activityPaths[kind] }))
    }

    const activityCSS = `
[data-codex-activity] { container-type: inline-size; color: ${T.tertiary}; font-size: calc(14px + var(--dsh-content-font-delta, 0px)); }
[data-codex-activity] button { display: block; font: inherit; color: inherit; border: 0; background: none; padding: 0; text-align: start; cursor: pointer; border-radius: 4px; max-width: 100%; }
[data-codex-activity] button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
[data-codex-activity] button:is(:hover,:focus-visible) :is(span,bdi) { color: ${T.label}; }
[data-codex-activity] .cx-row { display: flex; align-items: center; min-width: 0; white-space: nowrap; gap: 7px; line-height: 1.72; }
[data-codex-activity] .cx-rows { display: grid; gap: 4px; max-height: calc(5.16em + 8px); overflow-y: auto; }
[data-codex-activity] .cx-action { display: flex; min-width: 0; gap: .3em; align-items: baseline; }
[data-codex-activity] bdi { font: .93em ${T.code}; color: ${T.secondary}; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
[data-codex-activity] .cx-note { flex: none; font-size: .93em; }
[data-codex-activity] .cx-heading { display: flex; flex-wrap: wrap; column-gap: .45em; align-items: baseline; }
[data-codex-activity] ol {
  --step-rows: 5;
  --step-height: calc(22px + 2 * var(--dsh-content-font-delta, 0px));
  list-style: none; margin: 7px 0 5px 7px; padding: 0 0 0 15px; border-left: 1px solid ${T.border};
  max-height: calc(var(--step-rows) * (var(--step-height) + 3px) - 3px);
  overflow-y: auto; scroll-snap-type: y mandatory;
}
@media (max-height: 679px) { [data-codex-activity] ol { --step-rows: 3; } }
@media (min-height: 960px) { [data-codex-activity] ol { --step-rows: 7; } }
[data-codex-activity] ol:focus-visible { outline: 1px solid currentColor; outline-offset: 2px; }
[data-codex-activity] li { height: var(--step-height); font-size: .93em; scroll-snap-align: end; }
[data-codex-activity] li + li { margin-top: 3px; }
@container (max-width: 340px) {
  [data-codex-activity] .cx-row { gap: 4px; font-size: calc(13px + var(--dsh-content-font-delta, 0px)); }
  [data-codex-activity] .cx-secondary { display: none; }
}
`
    function actionLabel(step, live, t) {
      const keys = { read: ['readFile', 'readingFile'], listFiles: ['listFiles', 'listingFiles'],
        command: ['runCommand', 'runningCommand'], search: ['searchCode', 'searchingCode'],
        edit: step.count === '1' ? ['changeFile', 'changingFile'] : ['changeFiles', 'changingFiles'] }
      const label = step.commands
        ? t('ranCommands').replace('{n}', step.commands)
        : t(keys[step.kind][live ? 1 : 0]).replace('{n}', step.count ?? '–')
      return h('span', { className: 'cx-action', style: { color: live ? T.secondary : undefined } },
        label, step.name ? h('bdi', null, ' ', step.name) : null)
    }

    function useTurnActivity({ sessionId, readActivity, generation }, turn, live, enabled) {
      const connection = useConnection(generation)
      const visible = useVisible()
      const number = turn.turn
      const fetching = !!(enabled && visible && connection && sessionId && Number.isSafeInteger(number))
      const anchor = React.useRef(null)
      const [snapshot, set] = React.useState()
      React.useEffect(() => {
        set(undefined)
        if (!fetching) return
        const ctl = new AbortController()
        const retired = new Set()
        let timer, observer, attempt, startedAt
        const sample = async () => {
          let result
          try { result = await readActivity({ sessionId, turn: number }, ctl.signal, live) } catch {}
          if (ctl.signal.aborted) return
          const available = result?.ok && result.value?.available
          const row = available ? result.value.turns.find(r => r.sessionId === sessionId && r.turn === number) : undefined
          // Never merge attempts. A terminal execution clears the live view,
          // but only DSH closing the turn ends sampling across a steer.
          const id = row && JSON.stringify([row.codexThreadId, row.codexTurnId])
          if (!row || (!retired.has(id) && (startedAt === undefined || row.startedAt >= startedAt))) {
            if (row) {
              if (attempt && id !== attempt) retired.add(attempt)
              attempt = id
              startedAt = row.startedAt
            }
            set({ sessionId, number, connection, live, row })
          }
          if (live && available) timer = setTimeout(sample, 520)
        }
        if (!live && anchor.current && typeof IntersectionObserver === 'function') {
          observer = new IntersectionObserver(entries => {
            if (!entries.some(e => e.isIntersecting)) return
            observer.disconnect()
            void sample()
          })
          observer.observe(anchor.current)
        } else void sample()
        return () => { observer?.disconnect(); ctl.abort(); clearTimeout(timer) }
      }, [fetching, connection, sessionId, number, live, readActivity])
      if (!fetching) return {}
      if (snapshot?.sessionId !== sessionId || snapshot.number !== number
        || snapshot.live !== live || snapshot.connection !== connection) return live ? {} : { anchor }
      const row = snapshot.row
      // A new DSH step may already be admitted while the previous attempt
      // still owns the storage key. Both timestamps originate on the host.
      const lastStep = turn.steps?.at(-1)
      const lastStart = lastStep?.start?.time
      if (lastStep?.step > 1 && lastStart == null) return {}
      if (!row || live !== (row.state === 'running') || row.startedAt < lastStart) return {}
      return { row }
    }

    function TurnActivity(props) {
      const { node, turnProcess, progressT: t } = props
      const turn = node.location.turn
      const live = turn.status === 'open'
      const running = props.useSession(s => s.running)
      const provider = props.useProjection('modelSelection')?.lastUsed?.provider
      const folding = props.usePresentation(policy => policy.foldCompletedTurns)
      const reason = turn.end?.data.reason.kind
      const native = folding && turnProcess?.hasContent && !['aborted', 'interrupted', 'error'].includes(reason)
      const own = live || folding
      const enabled = live
        ? running && isCodex(provider) && (!node.data.expected || node.data.expected === provider)
        : turn.status === 'closed' && (!native || turnProcess.open)
      const { row, anchor } = useTurnActivity(props, turn, live, enabled)
      const [expanded, toggle] = React.useState(false)
      React.useEffect(() => { toggle(false) }, [props.sessionId, turn.turn, live])
      const listId = React.useId()
      const list = React.useRef(null)
      const follow = React.useRef(true)
      const open = !own || expanded
      const steps = row?.steps.map(s => ({ id: s.id, state: s.state, ...activityAction(s) }))
      const details = open && steps ? activityDetails(steps) : []
      // Only move the inner list. A rolling window can append without growing.
      React.useLayoutEffect(() => { follow.current = true }, [open, row?.codexThreadId, row?.codexTurnId])
      React.useLayoutEffect(() => {
        if (open && follow.current && list.current) list.current.scrollTop = list.current.scrollHeight
      }, [open, row?.codexThreadId, row?.codexTurnId, row?.steps.at(-1)?.id, details.length])
      if (anchor) return h('span', { ref: anchor, 'aria-hidden': true, style: { display: 'block', height: 0 } })
      if (!row || (!row.steps.length && !row.omittedSteps)) return null

      const { title, active, suffix, total } = activitySummary(steps, row.omittedSteps, t)
      const omitted = open && row.omittedSteps > 0 ? t('agentStepsOmitted').replace('{n}', row.omittedSteps) : ''
      const arrow = own && h('span', { style: { display: 'flex', transform: open ? 'rotate(180deg)' : undefined } }, activityIcon('down', 13))
      const header = active.length && !open
        ? h('span', { className: 'cx-rows' }, active.map((step, i) => h('span', { key: step.id, className: 'cx-row' },
          activityIcon(step.kind), actionLabel(step, true, t),
          suffix && h('span', { className: 'cx-note cx-secondary' }, '· ', suffix), !i && arrow)))
        : h('span', { className: 'cx-row' }, activityIcon('list'),
          h('span', { className: 'cx-heading' },
            !active.length ? title : row.omittedSteps ? t('activityTotal').replace('{n}', total) : t('agentSteps'),
            active.length ? h('span', { className: 'cx-note' }, '· ', t('activeCount').replace('{n}', active.length)) : null,
            omitted && h('span', { className: 'cx-note' }, '· ', omitted)),
          arrow)
      return h('div', { 'data-codex-activity': turn.turn },
        h('style', null, activityCSS),
        own ? h('button', { type: 'button', 'aria-expanded': open, 'aria-controls': listId,
          onClick: () => toggle(value => !value) }, header) : header,
        h('ol', {
          id: listId, ref: list, hidden: !open, 'aria-label': t('agentSteps'),
          tabIndex: details.length > 3 ? 0 : undefined,
          onScroll: ({ currentTarget: el }) => {
            follow.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 1
          },
        },
          details.map(step => h('li', { key: step.id, className: 'cx-row',
            style: { color: step.state === 'running' ? T.secondary : undefined } },
            activityIcon(step.kind, 14), actionLabel(step, false, t),
            step.state === 'completed'
              ? h('span', { role: 'img', 'aria-label': t('stepStateCompleted'), style: { display: 'flex' } }, activityIcon('check', 13))
              : h('span', { className: 'cx-note', style: { color: step.state === 'failed' ? T.error : T.label } },
                t(step.state === 'running' ? 'stepStateRunning' : 'stepStateFailed'))))),
        open && row.state === 'unknown' ? h('div', { className: 'cx-note' }, t('turnStateUnknown')) : null)
    }

    // Typography mirrors the system settings sections: 18/28/500 for the page
    // title (`GeneralSection.module.css:14-18`), 13/22/500 for a group title
    // (`:37-42`), 14/22 for a page-level description (`ModelsSection.module.css:22-27`).
    const pageTitle = { margin: 0, fontSize: 18, lineHeight: '28px', fontWeight: 500, color: T.label }
    const muted = { margin: '6px 0 0', fontSize: 12, lineHeight: '18px', color: T.tertiary }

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
        case 'settings/conflict': case 'conflict': case 'external-edit': return t('errorModelConflict')
        case 'models-context-changed': case 'models-catalog-changed': case 'dependent-cancelled': return t('errorModelCatalogChanged')
        case 'models-catalog-partial': return t('errorModelCatalogPartial')
        case 'models-catalog-stale': return t('errorModelCatalogStale')
        case 'models-catalog-empty': return t('errorModelCatalogEmpty')
        case 'models-read-failed': return t('errorModelReadFailed')
        case 'readonly': return t('errorModelReadOnly')
        case 'settings/forbidden': return t('errorModelForbidden')
        case 'stale-response': case 'unexpected-response': return t('errorModelUncertain')
        case 'last-model': return t('modelKeepOne')
        case 'dedicatedKeep': case 'dedicatedFailed': return t(error.code)
        case 'enable-confirmed-first': return t('enableConfirmedFirst')
        case 'catalogue-required': case 'no-confirmed-model': return t('modelsNeedFetch')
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
.dsh-cx023-cli-row, .dsh-cx030-choice { grid-template-columns: minmax(0, 1fr) auto; }
@container (max-width: 420px) {
  .dsh-cx030-choice { grid-template-columns: minmax(0, 1fr); }
  .dsh-cx030-choice > .dsh-cx023-side { justify-self: stretch; }
  .dsh-cx030-choice .dsh-cx023-input { width: 100%; }
}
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
    // The only editable draft is this pair. Never derive its source from a
    // session selection, the public model picker, or the previous witness.
    const isBuiltin = row => row.provider === 'codex-cli' && row.builtin === true
    function DelegationRows({ t, delegation, generation, writable, busy, protect, section, row, desc }) {
      const connection = useConnection(generation)
      const [view, setView] = React.useState()
      const [draft, setDraft] = React.useState()
      const [status, setStatus] = React.useState('loading')
      const request = React.useRef()
      const dirty = draft !== undefined
      const read = async () => {
        request.current?.abort()
        const ctl = request.current = new AbortController()
        setStatus('loading')
        setDraft(undefined)
        try {
          const next = await delegation(undefined, ctl.signal)
          if (ctl.signal.aborted) return
          if (typeof next?.selection?.model !== 'string' || !next.selection.model || !Array.isArray(next.candidates)) throw new Error('unavailable')
          setView(next)
          setStatus('ready')
          return next.selection.model
        } catch (error) {
          if (ctl.signal.aborted) return
          setView(undefined)
          setStatus(error?.code === 'remote-access/denied' ? 'dedicatedDenied' : 'dedicatedFailed')
        }
      }
      React.useEffect(() => {
        setView(undefined)
        setDraft(undefined)
        if (!connection) { setStatus('dedicatedFailed'); return }
        void read()
        return () => request.current?.abort()
      }, [connection, delegation])
      React.useEffect(() => {
        if (!connection || dirty || status !== 'ready' || busy) return
        const focus = () => { void read() }
        window.addEventListener('focus', focus)
        return () => window.removeEventListener('focus', focus)
      }, [connection, dirty, status, delegation, busy])

      // The shared model range and the dedicated default have different writers.
      // Keep the saved (not draft) choice protected. A different tab may have
      // promoted another model since this panel was opened.
      React.useEffect(() => {
        protect({
          model: status === 'dedicatedReload' ? draft?.model : view?.selection.model,
          pending: status === 'loading' || status === 'dedicatedSaving' || dirty,
          recheck: read,
        })
        return () => protect(undefined)
      }, [view, draft, status, delegation, connection, protect])

      const selection = draft ?? view?.selection
      const model = selection?.model
      const level = selection?.effort.kind === 'auto' ? 'auto' : selection?.effort.id
      const candidates = view?.candidates ?? []
      const target = candidates.find(item => item.id === model)
      const compatible = target && (level === 'auto' || target.efforts.includes(level))
      const editable = writable && view?.writable === true
      const locked = !connection || !editable || busy || status !== 'ready'
      const save = async () => {
        if (locked || !dirty || !compatible || request.current?.saving) return
        const ctl = request.current = new AbortController()
        ctl.saving = true
        setStatus('dedicatedSaving')
        try {
          const { context, revision } = view
          const result = await delegation({ context, revision, selection }, ctl.signal)
          if (ctl.signal.aborted) return
          if (result.status === 'applied') {
            setView({ ...view, selection, revision: result.revision, invalid: undefined })
            setDraft(undefined)
            setStatus('ready')
          } else {
            setStatus(result.status === 'reload-required' ? 'dedicatedReload'
              : result.status === 'conflict' || result.status === 'refresh' ? 'dedicatedConflict'
              : result.status === 'invalid' ? 'dedicatedFailed' : 'dedicatedUnknown')
          }
        } catch (error) {
          if (ctl.signal.aborted) return
          if (error?.code === 'remote-access/denied') {
            setDraft(undefined)
            setView(undefined)
            setStatus('dedicatedDenied')
          } else setStatus('dedicatedUnknown')
        } finally {
          if (request.current === ctl) request.current = undefined
        }
      }
      function choose(next) {
        const saved = view.selection
        setDraft(next.model === saved.model && next.effort.kind === saved.effort.kind
          && next.effort.id === saved.effort.id ? undefined : next)
      }
      const option = (id, text, disabled = false) => h('option', { key: id, value: id, disabled }, text)
      const field = (id, label, value, options, onChange, disabled = false) =>
        h('label', { className: 'dsh-cx023-row dsh-cx030-choice', style: row },
          h('span', { style: { fontSize: 14, fontWeight: 550 } }, label),
          h('span', { className: 'dsh-cx023-side' }, h('select', {
            className: 'dsh-cx023-input dsh-cx023-control', 'data-codex-choice': id, 'aria-label': label,
            style: { fontSize: 13, height: 32, padding: '0 8px', color: T.label, background: T.cardFill,
              border: T.hairline + ' solid ' + T.border, borderRadius: T.radiusSm, textOverflow: 'ellipsis' },
            value, disabled: disabled || locked, onChange: event => onChange(event.target.value),
          }, options)))
      const note = status !== 'ready' ? status : !target ? 'dedicatedInvalid'
        : !compatible ? 'dedicatedChoose' : dirty ? 'dedicatedDirty' : 'dedicatedActive'
      const warning = !['loading', 'dedicatedActive', 'dedicatedDirty', 'dedicatedSaving'].includes(note)
      return section(t('dedicated'), h('div', { 'data-codex-delegation': status },
        h('div', { style: desc }, t('dedicatedInfo')),
        view && field('model', t('dedicatedModel'), model, [
          !target && option(model, model, true),
          ...candidates.map(item => option(item.id, item.name && item.name !== item.id ? item.name + ' · ' + item.id : item.id)),
        ], value => choose({ model: value, effort: selection.effort })),
        view && field('effort', t('dedicatedEffort'), compatible ? level : '', [
          !compatible && option('', level + ' · ' + t('dedicatedEmpty'), true),
          option('auto', t('dedicatedAuto') + (target ? ' · ' + target.defaultEffort : '')),
          ...(target?.efforts ?? []).map(id => option(id, id)),
        ], value => choose({ model, effort: value === 'auto' ? { kind: 'auto' } : { kind: 'explicit', id: value } }), !target),
        h('div', { style: { display: 'flex', gap: 10, alignItems: 'center', paddingTop: 9 } },
          h('span', { role: 'status', style: { ...desc, flex: 1, color: warning ? T.error : T.secondary } },
            [view && !dirty && t(view.revision === 0 ? 'dedicatedFactory' : 'dedicatedSaved'),
              t(note), view && !editable && t('dedicatedReadonly')].filter(Boolean).join(' · ')),
          editable && h('button', { type: 'button', 'data-codex-save': true, className: 'dsh-cx023-button dsh-cx023-control',
            onClick: save, disabled: locked || !dirty || !compatible }, t('dedicatedSave')))),
        undefined, h('button', { type: 'button', 'data-codex-reload': true, className: 'dsh-cx023-link', onClick: read,
          disabled: !connection || status === 'dedicatedSaving' || status === 'loading' }, t('dedicatedRefresh')))
    }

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
      const unconfirmedId = instanceId + '-model-unconfirmed'
      const profileHelpId = instanceId + '-profile-help'
      const cliHelpId = instanceId + '-cli-help'
      const t = props.t ?? (key => key)
      const [, forceView] = React.useReducer(n => n + 1, 0)
      const [engine, setEngine] = React.useState(null)
      const composingRef = React.useRef(false)
      const blurPendingRef = React.useRef(false)
      const cancelPendingRef = React.useRef(false)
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
          liveDisplay: undefined, liveProofExpired: false, liveContextKey: undefined, liveToken: undefined, liveUsable: false,
          fetchFailure: undefined, refreshAnnouncementCount: undefined, pendingRefreshAnnouncement: undefined, lastModelErrorSig: undefined,
          legacyRecovery: undefined, legacyRestoreBusy: false, legacyRestoreError: undefined,
          modelPrepare: undefined,
          modelNotice: undefined,
          cliRestoreAttempt: undefined,
          cliRestoreResult: undefined,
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
        eng.contextKeyOf = contextKeyOf
        eng.host = runtime.bridge.createSettingsHost(props.settings, ROW_ID, props.modelScope)
        eng.getPublicIds = () => publicIdsOf(eng.controller?.getState().snapshot)
        const liveTtlMs = runtime.catalogClient?.DEFAULT_CATALOG_TTL_MS ?? 5_000
        const liveGate = typeof props.readCatalog === 'function' && runtime.catalogClient !== undefined
          ? new runtime.catalogClient.CatalogViewGate(Date.now, liveTtlMs) : undefined
        eng.catalogGate = liveGate
        // An edit can change builtin ownership without changing any public ID.
        const routesKeyOf = snapshot => {
          if (liveGate === undefined) return publicIdsOf(snapshot).join('|')
          const { routes, routeDefaultsVersion, disabledDefaultRoutes } = snapshot.value
          return JSON.stringify([routes, routeDefaultsVersion, disabledDefaultRoutes])
        }
        const liveView = () => liveGate === undefined ? undefined : liveGate.current(liveGate.connectionGen)
        const snapshotContext = snapshot => ({
          contextKey: snapshot === undefined ? undefined : contextKeyOf(snapshot),
          token: snapshot?.value?.refreshToken,
        })
        const liveContextIdentityMatches = snapshot => liveGate !== undefined && snapshot !== undefined
          && eng.liveContextKey === contextKeyOf(snapshot)
          && eng.liveToken === snapshot.value.refreshToken
        const liveContextMatches = snapshot => liveContextIdentityMatches(snapshot)
          && eng.liveProofExpired !== true
        const readRawLive = async () => {
          if (typeof props.readCatalog !== 'function') throw new Error('catalogue unavailable')
          let timer
          try {
            return await Promise.race([
              Promise.resolve().then(() => props.readCatalog()),
              new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('catalogue read timeout')), 2_000) }),
            ])
          } finally { if (timer !== undefined) clearTimeout(timer) }
        }
        const readLiveCatalog = async () => {
          if (liveGate === undefined) return undefined
          const gen = liveGate.connectionGen
          let raw
          try { raw = await readRawLive() } catch {
            if (gen === liveGate.connectionGen) liveGate.invalidate()
            return undefined
          }
          if (!alive || gen !== liveGate.connectionGen) return undefined
          const view = liveGate.accept(raw, gen)
          if (view === undefined) { liveGate.invalidate(); return undefined }
          return view
        }
        let liveExpiryTimer
        let liveReadPending
        let liveValidationPending
        let liveReadSeq = 0
        let liveEvidenceEpoch = 0
        const clearLiveExpiryTimer = () => {
          if (liveExpiryTimer !== undefined) { clearTimeout(liveExpiryTimer); liveExpiryTimer = undefined }
        }
        const dropLiveInventory = () => {
          clearLiveExpiryTimer()
          eng.liveDisplay = undefined
          eng.liveProofExpired = false
          eng.liveContextKey = undefined
          eng.liveToken = undefined
          eng.liveUsable = false
          eng.modelPrepare = undefined
          eng.modelNotice = undefined
          eng.knownIds = []; eng.confirmedIds = []
          eng.confirmedFull = false; eng.confirmedContextKey = undefined; eng.confirmedToken = undefined; eng.confirmedSelectionKey = undefined
          eng.evidenceValid = false
          eng.catalogPending = false
          eng.catalogStatus = 'idle'; eng.catalogError = false
        }
        const revokeLiveGateForContext = () => {
          liveReadSeq += 1
          liveEvidenceEpoch += 1
          liveReadPending = undefined
          clearLiveExpiryTimer()
          if (liveGate !== undefined) liveGate.invalidate()
        }
        const expireLiveProof = () => {
          clearLiveExpiryTimer()
          if (liveGate !== undefined) liveGate.expireProof()
          eng.liveProofExpired = true
          eng.catalogError = false
          const shownStatus = eng.liveDisplay?.view?.snapshot?.status
          eng.catalogStatus = shownStatus === undefined || shownStatus === 'ready' ? 'stale' : shownStatus
        }
        const CATALOG_MODEL_ERROR_CODES = ['models-context-changed', 'models-catalog-changed', 'models-read-failed', 'models-catalog-partial', 'models-catalog-stale', 'models-catalog-empty']
        const clearCatalogModelErrors = () => {
          if (eng.modelNotice !== undefined) eng.modelNotice = undefined
          const controller = eng.controller
          const error = controller?.getState().errors?.models
          if (controller !== undefined && error !== undefined && CATALOG_MODEL_ERROR_CODES.includes(error.code)) {
            try { controller.clearFieldError('models') } catch {}
          }
        }
        const applyLiveView = view => {
          clearLiveExpiryTimer()
          if (view === undefined) {
            // A real read failure, malformed source, revocation or disconnect
            // clears the live-derived display as well as the write proof.
            eng.liveDisplay = undefined; eng.liveProofExpired = false; eng.liveContextKey = undefined; eng.liveToken = undefined
            eng.catalogStatus = 'failed'; eng.catalogError = true; eng.evidenceValid = false; eng.confirmedFull = false; eng.confirmedIds = []; eng.knownIds = []; eng.liveUsable = false
            eng.confirmedContextKey = undefined; eng.confirmedToken = undefined; eng.confirmedSelectionKey = undefined
            clearCatalogModelErrors()
            return
          }
          const snap = view.snapshot
          if (snap.status === 'failed') {
            applyLiveView(undefined)
            return
          }
          const sets = runtime.controller.catalogSets(snap, [])
          const rows = snap.visibleRows.map(r => r.id)
          eng.knownIds = uniqueIds(rows)
          eng.confirmedIds = [...sets.visibleIds]
          eng.confirmedFull = sets.usableForConversion === true
          eng.evidenceValid = snap.fresh === true && snap.complete === true && snap.status === 'ready'
          eng.liveProofExpired = false
          const current = eng.controller?.getState().snapshot
          const { contextKey, token } = snapshotContext(current)
          eng.liveContextKey = contextKey
          eng.liveToken = token
          eng.confirmedContextKey = contextKey
          eng.confirmedToken = token
          eng.confirmedSelectionKey = current === undefined ? undefined : selectionKeyOf(current)
          eng.liveDisplay = { view, contextKey, token }
          const hasPublicChatRoute = snap.routes.some(route => route.provider !== 'codex-cli-agent' && route.mode === 'chat')
          eng.liveUsable = sets.usableForConversion === true && hasPublicChatRoute
          eng.catalogStatus = snap.status === 'ready' ? 'ready' : snap.status
          eng.catalogError = snap.status === 'failed'
          clearCatalogModelErrors()
          liveExpiryTimer = setTimeout(() => {
            if (!alive || liveGate === undefined) return
            if (liveGate.current(liveGate.connectionGen) === undefined) { expireLiveProof(); force() }
          }, liveTtlMs)
        }
        const refreshLiveCatalog = async () => {
          if (liveGate === undefined) return
          const start = snapshotContext(eng.controller?.getState().snapshot)
          const startGen = liveGate.connectionGen
          if (liveValidationPending !== undefined
            && liveValidationPending.gateGen === startGen && liveValidationPending.contextKey === start.contextKey && liveValidationPending.token === start.token) {
            const joinedSeq = liveReadSeq
            eng.catalogPending = true; force()
            try { await liveValidationPending.task } finally { if (alive && joinedSeq === liveReadSeq) { eng.catalogPending = false; force() } }
            return
          }
          if (liveReadPending !== undefined
            && liveReadPending.gateGen === startGen && liveReadPending.contextKey === start.contextKey && liveReadPending.token === start.token) {
            return liveReadPending.task
          }
          if (liveReadPending !== undefined) {
            liveReadSeq += 1; liveEvidenceEpoch += 1; liveReadPending = undefined
          }
          eng.catalogPending = true; force()
          const seq = ++liveReadSeq
          const evidenceEpoch = ++liveEvidenceEpoch
          const gen = liveGate.connectionGen
          const stillCurrentContext = () => {
            if (!alive || liveGate === undefined || gen !== liveGate.connectionGen || seq !== liveReadSeq) return false
            const now = snapshotContext(eng.controller?.getState().snapshot)
            return now.contextKey === start.contextKey && now.token === start.token
          }
          let pendingRecord
          let task
          task = (async () => {
            let view
            try {
              let raw
              let readFailed = false
              try { raw = await readRawLive() } catch { readFailed = true }
              if (!alive || gen !== liveGate.connectionGen || seq !== liveReadSeq || evidenceEpoch !== liveEvidenceEpoch) return
              if (!stillCurrentContext()) return
              const parsed = runtime.catalogClient.parseRemoteCatalogView(raw)
              if (readFailed || parsed === undefined || parsed.snapshot.status === 'failed') {
                liveGate.invalidate(); liveEvidenceEpoch += 1; applyLiveView(undefined)
                pendingRecord.outcome = 'read-failed'
                return
              }
              view = liveGate.accept(parsed, gen)
              if (view === undefined) { liveGate.invalidate(); liveEvidenceEpoch += 1; applyLiveView(undefined); pendingRecord.outcome = 'read-failed'; return }
              if (!alive || gen !== liveGate.connectionGen || seq !== liveReadSeq || evidenceEpoch !== liveEvidenceEpoch || !stillCurrentContext()) { view = undefined; return }
              applyLiveView(view)
              pendingRecord.outcome = 'applied'
            } finally {
              if (liveReadPending === pendingRecord) liveReadPending = undefined
              if (alive && seq === liveReadSeq) { eng.catalogPending = false; force() }
            }
          })()
          pendingRecord = { task, gateGen: gen, contextKey: start.contextKey, token: start.token, seq, outcome: 'pending' }
          liveReadPending = pendingRecord
          return task
        }
        const displayedLiveFor = snapshot => {
          const context = snapshotContext(snapshot)
          return eng.liveDisplay?.contextKey === context.contextKey && eng.liveDisplay?.token === context.token
            ? eng.liveDisplay.view : undefined
        }
        const catalogFailureCode = view => {
          if (view === undefined) return eng.catalogStatus === 'failed' ? 'models-read-failed' : 'models-catalog-changed'
          const snap = view.snapshot
          if (snap.status === 'failed') return 'models-read-failed'
          if (snap.status === 'empty' || snap.status === 'all-hidden') return 'models-catalog-empty'
          if (snap.status === 'stale') return 'models-catalog-stale'
          if (snap.status === 'partial' || snap.status === 'not-ready' || snap.status === 'refreshing') return 'models-catalog-partial'
          if (snap.status === 'ready') {
            if (snap.complete !== true) return 'models-catalog-partial'
            if (snap.fresh !== true) return 'models-catalog-stale'
          }
          return undefined
        }
        // Validate the actual target, not the original switch gesture. This covers
        // manual and conflict retries as well as restoration of an old allowlist.
        eng.protect = value => { eng.protection = value; force() }
        const checkRange = async (snapshot, target, view) => {
          const current = snapshot.value.models ?? []
          if (!target.length || (current.length && current.every(id => target.includes(id)))) return true
          if (!props.delegation) return true
          // Switches and retries already supply fresh catalogue evidence. Legacy
          // recovery must not infer a missing tool from an absent/stale panel.
          if (!view) {
            try { view = runtime.catalogClient.parseRemoteCatalogView(await readRawLive()) }
            catch { return 'dedicatedFailed' }
            if (!view) return 'dedicatedFailed'
          }
          const routes = view.routeState
          if (!view.snapshot.routes.some(row => row.provider === 'codex-cli')) return true
          if (routes && (!routes.registered.some(isBuiltin) || routes.dedicatedRegistered === false)) return true
          const guard = eng.protection
          if (!guard || guard.pending) return 'dedicatedFailed'
          const model = await guard.recheck()
          if (!model) return 'dedicatedFailed'
          if (current.length && !current.includes(model)) return true
          return target.includes(model) ? true : 'dedicatedKeep'
        }
        const toggleModelFromUi = async (id, desired) => {
          if (!alive || liveGate === undefined || typeof props.readCatalog !== 'function') return
          const session = eng.session
          if (!session || !session.active || session.controller !== eng.controller) return
          if (eng.modelPrepare !== undefined) return
          const controller = session.controller
          const before = controller.getState()
          const snapshot = before.snapshot
          if (snapshot === undefined || snapshot.writable !== true || before.pending.models === true) return
          const freshView = liveView()
          const baselineView = freshView ?? displayedLiveFor(snapshot)
          if (baselineView === undefined || baselineView.snapshot.status !== 'ready' || baselineView.snapshot.complete !== true || baselineView.snapshot.fresh !== true) return
          if (freshView !== undefined && liveContextMatches(snapshot) && eng.liveUsable === true) {
            controller.setModelEnabled(id, desired)
            return
          }
          if (eng.liveUsable !== true) return
          const gen = liveGate.connectionGen
          const epoch = eng.connectionGen
          const prepare = { id, desired, contextKey: contextKeyOf(snapshot), token: snapshot.value.refreshToken, selection: selectionKeyOf(snapshot), gen, epoch }
          eng.modelPrepare = prepare
          force()
          try {
            await refreshLiveCatalog()
            if (eng.modelPrepare !== prepare) return
            if (!alive || liveGate === undefined || eng.connectionGen !== epoch || eng.session !== session || !session.active) return
            const after = controller.getState()
            const current = after.snapshot
            if (current === undefined || current.writable !== true || after.pending.models === true) return
            if (contextKeyOf(current) !== prepare.contextKey || current.value.refreshToken !== prepare.token || selectionKeyOf(current) !== prepare.selection) return
            const view = liveView()
            if (liveGate.connectionGen !== gen) {
              if (view === undefined && eng.catalogStatus === 'failed') { eng.modelNotice = 'models-read-failed'; force() }
              return
            }
            if (view === undefined || !liveContextMatches(current) || !runtime.catalogClient.sameCatalogEvidence(baselineView, view)) {
              eng.modelNotice = view === undefined
                ? (eng.catalogStatus === 'failed' ? 'models-read-failed' : 'models-catalog-changed')
                : (catalogFailureCode(view) ?? 'models-catalog-changed')
              force()
              return
            }
            controller.setModelEnabled(id, desired)
          } finally {
            if (eng.modelPrepare === prepare) { eng.modelPrepare = undefined; force() }
          }
        }
        eng.toggleModel = toggleModelFromUi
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
        let syncCatalogContext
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
          // 8R-B: when the owner Remote is available, the legacy public catalogue
          // and localStorage cache paths are unreachable; only live Remote reads run.
          if (liveGate !== undefined) { void refreshLiveCatalog(); return }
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
          const snapshot = state.snapshot
          if (!snapshot) return
          // Even an empty table can inherit or remove a still-running builtin.
          const canLoadCatalog = liveGate !== undefined || publicIdsOf(snapshot).length > 0
          const routesKey = routesKeyOf(snapshot)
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
          // A live owner catalogue answer and its write proof belong to the
          // exact routes/CLI/token that requested it. Revoke them before any
          // refresh/recovery guard so a context-changing snapshot cannot leave
          // an old in-flight read pending to unlock the new context later.
          if ((contextChanged || tokenChanged) && liveGate !== undefined) {
            revokeLiveGateForContext()
            dropLiveInventory()
          }
          // Host catalogue reads are filtered by the persisted selection. Never
          // key them off optimistic state or transient lift/restore snapshots.
          if (state.refreshing || eng.refreshInFlight || eng.pendingRecovery) return
          eng.catalogRoutesKey = routesKey; eng.catalogCliKey = cliKey
          eng.catalogSelectionKey = selectionKey; eng.catalogTokenKey = token
          if (contextChanged) {
            if (liveGate === undefined) eng.catalogGen += 1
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
            if (canLoadCatalog) loadCatalog()
            return
          }
          if (tokenChanged) {
            // Another tab refreshed (or an external writer changed the token):
            // complete evidence belongs to the previous generation and must
            // not authorize normalization. Re-confirm the current selection
            // quietly once the foreign transaction is no longer pending.
            if (liveGate === undefined) eng.catalogGen += 1
            eng.refreshAnnouncementCount = undefined; eng.pendingRefreshAnnouncement = undefined
            eng.fetchFailure = undefined
            const staleModelError = session.controller.getState().errors?.models
            if (staleModelError !== undefined && staleModelError.code !== 'models-context-changed') {
              try { session.controller.clearFieldError('models') } catch {}
            }
            if (liveGate === undefined) invalidateEvidence()
            if (canLoadCatalog) loadCatalog()
            else { eng.catalogPending = false; eng.catalogStatus = 'idle'; eng.catalogError = false }
            return
          }
          if (selectionChanged && publicIdsOf(snapshot).length > 0) {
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
            const key = `dsh-codexcli-refresh:${ROW_ID}:${token}`
            const legacyKey = `dsh-codexcli.pending.${ROW_ID}`
            const raw = storage.getItem(key)
            const legacyRaw = storage.getItem(legacyKey)
            if (raw !== null) {
              const parsed = JSON.parse(raw)
              if (parsed !== null && typeof parsed === 'object' && parsed.completed === true) return { kind: 'none' }
              const marker = runtime.refresh.parseMarker(parsed)
              if (marker === undefined || marker.ns !== ROW_ID || marker.token !== token) return { kind: 'unreadable' }
              if (legacyRaw !== null) {
                let legacyParsed
                try { legacyParsed = JSON.parse(legacyRaw) } catch { return { kind: 'conflict' } }
                if (legacyParsed !== null && typeof legacyParsed === 'object' && legacyParsed.completed === true) {
                  // A completed new-format tombstone suppresses legacy; a legacy tombstone beside a live new marker is harmless.
                } else {
                  const legacy = runtime.refresh.parseLegacyMarker(legacyParsed, ROW_ID)
                  if (legacy === undefined) return { kind: 'conflict' }
                  if (legacy.token === token) {
                    const sameTarget = legacy.previousModels.length === marker.previousModels.length
                      && legacy.previousModels.every((id, index) => id === marker.previousModels[index])
                    if (!sameTarget) return { kind: 'conflict' }
                  }
                }
              }
              return { kind: 'found', marker, key, raw, source: 'new', started: marker.started }
            }
            if (legacyRaw !== null) {
              const parsed = JSON.parse(legacyRaw)
              if (parsed !== null && typeof parsed === 'object' && parsed.completed === true) return { kind: 'none' }
              const legacy = runtime.refresh.parseLegacyMarker(parsed, ROW_ID)
              if (legacy === undefined) return { kind: 'unreadable' }
              if (legacy.token !== token) return { kind: 'none' }
              return { kind: 'found', marker: legacy, key: legacyKey, raw: legacyRaw, source: 'legacy', started: legacy.started }
            }
          } catch { return { kind: 'unreadable' } }
          return { kind: 'none' }
        }
        // Read-only history hint. It never locks settings, never assumes All was
        // an accident and never removes or replaces a marker. Only an explicit
        // click runs restoreLegacy below.
        const updateLegacyHint = snapshot => {
          let next
          const models = snapshot?.value?.models
          if (snapshot !== undefined && Array.isArray(models) && models.length === 0 && snapshot.modelsOrigin === 'explicit') {
            const found = markerForLift(snapshot)
            if (found.kind === 'found' && found.marker.previousModels.length > 0) {
              next = {
                ns: ROW_ID, key: found.key, token: found.marker.token, prevModels: [...found.marker.previousModels],
                previousModels: [...found.marker.previousModels], revision: snapshot.revision,
                contextKey: contextKeyOf(snapshot), connectionGen: eng.connectionGen,
                raw: found.raw, source: found.source, started: found.started,
              }
            }
          }
          const prev = eng.legacyRecovery
          const unchanged = prev === undefined && next === undefined
            || prev !== undefined && next !== undefined && prev.key === next.key && prev.token === next.token
              && prev.revision === next.revision && prev.contextKey === next.contextKey
              && prev.connectionGen === next.connectionGen && prev.ns === next.ns
              && prev.raw === next.raw && prev.source === next.source && prev.started === next.started
              && prev.previousModels.length === next.previousModels.length
              && prev.previousModels.every((id, index) => id === next.previousModels[index])
          if (!unchanged) {
            eng.legacyRecovery = next
            if (!eng.legacyRestoreBusy) eng.legacyRestoreError = undefined
          }
        }
        const onStateChange = () => {
          if (!alive) return
          const session = eng.session
          if (session !== undefined && session.active && session.controller === eng.controller) {
            const state = session.controller.getState()
            if (state.status === 'ready' && state.snapshot !== undefined) {
              const models = state.snapshot.value.models
              if (Array.isArray(models) && models.length > 0 && !eng.pendingRecovery && !eng.foreignLift) eng.lastStableModels = [...models]
              updateLegacyHint(state.snapshot)
            }
            const latestState = session.controller.getState()
            if (eng.modelPrepare !== undefined && latestState.snapshot !== undefined
              && (latestState.snapshot.writable !== true || selectionKeyOf(latestState.snapshot) !== eng.modelPrepare.selection)) {
              eng.modelPrepare = undefined
            }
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
            const cliStateNow = latestState.status === 'ready' && latestState.snapshot?.cliOrigin !== undefined
              ? runtime.controller.cliRestoreKind(latestState.snapshot) : undefined
            if (eng.cliRestoreAttempt !== undefined) {
              const attempt = eng.cliRestoreAttempt
              if (latestState.pending.cli === true) attempt.sawPending = true
              if (attempt.sawPending && session.controller.cliRestoreSerial > attempt.baseSerial && latestState.errors?.cli === undefined) {
                eng.cliRestoreAttempt = undefined
                if (cliStateNow === 'base-value') eng.cliRestoreResult = 'base-value'
              } else if (attempt.sawPending && latestState.pending.cli !== true) {
                eng.cliRestoreAttempt = undefined
              }
            }
            if (eng.cliRestoreResult !== undefined
              && (cliStateNow !== 'base-value' || latestState.errors?.cli !== undefined || latestState.cliDraft !== undefined)) {
              eng.cliRestoreResult = undefined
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
                session.controller.acceptExternal(reply.value)
                updateLegacyHint(session.controller.getState().snapshot)
              }
            } while (alive && session.active && session === eng.session && session.pendingPull)
          } finally {
            if (session === eng.session) session.pulling = false
          }
        }
        // Explicit legacy marker recovery: the only model-scope write allowed in 8S.
        // It binds the revision, connection/session, namespace, token, marker content
        // and proposed list that the user actually saw. Any change cancels; a failed
        // or unknown reply only re-reads and never retries with a newer revision.
        const restoreLegacy = async legacy => {
          const session = eng.session
          if (!alive || !session || !session.active || session.controller !== eng.controller || eng.legacyRestoreBusy || legacy === undefined) return
          if (legacy.ns !== ROW_ID || legacy.connectionGen !== eng.connectionGen || legacy.contextKey !== contextKeyOf(session.controller.getState().snapshot)) return
          eng.legacyRestoreBusy = true
          eng.legacyRestoreError = undefined
          force()
          try {
            const result = await session.controller.withExclusive(async io => {
              let current
              try { current = await io.describe() } catch { return { kind: 'unknown' } }
              if (!alive || !session.active || session !== eng.session) return { kind: 'stale' }
              if (current.ns !== legacy.ns || current.revision !== legacy.revision || current.value.refreshToken !== legacy.token
                || contextKeyOf(current) !== legacy.contextKey
                || current.modelsOrigin !== 'explicit' || !Array.isArray(current.value.models) || current.value.models.length !== 0) return { kind: 'stale' }
              const allowed = await checkRange(current, legacy.previousModels)
              if (allowed !== true) return { kind: 'protected', reason: allowed }
              if (!alive || !session.active || session !== eng.session || legacy.connectionGen !== eng.connectionGen) return { kind: 'stale' }
              const marker = markerForLift(current)
              if (marker.kind !== 'found' || marker.key !== legacy.key || marker.raw !== legacy.raw || marker.source !== legacy.source
                || marker.marker.token !== legacy.token
                || marker.marker.previousModels.length !== legacy.previousModels.length
                || !marker.marker.previousModels.every((id, index) => id === legacy.previousModels[index])) return { kind: 'stale' }
              let reply
              try { reply = await io.mutate([{ op: 'set', path: ['models'], value: [...legacy.previousModels] }], legacy.revision) }
              catch { reply = { ok: false, error: { code: 'transport/unknown' } } }
              if (reply.ok) return { kind: 'ok' }
              if (reply.error?.code === 'settings/conflict' || reply.error?.code === 'settings/invalid-revision') {
                try { await io.describe() } catch { /* keep last readable snapshot */ }
                return { kind: 'conflict' }
              }
              // Unknown acknowledgement/transport: reconcile by reading only.
              try { await io.describe() } catch { /* keep last readable snapshot */ }
              return { kind: 'unknown' }
            })
            if (!alive || !session.active || session !== eng.session) return
            if (result.kind === 'ok') eng.legacyRestoreError = undefined
            else if (result.kind === 'protected') eng.legacyRestoreError = result.reason
            else if (result.kind === 'stale' || result.kind === 'conflict') eng.legacyRestoreError = 'legacyRestoreStale'
            else eng.legacyRestoreError = 'legacyRestoreUnknown'
          } catch {
            if (alive && session.active && session === eng.session) {
              eng.legacyRestoreError = 'legacyRestoreUnknown'
              // Best effort read-only reconciliation after a thrown transport failure.
              try {
                const reply = await eng.host.describe()
                if (reply?.ok === true && alive && session.active && session === eng.session) session.controller.acceptExternal(reply.value)
              } catch { /* pull/reconnect will reconcile later */ }
              if (alive && session === eng.session) eng.legacyRestoreError = 'legacyRestoreUnknown'
            }
          } finally {
            if (alive && eng.session === session) {
              updateLegacyHint(eng.session?.controller?.getState().snapshot)
              eng.legacyRestoreBusy = false
              force()
            }
          }
        }
        eng.restoreLegacy = restoreLegacy
        const startSession = session => {
          if (session.startPending !== undefined) return session.startPending
          const task = session.controller.start().then(() => {
            if (!alive || !session.active || session !== eng.session) return
            if (session.controller.getState().status !== 'ready') return
            const initialSnap = session.controller.getState().snapshot
            if (initialSnap !== undefined && eng.catalogRoutesKey === undefined) {
              eng.catalogRoutesKey = routesKeyOf(initialSnap)
              eng.catalogCliKey = initialSnap.value.codexBin ?? null
              eng.catalogSelectionKey = selectionKeyOf(initialSnap)
              eng.catalogTokenKey = initialSnap.value.refreshToken
            }
            updateLegacyHint(initialSnap)
            syncCatalogContext()
            if (liveGate !== undefined) void refreshLiveCatalog()
            else if (initialSnap !== undefined && publicIdsOf(initialSnap).length > 0) loadCatalog()
            if (session.pullAfterReady) { session.pullAfterReady = false; void pull() }
          })
          session.startPending = task
          void task.finally(() => { if (session.startPending === task) session.startPending = undefined })
          return task
        }
        eng.retryStart = () => { const session = eng.session; if (session !== undefined && session.active) startSession(session) }
        const createSession = () => {
          const session = { active: true, controller: undefined, coordinator: undefined, pulling: false, pendingPull: false, pullAfterReady: false, startPending: undefined }
          const controller = new runtime.controller.SettingsController(eng.host, {
            ns: ROW_ID, onChange: onStateChange,
            getCatalogInfo: () => {
              const current = eng.controller?.getState().snapshot
              const context = current === undefined ? undefined : contextKeyOf(current)
              const view = liveView()
              if (view !== undefined && liveContextMatches(current)) return runtime.controller.catalogInfoFromSnapshot(view.snapshot)
              const displayed = current === undefined ? undefined : displayedLiveFor(current)
              if (displayed !== undefined && liveContextIdentityMatches(current)
                && displayed.snapshot.status === 'ready' && displayed.snapshot.complete === true && displayed.snapshot.fresh === true) {
                return runtime.controller.catalogInfoFromSnapshot(displayed.snapshot)
              }
              // No live owner Remote evidence: retain the 8S read-only refusal.
              return { ids: [], full: false, generation: eng.catalogGen, ...(context === undefined ? {} : { contextKey: context }) }
            },
            validateModels: (snapshot, target, baseline, proof) => {
              if (liveGate === undefined) return false
              if (!liveContextIdentityMatches(snapshot)) return 'models-context-changed'
              const view = liveView() ?? displayedLiveFor(snapshot)
              const failure = catalogFailureCode(view)
              if (failure !== undefined) return failure
              const info = runtime.controller.catalogInfoFromSnapshot(view.snapshot)
              const verdict = runtime.controller.validateCatalogToggleProof(info, snapshot, target, baseline, proof)
              return verdict === true ? true : verdict
            },
            validateModelsAsync: async (snapshot, target, baseline, proof) => {
              if (liveGate === undefined || typeof props.readCatalog !== 'function') return 'models-context-changed'
              if (!liveContextIdentityMatches(snapshot)) return 'models-context-changed'
              const previous = liveView() ?? displayedLiveFor(snapshot)
              const previousFailure = catalogFailureCode(previous)
              if (previousFailure !== undefined) return previousFailure
              const gen = liveGate.connectionGen
              const start = snapshotContext(snapshot)
              const contextCurrent = () => {
                if (!alive || liveGate === undefined || gen !== liveGate.connectionGen) return false
                const latest = eng.controller?.getState().snapshot
                if (latest === undefined) return false
                const now = snapshotContext(latest)
                return now.contextKey === start.contextKey && now.token === start.token
              }
              const validateAgainst = async view => {
                const failure = catalogFailureCode(view)
                if (failure !== undefined) return failure
                if (!runtime.catalogClient.sameCatalogEvidence(previous, view)) return 'models-catalog-changed'
                const info = runtime.controller.catalogInfoFromSnapshot(view.snapshot)
                const verdict = runtime.controller.validateCatalogToggleProof(info, snapshot, target, baseline, proof)
                if (verdict !== true) return verdict
                const epoch = liveEvidenceEpoch
                const allowed = await checkRange(snapshot, target, view)
                return contextCurrent() && epoch === liveEvidenceEpoch ? allowed : 'models-context-changed'
              }
              // A same-context refresh is already reading the catalogue: wait for
              // that fresh read instead of starting a competing read that would
              // invalidate it. The refresh itself owns display/proof application.
              if (liveReadPending !== undefined
                && liveReadPending.gateGen === gen && liveReadPending.contextKey === start.contextKey && liveReadPending.token === start.token) {
                const joined = liveReadPending
                await joined.task
                if (joined.outcome === 'read-failed') return 'models-read-failed'
                if (!contextCurrent()) return 'models-context-changed'
                const latest = eng.controller?.getState().snapshot
                if (!liveContextIdentityMatches(latest)) return 'models-context-changed'
                return validateAgainst(liveView())
              }
              // This validation owns the fresh read. A manual refresh starting
              // meanwhile joins this task instead of superseding it.
              const proofEpoch = ++liveEvidenceEpoch
              const requestCurrent = () => contextCurrent() && proofEpoch === liveEvidenceEpoch
              const task = (async () => {
                let raw
                let readFailed = false
                try { raw = await readRawLive() } catch { readFailed = true }
                // A newer proof/display read or a connection/source change owns the
                // live view now: discard this request's result without clearing it.
                if (!requestCurrent()) return 'models-context-changed'
                const latest = eng.controller?.getState().snapshot
                if (!liveContextIdentityMatches(latest)) return 'models-context-changed'
                const parsed = readFailed ? undefined : runtime.catalogClient.parseRemoteCatalogView(raw)
                // Same-source failure clear is independent of proof freshness: a failed
                // DTO or throw crossing TTL is still a real failure for the current request.
                if (readFailed || parsed === undefined || parsed.snapshot.status === 'failed') {
                  liveGate.invalidate(); liveEvidenceEpoch += 1; applyLiveView(undefined); force()
                  return 'models-read-failed'
                }
                const current = liveGate.accept(parsed, gen)
                if (current === undefined) { liveGate.invalidate(); liveEvidenceEpoch += 1; applyLiveView(undefined); force(); return 'models-context-changed' }
                const failure = catalogFailureCode(current)
                if (failure !== undefined) { applyLiveView(current); force(); return failure }
                // A natural local TTL expiry while this request-owned read is in flight
                // does not invalidate same-evidence proof. Changed evidence updates the
                // displayed catalogue but still refuses this write.
                if (!runtime.catalogClient.sameCatalogEvidence(previous, parsed)) {
                  applyLiveView(current); force()
                  return 'models-catalog-changed'
                }
                applyLiveView(current); force()
                return validateAgainst(current)
              })()
              liveValidationPending = { gateGen: gen, contextKey: start.contextKey, token: start.token, task }
              try { return await task } finally { if (liveValidationPending?.task === task) liveValidationPending = undefined }
            },
          })
          const coordinator = new runtime.coordinator.SettingsRefreshCoordinator(controller, storage, makeCatalog(), { ns: ROW_ID })
          session.controller = controller; session.coordinator = coordinator
          eng.session = session; eng.controller = controller; eng.coordinator = coordinator
          return session
        }
        const resetSession = () => {
          if (!alive) return
          eng.connectionGen += 1
          eng.catalogGen += 1
          if (liveExpiryTimer !== undefined) { clearTimeout(liveExpiryTimer); liveExpiryTimer = undefined }
          if (eng.catalogGate !== undefined) eng.catalogGate.invalidate()
          liveReadSeq += 1; liveEvidenceEpoch += 1; liveReadPending = undefined; liveValidationPending = undefined; eng.catalogPending = false
          eng.liveDisplay = undefined; eng.liveProofExpired = false; eng.liveContextKey = undefined; eng.liveToken = undefined; eng.liveUsable = false
          eng.knownIds = []; eng.confirmedIds = []; eng.catalogError = false
          eng.catalogRoutesKey = undefined; eng.catalogCliKey = undefined; eng.catalogSelectionKey = undefined; eng.catalogTokenKey = undefined
          eng.heldModels = undefined; eng.lastOutcome = undefined; eng.recoveryNotice = false
          eng.pendingRecovery = false; eng.refreshInFlight = false; eng.recoveryCheckInFlight = false; eng.foreignLift = false; eng.lastStableModels = []
          eng.confirmedFull = false; eng.confirmedContextKey = undefined; eng.confirmedToken = undefined; eng.confirmedSelectionKey = undefined; eng.catalogPending = false; eng.catalogStatus = 'idle'
          eng.refreshConnGen = undefined; eng.refreshContextKey = undefined
          eng.fetchFailure = undefined; eng.refreshAnnouncementCount = undefined; eng.pendingRefreshAnnouncement = undefined; eng.lastModelErrorSig = undefined
          eng.legacyRecovery = undefined; eng.legacyRestoreBusy = false; eng.legacyRestoreError = undefined
          eng.modelPrepare = undefined
          eng.modelNotice = undefined
          eng.cliRestoreAttempt = undefined
          eng.cliRestoreResult = undefined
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
        // Deliberately inert: the button is disabled and this handler never
        // invokes coordinator refresh, a lock, catalogue read, marker or mutation.
        const runRefresh = () => { if (liveGate !== undefined) { void refreshLiveCatalog() } }
        eng.runRefresh = runRefresh
        const initial = createSession()
        setEngine(eng)
        startSession(initial)
        return () => {
          alive = false
          if (liveExpiryTimer !== undefined) clearTimeout(liveExpiryTimer)
          liveEvidenceEpoch += 1
          if (eng.catalogGate !== undefined) eng.catalogGate.invalidate()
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
      const protection = engine.protection
      const state = controller.getState()
      const liveGate = engine.catalogGate
      const p = { padding: '18px 0', color: T.label }
      if (state.status === 'loading' || state.status === 'idle') return frame(h('div', { style: p, role: 'status' }, t('loading')))
      if (state.status === 'failed' || state.snapshot === undefined) return frame(h('div', { style: { ...p, color: T.error }, role: 'alert' }, h('div', null, t('failed')), h('button', { type: 'button', className: 'dsh-cx023-control dsh-cx023-button', 'data-dsh-cx-start-retry': true, style: { marginTop: 10 }, onClick: () => { if (typeof engine.retryStart === 'function') engine.retryStart() } }, t('retry'))))
      const snapshot = state.snapshot
      const liveView = liveGate === undefined ? undefined : liveGate.current(liveGate.connectionGen)
      const snapshotContextKey = engine.contextKeyOf === undefined ? undefined : engine.contextKeyOf(snapshot)
      const snapshotToken = snapshot.value.refreshToken
      const displayedLive = liveGate !== undefined && engine.liveDisplay !== undefined
        && engine.liveDisplay.contextKey === snapshotContextKey && engine.liveDisplay.token === snapshotToken
        ? engine.liveDisplay.view : undefined
      const shownLiveView = liveView !== undefined ? liveView : displayedLive
      const liveContextMatches = engine.liveProofExpired !== true
        && engine.liveContextKey === snapshotContextKey && engine.liveToken === snapshotToken
      const liveTrusted = liveView !== undefined && liveContextMatches
        && liveView.snapshot.status === 'ready' && liveView.snapshot.complete === true && liveView.snapshot.fresh === true
      const displayContextMatches = engine.liveContextKey === snapshotContextKey && engine.liveToken === snapshotToken
      const displayTrusted = liveGate !== undefined && shownLiveView !== undefined && displayContextMatches
        && shownLiveView.snapshot.status === 'ready' && shownLiveView.snapshot.complete === true && shownLiveView.snapshot.fresh === true
        && engine.liveUsable === true
      const effectiveCli = typeof snapshot.value.codexBin === 'string' ? snapshot.value.codexBin.trim() : ''
      const cliSourceKey = effectiveCli === '' || !/[/\\]/.test(effectiveCli) ? 'path' : 'custom'
      const cliVersion = shownLiveView !== undefined && displayContextMatches ? shownLiveView.cliVersion : undefined
      const cliInfoText = `${cliVersion === undefined ? t('cliVersionUnconfirmed') : t('cliVersionKnown').replace('{version}', cliVersion)} · ${t('cliSourceLabel')} ${t(cliSourceKey === 'path' ? 'cliSourcePath' : 'cliSourceCustom')}`
      const routeState = shownLiveView?.routeState
      const registeredRows = Array.isArray(routeState?.registered) ? routeState.registered : []
      const builtin = registeredRows.find(isBuiltin)
      const routes = { ...snapshot.value.routes }
      const planned = routeState?.builtinPlanned
      // Only the host can distinguish inheritance from an explicit empty map
      // and prove the legacy rows are factory defaults. Keep unrelated routes.
      if (builtin && planned === true) {
        delete routes['codex-cli-chat']
        delete routes['codex-cli-work']
        delete routes['codex-cli-agent']
        routes[builtin.provider] = builtin
      }
      const routeRank = id => id === 'codex-cli' ? 0 : id === 'codex-cli-work' ? 1 : id === 'codex-cli-agent' ? 2 : 3
      const entries = Object.entries(routes).sort(([left], [right]) => routeRank(left) - routeRank(right))
      const rejectedRows = Array.isArray(routeState?.rejected) ? routeState.rejected : []
      const legacyMapped = routes['codex-cli-chat'] !== undefined && (routes['codex-cli-chat']?.mode ?? 'chat') === 'chat'
        && !routes['codex-cli-work'] && !registeredRows.some(row => row.provider === 'codex-cli-chat')
        && !rejectedRows.some(row => row.provider === 'codex-cli-chat')
        && registeredRows.some(row => row.provider === 'codex-cli-work')
      const runtimeText = (id, route) => {
        if (routeState === undefined) return t('routeRuntimeUnverified')
        const rejected = rejectedRows.find(row => row.provider === id)
        if (rejected !== undefined) return `${t('routeRuntimeRejected')} · ${rejected.reason}`
        if (id === 'codex-cli-chat' && legacyMapped) {
          const mapped = registeredRows.find(row => row.provider === 'codex-cli-work')
          if (mapped !== undefined) return `${t('routeRuntimeAliasWork')} · ${mapped.displayName}`
        }
        const actual = registeredRows.find(row => row.provider === id)
        if (actual !== undefined) {
          const configuredMode = route?.mode ?? (id === 'codex-cli-agent' ? 'agent' : 'chat')
          const same = actual.mode === configuredMode && actual.displayName === route?.displayName
            && (id !== 'codex-cli' || planned === undefined || planned === isBuiltin(actual))
          return same ? t('routeRuntimeRegistered') : `${t('routeRuntimePending')} · ${actual.displayName} / ${actual.mode}`
        }
        return t('routeRuntimePending')
      }
      const removedRows = registeredRows.filter(row => routes[row.provider] === undefined && !(legacyMapped && row.provider === 'codex-cli-work'))
      const desc = { color: T.secondary, fontSize: 12, lineHeight: '18px', marginTop: 3 }
      const row = { alignItems: 'center', padding: '13px 0', borderBottom: `${T.hairline} solid ${T.border}` }
      const routeRows = entries.length === 0
        ? h('p', { style: desc }, t('routesEmpty'))
        : entries.map(([id, route]) => {
          return h('div', { key: id, className: 'dsh-cx023-row', style: row },
            h('div', { style: { minWidth: 0 } }, h('div', { style: { fontSize: 14, fontWeight: 550 } }, h('span', { style: { marginRight: 8 } }, route?.displayName ?? id), h('code', { style: { fontSize: 11.5, color: T.tertiary, fontFamily: T.code } }, id)),
              h('div', { style: desc }, rejectedRows.some(candidate => candidate.provider === id) ? `${t('routeRuntimeRejected')} · ${id === 'codex-cli-agent' ? 'reserved-agent-mode' : 'legacy-route-conflict'}` : t(id === builtin?.provider && planned !== false ? 'routeUnifiedHelp' : id === 'codex-cli-agent' && !rejectedRows.some(candidate => candidate.provider === id) ? 'routeAgentHelp' : route?.mode === 'agent' ? 'routeDelegatedOnlyHelp' : id === 'codex-cli-work' || (id === 'codex-cli-chat' && legacyMapped) ? 'routeWorkHelp' : 'routeCustomHelp'))),
            h('div', { style: { textAlign: 'end', fontSize: 11, color: T.tertiary } }, h('div', null, t('configured')), h('div', { 'data-dsh-cx-runtime': id }, runtimeText(id, route))))
        })
      const removedNodes = removedRows.map(row => h('div', { key: `runtime-${row.provider}`, className: 'dsh-cx023-row', style: row }, h('div', null, h('div', { style: { fontSize: 14, fontWeight: 550 } }, row.displayName, ' ', h('code', { style: { fontSize: 11.5, color: T.tertiary } }, row.provider)), h('div', { style: desc }, `${t('routeRuntimeRemoved')} · ${row.mode}`)), h('span', { style: { fontSize: 11, color: T.tertiary } }, row.mode)))
      const allRouteNodes = Array.isArray(routeRows) ? [...routeRows, ...removedNodes] : [routeRows, ...removedNodes]
      const publicIds = engine.getPublicIds()
      const hasPublicRoute = routeState !== undefined ? registeredRows.some(row => row.provider !== 'codex-cli-agent' && row.mode === 'chat') : publicIds.length > 0
      const writable = snapshot.writable === true
      const snapshotModels = Array.isArray(snapshot.value.models) ? snapshot.value.models : []
      // 8S: show the persisted configuration exactly; no held/lifted/optimistic
      // model selection is painted over it.
      const modelIds = snapshotModels
      const unrestricted = modelIds.length === 0
      // Stable inventory rows (never re-ordered or removed by ordinary toggles).
      const rowIds = [...new Set([...(shownLiveView !== undefined ? shownLiveView.snapshot.visibleRows.map(r => r.id) : engine.knownIds), ...modelIds])]
      const isOn = id => unrestricted ? true : modelIds.includes(id)
      const catalogFailed = engine.catalogStatus === 'failed'
      const refreshUnavailable = liveGate === undefined
      const modelsBusy = state.refreshing || engine.refreshInFlight || engine.recoveryCheckInFlight || engine.catalogPending === true || engine.modelPrepare !== undefined
      const fullEvidence = engine.evidenceValid === true && engine.confirmedFull === true
      // Healthy display evidence keeps switches usable after the local proof TTL;
      // a click revalidates before writing. Real failure/stale/partial/revoked
      // views clear displayTrusted and keep the read-only fallback.
      const modelsLocked = !(writable && displayTrusted)
      const modelsSaving = state.pending.models === true
      const modelsChecking = engine.modelPrepare !== undefined
      const modelsPending = modelsSaving || modelsChecking
      const pendingReason = modelsChecking ? t('modelChecking') : modelsSaving ? t('modelSaving') : undefined
      const modelSwitchesLocked = modelsLocked || modelsPending || protection?.pending === true
      const profileOn = state.optimistic.profile !== undefined ? Boolean(state.optimistic.profile) : Boolean(snapshot.value.injectThirdPartyProfile)
      const cli = state.cliDraft !== undefined ? state.cliDraft : (snapshot.value.codexBin ?? '')
      const cliRestoreState = snapshot.cliOrigin === undefined ? 'unknown' : SETTINGS_RUNTIME.controller.cliRestoreKind(snapshot)
      const cliHasDraft = state.cliDraft !== undefined && state.pending.cli !== true
      const cliStatusText = engine.cliRestoreResult === 'base-value' && cliRestoreState === 'base-value' && state.errors.cli === undefined
        ? t('cliBaseRestoredNote')
        : cliRestoreState === 'inherited' ? t('cliInheritedNote')
        : cliRestoreState === 'base-value' ? t('cliBaseValueNote')
        : cliRestoreState === 'explicit' ? t('cliExplicitNote')
        : t('cliUnknownNote')
      const cliRestoreLabel = cliRestoreState === 'base-value' ? t('tryRestoreInherited') : t('restoreBaseValue')
      const restoreCli = () => {
        if (!writable) return
        engine.cliRestoreResult = undefined
        engine.cliRestoreAttempt = { baseSerial: controller.cliRestoreSerial, sawPending: false }
        controller.restoreCliInherited()
        forceView()
      }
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
        const retryTarget = state.retry.cli
        const retryDraft = state.cliDraft === undefined ? undefined : state.cliDraft.trim()
        const cliRetryCurrent = retryTarget === undefined ? true
          : retryTarget === null ? state.cliDraft === undefined : retryDraft === undefined || retryDraft === retryTarget
        const canRetry = state.retry[field] !== undefined && writable && field !== 'models' && (field !== 'cli' || cliRetryCurrent)
        return h('div', { 'data-field-error': field, style: { marginTop: 6, color: T.error, fontSize: 12, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
          h('span', null, v023ErrorText(t, error)),
          canRetry ? h('button', { type: 'button', className: 'dsh-cx023-control dsh-cx023-button', onClick: () => controller.retry(field) }, t('retry')) : null)
      }
      const pending = field => state.pending[field] ? h('span', { style: { marginLeft: 8, fontSize: 11, color: T.tertiary } }, t('pendingWrite')) : null
      const fieldLabel = field => t(field === 'profile' ? 'fieldProfile' : field === 'models' ? 'fieldModels' : 'fieldCli')
      const errorSummary = Object.entries(state.errors).map(([field, error]) => `${fieldLabel(field)}: ${field === 'models' ? modelErrorText(t, error) : v023ErrorText(t, error)}`).join(' · ')
      const srOnly = { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 }
      const refreshTitle = liveGate === undefined ? t('modelsTemporarilyReadOnly') : t('fetchModels')
      const commitCli = (explicit = true) => { if (writable) controller.commitCli(explicit) }
      const collapsible = rowIds.length > 12
      const shownIds = collapsible && !engine.modelsExpanded ? rowIds.slice(0, 8) : rowIds
      const listId = listIdRef.current
      const canRefreshLive = liveGate !== undefined && !modelsBusy
      const refreshButton = h('button', {
        type: 'button', className: 'dsh-cx023-control dsh-cx023-button', 'data-dsh-cx-refresh': true,
        disabled: !canRefreshLive,
        'aria-busy': modelsBusy ? 'true' : undefined,
        ...(canRefreshLive ? {} : { 'aria-disabled': 'true' }),
        title: refreshTitle,
        'aria-describedby': modelsHelpId,
        onClick: () => { if (canRefreshLive) engine.runRefresh() },
      }, t('fetchModels'))
      const modelFieldError = engine.modelNotice !== undefined ? { code: engine.modelNotice } : state.errors.models
      const modelsErrorView = (() => {
        if (!hasPublicRoute) return null
        if (modelFieldError !== undefined) return { text: modelErrorText(t, modelFieldError), error: true, kind: 'write' }
        return null
      })()
      const routeNote = routeState !== undefined
        ? (registeredRows.length === 0 ? t('modelsNoRegisteredRoutes') : !hasPublicRoute ? t('modelsDelegatedOnly') : undefined)
        : entries.length === 0 ? t('modelsNoRoutes') : !hasPublicRoute ? t('modelsDelegatedOnly') : undefined
      const liveNoteFor = view => view.snapshot.status === 'ready' ? undefined
        : view.snapshot.status === 'partial' ? t('catalogPartial')
        : view.snapshot.status === 'stale' ? t('catalogStale')
        : view.snapshot.status === 'failed' ? t('catalogFailed')
        : (view.snapshot.status === 'empty' || view.snapshot.status === 'all-hidden') ? t('catalogEmpty')
        : t('catalogNotReady')
      const liveStatusNote = liveGate === undefined ? undefined
        : liveView !== undefined ? liveNoteFor(liveView)
        : engine.catalogStatus === 'failed' ? t('catalogFailed')
        : engine.liveProofExpired === true ? (shownLiveView === undefined || shownLiveView.snapshot.status === 'ready' ? undefined : (liveNoteFor(shownLiveView) ?? t('catalogStale')))
        : shownLiveView !== undefined ? (liveNoteFor(shownLiveView) ?? t('catalogStale'))
        : t('catalogNotReady')
      const refreshBlockedNote = liveGate === undefined ? (hasPublicRoute ? t('modelsTemporarilyReadOnly') : undefined) : liveStatusNote
      const needFetch = hasPublicRoute && !refreshUnavailable && unrestricted && !fullEvidence && !modelsBusy && catalogFailed !== true
      const readonlyHelp = unrestricted ? t('modelsHelpAuto') : t('modelsHelpDisabled')
      const busyNote = modelsChecking ? t('modelChecking') : modelsSaving ? t('modelSaving') : undefined
      const normalNote = busyNote ?? routeNote ?? refreshBlockedNote ?? readonlyHelp
      const noteText = modelsErrorView === null ? normalNote : modelsErrorView.text
      const retryTarget = state.retry.models
      const retryNeedsFull = Array.isArray(retryTarget) && retryTarget.length === 0
      const modelsRetryExecutable = writable && hasPublicRoute && !modelsBusy && !engine.pendingRecovery && engine.catalogStatus !== 'failed'
        && engine.evidenceValid === true && (!retryNeedsFull || fullEvidence)
      const canRetryModels = liveGate !== undefined && writable && liveTrusted && !modelsBusy && retryTarget !== undefined
      const busyAnnouncement = modelsChecking ? t('modelChecking') : modelsSaving ? t('modelSaving') : ''
      const politeStatus = busyAnnouncement !== ''
        ? busyAnnouncement
        : !modelsBusy && !engine.pendingRecovery && engine.refreshAnnouncementCount !== undefined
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
      const legacy = engine.legacyRecovery
      const legacyModelsText = legacy === undefined ? '' : JSON.stringify(legacy.previousModels)
      const legacyView = legacy === undefined ? null : h('div', {
        'data-dsh-cx-legacy-refresh': true, role: 'status',
        style: { margin: '8px 0 12px', padding: '10px 11px', border: `${T.hairline} solid ${T.border}`, borderRadius: T.radiusSm, fontSize: 12, lineHeight: '18px', color: T.secondary },
      },
      h('div', null, t('legacyRecordNotice').replace('{models}', () => legacyModelsText)),
      h('div', { style: { marginTop: 8, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
        h('button', {
          type: 'button', className: 'dsh-cx023-control dsh-cx023-button', 'data-dsh-cx-legacy-restore': true,
          disabled: !writable || engine.legacyRestoreBusy || protection?.pending === true,
          onClick: () => { void engine.restoreLegacy(legacy) },
        }, engine.legacyRestoreBusy ? t('legacyRestoreBusy') : t('legacyRestoreAction').replace('{models}', () => legacyModelsText))),
      engine.legacyRestoreError === undefined ? null : h('div', {
        'data-dsh-cx-legacy-error': true, role: 'alert', style: { marginTop: 6, color: T.error },
      }, t(engine.legacyRestoreError)))
      const missingFromLive = id => liveGate !== undefined && shownLiveView !== undefined && !shownLiveView.snapshot.visibleRows.some(r => r.id === id)
      const dedicated = builtin && routeState.dedicatedRegistered !== false && props.delegation
      const lastProtected = id => {
        if (!isOn(id) || modelsLocked || missingFromLive(id)) return false
        if (unrestricted) return fullEvidence && engine.confirmedIds.length <= 1 && engine.confirmedIds.includes(id)
        const next = modelIds.filter(item => item !== id)
        return next.length === 0 || !next.some(item => engine.confirmedIds.includes(item))
      }
      return frame([
        h('p', { style: { ...desc, marginTop: 6 } }, t('intro')),
        !writable ? h('div', { role: 'status', style: { marginTop: 12, padding: '9px 11px', border: `${T.hairline} solid ${T.border}`, borderRadius: T.radiusSm } }, t('readOnly')) : null,
        h('div', { role: 'alert', 'aria-live': 'assertive', 'aria-atomic': 'true', 'data-dsh-cx-alert': true, style: srOnly }, alertText),
        h('div', { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true', 'data-dsh-cx-status': true, style: srOnly }, politeStatus),
        section(t('routeConfig'), h('div', null, ...allRouteNodes,
          builtin && planned && writable && props.speed ? h(SpeedDefault, {
            speed: props.speed, t, row, generation: props.generation, locked: modelsBusy || modelsPending,
            scope: [snapshotContextKey, snapshotToken, snapshotModels, shownLiveView.snapshot.snapshotGeneration],
          }) : null)),
        section(t('models'), h('div', { role: 'group', 'aria-labelledby': modelsTitleId, 'aria-describedby': modelsHelpId, 'data-dsh-cx-models': true },
          h('div', { id: modelsHelpId, className: 'dsh-cx023-models-note', 'data-dsh-cx-note': modelsErrorView === null ? 'help' : 'error', style: { color: modelsErrorView === null ? T.secondary : T.error } },
            h('span', null, noteText),
            canRetryModels ? h('button', { type: 'button', className: 'dsh-cx023-link', disabled: protection?.pending, onClick: () => controller.retry('models') }, t('retry')) : null),
          legacyView,
          rowIds.length > 0 ? h('div', { id: listId }, shownIds.map(id => {
            const checked = isOn(id)
            const missing = missingFromLive(id)
            const unconfirmed = liveGate !== undefined && !liveTrusted && !shownLiveView?.snapshot?.visibleRows?.some(r => r.id === id)
            const unavailableHistorical = missing || (unrestricted && !checked && fullEvidence && !engine.confirmedIds.includes(id))
            const reserved = dedicated && checked && id === protection?.model && !lastProtected(id)
            const soft = missing ? false : Boolean(unavailableHistorical || reserved || lastProtected(id))
            const softReason = modelsPending ? modelsHelpId : unconfirmed ? unconfirmedId : missing ? unavailableId : unavailableHistorical ? unavailableId : reserved ? instanceId + '-dedicated-keep' : soft ? keepOneId : undefined
            const softTitle = modelsPending ? pendingReason : unconfirmed ? t('modelUnconfirmed') : unavailableHistorical ? t('modelUnavailable') : reserved ? t('dedicatedKeep') : soft ? t('modelKeepOne') : undefined
            const lockTitle = modelsLocked ? t('modelsTemporarilyReadOnly') : modelsPending ? pendingReason : undefined
            return h('div', { key: id, className: 'dsh-cx023-row', style: row },
              h('div', { style: { minWidth: 0 } }, h('code', { style: { fontFamily: T.code, fontSize: 13.5 } }, id)),
              h('div', { className: 'dsh-cx023-side' }, sw(checked, `${t('enableModelPrefix')} ${id}`, () => { if (typeof engine.toggleModel === 'function') void engine.toggleModel(id, !checked) }, id, modelSwitchesLocked, softReason ?? (modelSwitchesLocked ? modelsHelpId : undefined), soft, softTitle ?? lockTitle)))
          })) : null,
          collapsible ? h('div', { style: { padding: '10px 0', borderBottom: `${T.hairline} solid ${T.border}` } },
            h('button', { type: 'button', className: 'dsh-cx023-link', 'aria-expanded': engine.modelsExpanded, 'aria-controls': listId, onClick: () => { engine.modelsExpanded = !engine.modelsExpanded; forceView() } }, engine.modelsExpanded ? t('modelsShowLess') : t('modelsShowAll').replace('{n}', String(rowIds.length)))) : null,
          h('span', { id: instanceId + '-dedicated-keep', style: srOnly }, t('dedicatedKeep')),
          h('span', { id: keepOneId, style: srOnly }, t('modelKeepOne')),
          h('span', { id: unavailableId, style: srOnly }, t('modelUnavailable')),
          h('span', { id: unconfirmedId, style: srOnly }, t('modelUnconfirmed'))
        ), undefined, refreshButton, modelsTitleId),
        dedicated ? h(DelegationRows, {
          key: JSON.stringify([engine.connectionGen, snapshotContextKey, snapshotToken, snapshotModels, shownLiveView?.snapshot.snapshotGeneration]),
          t, section, row, desc, protect: engine.protect, writable, busy: modelsBusy || modelsPending, delegation: dedicated, generation: props.generation,
        }) : null,
        section(t('profile'), h('div', null,
          h('div', { className: 'dsh-cx023-row', style: row },
            h('div', { style: { minWidth: 0 } }, h('div', { style: { fontSize: 14, fontWeight: 550 } }, t('thirdPartyProfile'), pending('profile')), h('div', { id: profileHelpId, style: desc }, t('thirdPartyProfileHelp'))),
            h('div', { className: 'dsh-cx023-side' }, sw(profileOn, t('thirdPartyProfile'), () => controller.toggleProfile(), 'profile', !writable, profileHelpId))),
          errorBox('profile'))),
        section(t('cli'), h('div', null,
          h('div', { className: 'dsh-cx023-row dsh-cx023-cli-row', style: row },
            h('div', { style: { minWidth: 0 } }, h('div', { style: { fontSize: 14, fontWeight: 550 } }, t('codexBin'), pending('cli')), h('div', { id: cliHelpId, style: desc }, t('codexBinHelp'))),
            h('div', { className: 'dsh-cx023-side' }, h('input', { type: 'text', className: 'dsh-cx023-input', value: cli, spellCheck: false, autoComplete: 'off', 'aria-label': t('codexBin'), 'aria-describedby': cliHelpId, placeholder: 'PATH', disabled: !writable,
              onChange: event => { engine.cliRestoreResult = undefined; controller.editCli(event.target.value) },
              onFocus: () => { cancelPendingRef.current = false; blurPendingRef.current = false },
              onCompositionStart: () => { composingRef.current = true; blurPendingRef.current = false },
              onCompositionEnd: () => {
                composingRef.current = false
                if (blurPendingRef.current) { blurPendingRef.current = false; commitCli(false) }
              },
              onBlur: event => {
                const target = event?.relatedTarget
                const cliActionTarget = target !== null && target !== undefined && typeof target.closest === 'function'
                  && target.closest('[data-dsh-cx-cli-cancel],[data-dsh-cx-cli-restore]') !== null
                if (cancelPendingRef.current || cliActionTarget) { cancelPendingRef.current = false; blurPendingRef.current = false; return }
                if (composingRef.current) { blurPendingRef.current = true; return }
                blurPendingRef.current = false
                commitCli(false)
              },
              onKeyDown: event => {
                if (!composingRef.current && event.key === 'Enter' && !event.nativeEvent?.isComposing && !event.isComposing && event.keyCode !== 229) {
                  event.preventDefault(); commitCli()
                }
              },
              style: { padding: '6px 9px', border: `${T.hairline} solid ${T.border}`, borderRadius: T.radiusSm, background: 'transparent', color: T.label } }))),
          h('div', {
            style: { marginTop: 4, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', color: T.secondary, fontSize: 12, lineHeight: '18px' },
          },
            h('span', { 'data-dsh-cx-cli-status': cliRestoreState, role: 'status' }, cliStatusText),
            h('span', { style: { marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              cliHasDraft ? h('button', {
                type: 'button', className: 'dsh-cx023-control dsh-cx023-button', 'data-dsh-cx-cli-cancel': true,
                onMouseDown: event => { cancelPendingRef.current = true; event.preventDefault() },
                onMouseUp: () => { cancelPendingRef.current = false },
                onMouseLeave: () => { cancelPendingRef.current = false },
                onClick: () => { cancelPendingRef.current = false; controller.cancelCliDraft() },
              }, t('cancelEdit')) : null,
              cliRestoreState === 'inherited' ? null : h('button', {
                type: 'button', className: 'dsh-cx023-control dsh-cx023-button', 'data-dsh-cx-cli-restore': true,
                disabled: !writable, title: cliRestoreLabel,
                onMouseDown: event => { cancelPendingRef.current = true; event.preventDefault() },
                onMouseUp: () => { cancelPendingRef.current = false },
                onMouseLeave: () => { cancelPendingRef.current = false },
                onClick: () => { cancelPendingRef.current = false; restoreCli() },
              }, cliRestoreLabel))),
          h('div', { 'data-dsh-cx-cli-info': true, style: { marginTop: 2, color: T.tertiary, fontSize: 12, lineHeight: '18px' } }, cliInfoText),
          errorBox('cli')))])
    }

    const CODEX_TASK_MODE = 'continuable'
    const FIND_SUBAGENT_COMMAND = 'find-subagent'

    function codexTaskOwnerTitle(root) {
      const title = typeof root?.title === 'string' ? root.title.trim() : ''
      if (title !== '') return title
      const display = typeof root?.displayTitle === 'string' ? root.displayTitle.trim() : ''
      if (display !== '') return display
      return String(root?.id ?? '')
    }

    function codexTaskSource(services, id, action) {
      try {
        return services.remoteAccess?.source?.('session', id, action)?.getSnapshot?.() === true
      } catch {
        return false
      }
    }

    function codexTaskPairs(snapshot, services) {
      const listed = new Set(snapshot.ids)
      const parentAccess = new Map()
      const pairs = new Map()
      for (const id of snapshot.ids) {
        const child = snapshot.byId[id]
        if (child === undefined || child.origin !== 'subagent'
          || typeof child.parentId !== 'string' || child.parentId === '') continue
        if (child.formatStatus !== undefined && child.formatStatus !== 'current') continue
        // Locally listed children stay searchable when the child or its main session
        // is archived; they are shown as gray, non-continuable rows at the end.
        if (!listed.has(child.parentId)) continue
        const parent = snapshot.byId[child.parentId]
        if (parent === undefined || parent.blank === true || parent.origin === 'subagent' || parent.origin === 'side') continue
        if (parent.formatStatus !== undefined && parent.formatStatus !== 'current') continue
        let parentAllowed = parentAccess.get(parent.id)
        if (parentAllowed === undefined) {
          parentAllowed = codexTaskSource(services, parent.id, 'session/follow')
          parentAccess.set(parent.id, parentAllowed)
        }
        if (!parentAllowed || !codexTaskSource(services, child.id, 'subagents/prompt')) continue
        const list = pairs.get(parent.id)
        if (list === undefined) pairs.set(parent.id, [{ parent, child }])
        else list.push({ parent, child })
      }
      return pairs
    }

    async function codexTaskRows(snapshot, archivedSessionIds, services) {
      const pairs = codexTaskPairs(snapshot, services)
      const missing = []
      for (const parentId of pairs.keys()) {
        const projection = snapshot.projectionsBySession?.[parentId]
        if (!Array.isArray(projection?.values?.subagentCatalog)) missing.push(parentId)
      }
      if (missing.length > 0) {
        await Promise.all(missing.map(parentId => Promise.resolve(
          services.sessions.refreshProjections(parentId),
        ).catch(() => {})))
      }
      const current = services.sessions.list.getSnapshot()
      const archived = new Set(archivedSessionIds ?? [])
      const rows = []
      for (const [parentId, pairList] of pairs) {
        const projection = current.projectionsBySession?.[parentId]
        if (projection?.state === 'error' || projection?.state === 'migration-required') continue
        const catalog = projection?.values?.subagentCatalog
        if (!Array.isArray(catalog)) continue
        const allowed = new Map(pairList.map(pair => [pair.child.id, pair]))
        for (const entry of catalog) {
          if (entry === null || typeof entry !== 'object' || entry.mode !== CODEX_TASK_MODE) continue
          const pair = typeof entry.id === 'string' ? allowed.get(entry.id) : undefined
          if (pair === undefined) continue
          const label = typeof entry.label === 'string' && entry.label.trim() !== ''
            ? entry.label.trim()
            : (typeof entry.name === 'string' && entry.name.trim() !== '' ? entry.name.trim() : entry.id)
          const parentArchived = archived.has(parentId)
          const childArchived = archived.has(entry.id)
          rows.push({
            parentSessionId: parentId,
            childSessionId: entry.id,
            label,
            ownerTitle: codexTaskOwnerTitle(pair.parent),
            running: pair.child.running === true,
            archived: parentArchived || childArchived,
            archivedReason: parentArchived ? 'parent' : childArchived ? 'child' : null,
            updatedAt: Number.isFinite(pair.child.updatedAt) ? pair.child.updatedAt : 0,
          })
        }
      }
      // Active tasks first; archived rows are always at the end.
      rows.sort((left, right) => Number(left.archived) - Number(right.archived)
        || right.updatedAt - left.updatedAt
        || String(left.childSessionId).localeCompare(String(right.childSessionId)))
      return rows
    }

    function codexTaskOptions(rows, t) {
      const counts = new Map()
      for (const row of rows) {
        const key = row.label + '\u0000' + row.ownerTitle
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      return rows.map(row => {
        const owner = (counts.get(row.label + '\u0000' + row.ownerTitle) ?? 0) > 1
          ? `${row.ownerTitle} · #${String(row.childSessionId).slice(0, 8)}`
          : row.ownerTitle
        const pointer = row.archivedReason === 'parent'
          ? t('tasksArchivedParentPointer')
          : t('tasksArchivedSubtaskPointer')
        return {
          id: row.childSessionId,
          label: row.label,
          badge: row.archived
            ? t('tasksArchivedBadge')
            : (row.running ? t('tasksStatusRunning') : t('tasksStatusIdle')),
          detail: row.archived ? `${owner} · ${pointer}` : owner,
          archived: row.archived === true,
          archivedReason: row.archived === true ? row.archivedReason : null,
        }
      })
    }

    async function loadCodexTaskOptions(services, t, signal) {
      const { sessions, workspaces } = services
      await sessions.refresh()
      signal?.throwIfAborted?.()
      const workspace = workspaces.list.getSnapshot()
      if (workspace.phase !== 'ready' || workspace.state === 'error') {
        throw new Error(workspace.error?.message ?? t('tasksNotReady'))
      }
      const rows = await codexTaskRows(sessions.list.getSnapshot(), workspace.archivedSessionIds ?? [], services)
      signal?.throwIfAborted?.()
      return codexTaskOptions(rows, t)
    }

    async function selectCodexTask(option, services, t) {
      const childId = typeof option?.id === 'string' ? option.id : ''
      if (childId === '') throw new Error(t('tasksUnavailable'))
      const { sessions, workspaces, uiWorkspace } = services
      await sessions.refresh()
      const workspace = workspaces.list.getSnapshot()
      if (workspace.phase !== 'ready' || workspace.state === 'error') {
        throw new Error(workspace.error?.message ?? t('tasksNotReady'))
      }
      const snapshot = sessions.list.getSnapshot()
      const child = snapshot.ids.includes(childId) ? snapshot.byId[childId] : undefined
      const archived = new Set(workspace.archivedSessionIds ?? [])
      if (archived.has(childId) || (child?.parentId !== undefined && archived.has(child.parentId))) {
        throw new Error(t('tasksArchived'))
      }
      const rows = await codexTaskRows(snapshot, workspace.archivedSessionIds ?? [], services)
      const row = rows.find(candidate => candidate.childSessionId === childId)
      if (row === undefined) throw new Error(t('tasksUnavailable'))
      const target = {
        parentSessionId: row.parentSessionId,
        childSessionId: row.childSessionId,
        mode: CODEX_TASK_MODE,
      }
      await sessions.using(target.parentSessionId, { source: 'workspaceOperation' }, (reference) => {
        const open = reference.binding.session.getSnapshot()
        if (open.openError !== null && open.openError !== undefined) throw open.openError
        if (open.openState !== 'open') throw new Error(t('tasksUnavailable'))
        const latest = workspaces.list.getSnapshot()
        const latestArchived = new Set(latest.archivedSessionIds ?? [])
        if (latestArchived.has(target.parentSessionId) || latestArchived.has(target.childSessionId)) {
          throw new Error(t('tasksArchived'))
        }
        if (!codexTaskSource(services, target.parentSessionId, 'session/follow')
          || !codexTaskSource(services, target.childSessionId, 'subagents/prompt')) {
          throw new Error(t('tasksUnavailable'))
        }
        uiWorkspace.openSession(target)
      })
    }

    return {
      // `remote` supplies the service itself; `remote:settings` is a separate
      // injection key. Listing only the sub-namespace made the slot's inject
      // thunk throw while building props, which rendered nothing at all.
      inject: ['slots', 'locale', 'remote', 'remote:settings', 'remote:models'],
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
              disposeActivityInject = ctx.inject(['remote:codexCliAgentActivity'], scope => {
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
        let readCatalog = async () => { throw new Error('codex catalogue is unavailable') }
        if (typeof ctx.remote?.$mount === 'function') {
          let resolveCatalogReady
          const catalogReady = new Promise(resolve => { resolveCatalogReady = resolve })
          let catalogFace
          let disposeCatalogMount
          let disposeCatalogInject
          void ctx.remote.$mount(CATALOG_REMOTE).then(dispose => {
            disposeCatalogMount = dispose
            if (disposedClient) return
            if (typeof ctx.inject !== 'function') { resolveCatalogReady(); return }
            disposeCatalogInject = ctx.inject(['remote:codexCliCatalog'], scope => {
              if (disposedClient) return
              catalogFace = scope.remote.codexCliCatalog
              resolveCatalogReady()
            })
          }).catch((error) => { try { console.warn('codex-cli catalogue remote mount failed', error?.message ?? String(error)) } catch {} ; resolveCatalogReady() })
          readCatalog = async () => {
            await catalogReady
            if (catalogFace === undefined || typeof catalogFace.read !== 'function') throw new Error('codex catalogue is unavailable')
            const reply = await catalogFace.read()
            if (reply?.ok === true) return reply.value
            throw new Error('codex catalogue is unavailable')
          }
          ctx.effect(() => () => {
            catalogFace = undefined
            resolveCatalogReady()
            if (typeof disposeCatalogInject === 'function') void disposeCatalogInject()
            if (typeof disposeCatalogMount === 'function') void disposeCatalogMount()
          }, 'codex-cli catalogue remote')
        }
        const generation = ctx.get?.('connection')?.generation
        const reader = activityReader(async (request, signal) => {
          await activityReady
          signal.throwIfAborted()
          return activityFace?.readTurn(request, signal)
        }, generation)
        const readActivity = reader.read
        ctx.effect(() => () => reader.dispose(), 'codex-cli activity reader')

        let speed
        if (typeof ctx.remote?.$mount === 'function' && typeof ctx.inject === 'function') {
          let face, unmount, unplug, release
          const ready = new Promise(resolve => { release = resolve })
          void ctx.remote.$mount(SPEED_REMOTE).then(dispose => {
            if (disposedClient) { dispose?.(); return }
            unmount = dispose
            unplug = ctx.inject(['remote:' + SPEED_SERVICE], scope => {
              face = scope.remote[SPEED_SERVICE]
              release()
            })
          }).catch(() => release())
          speed = speedViews(async (method, request, signal) => {
            await ready
            signal.throwIfAborted()
            const result = await face?.[method](request, signal)
            if (!result?.ok) throw result?.error
            return result.value
          })
          ctx.effect(() => {
            window.addEventListener?.('focus', speed.refresh)
            return () => {
              window.removeEventListener?.('focus', speed.refresh)
              speed.dispose()
              release()
              unplug?.()
              unmount?.()
            }
          }, 'codex-cli request speed')
          ctx.inject(['modelDirectories'], scope => {
            const directories = scope.modelDirectories
            for (const [slot, kind] of [['right', 'right'], ['dock', 'notice'], ['model.options', 'options'], ['model.pane', 'pane']]) {
              const name = 'conversation.input.' + slot
              scope.effect(() => ctx.slots.inject(name, () => ctx.slots.register({
                name, ...(kind === 'pane' ? { key: NS } : { id: NS + '-speed', order: 100 }),
                inject: id => ({ speed, kind, t, generation, directory: directories.directoryFor(id).store }),
              }, SpeedSession)))
            }
          })
        }
        let delegation
        if (typeof ctx.remote?.$mount === 'function' && typeof ctx.inject === 'function') {
          let face, release, unmount, unplug
          const ready = new Promise(resolve => { release = resolve })
          void ctx.remote.$mount(DELEGATION_REMOTE).then(dispose => {
            if (disposedClient) { dispose?.(); return }
            unmount = dispose
            unplug = ctx.inject(['remote:' + DELEGATION_SERVICE], scope => {
              face = scope.remote[DELEGATION_SERVICE]
              release()
            })
          }).catch(() => release())
          delegation = async (request, signal) => {
            await ready
            signal.throwIfAborted()
            if (!face) throw new Error('Delegation unavailable')
            const result = request ? await face.save(request, signal) : await face.read(signal)
            if (result?.ok !== true) throw result?.error
            return result.value
          }
          ctx.effect(() => () => { face = undefined; release(); unplug?.(); unmount?.() }, 'codex-cli delegation view')
        }
        let modelScope
        if (typeof ctx.remote?.$mount === 'function' && typeof ctx.inject === 'function') {
          let face, release, unmount, unplug
          const ready = new Promise(resolve => { release = resolve })
          void ctx.remote.$mount(MODEL_SCOPE_REMOTE).then(dispose => {
            if (disposedClient) { dispose?.(); return }
            unmount = dispose
            unplug = ctx.inject(['remote:' + MODEL_SCOPE_SERVICE], scope => {
              face = scope.remote[MODEL_SCOPE_SERVICE]
              release()
            })
          }).catch(() => release())
          modelScope = {
            async save(request, signal) {
              await ready
              if (signal?.aborted) throw signal.reason ?? new Error('aborted')
              if (!face || typeof face.save !== 'function') {
                return { ok: false, error: { code: 'settings/rejected', message: 'Model scope owner writer is unavailable' } }
              }
              return await face.save(request, signal)
            },
          }
          ctx.effect(() => () => { face = undefined; release(); unplug?.(); unmount?.() }, 'codex-cli model scope writer')
        }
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
            speed, t, generation, delegation, modelScope, settings: settingsFace, models: modelsFace, ...(readCatalog === undefined ? {} : { readCatalog }),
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

        // Optional shortcut from the host's Models settings footer to this
        // plugin's existing section. The navigation service is not required:
        // without it no footer entry is registered and the section still works.
        ctx.inject?.(['settingsNavigation'], scope => {
          const navigation = typeof scope.get === 'function' ? scope.get('settingsNavigation') : scope.settingsNavigation
          if (navigation === undefined || typeof navigation.open !== 'function' || scope.slots === undefined) return
          const ManageLink = () => h('div', { style: { marginTop: 8 } },
            h('button', {
              type: 'button',
              'data-dsh-codex-open-settings': true,
              style: {
                border: 0, background: 'transparent', padding: '4px 0', cursor: 'pointer',
                font: 'inherit', fontSize: 13,
                color: 'var(--dsw-alias-link, var(--dsw-alias-label-secondary, currentColor))',
              },
              onClick: () => navigation.open({ section: NS }),
            }, t('manage')))
          scope.slots.inject('settings.models.footer', () => scope.slots.register({
            name: 'settings.models.footer',
            id: 'codex-cli-manage',
            order: 100,
            label: () => t('manage'),
          }, ManageLink))
        })

        ctx.inject?.(['uiConversation'], scope => {
          const events = scope.uiConversation?.events
          if (!events?.register) return
          scope.slots.inject('conversation.chat.node', () => {
            registerActivity(events)
            return scope.slots.register({
              name: 'conversation.chat.node', key: activityKind,
              inject: sessionId => ({ sessionId, progressT: t, generation, readActivity }),
            }, TurnActivity)
          })
        })

        ctx.inject?.(['commandUi', 'sessions', 'workspaces', 'uiWorkspace', 'remoteAccess'], scope => {
          const service = name => typeof scope.get === 'function' ? scope.get(name) : scope[name]
          const commandUi = service('commandUi')
          const sessions = service('sessions')
          const workspaces = service('workspaces')
          const uiWorkspace = service('uiWorkspace')
          const remoteAccess = service('remoteAccess')
          const contextMenus = service('contextMenus')
          if (typeof commandUi?.register !== 'function' || sessions === undefined
            || workspaces === undefined || uiWorkspace === undefined || remoteAccess === undefined) return
          const services = { sessions, workspaces, uiWorkspace, remoteAccess, contextMenus }
          scope.effect(() => commandUi.register({
            name: FIND_SUBAGENT_COMMAND,
            label: () => t('tasksCommandLabel'),
            description: () => t('tasksCommandDescription'),
            available: () => true,
            ui: {
              kind: 'popupSelect',
              searchLabels: () => ({
                placeholder: t('tasksSearchPlaceholder'),
                empty: t('tasksSearchEmpty'),
                noResults: t('tasksSearchNoResults'),
              }),
              options: (_session, signal) => loadCodexTaskOptions(services, t, signal),
              // Archived rows never navigate, restore or send. Pointer, Enter or Tab
              // selection reaches the host here, shows one native notice, then the host
              // closes the picker as usual. The stable reason chooses the localized hint.
              // Active-looking options that became archived after opening still go through
              // selectCodexTask's fresh archive check.
              onSelect: (option, _session) => {
                if (option?.archived === true) {
                  const hint = option.archivedReason === 'parent'
                    ? 'tasksArchivedParentHint'
                    : 'tasksArchivedSubtaskHint'
                  try { services.contextMenus?.notify?.(t(hint)) } catch { /* notice never changes selection */ }
                  return undefined
                }
                return selectCodexTask(option, services, t)
              },
            },
          }), 'codex-cli tasks command')
        })

        // Native Session-panel row-end actions for local subagents.
        // Shadows the stock subagents action entry at a lower priority and keeps
        // its sidebar-open control; archived rows show a label + restore icon only.
        ctx.inject?.(['sessions', 'uiWorkspace', 'remoteAccess', 'workspaces', 'sidebarRight'], scope => {
          const service = name => typeof scope.get === 'function' ? scope.get(name) : scope[name]
          const sessions = service('sessions')
          const uiWorkspace = service('uiWorkspace')
          const remoteAccess = service('remoteAccess')
          const workspaces = service('workspaces')
          const sidebarRight = service('sidebarRight')
          const contextMenus = service('contextMenus')
          if (sessions === undefined || uiWorkspace === undefined || remoteAccess === undefined
            || workspaces === undefined || sidebarRight === undefined || scope.slots === undefined) return
          if (typeof uiWorkspace.archiveSession !== 'function' || typeof uiWorkspace.unarchiveSession !== 'function'
            || typeof sidebarRight.openResource !== 'function') return
          // Row-end services are available: resolve native primitives once and own the
          // scoped style through this same injected scope's cleanup.
          const {
            Tooltip: UiTooltip,
            IconArchiveOutlineRegular,
            IconUnarchiveOutlineRegular,
            IconChevronRightOutlineRegular,
          } = require('@deepseek-ai/dsh-client-ui-primitives/client')
          scope.effect(() => {
            const style = document.createElement('style')
            style.textContent = ARCHIVE_LINK_STYLE
            document.head.appendChild(style)
            return () => { style.remove() }
          }, 'codex-cli: archive link styles')
          const services = { remoteAccess }
          const ArchiveRowActions = ({ itemId: id, status, dismissOverlay, useSessions, useWorkspaces }) => {
            const [busy, setBusy] = React.useState(false)
            const archived = useWorkspaces(state => state.archivedSessionIds.includes(id))
            const available = useSessions(state => state.ids.includes(id))
            const child = useSessions(state => state.byId[id])
            const parent = child?.parentId
            const task = useSessions(state => state.projectionsBySession?.[parent]?.values?.subagentCatalog?.find(entry => entry.id === id))
            if (!available || child?.origin !== 'subagent' || typeof parent !== 'string' || parent === ''
              || task === undefined || task === null || task.id !== id || task.mode === 'external') return null
            const label = typeof task.label === 'string' && task.label.trim() !== ''
              ? task.label.trim()
              : (typeof task.name === 'string' && task.name.trim() !== '' ? task.name.trim() : id)
            const endpoint = archived ? 'workspace/unarchiveSession' : 'workspace/archiveSession'
            const allowed = codexTaskSource(services, id, endpoint)
            const openAside = () => {
              if (archived) return
              sidebarRight.openResource('dsh-resource://subagentchat/session/' + encodeURIComponent(id)
                + '?' + new URLSearchParams({ parent, mode: task.mode }), { kind: 'subagentchat', preferNewPane: true })
              dismissOverlay()
            }
            const notifyArchived = () => {
              try { contextMenus?.notify?.(t('tasksArchivedSubtaskHint')) } catch { /* notice never affects row state */ }
            }
            const change = async () => {
              if (busy) return
              setBusy(true)
              try {
                // No optimistic state and no stopActivity: the workspace store remains the truth.
                if (archived) await uiWorkspace.unarchiveSession(id)
                else await uiWorkspace.archiveSession(id)
              } catch (error) {
                console.warn('codex-cli: subtask archive action failed', error)
              } finally {
                setBusy(false)
              }
            }
            const button = (key, text, action, Icon, extra) => {
              const ariaLabel = t('panelActionAria', { action: text, label })
              return h(UiTooltip, { key, label: text, side: 'bottom', align: 'end', delayMs: 500, portal: true },
                h('button', {
                  type: 'button', 'data-codex-archive-action': key, ...extra, 'aria-label': ariaLabel,
                  disabled: busy, onClick: action,
                }, h(Icon, { size: 14 })))
            }
            const toggle = allowed && (archived || status !== 'running')
              ? button('toggle', t(archived ? 'panelUnarchiveSubtask' : 'panelArchiveSubtask'), change,
                archived ? IconUnarchiveOutlineRegular : IconArchiveOutlineRegular)
              : null
            const side = button('aside', t('panelOpenSidebar'), openAside, IconChevronRightOutlineRegular,
              { 'data-subagent-open-aside': '' })
            return h('span', {
              'data-codex-archive-state': archived ? 'archived' : 'row',
              style: { display: 'inline-flex', alignItems: 'center', gap: 9, fontSize: 12 },
            },
              archived ? h('button', {
                key: 'archived-label', type: 'button', 'data-codex-archive-hint': '',
                'aria-label': t('tasksArchivedSubtaskHint'), onClick: notifyArchived,
              }, t('panelArchivedLabel')) : toggle,
              archived ? toggle : side)
          }
          const slot = 'conversation.session.panel.activity.item.actions'
          scope.effect(() => scope.slots.inject(slot, () => scope.slots.register({
            name: slot, key: 'subagents', priority: -1,
          }, ArchiveRowActions)), 'codex-cli: archive row actions')
        })
      },
    }
  },
})
