import { delegationDepthOf } from '@deepseek-ai/dsh-subagent';
import { DelegationDispatch, DelegationSubmitError, allowedRoutes, messageOf, providerRows, requireAllowed, requireSpawn, } from "./delegation-dispatch.js";
import { canonicalProvider, describeCodexModel, describeDelegateModel, describeProvider, resolveCodexModel, resolveDelegateModel, } from "./delegation-shortcut.js";
import { directTaskName, readTasks, title } from "./delegation-task.js";
export const DELEGATION_TOOLS = Object.freeze([
    {
        type: 'function', name: 'dsh_delegate',
        description: 'Start a new independent DSH subagent task on another model and return acceptance with the task name and actual selection. Give it a self-contained task; DSH delivers the subagent result and completion notice to this conversation automatically, so do not wait, poll, or duplicate the call. Omit provider/model to use the configured OpenAI delegation defaults; pass provider and exact model from dsh_list_subagent_models for other authorized providers. Use only to actually delegate work requested or clearly needed, never to discuss or compare models, when the user asked you to work independently, or to find or message an existing agent.',
        inputSchema: {
            type: 'object', additionalProperties: false, required: ['task'],
            properties: {
                task: { type: 'string', description: 'Self-contained task and all context the subagent needs.' },
                description: { type: 'string', description: 'Optional short task label in the user’s language.' },
                provider: { type: 'string', description: 'Provider id or name from dsh_list_subagent_models; omit for OpenAI codex-cli defaults.' },
                model: { type: 'string', description: 'Exact authorized model id or full display name. Omit to use the configured OpenAI default.' },
                reasoning_effort: { type: 'string', description: 'Optional supported reasoning effort or auto; otherwise the target’s own default applies.' },
            },
        },
    },
    {
        type: 'function', name: 'dsh_list_subagent_models',
        description: 'Read-only lookup of authorized subagent providers, models and reasoning efforts through DSH. Call on demand when choosing a model; it starts no task and changes nothing. No arguments lists providers; provider lists its models; provider plus model lists that model’s reasoning efforts.',
        inputSchema: {
            type: 'object', additionalProperties: false,
            properties: {
                provider: { type: 'string', description: 'Provider id from the no-argument listing.' },
                model: { type: 'string', description: 'Exact model id; requires provider.' },
            },
        },
    },
]);
const ALLOWED_KEYS = new Set(['task', 'description', 'provider', 'model', 'reasoning_effort']);
const fail = (error) => ({ success: false, errorMessage: messageOf(error) });
const accepted = (selection, name, label) => ({
    success: true,
    contentItems: [{
            type: 'inputText',
            text: '已受理 · ' + selection + ' · ' + name + ' · ' + label
                + '。当前状态：已受理，子任务尚未完成；DSH 会在收到反馈或结算时自动送达本会话，请结束当前步骤，不要轮询或重复派发。',
        }],
});
function acceptanceText(tasks) {
    if (tasks.length === 0)
        return undefined;
    return tasks.map(task => '已受理 · ' + task.selection + ' · ' + task.name + ' · ' + task.label).join('\n');
}
function parseArgs(raw) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
        throw new Error('参数必须是对象。');
    const record = raw;
    for (const key of Object.keys(record))
        if (!ALLOWED_KEYS.has(key))
            throw new Error('不支持的参数：' + key);
    for (const [key, value] of Object.entries(record)) {
        if (value !== undefined && typeof value !== 'string')
            throw new Error('参数 ' + key + ' 必须是字符串。');
    }
    const task = typeof record.task === 'string' ? record.task : '';
    if (!task.trim())
        throw new Error('task 不能为空。');
    const optional = (key) => {
        const value = record[key];
        if (value === undefined)
            return undefined;
        const text = value;
        if (!text.trim() || text !== text.trim() || /\p{Cc}/u.test(text))
            throw new Error('参数 ' + key + ' 无效。');
        return text;
    };
    const description = optional('description');
    const provider = optional('provider');
    const model = optional('model');
    const effort = optional('reasoning_effort');
    const label = title(description ?? task.trimStart().split(/[\r\n\u2028\u2029]/u, 1)[0]);
    if (!label.trim())
        throw new Error('任务标题不能为空。');
    return {
        task, label,
        ...provider === undefined ? {} : { provider },
        ...model === undefined ? {} : { model },
        ...effort === undefined ? {} : { effort },
    };
}
function toolCallId(prefix, callId) {
    return (prefix + callId);
}
export function createDelegationGateway(ctx, source) {
    const dispatch = new DelegationDispatch(ctx, source);
    const owner = () => ctx.get('codexCliDedicated');
    function snapshot(sessionId, ownsTurn) {
        try {
            const agent = ctx.agents.get(sessionId);
            if (!agent || ctx.sessions.get(sessionId) !== agent.session)
                return undefined;
            if ((agent.session.header.origin ?? 'ordinary') !== 'ordinary')
                return undefined;
            if (delegationDepthOf(agent) !== 0 || ctx.subagents.rootOf(agent) !== agent)
                return undefined;
            const current = agent.model.current();
            if (current?.provider !== 'codex-cli' || !current.model)
                return undefined;
            if (!ctx.subagents.resolveMaxDepth())
                return undefined;
            const list = ctx.tools.get('list_subagent_models', agent);
            if (!list)
                return undefined;
            const dedicatedTool = ctx.tools.get('subagent_codex_local', agent);
            const dedicated = dedicatedTool && owner()?.owns(dedicatedTool) ? dedicatedTool : undefined;
            const native = ctx.tools.get('subagent', agent);
            if (!dedicated && !native)
                return undefined;
            return { agent, provider: current.provider, model: current.model, ownsTurn, dedicated, native, list };
        }
        catch {
            return undefined;
        }
    }
    function verifySnapshot(snap) {
        try {
            const { agent } = snap;
            if (snap.ownsTurn !== undefined && !snap.ownsTurn())
                return false;
            if (ctx.agents.get(agent.id) !== agent || ctx.sessions.get(agent.id) !== agent.session)
                return false;
            if ((agent.session.header.origin ?? 'ordinary') !== 'ordinary')
                return false;
            if (delegationDepthOf(agent) !== 0 || ctx.subagents.rootOf(agent) !== agent)
                return false;
            const current = agent.model.current();
            if (current?.provider !== snap.provider || current.model !== snap.model)
                return false;
            if (!ctx.subagents.resolveMaxDepth())
                return false;
            if (ctx.tools.get('list_subagent_models', agent) !== snap.list)
                return false;
            const dedicated = ctx.tools.get('subagent_codex_local', agent);
            if (dedicated !== snap.dedicated || (dedicated !== undefined && !owner()?.owns(dedicated)))
                return false;
            if (ctx.tools.get('subagent', agent) !== snap.native)
                return false;
            source.snapshot();
            return true;
        }
        catch {
            return false;
        }
    }
    async function listModels(snap, args, signal, callId) {
        if (args === null || typeof args !== 'object' || Array.isArray(args))
            throw new Error('参数必须是对象。');
        const record = args;
        const request = {};
        for (const [key, value] of Object.entries(record)) {
            if (key !== 'provider' && key !== 'model')
                throw new Error('不支持的参数：' + key);
            if (typeof value !== 'string')
                throw new Error('参数 ' + key + ' 必须是字符串。');
            if (value.length > 0)
                request[key] = value;
        }
        if (request.model !== undefined && request.provider === undefined)
            throw new Error('model 需要同时提供 provider。');
        if (ctx.tools.get('list_subagent_models', snap.agent) !== snap.list)
            throw new Error('选型查询工具已变更。');
        const batch = await ctx.tools.execute({
            agent: snap.agent, signal,
            calls: [{ type: 'tool-call', id: toolCallId('codex-list:', callId), name: 'list_subagent_models', arguments: JSON.stringify(request) }],
        });
        const result = batch.results[0]?.result;
        if (result?.isError)
            throw new Error(result.error.message);
        if (typeof result?.value !== 'string')
            throw new Error('选型查询未返回文本。');
        return { success: true, contentItems: [{ type: 'inputText', text: result.value }] };
    }
    async function codexDelegate(snap, parsed, signal, callId, name) {
        const { agent } = snap;
        const tool = snap.dedicated;
        if (!tool)
            throw new Error('当前会话未启用内置 OpenAI 专用委派工具。');
        const catalog = source.snapshot();
        const all = catalog.catalog.visibleRows;
        const visible = all.filter(row => !catalog.models.length || catalog.models.includes(row.id));
        let model;
        if (parsed.model !== undefined)
            model = resolveCodexModel(parsed.model, visible, all);
        const effortText = (value) => !value || value === 'auto' ? 'Auto' : value;
        const args = {
            name, description: parsed.label, prompt: parsed.task,
            ...model === undefined ? {} : { model },
            ...parsed.effort === undefined ? {} : { reasoning_effort: parsed.effort },
        };
        let handoff;
        const verify = () => {
            signal.throwIfAborted();
            if (!verifySnapshot(snap))
                throw new Error('委派能力或主会话已变更，请刷新后重试。');
            if (ctx.tools.get('subagent_codex_local', agent) !== tool || !owner()?.owns(tool))
                throw new Error('专用委派工具已变更。');
            if (!source.snapshot().catalog.complete || !source.snapshot().catalog.fresh)
                throw new Error('无法核验模型目录，请刷新后重试。');
        };
        const outcome = await dispatch.submit({
            tool, toolName: 'subagent_codex_local', agent, signal,
            callId: toolCallId('codex-delegate:', callId), args, verify,
            onHandoff: selection => { handoff = selection; },
        });
        try {
            const child = await ctx.subagents.resolveName(agent, name, signal);
            if (!(await readTasks(agent.session)).matches(name, child, parsed.label))
                throw new Error('子任务目录尚未确认。');
            const actual = handoff?.model ?? model ?? '';
            const selection = describeCodexModel(actual, source.snapshot().catalog.visibleRows) + ' · '
                + effortText(handoff?.effort ?? parsed.effort);
            const acceptance = { selection, name, label: parsed.label };
            return { reply: accepted(selection, name, parsed.label), submitted: outcome.submitted, acceptance };
        }
        catch (error) {
            const message = '受理待核对，请先查看子任务目录，勿重复提交。' + messageOf(error);
            return { reply: { success: false, errorMessage: message }, submitted: outcome.submitted };
        }
    }
    async function nativeDelegate(snap, parsed, signal, callId, name) {
        const { agent } = snap;
        const tool = snap.native;
        if (!tool)
            throw new Error('当前会话未启用原生本地委派工具。');
        if (parsed.provider === undefined || parsed.model === undefined) {
            throw new Error('委派到其他提供方需要 provider 和 model；可用 dsh_list_subagent_models 查询已授权模型。');
        }
        const provider = canonicalProvider(parsed.provider, providerRows(ctx)).id;
        if (provider === 'codex-cli')
            throw new Error('OpenAI 模型请使用内置 codex-cli 委派。');
        requireAllowed(ctx, provider);
        requireSpawn(ctx, agent, tool);
        const full = await ctx.llm.listModels(provider);
        const routes = allowedRoutes(ctx);
        const allowed = routes
            ? full.filter(row => routes.some(route => route.provider === provider && route.model === row.id))
            : full;
        if (!routes?.some(route => route.provider === provider))
            throw new Error('宿主未授权该子任务提供方。');
        if (!allowed.length)
            throw new Error('宿主未授权该子任务模型，或该提供方暂无可用模型。');
        const model = resolveDelegateModel(parsed.model, full, allowed);
        requireAllowed(ctx, provider, model);
        const displayModel = describeDelegateModel(model, full);
        const effort = parsed.effort === 'auto' ? undefined : parsed.effort;
        const args = {
            name, description: parsed.label, prompt: parsed.task, provider, model,
            ...effort === undefined ? {} : { reasoning_effort: effort },
        };
        const execute = tool.execute;
        let receivedEffort;
        const verify = () => {
            signal.throwIfAborted();
            if (!verifySnapshot(snap))
                throw new Error('委派能力或主会话已变更，请刷新后重试。');
            if (ctx.tools.get('subagent', agent) !== tool || tool.execute !== execute)
                throw new Error('委派工具已变更。');
            requireSpawn(ctx, agent, tool);
            requireAllowed(ctx, provider, model);
        };
        const outcome = await dispatch.submit({
            tool, toolName: 'subagent', agent, signal,
            callId: toolCallId('codex-delegate:', callId), args, verify,
            afterApproval: async () => {
                // Native continuable spawn does not preflight the model. Check the
                // allowed target after any approval, without imposing Codex defaults.
                signal.throwIfAborted();
                requireAllowed(ctx, provider, model);
                await ctx.llm.resolveCallConfig({ provider, model, reasoningEffort: effort }, signal);
                requireAllowed(ctx, provider, model);
            },
            onNative: received => { receivedEffort = received.reasoning_effort; },
        });
        try {
            const child = await ctx.subagents.resolveName(agent, name, signal);
            if (!(await readTasks(agent.session)).matches(name, child, parsed.label))
                throw new Error('子任务目录尚未确认。');
            const effortText = (value) => !value || value === 'auto' ? 'Auto' : value;
            const selection = describeProvider(provider, providerRows(ctx)) + ' · ' + displayModel + ' · ' + effortText(receivedEffort);
            const acceptance = { selection, name, label: parsed.label };
            return { reply: accepted(selection, name, parsed.label), submitted: outcome.submitted, acceptance };
        }
        catch (error) {
            const message = '受理待核对，请先查看子任务目录，勿重复提交。' + messageOf(error);
            return { reply: { success: false, errorMessage: message }, submitted: outcome.submitted };
        }
    }
    return {
        begin(sessionId, ownsTurn) {
            const snap = snapshot(sessionId, ownsTurn);
            if (!snap)
                return undefined;
            const acceptedTasks = [];
            return {
                tools: DELEGATION_TOOLS,
                verify: () => verifySnapshot(snap),
                acceptedText: () => acceptanceText(acceptedTasks),
                async invoke(tool, args, signal, callId) {
                    let submitted = false;
                    try {
                        signal.throwIfAborted();
                        if (!verifySnapshot(snap))
                            throw new Error('委派能力或主会话已变更，请刷新后重试。');
                        if (tool === 'dsh_list_subagent_models')
                            return await listModels(snap, args, signal, callId);
                        if (tool !== 'dsh_delegate')
                            throw new Error('未知委派工具。');
                        const parsed = parseArgs(args);
                        const name = directTaskName();
                        const provider = parsed.provider === undefined ? 'codex-cli' : canonicalProvider(parsed.provider, providerRows(ctx)).id;
                        const result = provider === 'codex-cli'
                            ? await codexDelegate(snap, parsed, signal, callId, name)
                            : await nativeDelegate(snap, parsed, signal, callId, name);
                        submitted = result.submitted;
                        if (result.acceptance !== undefined)
                            acceptedTasks.push(result.acceptance);
                        return result.reply;
                    }
                    catch (error) {
                        const pending = submitted || (error instanceof DelegationSubmitError && error.submitted);
                        return fail(pending ? '受理待核对，请先查看子任务目录，勿重复提交。' + messageOf(error) : error);
                    }
                },
            };
        },
    };
}
