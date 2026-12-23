import { parseRemoteCatalogView, sameCatalogEvidence } from './settings-catalog-client.js';
import { catalogSets } from './settings-controller.js';
export const FIXED_DELEGATION_TOOL = Object.freeze({ id: 'tool-subagent-codex-local', plugin: '@deepseek-ai/dsh-tool-subagent', provider: 'spawn', toolName: 'subagent_codex_local', preset: 'codex-agent', agentProvider: 'codex-cli' });
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonempty = (v) => typeof v === 'string' && v.length > 0 && v.trim() === v;
const READ_ONLY_FIELDS = ['provider', 'maxTokens', 'preset', 'tools'];
/** Verify the runtime-effective fixed delegation tool row; the YAML template alone is never proof. */
export function inspectEffectiveFixedTool(rows, registration) {
    if (!Array.isArray(rows))
        return { ok: false, reason: 'missing-tool-rows' };
    const fixed = rows.filter(r => isRecord(r) && r['id'] === FIXED_DELEGATION_TOOL.id);
    if (fixed.length === 0)
        return { ok: false, reason: 'missing-fixed-tool-row' };
    if (fixed.length !== 1)
        return { ok: false, reason: 'duplicate-fixed-tool-rows' };
    const row = fixed[0];
    if (!isRecord(row) || row['id'] !== FIXED_DELEGATION_TOOL.id || row['name'] !== FIXED_DELEGATION_TOOL.plugin)
        return { ok: false, reason: 'tool-identity-mismatch' };
    const config = row['config'];
    if (!isRecord(config))
        return { ok: false, reason: 'tool-config-missing' };
    const options = config['agentOptions'];
    if (!isRecord(options))
        return { ok: false, reason: 'agent-options-missing' };
    if (config['provider'] !== FIXED_DELEGATION_TOOL.provider || config['toolName'] !== FIXED_DELEGATION_TOOL.toolName || config['agentPreset'] !== FIXED_DELEGATION_TOOL.preset || config['modelSelection'] !== false || config['modelDiscovery'] !== false || options['provider'] !== FIXED_DELEGATION_TOOL.agentProvider)
        return { ok: false, reason: 'tool-config-contract-mismatch' };
    for (const key of ['model', 'reasoningEffort'])
        if (Object.hasOwn(options, key) && typeof options[key] !== 'string')
            return { ok: false, reason: `dynamic-${key}-unprovable` };
    if (registration === undefined || registration === null || typeof registration !== 'object')
        return { ok: false, reason: 'registration-unverified' };
    if (registration.active !== true || registration.reloaded !== true || registration.toolRegistered !== true)
        return { ok: false, reason: 'tool-registration-unverified' };
    if (!Array.isArray(registration.registeredPresets) || !registration.registeredPresets.includes(FIXED_DELEGATION_TOOL.preset))
        return { ok: false, reason: 'preset-registration-unverified' };
    const agentRoute = Array.isArray(registration.registeredRoutes) && registration.registeredRoutes.some(r => r?.provider === FIXED_DELEGATION_TOOL.agentProvider && r?.mode === 'chat' && r.builtin === true);
    if (!agentRoute)
        return { ok: false, reason: 'agent-route-registration-unverified' };
    return { ok: true, row: structuredClone(row), options: structuredClone(options), evidence: { source: typeof registration.source === 'string' && registration.source.length > 0 ? registration.source : 'runtime-unlabelled' } };
}
export function deriveDelegationCandidates(rawView, models, previousView) {
    const parsed = parseRemoteCatalogView(rawView);
    if (parsed === undefined)
        return { ok: false, reason: 'catalog-dto-invalid', candidates: [] };
    const trusted = (v) => v !== undefined && v.snapshot.status === 'ready' && v.snapshot.complete === true && v.snapshot.fresh === true && v.snapshot.failure === undefined && v.routeState !== undefined && v.routeState.registered.some(r => r.provider === FIXED_DELEGATION_TOOL.agentProvider && r.mode === 'chat' && r.builtin === true);
    if (!trusted(parsed))
        return { ok: false, reason: 'catalog-route-registration-or-evidence-untrusted', candidates: [] };
    if (previousView !== undefined && !trusted(previousView))
        return { ok: false, reason: 'previous-catalog-evidence-untrusted', candidates: [] };
    if (previousView !== undefined && !sameCatalogEvidence(previousView, parsed))
        return { ok: false, reason: 'catalog-evidence-changed', candidates: [] };
    const snapshot = parsed.snapshot;
    if (snapshot.status !== 'ready')
        return { ok: false, reason: `catalog-status-${snapshot.status}-untrusted`, candidates: [] };
    if (snapshot.complete !== true || snapshot.fresh !== true || snapshot.failure !== undefined)
        return { ok: false, reason: 'catalog-incomplete-stale-or-failed', candidates: [] };
    if (snapshot.visibleRows.length === 0)
        return { ok: false, reason: 'catalog-no-visible-models', candidates: [] };
    const sets = catalogSets(snapshot, models);
    if (!sets.usableForConversion || sets.enabled === 'invalid')
        return { ok: false, reason: models === undefined ? 'catalog-scope-unusable' : (Array.isArray(models) && models.length === 0 ? 'catalog-scope-unusable' : 'invalid-model-scope'), candidates: [] };
    const ids = sets.confirmedIds;
    const candidates = [];
    for (const row of snapshot.visibleRows) {
        if (!ids.includes(row.id))
            continue;
        if (row.efforts.length === 0 || !row.efforts.includes(row.defaultEffort))
            return { ok: false, reason: 'catalog-row-no-trusted-default-effort', candidates: [] };
        candidates.push({ id: row.id, name: row.name, efforts: [...row.efforts], defaultEffort: row.defaultEffort });
    }
    if (candidates.length === 0)
        return { ok: false, reason: 'empty-candidate-intersection', candidates: [] };
    return { ok: true, candidates, evidence: { instanceId: snapshot.instanceId, sourceEpoch: snapshot.sourceEpoch, snapshotGeneration: snapshot.snapshotGeneration } };
}
export function inspectDelegationSelection(agentOptions, candidates) {
    const raw = structuredClone(agentOptions ?? {});
    if (!nonempty(raw.model))
        return { ok: false, status: 'unconfigured', reason: 'model-missing', raw };
    const chosen = candidates.find(c => c.id === raw.model);
    if (chosen === undefined)
        return { ok: false, status: 'disabled-or-unavailable', reason: 'model-not-in-candidates', raw };
    if (!Object.hasOwn(raw, 'reasoningEffort') || raw.reasoningEffort === undefined)
        return { ok: true, status: 'auto', effort: 'auto', keyOmitted: true, raw };
    if (typeof raw.reasoningEffort !== 'string' || !chosen.efforts.includes(raw.reasoningEffort))
        return { ok: false, status: 'invalid-effort', reason: 'effort-not-declared', raw };
    return { ok: true, status: 'explicit', effort: raw.reasoningEffort, keyOmitted: false, raw };
}
export function previewDelegationSelection(agentOptions, model, intent, candidates) {
    const chosen = candidates.find(c => c.id === model);
    if (chosen === undefined)
        return { ok: false, reason: 'model-not-in-candidates', preview: structuredClone(agentOptions ?? {}) };
    const base = structuredClone(agentOptions ?? {});
    const preview = structuredClone(base);
    if (intent?.kind === 'auto')
        delete preview.reasoningEffort;
    else if (intent?.kind === 'explicit') {
        if (!nonempty(intent.effort) || !chosen.efforts.includes(intent.effort))
            return { ok: false, reason: 'effort-not-declared', preview: base, suggestion: 'ask-user-to-confirm-auto' };
        preview.reasoningEffort = intent.effort;
    }
    else if (intent?.kind === 'keep-effort') {
        if (typeof base.reasoningEffort === 'string' && !chosen.efforts.includes(base.reasoningEffort))
            return { ok: false, reason: 'current-effort-incompatible-with-model', preview: base, suggestion: 'ask-user-to-confirm-auto' };
    }
    else
        return { ok: false, reason: 'invalid-preview-intent', preview: base };
    preview.model = model;
    const changedKeys = ['model', 'reasoningEffort'].filter(k => { const had = Object.hasOwn(base, k); const has = Object.hasOwn(preview, k); return had !== has || (had && !Object.is(base[k], preview[k])); });
    return { ok: true, preview, changedKeys: [...changedKeys] };
}
/** Combined read-only view; explicit runtime tool/preset evidence is required separately from catalog DTO. */
export function delegationDefaultsReadOnlyView(input) {
    const tool = inspectEffectiveFixedTool(input.rows, input.registration);
    if (!tool.ok)
        return { ok: false, reason: tool.reason };
    const derived = deriveDelegationCandidates(input.rawView, input.models, input.previousView);
    if (!derived.ok)
        return { ok: false, reason: derived.reason };
    const selection = inspectDelegationSelection(tool.options, derived.candidates);
    return { ok: true, toolEvidence: tool.evidence, catalogEvidence: derived.evidence, candidates: derived.candidates, selection };
}
