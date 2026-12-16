/**
 * The plugin-wide durable binding/placement store.
 *
 * One instance owns the authoritative in-memory copy and the serialized file
 * writer for a plugin activation. Operations are session-scoped intents that
 * are rebased onto the then-current authoritative state when their queue slot
 * runs. A successful ack is emitted only after the complete next document has
 * been written and atomically renamed into place.
 *
 * @module dsh-provider-codexcli/binding-store
 */
import { mkdir as fsMkdir, readFile as fsReadFile, rename as fsRename, rm as fsRm, writeFile as fsWriteFile, } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { BINDING_MAX_AGE_MS, FORMAT_VERSION, bindingsPath, isPersistedBinding, } from "./bindings.js";
import { PLACEMENT_VERSION, emptyPlacement, isInFlightPlacementOperation, isPersistedPlacement, isPlacementSession, isScopeCompatible, placementMatchesBindings, } from "./placement.js";
const DEFAULT_IO = {
    readFile: (path, encoding) => fsReadFile(path, encoding),
    mkdir: async (path, options) => await fsMkdir(path, options),
    writeFile: (path, data, options) => fsWriteFile(path, data, options),
    rename: (from, to) => fsRename(from, to),
    rm: (path, options) => fsRm(path, options),
};
const PATH_COORDINATORS = Symbol.for('dsh-provider-codexcli.binding-store.path-coordinators.v1');
function pathCoordinator(filePath) {
    const holder = globalThis;
    let table = holder[PATH_COORDINATORS];
    if (table === undefined) {
        table = new Map();
        holder[PATH_COORDINATORS] = table;
    }
    const key = resolve(filePath);
    let coordinator = table.get(key);
    if (coordinator === undefined) {
        coordinator = { chain: Promise.resolve() };
        table.set(key, coordinator);
    }
    return coordinator;
}
function cloneJson(value) {
    return JSON.parse(JSON.stringify(value));
}
function fail(code, detail, placementRevision) {
    return {
        ok: false,
        code,
        ...detail === undefined ? {} : { detail },
        ...placementRevision === undefined ? {} : { placementRevision },
    };
}
function canonicalBinding(binding) {
    return {
        threadId: binding.threadId,
        frontierMessageCount: binding.frontierMessageCount,
        frontierDigest: binding.frontierDigest,
        lastAnswerDigest: binding.lastAnswerDigest,
        lastTurnId: binding.lastTurnId,
        lastUsed: binding.lastUsed,
    };
}
function isPlacementRevision(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        return false;
    const record = value;
    if (Object.keys(record).some(key => key !== 'revision' && key !== 'generation'))
        return false;
    return typeof record.revision === 'number' && Number.isInteger(record.revision) && record.revision >= 1
        && typeof record.generation === 'number' && Number.isInteger(record.generation) && record.generation >= 1;
}
function isJournalEdit(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        return false;
    const record = value;
    if (Object.keys(record).some(key => key !== 'add' && key !== 'removeToken' && key !== 'removeExpected'))
        return false;
    if (record.add !== undefined && record.removeToken !== undefined)
        return false;
    if (record.add !== undefined && !isInFlightPlacementOperation(record.add))
        return false;
    if (record.removeToken !== undefined
        && (typeof record.removeToken !== 'string' || record.removeToken.length === 0))
        return false;
    if (record.removeExpected !== undefined) {
        if (record.removeToken === undefined || !isInFlightPlacementOperation(record.removeExpected))
            return false;
        if (record.removeExpected.token !== record.removeToken)
            return false;
    }
    return record.add !== undefined || record.removeToken !== undefined;
}
function sameInFlightOperation(a, b) {
    if (a.token !== b.token || a.kind !== b.kind || a.startedAt !== b.startedAt)
        return false;
    if (a.kind === 'create' && b.kind === 'create')
        return a.sectionName === b.sectionName;
    if (a.kind !== 'move' || b.kind !== 'move')
        return false;
    return a.purpose === b.purpose
        && (a.sessionId ?? null) === (b.sessionId ?? null)
        && (a.generation ?? null) === (b.generation ?? null)
        && a.threadId === b.threadId
        && a.sourceSectionId === b.sourceSectionId
        && a.targetSectionId === b.targetSectionId;
}
function sameTarget(a, b) {
    return a.generation === b.generation && a.threadId === b.threadId && a.lastTurnId === b.lastTurnId;
}
/**
 * Authoritative binding and placement state plus the sole production writer.
 */
