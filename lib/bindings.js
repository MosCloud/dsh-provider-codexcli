/**
 * The thread bindings, kept across process restarts.
 *
 * A codex thread outlives this process, so the binding that names it should too. A v2
 * binding also carries a digest of the exact canonical history frontier it represents and
 * the digest of the assistant answer that closed the last successful turn. The file never
 * contains conversation plaintext; only SHA-256-derived fingerprints and ids/counters.
 * Writes are atomic and readable only by the owner.
 *
 * @module dsh-provider-codexcli/bindings
 */
import { createHash } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
/** Persisted format version; v1 records are intentionally ignored. */
export const FORMAT_VERSION = 2;
const FRONTIER_FORMAT = 'dsh-provider-codexcli:history:v2';
const PROJECTED_FRONTIER_FORMAT = 'dsh-provider-codexcli:history:v3';
const MESSAGE_FORMAT = 'dsh-provider-codexcli:message:v2';
const SHA256_HEX = /^[0-9a-f]{64}$/;
function canonicalJson(value) {
    if (value === null)
        return 'null';
    if (typeof value === 'string' || typeof value === 'boolean')
        return JSON.stringify(value);
    if (typeof value === 'number') {
        if (!Number.isFinite(value))
            throw new TypeError('canonical history cannot contain non-finite numbers');
        return JSON.stringify(value);
    }
    if (Array.isArray(value))
        return `[${value.map(canonicalJson).join(',')}]`;
    if (typeof value === 'object') {
        const record = value;
        const keys = Object.keys(record).filter(key => record[key] !== undefined).sort();
        return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
    }
    throw new TypeError('canonical history can only contain JSON values');
}
function textOf(message) {
    const parts = [];
    for (const block of message.content) {
        if (typeof block === 'object' && block !== null && block.type === 'text') {
            const text = block.text;
            if (typeof text === 'string')
                parts.push(text);
        }
    }
    return parts.join('\n');
}
function leadingSystemCount(messages) {
    let index = 0;
    while (index < messages.length && messages[index]?.role === 'system')
        index += 1;
    return index;
}
function foldedBaseInstructions(options) {
    const parts = [];
    if (typeof options.system === 'string' && options.system.length > 0)
        parts.push(options.system);
    for (const message of options.messages) {
        if (message.role !== 'system')
            break;
        const text = textOf(message);
        if (text.length > 0)
            parts.push(text);
    }
    return parts.join('\n\n');
}
/**
 * Canonical digest of the history represented to Codex before the assistant answer.
 *
 * Leading system messages (and `system`) fold into base instructions; all remaining
 * messages keep role and complete content-block order. Message ids, timestamps, sources
 * and replay metadata are deliberately not part of the encoding. Object keys are sorted
 * so equivalent JSON objects hash identically regardless of insertion order.
 */
export function historyDigest(options) {
    const leading = leadingSystemCount(options.messages);
    const body = options.messages.slice(leading).map(message => ({
        role: message.role,
        content: message.content,
    }));
    const encoded = canonicalJson({
        format: FRONTIER_FORMAT,
        baseInstructions: foldedBaseInstructions(options),
        messages: body,
    });
    return createHash('sha256').update(encoded, 'utf8').digest('hex');
}
/**
 * Preflight the raw request for non-finite/unsupported JSON values without
 * deriving the v3 frontier from raw presentation data.
 */
export function assertHistoryEncodable(options) {
    canonicalJson({ system: options.system, messages: options.messages });
}
/**
 * Canonical digest of a v3 projected conversation frontier.
 *
 * The enclosing binding store/container version stays unchanged; this digest
 * format is versioned in its own hash input so old v2 records simply fail the
 * prefix check and rebuild through the normal lifecycle. Pure-text messages keep
 * their existing `{role,text}` encoding; user messages containing images add an
 * ordered `parts` array of stable text/image identities and geometry.
 */
