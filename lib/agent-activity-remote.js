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
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { emptyActivityView } from "./agent-activity-store.js";
export const AGENT_ACTIVITY_SERVICE = 'codexCliAgentActivity';
function awaitCancellable(promise, signals) {
    return new Promise((resolve, reject) => {
        let done = false;
        const cleanup = () => { for (const signal of signals)
            signal?.removeEventListener('abort', onAbort); };
        const onAbort = () => {
            if (done)
                return;
            done = true;
            cleanup();
            const reason = signals.find(signal => signal?.aborted === true)?.reason;
            reject(reason instanceof Error ? reason : Object.assign(new Error('codex-cli: activity read aborted'), { name: 'AbortError' }));
        };
        for (const signal of signals) {
            if (signal?.aborted === true) {
                onAbort();
                return;
            }
            signal?.addEventListener('abort', onAbort, { once: true });
        }
        promise.then(() => { if (done)
            return; done = true; cleanup(); resolve(); }, error => { if (done)
            return; done = true; cleanup(); reject(error); });
    });
}
/** Keep the old session reader for installed clients. The live client reads one key. */
let AgentActivityRemote = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _read_decorators;
    let _readTurn_decorators;
    return class AgentActivityRemote extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _read_decorators = [Remote({
                    resources: {
                        session: (request) => request.sessionId,
                    },
                })];
            _readTurn_decorators = [Remote({ resources: { session: (request) => request.sessionId } })];
            __esDecorate(this, null, _read_decorators, { kind: "method", name: "read", static: false, private: false, access: { has: obj => "read" in obj, get: obj => obj.read }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _readTurn_decorators, { kind: "method", name: "readTurn", static: false, private: false, access: { has: obj => "readTurn" in obj, get: obj => obj.readTurn }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        store = __runInitializers(this, _instanceExtraInitializers);
        constructor(ctx, store) {
            super(ctx, AGENT_ACTIVITY_SERVICE);
            this.store = store;
        }
        async read(request, signal) {
            return this.authorized(request, signal);
        }
        async readTurn(request, signal) {
            const turn = request?.turn;
            if (!Number.isSafeInteger(turn) || turn < 0)
                throw new TypeError('codex-cli: invalid activity turn');
            return this.authorized(request, signal, turn);
        }
        async authorized(request, signal, turn) {
            signal?.throwIfAborted();
            if (typeof request?.sessionId !== 'string' || request.sessionId.length === 0) {
                throw new TypeError('codex-cli: activity read requires a sessionId');
            }
            const sessionId = request.sessionId;
            const peerSignal = this.ctx.invocation?.peer?.signal;
            peerSignal?.throwIfAborted();
            const store = this.store();
            if (store === undefined)
                return emptyActivityView();
            const tail = typeof store.captureReadBarrier === 'function' ? store.captureReadBarrier(sessionId) : store.flush();
            await awaitCancellable(tail, [signal, peerSignal]);
            signal?.throwIfAborted();
            peerSignal?.throwIfAborted();
            // A replaced/unmounted store is never read through the old reference.
            if (this.store() !== store)
                return emptyActivityView();
            const ctx = this.ctx;
            if (ctx.invocation !== undefined) {
                // Read through Context.get: this plugin does not declare a remoteAccess
                // inject, and Cordis rejects direct property access on an uninjected ctx.
                const access = ctx.get?.('remoteAccess');
                if (access === undefined || typeof access.allows !== 'function' || access.allows({ kind: 'session', id: sessionId }) !== true) {
                    const action = AGENT_ACTIVITY_SERVICE + (turn === undefined ? '/read' : '/readTurn');
                    throw new RemoteError('remote-access/denied', 'remote access: ' + action + ': access denied (policy-failed)', { action, reason: 'policy-failed' });
                }
            }
            return turn === undefined ? store.readSession(sessionId) : store.readTurn(sessionId, turn);
        }
    };
})();
export { AgentActivityRemote };
