/** Durable plugin-owned activity summaries over DSH storageDomain. */
import { z } from 'zod';
import { defineDomain, domainTable, } from '@deepseek-ai/dsh-storage-domain';
import { ACTIVITY_MAX_TURN_BYTES, activityTurnBytes, createActivityTurn, finishActivityTurn, recoverActivityTurn, reduceActivityStep, } from "./agent-activity.js";
const stepSchema = z.object({
    id: z.string().min(1),
    kind: z.enum(['command', 'fileChange']),
    label: z.string(),
    state: z.enum(['running', 'completed', 'failed']),
    startedAt: z.number(),
    completedAt: z.number().optional(),
}).strict();
const turnSchema = z.object({
    version: z.literal(1),
    sessionId: z.string().min(1),
    turn: z.number().int().nonnegative(),
    codexThreadId: z.string().min(1),
    codexTurnId: z.string().min(1),
    state: z.enum(['running', 'completed', 'failed', 'interrupted', 'unknown']),
    startedAt: z.number(),
    completedAt: z.number().optional(),
    steps: z.array(stepSchema),
    omittedSteps: z.number().int().nonnegative(),
}).strict();
export const agentActivityDomain = defineDomain({
    name: 'codex_cli_agent_activity',
    version: 1,
    tables: {
        turns: domainTable(turnSchema),
    },
});
function keyOf(sessionId, turn) {
    return `${sessionId}:${turn}`;
}
/** In-memory view plus serialized writes over the closed-over domain handle. */
export class AgentActivityStore {
    domain;
    logger;
    table;
    records = new Map();
    omittedSeen = new Map();
    chain = Promise.resolve();
    constructor(domain, logger) {
        this.domain = domain;
        this.logger = logger;
        this.table = domain.table('turns');
        for (const [key, value] of this.table.entries()) {
            const parsed = turnSchema.safeParse(value);
            if (parsed.success)
                this.records.set(key, recoverActivityTurn(parsed.data, Date.now()));
            else
                this.logger?.warn(`codex-cli: ignored invalid activity summary for key ${key}`);
        }
    }
    enqueue(task) {
        const run = this.chain.then(task, task);
        this.chain = run.then(() => undefined, () => undefined);
        return run;
    }
    /** Wait for already-scheduled summary writes without accepting new work. */
    flush() {
        return this.chain;
    }
    async put(key, record) {
        const parsed = turnSchema.safeParse(record);
        if (!parsed.success)
            throw new Error('codex-cli: activity summary failed schema validation');
        if (activityTurnBytes(record) > ACTIVITY_MAX_TURN_BYTES) {
            throw new Error('codex-cli: activity summary exceeds per-turn byte budget');
        }
        await this.table.put(key, parsed.data);
        this.records.set(key, parsed.data);
    }
    startTurn(input) {
        return this.enqueue(async () => {
            const key = keyOf(input.sessionId, input.turn);
            const existing = this.records.get(key);
            if (existing !== undefined && existing.codexTurnId === input.codexTurnId
                && existing.codexThreadId === input.codexThreadId && existing.state === 'running')
                return;
            await this.put(key, createActivityTurn(input));
            this.omittedSeen.set(key, new Set());
        });
    }
    applyStep(input) {
        return this.enqueue(async () => {
            const key = keyOf(input.sessionId, input.turn);
            const existing = this.records.get(key);
            if (existing === undefined || existing.state !== 'running'
                || existing.codexThreadId !== input.codexThreadId || existing.codexTurnId !== input.codexTurnId)
                return;
            const seen = new Set(this.omittedSeen.get(key));
            const next = reduceActivityStep(existing, input.step, input.at, seen);
            if (next !== existing) {
                await this.put(key, next);
                this.omittedSeen.set(key, seen);
            }
        });
    }
    finishTurn(input) {
        return this.enqueue(async () => {
            const key = keyOf(input.sessionId, input.turn);
            const existing = this.records.get(key);
            if (existing === undefined || existing.state !== 'running'
                || existing.codexThreadId !== input.codexThreadId || existing.codexTurnId !== input.codexTurnId)
                return;
            await this.put(key, finishActivityTurn(existing, input.state, input.at));
            this.omittedSeen.delete(key);
        });
    }
    readSession(sessionId) {
        const turns = [...this.records.values()]
            .filter(record => record.sessionId === sessionId)
            .sort((left, right) => left.turn - right.turn)
            .map(record => structuredClone(record));
        return { available: true, turns };
    }
}
export function emptyActivityView() {
    return { available: false, turns: [] };
}
