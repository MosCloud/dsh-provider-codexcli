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
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
export const CATALOG_REMOTE_SERVICE = 'codexCliCatalog';
export const CATALOG_PROTOCOL_VERSION = 1;
const activeByContext = new WeakMap();
function forbidden(message = 'codex-cli: owner authorization is required for catalogue reads') {
    return Object.assign(new Error(message), { code: 'codex-cli/catalog-forbidden' });
}
function unavailable(message = 'codex-cli: catalogue service is unavailable') {
    return Object.assign(new Error(message), { code: 'codex-cli/catalog-unavailable' });
}
function cloneSnapshot(snapshot) {
    const status = snapshot.status;
    const failure = snapshot.failure;
    return {
        instanceId: snapshot.instanceId,
        sourceEpoch: snapshot.sourceEpoch,
        snapshotGeneration: snapshot.snapshotGeneration,
        routes: snapshot.routes.map(route => ({ provider: route.provider, mode: route.mode })),
        status,
        complete: snapshot.complete,
        fresh: snapshot.fresh,
        visibleRows: snapshot.visibleRows.map(row => ({
            id: row.id,
            name: row.name,
            efforts: [...row.efforts],
            defaultEffort: row.defaultEffort,
        })),
        ...(failure === undefined ? {} : { failure }),
    };
}
/**
 * Read-only catalogue Remote. It never spawns or refreshes a CLI child, and it
 * reads only the existing in-memory snapshot after strict owner authorization.
 */
let CatalogRemote = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _read_decorators;
    return class CatalogRemote extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _read_decorators = [Remote];
            __esDecorate(this, null, _read_decorators, { kind: "method", name: "read", static: false, private: false, access: { has: obj => "read" in obj, get: obj => obj.read }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        ownerCtx = __runInitializers(this, _instanceExtraInitializers);
        snapshot;
        routeState;
        cliVersion;
        closed = false;
        constructor(ownerCtx, snapshot, routeState, cliVersion) {
            const existing = activeByContext.get(ownerCtx);
            if (existing !== undefined && !existing.closed) {
                throw unavailable('codex-cli: another catalogue Remote instance is already active for this context');
            }
            super(ownerCtx, CATALOG_REMOTE_SERVICE);
            this.ownerCtx = ownerCtx;
            this.snapshot = snapshot;
            this.routeState = routeState;
            this.cliVersion = cliVersion;
            activeByContext.set(ownerCtx, this);
            ownerCtx.effect(() => () => {
                this.closed = true;
                if (activeByContext.get(ownerCtx) === this)
                    activeByContext.delete(ownerCtx);
            }, 'codex-cli: catalogue remote cleanup');
        }
        assertOwner(signal) {
            if (this.closed)
                throw unavailable();
            // Cordis rebinds `this.ctx` to the accessing call Context, which carries invocation.
            const ctx = this.ctx;
            const invocation = ctx.invocation;
            // Positive proof only: missing invocation is not the owner. Never use
            // principalOf(...) === undefined as authorization.
            if (invocation === undefined)
                throw forbidden();
            const peer = invocation.peer;
            const principal = peer?.principal;
            if (principal?.kind !== 'owner')
                throw forbidden();
            if (invocation.service !== CATALOG_REMOTE_SERVICE)
                throw forbidden();
            const request = invocation.request;
            if (request?.namespace !== CATALOG_REMOTE_SERVICE || request?.method !== 'read')
                throw forbidden();
            const args = request?.args;
            if (args !== null && typeof args === 'object' && !Array.isArray(args) && Object.keys(args).length > 0) {
                throw forbidden('codex-cli: catalogue read accepts no business arguments');
            }
            if (args !== undefined && args !== null && (typeof args !== 'object' || Array.isArray(args)))
                throw forbidden();
            if (signal?.aborted === true || invocation.signal?.aborted === true) {
                throw Object.assign(new Error('codex-cli: catalogue read cancelled'), { code: 'ABORT_ERR', name: 'AbortError' });
            }
        }
        /** Zero-business-argument read; optional trailing signal is the carrier cancellation. */
        async read(signal) {
            this.assertOwner(signal);
            let snapshot;
            try {
                snapshot = this.snapshot();
            }
            catch {
                throw unavailable('codex-cli: catalogue snapshot is unavailable');
            }
            if (signal?.aborted === true) {
                throw Object.assign(new Error('codex-cli: catalogue read cancelled'), { code: 'ABORT_ERR', name: 'AbortError' });
            }
            const state = this.routeState?.();
            const cliVersion = this.cliVersion?.();
            return {
                protocolVersion: CATALOG_PROTOCOL_VERSION,
                snapshot: cloneSnapshot(snapshot),
                ...(typeof cliVersion === 'string' && /^\d+\.\d+\.\d+$/.test(cliVersion) ? { cliVersion } : {}),
                ...(state === undefined ? {} : { routeState: {
                        ...(state.builtinPlanned === undefined ? {} : { builtinPlanned: state.builtinPlanned }),
                        ...(state.dedicatedRegistered === undefined ? {} : { dedicatedRegistered: state.dedicatedRegistered }),
                        registered: state.registered.map(row => ({ provider: row.provider, displayName: row.displayName, mode: row.mode, ...(row.builtin ? { builtin: true } : {}) })),
                        rejected: state.rejected.map(row => ({ provider: row.provider, reason: row.reason })),
                    } }),
            };
        }
    };
})();
export { CatalogRemote };
