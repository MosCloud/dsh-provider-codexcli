/** Plugin-private intent, never a cache of account permissions. */
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withFileLock } from '@deepseek-ai/dsh-atomic-write';
import { z } from 'zod';
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const preference = z.discriminatedUnion('tier', [
    z.strictObject({ tier: z.literal('default') }),
    z.strictObject({ tier: z.enum(['priority', 'ultrafast']), actor: digest }),
]);
const document = z.strictObject({
    schema: z.literal(1), revision: z.int().nonnegative(), salt: z.uuid(),
    base: preference, sessions: z.record(digest, preference),
});
export const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export class SpeedStore {
    file;
    initialSalt = randomUUID();
    constructor(dir) { this.file = join(dir, 'codex-cli-speed.json'); }
    read() {
        try {
            const stat = lstatSync(this.file, { throwIfNoEntry: false });
            if (!stat)
                return { schema: 1, revision: 0, salt: this.initialSalt, base: { tier: 'default' }, sessions: {} };
            if (stat.isFile())
                return document.parse(JSON.parse(readFileSync(this.file, 'utf8')));
        }
        catch { /* Do not send filesystem details to the UI. */ }
        throw new Error('Codex speed preferences unreadable.');
    }
    commit(revision, key, next, guard, recheck) {
        return withFileLock(this.file, async () => {
            guard();
            if (recheck)
                await recheck();
            const doc = this.read();
            guard();
            if (doc.revision !== revision)
                return false;
            if (key === undefined) {
                if (next === 'follow')
                    throw new Error('Invalid default speed.');
                doc.base = next;
            }
            else if (next === 'follow')
                delete doc.sessions[key];
            else
                doc.sessions[key] = next;
            doc.revision++;
            const temp = this.file + '.' + randomUUID();
            writeFileSync(temp, JSON.stringify(document.parse(doc)) + '\n', { flag: 'wx', mode: 0o600 });
            try {
                guard();
                renameSync(temp, this.file);
            }
            catch (e) {
                unlinkSync(temp);
                throw e;
            }
            return true;
        });
    }
}
