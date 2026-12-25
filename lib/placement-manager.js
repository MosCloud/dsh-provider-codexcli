/**
 * Display lifecycle state machine for v0.1.1 Step 3B.
 *
 * Owns the plugin-wide section cache/single-flight, journaled write RPC
 * observation and resource barriers, candidate staging, generation promotion,
 * Clean-for-Retirement checks, retirements, and conservative recovery.
 * Mutating Codex RPCs are never used to delete/archive threads.
 *
 * @module dsh-provider-codexcli/placement-manager
 */
import { randomBytes } from 'node:crypto';
import {} from "./placement.js";
export const PLACEMENT_CALL_TIMEOUT_MS = 4_000;
export const PLACEMENT_RECONCILE_BUDGET_MS = 6_000;
const SECTION_SCAN_MAX_PAGES = 100;
const THREAD_READ_MAX_PAGES = 10;
function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function nonEmpty(value) {
    return typeof value === 'string' && value.length > 0;
}
function clone(value) {
    return JSON.parse(JSON.stringify(value));
}
function sameTarget(a, b) {
    return a.generation === b.generation && a.threadId === b.threadId && a.lastTurnId === b.lastTurnId;
}
function sameScope(a, b) {
    return a.sectionName === b.sectionName
        && a.historyName === b.historyName
        && a.sectionId === b.sectionId
        && a.historySectionId === b.historySectionId;
}
function samePendingPromotion(a, b) {
    if (a.generation !== b.generation || a.threadId !== b.threadId || a.sectionId !== b.sectionId)
        return false;
    if (a.source.kind !== b.source.kind)
        return false;
    return a.source.kind === 'unfiled' || b.source.kind === 'unfiled'
        ? a.source.kind === b.source.kind
        : a.source.sectionId === b.source.sectionId;
}
function samePendingRetirement(a, b) {
    return a.threadId === b.threadId
        && a.retiredGeneration === b.retiredGeneration
        && a.expectedTurnId === b.expectedTurnId
        && a.expectedStatus === b.expectedStatus
        && a.sectionId === b.sectionId
        && a.historySectionId === b.historySectionId;
}
function samePlacementState(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}
/**
 * Placement/display coordinator. One instance is shared by every route adapter
 * under a single plugin activation; per-session execution remains under the
 * shared SessionGate lease held by the adapter.
 */
