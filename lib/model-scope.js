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
/** Owner-only model-scope writes and the config-validation permit that guards them. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { z } from 'zod';
import { authorizeOwner } from "./delegation-settings.js";
export const MODEL_SCOPE_REMOTE_SERVICE = 'codexCliModelScope';
const modelScopeRequest = z.strictObject({
    revision: z.int().nonnegative(),
    models: z.array(z.string().min(1)),
});
function rawModels(value) {
    return value !== null && typeof value === 'object'
        ? value.models
        : undefined;
}
function settingsConflict(error) {
    if (error === null || typeof error !== 'object')
        return undefined;
    const record = error;
    if (record.code !== 'SETTINGS_CONFLICT' || typeof record.message !== 'string'
        || typeof record.expected !== 'number' || typeof record.actual !== 'number')
        return undefined;
    return { message: record.message, expected: record.expected, actual: record.actual };
}
function settingsFailure(ns, error) {
    const conflict = settingsConflict(error);
    if (conflict !== undefined) {
        return new RemoteError('settings/conflict', conflict.message, { ns, expected: conflict.expected, actual: conflict.actual }, { cause: error });
    }
    return new RemoteError('settings/rejected', error instanceof Error ? error.message : String(error), { ns }, { cause: error });
}
/**
 * Register this plugin's own config-validation gate. Raw `models` presence and
 * value are compared directly, so inherited omission and explicit `[]` cannot
 * replace each other through generic settings. A changed candidate passes only
 * with the current instance-local permit and its still-valid owner guard.
 */
export function installModelScopeGuard(ctx, permits) {
    ctx.on('internal/config', (fiber, next) => {
        const candidate = next();
        if (fiber !== ctx.fiber)
            return candidate;
        const before = rawModels(fiber.rawConfig);
        const after = rawModels(candidate);
        if (isDeepStrictEqual(before, after))
            return candidate;
        const permit = permits.getStore();
        if (permit !== undefined && isDeepStrictEqual(permit.models, after)) {
            permit.guard();
            return candidate;
        }
        throw new Error('codex-cli: model scope can only be changed through the owner model-scope settings');
    });
}
/** Narrow owner-only Remote for the new UI's explicit `set models` operations. */
let ModelScopeRemote = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _save_decorators;
    return class ModelScopeRemote extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _save_decorators = [Remote];
            __esDecorate(this, null, _save_decorators, { kind: "method", name: "save", static: false, private: false, access: { has: obj => "save" in obj, get: obj => obj.save }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        ownerCtx = __runInitializers(this, _instanceExtraInitializers);
        ns;
        permits;
        constructor(ownerCtx, ns, permits) {
            super(ownerCtx, MODEL_SCOPE_REMOTE_SERVICE);
            this.ownerCtx = ownerCtx;
            this.ns = ns;
            this.permits = permits;
        }
        authorize(signal) {
            try {
                return authorizeOwner(this.ctx, MODEL_SCOPE_REMOTE_SERVICE, 'save', signal);
            }
            catch (error) {
                throw new RemoteError('settings/rejected', error instanceof Error ? error.message : String(error), { ns: this.ns });
            }
        }
        async save(request, signal) {
            const guard = this.authorize(signal);
            const parsed = modelScopeRequest.safeParse(request);
            if (!parsed.success) {
                throw new RemoteError('settings/rejected', 'codex-cli: model scope write requires only a non-negative revision and a string model list', { ns: this.ns });
            }
            const settings = this.ownerCtx.get('settings');
            if (settings === undefined || typeof settings.mutate !== 'function' || typeof settings.describe !== 'function') {
                throw new RemoteError('settings/rejected', 'codex-cli: settings service is unavailable for model scope', { ns: this.ns });
            }
            const { revision, models } = parsed.data;
            try {
                await this.permits.run({ models, guard }, async () => {
                    await settings.mutate(this.ns, [{ op: 'set', path: ['models'], value: models }], revision);
                });
                const descriptor = settings.describe({ redactSecrets: true }).find(item => item.ns === this.ns);
                if (descriptor === undefined)
                    throw new Error('codex-cli: model scope namespace is no longer configurable');
                return descriptor;
            }
            catch (error) {
                if (error instanceof RemoteError)
                    throw error;
                throw settingsFailure(this.ns, error);
            }
        }
    };
})();
export { ModelScopeRemote };
