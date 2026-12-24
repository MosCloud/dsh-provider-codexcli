import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope';
import { delegationDepthOf } from '@deepseek-ai/dsh-subagent';
import { exactModel, hint, parseTask, readTasks } from "./delegation-task.js";
import { canonicalProvider, describeCodexModel, describeDelegateModel, describeProvider, parseCodexShortcut, parseDelegateModel, resolveDelegateModel, resolveDelegateProvider, } from "./delegation-shortcut.js";
const ACTIVE = 2; // Cordis FiberState.ACTIVE (ambient const enum)
function requireParent(ctx, agent, command, started) {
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
function requireSpawn(ctx, agent, def) {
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
function requireAllowed(ctx, provider, model) {
    const policy = ctx.get('subagentModelSelection');
    if (!policy?.allowedRoutes()?.some(r => r.provider === provider && (!model || r.model === model))) {
        throw new Error('宿主未授权该子任务模型。');
    }
}
const message = (e) => e instanceof Error ? e.message : '委派不可用。';
export function registerCommands(ctx, source) {
    // These are live calls, not task history. Do not install a model tool step
    // or write synthetic tool events. Only our own calls get the extra check.
    const pending = new Map();
    const lifetime = new AbortController();
    ctx.effect(() => () => lifetime.abort());
    ctx.on('tools/execute', async (exec, next) => {
        const check = pending.get(exec.callId);
        if (check)
            await check(exec);
        return next();
    });
    const policy = () => ctx.get('subagentModelSelection')?.allowedRoutes();
    const providers = () => {
        const rows = [...(ctx.llm.listProviders?.() ?? [])];
        const known = new Set(rows.map(row => row.id));
        for (const route of policy() ?? [])
            if (!known.has(route.provider)) {
                known.add(route.provider);
                rows.push({ id: route.provider, name: route.provider });
            }
        return rows;
    };
    async function resolveShortcut(command, raw) {
        const head = raw.trimStart();
        if (command === 'codex-cli') {
            const { catalog, models } = source.snapshot();
            const visible = catalog.visibleRows.filter(row => !models.length || models.includes(row.id));
            const short = parseCodexShortcut(head, visible, catalog.visibleRows);
            if (!short)
                return null;
            return {
                model: short.model, effort: short.effort, prompt: short.prompt,
                label: short.label, display: short.display,
            };
        }
        const found = resolveDelegateProvider(head, providers());
        if (!found)
            return null;
        if (found.provider === 'codex-cli')
            throw new Error('/delegate 仅用于其他提供方；OpenAI 模型请使用 /codex-cli。');
        requireAllowed(ctx, found.provider);
        const catalog = await ctx.llm.listModels(found.provider);
        const allowed = policy();
        const visible = allowed
            ? catalog.filter(row => allowed.some(r => r.provider === found.provider && r.model === row.id))
            : catalog;
        if (!visible.length)
            throw new Error('宿主未授权该子任务模型，或该提供方暂无可用模型。');
        const short = parseDelegateModel(found.rest, found.provider, found.display, catalog, visible);
        return {
            provider: short.provider, model: short.model, prompt: short.prompt, label: short.label,
            display: short.display, models: catalog,
        };
    }
    for (const command of ['codex-cli', 'delegate']) {
        const dedicated = command === 'codex-cli';
        const name = dedicated ? 'subagent_codex_local' : 'subagent';
        const handler = async ({ agent, rawInput, commandId, signal: caller }) => {
            const signal = AbortSignal.any([caller, lifetime.signal]);
            const callId = ('codex-command:' + commandId);
            let dispatched = false;
            let submitted = false;
            let handoff;
            let nativeSelection;
            try {
                const starting = agent.model.current();
                if (!starting?.provider || !starting.model)
                    throw new Error('请先选择主会话模型。');
                const started = { provider: starting.provider, model: starting.model };
                const parent = () => {
                    signal.throwIfAborted();
                    requireParent(ctx, agent, command, started);
                    if (ctx.commands.find(agent, command)?.handler !== handler)
                        throw new Error('命令已变更。');
                    return source.snapshot(); // current built-in route, not just its activation-time id
                };
                parent();
                let task;
                const head = rawInput.trimStart();
                const short = /^使用模型/u.test(head) || /^\s*--/u.test(rawInput)
                    ? null : await resolveShortcut(command, rawInput);
                task = short && (short.model || short.provider) ? short : parseTask(command, rawInput);
                if (!(await readTasks(agent.session)).accepts(commandId, command))
                    throw new Error('任务名称冲突或命令记录不可用。');
                const tool = ctx.tools.get(name, agent);
                if (!tool)
                    throw new Error('当前会话未启用 ' + name + '。');
                const execute = tool.execute;
                const provider = task.provider ? canonicalProvider(task.provider, providers()).id : 'codex-cli';
                if (!dedicated && provider === 'codex-cli') {
                    throw new Error('/delegate 仅支持派发其他提供方模型；OpenAI 模型请使用 /codex-cli。');
                }
                if (!dedicated)
                    requireAllowed(ctx, provider);
                const catalogModels = task.models ?? (task.model ? await ctx.llm.listModels(provider) : undefined);
                const routePolicy = policy();
                const allowedModels = routePolicy
                    ? catalogModels?.filter(row => routePolicy.some(r => r.provider === provider && r.model === row.id))
                    : catalogModels;
                const model = task.model
                    ? dedicated ? exactModel(task.model, catalogModels ?? [])
                        : task.models ? task.model : resolveDelegateModel(task.model, catalogModels ?? [], allowedModels ?? [])
                    : undefined;
                const verify = () => {
                    const { catalog } = parent();
                    if (ctx.tools.get(name, agent) !== tool || tool.execute !== execute)
                        throw new Error('委派工具已变更。');
                    if (dedicated) {
                        const owner = ctx.get('codexCliDedicated');
                        if (!owner?.owns(tool))
                            throw new Error('专用委派工具未由当前插件接管。');
                        // listModels only advertises enabled models. A display name cannot
                        // take over an exact ID omitted by that filter, even after approval.
                        if (task.model && model !== task.model) {
                            if (!catalog.fresh || !catalog.complete || catalog.status !== 'ready')
                                throw new Error('无法核验模型目录，请刷新后重试。');
                            if (catalog.visibleRows.some(row => row.id === task.model))
                                throw new Error('该模型 ID 不可用，请启用该模型或指定其他模型 ID。');
                        }
                    }
                    else {
                        requireSpawn(ctx, agent, tool);
                        requireAllowed(ctx, provider);
                    }
                };
                const effort = task.effort === 'auto' && !dedicated ? undefined : task.effort;
                if (!dedicated)
                    requireAllowed(ctx, provider, model);
                const args = {
                    name: commandId, description: task.label, prompt: task.prompt,
                    ...dedicated ? {} : { provider }, ...model ? { model } : {},
                    ...effort ? { reasoning_effort: effort } : {},
                };
                verify();
                pending.set(callId, async (exec) => {
                    if (dispatched || exec.agent !== agent || exec.definition !== tool)
                        throw new Error('委派作用域已变更。');
                    if (!dedicated && model) {
                        // Native continuable spawn does not preflight the model. Check the
                        // allowed target after any approval, without imposing Codex defaults.
                        requireAllowed(ctx, provider, model);
                        await ctx.llm.resolveCallConfig({ provider, model, reasoningEffort: effort }, signal);
                        requireAllowed(ctx, provider, model);
                    }
                    verify();
                    // The dedicated tool has its own async preflight. Only its final
                    // handoff can make acceptance uncertain; a bad preset/level cannot.
                    if (dedicated) {
                        source.commandChecks.set(exec, selection => {
                            parent();
                            submitted = true;
                            handoff = selection;
                        });
                    }
                    else {
                        if (model && catalogModels) {
                            const received = typeof exec.arguments === 'string'
                                ? JSON.parse(exec.arguments) : args;
                            nativeSelection = { provider, model, effort: received.reasoning_effort };
                        }
                        submitted = true;
                    }
                    dispatched = true;
                });
                const batch = await ctx.tools.execute({
                    agent, signal, calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(args) }],
                });
                const result = batch.results[0]?.result;
                if (result?.isError) {
                    if (result.error.info?.code === 'ACTIVATION_LIMIT_REACHED')
                        submitted = false;
                    throw new Error(result.error.message);
                }
                const value = result?.value;
                if (!submitted || batch.results.length !== 1 || batch.results[0]?.callId !== callId
                    || value?.kind !== 'activation' || value.name !== commandId)
                    throw new Error('工具未返回可确认的任务。');
                const child = await ctx.subagents.resolveName(agent, commandId, signal);
                if (!(await readTasks(agent.session)).matches(commandId, child, task.label))
                    throw new Error('子任务目录尚未确认。');
                const effortText = (value) => !value || value === 'auto' ? 'Auto' : value;
                const selection = dedicated
                    ? describeCodexModel(handoff?.model ?? model ?? '', source.snapshot().catalog.visibleRows, task.display?.model)
                        + ' · ' + effortText(handoff?.effort ?? task.effort)
                    : describeProvider(nativeSelection?.provider ?? provider, providers()) + ' · '
                        + (nativeSelection?.model ? task.display?.model ?? describeDelegateModel(nativeSelection.model, catalogModels ?? []) : '默认')
                        + ' · ' + effortText(nativeSelection?.effort);
                return { kind: 'success', text: '已受理 · ' + selection + ' · ' + commandId + ' · ' + task.label };
            }
            catch (error) {
                const prefix = submitted ? '受理待核对，请先查看子任务目录，勿重复提交。' : '未受理。';
                return { kind: 'error', text: prefix + message(error) };
            }
            finally {
                pending.delete(callId);
            }
        };
        try {
            ctx.commands.register({
                name: command, recordInput: false, input: { hint: hint[command] },
                description: (dedicated ? '派发 Codex 子任务' : '派发其他已授权模型的子任务')
                    + '；短标题（默认正文首行）可能进入主会话上下文。',
                handler,
            });
        }
        catch (error) {
            ctx.logger.warn('codex-cli: /' + command + ' registration unavailable: ' + message(error));
        }
    }
}
