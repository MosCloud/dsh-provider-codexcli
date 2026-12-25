import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope';
import { delegationDepthOf } from '@deepseek-ai/dsh-subagent';
const ACTIVE = 2; // Cordis FiberState.ACTIVE (ambient const enum)
export const messageOf = (error) => error instanceof Error ? error.message : '委派不可用。';
export function requireParent(ctx, agent, command, started) {
    const current = agent.model.current();
    if (ctx.agents.get(agent.id) !== agent || ctx.sessions.get(agent.id) !== agent.session
        || (agent.session.header.origin ?? 'ordinary') !== 'ordinary'
        || delegationDepthOf(agent) !== 0 || ctx.subagents.rootOf(agent) !== agent
        || current?.provider !== started.provider || current?.model !== started.model) {
        throw new Error('仅支持当前在线且模型未切换的主会话。');
    }
    if (command === 'delegate' && started.provider !== 'codex-cli') {
        throw new Error('/delegate 仅支持 OpenAI (Codex CLI) 主会话。');
    }
    if (!ctx.subagents.resolveMaxDepth())
        throw new Error('宿主已禁止子任务。');
}
// In rc.4 web the global row is off. The parent retains a particular preset
// generation. Neither the current preset document nor a tool name proves which.
export function requireSpawn(ctx, agent, def) {
    const scope = scopeParentOf(agent);
    if (!scope || ctx.tools.get('subagent', scope) !== def || ctx.tools.get('subagent') === def) {
        throw new Error('当前会话未使用原生本地委派工具。');
    }
    for (const runtime of ctx.registry.values()) {
        for (const fiber of runtime.fibers) {
            if (fiber.entry?.options.name !== '@deepseek-ai/dsh-tool-subagent'
                || fiber.state !== ACTIVE || scopeOf(fiber.ctx) !== scope)
                continue;
            const config = fiber.effectiveConfig;
            if (config.toolName === 'subagent' && config.provider === 'spawn' && config.modelSelection === true
                && config.maxDepth !== 'provider-managed' && config.maxDepth !== 0
                && ctx.subagents.getProvider('spawn')?.continuable)
                return;
        }
    }
    throw new Error('需要当前父会话启用本地 spawn 和模型选择。');
}
export function requireAllowed(ctx, provider, model) {
    const policy = ctx.get('subagentModelSelection');
    if (!policy?.allowedRoutes()?.some(r => r.provider === provider && (!model || r.model === model))) {
        throw new Error('宿主未授权该子任务模型。');
    }
}
export function providerRows(ctx) {
    const rows = [...(ctx.llm.listProviders?.() ?? [])];
    const known = new Set(rows.map(row => row.id));
    for (const route of ctx.get('subagentModelSelection')?.allowedRoutes() ?? []) {
        if (!known.has(route.provider)) {
            known.add(route.provider);
            rows.push({ id: route.provider, name: route.provider });
        }
    }
    return rows;
}
export function allowedRoutes(ctx) {
    return ctx.get('subagentModelSelection')?.allowedRoutes();
}
export class DelegationSubmitError extends Error {
    submitted;
    constructor(message, submitted) {
        super(message);
        this.name = 'DelegationSubmitError';
        this.submitted = submitted;
    }
}
/** Owns `ctx.tools.execute`, the post-approval recheck and confirmation of one submitted task. */
export class DelegationDispatch {
    ctx;
    source;
    pending = new Map();
    constructor(ctx, source) {
        this.ctx = ctx;
        this.source = source;
        // These are live calls, not task history. Do not install a model tool step
        // or write synthetic tool events. Only our own calls get the extra check.
        ctx.on('tools/execute', async (exec, next) => {
            const check = this.pending.get(exec.callId);
            if (check)
                await check(exec);
            return next();
        });
    }
    /** Run one existing host tool with the same exact scope, approval and target checks. */
    async execute(call) {
        const { tool, toolName, agent, signal, callId, args, verify } = call;
        let dispatched = false;
        try {
            verify();
            this.pending.set(callId, async (exec) => {
                if (dispatched || exec.agent !== agent || exec.definition !== tool)
                    throw new Error('工具调用作用域已变更。');
                await call.beforeDispatch?.();
                verify();
                dispatched = true;
            });
            signal.throwIfAborted();
            const batch = await this.ctx.tools.execute({
                agent, signal, calls: [{ type: 'tool-call', id: callId, name: toolName, arguments: JSON.stringify(args) }],
            });
            const entry = batch.results[0];
            if (batch.results.length !== 1 || entry?.callId !== callId || !dispatched) {
                if (entry?.result?.isError)
                    throw new Error(entry.result.error.message);
                throw new Error('宿主工具未执行或返回不匹配。');
            }
            return entry.result;
        }
        finally {
            this.pending.delete(callId);
        }
    }
    async submit(call) {
        const { tool, toolName, agent, signal, callId, args, verify } = call;
        let dispatched = false;
        let submitted = false;
        try {
            verify();
            this.pending.set(callId, async (exec) => {
                if (dispatched || exec.agent !== agent || exec.definition !== tool)
                    throw new Error('委派作用域已变更。');
                await call.afterApproval?.();
                verify();
                if (toolName === 'subagent_codex_local') {
                    // The dedicated tool has its own async preflight. Only its final
                    // handoff can make acceptance uncertain; a bad preset/level cannot.
                    this.source.commandChecks.set(exec, selection => {
                        ;
                        (call.finalCheck ?? verify)();
                        submitted = true;
                        call.onHandoff?.(selection);
                    });
                }
                else {
                    if (call.onNative !== undefined) {
                        const received = (typeof exec.arguments === 'string'
                            ? JSON.parse(exec.arguments) : args);
                        call.onNative(received);
                    }
                    submitted = true;
                }
                dispatched = true;
            });
            const batch = await this.ctx.tools.execute({
                agent, signal, calls: [{ type: 'tool-call', id: callId, name: toolName, arguments: JSON.stringify(args) }],
            });
            const result = batch.results[0]?.result;
            if (result?.isError) {
                if (result.error.info?.code === 'ACTIVATION_LIMIT_REACHED')
                    submitted = false;
                throw new DelegationSubmitError(result.error.message, submitted);
            }
            const value = result?.value;
            if (!submitted || batch.results.length !== 1 || batch.results[0]?.callId !== callId
                || value?.kind !== 'activation' || value.name !== args.name)
                throw new Error('工具未返回可确认的任务。');
            return { submitted, value };
        }
        catch (error) {
            if (error instanceof DelegationSubmitError)
                throw error;
            throw new DelegationSubmitError(messageOf(error), submitted);
        }
        finally {
            this.pending.delete(callId);
        }
    }
}
