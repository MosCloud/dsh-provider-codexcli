import { DelegationDispatch, DelegationSubmitError, allowedRoutes, providerRows, requireAllowed, requireParent, requireSpawn, } from "./delegation-dispatch.js";
import { exactModel, hint, parseTask, readTasks } from "./delegation-task.js";
import { canonicalProvider, describeCodexModel, describeDelegateModel, describeProvider, parseCodexShortcut, parseDelegateModel, resolveDelegateModel, resolveDelegateProvider, } from "./delegation-shortcut.js";
const message = (e) => e instanceof Error ? e.message : '委派不可用。';
export function registerCommands(ctx, source) {
    const dispatch = new DelegationDispatch(ctx, source);
    const lifetime = new AbortController();
    ctx.effect(() => () => lifetime.abort());
    const policy = () => allowedRoutes(ctx);
    const providers = () => providerRows(ctx);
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
                const outcome = await dispatch.submit({
                    tool, toolName: name, agent, signal, callId, args, verify,
                    finalCheck: dedicated ? parent : undefined,
                    afterApproval: async () => {
                        if (!dedicated && model) {
                            // Native continuable spawn does not preflight the model. Check the
                            // allowed target after any approval, without imposing Codex defaults.
                            signal.throwIfAborted();
                            requireAllowed(ctx, provider, model);
                            await ctx.llm.resolveCallConfig({ provider, model, reasoningEffort: effort }, signal);
                            requireAllowed(ctx, provider, model);
                        }
                    },
                    onHandoff: selection => { handoff = selection; },
                    onNative: received => {
                        if (model && catalogModels)
                            nativeSelection = { provider, model, effort: received.reasoning_effort };
                    },
                });
                submitted = outcome.submitted;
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
                const failed = error instanceof DelegationSubmitError ? error.submitted : submitted;
                const prefix = failed ? '受理待核对，请先查看子任务目录，勿重复提交。' : '未受理。';
                return { kind: 'error', text: prefix + message(error) };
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
