/** Dedicated tool boundary and private store, with no CLI, DSH process or model. */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { resolveChildAgentOptions } from '@deepseek-ai/dsh-subagent'
import { apply } from '../../lib/delegation.js'
import { DefaultsStore, change } from '../../lib/delegation-selection.js'

const dir = mkdtempSync(join(tmpdir(), 'codex-delegation-'))
const file = join(dir, 'codex-cli-delegation.json')
const store = new DefaultsStore(file)
const A = 'gpt-6.3-astra', B = 'beta', provider = 'codex-cli'
const auto = model => ({ model, effort: { kind: 'auto' } })
const high = model => ({ model, effort: { kind: 'explicit', id: 'high' } })
const parent = { options: {}, model: { current: () => ({ provider, model: A, reasoningEffort: 'high' }) } }
const rows = [A, B].map((id, i) => {
  const defaultEffort = i ? 'medium' : 'low'
  return { id, name: id, defaultEffort, efforts: [defaultEffort, 'high'] }
})
const catalog = { complete: true, status: 'ready', fresh: true, visibleRows: rows, snapshotGeneration: 1 }
const source = { catalog, models: [], scopeEpoch: 0 }
const profileContext = { dir, patchPath: join(dir, 'cordis.patch.yml'), home: join(dir, 'home'), overlayPaths: [], installAnchor: join(dir, 'package.json') }
const entry = { options: { id: 'tool-subagent-codex-local', name: 'dsh-provider-codexcli/delegation', config: { depthLimit: 3 } }, fiber: { uid: 1 } }
const spawn = { capabilities: { depthLimit: true, agentOptions: true, agentPreset: true } }
const calls = [], dispose = []
let tool, shadow, duringLookup, limit = 1, routes = rows.map(r => ({ provider, model: r.id }))
const services = {
  configEditor: { entries: () => [entry] }, codexCliBuiltin: { snapshot: () => source, commandChecks: new WeakMap() },
  agentPresets: { resolve: id => ({ id }) }, subagentModelSelection: { allowedRoutes: () => routes },
}
const ctx = {
  logger: { warn() {} },
  profileContext, fiber: { entry, uid: 1 }, get: name => services[name],
  effect: fn => dispose.push(fn()),
  tools: {
    register(def) { tool = def; return () => { tool = undefined } },
    get(name, agent) { assert.equal(name, 'subagent_codex_local'); assert.equal(agent, parent); return shadow ?? tool },
  },
  llm: {
    async resolveCallConfig(options) {
      await duringLookup?.()
      return { ...options, reasoningEffort: options.reasoningEffort ?? rows.find(r => r.id === options.model)?.defaultEffort }
    },
  },
  subagents: {
    getProvider: () => spawn, resolveMaxDepth: () => limit,
    async startActivation(req) { calls.push(req); return { name: 'local' } },
  },
}
const exec = { agent: parent, signal: new AbortController().signal }
const invoke = (args = {}, def = tool) => def.execute({ description: 'test', prompt: 'task', ...args }, exec)
const check = async (args, model, effort) => {
  const before = calls.length
  assert.deepEqual(await invoke(args), { kind: 'activation', name: 'local' })
  assert.equal(calls.length, before + 1)
  const req = calls.at(-1)
  assert.equal(req.agentPreset, 'codex-agent')
  assert.equal(req.provider, 'spawn')
  assert.equal(req.parent, parent)
  assert.equal(req.delivery, 'parent')
  assert.equal(req.maxDepth, Math.min(limit, 3))
  assert.deepEqual(req.agentOptions, { provider, model, reasoningEffort: effort })
  assert.equal(resolveChildAgentOptions(parent, req.agentOptions, 1).reasoningEffort, effort)
}
const pass = message => console.log('PASS dedicated: ' + message)

