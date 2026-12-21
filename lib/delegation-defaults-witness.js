import { assertSameRuntimeEvidenceRead, normalizeRuntimeEntry } from "./delegation-runtime-evidence.js";
import { deriveDelegationCandidates } from "./delegation-defaults-policy.js";
const ABORT = () => Object.assign(new Error('codex-cli: delegation witness cancelled'), { code: 'ABORT_ERR', name: 'AbortError' });
const abortIfNeeded = (guard) => { if (guard?.signal?.aborted === true)
    throw ABORT(); if (guard?.authorized !== undefined && guard.authorized() !== true)
    throw ABORT(); };
const service = (ctx, name) => { if (typeof ctx.get === 'function') {
    try {
        return ctx.get?.(name);
    }
    catch {
        return undefined;
    }
} const direct = ctx[name]; return direct ?? undefined; };
const asArray = (v) => { if (Array.isArray(v))
    return v; if (v !== null && typeof v === 'object' && typeof v[Symbol.iterator] === 'function') {
    try {
        return Array.from(v);
    }
    catch {
        return [];
    }
} return []; };
const entriesOf = (svc) => { try {
    return asArray(svc?.entries?.());
}
catch {
    return [];
} };
const configurationRows = (svc) => { try {
    return asArray(svc?.configuration?.());
}
catch {
    return [];
} };
function capture(ctx, readCatalog, readRouteState, readModels) {
    const loader = service(ctx, 'loader');
    const editor = service(ctx, 'configEditor');
    const tools = service(ctx, 'tools');
    const subagents = service(ctx, 'subagents');
    if (loader === undefined || editor === undefined || typeof loader.entries !== 'function' || typeof editor.entries !== 'function' || typeof editor.configuration !== 'function')
        return { missing: true, reason: 'runtime-services-missing' };
    const loaderEntries = entriesOf(loader);
    const editorEntries = entriesOf(editor);
    const configs = configurationRows(editor);
    const candidates = loaderEntries.filter(e => e !== null && typeof e === 'object' && e.options?.id === 'tool-subagent-codex-local');
    let rows = candidates;
    if (candidates.length === 1) {
        const entry = candidates[0];
        const opt = entry.options;
        if (!editorEntries.includes(entry) || configs.filter(r => r?.entry === entry).length !== 1)
            return { missing: true, reason: 'config-addressability-unverified' };
        const normalized = normalizeRuntimeEntry({ id: opt.id, plugin: opt.name, disabled: entry.disabled === true, fiber: entry.fiber });
        rows = [normalized];
    }
    else if (candidates.length > 1)
        rows = candidates.map((e) => normalizeRuntimeEntry({ id: e?.options?.id, plugin: e?.options?.name, disabled: e?.disabled === true, fiber: e?.fiber }));
    else
        rows = [];
    let tool = { name: 'subagent_codex_local', present: false };
    try {
        const found = tools?.get?.('subagent_codex_local');
        if (found !== undefined && found !== null)
            tool = { name: 'subagent_codex_local', present: true };
    }
    catch { }
    let spawn = { provider: 'spawn', present: false };
    try {
        if (subagents?.getProvider?.('spawn') !== undefined)
            spawn = { provider: 'spawn', present: true };
    }
    catch { }
    const routeRaw = readRouteState();
    let route;
    try {
        route = routeRaw === undefined ? undefined : structuredClone(routeRaw);
    }
    catch {
        route = undefined;
    }
    const snapshot = readCatalog();
    let models;
    try {
        models = readModels();
    }
    catch {
        models = Symbol('unreadable');
    }
    let catalogEvidence;
    let catalogTrusted = false;
    let modelsScope;
    if (snapshot !== undefined && typeof snapshot === 'object') {
        const rawView = { protocolVersion: 1, snapshot: snapshot, ...(route === undefined ? {} : { routeState: route }) };
        const derived = deriveDelegationCandidates(rawView, models);
        if (derived.ok) {
            catalogTrusted = true;
            catalogEvidence = derived.evidence;
            modelsScope = Array.isArray(models) ? [...models] : [];
        }
        else
            catalogTrusted = false;
    }
    const presetService = service(ctx, 'agentPresets');
    const entryRef = candidates.length === 1 ? candidates[0] : undefined;
    const fiberRef = entryRef !== undefined ? entryRef.fiber : undefined;
    return { missing: false, runtime: { entries: rows, tool, spawn, preset: { requestedId: 'codex-agent', resolvedId: undefined }, route, catalogEvidence }, catalogTrusted, modelsScope, modelsReadable: models !== undefined, entryRef, fiberRef, routeRef: route };
}
function waitPreset(preset, id, guard, timeoutMs = 100) {
    return new Promise((resolve) => {
        let done = false;
        let timer;
        const finish = (v) => { if (done)
            return; done = true; if (timer !== undefined)
            clearTimeout(timer); guard?.signal?.removeEventListener('abort', onAbort); resolve(v); };
        const onAbort = () => finish({ error: true });
        if (guard?.signal?.aborted === true || guard?.authorized?.() === false) {
            finish({ error: true });
            return;
        }
        guard?.signal?.addEventListener('abort', onAbort, { once: true });
        timer = setTimeout(() => finish({ error: true }), Math.max(1, timeoutMs));
        let call;
        try {
            if (typeof preset?.resolve !== 'function') {
                finish({ error: true });
                return;
            }
            call = Promise.resolve(preset.resolve(id));
        }
        catch {
            finish({ error: true });
            return;
        }
        call.then((r) => {
            if (done)
                return;
            try {
                const value = r;
                const idValue = value?.id;
                const brokenValue = value?.broken;
                if (typeof idValue !== 'string' || (typeof brokenValue === 'string' && brokenValue.trim().length > 0) || brokenValue === true)
                    finish({ resolvedId: typeof idValue === 'string' ? idValue : undefined, broken: true, error: true });
                else
                    finish({ resolvedId: idValue, broken: false });
            }
            catch {
                finish({ error: true });
            }
        }, () => { if (!done)
            finish({ error: true }); });
    });
}
/** Create ONE optional lifecycle tracker at apply time; does not block activation or read business evidence. */
export function createPresetLifecycleTracker(ctx) {
    if (typeof ctx.inject === 'function') {
        let generation = 0;
        let active = false;
        let child;
        let fiber;
        try {
            fiber = ctx.inject(['agentPresets'], c => { child = c; active = true; generation += 1; try {
                c.effect(() => () => { active = false; generation += 1; child = undefined; });
            }
            catch { } });
        }
        catch { }
        return { external: true, read: () => active && child !== undefined ? service(child, 'agentPresets') : undefined, gen: () => generation, dispose: () => { try {
                fiber?.dispose?.();
            }
            catch { } } };
    }
    let generation = 0;
    let last;
    return { external: true, read: () => { const value = service(ctx, 'agentPresets'); if (value !== last) {
            last = value;
            generation += 1;
        } return value; }, gen: () => generation, dispose: () => { } };
}
export async function collectDelegationDefaultsWitness(options) {
    const { ctx, readCatalog, readRouteState, readModels, guard } = options;
    abortIfNeeded(guard);
    const first = capture(ctx, readCatalog, readRouteState, readModels);
    if (first.missing)
        return { runtime: { entries: [], tool: { name: 'subagent_codex_local', present: false }, spawn: { provider: 'spawn', present: false }, preset: { requestedId: 'codex-agent' }, route: undefined }, failureReason: first.reason };
    if (!first.catalogTrusted || first.modelsScope === undefined)
        return { runtime: { entries: [], tool: { name: 'subagent_codex_local', present: false }, spawn: { provider: 'spawn', present: false }, preset: { requestedId: 'codex-agent' }, route: undefined }, failureReason: 'catalog-or-model-scope-untrusted' };
    if (first.runtime.entries.length !== 1)
        return { runtime: first.runtime };
    const emptyRuntime = { entries: [], tool: { name: 'subagent_codex_local', present: false }, spawn: { provider: 'spawn', present: false }, preset: { requestedId: 'codex-agent' }, route: undefined };
    const tracker = options.presetTracker ?? createPresetLifecycleTracker(ctx);
    const presetInitial = tracker.read();
    const presetGeneration = tracker.gen();
    try {
        const p1 = await waitPreset(presetInitial, 'codex-agent', guard, options.presetTimeoutMs);
        abortIfNeeded(guard);
        if (p1.error === true || p1.resolvedId !== 'codex-agent' || p1.broken === true)
            return { runtime: emptyRuntime, failureReason: 'preset-unavailable-or-unstable' };
        // Re-acquire through the optional injection lifecycle; service removal/replacement increments generation.
        const presetService2 = tracker.read();
        abortIfNeeded(guard);
        if (presetService2 === undefined || tracker.gen() !== presetGeneration)
            return { runtime: emptyRuntime, failureReason: 'evidence-changed-during-read' };
        const p2 = await waitPreset(presetService2, 'codex-agent', guard, options.presetTimeoutMs);
        abortIfNeeded(guard);
        if (p2.error === true || p2.resolvedId !== p1.resolvedId || p2.broken !== p1.broken)
            return { runtime: emptyRuntime, failureReason: 'preset-changed-during-read' };
        const runtime1 = { ...first.runtime, preset: { requestedId: 'codex-agent', resolvedId: p1.resolvedId, broken: false } };
        if (tracker.gen() !== presetGeneration || tracker.read() === undefined)
            return { runtime: emptyRuntime, failureReason: 'evidence-changed-during-read' };
        const second = capture(ctx, readCatalog, readRouteState, readModels);
        abortIfNeeded(guard);
        if (second.missing || first.entryRef === undefined || second.entryRef !== first.entryRef || second.fiberRef !== first.fiberRef || JSON.stringify(second.routeRef) !== JSON.stringify(first.routeRef))
            return { runtime: emptyRuntime, failureReason: 'evidence-changed-during-read' };
        const runtime2 = { ...second.runtime, preset: { requestedId: 'codex-agent', resolvedId: p2.resolvedId, broken: false } };
        const same = assertSameRuntimeEvidenceRead(runtime1, runtime2);
        if (!same.same || second.catalogTrusted !== first.catalogTrusted || JSON.stringify(second.modelsScope) !== JSON.stringify(first.modelsScope))
            return { runtime: emptyRuntime, failureReason: 'evidence-changed-during-read' };
        abortIfNeeded(guard);
        if (tracker.gen() !== presetGeneration || tracker.read() === undefined)
            return { runtime: emptyRuntime, failureReason: 'evidence-changed-during-read' };
        return { runtime: runtime2, catalogTrusted: first.catalogTrusted, modelsScope: first.modelsScope };
    }
    finally {
        if (options.presetTracker === undefined)
            tracker.dispose();
    }
}
