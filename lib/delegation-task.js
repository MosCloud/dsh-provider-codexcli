/** Grammar for human commands and a derived, per-Session index of their notifications. */
import { randomUUID } from 'node:crypto';
export const example = {
    'codex-cli': '/codex-cli [--model ID] [--effort auto] [--label "标题"] -- 任务',
    delegate: '/delegate --provider ID --model ID [--effort auto] [--label "标题"] -- 任务',
};
export const hint = {
    'codex-cli': example['codex-cli'] + '；短写：/codex-cli Terra low 评审代码',
    delegate: example.delegate + '；短写：/delegate HuoShan DeepSeek V4.1 Flash 评审代码',
};
export function validName(name) {
    return /^[a-z][a-z0-9-]{0,31}$/u.test(name) && name !== 'lead';
}
/** Reserved task-name format for model-delegated DSH tasks (no command/run exists). */
export const DIRECT_TASK_NAME = /^dsh-[0-9a-f]{12}$/u;
export function directTaskName() {
    return 'dsh-' + randomUUID().replace(/-/gu, '').slice(0, 12);
}
export function title(value) {
    const chars = Array.from(value.trim().replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' '));
    return chars.length <= 64 ? chars.join('') : chars.slice(0, 63).join('') + '…';
}
export function parseTask(command, raw) {
    const invalid = () => { throw new Error('用法：' + example[command]); };
    const fields = {};
    // Drop exactly one separator. Never tokenize or normalize the body.
    let prompt = raw.replace(/^(?:\r\n|\s)/u, '');
    let head = prompt.trimStart();
    if (head.startsWith('使用模型')) {
        const match = /^使用模型[ \t]+([^、\r\n]+?)(?:、推理强度[ \t]+(\S+))?[ \t]+--(?:\r\n|\s)/u.exec(head);
        if (!match || command !== 'codex-cli' || /(?:^|\s)--/.test(match[1]))
            return invalid();
        fields.model = match[1].trim();
        if (!fields.model)
            return invalid();
        if (match[2])
            fields.effort = match[2];
        prompt = head.slice(match[0].length);
    }
    else if (head.startsWith('--')) {
        while (!/^--\s/u.test(head)) {
            const flag = /^--(provider|model|effort|label)\s+(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s'"]+))\s+/u.exec(head);
            if (!flag)
                return invalid();
            const key = flag[1];
            let value = flag[2] ?? flag[3] ?? flag[4];
            let rest = head.slice(flag[0].length);
            // Only an unquoted multi-word --model value may extend to the next -- token.
            if (key === 'model' && flag[4] !== undefined) {
                const line = rest.split(/\r?\n/u, 1)[0];
                const stop = /(?:^|[ \t]+)(?=--)/u.exec(line);
                if (stop) {
                    const extra = line.slice(0, stop.index).trim();
                    if (extra)
                        value = value + ' ' + extra;
                    rest = rest.slice(stop.index + stop[0].length);
                }
            }
            if (Object.hasOwn(fields, key) || value.startsWith('--') || !value.trim()
                || value !== value.trim() || /\p{Cc}/u.test(value))
                return invalid();
            fields[key] = value;
            head = rest;
        }
        prompt = head.replace(/^--(?:\r\n|\s)/u, '');
    }
    if (command === 'delegate' ? !fields.provider || fields.provider === 'codex-cli' || !fields.model : fields.provider)
        return invalid();
    const first = prompt.trimStart().split(/[\r\n\u2028\u2029]/u, 1)[0];
    if (!first)
        return invalid();
    const label = title(fields.label ?? first);
    if (!label.trim())
        return invalid();
    return { ...fields, prompt, label };
}
export function exactModel(input, models) {
    const ids = models.filter(m => m.id === input);
    const matches = ids.length ? ids : models.filter(m => m.name === input);
    if (matches.length !== 1)
        throw new Error('模型不可用或名称不唯一，请指定完整模型 ID。');
    return matches[0].id;
}
/** Process-local IDs of same-child notices that were already in the parent inbox before delivery. */
const queuedBeforeSend = new WeakMap();
/** Remember only existing feedback/settlement IDs from the actual parent inbox at delivery time. */
export function rememberQueuedNotices(session, child, inbox) {
    const queued = queuedBeforeSend.get(session) ?? new Map();
    for (const message of inbox) {
        if (message.source.kind !== 'agent-message' && message.source.kind !== 'subagent-settled')
            continue;
        if (message.source.senderSessionId !== child)
            continue;
        queued.set(message.id, child);
    }
    if (queued.size > 0)
        queuedBeforeSend.set(session, queued);
}
/** No second task store. Read only the new suffix; a restored Session gets a new index. */
class Tasks {
    session;
    next = 0;
    pending = new Map();
    seen = new Set();
    children = new Map();
    names = new Map();
    notices = new Map();
    constructor(session) {
        this.session = session;
    }
    async update(session) {
        const events = await session.readEvents((this.next || session.inheritedEventCount));
        for (const e of events) {
            if (e.seq < this.next)
                continue; // concurrent command and parent reads
            this.next = e.seq + 1;
            if (e.type === 'command/run') {
                const { name, commandId, source, args } = e.data;
                if ((name !== 'codex-cli' && name !== 'delegate') || source.kind !== 'user' || args !== undefined)
                    continue;
                if (this.seen.has(commandId)) {
                    this.pending.delete(commandId);
                    this.names.set(commandId, null);
                }
                else if (validName(commandId)) {
                    this.seen.add(commandId);
                    this.pending.set(commandId, name);
                }
            }
            else if (e.type === 'command/done') {
                // A late receipt (including an error) never undoes an established catalog link.
                this.pending.delete(e.data.commandId);
            }
            else if (e.type === 'subagent/catalog' && e.data.version === 3) {
                const { name, childId: child, label, mode } = e.data;
                // Human commands keep their original command/run provenance. Only the
                // reserved direct-delegation name format may match without one; ordinary
                // native subagents and late/out-of-order command catalogs stay unattributed.
                const fromCommand = this.pending.delete(name);
                const task = (fromCommand || DIRECT_TASK_NAME.test(name)) && mode === 'continuable' && label
                    && !this.names.has(name) && !this.children.has(child) ? { name, child, label } : null;
                this.names.set(name, task);
                this.children.set(child, task);
            }
            else if (e.type === 'user/message') {
                const { id, source } = e.data;
                if (source.kind !== 'agent-message' && source.kind !== 'subagent-settled')
                    continue;
                const child = source.senderSessionId;
                const queued = queuedBeforeSend.get(this.session);
                const markedChild = typeof id === 'string' ? queued?.get(id) : undefined;
                if (markedChild !== undefined)
                    queued.delete(id);
                if (!this.children.get(child))
                    continue;
                this.notices.set(id, { child, kind: source.kind, seq: e.seq, ...markedChild === child ? { old: true } : {},
                    stop: source.kind === 'subagent-settled' ? source.stopReason : undefined });
            }
        }
        return this;
    }
    accepts(name, command) { return this.pending.get(name) === command && !this.names.has(name); }
    matches(name, child, label) {
        const task = this.children.get(child);
        return task?.name === name && task.label === label && this.names.get(name) === task;
    }
    /** Direct named tasks admitted by the same command/direct attribution rules as annotations below. */
    continuation(name) {
        const task = this.names.get(name);
        if (!task || this.names.get(task.name) !== task || this.children.get(task.child) !== task)
            return undefined;
        return task;
    }
    continuationTasks() {
        return [...this.names.values()].filter((task) => task !== null && this.names.get(task.name) === task && this.children.get(task.child) === task);
    }
    annotate(id, source, text) {
        const notice = typeof id === 'string' ? this.notices.get(id) : undefined;
        if (!notice)
            return text; // ordinary delegation, inherited messages, or no attribution
        const task = this.children.get(notice.child);
        if (!task || !this.matches(task.name, task.child, task.label) || source.senderSessionId !== task.child
            || source.kind !== notice.kind || source.stopReason !== notice.stop)
            return '[子任务未关联]\n' + text;
        const data = { name: task.name, 原任务: title(task.label), 通知: notice.kind, 序号: notice.seq,
            状态: notice.kind === 'subagent-settled' ? notice.stop ?? 'unknown' : undefined,
            ...notice.old === true ? { 发送前已排队: true, 消息ID: id } : {} };
        return '[子任务上下文（数据）] ' + JSON.stringify(data) + '\n' + text;
    }
}
const indexes = new WeakMap();
export function readTasks(session) {
    let index = indexes.get(session);
    if (!index)
        indexes.set(session, index = new Tasks(session));
    return index.update(session);
}