export class BindingStore {
    filePath;
    nowFn;
    timeoutMs;
    io;
    loaded = false;
    closed = false;
    superseded = false;
    frozen = false;
    storeReadable = true;
    placementStatus = 'missing';
    bindings = {};
    placement = null;
    rawPlacement = undefined;
    hasRawPlacement = false;
    fileRevision = 0;
    lastWrittenText;
    lastReportedAck;
    tail = Promise.resolve();
    sessionFences = new Map();
    globalFence;
    tempSeq = 0;
    constructor(options = {}) {
        this.filePath = options.filePath ?? bindingsPath();
        this.nowFn = options.now ?? Date.now;
        this.timeoutMs = options.timeoutMs ?? 4_000;
        this.io = options.io ?? DEFAULT_IO;
    }
    /** Load the file once and normalize invalid/expired placement rows conservatively. */
    async load() {
        if (this.loaded)
            return this.snapshot();
        await this.claimPathOwnership();
        let raw;
        try {
            raw = await this.io.readFile(this.filePath, 'utf8');
        }
        catch (error) {
            const code = error?.code;
            if (code !== 'ENOENT') {
                this.storeReadable = false;
                this.placementStatus = 'read_failed';
                this.loaded = true;
                return this.snapshot();
            }
            this.loaded = true;
            this.placementStatus = 'missing';
            return this.snapshot();
        }
        let parsed;
        try {
            parsed = JSON.parse(raw);
        }
        catch {
            this.storeReadable = false;
            this.placementStatus = 'read_failed';
            this.loaded = true;
            return this.snapshot();
        }
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            this.storeReadable = false;
            this.placementStatus = 'read_failed';
            this.loaded = true;
            return this.snapshot();
        }
        const doc = parsed;
        if (doc.v !== FORMAT_VERSION || doc.bindings === null || typeof doc.bindings !== 'object'
            || Array.isArray(doc.bindings)) {
            this.storeReadable = false;
            this.placementStatus = 'read_failed';
            this.loaded = true;
            return this.snapshot();
        }
        this.lastWrittenText = raw;
        const now = this.nowFn();
        const rawBindings = doc.bindings;
        const live = {};
        const expired = new Set();
        const unusable = new Set();
        for (const [sessionId, value] of Object.entries(rawBindings)) {
            if (!isPersistedBinding(value)) {
                unusable.add(sessionId);
                continue;
            }
            if (now - value.lastUsed > BINDING_MAX_AGE_MS) {
                expired.add(sessionId);
                continue;
            }
            live[sessionId] = canonicalBinding(value);
        }
        this.bindings = live;
        if (!Object.hasOwn(doc, 'placement')) {
            this.placement = null;
            this.placementStatus = 'missing';
            this.hasRawPlacement = false;
            this.loaded = true;
            return this.snapshot();
        }
        const rawPlacement = doc.placement;
        if (!isPersistedPlacement(rawPlacement)) {
            this.placement = null;
            this.rawPlacement = cloneJson(rawPlacement);
            this.hasRawPlacement = true;
            const version = rawPlacement !== null && typeof rawPlacement === 'object'
                ? rawPlacement.version
                : undefined;
            this.placementStatus = typeof version === 'number' && version !== PLACEMENT_VERSION
                ? 'unknown_version'
                : 'invalid';
            this.loaded = true;
            return this.snapshot();
        }
        const placement = cloneJson(rawPlacement);
        let valid = true;
        for (const [sessionId, session] of Object.entries({ ...placement.sessions })) {
            if (live[sessionId] === undefined) {
                const reason = expired.has(sessionId)
                    ? 'binding_expired'
                    : rawBindings[sessionId] === undefined
                        ? 'binding_missing'
                        : 'binding_unusable';
                this.archive(placement, sessionId, session, reason, now);
                continue;
            }
            const binding = live[sessionId];
            if (session.target.threadId !== binding.threadId || session.target.lastTurnId !== binding.lastTurnId) {
                valid = false;
                break;
            }
        }
        if (!valid || !placementMatchesBindings(placement, live)) {
            this.placement = null;
            this.rawPlacement = cloneJson(rawPlacement);
            this.hasRawPlacement = true;
            this.placementStatus = 'invalid';
            this.loaded = true;
            return this.snapshot();
        }
        this.placement = placement;
        this.placementStatus = 'valid';
        this.hasRawPlacement = false;
        this.rawPlacement = undefined;
        this.loaded = true;
        return this.snapshot();
    }
    /**
     * A new store instance for the same path takes ownership only after every
     * queued write of the previous instance has settled (including a timed-out
     * caller's still-running write). Marking the old owner superseded stops any
     * not-yet-started queued operation from touching the file during handoff.
     */
    async claimPathOwnership() {
        const coordinator = pathCoordinator(this.filePath);
        const initial = coordinator.owner;
        if (initial !== undefined && initial !== this)
            initial.superseded = true;
        const claim = coordinator.chain.then(async () => {
            const previous = coordinator.owner;
            if (previous !== undefined && previous !== this) {
                previous.superseded = true;
                await previous.tail;
            }
            coordinator.owner = this;
        });
        coordinator.chain = claim.then(() => undefined, () => undefined);
        await claim;
    }
    snapshot() {
        return {
            bindings: cloneJson(this.bindings),
            placement: this.placement === null ? null : cloneJson(this.placement),
            placementStatus: this.placementStatus,
            storeReadable: this.storeReadable,
        };
    }
    archive(placement, sessionId, session, reason, now) {
        let base = `${sessionId}:${session.generation}`;
        let archiveId = base;
        let suffix = 1;
        while (Object.hasOwn(placement.inactive, archiveId)) {
            suffix += 1;
            archiveId = `${base}:${suffix}`;
        }
        placement.inactive[archiveId] = {
            archiveId,
            sessionId,
            generation: session.generation,
            scope: cloneJson(session.scope),
            reason,
            preserved: {
                pendingPromotion: session.pendingPromotion === null ? null : cloneJson(session.pendingPromotion),
                pendingRetirements: cloneJson(session.pendingRetirements),
            },
            issues: [
                ...cloneJson(session.unresolved),
                { generation: session.generation, reason, at: now },
            ],
            archivedAt: now,
        };
        delete placement.sessions[sessionId];
    }
    getBindings() {
        return cloneJson(this.bindings);
    }
    getPlacement(sessionId) {
        const session = this.placement?.sessions[sessionId];
        return session === undefined ? undefined : cloneJson(session);
    }
    getInFlight() {
        return this.placement === null ? [] : cloneJson(this.placement.inFlight);
    }
    getPlacementRevision() {
        return this.placement?.revision ?? 0;
    }
    getPlacementStatus() {
        return this.placementStatus;
    }
    isReadable() {
        return this.loaded && this.storeReadable && !this.frozen && !this.superseded;
    }
    isPersistFenced(sessionId) {
        if (this.globalFence !== undefined)
            return true;
        return sessionId !== undefined && this.sessionFences.has(sessionId);
    }
    async waitForPersistFence(sessionId) {
        while (true) {
            const pending = [];
            if (this.globalFence !== undefined)
                pending.push(this.globalFence);
            if (sessionId !== undefined) {
                const own = this.sessionFences.get(sessionId);
                if (own !== undefined)
                    pending.push(own);
            }
            if (pending.length === 0)
                return;
            await Promise.all(pending);
        }
    }
    async commitBinding(input) {
        let frozen;
        try {
            frozen = cloneJson(input);
        }
        catch {
            return fail('invalid', 'binding commit input is not JSON-serializable');
        }
        return await this.enqueue(frozen.sessionId, async () => await this.commitBindingNow(frozen));
    }
    async updatePlacement(input) {
        let frozen;
        try {
            frozen = cloneJson(input);
        }
        catch {
            return fail('invalid', 'placement update input is not JSON-serializable');
        }
        return await this.enqueue(frozen.sessionId, async () => await this.updatePlacementNow(frozen));
    }
    async updateJournal(input) {
        let frozen;
        try {
            frozen = cloneJson(input);
        }
        catch {
            return fail('invalid', 'journal update input is not JSON-serializable');
        }
        return await this.enqueue(undefined, async () => await this.updateJournalNow(frozen));
    }
    /**
     * Wait for queued writes to settle and report the last accepted operation's
     * caller-visible result. Flush never turns a failure/timeout into success and
     * never creates a write. With no accepted operation it reports current state.
     */
    async flush() {
        if (!this.loaded)
            return fail('not_loaded');
        await this.tail;
        if (this.lastReportedAck !== undefined)
            return { ...this.lastReportedAck };
        if (!this.storeReadable || this.frozen || this.superseded)
            return fail('unavailable');
        return this.successAck();
    }
    close() {
        this.closed = true;
    }
    enqueue(sessionId, task) {
        if (!this.loaded)
            return Promise.resolve(fail('not_loaded'));
        if (this.closed)
            return Promise.resolve(fail('closed'));
        if (this.superseded)
            return Promise.resolve(fail('unavailable', 'binding store was superseded by a newer instance'));
        if (this.frozen)
            return Promise.resolve(fail('unavailable', 'binding store writes are frozen after an unknown rename'));
        const operation = this.tail.then(async () => {
            if (this.superseded)
                return fail('unavailable', 'binding store was superseded before this write ran');
            if (this.frozen)
                return fail('unavailable', 'binding store writes are frozen after an unknown rename');
            try {
                return await task();
            }
            catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                return fail('write_failed', detail);
            }
        });
        this.tail = operation.then(() => undefined, () => undefined);
        if (this.timeoutMs <= 0) {
            return operation.then((ack) => {
                this.lastReportedAck = ack;
                return ack;
            });
        }
        return new Promise((resolve) => {
            let settled = false;
            const timer = setTimeout(() => {
                if (settled)
                    return;
                settled = true;
                this.addFence(sessionId, operation);
                const ack = fail('timeout');
                this.lastReportedAck = ack;
                resolve(ack);
            }, this.timeoutMs);
            void operation.then((ack) => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                this.lastReportedAck = ack;
                resolve(ack);
            });
        });
    }
    addFence(sessionId, operation) {
        const settled = operation.then(() => undefined, () => undefined);
        if (sessionId === undefined) {
            const fence = settled.then(() => {
                if (this.globalFence === fence)
                    this.globalFence = undefined;
            });
            this.globalFence = fence;
            return;
        }
        const fence = settled.then(() => {
            if (this.sessionFences.get(sessionId) === fence)
                this.sessionFences.delete(sessionId);
        });
        this.sessionFences.set(sessionId, fence);
    }
    successAck(metadata = {}) {
        const session = metadata.sessionId !== undefined && this.placement !== null
            ? this.placement.sessions[metadata.sessionId]
            : undefined;
        return {
            ok: true,
            ...metadata.sessionId === undefined ? {} : { sessionId: metadata.sessionId },
            ...metadata.binding === undefined ? {} : {
                bindingThreadId: metadata.binding.threadId,
                bindingLastTurnId: metadata.binding.lastTurnId,
            },
            placementRevision: this.placement?.revision ?? null,
            sessionRevision: session?.revision ?? null,
            placementGeneration: session?.generation ?? null,
            fileRevision: this.fileRevision,
            persistedAt: this.nowFn(),
        };
    }
    validatePlacementForWrite(placement, bindings) {
        return isPersistedPlacement(placement) && placementMatchesBindings(placement, bindings);
    }
    applyJournal(placement, edit) {
        if (edit === undefined)
            return undefined;
        if (!isJournalEdit(edit))
            return 'invalid';
        if (edit.removeToken !== undefined) {
            const index = placement.inFlight.findIndex(entry => entry.token === edit.removeToken);
            if (index < 0)
                return 'stale';
            if (edit.removeExpected !== undefined
                && !sameInFlightOperation(placement.inFlight[index], edit.removeExpected))
                return 'stale';
            placement.inFlight.splice(index, 1);
        }
        if (edit.add !== undefined) {
            const operation = cloneJson(edit.add);
            if (placement.inFlight.some(entry => entry.token === operation.token))
                return 'stale';
            if (operation.kind === 'move') {
                if (placement.inFlight.some(entry => entry.kind === 'move' && entry.threadId === operation.threadId)) {
                    return 'stale';
                }
            }
            else if (placement.inFlight.some(entry => entry.kind === 'create'
                && entry.sectionName === operation.sectionName)) {
                return 'stale';
            }
            placement.inFlight.push(operation);
        }
        return undefined;
    }
    async inspectRenameOutcome(intended, previous, detail) {
        try {
            const current = await this.io.readFile(this.filePath, 'utf8');
            if (current === intended)
                return { ok: true };
            if (previous !== undefined && current === previous)
                return { ok: false, code: 'write_failed', detail };
            return {
                ok: false,
                code: 'unknown',
                detail: `rename failed (${detail}) and readback matches neither previous nor intended document`,
            };
        }
        catch (error) {
            const code = error?.code;
            if (code === 'ENOENT' && previous === undefined)
                return { ok: false, code: 'write_failed', detail };
            const readDetail = error instanceof Error ? error.message : String(error);
            return {
                ok: false,
                code: 'unknown',
                detail: `rename failed (${detail}) and authoritative readback also failed (${readDetail})`,
            };
        }
    }
    async writeDocument(document) {
        const target = this.filePath;
        this.tempSeq += 1;
        const temp = `${target}.${process.pid}.${this.tempSeq}.tmp`;
        const data = `${JSON.stringify(document, null, 2)}\n`;
        try {
            await this.io.mkdir(dirname(target), { recursive: true });
            await this.io.writeFile(temp, data, { encoding: 'utf8', mode: 0o600 });
        }
        catch (error) {
            try {
                await this.io.rm(temp, { force: true });
            }
            catch { /* best-effort temp cleanup */ }
            const detail = error instanceof Error ? error.message : String(error);
            return { ok: false, code: 'write_failed', detail };
        }
        try {
            await this.io.rename(temp, target);
            this.lastWrittenText = data;
            return { ok: true };
        }
        catch (error) {
            try {
                await this.io.rm(temp, { force: true });
            }
            catch { /* best-effort temp cleanup */ }
            const detail = error instanceof Error ? error.message : String(error);
            const outcome = await this.inspectRenameOutcome(data, this.lastWrittenText, detail);
            if (outcome.ok)
                this.lastWrittenText = data;
            return outcome;
        }
    }
    async persistAndPublish(nextBindings, nextPlacement, metadata) {
        const document = { v: FORMAT_VERSION, bindings: nextBindings };
        if (nextPlacement !== null)
            document.placement = nextPlacement;
        else if (this.hasRawPlacement)
            document.placement = this.rawPlacement;
        const written = await this.writeDocument(document);
        if (!written.ok) {
            if (written.code === 'unknown')
                this.frozen = true;
            return fail(written.code, written.detail, this.placement?.revision);
        }
        this.bindings = nextBindings;
        if (nextPlacement !== null) {
            this.placement = nextPlacement;
            this.placementStatus = 'valid';
            this.rawPlacement = undefined;
            this.hasRawPlacement = false;
        }
        else if (this.hasRawPlacement) {
            this.placement = null;
        }
        else {
            this.placement = null;
            this.placementStatus = 'missing';
        }
        this.fileRevision += 1;
        return this.successAck(metadata);
    }
    async commitBindingNow(input) {
        if (!this.storeReadable)
            return fail('unavailable');
        if (typeof input.sessionId !== 'string' || input.sessionId.length === 0 || !isPersistedBinding(input.binding)) {
            return fail('invalid', 'sessionId and binding are required');
        }
        const sessionId = input.sessionId;
        const binding = canonicalBinding(input.binding);
        const currentPlacement = this.placement;
        const existing = currentPlacement?.sessions[sessionId];
        if (input.placement !== undefined) {
            if (this.placementStatus === 'invalid' || this.placementStatus === 'unknown_version'
                || this.placementStatus === 'read_failed')
                return fail('unavailable');
            if (!isPlacementSession(input.placement))
                return fail('invalid', 'invalid placement session');
            const nextSession = cloneJson(input.placement);
            if (nextSession.target.threadId !== binding.threadId || nextSession.target.lastTurnId !== binding.lastTurnId) {
                return fail('invalid', 'placement target does not match binding');
            }
            if (existing === undefined) {
                if (input.expectedPlacement !== null || nextSession.revision !== 1)
                    return fail('stale');
                if (nextSession.generation !== 1)
                    return fail('invalid', 'first managed placement must use generation 1');
            }
            else {
                if (input.expectedPlacement === undefined || input.expectedPlacement === null)
                    return fail('stale');
                if (!isPlacementRevision(input.expectedPlacement)
                    || input.expectedPlacement.revision !== existing.revision
                    || input.expectedPlacement.generation !== existing.generation)
                    return fail('stale');
                if (nextSession.revision !== existing.revision + 1)
                    return fail('invalid', 'session revision must advance by one');
                if (!isScopeCompatible(existing.scope, nextSession.scope))
                    return fail('invalid', 'placement scope is immutable');
                const sameThread = nextSession.target.threadId === existing.target.threadId;
                if (sameThread ? nextSession.generation !== existing.generation
                    : nextSession.generation !== existing.generation + 1) {
                    return fail('invalid', 'placement generation transition is invalid');
                }
            }
            if (existing !== undefined && existing.status === 'suspended' && nextSession.status === 'active') {
                return fail('invalid', 'a suspended placement cannot be resumed automatically');
            }
            const nextPlacement = currentPlacement === null ? emptyPlacement() : cloneJson(currentPlacement);
            nextPlacement.sessions[sessionId] = nextSession;
            nextPlacement.revision = (currentPlacement?.revision ?? 0) + 1;
            const journalError = this.applyJournal(nextPlacement, input.journal);
            if (journalError !== undefined)
                return fail(journalError, undefined, currentPlacement?.revision);
            const nextBindings = { ...this.bindings, [sessionId]: binding };
            if (!this.validatePlacementForWrite(nextPlacement, nextBindings)) {
                return fail('invalid', 'placement/binding snapshot invariant failed');
            }
            return await this.persistAndPublish(nextBindings, nextPlacement, { sessionId, binding });
        }
        if (existing !== undefined)
            return fail('invalid', 'existing placement must be updated with the binding');
        if (input.expectedPlacement !== undefined && input.expectedPlacement !== null)
            return fail('stale');
        const nextBindings = { ...this.bindings, [sessionId]: binding };
        if (input.journal !== undefined) {
            if (this.placementStatus === 'invalid' || this.placementStatus === 'unknown_version'
                || this.placementStatus === 'read_failed')
                return fail('unavailable');
            const nextPlacement = currentPlacement === null ? emptyPlacement() : cloneJson(currentPlacement);
            nextPlacement.revision = (currentPlacement?.revision ?? 0) + 1;
            const journalError = this.applyJournal(nextPlacement, input.journal);
            if (journalError !== undefined)
                return fail(journalError, undefined, currentPlacement?.revision);
            if (!this.validatePlacementForWrite(nextPlacement, nextBindings))
                return fail('invalid');
            return await this.persistAndPublish(nextBindings, nextPlacement, { sessionId, binding });
        }
        return await this.persistAndPublish(nextBindings, currentPlacement === null ? null : cloneJson(currentPlacement), {
            sessionId,
            binding,
        });
    }
    async updatePlacementNow(input) {
        if (!this.storeReadable)
            return fail('unavailable');
        if (this.placementStatus !== 'valid' || this.placement === null)
            return fail('stale');
        if (typeof input.sessionId !== 'string' || input.sessionId.length === 0 || !isPlacementSession(input.placement)) {
            return fail('invalid');
        }
        const currentPlacement = this.placement;
        const existing = currentPlacement.sessions[input.sessionId];
        if (existing === undefined)
            return fail('stale');
        if (!isPlacementRevision(input.expectedPlacement)
            || input.expectedPlacement.revision !== existing.revision
            || input.expectedPlacement.generation !== existing.generation)
            return fail('stale');
        const nextSession = cloneJson(input.placement);
        if (nextSession.revision !== existing.revision + 1)
            return fail('invalid', 'session revision must advance by one');
        if (nextSession.generation !== existing.generation)
            return fail('invalid', 'placement-only update cannot change generation');
        if (!sameTarget(nextSession.target, existing.target)) {
            return fail('invalid', 'placement-only update cannot change target');
        }
        if (existing.status === 'suspended' && nextSession.status === 'active') {
            return fail('invalid', 'a suspended placement cannot be resumed automatically');
        }
        if (!isScopeCompatible(existing.scope, nextSession.scope))
            return fail('invalid', 'placement scope is immutable');
        const binding = this.bindings[input.sessionId];
        if (binding === undefined || nextSession.target.threadId !== binding.threadId
            || nextSession.target.lastTurnId !== binding.lastTurnId)
            return fail('invalid', 'placement target does not match binding');
        const nextPlacement = cloneJson(currentPlacement);
        nextPlacement.sessions[input.sessionId] = nextSession;
        nextPlacement.revision = currentPlacement.revision + 1;
        const journalError = this.applyJournal(nextPlacement, input.journal);
        if (journalError !== undefined)
            return fail(journalError, undefined, currentPlacement.revision);
        if (!this.validatePlacementForWrite(nextPlacement, this.bindings))
            return fail('invalid');
        const metadata = { sessionId: input.sessionId };
        if (binding !== undefined)
            metadata.binding = binding;
        return await this.persistAndPublish(this.bindings, nextPlacement, metadata);
    }
    async updateJournalNow(input) {
        if (!this.storeReadable)
            return fail('unavailable');
        if (this.placementStatus === 'invalid' || this.placementStatus === 'unknown_version'
            || this.placementStatus === 'read_failed')
            return fail('unavailable');
        if (!isJournalEdit(input.journal))
            return fail('invalid', 'journal edit is required');
        const currentPlacement = this.placement;
        const nextPlacement = currentPlacement === null ? emptyPlacement() : cloneJson(currentPlacement);
        nextPlacement.revision = (currentPlacement?.revision ?? 0) + 1;
        const journalError = this.applyJournal(nextPlacement, input.journal);
        if (journalError !== undefined)
            return fail(journalError, undefined, currentPlacement?.revision);
        if (!this.validatePlacementForWrite(nextPlacement, this.bindings))
            return fail('invalid');
        return await this.persistAndPublish(this.bindings, nextPlacement, {});
    }
}
