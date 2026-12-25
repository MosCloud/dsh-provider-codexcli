import { delegationDepthOf } from '@deepseek-ai/dsh-subagent';
import { DelegationDispatch, DelegationSubmitError, allowedRoutes, messageOf, providerRows, requireAllowed, requireSpawn, } from "./delegation-dispatch.js";
import { canonicalProvider, describeCodexModel, describeDelegateModel, describeProvider, resolveCodexModel, resolveDelegateModel, } from "./delegation-shortcut.js";
import { directTaskName, readTasks, rememberQueuedNotices, title } from "./delegation-task.js";
const DELEGATE_BASE = {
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
};
const LIST_MODELS_TOOL = {
    type: 'function', name: 'dsh_list_subagent_models',
    description: 'Read-only lookup of authorized subagent providers, models and reasoning efforts through DSH. Call on demand when choosing a model; it starts no task and changes nothing. No arguments lists providers; provider lists its models; provider plus model lists that model’s reasoning efforts.',
    inputSchema: {
        type: 'object', additionalProperties: false,
        properties: {
            provider: { type: 'string', description: 'Provider id from the no-argument listing.' },
            model: { type: 'string', description: 'Exact model id; requires provider.' },
        },
    },
};
const DELEGATE_FULL = {
    ...DELEGATE_BASE,
    description: 'Start a new independent DSH subagent task and return acceptance with the task name and actual selection. Give it a self-contained task; DSH delivers the subagent result and completion notice to this conversation automatically, so do not wait, poll, or duplicate the call. Omit provider/model to use configured OpenAI defaults; pass provider and exact model from dsh_list_subagent_models for other authorized providers. Use only to delegate a new task requested or clearly needed, never to discuss or compare models, when the user asked you to work independently, or to find, resume, or message an existing agent.',
};
const BASE_TOOLS = [DELEGATE_BASE, LIST_MODELS_TOOL];
const CONTINUATION_TOOLS = [
    {
        type: 'function', name: 'dsh_list_agents',
        description: 'Read-only list of directly continuable DSH subagents belonging to this main conversation. Use on demand when the user asks who can continue, asks about a task’s progress, or asks to continue an existing agent whose target is not clear. Returns exact task names, task labels, and running/inactive only; running means a turn is executing, while inactive proves neither success nor failure. It never creates, wakes, asks, or messages any task.',
        inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    },
    {
        type: 'function', name: 'dsh_send_message',
        description: 'Deliver a non-empty requirement to one existing direct DSH subagent of this main conversation, identified by its exact task name from dsh_list_agents or a prior acceptance. A running agent receives it at its next step; an inactive agent wakes the same session. Returns delivery confirmation (messageId) only; DSH later delivers actual feedback and settlement, so never claim completion until a new result is verified, and never resend merely because no result is visible yet. Use dsh_list_agents to resolve ambiguity, and dsh_delegate only for a genuinely new independent task. Never guess among tasks or create a replacement when asked to continue an existing one.',
        inputSchema: {
            type: 'object', additionalProperties: false, required: ['agent', 'message'],
            properties: {
                agent: { type: 'string', description: 'Exact task name of an existing direct subagent of this main conversation, as returned by dsh_list_agents or a prior acceptance.' },
                message: { type: 'string', description: 'The non-empty requirement to deliver to that existing subagent.' },
            },
        },
    },
];
export const DELEGATION_BASE_TOOLS = Object.freeze(BASE_TOOLS);
export const DELEGATION_CONTINUATION_TOOLS = Object.freeze(CONTINUATION_TOOLS);
export const DELEGATION_TOOLS = Object.freeze([DELEGATE_FULL, LIST_MODELS_TOOL, ...CONTINUATION_TOOLS]);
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
const sent = (name, label, messageId) => ({
    success: true,
    contentItems: [{
            type: 'inputText',
            text: '已送达 · ' + name + ' · ' + label + ' · ' + messageId
                + '。当前状态：已送达，新的处理结果尚未确认；DSH 会在收到新反馈或结算时自动送回本会话，请结束当前步骤，不要重复发送或另派。',
        }],
});
function acceptanceText(tasks) {
    if (tasks.length === 0)
        return undefined;
    return tasks.map(task => task.kind === 'delegated'
        ? '已受理 · ' + task.selection + ' · ' + task.name + ' · ' + task.label
        : '已送达 · ' + task.name + ' · ' + task.label + ' · ' + task.messageId).join('\n');
}
function record(value, label) {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        throw new Error(label + '必须是对象。');
    return value;
}
function parseListAgentsArgs(raw) {
    const input = record(raw, '参数');
    if (Object.keys(input).length > 0)
        throw new Error('dsh_list_agents 不接受参数。');
    return {};
}
function parseSendArgs(raw) {
    const input = record(raw, '参数');
    for (const key of Object.keys(input))
        if (key !== 'agent' && key !== 'message')
            throw new Error('不支持的参数：' + key);
    const agent = input.agent;
    const message = input.message;
    if (typeof agent !== 'string' || agent.length === 0 || agent.trim() !== agent || /\p{Cc}/u.test(agent)) {
        throw new Error('agent 必须是当前主会话的准确任务名。');
    }
    if (typeof message !== 'string' || message.trim().length === 0)
        throw new Error('message 不能为空。');
    return { agent, message };
}
function parseHostAgentList(value) {
    const list = record(value, 'list_agents 返回值');
    if (!Array.isArray(list.agents))
        throw new Error('list_agents 未返回子 Agent 列表。');
    const rows = [];
    for (const raw of list.agents) {
        const row = record(raw, 'list_agents 列表项');
        const status = row.status;
        if (typeof row.name !== 'string' || !['running', 'inactive', 'corrupt', 'unsupported', 'unavailable'].includes(status)) {
            throw new Error('list_agents 列表项格式无效。');
        }
        if (row.description !== undefined && typeof row.description !== 'string')
            throw new Error('list_agents 列表项描述无效。');
        rows.push({ name: row.name, status });
    }
    return rows;
}
/** Host model rows show provider/model for display; an explicit provider result is fed to delegation as model only. */
function modelListing(value, provider) {
    const prefix = provider + '/';
    const lines = value.split('\n');
    const efforts = lines.indexOf('Reasoning efforts:');
    const limit = efforts === -1 ? lines.length : efforts;
    for (let index = 0; index < limit; index++) {
        if (lines[index].startsWith(prefix) && lines[index].includes(' — '))
            lines[index] = lines[index].slice(prefix.length);
    }
    return lines.join('\n');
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
            const listAgents = ctx.tools.get('list_agents', agent);
            const sendMessage = ctx.tools.get('send_message', agent);
            return {
                agent, provider: current.provider, model: current.model, ownsTurn, dedicated, native, list,
                listAgents, sendMessage, continuation: listAgents !== undefined && sendMessage !== undefined,
            };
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
            if (ctx.tools.get('list_agents', agent) !== snap.listAgents)
                return false;
            if (ctx.tools.get('send_message', agent) !== snap.sendMessage)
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
        const text = request.provider === undefined ? result.value : modelListing(result.value, request.provider);
        return { success: true, contentItems: [{ type: 'inputText', text }] };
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
            const acceptance = { kind: 'delegated', selection, name, label: parsed.label };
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
            const acceptance = { kind: 'delegated', selection, name, label: parsed.label };
            return { reply: accepted(selection, name, parsed.label), submitted: outcome.submitted, acceptance };
        }
        catch (error) {
            const message = '受理待核对，请先查看子任务目录，勿重复提交。' + messageOf(error);
            return { reply: { success: false, errorMessage: message }, submitted: outcome.submitted };
        }
    }
    function requireContinuation(snap) {
        if (!snap.continuation || snap.listAgents === undefined || snap.sendMessage === undefined) {
            throw new Error('当前宿主未提供继续协作工具；原有委派能力仍可用。');
        }
    }
    /** Host registry archive marks; undefined when the registry exists but cannot be read now. */
    function archivedSessions() {
        let registry;
        try {
            registry = ctx.get('workspaceRegistry');
        }
        catch {
            return undefined;
        }
        // Minimal hosts without a workspace registry have no archive marks.
        if (registry === undefined)
            return new Set();
        try {
            const ids = registry.archivedSessionIds;
            return Array.isArray(ids) ? new Set(ids.filter((id) => typeof id === 'string')) : undefined;
        }
        catch {
            return undefined;
        }
    }
    async function verifyTarget(snap, name, signal) {
        const { agent } = snap;
        const task = (await readTasks(agent.session)).continuation(name);
        if (!task)
            throw new Error('未找到当前主会话可继续的直接子任务「' + title(name) + '」。请先用 dsh_list_agents 确认准确任务名；不要猜测或另建新任务。');
        let child;
        try {
            child = await ctx.subagents.resolveName(agent, name, signal);
        }
        catch (error) {
            throw new Error('无法确认子任务「' + title(name) + '」是否可继续：' + messageOf(error) + ' 未发送；不要另建新任务。');
        }
        const current = await readTasks(agent.session);
        if (child !== task.child || !current.matches(task.name, task.child, task.label)) {
            throw new Error('子任务「' + title(name) + '」的身份与当前主会话目录不一致，未发送。请先用 dsh_list_agents 核对。');
        }
        const archived = archivedSessions();
        if (archived === undefined) {
            throw new Error('无法确认子任务「' + title(name) + '」的归档状态，未发送。请稍后重试。');
        }
        if (archived.has(task.child)) {
            throw new Error('子任务「' + title(name) + '」已归档，未发送。请先恢复该子任务，再继续协作。');
        }
        return task;
    }
    async function listAgents(snap, rawArgs, signal, callId) {
        requireContinuation(snap);
        parseListAgentsArgs(rawArgs);
        const { agent } = snap;
        const tool = snap.listAgents;
        const verify = () => {
            signal.throwIfAborted();
            if (!verifySnapshot(snap))
                throw new Error('委派能力或主会话已变更，请刷新后重试。');
            if (ctx.tools.get('list_agents', agent) !== tool)
                throw new Error('继续协作工具已变更。');
        };
        const result = await dispatch.execute({
            tool, toolName: 'list_agents', agent, signal,
            callId: toolCallId('codex-agents:', callId), args: {}, verify,
        });
        if (!result)
            throw new Error('list_agents 未返回结果。');
        if (result.isError)
            throw new Error(result.error.message);
        const rows = parseHostAgentList(result.value);
        const allowed = new Map((await readTasks(agent.session)).continuationTasks().map(task => [task.name, task]));
        const archived = archivedSessions();
        if (archived === undefined)
            throw new Error('无法确认子任务归档状态，未能列出可继续协作的子 Agent。请稍后重试。');
        const visible = [];
        let hiddenArchived = 0;
        for (const row of rows) {
            if (row.name === 'lead' || row.name.includes('/'))
                continue;
            const task = allowed.get(row.name);
            if (!task || (row.status !== 'running' && row.status !== 'inactive'))
                continue;
            if (archived.has(task.child)) {
                hiddenArchived += 1;
                continue;
            }
            visible.push({ name: task.name, label: task.label, status: row.status });
        }
        const archivedNote = hiddenArchived === 0 ? '' : '\n已归档的子任务不列为可继续协作；请先恢复对应子任务再继续。';
        const text = visible.length === 0
            ? '当前主会话没有可继续协作的子 Agent。不要猜测任务名；需要新任务时用 dsh_delegate。' + archivedNote
            : '当前主会话可直接继续协作的子 Agent：\n'
                + visible.map(row => '- ' + row.name + ' [' + row.status + '] — ' + row.label).join('\n')
                + '\nrunning 仅表示有回合正在运行，inactive 不代表已完成或失败。继续用 dsh_send_message 传准确任务名；新建独立任务用 dsh_delegate。' + archivedNote;
        return { success: true, contentItems: [{ type: 'inputText', text }] };
    }
    async function sendMessage(snap, rawArgs, signal, callId) {
        requireContinuation(snap);
        const input = parseSendArgs(rawArgs);
        const { agent } = snap;
        const tool = snap.sendMessage;
        let target = await verifyTarget(snap, input.agent, signal);
        let queued = [];
        const verify = () => {
            signal.throwIfAborted();
            if (!verifySnapshot(snap))
                throw new Error('委派能力或主会话已变更，请刷新后重试。');
            if (ctx.tools.get('send_message', agent) !== tool)
                throw new Error('继续协作工具已变更。');
        };
        const result = await dispatch.execute({
            tool, toolName: 'send_message', agent, signal,
            callId: toolCallId('codex-send:', callId), args: { agent: input.agent, message: input.message }, verify,
            beforeDispatch: async () => {
                verify();
                target = await verifyTarget(snap, input.agent, signal);
                const live = ctx.agents.get(agent.id);
                if (live !== agent)
                    throw new Error('主会话已变更，未发送。');
                queued = [...live.inbox.nextStep, ...live.inbox.nextTurn];
            },
        });
        if (result.isError)
            throw new Error('未送达：' + result.error.message);
        const value = result.value;
        if (typeof value?.messageId !== 'string' || value.messageId.length === 0)
            throw new Error('送达未确认：send_message 未返回 messageId。');
        rememberQueuedNotices(agent.session, target.child, queued);
        const acceptance = { kind: 'sent', name: target.name, label: target.label, messageId: value.messageId };
        return { reply: sent(target.name, target.label, value.messageId), submitted: true, acceptance };
    }
    return {
        begin(sessionId, ownsTurn) {
            const snap = snapshot(sessionId, ownsTurn);
            if (!snap)
                return undefined;
            const acceptedTasks = [];
            return {
                tools: snap.continuation ? DELEGATION_TOOLS : DELEGATION_BASE_TOOLS,
                continuation: snap.continuation,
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
                        if (tool === 'dsh_list_agents')
                            return await listAgents(snap, args, signal, callId);
                        if (tool === 'dsh_send_message') {
                            const result = await sendMessage(snap, args, signal, callId);
                            if (result.acceptance !== undefined)
                                acceptedTasks.push(result.acceptance);
                            return result.reply;
                        }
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