export function projectedHistoryDigest(baseInstructions, messages, policyVersion) {
    const encoded = canonicalJson({
        format: PROJECTED_FRONTIER_FORMAT,
        policyVersion,
        baseInstructions,
        messages: messages.map(message => {
            if (message.role === 'tool') {
                return {
                    role: 'tool',
                    text: message.text,
                    toolCallId: message.toolCallId ?? '',
                    isError: message.isError === true,
                };
            }
            if (message.role === 'user' && message.parts !== undefined
                && message.parts.some(part => part.type === 'image')) {
                return {
                    role: 'user',
                    text: message.text,
                    parts: message.parts.map(part => part.type === 'text'
                        ? { type: 'text', text: part.text }
                        : {
                            type: 'image',
                            attachmentId: part.attachmentId,
                            mediaType: part.mediaType,
                            width: part.width,
                            height: part.height,
                            bytes: part.bytes,
                            ...part.offloaded === true ? { offloaded: true } : {},
                        }),
                };
            }
            // Pure-text message encoding is unchanged from the existing v3 format.
            return { role: message.role, text: message.text };
        }),
    });
    return createHash('sha256').update(encoded, 'utf8').digest('hex');
}
/** Digest of one message's role and complete content blocks. */
export function messageDigest(message) {
    const encoded = canonicalJson({
        format: MESSAGE_FORMAT,
        role: message.role,
        content: message.content,
    });
    return createHash('sha256').update(encoded, 'utf8').digest('hex');
}
/** Digest of the exact single-block assistant answer produced by this route. */
export function assistantDigest(text) {
    return messageDigest({ role: 'assistant', content: [{ type: 'text', text }] });
}
/** Runtime shape check for a v2 binding coming from disk or import. */
export function isPersistedBinding(value) {
    if (value === null || typeof value !== 'object')
        return false;
    const entry = value;
    return typeof entry.threadId === 'string' && entry.threadId.length > 0
        && typeof entry.frontierMessageCount === 'number'
        && Number.isInteger(entry.frontierMessageCount) && entry.frontierMessageCount >= 0
        && typeof entry.frontierDigest === 'string' && SHA256_HEX.test(entry.frontierDigest)
        && typeof entry.lastAnswerDigest === 'string' && SHA256_HEX.test(entry.lastAnswerDigest)
        && typeof entry.lastTurnId === 'string' && entry.lastTurnId.length > 0
        && typeof entry.lastUsed === 'number' && Number.isFinite(entry.lastUsed);
}
/**
 * Merge newly committed snapshots into a cumulative record.
 *
 * Records already in `target` are retained when an adapter no longer has a session in
 * memory (for example after a maxThreads recycle); a newer committed snapshot for the
 * same session replaces it. Invalid incoming values are ignored.
 */
export function mergeBindings(target, incoming) {
    for (const [sessionId, value] of Object.entries(incoming)) {
        if (!isPersistedBinding(value))
            continue;
        target[sessionId] = {
            threadId: value.threadId,
            frontierMessageCount: value.frontierMessageCount,
            frontierDigest: value.frontierDigest,
            lastAnswerDigest: value.lastAnswerDigest,
            lastTurnId: value.lastTurnId,
            lastUsed: value.lastUsed,
        };
    }
}
/**
 * Where the record lives.
 *
 * Under the harness home rather than the codex home: this is plugin state, and the codex
 * directory belongs to the CLI.
 */
export function bindingsPath() {
    return process.env.DSH_CODEXCLI_BINDINGS ?? join(homedir(), '.dsh', 'codex-cli-bindings.json');
}
/**
 * Read the record, dropping anything unusable.
 *
 * A missing, unreadable or malformed file is not an error: it means "no bindings". A v1
 * record is intentionally ignored as a whole; there is no fuzzy migration.
 * Idle time never invalidates a valid binding; callers still verify the live thread/digest.
 * @returns valid persisted bindings.
 */
export async function loadBindings(_now = Date.now()) {
    let raw;
    try {
        raw = await readFile(bindingsPath(), 'utf8');
    }
    catch {
        return {};
    }
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch {
        return {};
    }
    if (parsed === null || typeof parsed !== 'object')
        return {};
    const record = parsed;
    if (record.v !== FORMAT_VERSION)
        return {};
    if (record.bindings === null || typeof record.bindings !== 'object')
        return {};
    const out = {};
    for (const [sessionId, value] of Object.entries(record.bindings)) {
        if (!isPersistedBinding(value))
            continue;
        out[sessionId] = {
            threadId: value.threadId,
            frontierMessageCount: value.frontierMessageCount,
            frontierDigest: value.frontierDigest,
            lastAnswerDigest: value.lastAnswerDigest,
            lastTurnId: value.lastTurnId,
            lastUsed: value.lastUsed,
        };
    }
    return out;
}
/**
 * Replace the record with `bindings`.
 *
 * Written to a sibling and renamed over the target, so a concurrent reader never sees a
 * half-written file. Two writers racing means the later one wins whole, which costs at
 * most the other's bindings — each of those then starts a fresh thread, the same
 * fallback a missing file gets.
 * @param bindings - the record to keep.
 */
export async function saveBindings(bindings) {
    const target = bindingsPath();
    try {
        mkdirSync(dirname(target), { recursive: true });
    }
    catch {
        return;
    }
    const temp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
        await writeFile(temp, `${JSON.stringify({ v: FORMAT_VERSION, bindings }, null, 2)}\n`, { mode: 0o600 });
        await rename(temp, target);
    }
    catch {
        // A record that cannot be written only costs a cold start next time.
    }
}
