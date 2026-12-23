var __runInitializers = (this && this.__runInitializers) || function (thisArg, initializers, value) {
    var useValue = arguments.length > 2;
    for (var i = 0; i < initializers.length; i++) {
        value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
    }
    return useValue ? value : void 0;
};
var __esDecorate = (this && this.__esDecorate) || function (ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
    function accept(f) { if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected"); return f; }
    var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
    var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
    var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
    var _, done = false;
    for (var i = decorators.length - 1; i >= 0; i--) {
        var context = {};
        for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
        for (var p in contextIn.access) context.access[p] = contextIn.access[p];
        context.addInitializer = function (f) { if (done) throw new TypeError("Cannot add initializers after decoration has completed"); extraInitializers.push(accept(f || null)); };
        var result = (0, decorators[i])(kind === "accessor" ? { get: descriptor.get, set: descriptor.set } : descriptor[key], context);
        if (kind === "accessor") {
            if (result === void 0) continue;
            if (result === null || typeof result !== "object") throw new TypeError("Object expected");
            if (_ = accept(result.get)) descriptor.get = _;
            if (_ = accept(result.set)) descriptor.set = _;
            if (_ = accept(result.init)) initializers.unshift(_);
        }
        else if (_ = accept(result)) {
            if (kind === "field") initializers.unshift(_);
            else descriptor[key] = _;
        }
    }
    if (target) Object.defineProperty(target, contextIn.name, descriptor);
    done = true;
};
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { z } from 'zod';
import { authorizeOwner } from "./delegation-settings.js";
import { speedTarget } from "./speed-target.js";
import { hash, SpeedStore } from "./speed-store.js";
const service = 'codexCliSpeed';
const target = z.strictObject({ sessionId: z.string().min(1).optional() });
const change = target.extend({
    context: z.string().min(1), revision: z.int().nonnegative(),
    selection: z.enum(['follow', 'default', 'priority', 'ultrafast']),
});
const unknown = () => ({ available: ['default'], current: () => false });
const keyOf = (s) => hash(s.id, s.header.createdAt);
const accountSchema = z.object({
    account: z.object({ type: z.literal('chatgpt') }), userId: z.string().trim().min(1),
    workspaceRouting: z.object({ chatgptAccountId: z.string().trim().min(1) }),
});
const requirements = z.object({
    supportsIndependentSpeedModes: z.boolean().nullish(),
    requirements: z.object({ featureRequirements: z.record(z.string(), z.boolean()).nullish() }).nullable(),
});
const featurePage = z.object({
    data: z.array(z.object({ name: z.string(), enabled: z.boolean() })),
    nextCursor: z.string().trim().min(1).nullable(),
});
async function account(server, signal) {
    const result = accountSchema.parse(await server.request('account/read', { refreshToken: false }, signal, 2000));
    return hash(result.userId, result.workspaceRouting.chatgptAccountId);
}
async function switches(server, threadId, signal) {
    const flags = new Map();
    const seen = new Set();
    let cursor;
    for (let i = 0; i < 20; i++) {
        const page = featurePage.parse(await server.request('experimentalFeature/list', {
            ...threadId && { threadId }, ...cursor && { cursor },
        }, signal, 2000));
        for (const row of page.data) {
            if (flags.has(row.name))
                throw new Error('Duplicate Codex feature.');
            flags.set(row.name, row.enabled);
        }
        if (page.nextCursor === null)
            return flags;
        if (seen.has(page.nextCursor))
            break;
        seen.add(page.nextCursor);
        cursor = page.nextCursor;
    }
    throw new Error('Incomplete Codex features.');
}
/** Resolve from the same connection and catalog on read, save and dispatch.
 * The account witness is started alongside model/list, never awaited by it. */
export class Speed {
    catalog;
    scope;
    thread;
    liveModel;
    store;
    instance = randomUUID();
    witness;
    epoch = 0;
    notices = new Map();
    constructor(dir, catalog, scope, thread, liveModel) {
        this.catalog = catalog;
        this.scope = scope;
        this.thread = thread;
        this.liveModel = liveModel;
        this.store = new SpeedStore(dir);
    }
    onList(server, generation) {
        this.witness = { server, generation, subject: account(server).catch(() => undefined) };
    }
    invalidate() { this.witness = undefined; this.epoch++; }
    marker() {
        const scope = this.scope();
        const snapshot = this.catalog.snapshot();
        return hash(this.instance, this.epoch, scope?.scopeEpoch, scope?.models, snapshot.sourceEpoch, snapshot.snapshotGeneration, scope?.server?.accepting);
    }
    async evidence(salt, model, thread, abort) {
        const scope = this.scope();
        const server = scope?.server;
        const proof = this.witness;
        const snap = this.catalog.snapshot();
        if (!server?.accepting || !scope || !proof || proof.server !== server || !snap.fresh || !snap.complete
            || snap.snapshotGeneration !== proof.generation || (thread && thread.modelProvider !== 'openai'))
            return unknown();
        const marker = this.marker();
        const expires = Date.now() + 3000;
        const current = () => Date.now() < expires && this.witness === proof && this.scope()?.server === server
            && this.marker() === marker && this.catalog.snapshot().fresh;
        const signal = AbortSignal.any([AbortSignal.timeout(2500), ...abort ? [abort] : []]);
        try {
            const [original, subject, policy, flags] = await Promise.all([
                proof.subject, account(server, signal),
                server.request('configRequirements/read', null, signal, 2000).then(raw => requirements.parse(raw)),
                switches(server, thread?.threadId, signal),
            ]);
            if (!current() || signal.aborted)
                return unknown();
            if (!original || original !== subject) {
                this.invalidate();
                return unknown();
            }
            const tiers = this.catalog.current().filter(({ info }) => (!model || info.id === model) && (!scope.models.length || scope.models.includes(info.id)))
                .flatMap(row => row.serviceTiers ?? []);
            const rules = policy.requirements?.featureRequirements;
            const fast = rules?.fast_mode !== false;
            const available = ['default'];
            if (tiers.includes('priority') && fast && flags.get('fast_mode'))
                available.push('priority');
            if (tiers.includes('ultrafast') && rules?.ultrafast_mode !== false
                && (policy.supportsIndependentSpeedModes === true || fast) && flags.get('ultrafast_mode'))
                available.push('ultrafast');
            return { available, actor: hash(salt, subject), current };
        }
        catch {
            return unknown();
        }
    }
    // Freeze once per stream. A later save affects only the next execution.
    capture(session) {
        if (!session?.id || !Number.isSafeInteger(session.header?.createdAt))
            return;
        const key = keyOf(session);
        this.notices.delete(key);
        try {
            const doc = this.store.read();
            const pref = doc.sessions[key] ?? doc.base;
            if (pref.tier !== 'default')
                return { key, session, pref, salt: doc.salt };
        }
        catch {
            this.notice(key, 'unavailable');
        }
    }
    notice(key, reason) {
        if (this.notices.size >= 256)
            this.notices.delete(this.notices.keys().next().value);
        this.notices.set(key, reason);
    }
    async prepare(intent, server, model, thread, cwd, signal) {
        let proof = unknown();
        try {
            if (server === this.scope()?.server && thread.cwd === cwd && this.liveModel(intent.session) === model) {
                proof = await this.evidence(intent.salt, model, thread, signal);
            }
        }
        catch { /* A speed lookup must not fail an otherwise valid Standard request. */ }
        return () => {
            const pref = intent.pref;
            try {
                if (pref.tier !== 'default' && proof.actor === pref.actor && proof.available.includes(pref.tier)
                    && proof.current() && this.liveModel(intent.session) === model)
                    return pref.tier;
            }
            catch { /* The target may have been unmounted. */ }
            this.notice(intent.key, 'unavailable');
            return 'default';
        };
    }
    async view(session, model, targetId, guard, signal) {
        const doc = this.store.read();
        const key = session && keyOf(session);
        const server = this.scope()?.server;
        // After an account change only a new full catalog can grant acceleration.
        if (server?.accepting && (!this.witness || !this.catalog.snapshot().fresh)) {
            await this.catalog.refresh(3000, { signal });
        }
        guard();
        const loaded = () => {
            if (!session || !server)
                return;
            const cwd = session.preparedCwd;
            const thread = this.thread(session.id, server, cwd !== undefined);
            // Live targets are checked against sandboxPolicy; an unloaded child
            // must match its verified projection, not a missing live Session.
            if (thread && cwd !== undefined && (!cwd || thread.cwd !== cwd))
                return { threadId: thread.threadId };
            return thread;
        };
        const stamp = () => hash(this.marker(), targetId, key, model, loaded());
        const before = stamp();
        const proof = await this.evidence(doc.salt, model, loaded(), signal);
        guard();
        const context = stamp();
        if (before !== context && proof.actor)
            throw new Error('Speed context changed.');
        const check = () => {
            guard();
            if (stamp() !== context || !this.scope() || (proof.actor && !proof.current()))
                throw new Error('Speed context changed.');
        };
        const allowed = (p) => p.tier === 'default' ||
            (p.actor === proof.actor && proof.current() && proof.available.includes(p.tier));
        const override = key ? doc.sessions[key] : undefined;
        const pref = override ?? doc.base;
        const valid = allowed(pref);
        const value = {
            context, revision: doc.revision, writable: true, available: proof.available,
            selection: session && !override ? 'follow' : valid ? pref.tier : null,
            // Keep intent distinct from eligibility without exposing an unavailable tier.
            wantsAcceleration: pref.tier !== 'default',
            effective: valid ? pref.tier : 'default', defaultSpeed: allowed(doc.base) ? doc.base.tier : 'default',
            status: !proof.current() ? 'unknown' : !valid ? 'unavailable' : 'ready',
            notice: key ? this.notices.get(key) : undefined,
        };
        return { key, value, check, proof };
    }
}
const resources = { session: (r) => r?.sessionId };
let SpeedRemote = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _read_decorators;
    let _save_decorators;
    return class SpeedRemote extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _read_decorators = [Remote({ resources })];
            _save_decorators = [Remote({ resources })];
            __esDecorate(this, null, _read_decorators, { kind: "method", name: "read", static: false, private: false, access: { has: obj => "read" in obj, get: obj => obj.read }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _save_decorators, { kind: "method", name: "save", static: false, private: false, access: { has: obj => "save" in obj, get: obj => obj.save }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        speed = __runInitializers(this, _instanceExtraInitializers);
        constructor(ctx, speed) {
            super(ctx, service);
            this.speed = speed;
        }
        async inspect(method, request, signal) {
            const authorize = authorizeOwner(this.ctx, service, method, signal);
            const id = request.sessionId;
            if (!id)
                return { ...await this.speed.view(undefined, undefined, 'profile', authorize, signal), recheck: undefined };
            const active = await speedTarget(this.ctx, id, authorize, signal);
            const state = await this.speed.view(active.session, active.model, active.identity, active.check, signal);
            const recheck = active.cold ? async () => {
                const current = await speedTarget(this.ctx, id, authorize, signal);
                if (current.identity !== active.identity || current.model !== active.model)
                    throw new Error('Codex target changed.');
            } : undefined;
            return { ...state, recheck };
        }
        async read(request, signal) {
            const state = await this.inspect('read', target.parse(request), signal);
            state.check();
            if (state.value.revision !== this.speed.store.read().revision)
                throw new Error('Speed changed; refresh.');
            return state.value;
        }
        async save(request, signal) {
            const { selection, context, revision, sessionId } = change.parse(request);
            const { key, value, check, proof, recheck } = await this.inspect('save', { sessionId }, signal);
            check();
            if (revision !== value.revision)
                return { status: 'conflict' };
            if (context !== value.context)
                return { status: 'refresh' };
            if (selection === 'follow' && !key)
                return { status: 'invalid' };
            const next = selection === 'follow' ? 'follow' : selection === 'default'
                ? { tier: 'default' } : { tier: selection, actor: proof.actor ?? '' };
            const permitted = () => next === 'follow' || next.tier === 'default'
                || (proof.current() && !!proof.actor && proof.available.includes(next.tier));
            if (!permitted())
                return { status: 'invalid' };
            try {
                const verify = () => {
                    check();
                    if (!permitted())
                        throw new Error('Codex speed unavailable.');
                };
                const stored = await this.speed.store.commit(revision, key, next, verify, recheck);
                verify();
                if (!stored)
                    return { status: 'conflict' };
                const doc = this.speed.store.read();
                const actual = key ? doc.sessions[key] : doc.base;
                if (doc.revision !== revision + 1 || !isDeepStrictEqual(actual, next === 'follow' ? undefined : next)) {
                    return { status: 'reread-required' };
                }
                return { status: 'applied', revision: doc.revision };
            }
            catch {
                return { status: 'reread-required' };
            }
        }
    };
})();
export { SpeedRemote };
