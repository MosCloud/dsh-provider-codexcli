#!/usr/bin/env node
// 8R-A wiring: production apply + real Cordis Gateway + controlled fake CLI.
import { Context, Service } from '@deepseek-ai/cordis'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../../lib/index.js'
import { CATALOG_REMOTE_SERVICE } from '../../lib/catalog-remote.js'
import { DELEGATION_DEFAULTS_REMOTE_SERVICE } from '../../lib/delegation-defaults-remote.js'
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const tmp = mkdtempSync(join(tmpdir(), 'v024-remote-wire-'))
process.env.CODEX_HOME = join(tmp, 'codex-home')
process.env.DSH_CODEXCLI_BINDINGS = join(tmp, 'bindings.json')
const logFile = join(tmp, 'calls.log')
process.env.V024_WIRE_LOG = logFile
const cliScript = (variant, model) => `#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
import readline from 'node:readline'
const log = phase => { if (process.env.V024_WIRE_LOG) appendFileSync(process.env.V024_WIRE_LOG, JSON.stringify({ variant: ${JSON.stringify(variant)}, phase, args: process.argv.slice(2) }) + '\\n') }
log('invoke')
if (process.argv.includes('--version')) { console.log('codex-cli 0.180.0'); process.exit(0) }
log('app-server')
const send = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', line => {
  let m; try { m = JSON.parse(line) } catch { return }
  if (m.id === undefined || typeof m.method !== 'string') return
  const { id, method } = m
  if (method === 'initialize') { send({ id, result: { userAgent: 'codex-cli/0.180.0' } }); return }
  if (method === 'model/list') { log('model-list'); const model = ${JSON.stringify(model)}; send({ id, result: { data: [{ id: model, model, displayName: model, hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }], defaultReasoningEffort: 'low' }], nextCursor: null } }); return }
  send({ id, error: { code: -32601, message: 'unsupported ' + method } })
})
`
const writeCli = (name, variant, model) => { const f = join(tmp, name); writeFileSync(f, cliScript(variant, model)); chmodSync(f, 0o755); return f }
const cliWork = writeCli('work.mjs', 'work', 'work-model')
const cliAgent = writeCli('agent.mjs', 'agent', 'agent-model')
const entries = () => existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
const clearLog = () => { try { rmSync(logFile, { force: true }) } catch {} }

