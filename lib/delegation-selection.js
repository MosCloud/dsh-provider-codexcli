/** Private, per-profile defaults. Nothing here is a DSH settings namespace. */
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { withFileLock } from '@deepseek-ai/dsh-atomic-write';
import { z } from 'zod';
const id = z.string().min(1).refine(v => v.trim() === v);
const selection = z.strictObject({
    model: id,
    effort: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('auto') }),
        z.strictObject({ kind: z.literal('explicit'), id: id.refine(v => v !== 'auto') }),
    ]),
});
const record = z.strictObject({ schema: z.literal(1), revision: z.int().positive(), selection });
export const change = z.strictObject({ context: id, revision: z.int().nonnegative(), selection });
export function choose(saved, request) {
    const effort = request.reasoning_effort;
    if (effort === undefined && request.model === undefined)
        return saved;
    return {
        model: request.model ?? saved.model,
        effort: effort === undefined || effort === 'auto' ? { kind: 'auto' } : { kind: 'explicit', id: effort },
    };
}
export function invalidReason(target, candidates) {
    const rows = candidates.filter(row => row.id === target.model);
    const effort = target.effort;
    if (rows.length !== 1)
        return 'Codex model unavailable or ambiguous; enable it or select an available model.';
    if (effort.kind === 'explicit' && !rows[0].efforts.includes(effort.id))
        return 'Unsupported reasoning effort; select a supported level or auto.';
}
export class DefaultsStore {
    file;
    constructor(file) {
        this.file = file;
    }
    read() {
        try {
            const stat = lstatSync(this.file, { throwIfNoEntry: false });
            if (!stat)
                return { schema: 1, revision: 0, selection: { model: 'gpt-6.3-astra', effort: { kind: 'auto' } } };
            if (stat.isFile())
                return record.parse(JSON.parse(readFileSync(this.file, 'utf8')));
        }
        catch { /* Do not leak file paths or raw config to the caller. */ }
        throw new Error('Codex delegation defaults unreadable; ask the owner to repair the profile.');
    }
    // Cross-process lock, including the revision check and publication. No async gap
    // between the final authorization check and the atomic publish.
    commit(expected, next, guard) {
        return withFileLock(this.file, async () => {
            const current = this.read();
            guard();
            if (current.revision !== expected)
                return { status: 'conflict', revision: current.revision };
            const value = record.parse({ schema: 1, revision: expected + 1, selection: next });
            const temp = this.file + '.' + randomUUID();
            writeFileSync(temp, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
            try {
                guard();
                renameSync(temp, this.file);
            }
            catch (e) {
                unlinkSync(temp);
                throw e;
            }
            return { status: 'stored', value };
        });
    }
}