try {
  // The same old-name policy applies only if the bundle providing the row was loaded first.
  const legacy = { id: entry.options.id, name: '@deepseek-ai/dsh-tool-subagent' }
  function bundle(name, patches) {
    const path = join(dir, 'node_modules', name)
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'package.json'), JSON.stringify({
      name, version: '1.0.0', engines: { dsh: '^0.3.0-rc.5' }, dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    writeFileSync(join(path, 'cordis.patch.yml'), JSON.stringify(patches))
  }
  function registered(bundles, overrides = []) {
    writeFileSync(profileContext.installAnchor, JSON.stringify({ private: true, dsh: { profile: { bundles } } }))
    writeFileSync(profileContext.patchPath, JSON.stringify(overrides))
    apply(ctx)
    const visible = !!tool
    for (const fn of dispose.splice(0).reverse()) fn()
    return visible
  }
  bundle('local-provider', [{ insert: [entry.options] }])
  bundle('local-policy', [{ ...legacy, disabled: true }])
  const order = ['local-provider', 'local-policy']
  assert.equal(registered(order), false, 'later bundle must not resurrect disabled tool')
  assert.equal(registered(order.toReversed()), true, 'pre-insertion override is skipped')
  assert.equal(registered(order, [{ ...legacy, disabled: false }]), true, 'last applicable flag wins')
  assert.equal(registered(order, [{ ...legacy, config: { maxDepth: 1 } }, { id: legacy.id, disabled: false }]), false)
  assert.equal(registered(['local-provider']), true)
  pass('ordered bundles and profile: old disabled, inapplicable, re-enabled, customized, normal')

  apply(ctx)
  assert.deepEqual(store.read(), { schema: 1, revision: 0, selection: auto(A) })
  await check({}, A)
  const lost = JSON.parse(JSON.stringify(calls[0].agentOptions))
  assert.equal(resolveChildAgentOptions(parent, lost, 1).reasoningEffort, 'high')
  pass('Auto clears the same-model parent level; a JSON round trip would inherit high')

  const results = await Promise.all([store, new DefaultsStore(file)].map(writer => writer.commit(0, high(B), () => {})))
  assert.deepEqual(results.map(r => r.status).sort(), ['conflict', 'stored'])
  assert.equal(store.read().revision, 1)
  assert.equal(change.safeParse({ revision: 1, selection: high(B) }).success, false)
  assert.equal(change.safeParse({ context: 'c', selection: high(B) }).success, false)
  let guards = 0
  await assert.rejects(store.commit(1, auto(A), () => { if (++guards === 2) throw Error('revoked') }), /revoked/)
  assert.deepEqual(store.read().selection, high(B))
  pass('two independent writers, mandatory context and revision, revocation before publication')

  await check({}, B, 'high')
  await check({ model: B }, B)
  await check({ reasoning_effort: 'auto' }, B)
  await check({ reasoning_effort: 'medium' }, B, 'medium')
  limit = 10
  await check({ model: A, reasoning_effort: 'low' }, A, 'low')
  await check({}, B, 'high')
  pass('override table, default unchanged, service and tool caps only tighten')

  routes = undefined
  await check({}, B, 'high')
  await check({ model: A }, A)
  await assert.rejects(invoke({ reasoning_effort: 'auto' }), /not permitted/)
  routes = [{ provider, model: B }]
  await assert.rejects(invoke({ model: A }), /not permitted/)
  await assert.rejects(invoke({ provider: 'other' }), /provider/)
  await assert.rejects(invoke({ reasoning_effort: 'low' }), /Unsupported/)
  source.models = [B]
  catalog.complete = false
  await assert.rejects(invoke({ model: B }), /catalogue/)
  catalog.complete = true
  limit = 0
  await assert.rejects(invoke(), /depth/)
  limit = 1
  assert.equal(calls.length, 9)
  pass('disabled versus explicit allowlist, incompatible, unknown parameter, partial, zero depth')

  duringLookup = () => { routes = [] }
  await assert.rejects(invoke({ model: B }), /not permitted/)
  duringLookup = () => { shadow = { ...tool } }
  await assert.rejects(invoke(), /changed/)
  shadow = undefined
  duringLookup = () => { source.scopeEpoch++ }
  await assert.rejects(invoke(), /changed/)
  duringLookup = () => store.commit(1, auto(A), () => {})
  await assert.rejects(invoke(), /changed/)
  duringLookup = undefined
  await assert.rejects(invoke(), /unavailable/)
  assert.equal(calls.length, 9)
  pass('revalidate permission, scoped registration, model range and private revision after preflight')

  source.models = []
  let atHandoff = false
  const prior = calls.length
  const handoffs = []
  services.codexCliBuiltin.commandChecks.set(exec, () => {
    atHandoff = true
    throw new Error('parent changed')
  })
  await assert.rejects(invoke(), /parent changed/)
  assert(atHandoff)
  assert.equal(calls.length, prior)
  services.codexCliBuiltin.commandChecks.delete(exec)
  pass('command parent rechecked at the actual handoff; revoked command never reaches manager')

  // v0.3.7: the actual handoff returns the resolved model/effort for the receipt.
  routes = rows.map(r => ({ provider, model: r.id }))
  services.codexCliBuiltin.commandChecks.set(exec, selection => { handoffs.push(selection) })
  await check({ model: B, reasoning_effort: 'medium' }, B, 'medium')
  assert.deepEqual(handoffs.at(-1), { model: B, effort: 'medium' })
  await check({ model: A }, A)
  assert.deepEqual(handoffs.at(-1), { model: A, effort: undefined })
  services.codexCliBuiltin.commandChecks.delete(exec)
  routes = [{ provider, model: B }]
  pass('handoff reports the final model and effort actually resolved for the child')

  const good = readFileSync(file, 'utf8')
  for (const bad of ['{', '{"schema":2}', good.replace('"auto"', '"unknown"')]) {
    writeFileSync(file, bad)
  await assert.rejects(invoke({ model: B }), /unreadable/)
  assert.equal(readFileSync(file, 'utf8'), bad)
}
writeFileSync(file, good)
const old = tool
for (const fn of dispose.reverse()) fn()
await assert.rejects(invoke({}, old), /changed/)
assert.equal(calls.length, 11)
pass('unreadable does not mean factory, old registrations cannot dispatch')

  // Exercise the Remote actually mounted by apply(), not a separately constructed writer.
  const host = new Context()
  try {
    await host.plugin(TypertRegistry)
    await host.plugin(RemoteAccess)
    await host.plugin(Gateway, {})
    host.fiber.entry = entry
    entry.fiber = host.fiber
    const { llm, subagents } = ctx
    const tools = { ...ctx.tools, get(name, agent) {
      if (agent !== undefined) return ctx.tools.get(name, agent)
      assert.equal(name, 'subagent_codex_local')
      return tool
    } }
    for (const [key, value] of Object.entries({ ...services, profileContext, tools, llm, subagents })) {
      host.provide(key, value)
    }
    apply(host)
    const remote = (request, kind = 'owner') => host.get('typertGateway').invoke({
      namespace: 'codexCliDelegationSettings', method: request ? 'save' : 'read', args: request ? { request } : {},
      peer: { id: 'probe', ctx: host, principal: { kind }, signal: new AbortController().signal, interactions: 'none', dispose: async () => {} },
    })
    const { writable, context, revision } = await remote()
    assert.equal(writable, true, 'the registered Owner endpoint must support saving defaults')
    const request = { context, revision, selection: high(B) }
    await assert.rejects(remote(request, 'member'), { code: 'remote-access/denied' })
    assert.equal(readFileSync(file, 'utf8'), good)
    assert.deepEqual(await remote(request), { status: 'applied', revision: revision + 1 })
    assert.deepEqual(await remote({ ...request, selection: auto(A) }), { status: 'conflict', revision: revision + 1 })
    assert.deepEqual((await remote()).selection, high(B))
    await check({}, B, 'high')
    pass('mounted Owner Remote → save → stale conflict → read → new dedicated task; non-owner cannot write')

    // The file has changed, but the live resolver loses its scope during confirmation.
    duringLookup = () => { if (store.read().revision === revision + 2) source.scopeEpoch++ }
    assert.deepEqual(await remote({ context, revision: revision + 1, selection: auto(A) }),
      { status: 'reload-required', revision: revision + 2 })
    assert.deepEqual(store.read().selection, auto(A))
    pass('a stored pair without runtime confirmation is not reported as applied')
  } finally { await host.fiber.dispose() }
} finally { rmSync(dir, { recursive: true, force: true }) }
