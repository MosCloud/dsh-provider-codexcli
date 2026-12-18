/** Pure refresh protocol decisions. No timers, Remote or storage access. */
export const refreshMarkerKey = (ns, token) => `dsh-codexcli-refresh:${ns}:${token}`;
export function parseMarker(raw) {
    if (raw === null || typeof raw !== 'object')
        return undefined;
    const value = raw;
    if (typeof value.ns !== 'string' || value.ns.trim().length === 0 || value.ns !== value.ns.trim())
        return undefined;
    if (typeof value.token !== 'number' || !Number.isSafeInteger(value.token) || value.token <= 0)
        return undefined;
    if (typeof value.started !== 'number' || !Number.isFinite(value.started) || value.started <= 0)
        return undefined;
    if (!Array.isArray(value.previousModels) || !value.previousModels.every(id => typeof id === 'string' && id.length > 0 && id.trim() === id))
        return undefined;
    if (new Set(value.previousModels).size !== value.previousModels.length)
        return undefined;
    return { ns: value.ns, token: value.token, previousModels: [...value.previousModels], started: value.started };
}
/**
 * Legacy v0.2.2 marker: `{ models, token }` under `dsh-codexcli.pending.<ns>`.
 * Its token was `Date.now()+Math.random()` and may be fractional, so it must
 * never pass through the strict new-format parser. Decode conservatively and
 * preserve the exact token for equality against Host refreshToken.
 */
export function parseLegacyMarker(raw, ns, now = Date.now()) {
    if (raw === null || typeof raw !== 'object' || ns.trim().length === 0)
        return undefined;
    const value = raw;
    if (typeof value.token !== 'number' || !Number.isFinite(value.token) || value.token <= 0)
        return undefined;
    // v0.2.2 wrote `models: []` for an All-mode refresh; an empty previous
    // selection is a valid legacy marker and restores to All once verified.
    if (!Array.isArray(value.models))
        return undefined;
    if (!value.models.every(id => typeof id === 'string' && id.length > 0 && id.trim() === id))
        return undefined;
    if (new Set(value.models).size !== value.models.length)
        return undefined;
    return { ns, token: value.token, previousModels: [...value.models], started: now };
}
/** The only refresh write that is atomic: temporary [] and ownership token together. */
export function liftOps(token) {
    if (!Number.isSafeInteger(token) || token <= 0)
        throw new RangeError('refresh token must be a positive safe integer');
    return [{ op: 'set', path: ['models'], value: [] }, { op: 'set', path: ['refreshToken'], value: token }];
}
export function decideRestore(snapshot, marker) {
    if (snapshot.ns !== marker.ns)
        return { kind: 'keep', reason: 'wrong-namespace' };
    if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0)
        return { kind: 'keep', reason: 'invalid-revision' };
    if (snapshot.writable !== true)
        return { kind: 'keep', reason: 'readonly' };
    if (snapshot.value.refreshToken !== marker.token)
        return { kind: 'keep', reason: 'foreign-token' };
    if (snapshot.modelsOrigin === 'unset')
        return { kind: 'keep', reason: 'unset-models' };
    if (snapshot.modelsOrigin !== 'explicit')
        return { kind: 'keep', reason: 'unknown-models-origin' };
    const models = snapshot.value.models;
    if (!Array.isArray(models) || !models.every(id => typeof id === 'string' && id.length > 0 && id.trim() === id))
        return { kind: 'keep', reason: 'unexpected-model-state' };
    if (models.length === 0) {
        if (marker.previousModels.length === 0)
            return { kind: 'clear', reason: 'already-restored' };
        return { kind: 'restore', ops: [{ op: 'set', path: ['models'], value: [...marker.previousModels] }], expectedRevision: snapshot.revision };
    }
    if (modelsEqual(models, marker.previousModels))
        return { kind: 'clear', reason: 'already-restored' };
    // The token still matched but another writer installed a nonempty selection.
    // Never overwrite it; release our marker.
    return { kind: 'clear', reason: 'foreign-selection' };
}
function modelsEqual(left, right) {
    return left.length === right.length && left.every((id, index) => id === right[index]);
}
export function describeOutcome(outcome) {
    return [`catalogue:${outcome.catalogue}`, `selection:${outcome.selection}`];
}
