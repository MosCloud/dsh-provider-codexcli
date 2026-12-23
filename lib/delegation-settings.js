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
/** Owner-only defaults for new dedicated tasks. Shared settings remain a separate authority. */
import { isDeepStrictEqual } from 'node:util';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { change, invalidReason } from "./delegation-selection.js";
const service = 'codexCliDelegationSettings';
let DelegationSettings = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _read_decorators;
    let _save_decorators;
    return class DelegationSettings extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _read_decorators = [Remote];
            _save_decorators = [Remote];
            __esDecorate(this, null, _read_decorators, { kind: "method", name: "read", static: false, private: false, access: { has: obj => "read" in obj, get: obj => obj.read }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _save_decorators, { kind: "method", name: "save", static: false, private: false, access: { has: obj => "save" in obj, get: obj => obj.save }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        store = __runInitializers(this, _instanceExtraInitializers);
        prepare;
        constructor(ctx, store, prepare) {
            super(ctx, service);
            this.store = store;
            this.prepare = prepare;
        }
        authorize(method, signal) {
            const ctx = this.ctx;
            const call = ctx.invocation;
            const peer = call?.peer;
            const id = peer?.id;
            const guard = () => {
                if (!call || call !== ctx.invocation || call.service !== service || call.request?.namespace !== service
                    || call.request.method !== method || !peer || call.peer !== peer || peer.principal?.kind !== 'owner'
                    || typeof id !== 'string' || !id.trim() || peer.id !== id || signal?.aborted || call.signal?.aborted || peer.signal?.aborted) {
                    throw new Error('Codex delegation settings require a current owner invocation.');
                }
            };
            guard();
            return guard;
        }
        async read(signal) {
            const guard = this.authorize('read', signal);
            const { context, saved, candidates, check, resolve } = await this.prepare();
            const invalid = invalidReason(saved.selection, candidates);
            if (!invalid)
                await resolve(saved.selection, signal);
            check();
            guard();
            if (this.store.read().revision !== saved.revision)
                throw new Error('Delegation selection changed; refresh.');
            return { context, ...saved, candidates, invalid, writable: true };
        }
        async save(request, signal) {
            const guard = this.authorize('save', signal);
            const parsed = change.safeParse(request);
            if (!parsed.success)
                return { status: 'invalid' };
            const { context, revision, selection } = parsed.data;
            const state = await this.prepare();
            guard();
            if (state.context !== context)
                return { status: 'refresh' };
            if (state.saved.revision !== revision)
                return { status: 'conflict', revision: state.saved.revision };
            const reason = invalidReason(selection, state.candidates);
            if (reason)
                return { status: 'invalid', reason };
            await state.resolve(selection, signal);
            guard();
            const result = await this.store.commit(revision, selection, () => { state.check(); guard(); })
                .catch(() => ({ status: 'reread-required' }));
            guard();
            if (result.status !== 'stored')
                return result;
            // A committed file is NOT proof that the live tool consumes it. Read back
            // through the very same resolver and registration as the next activation.
            let applied = false;
            try {
                const live = await this.prepare();
                if (live.context === context && isDeepStrictEqual(live.saved, result.value)) {
                    await live.resolve(selection, signal);
                    live.check();
                    applied = isDeepStrictEqual(this.store.read(), result.value);
                }
            }
            catch { /* committed, but live confirmation failed */ }
            guard();
            return { status: applied ? 'applied' : 'reload-required', revision: result.value.revision };
        }
    };
})();
export { DelegationSettings };
