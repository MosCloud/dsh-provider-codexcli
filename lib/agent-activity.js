/**
 * Pure normalization of Codex-native activity into bounded display records.
 *
 * These records are display-only. They never enter a model request, tool loop,
 * binding digest or DSH session log.
 *
 * @module dsh-provider-codexcli/agent-activity
 */
export const ACTIVITY_MAX_STEPS = 50;
export const ACTIVITY_MAX_LABEL_CHARS = 256;
export const ACTIVITY_MAX_TURN_BYTES = 64 * 1024;
/** Bound arbitrary text to at most `limit` Unicode code points. */
export function boundActivityText(value, limit = ACTIVITY_MAX_LABEL_CHARS) {
    const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    const chars = Array.from(text);
    return chars.length <= limit ? text : chars.slice(0, limit).join('');
}
function stateOf(raw) {
    if (raw === 'inProgress')
        return 'running';
    if (raw === 'completed')
        return 'completed';
    if (raw === 'failed' || raw === 'declined')
        return 'failed';
    return 'running';
}
// v1 label grammar: @1:command | @1:search | @1:(read|listFiles)[:leaf].
// The old executable allowlist admitted neither '@' nor ':'.
const GENERIC_COMMAND = '@1:command';
function activityLeaf(path, directory) {
    if (typeof path !== 'string' || path.length > 4096 || /[\p{C}\p{Zl}\p{Zp}]/u.test(path))
        return undefined;
    // The path may use a foreign platform's separators. Exclude URIs and
    // alternate streams, but accept an absolute Windows drive prefix.
    const local = path.replace(/^[a-z]:[/\\]/i, '');
    if (local.includes(':'))
        return undefined;
    const parts = local.split(/[/\\]/);
    if (directory && parts.at(-1) === '')
        parts.pop();
    const leaf = parts.at(-1);
    if (!leaf || leaf !== leaf.trim() || leaf.endsWith('.') || leaf.startsWith('-') || leaf.includes(' -'))
        return undefined;
    return /^[\p{L}\p{N}\p{M}._+() -]{1,120}$/u.test(leaf) ? leaf : undefined;
}
function commandLabel(actions) {
    if (!Array.isArray(actions) || actions.length !== 1)
        return GENERIC_COMMAND;
    const action = actions[0];
    if (action?.type === 'search')
        return '@1:search';
    if (action?.type !== 'read' && action?.type !== 'listFiles')
        return GENERIC_COMMAND;
    const leaf = activityLeaf(action.path, action.type === 'listFiles');
    return leaf ? '@1:' + action.type + ':' + leaf : '@1:' + action.type;
}
/** Keep structured actions and safe leaves only; never parse shell text. */
export function activityStepFromItem(item) {
    if (typeof item !== 'object' || item === null)
        return undefined;
    const value = item;
    const rawId = value['id'];
    if (typeof rawId !== 'string' || rawId.length === 0)
        return undefined;
    const id = boundActivityText(rawId, 96);
    if (value['type'] === 'commandExecution') {
        return {
            id,
            kind: 'command',
            label: commandLabel(value['commandActions']),
            state: stateOf(value['status']),
        };
    }
    if (value['type'] === 'fileChange') {
        const count = Array.isArray(value['changes']) ? value['changes'].length : 0;
        return {
            id,
            kind: 'fileChange',
            label: count === 1 ? '1 file changed' : `${count} files changed`,
            state: stateOf(value['status']),
        };
    }
    return undefined;
}
/** Deterministic in-memory reducer; the store persists its returned records. */
export function createActivityTurn(input) {
    return {
        version: 1,
        sessionId: input.sessionId,
        turn: input.turn,
        codexThreadId: input.codexThreadId,
        codexTurnId: input.codexTurnId,
        state: 'running',
        startedAt: input.startedAt,
        steps: [],
        omittedSteps: 0,
    };
}
export function reduceActivityStep(record, step, at, omittedSeen = new Set()) {
    if (record.state !== 'running')
        return record;
    const existing = record.steps.findIndex(entry => entry.id === step.id);
    if (existing >= 0) {
        const steps = [...record.steps];
        const old = steps[existing];
        if (old.state !== 'running')
            return record;
        if (step.state === 'running')
            return record;
        // Completion can supply the first action or its missing leaf, never
        // replace a known action/object or turn an old executable into a tag.
        const addsLeaf = (old.label === '@1:read' || old.label === '@1:listFiles')
            && step.label.startsWith(old.label + ':');
        const refine = old.kind === 'command' && step.kind === 'command'
            && (old.label === GENERIC_COMMAND || addsLeaf);
        steps[existing] = {
            ...old,
            label: refine ? boundActivityText(step.label) : old.label,
            state: step.state,
            completedAt: at,
        };
        return { ...record, steps };
    }
    const steps = [...record.steps];
    let omittedSteps = record.omittedSteps;
    if (steps.length >= ACTIVITY_MAX_STEPS) {
        if (omittedSeen.has(step.id))
            return record;
        // Keep in-flight items until their completion can update them in place.
        // Replays of either an eviction or an overflow must not rotate the window.
        const oldest = steps.findIndex(entry => entry.state !== 'running');
        omittedSteps++;
        if (oldest < 0) {
            omittedSeen.add(step.id);
            return { ...record, omittedSteps };
        }
        omittedSeen.add(steps[oldest].id);
        steps.splice(oldest, 1);
    }
    const next = {
        id: step.id,
        kind: step.kind,
        label: boundActivityText(step.label),
        state: step.state,
        startedAt: at,
        ...step.state === 'running' ? {} : { completedAt: at },
    };
    steps.push(next);
    return { ...record, steps, omittedSteps };
}
export function finishActivityTurn(record, state, at) {
    const steps = record.steps.map(entry => entry.state === 'running'
        ? { ...entry, state: 'failed', completedAt: at }
        : entry);
    return { ...record, state, completedAt: at, steps };
}
/** A persisted in-flight record has no owner after restart; never present it as live. */
export function recoverActivityTurn(record, at) {
    if (record.state === 'running')
        return finishActivityTurn(record, 'unknown', at);
    const hasRunning = record.steps.some(entry => entry.state === 'running');
    return hasRunning
        ? { ...record, steps: record.steps.map(entry => entry.state === 'running'
                ? { ...entry, state: 'failed', completedAt: record.completedAt ?? at }
                : entry) }
        : record;
}
export function activityTurnBytes(record) {
    return Buffer.byteLength(JSON.stringify(record), 'utf8');
}
