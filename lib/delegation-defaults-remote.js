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
import { inspectDelegationRuntimeEvidence } from "./delegation-runtime-evidence.js";
export const DELEGATION_DEFAULTS_REMOTE_SERVICE = 'codexCliDelegationDefaults';
export const DELEGATION_DEFAULTS_PROTOCOL_VERSION = 1;
const activeByContext = new WeakMap();
const forbidden = (m = 'codex-cli: owner authorization is required for delegation defaults reads') => Object.assign(new Error(m), { code: 'codex-cli/delegation-defaults-forbidden' });
const unavailable = (m = 'codex-cli: delegation defaults evidence unavailable') => Object.assign(new Error(m), { code: 'codex-cli/delegation-defaults-unavailable' });
const aborted = () => Object.assign(new Error(ABORT_ERROR_MESSAGE), { code: 'ABORT_ERR', name: 'AbortError' });
const ABORT_ERROR_MESSAGE = 'codex-cli: delegation defaults read cancelled';
function safeReason(raw, failure, checked) {
    const r = typeof raw === 'string' ? raw : '';
    const configured = r !== 'runtime-evidence-missing' && r !== 'configured-fixed-row-missing' && r !== 'configured-fixed-row-duplicate' && r !== 'configured-fixed-row-identity-or-disabled' && r !== 'config-unreadable' && r !== 'dynamic-effective-config-unprovable' && r !== 'configured-fixed-row-contract-mismatch';
    const active = configured && r !== 'fiber-not-active' && r !== 'fiber-transition-in-progress' && r !== 'raw-effective-config-differs-pending-reload-or-other-fields' && r !== 'tool-observation-missing' && r !== 'spawn-provider-missing' && r !== 'preset-read-failed' && r !== 'preset-unavailable-or-mismatch' && r !== 'route-state-missing' && r !== 'route-state-invalid' && r !== 'agent-route-not-registered' && r !== 'entry-identity-changed-discard' && r !== 'fiber-generation-changed-discard' && r !== 'catalog-evidence-changed-discard';
    const allowed = new Set(['runtime-evidence-missing', 'configured-fixed-row-missing', 'configured-fixed-row-duplicate', 'configured-fixed-row-identity-or-disabled', 'config-unreadable', 'dynamic-effective-config-unprovable', 'configured-fixed-row-contract-mismatch', 'fiber-not-active', 'fiber-transition-in-progress', 'raw-effective-config-differs-pending-reload-or-other-fields', 'tool-observation-missing', 'spawn-provider-missing', 'preset-read-failed', 'preset-unavailable-or-mismatch', 'route-state-missing', 'route-state-invalid', 'agent-route-not-registered', 'entry-identity-changed-discard', 'fiber-generation-changed-discard', 'catalog-evidence-changed-discard', 'previous-catalog-evidence-untrusted', 'tool-registration-origin-unverified']);
    const failures = new Set(['runtime-services-missing', 'config-addressability-unverified', 'catalog-or-model-scope-untrusted', 'preset-unavailable-or-unstable', 'preset-changed-during-read', 'runtime-services-changed-during-read', 'evidence-changed-during-read']);
    if (typeof failure === 'string' && failures.has(failure))
        return { reason: failure, configured: false, active: false };
    return { reason: allowed.has(r) ? r : 'runtime-evidence-unavailable', configured: checked?.configured === true, active: checked?.active === true };
}
function cancellable(factory, signals) {
    return new Promise((resolve, reject) => {
        let done = false;
        const cleanup = () => { for (const signal of signals)
            signal?.removeEventListener('abort', onAbort); };
        const onAbort = () => { if (done)
            return; done = true; cleanup(); reject(Object.assign(new Error(ABORT_ERROR_MESSAGE), { code: 'ABORT_ERR', name: 'AbortError' })); };
        for (const signal of signals) {
            if (signal?.aborted === true) {
                onAbort();
                return;
            }
            signal?.addEventListener('abort', onAbort, { once: true });
        }
        let promise;
        try {
            promise = factory();
        }
        catch (error) {
            done = true;
            cleanup();
            reject(error);
            return;
        }
        promise.then(value => { if (done)
            return; done = true; cleanup(); resolve(value); }, error => { if (done)
            return; done = true; cleanup(); reject(error); });
    });
}
let DelegationDefaultsRemote = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _read_decorators;
    return class DelegationDefaultsRemote extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _read_decorators = [Remote];
            __esDecorate(this, null, _read_decorators, { kind: "method", name: "read", static: false, private: false, access: { has: obj => "read" in obj, get: obj => obj.read }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        ownerCtx = __runInitializers(this, _instanceExtraInitializers);
        witness;
        closed = false;
        constructor(ownerCtx, witness) {
            if (activeByContext.has(ownerCtx))
                throw unavailable('codex-cli: another delegation defaults Remote is already active for this context');
            super(ownerCtx, DELEGATION_DEFAULTS_REMOTE_SERVICE);
            this.ownerCtx = ownerCtx;
            this.witness = witness;
            activeByContext.set(ownerCtx, this);
            ownerCtx.effect(() => () => { this.closed = true; if (activeByContext.get(ownerCtx) === this)
                activeByContext.delete(ownerCtx); }, 'codex-cli: delegation defaults remote cleanup');
        }
        invocation() { return this.ctx.invocation; }
        authorize(signal) {
            if (this.closed)
                throw unavailable();
            const invocation = this.invocation();
            if (invocation === undefined || invocation.peer?.principal?.kind !== 'owner')
                throw forbidden();
            if (typeof invocation.peer.id !== 'string' || invocation.peer.id.trim().length === 0)
                throw forbidden('codex-cli: owner peer identity is required for delegation defaults reads');
            if (invocation.service !== DELEGATION_DEFAULTS_REMOTE_SERVICE)
                throw forbidden();
            const req = invocation.request;
            if (req?.namespace !== DELEGATION_DEFAULTS_REMOTE_SERVICE || req?.method !== 'read')
                throw forbidden();
            if (req.args !== undefined && (req.args === null || typeof req.args !== 'object' || Array.isArray(req.args) || Object.keys(req.args).length > 0))
                throw forbidden('codex-cli: delegation defaults read accepts no business arguments');
            if (signal?.aborted === true || invocation.signal?.aborted === true || invocation.peer?.signal?.aborted === true)
                throw aborted();
            return { invocation, peerId: invocation.peer.id };
        }
        async read(signal) {
            const first = this.authorize(signal);
            const peerSignal = first.invocation.peer?.signal;
            let witness;
            const guardController = new AbortController();
            const signals = [signal, first.invocation.signal, peerSignal];
            const onOuterAbort = () => guardController.abort();
            for (const s of signals)
                s?.addEventListener('abort', onOuterAbort, { once: true });
            try {
                witness = await cancellable(async () => {
                    // Synchronous pre-start recheck inside the cancellable factory: no microtask window before witness starts.
                    const pre = this.authorize(signal);
                    if (pre.invocation !== first.invocation || pre.peerId !== first.peerId)
                        throw forbidden('codex-cli: delegation defaults authorization changed before read');
                    if (guardController.signal.aborted)
                        throw aborted();
                    return await this.witness({ signal: guardController.signal, authorized: () => { try {
                            const current = this.authorize(signal);
                            return current.invocation === first.invocation && current.peerId === first.peerId;
                        }
                        catch {
                            return false;
                        } } });
                }, signals);
            }
            catch (error) {
                if (error instanceof Error && error.name === 'AbortError')
                    throw aborted();
                throw unavailable();
            }
            finally {
                for (const s of signals)
                    s?.removeEventListener('abort', onOuterAbort);
            }
            if (signal?.aborted === true || first.invocation.signal?.aborted === true || peerSignal?.aborted === true)
                throw aborted();
            const second = this.authorize(signal);
            if (second.invocation !== first.invocation || second.peerId !== first.peerId)
                throw forbidden('codex-cli: delegation defaults authorization changed during read');
            try {
                const runtime = witness?.runtime;
                const failureReason = witness?.failureReason;
                const checked = inspectDelegationRuntimeEvidence(runtime);
                const safe = safeReason(checked.reason, failureReason, checked);
                return { protocolVersion: DELEGATION_DEFAULTS_PROTOCOL_VERSION, availability: 'unverified', reason: safe.reason, configured: safe.configured, active: safe.active, registrationVerified: false, candidates: [] };
            }
            catch {
                throw unavailable();
            }
        }
    };
})();
export { DelegationDefaultsRemote };
