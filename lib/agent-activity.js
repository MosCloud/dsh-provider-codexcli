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
/**
 * Convert one Codex thread item into a tiny safe summary. Raw arguments, output,
 * patch contents and paths are intentionally discarded.
 */
export function activityStepFromItem(item) {
    if (typeof item !== 'object' || item === null)
        return undefined;
    const value = item;
    const rawId = value['id'];
    if (typeof rawId !== 'string' || rawId.length === 0)
        return undefined;
    const id = boundActivityText(rawId, 96);
    if (value['type'] === 'commandExecution') {
        const command = typeof value['command'] === 'string' ? value['command'].trim() : '';
        const first = command.split(/\s+/)[0] ?? '';
        // Only a plain executable token or path is safe to expose. Assignments,
        // quotes, substitutions and shell syntax fall back without echoing input.
        const safeToken = /^[A-Za-z0-9._+/-]+$/.test(first) ? first : '';
        const candidate = safeToken.slice(safeToken.lastIndexOf('/') + 1);
        const executable = /^[A-Za-z0-9._+-]+$/.test(candidate) && candidate.length > 0 ? candidate : '';
        return {
            id,
            kind: 'command',
            label: boundActivityText(executable.length > 0 ? executable : 'command'),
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
        steps[existing] = {
            ...old,
            state: step.state,
            completedAt: at,
        };
        return { ...record, steps };
    }
    if (record.steps.length >= ACTIVITY_MAX_STEPS) {
        if (omittedSeen.has(step.id))
            return record;
        omittedSeen.add(step.id);
        return {
            ...record,
            omittedSteps: record.omittedSteps + 1,
        };
    }
    const next = {
        id: step.id,
        kind: step.kind,
        label: boundActivityText(step.label),
        state: step.state,
        startedAt: at,
        ...step.state === 'running' ? {} : { completedAt: at },
    };
    return { ...record, steps: [...record.steps, next] };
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