export class PlacementManager {
    store;
    coordinator;
    logger;
    nowFn;
    callTimeoutMs;
    reconcileBudgetMs;
    liveScopeFn;
    serverStates = new WeakMap();
    runtimeTokens = new Map();
    abandonedTokens = new Map();
    isolatedAbandoned = new Set();
    scanned = false;
    tokenSeq = 0;
    turnEpoch = 0;
    foreignAbandonedSeq = 0;
    instanceNonce = randomBytes(8).toString('hex');
    constructor(options) {
        this.store = options.store;
        this.coordinator = options.coordinator;
        this.logger = options.logger;
        this.nowFn = options.now ?? Date.now;
        this.callTimeoutMs = options.callTimeoutMs ?? PLACEMENT_CALL_TIMEOUT_MS;
        this.reconcileBudgetMs = options.reconcileBudgetMs ?? PLACEMENT_RECONCILE_BUDGET_MS;
        this.liveScopeFn = options.scopeName;
    }
    now() {
        return this.nowFn();
    }
    deadline() {
        return this.now() + this.reconcileBudgetMs;
    }
    remaining(deadline) {
        return deadline - this.now();
    }
    liveScope(fallback = '') {
        try {
            if (this.liveScopeFn !== undefined)
                return String(this.liveScopeFn() ?? '').trim();
        }
        catch {
            return '';
        }
        return fallback.trim();
    }
    uniqueToken(prefix) {
        this.tokenSeq += 1;
        // Instance nonce avoids cross-reload/fixed-clock token reuse; ownership is
        // still checked separately against the full operation and authoritative store.
        return `${prefix}-${this.instanceNonce}-${this.now()}-${this.tokenSeq}`;
    }
    serverCache(server) {
        let cache = this.serverStates.get(server);
        if (cache === undefined) {
            cache = {
                generation: this.coordinator.serverGeneration(server),
                sectionsByName: new Map(),
                inflightCreates: new Map(),
                failedCreateEpoch: new Map(),
            };
            this.serverStates.set(server, cache);
        }
        return cache;
    }
    ackIdentity(ack, sessionId, binding) {
        return ack.ok && ack.sessionId === sessionId
            && ack.bindingThreadId === binding.threadId
            && ack.bindingLastTurnId === binding.lastTurnId
            && Number.isSafeInteger(ack.fileRevision) && ack.fileRevision > 0;
    }
    positiveSafeInteger(value) {
        return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
    }
    ackCommitMatches(ack, sessionId, binding, expectedRevision, expectedGeneration) {
        return ack.ok
            && ack.sessionId === sessionId
            && ack.bindingThreadId === binding.threadId
            && ack.bindingLastTurnId === binding.lastTurnId
            && ack.sessionRevision === expectedRevision
            && ack.placementGeneration === expectedGeneration
            && this.positiveSafeInteger(ack.placementRevision)
            && this.positiveSafeInteger(ack.fileRevision);
    }
    ackUpdateMatches(ack, sessionId, next) {
        const binding = this.store.getBindings()[sessionId];
        return ack.ok && binding !== undefined
            && ack.sessionId === sessionId
            && ack.bindingThreadId === binding.threadId
            && ack.bindingLastTurnId === binding.lastTurnId
            && ack.sessionRevision === next.revision
            && ack.placementGeneration === next.generation
            && this.positiveSafeInteger(ack.placementRevision)
            && this.positiveSafeInteger(ack.fileRevision);
    }
    sameJournalOperation(stored, op) {
        if (stored === undefined || stored.token !== op.token || stored.kind !== op.kind
            || stored.startedAt !== op.startedAt)
            return false;
        if (op.kind === 'create') {
            return stored.kind === 'create' && stored.sectionName === op.sectionName;
        }
        return stored.kind === 'move'
            && stored.purpose === op.purpose
            && stored.sessionId === op.sessionId
            && stored.generation === op.generation
            && stored.threadId === op.threadId
            && stored.sourceSectionId === op.sourceSectionId
            && stored.targetSectionId === op.targetSectionId;
    }
    /** Authoritative journal identity: an ack alone never authorizes a write RPC. */
    journalTokenMatches(op) {
        const stored = this.store.getInFlight().find(entry => entry.token === op.token);
        return this.sameJournalOperation(stored, op);
    }
    issue(placement, reason, at = this.now(), threadId, generation) {
        if (threadId !== undefined) {
            const exists = placement.unresolved.some(entry => entry.threadId === threadId
                && entry.reason === reason && entry.generation === generation);
            if (exists)
                return;
        }
        else {
            const exists = placement.unresolved.some(entry => entry.threadId === undefined && entry.reason === reason);
            if (exists)
                return;
        }
        placement.unresolved.push({
            ...threadId === undefined ? {} : { threadId },
            ...generation === undefined ? {} : { generation },
            reason,
            at,
        });
    }
    /** Immutable snapshot of the currently managed A target, validated against its binding. */
    captureManagedTarget(sessionId) {
        if (typeof sessionId !== 'string' || sessionId.length === 0 || !this.store.isReadable() || this.store.getPlacementStatus() !== 'valid')
            return undefined;
        const current = this.store.getPlacement(sessionId);
        if (current === undefined)
            return undefined;
        const binding = this.store.getBinding(sessionId);
        if (binding === undefined || binding.threadId !== current.target.threadId || binding.lastTurnId !== current.target.lastTurnId)
            return undefined;
        return Object.freeze({ threadId: current.target.threadId, lastTurnId: current.target.lastTurnId, generation: current.generation, revision: current.revision });
    }
    /**
     * Persist a minimal "replacement candidate not confirmed" issue under the
     * existing schema. No target/move/create/delete/reconcile or success advance.
     * Returns false on stale identity, unknown fence or failed/unverified write;
     * callers treat this as diagnostic-only and keep the original failure.
     */
    async recordUnconfirmedCandidate(input) {
        const { sessionId, candidateThreadId, expected } = input;
        if (typeof sessionId !== 'string' || sessionId.length === 0 || typeof candidateThreadId !== 'string' || candidateThreadId.length === 0)
            return { ok: false, detail: 'invalid candidate identity' };
        if (candidateThreadId === expected.threadId)
            return { ok: false, detail: 'same-thread append is not a replacement candidate' };
        if (!this.store.isReadable() || this.store.getPlacementStatus() !== 'valid')
            return { ok: false, detail: 'store is not readable or placement is not valid' };
        if (this.store.isPersistFenced(sessionId)) {
            await Promise.race([this.store.waitForPersistFence(sessionId), new Promise(resolve => setTimeout(resolve, 10))]);
            if (this.store.isPersistFenced(sessionId))
                return { ok: false, detail: 'persistence result still unknown after bounded fence observation' };
            if (!this.store.isReadable())
                return { ok: false, detail: 'store is no longer readable after fence observation' };
        }
        const current = this.store.getPlacement(sessionId);
        if (current === undefined || current.generation !== expected.generation || current.revision !== expected.revision
            || current.target.threadId !== expected.threadId || current.target.lastTurnId !== expected.lastTurnId)
            return { ok: false, detail: 'managed identity changed' };
        const reason = 'target_not_confirmed';
        if (current.unresolved.some(entry => entry.threadId === candidateThreadId && entry.generation === expected.generation && entry.reason === reason))
            return { ok: true };
        try {
            const next = clone(current);
            next.revision = current.revision + 1;
            this.issue(next, reason, this.now(), candidateThreadId, expected.generation);
            const ack = await this.store.updatePlacement({ sessionId, expectedPlacement: { revision: current.revision, generation: current.generation }, placement: next });
            if (ack.ok !== true)
                return { ok: false, detail: `update ${ack.code}` };
            if (!this.ackUpdateMatches(ack, sessionId, next))
                return { ok: false, detail: 'ack did not match unconfirmed candidate update' };
            const read = this.store.getPlacement(sessionId);
            if (read === undefined || read.revision !== next.revision || read.generation !== current.generation || read.target.threadId !== current.target.threadId
                || !read.unresolved.some(entry => entry.threadId === candidateThreadId && entry.generation === expected.generation && entry.reason === reason))
                return { ok: false, detail: 'readback did not match unconfirmed candidate evidence' };
            return { ok: true };
        }
        catch (error) {
            return { ok: false, detail: error instanceof Error ? error.message : String(error) };
        }
    }
    ensureScan() {
        if (this.scanned)
            return;
        this.scanned = true;
        for (const op of this.store.getInFlight()) {
            if (!this.runtimeTokens.has(op.token))
                this.abandonedTokens.set(op.token, op);
        }
    }
    abandonRecord(record) {
        this.runtimeTokens.delete(record.token);
        this.abandonedTokens.set(record.token, record.op);
    }
    /** Preserve an unknown operation that now owns a previously used token key. */
    rememberForeignOperation(op) {
        for (const existing of this.abandonedTokens.values()) {
            if (this.sameJournalOperation(existing, op))
                return;
        }
        this.foreignAbandonedSeq += 1;
        this.abandonedTokens.set(`${op.token}::foreign-${this.foreignAbandonedSeq}`, op);
    }
    livePlacement(sessionId) {
        return this.store.getPlacement(sessionId);
    }
    async race(promise, ms) {
        if (ms <= 0) {
            void promise.catch(() => { });
            return { timedOut: true };
        }
        let timer;
        try {
            return await Promise.race([
                promise.then(value => ({ timedOut: false, value })),
                new Promise((resolve) => {
                    timer = setTimeout(() => resolve({ timedOut: true }), ms);
                }),
            ]);
        }
        finally {
            if (timer !== undefined)
                clearTimeout(timer);
        }
    }
    async readRpc(server, method, params, deadline) {
        const ms = Math.min(this.callTimeoutMs, this.remaining(deadline));
        if (ms <= 0)
            return { ok: false, detail: 'placement budget exhausted' };
        try {
            const pending = server.request(method, params, undefined, ms);
            const raced = await this.race(pending, ms);
            if (raced.timedOut)
                return { ok: false, detail: `${method} timed out` };
            return { ok: true, value: raced.value };
        }
        catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            return { ok: false, detail };
        }
    }
    async listSections(server, deadline) {
        const sections = [];
        const seenIds = new Set();
        const seenCursors = new Set();
        let cursor;
        for (let page = 0; page < SECTION_SCAN_MAX_PAGES; page += 1) {
            const result = await this.readRpc(server, 'threadSection/list', cursor === undefined ? { limit: 100 } : { limit: 100, cursor }, deadline);
            if (!result.ok)
                return { kind: 'unavailable', detail: result.detail };
            const value = result.value;
            if (!isRecord(value) || !Array.isArray(value.data))
                return { kind: 'unavailable', detail: 'malformed section list' };
            if (!Object.hasOwn(value, 'nextCursor')) {
                return { kind: 'unavailable', detail: 'section list omitted required nextCursor' };
            }
            const next = value.nextCursor;
            if (next !== null && typeof next !== 'string') {
                return { kind: 'unavailable', detail: 'malformed section cursor' };
            }
            for (const row of value.data) {
                if (!isRecord(row) || !nonEmpty(row.id) || !nonEmpty(row.name)) {
                    return { kind: 'unavailable', detail: 'malformed section row' };
                }
                if (seenIds.has(row.id))
                    return { kind: 'unavailable', detail: 'duplicate section id across pages' };
                seenIds.add(row.id);
                sections.push({ id: row.id, name: row.name });
            }
            if (next === null)
                return { kind: 'ok', sections };
            if (next.length === 0 || seenCursors.has(next)) {
                return { kind: 'unavailable', detail: 'section cursor loop or empty cursor' };
            }
            seenCursors.add(next);
            cursor = next;
        }
        return { kind: 'unavailable', detail: 'section pagination limit reached' };
    }
    cacheFromSections(cache, sections) {
        // A successful full pagination is authoritative for name absence too;
        // retaining an old mapping would let a later ensureSection bypass a newly
        // renamed/absent H (or another session's confirmed state).
        cache.sectionsByName.clear();
        const counts = new Map();
        for (const section of sections) {
            const entry = counts.get(section.name) ?? { count: 0 };
            entry.count += 1;
            entry.info = section;
            counts.set(section.name, entry);
        }
        for (const [name, entry] of counts) {
            if (entry.count === 1 && entry.info !== undefined)
                cache.sectionsByName.set(name, entry.info);
            else
                cache.sectionsByName.set(name, 'ambiguous');
        }
    }
    abandonedSectionBlocked(name) {
        for (const op of this.abandonedTokens.values()) {
            if (op.kind === 'create' && op.sectionName === name)
                return true;
        }
        return false;
    }
    sectionBlocked(name, allowCreateToken) {
        if (this.abandonedSectionBlocked(name))
            return true;
        for (const record of this.runtimeTokens.values()) {
            if (record.token !== allowCreateToken && record.op.kind === 'create'
                && record.op.sectionName === name)
                return true;
        }
        // Include an active task's journal token during the window before its
        // runtime record is registered; callers creating that same name exempt
        // their own exact token.
        for (const op of this.store.getInFlight()) {
            if (op.token !== allowCreateToken && op.kind === 'create' && op.sectionName === name) {
                return true;
            }
        }
        return false;
    }
    /**
     * Staging may join an active single-flight create for the same server/name;
     * it must never bypass an abandoned/unknown create barrier or use stale cache.
     */
    sectionStagingBlocked(server, name) {
        if (this.abandonedSectionBlocked(name))
            return true;
        const cache = this.serverCache(server);
        for (const record of this.runtimeTokens.values()) {
            if (record.op.kind === 'create' && record.op.sectionName === name
                && !cache.inflightCreates.has(name))
                return true;
        }
        for (const op of this.store.getInFlight()) {
            if (op.kind === 'create' && op.sectionName === name && !cache.inflightCreates.has(name)) {
                return true;
            }
        }
        return false;
    }
    threadBlocked(threadId, allowToken) {
        for (const op of this.abandonedTokens.values()) {
            if (op.kind === 'move' && op.threadId === threadId)
                return true;
        }
        for (const record of this.runtimeTokens.values()) {
            if (record.token === allowToken)
                continue;
            const op = record.op;
            if (op.kind === 'move' && op.threadId === threadId)
                return true;
        }
        return false;
    }
    /** Read one exact live (non-archived) thread row; never lists other threads. */
    async inspectLiveThread(server, threadId) {
        return await this.readThreadRow(server, threadId, this.deadline());
    }
    /** Read one exact archived thread row from the archived listing only. */
    async inspectArchivedThread(server, threadId) {
        return await this.readThreadRow(server, threadId, this.deadline(), undefined, true);
    }
    /** Read the real latest turn of one exact thread id (read-only). */
    async inspectLatestTurn(server, threadId) {
        return await this.readLatestTurn(server, threadId, this.deadline());
    }
    async readThreadRow(server, threadId, deadline, sectionFilter, archived = false) {
        let found;
        const seenCursors = new Set();
        let cursor;
        for (let page = 0; page < THREAD_READ_MAX_PAGES; page += 1) {
            const result = await this.readRpc(server, 'thread/list', {
                includedThreadIds: [threadId],
                archived,
                limit: 10,
                ...sectionFilter === undefined ? {} : { sectionId: sectionFilter },
                ...cursor === undefined ? {} : { cursor },
            }, deadline);
            if (!result.ok)
                return { kind: 'unavailable', detail: result.detail };
            const value = result.value;
            if (!isRecord(value) || !Array.isArray(value.data)) {
                return { kind: 'unavailable', detail: 'malformed thread list' };
            }
            if (!Object.hasOwn(value, 'nextCursor')) {
                return { kind: 'unavailable', detail: 'thread list omitted required nextCursor' };
            }
            const next = value.nextCursor;
            if (next !== null && typeof next !== 'string') {
                return { kind: 'unavailable', detail: 'malformed thread list cursor' };
            }
            for (const raw of value.data) {
                if (!isRecord(raw) || raw.id !== threadId || typeof raw.ephemeral !== 'boolean') {
                    return { kind: 'unavailable', detail: 'thread/list row does not match the exact included id' };
                }
                if (!isRecord(raw.status) || typeof raw.status.type !== 'string'
                    || !['notLoaded', 'idle', 'systemError', 'active'].includes(raw.status.type)) {
                    return { kind: 'unavailable', detail: 'malformed thread status' };
                }
                const section = raw.section;
                if (!Object.hasOwn(raw, 'section')) {
                    return { kind: 'unavailable', detail: 'thread row omitted required section member' };
                }
                if (section !== null
                    && (!isRecord(section) || !nonEmpty(section.id))) {
                    return { kind: 'unavailable', detail: 'malformed thread section' };
                }
                if (found !== undefined)
                    return { kind: 'unavailable', detail: 'duplicate exact thread row' };
                found = {
                    id: threadId,
                    ephemeral: raw.ephemeral,
                    sectionId: isRecord(section) ? section.id : null,
                    statusType: raw.status.type,
                };
            }
            if (next === null) {
                return found === undefined ? { kind: 'missing' } : { kind: 'found', row: found };
            }
            if (next.length === 0 || seenCursors.has(next)) {
                return { kind: 'unavailable', detail: 'thread list cursor loop or empty cursor' };
            }
            seenCursors.add(next);
            cursor = next;
        }
        return { kind: 'unavailable', detail: 'thread list pagination limit reached' };
    }
    async readLatestTurn(server, threadId, deadline) {
        const result = await this.readRpc(server, 'thread/turns/list', {
            threadId, limit: 1, sortDirection: 'desc',
        }, deadline);
        if (!result.ok)
            return { kind: 'unavailable', detail: result.detail };
        const value = result.value;
        if (!isRecord(value) || !Array.isArray(value.data)) {
            return { kind: 'unavailable', detail: 'malformed turns list' };
        }
        if (value.data.length === 0)
            return { kind: 'missing' };
        if (value.data.length !== 1)
            return { kind: 'unavailable', detail: 'turns list returned more than one row for limit 1' };
        const row = value.data[0];
        if (!isRecord(row) || !nonEmpty(row.id) || typeof row.status !== 'string'
            || !['completed', 'interrupted', 'failed', 'inProgress'].includes(row.status)) {
            return { kind: 'unavailable', detail: 'malformed turn row' };
        }
        return { kind: 'found', id: row.id, status: row.status };
    }
    async ensureSection(server, name, deadline, expectedScope, expectedParentSectionId, sessionId) {
        const captured = sessionId === undefined ? undefined : this.sectionAuthorities.get(sessionId);
        const denied = () => captured !== undefined && this.sectionDenied(captured.guard, captured.state);
        if (denied())
            return { kind: 'blocked' };
        const cache = this.serverCache(server);
        if (this.abandonedSectionBlocked(name))
            return { kind: 'blocked' };
        // An active single-flight create is joined; a timed-out unresolved create
        // token is a barrier even if an older cache entry still exists.
        const inflight = cache.inflightCreates.get(name);
        if (inflight !== undefined) {
            const raced = await this.race(inflight, this.remaining(deadline));
            if (raced.timedOut)
                return { kind: 'unavailable', detail: 'section create still in flight' };
            if (denied())
                return { kind: 'blocked' };
            return raced.value;
        }
        if (this.sectionBlocked(name))
            return { kind: 'blocked' };
        const cached = cache.sectionsByName.get(name);
        if (cached === 'ambiguous')
            return { kind: 'ambiguous' };
        if (cached !== undefined)
            return { kind: 'found', section: cached };
        const failed = cache.failedCreateEpoch.get(name);
        if (failed !== undefined && failed.epoch === this.turnEpoch) {
            return failed.kind === 'ambiguous' ? { kind: 'ambiguous' } : { kind: 'unavailable', detail: 'create already failed this turn' };
        }
        const task = this.ensureSectionInternal(server, name, deadline, expectedScope, expectedParentSectionId, captured);
        cache.inflightCreates.set(name, task);
        void task.then(() => {
            if (cache.inflightCreates.get(name) === task)
                cache.inflightCreates.delete(name);
        }, () => {
            if (cache.inflightCreates.get(name) === task)
                cache.inflightCreates.delete(name);
        });
        const raced = await this.race(task, this.remaining(deadline));
        if (raced.timedOut)
            return { kind: 'unavailable', detail: 'section create still in flight' };
        if (denied())
            return { kind: 'blocked' };
        return raced.value;
    }
    async ensureSectionInternal(server, name, deadline, expectedScope, expectedParentSectionId, authority) {
        const denied = () => authority !== undefined && this.sectionDenied(authority.guard, authority.state);
        const cache = this.serverCache(server);
        const scopeStillCurrent = () => expectedScope === undefined
            || (expectedScope.length > 0 && this.liveScope(expectedScope) === expectedScope);
        const parentScopeBlocked = () => expectedScope !== undefined
            && expectedScope !== name && this.sectionBlocked(expectedScope);
        const parentScopeOk = (sections) => {
            if (expectedScope === undefined || expectedScope === name)
                return true;
            const parentMatches = sections.filter(section => section.name === expectedScope);
            if (parentMatches.length > 1)
                return false;
            if (expectedParentSectionId !== undefined) {
                return parentMatches.length === 1 && parentMatches[0].id === expectedParentSectionId;
            }
            return true;
        };
        if (denied())
            return { kind: 'blocked' };
        const listed = await this.listSections(server, deadline);
        if (denied())
            return { kind: 'blocked' };
        if (listed.kind === 'unavailable')
            return { kind: 'unavailable', detail: listed.detail };
        this.cacheFromSections(cache, listed.sections);
        const matches = listed.sections.filter(section => section.name === name);
        if (matches.length > 1) {
            cache.sectionsByName.set(name, 'ambiguous');
            return { kind: 'ambiguous' };
        }
        if (matches.length === 1) {
            const section = matches[0];
            cache.sectionsByName.set(name, section);
            return { kind: 'found', section };
        }
        if (!parentScopeOk(listed.sections)) {
            return { kind: 'unavailable', detail: 'parent scope is no longer current' };
        }
        if (denied() || this.remaining(deadline) <= 0 || !scopeStillCurrent() || this.sectionBlocked(name)
            || parentScopeBlocked()) {
            return { kind: 'unavailable', detail: 'create not authorized at this trigger' };
        }
        const token = this.uniqueToken('create');
        const op = { token, kind: 'create', sectionName: name, startedAt: this.now() };
        const added = await this.store.updateJournal({ journal: { add: op } });
        if (denied()) {
            await this.discardUnsentToken(token, op);
            return { kind: 'blocked' };
        }
        if (!added.ok)
            return { kind: 'unavailable', detail: `create journal was not durable (${added.code})` };
        if (!this.journalTokenMatches(op)) {
            await this.discardUnsentToken(token, op);
            return { kind: 'unavailable', detail: 'create journal ack did not persist the exact token/operation' };
        }
        const cleanupUnsent = async () => {
            await this.discardUnsentToken(token, op);
        };
        // Re-read after the journal await: another writer may have created the
        // section, the config may have changed, or the budget may have expired.
        if (denied() || this.remaining(deadline) <= 0 || !scopeStillCurrent() || this.sectionBlocked(name, token)
            || parentScopeBlocked()) {
            await cleanupUnsent();
            return { kind: 'unavailable', detail: 'create invalidated while persisting journal' };
        }
        const rechecked = await this.listSections(server, deadline);
        if (denied()) {
            await cleanupUnsent();
            return { kind: 'blocked' };
        }
        if (rechecked.kind !== 'ok') {
            await cleanupUnsent();
            return { kind: 'unavailable', detail: 'create readback before send unavailable' };
        }
        this.cacheFromSections(cache, rechecked.sections);
        if (!parentScopeOk(rechecked.sections) || parentScopeBlocked()) {
            await cleanupUnsent();
            return { kind: 'unavailable', detail: 'parent scope changed or became ambiguous while persisting journal' };
        }
        const afterMatches = rechecked.sections.filter(section => section.name === name);
        if (afterMatches.length > 1) {
            await cleanupUnsent();
            cache.sectionsByName.set(name, 'ambiguous');
            cache.failedCreateEpoch.set(name, { epoch: this.turnEpoch, kind: 'ambiguous' });
            return { kind: 'ambiguous' };
        }
        if (afterMatches.length === 1) {
            await cleanupUnsent();
            cache.sectionsByName.set(name, afterMatches[0]);
            return { kind: 'found', section: afterMatches[0] };
        }
        if (denied() || this.remaining(deadline) <= 0 || !scopeStillCurrent() || this.sectionBlocked(name, token)
            || !parentScopeOk(rechecked.sections) || parentScopeBlocked() || !this.journalTokenMatches(op)) {
            await cleanupUnsent();
            return { kind: 'unavailable', detail: 'create invalidated before send' };
        }
        const record = {
            token, op, server, serverTerminated: false, creatorActive: true,
        };
        this.runtimeTokens.set(token, record);
        try {
            return await this.completeOwnedCreate(server, record, name, deadline);
        }
        finally {
            record.creatorActive = false;
        }
    }
    async completeOwnedCreate(server, record, name, deadline) {
        const sent = await this.sendAndAwaitTerminal(record, 'threadSection/create', { name }, deadline);
        if (sent.state === 'not_sent') {
            await this.cleanupJournalToken(record);
            return { kind: 'unavailable', detail: 'threadSection/create was not sent' };
        }
        if (sent.state === 'pending')
            return { kind: 'unavailable', detail: 'threadSection/create result unknown' };
        const readback = await this.readbackCreate(server, record, deadline);
        if (readback === undefined)
            return { kind: 'unavailable', detail: 'threadSection/create readback unavailable' };
        if (!await this.cleanupJournalToken(record)) {
            return { kind: 'unavailable', detail: 'create token cleanup was not durable' };
        }
        const cache = this.serverCache(server);
        this.cacheFromSections(cache, readback);
        const matchesAfter = readback.filter(section => section.name === name);
        if (matchesAfter.length === 1) {
            cache.sectionsByName.set(name, matchesAfter[0]);
            return { kind: 'found', section: matchesAfter[0] };
        }
        if (matchesAfter.length > 1) {
            cache.sectionsByName.set(name, 'ambiguous');
            cache.failedCreateEpoch.set(name, { epoch: this.turnEpoch, kind: 'ambiguous' });
            return { kind: 'ambiguous' };
        }
        cache.failedCreateEpoch.set(name, { epoch: this.turnEpoch, kind: 'unavailable' });
        return { kind: 'unavailable', detail: 'create completed without a unique section name' };
    }
    sendDetached(server, method, params) {
        const fn = server.requestDetached;
        if (typeof fn !== 'function')
            return { state: 'not_supported' };
        return fn.call(server, method, params);
    }
    attachTerminal(record, detached) {
        record.handle = detached;
        void detached.terminal.then((terminal) => {
            if (record.terminal === undefined)
                record.terminal = terminal;
        }, () => { });
        void detached.serverTerminated.then(() => { record.serverTerminated = true; });
    }
    terminalReady(record) {
        if (record.terminal === undefined && !record.serverTerminated)
            return false;
        if (record.terminal?.kind === 'transport_error' || record.terminal === undefined) {
            return record.serverTerminated;
        }
        return true;
    }
    async sendAndAwaitTerminal(record, method, params, deadline) {
        if (!this.journalTokenMatches(record.op))
            return { state: 'not_sent' };
        const detached = this.sendDetached(record.server, method, params);
        if (detached.state === 'not_supported' || detached.state === 'not_sent')
            return { state: 'not_sent' };
        this.attachTerminal(record, detached);
        if (record.serverTerminated)
            return { state: 'terminal', terminal: record.terminal ?? { kind: 'transport_error', error: new Error('server terminated') } };
        const ms = Math.min(this.callTimeoutMs, this.remaining(deadline));
        const raced = await this.race(detached.terminal, ms);
        if (raced.timedOut)
            return { state: 'pending' };
        record.terminal = raced.value;
        if (!this.terminalReady(record))
            return { state: 'pending' };
        return { state: 'terminal', terminal: raced.value };
    }
    async readbackCreate(server, record, deadline) {
        void record;
        const listed = await this.listSections(server, deadline);
        if (listed.kind !== 'ok')
            return undefined;
        return listed.sections;
    }
    async readbackMove(server, record, deadline) {
        if (record.op.kind !== 'move')
            return undefined;
        const read = await this.readThreadRow(server, record.op.threadId, deadline);
        return read.kind === 'found' ? read.row : undefined;
    }
    async cleanupJournalToken(record) {
        const initial = this.store.getInFlight().find(op => op.token === record.token);
        if (initial === undefined) {
            this.runtimeTokens.delete(record.token);
            return true;
        }
        if (!this.sameJournalOperation(initial, record.op)) {
            this.runtimeTokens.delete(record.token);
            this.abandonedTokens.set(record.token, record.op);
            this.rememberForeignOperation(initial);
            return false;
        }
        const cleaned = await this.store.updateJournal({
            journal: { removeToken: record.token, removeExpected: record.op },
        });
        if (cleaned.ok) {
            this.runtimeTokens.delete(record.token);
            return true;
        }
        const fresh = this.store.getInFlight().find(op => op.token === record.token);
        if (fresh === undefined) {
            // A late cleanup (for example T2/T3 timeout that actually committed)
            // already removed the token; the runtime barrier is now resolved.
            this.runtimeTokens.delete(record.token);
            return true;
        }
        if (!this.sameJournalOperation(fresh, record.op)) {
            this.runtimeTokens.delete(record.token);
            this.abandonedTokens.set(record.token, record.op);
            this.rememberForeignOperation(fresh);
            return false;
        }
        this.abandonRecord(record);
        return false;
    }
    async sendMoveToken(server, op, deadline) {
        const boundAuthority = this.opAuthorities.get(op) ?? (op.sessionId === undefined ? undefined : this.sectionAuthorities.get(op.sessionId));
        if (boundAuthority !== undefined) {
            this.opAuthorities.set(op, boundAuthority);
            const reason = this.authorityReason(boundAuthority);
            if (reason !== undefined)
                return { state: 'denied', reason };
        }
        const record = { token: op.token, op, server, serverTerminated: false };
        this.runtimeTokens.set(op.token, record);
        const sent = await this.sendAndAwaitTerminal(record, 'thread/section/move', {
            threadId: op.threadId, sectionId: op.targetSectionId,
        }, deadline);
        if (sent.state === 'not_sent') {
            await this.cleanupJournalToken(record);
            return { state: 'not_sent' };
        }
        if (sent.state === 'pending')
            return { record, state: 'pending' };
        const readback = await this.readbackMove(server, record, deadline);
        if (readback === undefined)
            return { record, state: 'pending' };
        record.readbackSectionId = readback.sectionId;
        return { record, state: 'terminal', terminal: sent.terminal };
    }
    async stagingTarget(server, sessionId, S, threadId, deadline) {
        if (S.length === 0 || this.remaining(deadline) <= 0 || this.liveScope(S) !== S)
            return { kind: 'stop' };
        const historyName = `${S} · 历史`;
        if (this.sectionBlocked(S) || this.sectionStagingBlocked(server, historyName)
            || this.threadBlocked(threadId)) {
            return { kind: 'stop' };
        }
        const current = this.livePlacement(sessionId);
        if (current !== undefined
            && (current.status === 'suspended' || current.scope.sectionName !== S))
            return { kind: 'stop' };
        const listed = await this.listSections(server, deadline);
        if (listed.kind !== 'ok')
            return { kind: 'stop' };
        this.cacheFromSections(this.serverCache(server), listed.sections);
        const sMatches = listed.sections.filter(section => section.name === S);
        if (sMatches.length > 1)
            return { kind: 'stop' };
        if (current !== undefined
            && (sMatches.length !== 1 || sMatches[0].id !== current.scope.sectionId))
            return { kind: 'stop' };
        const hMatches = listed.sections.filter(section => section.name === historyName);
        if (current !== undefined && current.scope.historySectionId !== null) {
            if (hMatches.length !== 1 || hMatches[0].id !== current.scope.historySectionId)
                return { kind: 'stop' };
        }
        if (hMatches.length > 1)
            return { kind: 'stop' };
        // Always resolve H through ensureSection: if a create is in flight (even
        // when the server already lists its ID) this joins and waits for its
        // confirmed terminal/readback; it never uses the list-visible ID alone.
        const parentSectionId = current !== undefined
            ? current.scope.sectionId
            : sMatches.length === 1 ? sMatches[0].id : undefined;
        const confirmed = await this.ensureSection(server, historyName, deadline, S, parentSectionId, sessionId);
        if (confirmed.kind !== 'found')
            return { kind: 'stop' };
        const historyId = confirmed.section.id;
        if (current !== undefined && current.scope.historySectionId !== null
            && historyId !== current.scope.historySectionId)
            return { kind: 'stop' };
        if (hMatches.length === 1 && historyId !== hMatches[0].id)
            return { kind: 'stop' };
        if (this.remaining(deadline) <= 0 || this.liveScope(S) !== S
            || this.sectionBlocked(S) || this.sectionStagingBlocked(server, historyName)
            || this.threadBlocked(threadId))
            return { kind: 'stop' };
        const currentAfter = this.livePlacement(sessionId);
        if (currentAfter !== undefined
            && (currentAfter.status === 'suspended' || currentAfter.scope.sectionName !== S
                || (current !== undefined && (currentAfter.revision !== current.revision
                    || currentAfter.target.threadId !== current.target.threadId))))
            return { kind: 'stop' };
        const row = await this.readThreadRow(server, threadId, deadline);
        if (row.kind !== 'found')
            return { kind: 'stop' };
        if (row.row.ephemeral || row.row.statusType === 'active' || row.row.statusType === 'systemError') {
            return { kind: 'stop' };
        }
        if (row.row.sectionId === historyId)
            return { kind: 'already' };
        if (row.row.sectionId !== null)
            return { kind: 'stop' };
        return { kind: 'move', historyId };
    }
    /** Per-session current-request authority captured from the adapter; cleared when the next request has none. */
    sectionAuthorities = new Map();
    opAuthorities = new WeakMap();
    rememberAuthority(sessionId, guard, state) {
        if (guard !== undefined && state !== undefined)
            this.sectionAuthorities.set(sessionId, { guard, state });
        else
            this.sectionAuthorities.delete(sessionId);
    }
    /** Drop only the finished request's own authority; never a successor with the same sessionId. */
    releaseAuthority(sessionId, guard) {
        if (guard === undefined)
            return;
        const current = this.sectionAuthorities.get(sessionId);
        if (current !== undefined && current.guard === guard)
            this.sectionAuthorities.delete(sessionId);
    }
    authorityReason(authority) {
        if (authority === undefined)
            return undefined;
        try {
            const decision = authority.guard.checkValue(authority.state());
            return decision.allowed ? undefined : (decision.reason ?? 'display_disabled');
        }
        catch {
            return 'display_disabled';
        }
    }
    opAuthorityReason(op) {
        return op === undefined ? undefined : this.authorityReason(this.opAuthorities.get(op));
    }
    sessionAuthorityReason(sessionId) {
        return this.authorityReason(this.sectionAuthorities.get(sessionId));
    }
    /** Original operation authority wins; a successor request can still revoke conservatively. */
    effectiveAuthorityReason(sessionId, op) {
        return this.opAuthorityReason(op) ?? this.sessionAuthorityReason(sessionId);
    }
    matchesPersistedBase(current, base) {
        return current !== undefined
            && current.revision === base.revision
            && current.generation === base.generation
            && sameTarget(current.target, base.target)
            && sameScope(current.scope, base.scope);
    }
    hasExactPending(current, ref) {
        if (ref.kind === 'promotion') {
            return current.pendingPromotion !== null && samePendingPromotion(current.pendingPromotion, ref.pending);
        }
        return current.pendingRetirements.some(item => samePendingRetirement(item, ref.item));
    }
    /**
     * Persist the first observed revocation against the exact still-active
     * placement snapshot. This is a placement-only CAS update: it preserves the
     * real binding/target/generation and never overwrites a newer owner.
     */
    async suspendPlacementForRevocation(sessionId, base, reason, options = {}) {
        const current = this.livePlacement(sessionId);
        if (current === undefined || current.status !== 'active' || !this.matchesPersistedBase(current, base)) {
            return 'superseded';
        }
        const next = clone(current);
        next.revision = current.revision + 1;
        next.status = 'suspended';
        next.suspendedReason = reason;
        const at = this.now();
        if (current.pendingPromotion !== null) {
            this.issue(next, reason, at, current.pendingPromotion.threadId, current.pendingPromotion.generation);
        }
        for (const item of current.pendingRetirements) {
            this.issue(next, reason, at, item.threadId, item.retiredGeneration);
        }
        for (const extra of options.extraIssues ?? []) {
            this.issue(next, extra.reason, at, extra.threadId, extra.generation);
        }
        this.issue(next, reason, at);
        next.pendingPromotion = null;
        next.pendingRetirements = [];
        if (options.clearConfirmedCurrent === true)
            next.confirmedCurrent = null;
        let removeExpected;
        if (options.removeJournal === true && options.opToRemove !== undefined) {
            const stored = this.store.getInFlight().find(entry => entry.token === options.opToRemove.token);
            if (stored !== undefined && this.sameJournalOperation(stored, options.opToRemove)) {
                removeExpected = options.opToRemove;
            }
            else if (stored !== undefined) {
                // Never remove a token now owned by a different operation; leave it as
                // a conservative barrier and still persist suspension if possible.
                this.rememberForeignOperation(stored);
            }
        }
        const write = async (withJournal) => await this.store.updatePlacement({
            sessionId,
            expectedPlacement: { revision: current.revision, generation: current.generation },
            placement: next,
            ...withJournal && removeExpected !== undefined ? {
                journal: { removeToken: removeExpected.token, removeExpected },
            } : {},
        });
        const ack = await write(removeExpected !== undefined);
        if (this.ackUpdateMatches(ack, sessionId, next))
            return 'suspended';
        const readAfter = this.livePlacement(sessionId);
        if (readAfter !== undefined && samePlacementState(readAfter, next))
            return 'suspended';
        if (removeExpected !== undefined) {
            this.handleAtomicRemovalFailure(removeExpected.token, removeExpected);
            const again = this.livePlacement(sessionId);
            if (again !== undefined && again.status === 'active' && this.matchesPersistedBase(again, current)) {
                const retryAck = await this.store.updatePlacement({
                    sessionId,
                    expectedPlacement: { revision: current.revision, generation: current.generation },
                    placement: next,
                });
                if (this.ackUpdateMatches(retryAck, sessionId, next)) {
                    await this.discardUnsentToken(removeExpected.token, removeExpected);
                    return 'suspended';
                }
                const retryRead = this.livePlacement(sessionId);
                if (retryRead !== undefined && samePlacementState(retryRead, next)) {
                    await this.discardUnsentToken(removeExpected.token, removeExpected);
                    return 'suspended';
                }
            }
        }
        return 'failed';
    }
    /**
     * Suspend only while the exact persisted pending item still exists. Old
     * promotion/retirement results must not touch a newer generation, target or
     * revision, nor clear another pending item that replaced them.
     */
    async suspendPendingForRevocation(sessionId, base, ref, reason, options = {}) {
        const current = this.livePlacement(sessionId);
        if (current === undefined || current.status !== 'active' || !this.matchesPersistedBase(current, base)
            || !this.hasExactPending(current, ref)) {
            return 'superseded';
        }
        return await this.suspendPlacementForRevocation(sessionId, current, reason, options);
    }
    authorityDenied(sessionId) {
        const authority = this.sectionAuthorities.get(sessionId);
        return authority !== undefined && this.sectionDenied(authority.guard, authority.state);
    }
    sectionDenied(guard, state) {
        if (guard === undefined || state === undefined)
            return false;
        try {
            return !guard.checkValue(state()).allowed;
        }
        catch {
            return true;
        }
    }
    /** Stage a fresh candidate in H when available; unavailable H leaves it unfiled. */
    async stageCandidate(server, sessionId, threadId, scopeName, sectionGuard, sectionState) {
        this.rememberAuthority(sessionId, sectionGuard, sectionState);
        if (this.sectionDenied(sectionGuard, sectionState) || !this.store.isReadable())
            return;
        const status = this.store.getPlacementStatus();
        if (status === 'invalid' || status === 'unknown_version' || status === 'read_failed')
            return;
        const S = this.liveScope(scopeName);
        if (S.length === 0)
            return;
        this.ensureScan();
        const deadline = this.deadline();
        try {
            const ready = await this.stagingTarget(server, sessionId, S, threadId, deadline);
            if (this.sectionDenied(sectionGuard, sectionState) || ready.kind !== 'move')
                return;
            const historyId = ready.historyId;
            const token = this.uniqueToken('stage');
            const op = {
                token, kind: 'move', purpose: 'stage', sessionId, threadId,
                sourceSectionId: null, targetSectionId: historyId, startedAt: this.now(),
            };
            const stageAuthority = this.sectionAuthorities.get(sessionId);
            if (stageAuthority !== undefined)
                this.opAuthorities.set(op, stageAuthority);
            const added = await this.store.updateJournal({ journal: { add: op } });
            if (this.sectionDenied(sectionGuard, sectionState) || !added.ok) {
                await this.discardUnsentToken(token, op);
                return;
            }
            if (!this.journalTokenMatches(op)) {
                await this.discardUnsentToken(token, op);
                return;
            }
            const recheck = await this.stagingTarget(server, sessionId, S, threadId, deadline);
            if (this.sectionDenied(sectionGuard, sectionState) || recheck.kind !== 'move' || recheck.historyId !== historyId) {
                await this.discardUnsentToken(token, op);
                return;
            }
            if (this.sectionDenied(sectionGuard, sectionState) || this.remaining(deadline) <= 0 || this.liveScope(S) !== S
                || this.sectionBlocked(S) || this.sectionStagingBlocked(server, `${S} · 历史`)
                || this.threadBlocked(threadId) || !this.journalTokenMatches(op)) {
                await this.discardUnsentToken(token, op);
                return;
            }
            const sent = await this.sendMoveToken(server, op, deadline);
            if (sent.state === 'denied') {
                await this.discardUnsentToken(token, op);
                return;
            }
            if (sent.state !== 'terminal' || sent.record === undefined)
                return;
            const record = sent.record;
            if (record.readbackSectionId === historyId) {
                await this.cleanupJournalToken(record);
            }
            else if (record.readbackSectionId !== undefined) {
                await this.cleanupJournalToken(record);
            }
        }
        catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            this.logger?.warn(`codex-cli: candidate staging failed: ${detail}`);
        }
    }
    /** Run before a normal turn: bump the create retry epoch and reconcile stored state. */
    async beforeTurn(server, sessionId, scopeName, sectionGuard, sectionState) {
        this.turnEpoch += 1;
        this.rememberAuthority(sessionId, sectionGuard, sectionState);
        if (this.sectionDenied(sectionGuard, sectionState) || !this.store.isReadable())
            return;
        this.ensureScan();
        try {
            await this.reconcileSession(server, sessionId, scopeName, this.deadline(), undefined);
        }
        catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            this.logger?.warn(`codex-cli: placement reconcile before turn stopped: ${detail}`);
        }
    }
    async safeReconcile(server, sessionId, scopeName, deadline, grantClean) {
        try {
            await this.reconcileSession(server, sessionId, scopeName, deadline, grantClean);
        }
        catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            this.logger?.warn(`codex-cli: placement reconcile stopped safely after binding commit: ${detail}`);
        }
    }
    async suspendSession(sessionId, placement, reason, issueReason, binding, nextGeneration, newBinding) {
        const next = clone(placement);
        next.revision = placement.revision + 1;
        next.generation = nextGeneration;
        next.target = { generation: nextGeneration, threadId: binding.threadId, lastTurnId: binding.lastTurnId };
        if (next.confirmedCurrent !== null
            && next.confirmedCurrent.generation === nextGeneration
            && next.confirmedCurrent.threadId === binding.threadId) {
            next.confirmedCurrent = { ...next.confirmedCurrent, lastTurnId: binding.lastTurnId };
        }
        next.status = 'suspended';
        next.suspendedReason = reason;
        const at = this.now();
        if (placement.pendingPromotion !== null) {
            this.issue(next, placement.pendingPromotion.generation < nextGeneration
                ? (reason === 'mutation_interrupted' ? 'promotion_uncertain' : issueReason)
                : issueReason, at, placement.pendingPromotion.threadId, placement.pendingPromotion.generation);
        }
        for (const retirement of placement.pendingRetirements) {
            this.issue(next, issueReason, at, retirement.threadId, retirement.retiredGeneration);
        }
        this.issue(next, issueReason, at);
        next.pendingPromotion = null;
        next.pendingRetirements = [];
        if (newBinding) {
            return await this.store.commitBinding({
                sessionId, binding,
                placement: next,
                expectedPlacement: { revision: placement.revision, generation: placement.generation },
            });
        }
        return await this.store.updatePlacement({
            sessionId,
            expectedPlacement: { revision: placement.revision, generation: placement.generation },
            placement: next,
        });
    }
    async bindingOnlyCommit(sessionId, binding) {
        if (!this.store.isReadable())
            return { ok: false, detail: 'binding store unavailable' };
        const ack = await this.store.commitBinding({ sessionId, binding });
        return this.ackIdentity(ack, sessionId, binding) ? { ok: true } : { ok: false, detail: `binding commit ${ack.ok ? 'ack mismatch' : ack.code}` };
    }
    async resolveScopeForNew(server, S, deadline, sessionId) {
        const s = await this.ensureSection(server, S, deadline, S, undefined, sessionId);
        if (s.kind !== 'found')
            return { kind: 'no_scope', detail: `S ${s.kind}` };
        const historyName = `${S} · 历史`;
        const h = await this.ensureSection(server, historyName, deadline, S, s.section.id, sessionId);
        const issues = [];
        let historySectionId = null;
        if (h.kind === 'found')
            historySectionId = h.section.id;
        else if (h.kind === 'ambiguous')
            issues.push('section_ambiguous');
        else if (h.kind === 'blocked')
            issues.push('section_create_uncertain');
        else
            issues.push('section_unavailable');
        return {
            kind: 'ok',
            scope: {
                sectionName: S, historyName,
                sectionId: s.section.id, historySectionId,
            },
            issues,
        };
    }
    async verifyNewSource(server, binding, scope, deadline) {
        if (this.threadBlocked(binding.threadId))
            return { kind: 'no_source', detail: 'thread barrier on candidate' };
        const read = await this.readThreadRow(server, binding.threadId, deadline);
        if (read.kind !== 'found')
            return { kind: 'no_source', detail: `candidate read ${read.kind}` };
        const row = read.row;
        if (row.ephemeral || row.statusType === 'active' || row.statusType === 'systemError') {
            return { kind: 'no_source', detail: 'candidate status is not stageable' };
        }
        if (!row.ephemeral && scope.historySectionId !== null && row.sectionId === scope.historySectionId) {
            return { kind: 'ok', source: { kind: 'history', sectionId: scope.historySectionId } };
        }
        if (!row.ephemeral && row.sectionId === null) {
            return { kind: 'ok', source: { kind: 'unfiled' } };
        }
        return { kind: 'no_source', detail: `candidate is neither H nor unfiled (${row.sectionId ?? 'null'})` };
    }
    /**
     * Commit the successful turn's binding and placement intent atomically (or
     * binding-only when this is a legacy/unmanaged case), then perform a bounded
     * reconciliation. Failure of presentation reconciliation never turns the
     * delivered answer into a second failed finish.
     */
    async commitTurn(context) {
        const { sessionId, binding, server } = context;
        this.rememberAuthority(sessionId, context.sectionGuard, context.sectionState);
        try {
            this.ensureScan();
            if (!this.store.isReadable())
                return { ok: false, detail: 'binding store unavailable' };
            const status = this.store.getPlacementStatus();
            if (status === 'invalid' || status === 'unknown_version' || status === 'read_failed') {
                return await this.bindingOnlyCommit(sessionId, binding);
            }
            const S = this.liveScope(context.scopeName);
            const current = this.livePlacement(sessionId);
            const existingBinding = this.store.getBindings()[sessionId];
            const deadline = this.deadline();
            const revokedReason = () => {
                if (context.sectionGuard === undefined || context.sectionState === undefined)
                    return undefined;
                const decision = context.sectionGuard.checkValue(context.sectionState());
                return decision.allowed ? undefined : decision.reason;
            };
            const compensatePlacementOnly = async (reason, expectedRevision, expectedGeneration) => {
                try {
                    const fresh = this.livePlacement(sessionId);
                    if (fresh === undefined || fresh.revision !== expectedRevision || fresh.generation !== expectedGeneration
                        || fresh.target.threadId !== binding.threadId || fresh.target.lastTurnId !== binding.lastTurnId) {
                        this.logger?.warn('codex-cli: revoked-scope compensation skipped because a newer binding/placement state exists');
                        return;
                    }
                    const ack = await this.suspendSession(sessionId, fresh, reason, reason, binding, fresh.generation, false);
                    if (ack.ok !== true)
                        this.logger?.warn(`codex-cli: revoked-scope compensation did not persist (${ack.code})`);
                }
                catch (error) {
                    this.logger?.warn(`codex-cli: revoked-scope compensation failed: ${error instanceof Error ? error.message : String(error)}`);
                }
            };
            // Step 20 entry authority: once revoked by an in-turn scope change, this
            // request may only update/suspend real managed work, never expand or take over.
            if (context.sectionGuard !== undefined && context.sectionState !== undefined) {
                const decision = context.sectionGuard.checkValue(context.sectionState());
                if (!decision.allowed) {
                    if (current === undefined)
                        return await this.bindingOnlyCommit(sessionId, binding);
                    const sameThread = current.target.threadId === binding.threadId;
                    const generation = sameThread ? current.generation : current.generation + 1;
                    const suspended = await this.suspendSession(sessionId, current, decision.reason, decision.reason, binding, generation, true);
                    return this.ackCommitMatches(suspended, sessionId, binding, current.revision + 1, generation)
                        ? { ok: true }
                        : { ok: false, detail: `revoked scope suspension ${suspended.ok ? 'ack mismatch' : suspended.code}` };
                }
            }
            if (current !== undefined) {
                const expected = { revision: current.revision, generation: current.generation };
                if (current.target.threadId === binding.threadId) {
                    const next = clone(current);
                    next.revision = current.revision + 1;
                    next.target = { ...current.target, lastTurnId: binding.lastTurnId };
                    if (S === '' || S !== current.scope.sectionName) {
                        const reason = S === '' ? 'display_disabled' : 'scope_changed';
                        const issueReason = S === '' ? 'display_disabled' : 'scope_changed';
                        const suspended = await this.suspendSession(sessionId, current, reason, issueReason, binding, current.generation, true);
                        return this.ackCommitMatches(suspended, sessionId, binding, current.revision + 1, current.generation)
                            ? { ok: true }
                            : { ok: false, detail: `append suspension ${suspended.ok ? 'ack mismatch' : suspended.code}` };
                    }
                    if (next.confirmedCurrent !== null && next.confirmedCurrent.threadId === binding.threadId) {
                        next.confirmedCurrent = { ...next.confirmedCurrent, lastTurnId: binding.lastTurnId };
                    }
                    const ack = await this.store.commitBinding({ sessionId, binding, placement: next, expectedPlacement: expected });
                    if (!this.ackCommitMatches(ack, sessionId, binding, next.revision, next.generation)) {
                        return { ok: false, detail: `append commit ${ack.ok ? 'ack mismatch' : ack.code}` };
                    }
                    const appendRevoked = revokedReason();
                    if (appendRevoked !== undefined) {
                        await compensatePlacementOnly(appendRevoked, next.revision, next.generation);
                        return { ok: true };
                    }
                    if (current.status === 'active' && current.pendingPromotion === null
                        && current.confirmedCurrent !== null
                        && current.confirmedCurrent.threadId === binding.threadId) {
                        this.coordinator.recordClean(this.coordinator.serverGeneration(server), sessionId, current.generation, binding.threadId, binding.lastTurnId);
                    }
                    await this.safeReconcile(server, sessionId, context.scopeName, deadline, undefined);
                    return { ok: true };
                }
                if (current.status === 'suspended') {
                    const reason = S === ''
                        ? 'display_disabled'
                        : S !== current.scope.sectionName
                            ? 'scope_changed'
                            : current.suspendedReason ?? 'mutation_interrupted';
                    const issueReason = reason === 'display_disabled'
                        ? 'display_disabled'
                        : reason === 'scope_changed' ? 'scope_changed' : 'mutation_interrupted';
                    const suspended = await this.suspendSession(sessionId, current, reason, issueReason, binding, current.generation + 1, true);
                    return this.ackCommitMatches(suspended, sessionId, binding, current.revision + 1, current.generation + 1)
                        ? { ok: true }
                        : { ok: false, detail: `suspended generation commit ${suspended.ok ? 'ack mismatch' : suspended.code}` };
                }
                if (S === '' || S !== current.scope.sectionName) {
                    const reason = S === '' ? 'display_disabled' : 'scope_changed';
                    const issueReason = S === '' ? 'display_disabled' : 'scope_changed';
                    const suspended = await this.suspendSession(sessionId, current, reason, issueReason, binding, current.generation + 1, true);
                    return this.ackCommitMatches(suspended, sessionId, binding, current.revision + 1, current.generation + 1)
                        ? { ok: true }
                        : { ok: false, detail: `scope suspension ${suspended.ok ? 'ack mismatch' : suspended.code}` };
                }
                let nextScope = clone(current.scope);
                if (nextScope.historySectionId === null) {
                    const hName = `${S} · 历史`;
                    const h = await this.ensureSection(server, hName, deadline, S, nextScope.sectionId, sessionId);
                    if (h.kind === 'found')
                        nextScope = { ...nextScope, historySectionId: h.section.id };
                }
                const source = await this.verifyNewSource(server, binding, nextScope, deadline);
                if (source.kind !== 'ok') {
                    const suspended = await this.suspendSession(sessionId, current, 'mutation_interrupted', 'mutation_interrupted', binding, current.generation + 1, true);
                    return this.ackCommitMatches(suspended, sessionId, binding, current.revision + 1, current.generation + 1)
                        ? { ok: true }
                        : { ok: false, detail: `uncertain source suspension ${suspended.ok ? 'ack mismatch' : suspended.code}` };
                }
                {
                    const sourceRevoked = revokedReason();
                    if (sourceRevoked !== undefined) {
                        const suspended = await this.suspendSession(sessionId, current, sourceRevoked, sourceRevoked, binding, current.generation + 1, true);
                        return this.ackCommitMatches(suspended, sessionId, binding, current.revision + 1, current.generation + 1)
                            ? { ok: true }
                            : { ok: false, detail: `revoked replacement suspension ${suspended.ok ? 'ack mismatch' : suspended.code}` };
                    }
                }
                const generation = current.generation + 1;
                const next = clone(current);
                next.generation = generation;
                next.revision = current.revision + 1;
                next.status = 'active';
                delete next.suspendedReason;
                next.scope = nextScope;
                next.target = { generation, threadId: binding.threadId, lastTurnId: binding.lastTurnId };
                next.pendingPromotion = {
                    generation, threadId: binding.threadId, sectionId: nextScope.sectionId, source: source.source,
                };
                const at = this.now();
                if (current.pendingPromotion !== null) {
                    this.issue(next, 'promotion_superseded', at, current.pendingPromotion.threadId, current.pendingPromotion.generation);
                }
                const old = current.confirmedCurrent;
                if (old !== null && old.threadId !== binding.threadId
                    && !next.pendingRetirements.some(item => item.threadId === old.threadId)) {
                    if (nextScope.historySectionId === null) {
                        this.issue(next, 'section_unavailable', at, old.threadId, old.generation);
                    }
                    else if (!this.coordinator.isClean(this.coordinator.serverGeneration(server), sessionId, old.generation, old.threadId, old.lastTurnId) || this.coordinator.isAttemptDirty(sessionId, old.threadId)) {
                        this.issue(next, 'clean_evidence_missing', at, old.threadId, old.generation);
                    }
                    else {
                        next.pendingRetirements.push({
                            threadId: old.threadId, retiredGeneration: old.generation,
                            expectedTurnId: old.lastTurnId, expectedStatus: 'completed',
                            sectionId: nextScope.sectionId, historySectionId: nextScope.historySectionId,
                        });
                    }
                }
                const ack = await this.store.commitBinding({ sessionId, binding, placement: next, expectedPlacement: expected });
                if (!this.ackCommitMatches(ack, sessionId, binding, next.revision, next.generation)) {
                    return { ok: false, detail: `replacement T1 ${ack.ok ? 'ack mismatch' : ack.code}` };
                }
                const replacementRevoked = revokedReason();
                if (replacementRevoked !== undefined) {
                    await compensatePlacementOnly(replacementRevoked, next.revision, next.generation);
                    return { ok: true };
                }
                const grant = {
                    threadId: binding.threadId, lastTurnId: binding.lastTurnId, generation,
                    serverGeneration: this.coordinator.serverGeneration(server),
                };
                await this.safeReconcile(server, sessionId, context.scopeName, deadline, grant);
                return { ok: true };
            }
            if (existingBinding?.threadId === binding.threadId) {
                return await this.bindingOnlyCommit(sessionId, binding);
            }
            if (S === '')
                return await this.bindingOnlyCommit(sessionId, binding);
            if (this.threadBlocked(binding.threadId))
                return await this.bindingOnlyCommit(sessionId, binding);
            const resolved = await this.resolveScopeForNew(server, S, deadline, sessionId);
            if (resolved.kind !== 'ok')
                return await this.bindingOnlyCommit(sessionId, binding);
            const source = await this.verifyNewSource(server, binding, resolved.scope, deadline);
            if (context.sectionGuard !== undefined && context.sectionState !== undefined && !context.sectionGuard.checkValue(context.sectionState()).allowed)
                return await this.bindingOnlyCommit(sessionId, binding);
            if (source.kind !== 'ok')
                return await this.bindingOnlyCommit(sessionId, binding);
            const next = {
                generation: 1, revision: 1, status: 'active', scope: resolved.scope,
                target: { generation: 1, threadId: binding.threadId, lastTurnId: binding.lastTurnId },
                confirmedCurrent: null,
                pendingPromotion: {
                    generation: 1, threadId: binding.threadId,
                    sectionId: resolved.scope.sectionId, source: source.source,
                },
                pendingRetirements: [], unresolved: [],
            };
            const at = this.now();
            for (const reason of resolved.issues)
                this.issue(next, reason, at);
            const ack = await this.store.commitBinding({
                sessionId, binding, placement: next, expectedPlacement: null,
            });
            if (!this.ackCommitMatches(ack, sessionId, binding, 1, 1)) {
                return { ok: false, detail: `first T1 ${ack.ok ? 'ack mismatch' : ack.code}` };
            }
            if (context.sectionGuard !== undefined && context.sectionState !== undefined) {
                const afterAck = context.sectionGuard.checkValue(context.sectionState());
                if (!afterAck.allowed) {
                    // Real binding/placement commit is durable and must stay successful; placement-only
                    // conditional compensation avoids overwriting any newer binding committed meanwhile.
                    await compensatePlacementOnly(afterAck.reason, 1, 1);
                    return { ok: true };
                }
            }
            const grant = {
                threadId: binding.threadId, lastTurnId: binding.lastTurnId, generation: 1,
                serverGeneration: this.coordinator.serverGeneration(server),
            };
            await this.safeReconcile(server, sessionId, context.scopeName, deadline, grant);
            return { ok: true };
        }
        catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            this.logger?.warn(`codex-cli: placement commit stopped safely: ${detail}`);
            return { ok: false, detail };
        }
    }
    addIssueToStore(sessionId, reason, deadline) {
        void deadline;
        return (async () => {
            const current = this.livePlacement(sessionId);
            if (current === undefined)
                return false;
            if (current.unresolved.some(issue => issue.reason === reason))
                return true;
            const next = clone(current);
            next.revision = current.revision + 1;
            this.issue(next, reason);
            const ack = await this.store.updatePlacement({
                sessionId,
                expectedPlacement: { revision: current.revision, generation: current.generation },
                placement: next,
            });
            return this.ackUpdateMatches(ack, sessionId, next);
        })();
    }
    async removePromotionToUnresolved(sessionId, reason, expectedOp) {
        const current = this.livePlacement(sessionId);
        if (current === undefined || current.pendingPromotion === null)
            return true;
        const next = clone(current);
        next.revision = current.revision + 1;
        const pending = current.pendingPromotion;
        this.issue(next, reason, this.now(), pending.threadId, pending.generation);
        next.pendingPromotion = null;
        const ack = await this.store.updatePlacement({
            sessionId,
            expectedPlacement: { revision: current.revision, generation: current.generation },
            placement: next,
            ...expectedOp === undefined ? {} : {
                journal: { removeToken: expectedOp.token, removeExpected: expectedOp },
            },
        });
        if (!this.ackUpdateMatches(ack, sessionId, next)) {
            if (expectedOp !== undefined)
                this.handleAtomicRemovalFailure(expectedOp.token, expectedOp);
            return false;
        }
        if (expectedOp !== undefined)
            this.runtimeTokens.delete(expectedOp.token);
        return true;
    }
    verifiedPromoteRecord(sessionId, pending) {
        for (const record of this.runtimeTokens.values()) {
            const op = record.op;
            if (op.kind !== 'move' || op.purpose !== 'promote')
                continue;
            if (op.sessionId !== sessionId || op.generation !== pending.generation
                || op.threadId !== pending.threadId || op.targetSectionId !== pending.sectionId)
                continue;
            if (record.readbackSectionId === pending.sectionId)
                return record;
        }
        return undefined;
    }
    verifiedRetireRecord(sessionId, item, targetGeneration, historySectionId) {
        for (const record of this.runtimeTokens.values()) {
            const op = record.op;
            if (op.kind !== 'move' || op.purpose !== 'retire')
                continue;
            if (op.sessionId !== sessionId || op.generation !== targetGeneration
                || op.threadId !== item.threadId || op.targetSectionId !== historySectionId)
                continue;
            if (record.readbackSectionId === historySectionId)
                return record;
        }
        return undefined;
    }
    async pendingPromotionRecord(record, server, sessionId, deadline) {
        const op = record.op;
        if (op.kind !== 'move' || op.purpose !== 'promote' || op.sessionId !== sessionId)
            return;
        const current = this.livePlacement(sessionId);
        const tokenPresent = this.store.getInFlight().some(entry => entry.token === record.token);
        if (!tokenPresent) {
            this.runtimeTokens.delete(record.token);
            return;
        }
        const matchesPending = current !== undefined && current.pendingPromotion !== null
            && current.pendingPromotion.generation === op.generation
            && current.pendingPromotion.threadId === op.threadId;
        if (!matchesPending) {
            if (!this.terminalReady(record))
                return;
            if (record.readbackSectionId === undefined) {
                const row = await this.readbackMove(server, record, deadline);
                if (row === undefined)
                    return;
                record.readbackSectionId = row.sectionId;
            }
            // The pending promotion was superseded or already confirmed. Once this
            // old RPC has a terminal and confirmed readback, only its stale journal
            // token is cleaned; the current pending/session state is never touched.
            await this.cleanupJournalToken(record);
            return;
        }
        const pending = current.pendingPromotion;
        const matchedCurrent = current;
        const revokeReason = this.effectiveAuthorityReason(sessionId, record.op);
        if (revokeReason !== undefined) {
            if (this.terminalReady(record) && record.readbackSectionId === undefined) {
                const row = await this.readbackMove(server, record, deadline);
                if (row !== undefined)
                    record.readbackSectionId = row.sectionId;
            }
            const tokenRemovable = this.terminalReady(record) && record.readbackSectionId !== undefined;
            const extraIssues = record.readbackSectionId !== undefined
                && record.readbackSectionId !== op.targetSectionId
                ? [{ threadId: pending.threadId, generation: pending.generation, reason: 'promotion_uncertain' }]
                : [];
            const outcome = await this.suspendPendingForRevocation(sessionId, matchedCurrent, { kind: 'promotion', pending }, revokeReason, {
                opToRemove: record.op,
                removeJournal: tokenRemovable,
                extraIssues,
            });
            if (outcome === 'suspended') {
                if (tokenRemovable)
                    this.runtimeTokens.delete(record.token);
            }
            else if (outcome === 'superseded') {
                if (tokenRemovable)
                    await this.cleanupJournalToken(record);
            }
            else {
                this.logger?.warn('codex-cli: revoked promotion late resolution did not persist suspension');
            }
            return;
        }
        if (this.terminalReady(record) && record.readbackSectionId === undefined) {
            const row = await this.readbackMove(server, record, deadline);
            if (row !== undefined)
                record.readbackSectionId = row.sectionId;
        }
        const postReason = this.effectiveAuthorityReason(sessionId, record.op);
        if (postReason !== undefined) {
            const tokenRemovable = this.terminalReady(record) && record.readbackSectionId !== undefined;
            const extraIssues = record.readbackSectionId !== undefined
                && record.readbackSectionId !== op.targetSectionId
                ? [{ threadId: pending.threadId, generation: pending.generation, reason: 'promotion_uncertain' }]
                : [];
            const outcome = await this.suspendPendingForRevocation(sessionId, matchedCurrent, { kind: 'promotion', pending }, postReason, {
                opToRemove: record.op,
                removeJournal: tokenRemovable,
                extraIssues,
            });
            if (outcome === 'suspended') {
                if (tokenRemovable)
                    this.runtimeTokens.delete(record.token);
            }
            else if (outcome === 'superseded') {
                if (tokenRemovable)
                    await this.cleanupJournalToken(record);
            }
            else {
                this.logger?.warn('codex-cli: revoked promotion late readback did not persist suspension');
            }
            return;
        }
        if (record.readbackSectionId === op.targetSectionId)
            return;
        if (record.readbackSectionId !== undefined) {
            const next = clone(matchedCurrent);
            next.revision = matchedCurrent.revision + 1;
            this.issue(next, 'promotion_uncertain', this.now(), pending.threadId, pending.generation);
            next.pendingPromotion = null;
            const ack = await this.store.updatePlacement({
                sessionId,
                expectedPlacement: { revision: matchedCurrent.revision, generation: matchedCurrent.generation },
                placement: next,
                journal: { removeToken: record.token, removeExpected: record.op },
            });
            if (this.ackUpdateMatches(ack, sessionId, next)) {
                this.runtimeTokens.delete(record.token);
                const writeReason = this.effectiveAuthorityReason(sessionId, record.op);
                if (writeReason !== undefined) {
                    const outcome = await this.suspendPlacementForRevocation(sessionId, next, writeReason, {
                        extraIssues: [{ threadId: pending.threadId, generation: pending.generation, reason: writeReason }],
                    });
                    if (outcome === 'failed')
                        this.logger?.warn('codex-cli: revoked promotion-failed compensation did not persist');
                }
            }
            else if (this.handleAtomicRemovalFailure(record.token, record.op, record) === 'same') {
                this.abandonRecord(record);
            }
        }
    }
    async pendingRetireRecord(record, server, sessionId, deadline) {
        const op = record.op;
        if (op.kind !== 'move' || op.purpose !== 'retire' || op.sessionId !== sessionId)
            return;
        if (!this.store.getInFlight().some(entry => entry.token === record.token)) {
            this.runtimeTokens.delete(record.token);
            return;
        }
        const matchedInitial = this.retainedRetirementForOp(this.livePlacement(sessionId), op);
        if (matchedInitial === undefined) {
            if (!this.terminalReady(record))
                return;
            if (record.readbackSectionId === undefined) {
                const row = await this.readbackMove(server, record, deadline);
                if (row === undefined)
                    return;
                record.readbackSectionId = row.sectionId;
            }
            await this.cleanupJournalToken(record);
            return;
        }
        const initialCurrent = this.livePlacement(sessionId);
        const initialItem = matchedInitial.item;
        const initialReason = this.effectiveAuthorityReason(sessionId, record.op);
        if (initialReason !== undefined) {
            if (this.terminalReady(record) && record.readbackSectionId === undefined && this.remaining(deadline) > 0) {
                const row = await this.readbackMove(server, record, deadline);
                if (row !== undefined)
                    record.readbackSectionId = row.sectionId;
            }
            const tokenRemovable = this.terminalReady(record) && record.readbackSectionId !== undefined;
            const extraIssues = record.readbackSectionId !== undefined
                && record.readbackSectionId !== op.targetSectionId
                ? [{ threadId: initialItem.threadId, generation: initialItem.retiredGeneration, reason: 'retirement_uncertain' }]
                : [];
            const outcome = await this.suspendPendingForRevocation(sessionId, initialCurrent, { kind: 'retirement', item: initialItem }, initialReason, {
                opToRemove: record.op,
                removeJournal: tokenRemovable,
                extraIssues,
            });
            if (outcome === 'suspended') {
                if (tokenRemovable)
                    this.runtimeTokens.delete(record.token);
            }
            else if (outcome === 'superseded') {
                if (tokenRemovable)
                    await this.cleanupJournalToken(record);
            }
            else {
                this.logger?.warn('codex-cli: revoked retirement late resolution did not persist suspension');
            }
            return;
        }
        if (!this.terminalReady(record))
            return;
        if (this.remaining(deadline) <= 0)
            return;
        if (record.readbackSectionId === undefined) {
            const row = await this.readbackMove(server, record, deadline);
            if (row === undefined)
                return;
            record.readbackSectionId = row.sectionId;
        }
        const current = this.livePlacement(sessionId);
        const matched = this.retainedRetirementForOp(current, op);
        if (current === undefined || matched === undefined) {
            await this.cleanupJournalToken(record);
            return;
        }
        const postReason = this.effectiveAuthorityReason(sessionId, record.op);
        if (postReason !== undefined) {
            const item = matched.item;
            const extraIssues = record.readbackSectionId !== op.targetSectionId
                ? [{ threadId: item.threadId, generation: item.retiredGeneration, reason: 'retirement_uncertain' }]
                : [];
            const outcome = await this.suspendPendingForRevocation(sessionId, current, { kind: 'retirement', item }, postReason, {
                opToRemove: record.op,
                removeJournal: this.terminalReady(record) && record.readbackSectionId !== undefined,
                extraIssues,
            });
            if (outcome === 'suspended') {
                if (this.terminalReady(record) && record.readbackSectionId !== undefined)
                    this.runtimeTokens.delete(record.token);
            }
            else if (outcome === 'superseded') {
                if (this.terminalReady(record) && record.readbackSectionId !== undefined)
                    await this.cleanupJournalToken(record);
            }
            else {
                this.logger?.warn('codex-cli: revoked retirement late readback did not persist suspension');
            }
            return;
        }
        const next = clone(current);
        next.revision = current.revision + 1;
        const item = next.pendingRetirements.splice(matched.index, 1)[0];
        if (record.readbackSectionId !== op.targetSectionId) {
            this.issue(next, 'retirement_uncertain', this.now(), item.threadId, item.retiredGeneration);
        }
        const ack = await this.store.updatePlacement({
            sessionId,
            expectedPlacement: { revision: current.revision, generation: current.generation },
            placement: next,
            journal: { removeToken: record.token, removeExpected: record.op },
        });
        if (this.ackUpdateMatches(ack, sessionId, next)) {
            this.runtimeTokens.delete(record.token);
            const writeReason = this.effectiveAuthorityReason(sessionId, record.op);
            if (writeReason !== undefined) {
                const outcome = await this.suspendPlacementForRevocation(sessionId, next, writeReason, {
                    extraIssues: [{ threadId: item.threadId, generation: item.retiredGeneration, reason: writeReason }],
                });
                if (outcome === 'failed')
                    this.logger?.warn('codex-cli: revoked retirement removal compensation did not persist');
            }
            return;
        }
        const stored = this.store.getInFlight().find(entry => entry.token === record.token);
        if (stored === undefined) {
            // Do not lose the evidence barrier if the token vanished without the
            // atomic pending removal (or if an ack fault hid a still-retained item).
            const fresh = this.livePlacement(sessionId);
            if (this.retainedRetirementForOp(fresh, op) !== undefined) {
                this.runtimeTokens.delete(record.token);
                this.abandonedTokens.set(record.token, record.op);
                return;
            }
            this.runtimeTokens.delete(record.token);
            return;
        }
        if (!this.sameJournalOperation(stored, record.op)) {
            this.runtimeTokens.delete(record.token);
            this.abandonedTokens.set(record.token, record.op);
            this.rememberForeignOperation(stored);
            return;
        }
        this.abandonRecord(record);
    }
    /**
     * Full identity match for a retained pending retirement, independent of the
     * current generation. Old-generation retire evidence must resolve its own
     * pending item and never the pending item of another (e.g. B) thread.
     */
    retainedRetirementForOp(current, op) {
        if (current === undefined || op.purpose !== 'retire' || op.sessionId === undefined)
            return undefined;
        const matches = [];
        current.pendingRetirements.forEach((item, index) => {
            if (item.threadId === op.threadId
                && item.sectionId === op.sourceSectionId
                && item.historySectionId === op.targetSectionId
                && op.generation !== undefined
                && item.retiredGeneration < op.generation) {
                matches.push({ index, item });
            }
        });
        return matches.length === 1 ? matches[0] : undefined;
    }
    async resolveRuntimeTokens(server, sessionId, scopeName, deadline) {
        const S = scopeName.trim();
        const hName = S.length === 0 ? '' : `${S} · 历史`;
        for (const record of [...this.runtimeTokens.values()]) {
            const op = record.op;
            if (op.kind === 'create') {
                // A live single-flight creator exclusively owns terminal readback and
                // cleanup of its create token; recovery paths must not steal it.
                if (record.creatorActive === true)
                    continue;
                if (S.length === 0 || (op.sectionName !== S && op.sectionName !== hName))
                    continue;
                if (!this.terminalReady(record))
                    continue;
                if (this.remaining(deadline) <= 0)
                    return;
                const readback = await this.readbackCreate(server, record, deadline);
                if (readback === undefined)
                    continue;
                const cache = this.serverCache(server);
                this.cacheFromSections(cache, readback);
                const matchesAfter = readback.filter(section => section.name === op.sectionName);
                if (matchesAfter.length === 1)
                    cache.sectionsByName.set(op.sectionName, matchesAfter[0]);
                else if (matchesAfter.length > 1)
                    cache.sectionsByName.set(op.sectionName, 'ambiguous');
                else
                    cache.failedCreateEpoch.set(op.sectionName, { epoch: this.turnEpoch, kind: 'unavailable' });
                if (op.sectionName === S) {
                    // cacheFromSections already updated the exact-name entry; keep this
                    // branch explicit for readability.
                }
                await this.cleanupJournalToken(record);
            }
            else if (op.sessionId === sessionId) {
                if (op.purpose === 'promote') {
                    await this.pendingPromotionRecord(record, server, sessionId, deadline);
                }
                else if (op.purpose === 'retire') {
                    await this.pendingRetireRecord(record, server, sessionId, deadline);
                }
                else {
                    if (!this.terminalReady(record))
                        continue;
                    if (this.remaining(deadline) <= 0)
                        return;
                    const readback = await this.readbackMove(server, record, deadline);
                    if (readback === undefined)
                        continue;
                    record.readbackSectionId = readback.sectionId;
                    await this.cleanupJournalToken(record);
                }
            }
        }
    }
    async isolateAbandonedForSession(server, sessionId, deadline) {
        void server;
        void deadline;
        for (const [token, op] of this.abandonedTokens) {
            if (op.kind !== 'move')
                continue;
            const key = `${token}:${sessionId}`;
            if (this.isolatedAbandoned.has(key))
                continue;
            if (op.sessionId !== undefined && op.sessionId !== sessionId)
                continue;
            const current = this.livePlacement(sessionId);
            if (current === undefined) {
                this.isolatedAbandoned.add(key);
                continue;
            }
            const touches = current.target.threadId === op.threadId
                || current.pendingPromotion?.threadId === op.threadId
                || current.pendingRetirements.some(item => item.threadId === op.threadId);
            if (!touches) {
                this.isolatedAbandoned.add(key);
                continue;
            }
            const next = clone(current);
            next.revision = current.revision + 1;
            next.status = 'suspended';
            next.suspendedReason = 'mutation_interrupted';
            const at = this.now();
            if (current.pendingPromotion !== null) {
                this.issue(next, 'mutation_interrupted', at, current.pendingPromotion.threadId, current.pendingPromotion.generation);
            }
            for (const retirement of current.pendingRetirements) {
                this.issue(next, 'mutation_interrupted', at, retirement.threadId, retirement.retiredGeneration);
            }
            this.issue(next, 'mutation_interrupted', at);
            next.pendingPromotion = null;
            next.pendingRetirements = [];
            const ack = await this.store.updatePlacement({
                sessionId,
                expectedPlacement: { revision: current.revision, generation: current.generation },
                placement: next,
            });
            if (!this.ackUpdateMatches(ack, sessionId, next))
                return false;
            this.isolatedAbandoned.add(key);
        }
        return true;
    }
    async suspendForConfig(sessionId, current, reason, issueReason) {
        const next = clone(current);
        next.revision = current.revision + 1;
        next.status = 'suspended';
        next.suspendedReason = reason;
        const at = this.now();
        if (current.pendingPromotion !== null) {
            this.issue(next, issueReason, at, current.pendingPromotion.threadId, current.pendingPromotion.generation);
        }
        for (const retirement of current.pendingRetirements) {
            this.issue(next, issueReason, at, retirement.threadId, retirement.retiredGeneration);
        }
        this.issue(next, issueReason, at);
        next.pendingPromotion = null;
        next.pendingRetirements = [];
        const ack = await this.store.updatePlacement({
            sessionId,
            expectedPlacement: { revision: current.revision, generation: current.generation },
            placement: next,
        });
        return this.ackUpdateMatches(ack, sessionId, next);
    }
    /**
     * Recovery/clean evidence is independent of whether B can currently be
     * promoted or H is reachable: every old pending retirement lacking this
     * process's clean key becomes unresolved before any display action.
     */
    async pruneUncleanRetirements(server, sessionId) {
        const current = this.livePlacement(sessionId);
        if (current === undefined || current.pendingRetirements.length === 0)
            return true;
        const serverGen = this.coordinator.serverGeneration(server);
        const removed = [];
        const kept = [];
        for (const item of current.pendingRetirements) {
            const clean = this.coordinator.isClean(serverGen, sessionId, item.retiredGeneration, item.threadId, item.expectedTurnId);
            if (clean && !this.coordinator.isAttemptDirty(sessionId, item.threadId))
                kept.push(item);
            else
                removed.push(item);
        }
        if (removed.length === 0)
            return true;
        const next = clone(current);
        next.revision = current.revision + 1;
        next.pendingRetirements = kept;
        for (const item of removed) {
            this.issue(next, 'clean_evidence_missing', this.now(), item.threadId, item.retiredGeneration);
        }
        const ack = await this.store.updatePlacement({
            sessionId,
            expectedPlacement: { revision: current.revision, generation: current.generation },
            placement: next,
        });
        return this.ackUpdateMatches(ack, sessionId, next);
    }
    async reconcileSession(server, sessionId, scopeName, deadline, grantClean) {
        if (!this.store.isReadable())
            return;
        if (!await this.isolateAbandonedForSession(server, sessionId, deadline))
            return;
        await this.resolveRuntimeTokens(server, sessionId, scopeName, deadline);
        let current = this.livePlacement(sessionId);
        if (current !== undefined && current.status === 'active') {
            const revoked = this.sessionAuthorityReason(sessionId);
            if (revoked !== undefined) {
                const outcome = await this.suspendPlacementForRevocation(sessionId, current, revoked);
                if (outcome === 'failed')
                    this.logger?.warn('codex-cli: revoked placement suspension did not persist');
                return;
            }
        }
        if (!await this.pruneUncleanRetirements(server, sessionId))
            return;
        current = this.livePlacement(sessionId);
        if (current === undefined)
            return;
        if (current.status === 'suspended')
            return;
        const S = this.liveScope(scopeName);
        if (S === '') {
            await this.suspendForConfig(sessionId, current, 'display_disabled', 'display_disabled');
            return;
        }
        if (S !== current.scope.sectionName) {
            await this.suspendForConfig(sessionId, current, 'scope_changed', 'scope_changed');
            return;
        }
        const needsScopeCheck = current.pendingPromotion !== null || current.pendingRetirements.length > 0;
        let scopeSections;
        if (needsScopeCheck) {
            if (this.remaining(deadline) <= 0)
                return;
            const listed = await this.listSections(server, deadline);
            if (listed.kind !== 'ok') {
                await this.addIssueToStore(sessionId, 'section_unavailable', deadline);
                return;
            }
            this.cacheFromSections(this.serverCache(server), listed.sections);
            const sMatches = listed.sections.filter(section => section.name === current.scope.sectionName);
            const sById = sMatches.find(section => section.id === current.scope.sectionId);
            if (sMatches.length !== 1 || sById === undefined) {
                await this.suspendForConfig(sessionId, current, 'scope_changed', 'scope_changed');
                return;
            }
            scopeSections = listed.sections;
        }
        if (current.pendingPromotion !== null) {
            const confirmed = await this.promotePending(server, sessionId, deadline, grantClean, scopeSections);
            if (!confirmed)
                return;
            current = this.livePlacement(sessionId);
            if (current === undefined || current.status !== 'active' || current.pendingPromotion !== null)
                return;
        }
        if (current.pendingPromotion === null && current.pendingRetirements.length > 0) {
            if (current.confirmedCurrent === null || !sameTarget(current.confirmedCurrent, current.target)
                || current.confirmedCurrent.generation !== current.generation
                || current.confirmedCurrent.sectionId !== current.scope.sectionId) {
                return;
            }
            await this.retirePending(server, sessionId, deadline, scopeSections);
        }
    }
    async discardUnsentToken(token, op) {
        const initial = this.store.getInFlight().find(entry => entry.token === token);
        if (initial === undefined) {
            this.runtimeTokens.delete(token);
            return;
        }
        if (!this.sameJournalOperation(initial, op)) {
            // Never remove an unknown/conflicting persisted operation. Preserve its
            // actual operation as a conservative resource barrier instead.
            this.runtimeTokens.delete(token);
            this.rememberForeignOperation(initial);
            return;
        }
        const cleaned = await this.store.updateJournal({
            journal: { removeToken: token, removeExpected: op },
        });
        if (cleaned.ok) {
            this.runtimeTokens.delete(token);
            return;
        }
        const fresh = this.store.getInFlight().find(entry => entry.token === token);
        if (fresh === undefined) {
            this.runtimeTokens.delete(token);
            return;
        }
        if (!this.sameJournalOperation(fresh, op)) {
            this.runtimeTokens.delete(token);
            this.rememberForeignOperation(fresh);
            return;
        }
        this.abandonedTokens.set(token, op);
    }
    /**
     * After a failed atomic placement+journal transaction, inspect the
     * authoritative token slot. A different operation now owning the same token
     * must be preserved and isolated; it is never deleted or overwritten.
     */
    handleAtomicRemovalFailure(token, expectedOp, record) {
        const stored = this.store.getInFlight().find(entry => entry.token === token);
        if (stored === undefined) {
            if (record !== undefined)
                this.runtimeTokens.delete(record.token);
            else
                this.runtimeTokens.delete(token);
            return 'absent';
        }
        if (this.sameJournalOperation(stored, expectedOp))
            return 'same';
        if (record !== undefined)
            this.runtimeTokens.delete(record.token);
        else
            this.runtimeTokens.delete(token);
        this.abandonedTokens.set(expectedOp.token, expectedOp);
        this.rememberForeignOperation(stored);
        return 'foreign';
    }
    async promoteRecheckBeforeSend(server, sessionId, expected, pending, deadline) {
        if (this.remaining(deadline) <= 0)
            return { ok: false, action: 'transient' };
        const live = this.liveScope(expected.scope.sectionName);
        if (live === '')
            return { ok: false, action: 'scope' };
        if (live !== expected.scope.sectionName)
            return { ok: false, action: 'scope' };
        if (this.sectionBlocked(expected.scope.sectionName))
            return { ok: false, action: 'transient' };
        if (pending.source.kind === 'history' && this.sectionBlocked(expected.scope.historyName)) {
            return { ok: false, action: 'transient' };
        }
        if (this.threadBlocked(pending.threadId))
            return { ok: false, action: 'transient' };
        const current = this.livePlacement(sessionId);
        if (current === undefined || current.status !== 'active'
            || current.pendingPromotion === null
            || current.pendingPromotion.generation !== pending.generation
            || current.pendingPromotion.threadId !== pending.threadId
            || !sameTarget(current.target, expected.target)
            || current.revision !== expected.revision)
            return { ok: false, action: 'transient' };
        const listed = await this.listSections(server, deadline);
        if (listed.kind !== 'ok')
            return { ok: false, action: 'transient' };
        this.cacheFromSections(this.serverCache(server), listed.sections);
        const sMatches = listed.sections.filter(section => section.name === expected.scope.sectionName);
        if (sMatches.length !== 1 || sMatches[0].id !== expected.scope.sectionId) {
            return { ok: false, action: 'scope' };
        }
        if (pending.source.kind === 'history') {
            if (expected.scope.historySectionId === null
                || pending.source.sectionId !== expected.scope.historySectionId) {
                return { ok: false, action: 'transient', issue: 'section_unavailable' };
            }
            const hMatches = listed.sections.filter(section => section.name === expected.scope.historyName);
            if (hMatches.length > 1) {
                return { ok: false, action: 'transient', issue: 'section_ambiguous' };
            }
            if (hMatches.length !== 1 || hMatches[0].id !== expected.scope.historySectionId) {
                return { ok: false, action: 'transient', issue: 'section_unavailable' };
            }
        }
        const rowResult = await this.readThreadRow(server, pending.threadId, deadline);
        if (rowResult.kind === 'unavailable')
            return { ok: false, action: 'transient' };
        if (rowResult.kind !== 'found')
            return { ok: false, action: 'target' };
        const row = rowResult.row;
        if (row.ephemeral || row.statusType === 'active' || row.statusType === 'systemError') {
            return { ok: false, action: 'target' };
        }
        const sourceMatches = pending.source.kind === 'history'
            ? row.sectionId === pending.source.sectionId
            : row.sectionId === null;
        if (!sourceMatches)
            return { ok: false, action: 'target' };
        const latest = await this.readLatestTurn(server, pending.threadId, deadline);
        if (latest.kind === 'unavailable')
            return { ok: false, action: 'transient' };
        if (latest.kind !== 'found' || latest.id !== expected.target.lastTurnId || latest.status !== 'completed') {
            return { ok: false, action: 'target' };
        }
        return { ok: true };
    }
    async promotePending(server, sessionId, deadline, grantClean, scopeSections) {
        let current = this.livePlacement(sessionId);
        if (current === undefined || current.status !== 'active' || current.pendingPromotion === null
            || scopeSections === undefined)
            return false;
        const pending = current.pendingPromotion;
        const scope = current.scope;
        const pendingRef = { kind: 'promotion', pending };
        let evidence = this.verifiedPromoteRecord(sessionId, pending);
        const stopForRevocation = async (reason) => {
            const tokenRemovable = evidence !== undefined && this.terminalReady(evidence);
            const outcome = await this.suspendPendingForRevocation(sessionId, current, pendingRef, reason, {
                opToRemove: evidence?.op,
                removeJournal: tokenRemovable,
            });
            if (outcome === 'suspended') {
                if (tokenRemovable && evidence !== undefined)
                    this.runtimeTokens.delete(evidence.token);
            }
            else if (outcome === 'superseded') {
                if (tokenRemovable && evidence !== undefined)
                    await this.cleanupJournalToken(evidence);
            }
            else {
                this.logger?.warn('codex-cli: revoked promotion suspension did not persist');
            }
            return false;
        };
        const suspendUnsent = async (reason, op) => {
            const outcome = await this.suspendPendingForRevocation(sessionId, current, pendingRef, reason, {
                opToRemove: op,
                removeJournal: true,
            });
            if (outcome === 'superseded')
                await this.discardUnsentToken(op.token, op);
            else if (outcome === 'failed')
                this.logger?.warn('codex-cli: revoked unsent promotion suspension did not persist');
            return false;
        };
        const settleActiveAfterRevocation = async () => {
            const reason = this.effectiveAuthorityReason(sessionId, evidence?.op);
            if (reason !== undefined) {
                const fresh = this.livePlacement(sessionId);
                if (fresh !== undefined && fresh.status === 'active') {
                    const outcome = await this.suspendPlacementForRevocation(sessionId, fresh, reason, {
                        extraIssues: [{ threadId: pending.threadId, generation: pending.generation, reason }],
                    });
                    if (outcome === 'failed')
                        this.logger?.warn('codex-cli: post-promotion-failure revocation suspension did not persist');
                }
            }
            return false;
        };
        {
            const entryReason = this.effectiveAuthorityReason(sessionId, evidence?.op);
            if (entryReason !== undefined)
                return await stopForRevocation(entryReason);
        }
        if (this.threadBlocked(pending.threadId, evidence?.token))
            return false;
        if (this.sectionBlocked(scope.sectionName))
            return false;
        if (pending.source.kind === 'history' && this.sectionBlocked(scope.historyName))
            return false;
        if (this.remaining(deadline) <= 0)
            return false;
        const read = await this.readThreadRow(server, pending.threadId, deadline);
        {
            const reason = this.effectiveAuthorityReason(sessionId, evidence?.op);
            if (reason !== undefined)
                return await stopForRevocation(reason);
        }
        if (read.kind === 'unavailable') {
            await this.addIssueToStore(sessionId, 'section_unavailable', deadline);
            return false;
        }
        if (read.kind === 'missing') {
            await this.removePromotionToUnresolved(sessionId, 'target_not_current', evidence?.op);
            return await settleActiveAfterRevocation();
        }
        const row = read.row;
        const targetOk = !row.ephemeral && row.statusType !== 'active' && row.statusType !== 'systemError';
        if (row.sectionId === scope.sectionId) {
            if (!targetOk) {
                await this.removePromotionToUnresolved(sessionId, 'target_not_current', evidence?.op);
                return await settleActiveAfterRevocation();
            }
            const latest = await this.readLatestTurn(server, pending.threadId, deadline);
            {
                const reason = this.effectiveAuthorityReason(sessionId, evidence?.op);
                if (reason !== undefined)
                    return await stopForRevocation(reason);
            }
            if (latest.kind === 'unavailable')
                return false;
            const latestOk = latest.kind === 'found' && latest.id === current.target.lastTurnId && latest.status === 'completed';
            if (!latestOk) {
                await this.removePromotionToUnresolved(sessionId, 'target_not_current', evidence?.op);
                return await settleActiveAfterRevocation();
            }
            if (evidence === undefined) {
                await this.removePromotionToUnresolved(sessionId, 'target_not_current');
                return await settleActiveAfterRevocation();
            }
            // T2: only a token persisted by this process for this exact promotion,
            // with terminal + successful readback, permits confirmation. If the originating
            // request's scope authority was revoked while the already-sent move completed,
            // consume the token by its original readback but suspend instead of confirming active.
            const preReason = this.opAuthorityReason(evidence.op);
            if (preReason !== undefined) {
                const suspendedNext = clone(current);
                suspendedNext.revision = current.revision + 1;
                const at = this.now();
                this.issue(suspendedNext, preReason, at, pending.threadId, pending.generation);
                for (const retirement of current.pendingRetirements)
                    this.issue(suspendedNext, preReason, at, retirement.threadId, retirement.retiredGeneration);
                this.issue(suspendedNext, preReason, at);
                suspendedNext.status = 'suspended';
                suspendedNext.suspendedReason = preReason;
                suspendedNext.pendingPromotion = null;
                suspendedNext.pendingRetirements = [];
                const deniedAck = await this.store.updatePlacement({
                    sessionId,
                    expectedPlacement: { revision: current.revision, generation: current.generation },
                    placement: suspendedNext,
                    journal: { removeToken: evidence.token, removeExpected: evidence.op },
                });
                if (!this.ackUpdateMatches(deniedAck, sessionId, suspendedNext)) {
                    this.handleAtomicRemovalFailure(evidence.token, evidence.op, evidence);
                    return false;
                }
                this.runtimeTokens.delete(evidence.token);
                return true;
            }
            const next = clone(current);
            next.revision = current.revision + 1;
            next.confirmedCurrent = {
                generation: pending.generation, threadId: pending.threadId,
                lastTurnId: current.target.lastTurnId, sectionId: scope.sectionId,
            };
            next.pendingPromotion = null;
            const ack = await this.store.updatePlacement({
                sessionId,
                expectedPlacement: { revision: current.revision, generation: current.generation },
                placement: next,
                journal: { removeToken: evidence.token, removeExpected: evidence.op },
            });
            if (!this.ackUpdateMatches(ack, sessionId, next)) {
                this.handleAtomicRemovalFailure(evidence.token, evidence.op, evidence);
                return false;
            }
            this.runtimeTokens.delete(evidence.token);
            const postReason = this.opAuthorityReason(evidence.op);
            if (postReason !== undefined) {
                // T2 became durable while the originating request lost authority. Keep the
                // already-sent move/readback, but conditionally close the newest active snapshot
                // with placement-only update and never grant clean evidence.
                try {
                    const fresh = this.livePlacement(sessionId);
                    if (fresh !== undefined && fresh.revision === next.revision && fresh.generation === next.generation
                        && fresh.target.threadId === next.target.threadId && fresh.target.lastTurnId === next.target.lastTurnId) {
                        const comp = clone(fresh);
                        comp.revision = fresh.revision + 1;
                        const at = this.now();
                        this.issue(comp, postReason, at, pending.threadId, pending.generation);
                        for (const retirement of fresh.pendingRetirements)
                            this.issue(comp, postReason, at, retirement.threadId, retirement.retiredGeneration);
                        this.issue(comp, postReason, at);
                        comp.status = 'suspended';
                        comp.suspendedReason = postReason;
                        comp.confirmedCurrent = null;
                        comp.pendingPromotion = null;
                        comp.pendingRetirements = [];
                        const compAck = await this.store.updatePlacement({
                            sessionId,
                            expectedPlacement: { revision: fresh.revision, generation: fresh.generation },
                            placement: comp,
                        });
                        if (!this.ackUpdateMatches(compAck, sessionId, comp))
                            this.logger?.warn('codex-cli: revoked T2 placement-only compensation did not persist');
                    }
                    else {
                        this.logger?.warn('codex-cli: revoked T2 compensation skipped because a newer placement state exists');
                    }
                }
                catch (error) {
                    this.logger?.warn(`codex-cli: revoked T2 compensation failed: ${error instanceof Error ? error.message : String(error)}`);
                }
                return true;
            }
            if (grantClean !== undefined && grantClean.threadId === pending.threadId
                && grantClean.generation === pending.generation
                && grantClean.lastTurnId === current.target.lastTurnId
                && grantClean.serverGeneration === this.coordinator.serverGeneration(server)) {
                this.coordinator.recordClean(grantClean.serverGeneration, sessionId, pending.generation, pending.threadId, current.target.lastTurnId);
            }
            return true;
        }
        if (!targetOk) {
            await this.removePromotionToUnresolved(sessionId, 'target_not_current', evidence?.op);
            return await settleActiveAfterRevocation();
        }
        const sourceLatest = await this.readLatestTurn(server, pending.threadId, deadline);
        {
            const reason = this.effectiveAuthorityReason(sessionId, evidence?.op);
            if (reason !== undefined)
                return await stopForRevocation(reason);
        }
        if (sourceLatest.kind === 'unavailable')
            return false;
        if (sourceLatest.kind !== 'found' || sourceLatest.id !== current.target.lastTurnId
            || sourceLatest.status !== 'completed') {
            await this.removePromotionToUnresolved(sessionId, 'target_not_current', evidence?.op);
            return await settleActiveAfterRevocation();
        }
        const sourceMatches = pending.source.kind === 'history'
            ? row.sectionId === pending.source.sectionId
            : row.sectionId === null;
        if (!sourceMatches) {
            await this.removePromotionToUnresolved(sessionId, 'target_not_current', evidence?.op);
            return await settleActiveAfterRevocation();
        }
        if (evidence !== undefined) {
            await this.removePromotionToUnresolved(sessionId, 'target_not_current', evidence.op);
            return await settleActiveAfterRevocation();
        }
        const token = this.uniqueToken('promote');
        const op = {
            token, kind: 'move', purpose: 'promote', sessionId,
            generation: pending.generation, threadId: pending.threadId,
            sourceSectionId: row.sectionId, targetSectionId: scope.sectionId,
            startedAt: this.now(),
        };
        {
            const reason = this.effectiveAuthorityReason(sessionId);
            if (reason !== undefined)
                return await stopForRevocation(reason);
        }
        const promoteAuthority = this.sectionAuthorities.get(sessionId);
        if (promoteAuthority !== undefined)
            this.opAuthorities.set(op, promoteAuthority);
        const added = await this.store.updateJournal({ journal: { add: op } });
        if (!added.ok)
            return false;
        if (!this.journalTokenMatches(op)) {
            await this.discardUnsentToken(token, op);
            return false;
        }
        {
            const reason = this.effectiveAuthorityReason(sessionId, op);
            if (reason !== undefined)
                return await suspendUnsent(reason, op);
        }
        const recheck = await this.promoteRecheckBeforeSend(server, sessionId, current, pending, deadline);
        if (!recheck.ok) {
            const reason = this.effectiveAuthorityReason(sessionId, op);
            if (reason !== undefined)
                return await suspendUnsent(reason, op);
            await this.discardUnsentToken(token, op);
            if (recheck.action === 'scope') {
                const live = this.liveScope();
                if (live === '')
                    await this.suspendForConfig(sessionId, current, 'display_disabled', 'display_disabled');
                else if (live !== current.scope.sectionName)
                    await this.suspendForConfig(sessionId, current, 'scope_changed', 'scope_changed');
                else
                    await this.suspendForConfig(sessionId, current, 'scope_changed', 'scope_changed');
            }
            else if (recheck.action === 'target') {
                await this.removePromotionToUnresolved(sessionId, 'target_not_current');
            }
            else if (recheck.issue !== undefined) {
                await this.addIssueToStore(sessionId, recheck.issue, deadline);
            }
            return await settleActiveAfterRevocation();
        }
        {
            const reason = this.effectiveAuthorityReason(sessionId, op);
            if (reason !== undefined)
                return await suspendUnsent(reason, op);
        }
        if (this.remaining(deadline) <= 0
            || this.liveScope(scope.sectionName) !== scope.sectionName
            || this.sectionBlocked(scope.sectionName)
            || (pending.source.kind === 'history' && this.sectionBlocked(scope.historyName))
            || this.threadBlocked(pending.threadId) || !this.journalTokenMatches(op)) {
            const reason = this.effectiveAuthorityReason(sessionId, op);
            if (reason !== undefined)
                return await suspendUnsent(reason, op);
            await this.discardUnsentToken(token, op);
            return false;
        }
        const sent = await this.sendMoveToken(server, op, deadline);
        if (sent.state === 'denied')
            return await suspendUnsent(sent.reason ?? 'display_disabled', op);
        if (sent.record !== undefined) {
            const sentReason = this.effectiveAuthorityReason(sessionId, sent.record.op);
            if (sentReason !== undefined) {
                const tokenRemovable = sent.state === 'terminal' && sent.record.readbackSectionId !== undefined;
                const extraIssues = tokenRemovable
                    && sent.record.readbackSectionId !== scope.sectionId
                    ? [{ threadId: pending.threadId, generation: pending.generation, reason: 'promotion_failed' }]
                    : [];
                const outcome = await this.suspendPendingForRevocation(sessionId, current, pendingRef, sentReason, {
                    opToRemove: sent.record.op,
                    removeJournal: tokenRemovable,
                    extraIssues,
                });
                if (outcome === 'suspended') {
                    if (tokenRemovable)
                        this.runtimeTokens.delete(sent.record.token);
                }
                else if (outcome === 'superseded') {
                    if (tokenRemovable)
                        await this.cleanupJournalToken(sent.record);
                }
                else {
                    this.logger?.warn('codex-cli: revoked sent promotion suspension did not persist');
                }
                return false;
            }
        }
        if (sent.state === 'not_sent' || sent.state === 'pending' || sent.record === undefined)
            return false;
        const record = sent.record;
        if (record.readbackSectionId === scope.sectionId) {
            evidence = record;
            return await this.promotePending(server, sessionId, deadline, grantClean, scopeSections);
        }
        if (record.readbackSectionId !== undefined) {
            const fresh = this.livePlacement(sessionId);
            if (fresh === undefined || fresh.pendingPromotion === null
                || fresh.pendingPromotion.generation !== pending.generation
                || fresh.pendingPromotion.threadId !== pending.threadId) {
                await this.cleanupJournalToken(record);
                return false;
            }
            const next = clone(fresh);
            next.revision = fresh.revision + 1;
            this.issue(next, 'promotion_failed', this.now(), pending.threadId, pending.generation);
            next.pendingPromotion = null;
            const ack = await this.store.updatePlacement({
                sessionId,
                expectedPlacement: { revision: fresh.revision, generation: fresh.generation },
                placement: next,
                journal: { removeToken: token, removeExpected: record.op },
            });
            if (this.ackUpdateMatches(ack, sessionId, next)) {
                this.runtimeTokens.delete(token);
                const writeReason = this.effectiveAuthorityReason(sessionId, record.op);
                if (writeReason !== undefined) {
                    const outcome = await this.suspendPlacementForRevocation(sessionId, next, writeReason, {
                        extraIssues: [{ threadId: pending.threadId, generation: pending.generation, reason: writeReason }],
                    });
                    if (outcome === 'failed')
                        this.logger?.warn('codex-cli: revoked promotion-failed compensation did not persist');
                }
            }
            else if (this.handleAtomicRemovalFailure(token, record.op, record) === 'same') {
                this.abandonRecord(record);
            }
        }
        return false;
    }
    async clearRetirementItem(sessionId, threadId, reason, expectedOp) {
        const current = this.livePlacement(sessionId);
        if (current === undefined)
            return true;
        const index = current.pendingRetirements.findIndex(item => item.threadId === threadId);
        if (index < 0)
            return true;
        const next = clone(current);
        next.revision = current.revision + 1;
        const item = next.pendingRetirements.splice(index, 1)[0];
        if (reason !== undefined)
            this.issue(next, reason, this.now(), item.threadId, item.retiredGeneration);
        const ack = await this.store.updatePlacement({
            sessionId,
            expectedPlacement: { revision: current.revision, generation: current.generation },
            placement: next,
            ...expectedOp === undefined ? {} : {
                journal: { removeToken: expectedOp.token, removeExpected: expectedOp },
            },
        });
        if (!this.ackUpdateMatches(ack, sessionId, next)) {
            if (expectedOp !== undefined)
                this.handleAtomicRemovalFailure(expectedOp.token, expectedOp);
            return false;
        }
        if (expectedOp !== undefined)
            this.runtimeTokens.delete(expectedOp.token);
        return true;
    }
    async retirementCheck(server, sessionId, threadId, deadline, allowThreadToken) {
        if (this.remaining(deadline) <= 0)
            return { ok: false, action: 'transient' };
        const current = this.livePlacement(sessionId);
        if (current === undefined || current.status !== 'active'
            || current.pendingPromotion !== null || current.pendingRetirements.length === 0) {
            return { ok: false, action: 'transient' };
        }
        const item = current.pendingRetirements.find(entry => entry.threadId === threadId);
        if (item === undefined)
            return { ok: false, action: 'transient' };
        if (current.confirmedCurrent === null || !sameTarget(current.confirmedCurrent, current.target)
            || current.confirmedCurrent.generation !== current.generation
            || current.confirmedCurrent.sectionId !== current.scope.sectionId) {
            return { ok: false, action: 'transient' };
        }
        const scope = current.scope;
        const live = this.liveScope(scope.sectionName);
        if (live === '' || live !== scope.sectionName)
            return { ok: false, action: 'scope', current };
        if (scope.historySectionId === null || item.historySectionId !== scope.historySectionId) {
            return { ok: false, action: 'target', item, reason: 'section_unavailable' };
        }
        const serverGen = this.coordinator.serverGeneration(server);
        if (!this.coordinator.isClean(serverGen, sessionId, item.retiredGeneration, item.threadId, item.expectedTurnId) || this.coordinator.isAttemptDirty(sessionId, item.threadId)) {
            return { ok: false, action: 'clean', item };
        }
        if (item.retiredGeneration >= current.target.generation || item.threadId === current.target.threadId) {
            return { ok: false, action: 'target', item, reason: 'retirement_ineligible' };
        }
        if (this.sectionBlocked(scope.sectionName) || this.sectionBlocked(scope.historyName)
            || this.threadBlocked(item.threadId, allowThreadToken))
            return { ok: false, action: 'transient' };
        const listed = await this.listSections(server, deadline);
        if (listed.kind !== 'ok')
            return { ok: false, action: 'transient', issue: 'section_unavailable' };
        this.cacheFromSections(this.serverCache(server), listed.sections);
        const sMatches = listed.sections.filter(section => section.name === scope.sectionName);
        if (sMatches.length !== 1 || sMatches[0].id !== scope.sectionId) {
            return { ok: false, action: 'scope', current };
        }
        const hMatches = listed.sections.filter(section => section.name === scope.historyName);
        if (hMatches.length > 1)
            return { ok: false, action: 'transient', issue: 'section_ambiguous' };
        if (hMatches.length !== 1 || hMatches[0].id !== scope.historySectionId) {
            return { ok: false, action: 'transient', issue: 'section_unavailable' };
        }
        const targetRow = await this.readThreadRow(server, current.target.threadId, deadline);
        if (targetRow.kind === 'unavailable')
            return { ok: false, action: 'transient', issue: 'section_unavailable' };
        if (targetRow.kind !== 'found' || targetRow.row.ephemeral
            || targetRow.row.sectionId !== scope.sectionId
            || targetRow.row.statusType === 'active' || targetRow.row.statusType === 'systemError') {
            return { ok: false, action: 'target', item, reason: 'target_not_current' };
        }
        const targetLatest = await this.readLatestTurn(server, current.target.threadId, deadline);
        if (targetLatest.kind === 'unavailable')
            return { ok: false, action: 'transient' };
        if (targetLatest.kind !== 'found' || targetLatest.id !== current.target.lastTurnId
            || targetLatest.status !== 'completed') {
            return { ok: false, action: 'target', item, reason: 'target_not_current' };
        }
        // Contract §6.3: membership of old A is verified with explicit section filters.
        const oldS = await this.readThreadRow(server, item.threadId, deadline, scope.sectionId);
        if (oldS.kind === 'unavailable')
            return { ok: false, action: 'transient', issue: 'section_unavailable' };
        if (oldS.kind === 'missing') {
            const oldH = await this.readThreadRow(server, item.threadId, deadline, scope.historySectionId);
            if (oldH.kind === 'unavailable')
                return { ok: false, action: 'transient', issue: 'section_unavailable' };
            if (oldH.kind === 'found' && oldH.row.sectionId === scope.historySectionId && !oldH.row.ephemeral) {
                return { ok: false, action: 'already', item };
            }
            return { ok: false, action: 'target', item, reason: 'old_not_in_current_section' };
        }
        const oldRow = oldS.row;
        if (oldRow.sectionId !== scope.sectionId) {
            return { ok: false, action: 'target', item, reason: 'old_not_in_current_section' };
        }
        if (oldRow.ephemeral || oldRow.statusType === 'active' || oldRow.statusType === 'systemError') {
            return { ok: false, action: 'target', item, reason: 'retirement_ineligible' };
        }
        const latest = await this.readLatestTurn(server, item.threadId, deadline);
        if (latest.kind === 'unavailable')
            return { ok: false, action: 'transient' };
        if (latest.kind !== 'found' || latest.id !== item.expectedTurnId || latest.status !== 'completed') {
            return { ok: false, action: 'target', item, reason: 'retirement_ineligible' };
        }
        return { ok: true, current, item, historyId: scope.historySectionId };
    }
    async handleRetirementFailure(sessionId, check, deadline, evidenceOp) {
        if (check.action === 'transient') {
            if (check.issue !== undefined)
                await this.addIssueToStore(sessionId, check.issue, deadline);
            return 'stop';
        }
        if (check.action === 'scope') {
            const live = this.liveScope(check.current.scope.sectionName);
            if (live === '')
                await this.suspendForConfig(sessionId, check.current, 'display_disabled', 'display_disabled');
            else
                await this.suspendForConfig(sessionId, check.current, 'scope_changed', 'scope_changed');
            return 'stop';
        }
        if (check.action === 'already') {
            return await this.clearRetirementItem(sessionId, check.item.threadId, undefined, evidenceOp)
                ? 'continue' : 'stop';
        }
        if (check.action === 'clean') {
            return await this.clearRetirementItem(sessionId, check.item.threadId, 'clean_evidence_missing', evidenceOp)
                ? 'continue' : 'stop';
        }
        return await this.clearRetirementItem(sessionId, check.item.threadId, check.reason, evidenceOp)
            ? 'continue' : 'stop';
    }
    async retirePending(server, sessionId, deadline, scopeSections) {
        void scopeSections;
        for (let guard = 0; guard < 16; guard += 1) {
            const initial = this.livePlacement(sessionId);
            if (initial === undefined || initial.status !== 'active'
                || initial.pendingPromotion !== null || initial.pendingRetirements.length === 0)
                return;
            if (initial.confirmedCurrent === null || !sameTarget(initial.confirmedCurrent, initial.target)
                || initial.confirmedCurrent.generation !== initial.generation)
                return;
            const initialItem = initial.pendingRetirements[0];
            const initialRef = { kind: 'retirement', item: initialItem };
            const evidence = this.verifiedRetireRecord(sessionId, initialItem, initial.generation, initial.scope.historySectionId ?? '');
            const stopInitialForRevocation = async (reason) => {
                const tokenRemovable = evidence !== undefined && this.terminalReady(evidence);
                const extraIssues = evidence !== undefined
                    && evidence.readbackSectionId !== undefined
                    && evidence.readbackSectionId !== initial.scope.historySectionId
                    ? [{
                            threadId: initialItem.threadId,
                            generation: initialItem.retiredGeneration,
                            reason: 'retirement_uncertain',
                        }]
                    : [];
                const outcome = await this.suspendPendingForRevocation(sessionId, initial, initialRef, reason, {
                    opToRemove: evidence?.op,
                    removeJournal: tokenRemovable,
                    extraIssues,
                });
                if (outcome === 'suspended') {
                    if (tokenRemovable && evidence !== undefined)
                        this.runtimeTokens.delete(evidence.token);
                }
                else if (outcome === 'superseded') {
                    if (tokenRemovable && evidence !== undefined)
                        await this.cleanupJournalToken(evidence);
                }
                else {
                    this.logger?.warn('codex-cli: revoked retirement suspension did not persist');
                }
            };
            {
                const entryReason = this.effectiveAuthorityReason(sessionId, evidence?.op);
                if (entryReason !== undefined) {
                    await stopInitialForRevocation(entryReason);
                    return;
                }
            }
            const check = await this.retirementCheck(server, sessionId, initialItem.threadId, deadline, evidence?.token);
            {
                const reason = this.effectiveAuthorityReason(sessionId, evidence?.op);
                if (reason !== undefined) {
                    await stopInitialForRevocation(reason);
                    return;
                }
            }
            if (!check.ok) {
                const next = await this.handleRetirementFailure(sessionId, check, deadline, evidence?.op);
                const revokeReason = this.effectiveAuthorityReason(sessionId, evidence?.op);
                if (revokeReason !== undefined) {
                    const fresh = this.livePlacement(sessionId);
                    if (fresh !== undefined && fresh.status === 'active') {
                        const outcome = await this.suspendPlacementForRevocation(sessionId, fresh, revokeReason, {
                            extraIssues: [{
                                    threadId: initialItem.threadId,
                                    generation: initialItem.retiredGeneration,
                                    reason: revokeReason,
                                }],
                        });
                        if (outcome === 'failed')
                            this.logger?.warn('codex-cli: post-failure revoked retirement suspension did not persist');
                    }
                    return;
                }
                if (next === 'stop')
                    return;
                continue;
            }
            if (this.remaining(deadline) <= 0)
                return;
            if (evidence !== undefined) {
                const cleared = await this.clearRetirementItem(sessionId, check.item.threadId, 'retirement_uncertain', evidence.op);
                const postReason = this.effectiveAuthorityReason(sessionId, evidence.op);
                if (postReason !== undefined) {
                    const fresh = this.livePlacement(sessionId);
                    if (fresh !== undefined && fresh.status === 'active') {
                        const outcome = await this.suspendPlacementForRevocation(sessionId, fresh, postReason, {
                            extraIssues: [{
                                    threadId: check.item.threadId,
                                    generation: check.item.retiredGeneration,
                                    reason: postReason,
                                }],
                        });
                        if (outcome === 'failed')
                            this.logger?.warn('codex-cli: revoked retirement-evidence suspension did not persist');
                    }
                    return;
                }
                if (!cleared)
                    return;
                continue;
            }
            const checkRef = { kind: 'retirement', item: check.item };
            const suspendUnsent = async (reason, op) => {
                const outcome = await this.suspendPendingForRevocation(sessionId, check.current, checkRef, reason, {
                    opToRemove: op,
                    removeJournal: true,
                });
                if (outcome === 'superseded')
                    await this.discardUnsentToken(op.token, op);
                else if (outcome === 'failed')
                    this.logger?.warn('codex-cli: revoked unsent retirement suspension did not persist');
            };
            {
                const reason = this.effectiveAuthorityReason(sessionId);
                if (reason !== undefined) {
                    const outcome = await this.suspendPendingForRevocation(sessionId, check.current, checkRef, reason);
                    if (outcome === 'failed')
                        this.logger?.warn('codex-cli: revoked retirement suspension did not persist');
                    return;
                }
            }
            const token = this.uniqueToken('retire');
            const op = {
                token, kind: 'move', purpose: 'retire', sessionId,
                generation: check.current.generation, threadId: check.item.threadId,
                sourceSectionId: check.current.scope.sectionId,
                targetSectionId: check.historyId, startedAt: this.now(),
            };
            const retireAuthority = this.sectionAuthorities.get(sessionId);
            if (retireAuthority !== undefined)
                this.opAuthorities.set(op, retireAuthority);
            {
                const reason = this.effectiveAuthorityReason(sessionId, op);
                if (reason !== undefined) {
                    await suspendUnsent(reason, op);
                    return;
                }
            }
            const added = await this.store.updateJournal({ journal: { add: op } });
            if (!added.ok)
                return;
            if (!this.journalTokenMatches(op)) {
                await this.discardUnsentToken(token, op);
                return;
            }
            {
                const reason = this.effectiveAuthorityReason(sessionId, op);
                if (reason !== undefined) {
                    await suspendUnsent(reason, op);
                    return;
                }
            }
            const recheck = await this.retirementCheck(server, sessionId, check.item.threadId, deadline);
            {
                const reason = this.effectiveAuthorityReason(sessionId, op);
                if (reason !== undefined) {
                    await suspendUnsent(reason, op);
                    return;
                }
            }
            if (!recheck.ok) {
                await this.discardUnsentToken(token, op);
                if (recheck.action === 'scope' && this.liveScope(check.current.scope.sectionName) === '') {
                    await this.suspendForConfig(sessionId, check.current, 'display_disabled', 'display_disabled');
                    return;
                }
                const next = await this.handleRetirementFailure(sessionId, recheck, deadline, undefined);
                if (next === 'stop')
                    return;
                continue;
            }
            if (!sameTarget(recheck.current.target, check.current.target)
                || recheck.current.generation !== check.current.generation
                || recheck.item.threadId !== check.item.threadId
                || recheck.item.retiredGeneration !== check.item.retiredGeneration
                || recheck.item.expectedTurnId !== check.item.expectedTurnId
                || recheck.historyId !== check.historyId) {
                await this.discardUnsentToken(token, op);
                return;
            }
            {
                const reason = this.effectiveAuthorityReason(sessionId, op);
                if (reason !== undefined) {
                    await suspendUnsent(reason, op);
                    return;
                }
            }
            if (this.remaining(deadline) <= 0
                || this.liveScope(check.current.scope.sectionName) !== check.current.scope.sectionName
                || this.sectionBlocked(check.current.scope.sectionName)
                || this.sectionBlocked(check.current.scope.historyName)
                || this.threadBlocked(check.item.threadId) || !this.journalTokenMatches(op)) {
                const reason = this.effectiveAuthorityReason(sessionId, op);
                if (reason !== undefined) {
                    await suspendUnsent(reason, op);
                    return;
                }
                await this.discardUnsentToken(token, op);
                return;
            }
            const sent = await this.sendMoveToken(server, op, deadline);
            if (sent.state === 'denied') {
                await suspendUnsent(sent.reason ?? 'display_disabled', op);
                return;
            }
            if (sent.record !== undefined) {
                const sentReason = this.effectiveAuthorityReason(sessionId, sent.record.op);
                if (sentReason !== undefined) {
                    const tokenRemovable = sent.state === 'terminal' && sent.record.readbackSectionId !== undefined;
                    const extraIssues = tokenRemovable
                        && sent.record.readbackSectionId !== check.historyId
                        ? [{
                                threadId: check.item.threadId,
                                generation: check.item.retiredGeneration,
                                reason: 'retirement_uncertain',
                            }]
                        : [];
                    const outcome = await this.suspendPendingForRevocation(sessionId, check.current, checkRef, sentReason, {
                        opToRemove: sent.record.op,
                        removeJournal: tokenRemovable,
                        extraIssues,
                    });
                    if (outcome === 'suspended') {
                        if (tokenRemovable)
                            this.runtimeTokens.delete(sent.record.token);
                    }
                    else if (outcome === 'superseded') {
                        if (tokenRemovable)
                            await this.cleanupJournalToken(sent.record);
                    }
                    else {
                        this.logger?.warn('codex-cli: revoked sent retirement suspension did not persist');
                    }
                    return;
                }
            }
            if (sent.state === 'not_sent' || sent.state === 'pending' || sent.record === undefined)
                return;
            const record = sent.record;
            if (record.readbackSectionId === check.historyId) {
                const fresh = this.livePlacement(sessionId);
                if (fresh === undefined)
                    return;
                const idx = fresh.pendingRetirements.findIndex(entry => samePendingRetirement(entry, check.item));
                if (idx < 0) {
                    await this.cleanupJournalToken(record);
                    continue;
                }
                const postReadReason = this.effectiveAuthorityReason(sessionId, record.op);
                if (postReadReason !== undefined) {
                    const outcome = await this.suspendPendingForRevocation(sessionId, fresh, checkRef, postReadReason, {
                        opToRemove: record.op,
                        removeJournal: this.terminalReady(record),
                    });
                    if (outcome === 'suspended')
                        this.runtimeTokens.delete(record.token);
                    else if (outcome === 'superseded')
                        await this.cleanupJournalToken(record);
                    else
                        this.logger?.warn('codex-cli: revoked retirement readback suspension did not persist');
                    return;
                }
                const next = clone(fresh);
                next.revision = fresh.revision + 1;
                const removed = next.pendingRetirements.splice(idx, 1)[0];
                const ack = await this.store.updatePlacement({
                    sessionId,
                    expectedPlacement: { revision: fresh.revision, generation: fresh.generation },
                    placement: next,
                    journal: { removeToken: token, removeExpected: record.op },
                });
                if (this.ackUpdateMatches(ack, sessionId, next)) {
                    this.runtimeTokens.delete(token);
                    const writeReason = this.effectiveAuthorityReason(sessionId, record.op);
                    if (writeReason !== undefined) {
                        const outcome = await this.suspendPlacementForRevocation(sessionId, next, writeReason, {
                            extraIssues: [{
                                    threadId: removed.threadId,
                                    generation: removed.retiredGeneration,
                                    reason: writeReason,
                                }],
                        });
                        if (outcome === 'failed')
                            this.logger?.warn('codex-cli: revoked retirement ACK compensation did not persist');
                        return;
                    }
                    continue;
                }
                if (this.handleAtomicRemovalFailure(token, record.op, record) === 'same') {
                    this.abandonRecord(record);
                }
                return;
            }
            if (record.readbackSectionId !== undefined) {
                const fresh = this.livePlacement(sessionId);
                if (fresh === undefined)
                    return;
                const idx = fresh.pendingRetirements.findIndex(entry => samePendingRetirement(entry, check.item));
                if (idx < 0) {
                    await this.cleanupJournalToken(record);
                    continue;
                }
                const postReadReason = this.effectiveAuthorityReason(sessionId, record.op);
                if (postReadReason !== undefined) {
                    const outcome = await this.suspendPendingForRevocation(sessionId, fresh, checkRef, postReadReason, {
                        opToRemove: record.op,
                        removeJournal: this.terminalReady(record),
                        extraIssues: [{
                                threadId: check.item.threadId,
                                generation: check.item.retiredGeneration,
                                reason: 'retirement_uncertain',
                            }],
                    });
                    if (outcome === 'suspended')
                        this.runtimeTokens.delete(record.token);
                    else if (outcome === 'superseded')
                        await this.cleanupJournalToken(record);
                    else
                        this.logger?.warn('codex-cli: revoked retirement mismatch suspension did not persist');
                    return;
                }
                const next = clone(fresh);
                next.revision = fresh.revision + 1;
                const removed = next.pendingRetirements.splice(idx, 1)[0];
                this.issue(next, 'retirement_uncertain', this.now(), removed.threadId, removed.retiredGeneration);
                const ack = await this.store.updatePlacement({
                    sessionId,
                    expectedPlacement: { revision: fresh.revision, generation: fresh.generation },
                    placement: next,
                    journal: { removeToken: token, removeExpected: record.op },
                });
                if (this.ackUpdateMatches(ack, sessionId, next)) {
                    this.runtimeTokens.delete(token);
                    const writeReason = this.effectiveAuthorityReason(sessionId, record.op);
                    if (writeReason !== undefined) {
                        const outcome = await this.suspendPlacementForRevocation(sessionId, next, writeReason, {
                            extraIssues: [{
                                    threadId: removed.threadId,
                                    generation: removed.retiredGeneration,
                                    reason: writeReason,
                                }],
                        });
                        if (outcome === 'failed')
                            this.logger?.warn('codex-cli: revoked retirement-mismatch ACK compensation did not persist');
                        return;
                    }
                    continue;
                }
                if (this.handleAtomicRemovalFailure(token, record.op, record) === 'same') {
                    this.abandonRecord(record);
                }
                return;
            }
            return;
        }
    }
}
