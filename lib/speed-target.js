var __addDisposableResource = (this && this.__addDisposableResource) || function (env, value, async) {
    if (value !== null && value !== void 0) {
        if (typeof value !== "object" && typeof value !== "function") throw new TypeError("Object expected.");
        var dispose, inner;
        if (async) {
            if (!Symbol.asyncDispose) throw new TypeError("Symbol.asyncDispose is not defined.");
            dispose = value[Symbol.asyncDispose];
        }
        if (dispose === void 0) {
            if (!Symbol.dispose) throw new TypeError("Symbol.dispose is not defined.");
            dispose = value[Symbol.dispose];
            if (async) inner = dispose;
        }
        if (typeof dispose !== "function") throw new TypeError("Object not disposable.");
        if (inner) dispose = function() { try { inner.call(this); } catch (e) { return Promise.reject(e); } };
        env.stack.push({ value: value, dispose: dispose, async: async });
    }
    else if (async) {
        env.stack.push({ async: true });
    }
    return value;
};
var __disposeResources = (this && this.__disposeResources) || (function (SuppressedError) {
    return function (env) {
        function fail(e) {
            env.error = env.hasError ? new SuppressedError(e, env.error, "An error was suppressed during disposal.") : e;
            env.hasError = true;
        }
        var r, s = 0;
        function next() {
            while (r = env.stack.pop()) {
                try {
                    if (!r.async && s === 1) return s = 0, env.stack.push(r), Promise.resolve().then(next);
                    if (r.dispose) {
                        var result = r.dispose.call(r.value);
                        if (r.async) return s |= 2, Promise.resolve(result).then(next, function(e) { fail(e); return next(); });
                    }
                    else s |= 1;
                }
                catch (e) {
                    fail(e);
                }
            }
            if (s === 1) return env.hasError ? Promise.reject(env.error) : Promise.resolve();
            if (env.hasError) throw env.error;
        }
        return next();
    };
})(typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
});
import { randomUUID } from 'node:crypto';
import { hash } from "./speed-store.js";
const denied = () => new Error('Codex speed requires an active or verified continuable session.');
const tokens = new WeakMap();
function token(session) {
    if (!tokens.has(session))
        tokens.set(session, randomUUID());
    return tokens.get(session);
}
// Neither a request's sid nor its model is proof of the live selection.
export function liveSpeedModel(ctx, session) {
    const agent = ctx.get('agents')?.get(session.id);
    if (!agent || agent.session !== session || ctx.get('sessions')?.get(session.id) !== session)
        return;
    const origin = session.header.origin ?? 'ordinary';
    if (origin === 'subagent') {
        const child = ctx.get('sessionProjections')?.getProjections(session, ['subagent']).values.subagent;
        const root = ctx.get('subagents')?.rootOf(agent);
        if (!root || root === agent || child?.mode !== 'continuable' || !session.isOwnSeq(child.seq))
            return;
    }
    else if (origin !== 'ordinary')
        return;
    const defaults = ctx.get('agentDefaultModel');
    const current = agent.model.current() ?? (origin === 'ordinary' ? defaults?.currentSelection() : undefined);
    return current?.provider === 'codex-cli' ? current.model : undefined;
}
export async function speedTarget(ctx, id, authorize, signal) {
    const env_1 = { stack: [], error: void 0, hasError: false };
    try {
        const agents = ctx.get('agents');
        const sessions = ctx.get('sessions');
        const sub = ctx.get('subagents');
        const session = sessions?.get(id);
        const agent = agents?.get(id);
        const guard = () => {
            authorize();
            if (!agents || !sessions || ctx.get('sessions')?.get(id) !== session || ctx.get('agents')?.get(id) !== agent
                || ctx.get('remoteAccess')?.allows({ kind: 'session', id }) !== true)
                throw denied();
        };
        guard();
        if (agent || session) {
            if (!agent || !session || agent.id !== id || agent.session !== session || session.id !== id
                || !Number.isSafeInteger(session.header.createdAt))
                throw denied();
            const model = liveSpeedModel(ctx, session);
            if (!model)
                throw denied();
            const check = () => {
                guard();
                if (liveSpeedModel(ctx, session) !== model)
                    throw denied();
            };
            check();
            return { session, model, identity: token(session), check };
        }
        // Idle children are unloaded. Prove each parent edge (including creation
        // time) up to the exact live root, just as continuation requires.
        const query = ctx.get('sessionQuery');
        if (!query || !sub)
            throw denied();
        const observe = async (key) => {
            try {
                return await query.observeSession(key, { signal });
            }
            catch {
                throw denied();
            }
        };
        const child = __addDisposableResource(env_1, await observe(id), false);
        guard();
        const choice = child.projections?.values.modelSelection?.next;
        if (child.source !== 'prepared' || child.header.id !== id || child.header.origin !== 'subagent'
            || choice?.provider !== 'codex-cli' || !choice.model)
            throw denied();
        const seen = new Set();
        const facts = ({ header, projections, source, inheritedEventCount }) => ({ header, projections, source, inheritedEventCount });
        let cut = facts(child);
        while (cut.header.origin === 'subagent') {
            const env_2 = { stack: [], error: void 0, hasError: false };
            try {
                const { id: member, createdAt, parentSession } = cut.header;
                const descriptor = cut.projections?.values.subagent;
                if (!parentSession || seen.has(member) || !descriptor || descriptor.mode !== 'continuable'
                    || descriptor.seq < cut.inheritedEventCount)
                    throw denied();
                seen.add(member);
                const parent = __addDisposableResource(env_2, await observe(parentSession), false);
                guard();
                if (parent.header.id !== parentSession || !parent.projections?.values.subagentCatalog?.some(e => e.id === member && e.createdAt === createdAt && e.mode === 'continuable'))
                    throw denied();
                cut = facts(parent);
            }
            catch (e_1) {
                env_2.error = e_1;
                env_2.hasError = true;
            }
            finally {
                __disposeResources(env_2);
            }
        }
        const rootId = cut.header.id;
        const root = agents?.get(rootId);
        if (!root || cut.source !== 'live' || root.session.header.createdAt !== cut.header.createdAt)
            throw denied();
        const check = () => {
            guard();
            if (ctx.get('agents')?.get(rootId) !== root || ctx.get('sessions')?.get(rootId) !== root.session
                || ctx.get('subagents')?.rootOf(root) !== root)
                throw denied();
        };
        check();
        // The header is the original directory, not necessarily the latest one.
        const preparedCwd = child.projections?.values.workingDirectory ?? null;
        return { session: { id, header: child.header, preparedCwd }, model: choice.model,
            identity: hash(token(root.session), child.cursor, child.header.createdAt, preparedCwd), check, cold: true };
    }
    catch (e_2) {
        env_1.error = e_2;
        env_1.hasError = true;
    }
    finally {
        __disposeResources(env_1);
    }
}
