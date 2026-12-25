/**
 * Native DSH archive / restore follow-up for currently managed Codex threads.
 *
 * One small module owns the per-root durable link record and the background
 * follow-up registered by `workspace/session-archived` (never awaited by the
 * host write queue) plus the pre-unarchive restore awaited by
 * `workspace/session-unarchiving`. It only uses point reads for exact managed
 * threads and never wakes a DSH Session or scans Codex history.
 *
 * @module dsh-provider-codexcli/archive-link
 */
import { z } from 'zod';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
const linkSchema = z.object({
    sessionId: z.string().min(1),
    threadId: z.string().min(1),
}).strict();
const rootLinksSchema = z.object({
    version: z.literal(1),
    rootSessionId: z.string().min(1),
    links: z.array(linkSchema),
}).strict().refine(value => new Set(value.links.map(link => link.sessionId)).size === value.links.length, 'archive link sessions must be unique per root');
/** Plugin-private durable domain; independent of the binding/placement format. */
export const archiveLinkDomain = defineDomain({
    name: 'codex_cli_archive_links',
    version: 1,
    tables: {
        roots: domainTable(rootLinksSchema),
    },
});
/** DSH storageDomain table `roots`, typed directly by its declared schema. */
export class ArchiveLinkStore {
    table;
    constructor(domain) {
        this.table = domain.table('roots');
    }
    get(rootSessionId) {
        return this.table.get(rootSessionId);
    }
    async put(record) {
        await this.table.put(record.rootSessionId, record);
    }
    async delete(rootSessionId) {
        await this.table.delete(rootSessionId);
    }
}
export const ARCHIVE_LINK_RPC_TIMEOUT_MS = 10_000;
const EMPTY_LINKS = [];
function messageOf(error) {
    return error instanceof Error ? error.message : String(error);
}
function short(text, max = 240) {
    return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
/**
 * Archive-link coordinator. Its only persistent state is one root record in
 * the plugin storage domain; all other state is the per-root in-flight tail.
 */
export class ArchiveLinker {
    options;
    rootTails = new Map();
    pending = new Set();
    stopped = false;
    constructor(options) {
        this.options = options;
    }
    /** `workspace/session-archived`: register background work and return at once. */
    onArchived(rootSessionId) {
        if (this.stopped || typeof rootSessionId !== 'string' || rootSessionId.length === 0)
            return;
        void this.enqueue(rootSessionId, async () => { await this.archiveRoot(rootSessionId); });
    }
    /**
     * `workspace/session-unarchiving`: wait only for this root's in-flight archive
     * work, then restore links recorded for this root. Never rejects, so a
     * linkage failure cannot keep an unrelated Session archived.
     */
    onUnarchiving(rootSessionId) {
        if (this.stopped || typeof rootSessionId !== 'string' || rootSessionId.length === 0)
            return Promise.resolve();
        return this.enqueue(rootSessionId, async () => { await this.restoreRoot(rootSessionId); });
    }
    /** Wait for currently pending work (diagnostics/tests); does not poll. */
    async idle(rootSessionId) {
        if (rootSessionId !== undefined) {
            await this.rootTails.get(rootSessionId);
            return;
        }
        while (this.pending.size > 0)
            await Promise.allSettled([...this.pending]);
    }
    /** Stop accepting new follow-ups; already admitted work settles once. */
    async stop() {
        this.stopped = true;
        await this.idle();
    }
    enqueue(rootSessionId, task) {
        const previous = this.rootTails.get(rootSessionId) ?? Promise.resolve();
        const run = previous.then(async () => {
            if (this.stopped)
                return;
            try {
                await task();
            }
            catch (error) {
                this.warn(`codex-cli: archive link for ${rootSessionId} failed: ${short(messageOf(error))}`);
            }
        });
        let tracked;
        tracked = run.then(() => undefined, () => undefined).finally(() => {
            if (this.rootTails.get(rootSessionId) === tracked)
                this.rootTails.delete(rootSessionId);
        });
        this.rootTails.set(rootSessionId, tracked);
        this.pending.add(tracked);
        void tracked.then(() => { this.pending.delete(tracked); });
        return tracked;
    }
    debug(line) {
        try {
            this.options.logger?.debug?.(line);
        }
        catch { /* logging never affects linkage */ }
    }
    warn(line) {
        try {
            this.options.logger?.warn(line);
        }
        catch { /* logging never affects linkage */ }
    }
    skip(sessionId, skip, phase) {
        const line = `codex-cli: archive link ${phase} skipped ${sessionId}: ${skip.reason}${skip.detail === undefined ? '' : ` (${short(skip.detail)})`}`;
        if (skip.important === true)
            this.warn(line);
        else
            this.debug(line);
    }
    async resolveRecords(rootSessionId) {
        let records;
        try {
            records = await this.options.records();
        }
        catch (error) {
            this.warn(`codex-cli: archive link storage unavailable for ${rootSessionId}: ${short(messageOf(error))}`);
            return undefined;
        }
        if (records === undefined)
            this.warn(`codex-cli: archive link storage unavailable for ${rootSessionId}`);
        return records;
    }
    /** Read one DSH header without loading its log: live first, then stored metadata. */
    async readHeader(sessionId) {
        let live;
        try {
            live = this.options.host.liveHeader(sessionId);
        }
        catch (error) {
            return { ok: false, reason: 'session-unavailable', detail: messageOf(error), important: true };
        }
        if (live !== undefined)
            return { ok: true, header: live };
        try {
            const stored = await this.options.host.storedHeader(sessionId);
            if (stored === undefined)
                return { ok: false, reason: 'session-missing', important: true };
            return { ok: true, header: stored };
        }
        catch (error) {
            return { ok: false, reason: 'session-unavailable', detail: messageOf(error), important: true };
        }
    }
    /**
     * This root plus its verified subagent catalog descendants. A descendant that
     * is already archived in DSH is skipped together with its branch: it keeps
     * its own archive mark and linkage (if any), and restoring this root never
     * brings it back. Independent forks are not in this catalog.
     */
    async archiveCandidates(rootSessionId) {
        const candidates = [{ sessionId: rootSessionId }];
        let archived;
        try {
            archived = this.options.host.archivedSessionIds();
        }
        catch {
            archived = undefined;
        }
        if (archived === undefined) {
            this.debug(`codex-cli: archive link descendants for ${rootSessionId} skipped: archive-state-unavailable`);
            return candidates;
        }
        const archivedSet = new Set(archived.filter((id) => typeof id === 'string'));
        let rows;
        try {
            rows = await this.options.host.descendants(rootSessionId);
        }
        catch (error) {
            this.warn(`codex-cli: archive link could not list descendants of ${rootSessionId}: ${short(messageOf(error))}`);
            return candidates;
        }
        if (!Array.isArray(rows))
            return candidates;
        const children = [];
        const excluded = new Set();
        rows.forEach((row, index) => {
            if (row === null || typeof row !== 'object' || typeof row.id !== 'string' || row.id.length === 0)
                return;
            if (row.kind === 'child' && typeof row.parentId === 'string' && row.parentId.length > 0
                && typeof row.depth === 'number' && Number.isInteger(row.depth) && row.depth > 0) {
                children.push({ id: row.id, parentId: row.parentId, depth: row.depth, index });
            }
            else {
                excluded.add(row.id);
            }
        });
        children.sort((left, right) => left.depth - right.depth || left.index - right.index);
        const included = new Set([rootSessionId]);
        for (const row of children) {
            if (excluded.has(row.id))
                continue;
            if (row.parentId !== rootSessionId && !included.has(row.parentId)) {
                excluded.add(row.id);
                continue;
            }
            if (archivedSet.has(row.id)) {
                excluded.add(row.id);
                continue;
            }
            included.add(row.id);
            candidates.push({ sessionId: row.id, parentId: row.parentId });
        }
        return candidates;
    }
    async archiveRoot(rootSessionId) {
        const records = await this.resolveRecords(rootSessionId);
        if (records === undefined)
            return;
        if (!this.options.store.isReadable()) {
            this.warn(`codex-cli: archive link archive skipped ${rootSessionId}: binding-store-unavailable`);
            return;
        }
        const candidates = await this.archiveCandidates(rootSessionId);
        let server;
        for (const candidate of candidates) {
            if (this.stopped)
                return;
            try {
                const owned = await this.readHeader(candidate.sessionId);
                if (!owned.ok) {
                    this.skip(candidate.sessionId, owned, 'archive');
                    continue;
                }
                if (candidate.parentId !== undefined
                    && (owned.header.origin !== 'subagent' || owned.header.parentSession !== candidate.parentId)) {
                    this.skip(candidate.sessionId, { ok: false, reason: 'ownership-unproven' }, 'archive');
                    continue;
                }
                const managed = this.managedTarget(candidate.sessionId);
                if (!managed.ok) {
                    this.skip(candidate.sessionId, managed, 'archive');
                    continue;
                }
                const existing = records.get(rootSessionId)?.links.find(link => link.sessionId === candidate.sessionId);
                if (existing !== undefined && existing.threadId === managed.binding.threadId) {
                    this.skip(candidate.sessionId, { ok: false, reason: 'already-linked' }, 'archive');
                    continue;
                }
                if (existing !== undefined)
                    await this.dropLink(records, rootSessionId, existing.sessionId, existing.threadId);
                if (server === undefined) {
                    try {
                        server = await this.options.ensureServer();
                    }
                    catch (error) {
                        this.warn(`codex-cli: archive link archive stopped for ${rootSessionId}: app-server unavailable (${short(messageOf(error))})`);
                        return;
                    }
                }
                await this.archiveCandidate(server, rootSessionId, candidate.sessionId, managed, records);
            }
            catch (error) {
                this.warn(`codex-cli: archive link archive failed for ${candidate.sessionId}: ${short(messageOf(error))}`);
            }
        }
    }
    /** Shared store evidence of the one currently confirmed managed thread. */
    managedTarget(sessionId) {
        const { store, coordinator, host } = this.options;
        if (!store.isReadable())
            return { ok: false, reason: 'binding-store-unavailable', important: true };
        if (store.isPersistFenced() || store.isPersistFenced(sessionId))
            return { ok: false, reason: 'store-busy' };
        const binding = store.getBinding(sessionId);
        if (binding === undefined)
            return { ok: false, reason: 'no-binding' };
        const placement = store.getPlacement(sessionId);
        if (placement === undefined)
            return { ok: false, reason: 'not-managed' };
        if (placement.status !== 'active')
            return { ok: false, reason: 'not-active' };
        if (placement.target.generation !== placement.generation
            || placement.target.threadId !== binding.threadId
            || placement.target.lastTurnId !== binding.lastTurnId) {
            return { ok: false, reason: 'binding-mismatch' };
        }
        const current = placement.confirmedCurrent;
        if (current === null || current.generation !== placement.generation
            || current.threadId !== binding.threadId || current.lastTurnId !== binding.lastTurnId
            || current.sectionId !== placement.scope.sectionId) {
            return { ok: false, reason: 'unconfirmed' };
        }
        if (!this.sectionStillManaged(placement))
            return { ok: false, reason: 'scope-changed' };
        if (placement.pendingPromotion !== null || placement.pendingRetirements.length > 0) {
            return { ok: false, reason: 'placement-busy' };
        }
        for (const operation of store.getInFlight()) {
            if (operation.kind === 'move' && (operation.sessionId === sessionId || operation.threadId === binding.threadId)) {
                return { ok: false, reason: 'placement-busy' };
            }
        }
        if (coordinator.isBusy(sessionId))
            return { ok: false, reason: 'busy' };
        if (coordinator.isAttemptDirty(sessionId, binding.threadId))
            return { ok: false, reason: 'attempt-dirty' };
        let status;
        try {
            status = host.agentStatus(sessionId);
        }
        catch (error) {
            return { ok: false, reason: 'agent-status-unavailable', detail: messageOf(error), important: true };
        }
        if (status === 'running')
            return { ok: false, reason: 'busy' };
        return { ok: true, binding, placement };
    }
    sectionStillManaged(placement) {
        let state;
        try {
            state = this.options.host.sectionState();
        }
        catch {
            return false;
        }
        return state.usable !== false && state.name.length > 0 && state.name === placement.scope.sectionName;
    }
    /** Shared live/archived row gate: exact section, not active/systemError/ephemeral. */
    rowAllowed(sessionId, row, sectionId, phase) {
        const reason = row.ephemeral ? 'ephemeral'
            : row.statusType === 'active' ? 'thread-active'
                : row.statusType === 'systemError' ? 'thread-error'
                    : row.sectionId !== sectionId ? 'moved' : undefined;
        if (reason === undefined)
            return true;
        this.skip(sessionId, { ok: false, reason }, phase);
        return false;
    }
    /** Shared real latest-turn evidence: exact committed completed turn, both directions. */
    async latestMatches(server, sessionId, threadId, expectedTurnId, phase) {
        const latest = await this.options.placement.inspectLatestTurn(server, threadId);
        if (latest.kind === 'unavailable') {
            this.skip(sessionId, { ok: false, reason: 'turn-unreadable', detail: latest.detail, important: true }, phase);
            return false;
        }
        if (latest.kind === 'found' && latest.id === expectedTurnId && latest.status === 'completed')
            return true;
        this.skip(sessionId, { ok: false, reason: 'turn-mismatch' }, phase);
        return false;
    }
    async archiveCandidate(server, rootSessionId, sessionId, managed, records) {
        const { binding, placement } = managed;
        const threadId = binding.threadId;
        const presence = await this.options.placement.inspectLiveThread(server, threadId);
        if (presence.kind === 'unavailable') {
            return this.skip(sessionId, { ok: false, reason: 'thread-unreadable', detail: presence.detail, important: true }, 'archive');
        }
        if (presence.kind === 'missing') {
            // Already archived outside this operation, deleted, or not loaded as
            // live: never claim it and never create a linkage record for it.
            return this.skip(sessionId, { ok: false, reason: 'not-live' }, 'archive');
        }
        if (!this.rowAllowed(sessionId, presence.row, placement.scope.sectionId, 'archive'))
            return;
        if (!await this.latestMatches(server, sessionId, threadId, binding.lastTurnId, 'archive'))
            return;
        try {
            await server.request('thread/archive', { threadId }, undefined, ARCHIVE_LINK_RPC_TIMEOUT_MS);
        }
        catch (error) {
            this.warn(`codex-cli: archive link thread archive failed for ${sessionId}: ${short(messageOf(error))}`);
            return;
        }
        // Only a native archive that succeeded in this operation is recorded.
        const links = records.get(rootSessionId)?.links ?? EMPTY_LINKS;
        try {
            await records.put({ version: 1, rootSessionId, links: [...links, { sessionId, threadId }] });
        }
        catch (error) {
            this.warn(`codex-cli: archive link record could not be saved for ${sessionId}: ${short(messageOf(error))}; reverting native archive`);
            try {
                await server.request('thread/unarchive', { threadId }, undefined, ARCHIVE_LINK_RPC_TIMEOUT_MS);
                this.markResume(sessionId, threadId);
            }
            catch (revertError) {
                this.warn(`codex-cli: archive link native archive rollback failed for ${sessionId}: ${short(messageOf(revertError))}`);
            }
            return;
        }
        this.debug(`codex-cli: archive link archived ${sessionId} thread ${threadId} (root ${rootSessionId})`);
    }
    async restoreRoot(rootSessionId) {
        const records = await this.resolveRecords(rootSessionId);
        if (records === undefined)
            return;
        const record = records.get(rootSessionId);
        if (record === undefined || record.links.length === 0)
            return;
        if (!this.options.store.isReadable()) {
            this.warn(`codex-cli: archive link restore skipped ${rootSessionId}: binding-store-unavailable`);
            return;
        }
        const rootPresent = await this.readHeader(rootSessionId);
        if (!rootPresent.ok) {
            this.skip(rootSessionId, { ok: false, reason: `root-${rootPresent.reason}`, detail: rootPresent.detail, important: true }, 'restore');
            return;
        }
        let server;
        for (const link of [...record.links]) {
            if (this.stopped)
                return;
            try {
                const present = await this.readHeader(link.sessionId);
                if (!present.ok) {
                    this.skip(link.sessionId, { ok: false, reason: present.reason.startsWith('session-') ? present.reason : `session-${present.reason}`, detail: present.detail, important: true }, 'restore');
                    continue;
                }
                const binding = this.options.store.getBinding(link.sessionId);
                if (binding === undefined || binding.threadId !== link.threadId) {
                    this.skip(link.sessionId, { ok: false, reason: 'stale-link' }, 'restore');
                    await this.dropLink(records, rootSessionId, link.sessionId, link.threadId);
                    continue;
                }
                const managed = this.managedTarget(link.sessionId);
                if (!managed.ok) {
                    this.skip(link.sessionId, managed, 'restore');
                    continue;
                }
                if (server === undefined) {
                    try {
                        server = await this.options.ensureServer();
                    }
                    catch (error) {
                        this.warn(`codex-cli: archive link restore stopped for ${rootSessionId}: app-server unavailable (${short(messageOf(error))})`);
                        return;
                    }
                }
                await this.restoreCandidate(server, rootSessionId, link, managed, records);
            }
            catch (error) {
                this.warn(`codex-cli: archive link restore failed for ${link.sessionId}: ${short(messageOf(error))}`);
            }
        }
    }
    async restoreCandidate(server, rootSessionId, link, managed, records) {
        const { sessionId, threadId } = link;
        const presence = await this.options.placement.inspectArchivedThread(server, threadId);
        if (presence.kind === 'unavailable') {
            return this.skip(sessionId, { ok: false, reason: 'thread-unreadable', detail: presence.detail, important: true }, 'restore');
        }
        if (presence.kind === 'missing') {
            // Nothing of ours is archived under this address any more (for example
            // the user unarchived it in Codex). Do not call unarchive; forget the link.
            this.markResume(sessionId, threadId);
            await this.dropLink(records, rootSessionId, sessionId, threadId);
            this.debug(`codex-cli: archive link forgot non-archived ${sessionId} thread ${threadId} (root ${rootSessionId})`);
            return;
        }
        if (!this.rowAllowed(sessionId, presence.row, managed.placement.scope.sectionId, 'restore'))
            return;
        if (!await this.latestMatches(server, sessionId, threadId, managed.binding.lastTurnId, 'restore'))
            return;
        try {
            await server.request('thread/unarchive', { threadId }, undefined, ARCHIVE_LINK_RPC_TIMEOUT_MS);
        }
        catch (error) {
            this.warn(`codex-cli: archive link thread unarchive failed for ${sessionId}: ${short(messageOf(error))}`);
            return;
        }
        // Native unarchive only puts the rollout files back. The existing adapter
        // cache must resume and verify the same thread before appending again.
        this.markResume(sessionId, threadId);
        await this.dropLink(records, rootSessionId, sessionId, threadId);
        this.debug(`codex-cli: archive link restored ${sessionId} thread ${threadId} (root ${rootSessionId})`);
    }
    markResume(sessionId, threadId) {
        try {
            for (const adapter of this.options.adapters()) {
                try {
                    adapter.markThreadNeedsResume(sessionId, threadId);
                }
                catch { /* one cache cannot block other adapters or the restore */ }
            }
        }
        catch (error) {
            this.warn(`codex-cli: archive link could not mark thread resume for ${sessionId}: ${short(messageOf(error))}`);
        }
    }
    async dropLink(records, rootSessionId, sessionId, threadId) {
        const record = records.get(rootSessionId);
        if (record === undefined)
            return;
        const links = record.links.filter(link => !(link.sessionId === sessionId && link.threadId === threadId));
        if (links.length === record.links.length)
            return;
        try {
            if (links.length === 0)
                await records.delete(rootSessionId);
            else
                await records.put({ version: 1, rootSessionId, links });
        }
        catch (error) {
            this.warn(`codex-cli: archive link record cleanup failed for ${rootSessionId}/${sessionId}: ${short(messageOf(error))}`);
        }
    }
}