function makeConfig(routes, bin, ttl = 60) {
  return {
    routes: { get: () => routes }, codexBin: { get: () => bin }, refreshToken: { get: () => 0 },
    cwd: { get: () => tmp }, modelCacheTtlMinutes: { get: () => ttl }, idleRecycleMinutes: { get: () => 60 },
    maxThreads: { get: () => 8 }, models: { get: () => [] }, threadSection: { get: () => '' }, injectThirdPartyProfile: { get: () => false },
  }
}
function makeLlm() {
  const adapters = []
  return {
    adapters,
    registerAdapter(providers, adapter) { adapters.push({ providers, adapter }); return () => { const i = adapters.findIndex(a => a.adapter === adapter); if (i >= 0) adapters.splice(i, 1) } },
    registerConfigurableProviders() { return () => {} },
  }
}
const parent = new Context()
await parent.plugin(TypertRegistry); await parent.plugin(RemoteAccess); await parent.plugin(Gateway, {})
const gateway = parent.get('typertGateway')
const invokeOwner = (ctx) => gateway.invoke({ namespace: CATALOG_REMOTE_SERVICE, method: 'read', args: {}, peer: { id: 'owner-wire', ctx: parent, principal: { kind: 'owner' }, signal: new AbortController().signal, interactions: 'none', dispose: async () => {} } })
const invokeDelegation = (ctx, peer = {}) => (peer.gateway ?? gateway).invoke({ namespace: DELEGATION_DEFAULTS_REMOTE_SERVICE, method: 'read', args: {}, peer: { id: 'owner-delegation', ctx, principal: { kind: 'owner' }, signal: new AbortController().signal, interactions: 'none', dispose: async () => {}, ...peer } })
const registerPlugin = async (llm, config) => {
  const plugin = { name: 'codex-cli-wire-test', apply: (ctx, cfg) => {
    if (Object.hasOwn(cfg.routes.get(), 'codex-cli')) {
      const config = {routes: cfg.routes.get(), routeDefaultsVersion: 4}
      Object.defineProperty(ctx.fiber, 'entry', { configurable: true, value: { options: {id:'llm-codex-cli', config} } })
      cfg.routeDefaultsVersion = { get: () => 4 }
    }
    apply(ctx, cfg)
  } }
  return await parent.plugin(plugin, config)
}
const llm = makeLlm()
parent.provide('llm', llm)
try {
  // 1. Work-only production apply + Gateway owner read + zero post-warm spawn/model-list.
  {
    clearLog()
    const fiber = await registerPlugin(llm, makeConfig({ 'codex-cli-work': { displayName: 'Work', mode: 'chat', tools: false, serviceTier: 'default' } }, cliWork))
    await sleep(20)
    check(llm.adapters.length === 1 && llm.adapters[0].providers.includes('codex-cli-work'), 'Work-only production apply registers real adapter')
    const listed = await llm.adapters[0].adapter.listModels('codex-cli-work')
    check(listed.map(m => m.id).join(',') === 'work-model', 'Work warm catalogue through production adapter', JSON.stringify(listed))
    await sleep(30)
    const before = entries(); const beforeSpawn = before.filter(e => e.phase === 'app-server').length; const beforeList = before.filter(e => e.phase === 'model-list').length
    const out = await invokeOwner(parent)
    await sleep(20)
    const after = entries()
    check(out.protocolVersion === 1 && out.snapshot.status === 'ready' && out.snapshot.complete === true
      && out.snapshot.routes.length === 1 && out.snapshot.routes[0].provider === 'codex-cli-work' && out.snapshot.routes[0].mode === 'chat'
      && out.snapshot.visibleRows.some(r => r.id === 'work-model'),
    'Work-only real apply Remote returns actual route metadata and warmed rows', JSON.stringify({ status: out.snapshot.status, routes: out.snapshot.routes, rows: out.snapshot.visibleRows.map(r => r.id) }))
    check(JSON.stringify(out.routeState?.registered) === JSON.stringify([{ provider: 'codex-cli-work', displayName: 'Work', mode: 'chat' }]) && out.routeState?.rejected.length === 0,
      'routeState reports actual registered Work evidence and no rejections', JSON.stringify(out.routeState))
    check(after.filter(e => e.phase === 'app-server').length === beforeSpawn && after.filter(e => e.phase === 'model-list').length === beforeList
      && !after.slice(before.length).some(e => e.args.includes('--version')),
    'post-warm Work-only Remote read adds zero version/spawn/model-list invocations', JSON.stringify({ added: after.length - before.length }))
    const ddWork = await invokeDelegation(parent)
    check(ddWork.availability === 'unverified' && ddWork.reason === 'runtime-services-missing' && ddWork.registrationVerified === false && ddWork.candidates.length === 0, 'Work-only production apply registers lazy DelegationDefaultsRemote which degrades safely without optional host services', JSON.stringify(ddWork))
    await sleep(20)
    check(entries().filter(e => e.phase === 'app-server' || e.phase === 'model-list').length === before.filter(e => e.phase === 'app-server' || e.phase === 'model-list').length,
      'Work-only DelegationDefaultsRemote read adds zero spawn/model-list')
    const oldInstance = out.snapshot.instanceId
    // Unload plugin fiber (same host parent retains Gateway), reload Work-only on same host.
    await fiber.dispose(); await sleep(20)
    let disposedErr
    try { await invokeOwner(parent) } catch (e) { disposedErr = e }
    check(disposedErr !== undefined, 'after plugin unload old Remote no longer serves on same host', JSON.stringify({ code: disposedErr?.code }))
    let ddDisposedErr
    try { await invokeDelegation(parent) } catch (e) { ddDisposedErr = e }
    check(ddDisposedErr?.code === 'codex-cli/delegation-defaults-unavailable' || /unavailable|not available/i.test(String(ddDisposedErr?.code ?? '')), 'after plugin unload old DelegationDefaultsRemote no longer serves', JSON.stringify({ code: ddDisposedErr?.code }))
    const fiber2 = await registerPlugin(llm, makeConfig({ 'codex-cli-work': { displayName: 'Work', mode: 'chat', tools: false, serviceTier: 'default' } }, cliWork))
    await sleep(20)
    const fresh = await invokeOwner(parent)
    check(fresh.snapshot.instanceId !== oldInstance && fresh.snapshot.status !== 'ready', 'same-host reload registers new instance and does not serve old snapshot', JSON.stringify({ old: oldInstance, new: fresh.snapshot.instanceId, status: fresh.snapshot.status }))
    const ddFresh = await invokeDelegation(parent)
    check(ddFresh.availability === 'unverified' && ddFresh.reason === 'runtime-services-missing', 'same-host reload registers fresh DelegationDefaultsRemote')
    await fiber2.dispose(); await sleep(10)
  }
  // The installed adapter stays put while the configuration changes.
  {
    const raw = { routeDefaultsVersion: 4 }
    const config = makeConfig({}, cliWork)
    config.routes.get = () => raw.routes ?? {}
    config.routeDefaultsVersion = { get: () => raw.routeDefaultsVersion }
    config.disabledDefaultRoutes = { get: () => raw.disabledDefaultRoutes ?? [] }
    const fiber = await parent.plugin({ name: 'codex-cli-plan-test', apply(ctx, cfg) {
      Object.defineProperty(ctx.fiber, 'entry', { configurable: true, value: { options: { id: 'llm-codex-cli', config: raw } } })
      apply(ctx, cfg)
    } }, config)
    try {
      await llm.adapters[0].adapter.listModels('codex-cli')
      const before = entries().length
      const expectPlan = async (expected, label) => {
        const { routeState } = await invokeOwner(parent)
        check(routeState.builtinPlanned === expected && routeState.registered.length === 1
          && routeState.registered[0].builtin === true, 'Owner current plan: ' + label, JSON.stringify(routeState))
      }
      await expectPlan(true, 'omitted v4 routes inherit')
      const common = { tools: false, serviceTier: 'default' }
      Object.assign(raw, { routeDefaultsVersion: 3, cwd: { __jsExpr: 'null' }, routes: {
        'codex-cli-work': { ...common, displayName: 'OpenAI (Codex CLI) · Work', mode: 'chat' },
        'codex-cli-agent': { ...common, displayName: 'OpenAI (Codex CLI) · Agent', mode: 'agent' },
      } })
      await expectPlan(true, 'factory v3 with dynamic cwd')
      raw.routes = {}
      await expectPlan(false, 'explicit empty table')
      delete raw.routes
      raw.disabledDefaultRoutes = ['codex-cli']
      await expectPlan(false, 'disabled despite omitted routes')
      check(entries().length === before, 'plan reads add zero CLI calls')
    } finally { await fiber.dispose() }
  }
  // 34B-3 real Cordis Service public evidence for Unified positive arm.
  const witnessCounts = { loader: 0, editor: 0, tool: 0, spawn: 0, preset: 0 }
  const fixedConfig = { provider: 'spawn', toolName: 'subagent_codex_local', agentPreset: 'codex-agent', modelSelection: false, modelDiscovery: false, agentOptions: { provider: 'codex-cli', model: 'agent-model', reasoningEffort: 'low', maxTokens: 321 } }
  const fixedEntry = { options: { id: 'tool-subagent-codex-local', name: '@deepseek-ai/dsh-tool-subagent' }, disabled: false, fiber: { state: 2, uid: 42, rawConfig: fixedConfig, effectiveConfig: fixedConfig } }
  class SyntheticLoader extends Service { constructor(ctx) { super(ctx, 'loader') } *entries() { witnessCounts.loader += 1; yield fixedEntry } }
  class SyntheticEditor extends Service { constructor(ctx) { super(ctx, 'configEditor') } entries() { witnessCounts.editor += 1; return [fixedEntry] } configuration() { witnessCounts.editor += 1; return [{ entry: fixedEntry, inherited: {}, override: {}, inserted: true }] } edit() { throw new Error('unexpected edit write') } }
  class SyntheticTools extends Service { constructor(ctx) { super(ctx, 'tools') } get(name) { witnessCounts.tool += 1; return name === 'subagent_codex_local' ? { name } : undefined } }
  class SyntheticSubagents extends Service { constructor(ctx) { super(ctx, 'subagents') } getProvider(name) { witnessCounts.spawn += 1; return name === 'spawn' ? {} : undefined } }
  class SyntheticPresets extends Service { constructor(ctx) { super(ctx, 'agentPresets'); this.mode = 'ok'; this.pending = undefined } resolve(id) { witnessCounts.preset += 1; if (this.mode === 'pending') return this.pending.then(() => ({ id, broken: false })); return Promise.resolve({ id, broken: false }) } }
  new SyntheticLoader(parent); new SyntheticEditor(parent); new SyntheticTools(parent); new SyntheticSubagents(parent); const syntheticPresets = new SyntheticPresets(parent)
  parent.provide('agents', {})
  parent.provide('sessions', {})
  await parent.plugin(CommandRuntime)
  const hasCommand = name => !!parent.commands.find({}, name)
  // 2. Unified real apply: production resolveModel warms actual catalogue; Gateway read returns built-in evidence.
  {
    clearLog()
    const fiber = await registerPlugin(llm, makeConfig({ 'codex-cli': { displayName: 'OpenAI (Codex CLI)', mode: 'chat', tools: false, serviceTier: 'default' } }, cliAgent))
    await sleep(20)
    const adapter = llm.adapters[0].adapter
    check(hasCommand('codex-cli') && hasCommand('delegate'), 'Unified registers both commands on the host')
    check(llm.adapters.length === 1 && (await adapter.listModels('codex-cli')).length === 1, 'Unified lists one public model')
    const resolved = await adapter.resolveModel('codex-cli', 'agent-model')
    check(resolved.id === 'agent-model', 'Unified resolveModel warms real catalogue via strict path', JSON.stringify(resolved))
    await sleep(30)
    const before = entries()
    const out = await invokeOwner(parent); await sleep(20)
    const after = entries()
    check(out.snapshot.routes.length === 1 && out.snapshot.routes[0].provider === 'codex-cli' && out.snapshot.routes[0].mode === 'chat'
      && out.snapshot.status === 'ready' && out.snapshot.visibleRows.some(r => r.id === 'agent-model'),
    'Unified real apply Remote returns actual agent route and rows', JSON.stringify({ routes: out.snapshot.routes, status: out.snapshot.status }))
    check(after.length === before.length, 'post-warm Unified Remote read adds zero invocations')
    check(JSON.stringify(out.routeState?.registered) === JSON.stringify([{ provider: 'codex-cli', displayName: 'OpenAI (Codex CLI)', mode: 'chat', builtin: true }]) && out.routeState?.rejected.length === 0,
      'routeState reports actual registered Unified evidence', JSON.stringify(out.routeState))
    check(out.routeState?.dedicatedRegistered === false, 'Unified without plugin-owned delegation reports an absent dedicated tool')
    const ddBefore = { ...witnessCounts }; const cliBeforeDD = entries().length
    const ddOut = await invokeDelegation(parent); const ddAfter = { ...witnessCounts }
    check(ddOut.protocolVersion === 1 && ddOut.availability === 'unverified' && ddOut.reason === 'tool-registration-origin-unverified' && ddOut.configured === true && ddOut.active === true && ddOut.registrationVerified === false && ddOut.candidates.length === 0,
      'Unified production apply Remote+real Cordis Services returns configured/active but registration still unverified', JSON.stringify(ddOut))
    check(ddAfter.loader > ddBefore.loader && ddAfter.editor > ddBefore.editor && ddAfter.tool > ddBefore.tool && ddAfter.spawn > ddBefore.spawn && ddAfter.preset === ddBefore.preset + 2,
      'owner read collects two snapshots and two exact preset resolves from real public Services', JSON.stringify({ before: ddBefore, after: ddAfter }))
    check(entries().length === cliBeforeDD, 'owner DelegationDefaultsRemote read after warm adds zero CLI invocations')
    // Guest with explicit permission reaches Gateway but is denied before any witness getter.
    const removeGuest = parent.get('remoteAccess').registerPolicy('dd_wire_guest', { bindings: () => [{ role: { name: 'dd-wire-reader', resource: 'global', actions: [`${DELEGATION_DEFAULTS_REMOTE_SERVICE}/read`] }, resource: { kind: 'global' } }] })
    const countsGuestBefore = { ...witnessCounts }; let guestDenied = false
    try { await invokeDelegation(parent, { id: 'guest-dd', principal: { kind: 'dd_wire_guest' } }) } catch (e) { guestDenied = /forbidden|owner authorization/.test(String(e?.message ?? e?.code ?? '')) }
    removeGuest()
    check(guestDenied && JSON.stringify(witnessCounts) === JSON.stringify(countsGuestBefore), 'non-owner with explicit read permission denied before Loader/editor/tool/spawn/preset getters', JSON.stringify({ guestDenied, counts: witnessCounts }))
    const repeat1 = await invokeDelegation(parent); const repeat2 = await invokeDelegation(parent); const cliAfterDD = entries().length
    check(repeat1.reason === 'tool-registration-origin-unverified' && repeat2.reason === 'tool-registration-origin-unverified' && cliAfterDD === cliBeforeDD,
      'repeated owner reads add zero CLI invocations and remain unverified/no candidates')
    await syntheticPresets.pendingReset?.()
    let releasePending; syntheticPresets.mode = 'pending'; syntheticPresets.pending = new Promise(resolve => { releasePending = resolve })
    const abortCtl = new AbortController(); const countsPending = { ...witnessCounts }
    const pendingPromise = gateway.invoke({ namespace: DELEGATION_DEFAULTS_REMOTE_SERVICE, method: 'read', args: {}, peer: { id: 'owner-dd-pending', ctx: parent, principal: { kind: 'owner' }, signal: abortCtl.signal, interactions: 'none', dispose: async () => {} } })
    const waitUntil = Date.now() + 1000
    while (witnessCounts.preset === countsPending.preset && Date.now() < waitUntil) await sleep(5)
    const abortStart = Date.now(); abortCtl.abort(); let abortRejected = false
    try { await pendingPromise } catch (e) { abortRejected = /cancelled|abort/i.test(String(e?.message ?? e?.code ?? '')) }
    releasePending(); await sleep(20)
    check(abortRejected && Date.now() - abortStart < 400 && witnessCounts.loader <= countsPending.loader + 1 && witnessCounts.preset === countsPending.preset + 1,
      'cancel during real Service preset pending returns promptly and late resolve does not start second snapshot/preset', JSON.stringify({ elapsed: Date.now() - abortStart, before: countsPending, after: witnessCounts }))
    syntheticPresets.mode = 'ok'
    await fiber.dispose(); await sleep(10)
    check(!hasCommand('codex-cli') && !hasCommand('delegate'), 'Unloading the provider removes both commands')
    let ddOldErr; try { await invokeDelegation(parent) } catch (e) { ddOldErr = e }
    const fiberReload = await registerPlugin(llm, makeConfig({ 'codex-cli': { displayName: 'OpenAI (Codex CLI)', mode: 'chat', tools: false, serviceTier: 'default' } }, cliAgent)); await sleep(20)
    await llm.adapters[0].adapter.resolveModel('codex-cli', 'agent-model'); await sleep(20)
    const ddReload = await invokeDelegation(parent)
    check(ddOldErr !== undefined && ddReload.reason === 'tool-registration-origin-unverified' && ddReload.configured === true, 'Unified service: unload old Remote stops serving; same-host reload registers fresh Remote', JSON.stringify({ oldErr: ddOldErr?.code ?? ddOldErr?.message, reload: ddReload }))
    await fiberReload.dispose(); await sleep(10)
  }
  // 3. Zero-route production apply on an isolated fresh host: read returns empty routes/not-ready and starts nothing.
  {
    clearLog()
    const z = new Context()
    await z.plugin(TypertRegistry); await z.plugin(RemoteAccess); await z.plugin(Gateway, {})
    const zllm = makeLlm(); z.provide('llm', zllm)
    const zf = await z.plugin({ name: 'codex-cli-zero-test', apply: (ctx, cfg) => { apply(ctx, cfg) } }, makeConfig({}, cliWork))
    await sleep(180)
    const before = entries()
    const out = await z.get('typertGateway').invoke({ namespace: CATALOG_REMOTE_SERVICE, method: 'read', args: {}, peer: { id: 'owner-z', ctx: z, principal: { kind: 'owner' }, signal: new AbortController().signal, interactions: 'none', dispose: async () => {} } })
    await sleep(20)
    const after = entries()
    check(zllm.adapters.length === 0 && out.snapshot.routes.length === 0 && out.snapshot.status === 'not-ready' && before.length === 0 && after.length === 0,
      'zero-route apply Remote returns empty routes/not-ready; no startup or read version/spawn/model-list', JSON.stringify({ adapters: zllm.adapters.length, status: out.snapshot.status, routes: out.snapshot.routes, before, after }))
    check(out.routeState?.registered.length === 0 && out.routeState?.rejected.length === 0, 'zero-route routeState reports empty registered/rejected', JSON.stringify(out.routeState))
    const ddZero = await z.get('typertGateway').invoke({ namespace: DELEGATION_DEFAULTS_REMOTE_SERVICE, method: 'read', args: {}, peer: { id: 'owner-zero-dd', ctx: z, principal: { kind: 'owner' }, signal: new AbortController().signal, interactions: 'none', dispose: async () => {} } })
    check(ddZero.availability === 'unverified' && ddZero.reason === 'runtime-services-missing' && entries().length === before.length, 'zero-route production apply registers DelegationDefaultsRemote; read degrades and adds zero CLI calls', JSON.stringify({ reason: ddZero.reason, calls: entries().length }))
    await zf.dispose(); await z.fiber.dispose()
  }
  // 4. Fake-clock TTL=1min: warm at 0s, 15s still fresh, 75s refreshes; zero-route double start has no timer/calls.
  {
    const realNow = Date.now; const realSetInterval = globalThis.setInterval
    let fakeNow = realNow(); Date.now = () => fakeNow
    const timers = []
    globalThis.setInterval = (fn, ms, ...args) => { const h = realSetInterval(fn, ms, ...args); if (ms === 15000) timers.push(fn); return h }
    clearLog()
    const fiber = await registerPlugin(makeLlm(), makeConfig({ 'codex-cli-work': { displayName: 'Work', mode: 'chat', tools: false, serviceTier: 'default' } }, cliWork, 1))
    try {
      await sleep(220)
      const lists0 = entries().filter(e => e.phase === 'model-list').length
      check(lists0 === 1 && timers.length === 1, 'TTL fake clock warms model/list once and creates one refresh timer', JSON.stringify({ lists0, timers: timers.length }))
      fakeNow += 15000; void timers[0](); await sleep(180)
      const lists15 = entries().filter(e => e.phase === 'model-list').length
      check(lists15 === 1, 'TTL fake clock at 15s keeps catalogue fresh (no extra model-list)', JSON.stringify({ lists15 }))
      fakeNow += 60000; void timers[0](); await sleep(260)
      const lists75 = entries().filter(e => e.phase === 'model-list').length
      check(lists75 === 2, 'TTL fake clock at 75s refreshes stale catalogue once', JSON.stringify({ lists75 }))
    } finally { Date.now = realNow; globalThis.setInterval = realSetInterval; await fiber.dispose(); await sleep(30) }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      clearLog(); const zeroTimers = []
      globalThis.setInterval = (fn, ms, ...args) => { const h = realSetInterval(fn, ms, ...args); if (ms === 15000) zeroTimers.push(fn); return h }
      const zf = await registerPlugin(makeLlm(), makeConfig({}, cliWork, 1))
      await sleep(200)
      const out = await invokeOwner(parent); await sleep(20)
      check(zeroTimers.length === 0 && entries().length === 0 && out.snapshot.routes.length === 0 && out.snapshot.status === 'not-ready',
        `zero-route fake-clock start ${attempt + 1}: no timer, no CLI calls, empty/not-ready`, JSON.stringify({ timers: zeroTimers.length, calls: entries().length, status: out.snapshot.status }))
      await zf.dispose(); globalThis.setInterval = realSetInterval
    }
  }

  // 5. CLI version diagnostic: current handshake only; a source switch clears it.
  {
    clearLog()
    const versionedCli = (file, variant, model, preVersion, userAgent) => {
      const script = `#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
import readline from 'node:readline'
const log = phase => { if (process.env.V024_WIRE_LOG) appendFileSync(process.env.V024_WIRE_LOG, JSON.stringify({ variant: ${JSON.stringify(variant)}, phase, args: process.argv.slice(2) }) + '\\n') }
log('invoke')
if (process.argv.includes('--version')) { console.log('codex-cli ' + ${JSON.stringify(preVersion)}); process.exit(0) }
log('app-server')
const send = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', line => {
  let m; try { m = JSON.parse(line) } catch { return }
  if (m.id === undefined || typeof m.method !== 'string') return
  const { id, method } = m
  if (method === 'initialize') { send({ id, result: { userAgent: ${JSON.stringify(userAgent)} } }); return }
  if (method === 'model/list') { log('model-list'); const model = ${JSON.stringify(model)}; send({ id, result: { data: [{ id: model, model, displayName: model, hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }], defaultReasoningEffort: 'low' }], nextCursor: null } }); return }
  send({ id, error: { code: -32601, message: 'unsupported ' + method } })
})
`
      const f = join(tmp, file); writeFileSync(f, script); chmodSync(f, 0o755); return f
    }
    const verA = versionedCli('ver-a.mjs', 'ver-a', 'work-model', '0.166.4', 'codex_exec/0.180.1 (Mac OS 27.3.1; arm64) unknown (codex_exec; 1.1.1)')
    const verB = versionedCli('ver-b.mjs', 'ver-b', 'agent-model', '0.167.0', 'codex_exec/0.181.2 (Mac OS 27.3.1; arm64) unknown (codex_exec; 1.1.1)')
    let currentBin = verA
    const cfg = makeConfig({ 'codex-cli': { displayName: 'OpenAI (Codex CLI)', mode: 'chat', tools: false, serviceTier: 'default' } }, verA)
    cfg.codexBin.get = () => currentBin
    const fiber = await registerPlugin(llm, cfg)
    try {
      const adapter = () => llm.adapters.find(row => row.providers.includes('codex-cli'))?.adapter
      await adapter().listModels('codex-cli')
      await sleep(40)
      const beforeRead = entries().length
      const a = await invokeOwner(parent)
      await sleep(20)
      const added = entries().slice(beforeRead)
      check(a.cliVersion === '0.180.1' && !JSON.stringify(a).includes('27.3.1') && !JSON.stringify(a).includes('1.1.1)'),
        'V1 S4 handshake CLI version is preferred over pre-read and UA tails', JSON.stringify({ cliVersion: a.cliVersion }))
      check(added.length === 0,
        'V4 S4 warmed owner catalogue read adds zero CLI version/spawn/model-list calls',
        JSON.stringify({ added: added.length }))
      currentBin = verB
      parent.emit('settings/document-updated', 'llm-codex-cli', 2)
      await sleep(20)
      const cold = await invokeOwner(parent)
      check(cold.cliVersion === undefined && cold.snapshot.sourceEpoch !== a.snapshot.sourceEpoch,
        'V2 S4 CLI switch clears the old version before the new source is ready',
        JSON.stringify({ cold: cold.cliVersion, epoch: cold.snapshot.sourceEpoch }))
      await adapter().listModels('codex-cli')
      await sleep(40)
      const b = await invokeOwner(parent)
      check(b.cliVersion === '0.181.2' && b.snapshot.sourceEpoch !== a.snapshot.sourceEpoch,
        'V2 S4 new source reports its own confirmed handshake version',
        JSON.stringify({ cliVersion: b.cliVersion, epoch: b.snapshot.sourceEpoch }))
    } finally { await fiber.dispose(); await sleep(20) }
  }
} finally { await parent.fiber.dispose(); rmSync(tmp, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
