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
import { lstat as fsLstat, mkdir as fsMkdir, open as fsOpen, readFile as fsReadFile, rename as fsRename, rm as fsRm, writeFile as fsWriteFile, } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { FORMAT_VERSION, bindingsPath, isPersistedBinding, } from "./bindings.js";
import { PLACEMENT_VERSION, emptyPlacement, isInFlightPlacementOperation, isPersistedPlacement, isPlacementSession, isScopeCompatible, placementMatchesBindings, } from "./placement.js";
const DEFAULT_IO = {
    readFile: (path, encoding) => fsReadFile(path, encoding),
    mkdir: async (path, options) => await fsMkdir(path, options),
    writeFile: (path, data, options) => fsWriteFile(path, data, options),
    rename: (from, to) => fsRename(from, to),
    rm: (path, options) => fsRm(path, options),
    readFileBytes: path => fsReadFile(path),
    lstat: async (path) => await fsLstat(path),
    openExclusive: async (path, mode) => await fsOpen(path, 'wx', mode),
};
const V1_MODES = new Set(['read-only', 'workspace-write', 'danger-full-access']);
const V1_REQUIRED = ['threadId', 'sentUserMessages', 'awaitingFirstTurn', 'lastUsed'];
const V1_EXTENDED = ['cwd', 'mode'];
/** Strict legacy v1 validator. Expired rows still have to be completely valid. */
export function validateLegacyV1Document(doc) {
    if (doc === null || typeof doc !== 'object' || Array.isArray(doc))
        return { ok: false, reason: 'legacy-v1-document-not-object' };
    const record = doc;
    const keys = Object.keys(record);
    if (keys.length !== 2 || !keys.includes('v') || !keys.includes('bindings'))
        return { ok: false, reason: 'legacy-v1-top-level-shape' };
    if (record.v !== 1 || record.bindings === null || typeof record.bindings !== 'object' || Array.isArray(record.bindings)) {
        return { ok: false, reason: 'legacy-v1-bindings-shape' };
    }
    let rowIndex = 0;
    for (const [sessionId, row] of Object.entries(record.bindings)) {
        rowIndex += 1;
        if (sessionId.length === 0 || row === null || typeof row !== 'object' || Array.isArray(row))
            return { ok: false, reason: `legacy-v1-row-shape:row-${rowIndex}` };
        const value = row;
        const fields = Object.keys(value);
        const extended = fields.includes('cwd') || fields.includes('mode');
        const allowed = [...V1_REQUIRED, ...(extended ? V1_EXTENDED : [])];
        if (fields.length !== allowed.length || !allowed.every(name => fields.includes(name)))
            return { ok: false, reason: `legacy-v1-unknown-or-incomplete-fields:row-${rowIndex}` };
        if (typeof value.threadId !== 'string' || value.threadId.length === 0)
            return { ok: false, reason: `legacy-v1-threadId:row-${rowIndex}` };
        if (typeof value.sentUserMessages !== 'number' || !Number.isSafeInteger(value.sentUserMessages) || value.sentUserMessages < 0)
            return { ok: false, reason: `legacy-v1-sentUserMessages:row-${rowIndex}` };
        if (typeof value.awaitingFirstTurn !== 'boolean')
            return { ok: false, reason: `legacy-v1-awaitingFirstTurn:row-${rowIndex}` };
        if (typeof value.lastUsed !== 'number' || !Number.isSafeInteger(value.lastUsed) || value.lastUsed < 0)
            return { ok: false, reason: `legacy-v1-lastUsed:row-${rowIndex}` };
        if (extended) {
            if (typeof value.cwd !== 'string')
                return { ok: false, reason: `legacy-v1-cwd:row-${rowIndex}` };
            if (typeof value.mode !== 'string' || !V1_MODES.has(value.mode))
                return { ok: false, reason: `legacy-v1-mode:row-${rowIndex}` };
        }
    }
    return { ok: true };
}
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
    storeDiagnostic;
    migrationFailure;
    legacyV1Raw;
    lastWrittenBytes;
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
    /** Load the file once; valid legacy v1 starts empty, malformed input fails closed. */
    async load() {
        if (this.loaded)
            return this.snapshot();
        await this.claimPathOwnership();
        let rawBytes;
        try {
            rawBytes = await this.readBytes(this.filePath);
        }
        catch (error) {
            const code = error?.code;
            if (code !== 'ENOENT') {
                this.storeReadable = false;
                this.storeDiagnostic = `read_failed:${code ?? 'unknown'}`;
                this.placementStatus = 'read_failed';
                this.loaded = true;
                return this.snapshot();
            }
            this.storeDiagnostic = undefined;
            this.loaded = true;
            this.placementStatus = 'missing';
            return this.snapshot();
        }
        let raw;
        try {
            raw = new TextDecoder('utf-8', { fatal: true }).decode(rawBytes);
        }
        catch {
            this.storeReadable = false;
            this.storeDiagnostic = 'invalid-utf8';
            this.placementStatus = 'read_failed';
            this.loaded = true;
            return this.snapshot();
        }
        let parsed;
        try {
            parsed = JSON.parse(raw);
        }
        catch {
            this.storeReadable = false;
            this.storeDiagnostic = 'invalid-json';
            this.placementStatus = 'read_failed';
            this.loaded = true;
            return this.snapshot();
        }
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            this.storeReadable = false;
            this.storeDiagnostic = 'document-not-object';
            this.placementStatus = 'read_failed';
            this.loaded = true;
            return this.snapshot();
        }
        const doc = parsed;
        if (doc.v === 1) {
            const legacy = validateLegacyV1Document(doc);
            if (!legacy.ok) {
                this.storeReadable = false;
                this.storeDiagnostic = legacy.reason;
                this.placementStatus = 'read_failed';
                this.loaded = true;
                return this.snapshot();
            }
            // Valid historical v1: readable, empty live bindings, no synthesized digests,
            // no placement reconstruction. Original bytes wait for first-write preservation.
            this.legacyV1Raw = Buffer.from(rawBytes);
            this.lastWrittenBytes = Buffer.from(rawBytes);
            this.lastWrittenText = raw;
            this.bindings = {};
            this.placement = null;
            this.placementStatus = 'missing';
            this.stackResetForV1();
            this.storeDiagnostic = 'legacy-v1-pending';
            this.loaded = true;
            return this.snapshot();
        }
        if (doc.v !== FORMAT_VERSION || doc.bindings === null || typeof doc.bindings !== 'object'
            || Array.isArray(doc.bindings)) {
            this.storeReadable = false;
            this.storeDiagnostic = typeof doc.v === 'number' && doc.v !== FORMAT_VERSION
                ? `unknown-version:${String(doc.v)}`
                : 'document-shape-invalid';
            this.placementStatus = 'read_failed';
            this.loaded = true;
            return this.snapshot();
        }
        this.lastWrittenText = raw;
        this.lastWrittenBytes = Buffer.from(rawBytes);
        const now = this.nowFn();
        const rawBindings = doc.bindings;
        const live = {};
        const unusable = new Set();
        for (const [sessionId, value] of Object.entries(rawBindings)) {
            if (!isPersistedBinding(value)) {
                unusable.add(sessionId);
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
                const reason = rawBindings[sessionId] === undefined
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
    stackResetForV1() {
        this.hasRawPlacement = false;
        this.rawPlacement = undefined;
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
    async readBytes(path) {
        if (this.io.readFileBytes !== undefined)
            return await this.io.readFileBytes(path);
        return Buffer.from(await this.io.readFile(path, 'utf8'), 'utf8');
    }
    async lstatFile(path) {
        if (this.io.lstat !== undefined)
            return await this.io.lstat(path);
        return await fsLstat(path);
    }
    async openExclusive(path, mode) {
        if (this.io.openExclusive !== undefined)
            return await this.io.openExclusive(path, mode);
        return await fsOpen(path, 'wx', mode);
    }
    legacyBackupPath() {
        return `${this.filePath}.legacy-v1.orig`;
    }
    trustedBackupStat(stat) {
        if (!stat.isFile() || stat.isSymbolicLink())
            return false;
        if ((stat.mode & 0o777) !== 0o600)
            return false;
        if (typeof process.getuid === 'function' && typeof stat.uid === 'number' && stat.uid !== process.getuid())
            return false;
        if (typeof stat.nlink === 'number' && stat.nlink !== 1)
            return false;
        return true;
    }
    async ensureLegacyBackup(original) {
        const backup = this.legacyBackupPath();
        let existed = false;
        try {
            const stat = await this.lstatFile(backup);
            existed = true;
            if (!this.trustedBackupStat(stat))
                return { ok: false, detail: 'legacy backup exists but is not a trusted private regular file' };
            const current = await this.readBytes(backup);
            if (!current.equals(original))
                return { ok: false, detail: 'legacy backup exists with different bytes' };
            return { ok: true };
        }
        catch (error) {
            const code = error?.code;
            if (code !== 'ENOENT')
                return { ok: false, detail: `legacy backup inspection failed: ${code ?? 'unknown'}` };
        }
        if (existed)
            return { ok: false, detail: 'legacy backup inspection failed' };
        try {
            await this.io.mkdir(dirname(backup), { recursive: true });
        }
        catch (error) {
            return { ok: false, detail: 'legacy backup directory failed' };
        }
        let handle;
        try {
            handle = await this.openExclusive(backup, 0o600);
        }
        catch (error) {
            const code = error?.code;
            if (code === 'EEXIST') {
                try {
                    const stat = await this.lstatFile(backup);
                    if (!this.trustedBackupStat(stat))
                        return { ok: false, detail: 'legacy backup exists but is not a trusted private regular file' };
                    const current = await this.readBytes(backup);
                    return current.equals(original) ? { ok: true } : { ok: false, detail: 'legacy backup exists with different bytes' };
                }
                catch {
                    return { ok: false, detail: 'legacy backup exists and could not be verified' };
                }
            }
            return { ok: false, detail: `legacy backup create failed: ${code ?? 'unknown'}` };
        }
        let writeError;
        try {
            await handle.write(original);
            if (typeof handle.sync === 'function')
                await handle.sync();
        }
        catch (error) {
            writeError = error;
        }
        try {
            await handle.close();
        }
        catch (error) {
            writeError ??= error;
        }
        if (writeError !== undefined)
            return { ok: false, detail: 'legacy backup write failed' };
        try {
            const readBack = await this.readBytes(backup);
            if (!readBack.equals(original))
                return { ok: false, detail: 'legacy backup readback differs from original' };
        }
        catch {
            return { ok: false, detail: 'legacy backup readback failed' };
        }
        return { ok: true };
    }
    async verifySourceUnchanged(expected) {
        try {
            const current = await this.readBytes(this.filePath);
            if (expected === undefined)
                return { ok: false, detail: 'binding source appeared before replacement' };
            if (!current.equals(expected))
                return { ok: false, detail: 'binding source changed before replacement' };
            return { ok: true };
        }
        catch (error) {
            const code = error?.code;
            if (code === 'ENOENT' && expected === undefined)
                return { ok: true };
            return { ok: false, detail: `binding source verification failed: ${code ?? 'unknown'}` };
        }
    }
    markMigrationFailure(detail) {
        if (this.migrationFailure === undefined)
            this.migrationFailure = detail;
    }
    snapshot() {
        return {
            bindings: cloneJson(this.bindings),
            placement: this.placement === null ? null : cloneJson(this.placement),
            placementStatus: this.placementStatus,
            storeReadable: this.storeReadable,
            ...(this.storeDiagnostic === undefined ? {} : { storeDiagnostic: this.storeDiagnostic }),
            ...(this.migrationFailure === undefined ? {} : { migrationFailure: this.migrationFailure }),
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
    /** One cloned binding without copying the whole long-lived table. */
    getBinding(sessionId) {
        const binding = this.bindings[sessionId];
        return binding === undefined ? undefined : cloneJson(binding);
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
        return this.loaded && this.storeReadable && this.migrationFailure === undefined && !this.frozen && !this.superseded;
    }
    isPermanentlyFenced() {
        return this.migrationFailure !== undefined || !this.storeReadable;
    }
    getPersistenceDiagnostic() {
        return this.migrationFailure ?? this.storeDiagnostic;
    }
    getMigrationFailure() {
        return this.migrationFailure;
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
        if (!this.storeReadable || this.migrationFailure !== undefined || this.frozen || this.superseded)
            return fail('unavailable', this.getPersistenceDiagnostic());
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
        if (this.migrationFailure !== undefined)
            return Promise.resolve(fail('unavailable', this.migrationFailure));
        const operation = this.tail.then(async () => {
            if (this.superseded)
                return fail('unavailable', 'binding store was superseded before this write ran');
            if (this.frozen)
                return fail('unavailable', 'binding store writes are frozen after an unknown rename');
            if (this.migrationFailure !== undefined)
                return fail('unavailable', this.migrationFailure);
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
            const current = await this.readBytes(this.filePath);
            if (current.equals(intended))
                return { ok: true };
            if (previous !== undefined && current.equals(previous))
                return { ok: false, code: 'write_failed', detail };
            return {
                ok: false,
                code: 'unknown',
                detail: `rename failed (${detail}) and readback matches neither previous nor intended bytes`,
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
        const original = this.legacyV1Raw;
        const migrating = original !== undefined;
        if (original !== undefined) {
            const backup = await this.ensureLegacyBackup(original);
            if (!backup.ok) {
                this.markMigrationFailure(`legacy v1 migration failed: ${backup.detail}`);
                return { ok: false, code: 'write_failed', detail: backup.detail };
            }
        }
        this.tempSeq += 1;
        const temp = `${target}.${process.pid}.${this.tempSeq}.tmp`;
        const data = `${JSON.stringify(document, null, 2)}\n`;
        const dataBytes = Buffer.from(data, 'utf8');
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
            if (migrating)
                this.markMigrationFailure(`legacy v1 migration failed: temporary write failed`);
            return { ok: false, code: 'write_failed', detail };
        }
        if (migrating) {
            const source = await this.verifySourceUnchanged(original);
            if (!source.ok) {
                try {
                    await this.io.rm(temp, { force: true });
                }
                catch { /* best-effort temp cleanup */ }
                this.markMigrationFailure(`legacy v1 migration failed: ${source.detail}`);
                return { ok: false, code: 'write_failed', detail: source.detail };
            }
        }
        try {
            await this.io.rename(temp, target);
            this.lastWrittenText = data;
            this.lastWrittenBytes = dataBytes;
            return { ok: true };
        }
        catch (error) {
            try {
                await this.io.rm(temp, { force: true });
            }
            catch { /* best-effort temp cleanup */ }
            const detail = error instanceof Error ? error.message : String(error);
            const previous = migrating ? original : this.lastWrittenBytes;
            const outcome = await this.inspectRenameOutcome(dataBytes, previous, detail);
            if (outcome.ok) {
                this.lastWrittenText = data;
                this.lastWrittenBytes = dataBytes;
            }
            else if (migrating) {
                this.markMigrationFailure(outcome.code === 'unknown'
                    ? 'legacy v1 migration failed: rename outcome unknown'
                    : 'legacy v1 migration failed: rename failed');
            }
            return outcome;
        }
    }
    async persistAndPublish(nextBindings, nextPlacement, metadata) {
        const document = { v: FORMAT_VERSION, bindings: nextBindings };
        if (nextPlacement !== null)
            document.placement = nextPlacement;
        else if (this.hasRawPlacement)
            document.placement = this.rawPlacement;
        const migrating = this.legacyV1Raw !== undefined;
        const written = await this.writeDocument(document);
        if (!written.ok) {
            if (migrating)
                this.markMigrationFailure(written.code === 'unknown' ? 'legacy v1 migration failed: rename outcome unknown' : 'legacy v1 migration failed: write failed');
            if (written.code === 'unknown')
                this.frozen = true;
            return fail(written.code, written.detail, this.placement?.revision);
        }
        if (migrating) {
            this.legacyV1Raw = undefined;
            this.storeDiagnostic = 'migrated-v2';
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
