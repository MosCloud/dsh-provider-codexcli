#!/usr/bin/env node
// S1: model scope guard + narrow owner Remote through real Cordis fibers/Gateway and a fake settings service.
import { AsyncLocalStorage } from 'node:async_hooks'
import { Context } from '@deepseek-ai/cordis'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import { installModelScopeGuard, ModelScopeRemote, MODEL_SCOPE_REMOTE_SERVICE } from '../../lib/model-scope.js'

let failed = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failed += 1
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const NS = 'llm-codex-cli'
const rejected = async (fn, code) => {
  try { await fn(); return { ok: false, error: undefined } } catch (error) {
    return { ok: true, error, code: error?.code ?? error?.cause?.code }
  }
}
const throws = async fn => {
  try { await fn(); return undefined } catch (error) { return error }
}

async function makeHarness(rawConfig, options = {}) {
  const parent = new Context()
  await parent.plugin(TypertRegistry)
  await parent.plugin(RemoteAccess)
  await parent.plugin(Gateway, {})
  const state = { fiber: undefined, permits: undefined }
  const settings = {
    revision: options.revision ?? 0,
    raw: structuredClone(rawConfig),
    calls: [],
    commits: [],
    before: undefined,
    describe() {
      return [{
        autoGenerate: false, ns: NS, schema: { type: 'object' },
        value: structuredClone(this.raw), user: structuredClone(this.raw),
        base: {}, applies: 'live', secrets: [], revision: this.revision,
      }]
    },
    async mutate(ns, ops, expected) {
      this.calls.push({ ns, ops: structuredClone(ops), expected })
      if (ns !== NS) throw new Error(`missing namespace ${ns}`)
      if (this.before !== undefined) {
        const before = this.before
        this.before = undefined
        await before()
      }
      if (expected !== undefined && expected !== this.revision) {
        throw Object.assign(new Error(`settings namespace "${ns}" changed since it was read (expected revision ${expected}, now ${this.revision})`), {
          code: 'SETTINGS_CONFLICT', expected, actual: this.revision,
        })
      }
      const next = structuredClone(this.raw)
      for (const op of ops) {
        if (op.op !== 'set' || op.path.length !== 1 || op.path[0] !== 'models') throw new Error('unexpected fake settings operation')
        next.models = structuredClone(op.value)
      }
      // Match ConfigEditor: validate the candidate against the still-running fiber before committing.
      state.fiber.resolveConfig(next)
      // Match Loader: a successful volatile commit advances rawConfig without a remount.
      state.fiber.rawConfig = next
      this.raw = next
      this.revision += 1
      this.commits.push(structuredClone(next))
    },
  }
  parent.provide('settings', settings)
  const plugin = {
    name: 'v100-model-scope-probe',
    apply(ctx) {
      const permits = new AsyncLocalStorage()
      installModelScopeGuard(ctx, permits)
      new ModelScopeRemote(ctx, NS, permits)
      state.fiber = ctx.fiber
      state.permits = permits
    },
  }
  const fiber = await parent.plugin(plugin, structuredClone(rawConfig))
  await sleep(10)
  const gateway = parent.get('typertGateway')
  const peer = (over = {}) => ({
    id: 'owner-model-scope', ctx: parent, principal: { kind: 'owner' },
    signal: new AbortController().signal, interactions: 'none', dispose: async () => {}, ...over,
  })
  const invoke = (request, over = {}) => gateway.invoke({
    namespace: MODEL_SCOPE_REMOTE_SERVICE, method: 'save', args: { request }, peer: peer(over),
  })
  return { parent, gateway, state, settings, fiber, invoke, peer }
}

// 1. Raw models presence/value is compared directly; normal reads and other fibers stay untouched.
{
  const h = await makeHarness({ models: ['a'] })
  const read = await throws(() => h.state.fiber.resolveConfig({ models: ['a'] }))
  check(read === undefined, 'normal read of the same raw models is allowed')
  const changed = await throws(() => h.state.fiber.resolveConfig({ models: ['b'] }))
  const omitted = await throws(() => h.state.fiber.resolveConfig({}))
  check(changed !== undefined && omitted !== undefined, 'generic model change or reset candidate is rejected without a permit')
  let guards = 0
  const permitted = await throws(() => h.state.permits.run({ models: ['b'], guard: () => { guards += 1 } }, () => h.state.fiber.resolveConfig({ models: ['b'] })))
  check(permitted === undefined && guards === 1 && h.state.fiber.rawConfig.models.join() === 'a',
    'instance-local permit allows only its target and calls its guard at config validation', JSON.stringify({ guards }))
  const wrongTarget = await throws(() => h.state.permits.run({ models: ['c'], guard: () => {} }, () => h.state.fiber.resolveConfig({ models: ['b'] })))
  check(wrongTarget !== undefined, 'permit for another target cannot authorize this candidate')
  const other = await h.parent.plugin({ name: 'v100-other-provider', apply() {} }, { models: ['x'] })
  const otherRead = await throws(() => other.resolveConfig({ models: ['y'] }))
  check(otherRead === undefined, 'another plugin fiber is not misjudged by this plugin guard')
  await h.fiber.dispose()
  await other.dispose()
  await h.parent.fiber.dispose()
}

// 2. Inherited omission, explicit [], non-array legacy and generic edits are distinct; both directions are blocked.
{
  const inherited = await makeHarness({})
  const normalInherited = await throws(() => inherited.state.fiber.resolveConfig({}))
  const toExplicit = await throws(() => inherited.state.fiber.resolveConfig({ models: [] }))
  const toList = await throws(() => inherited.state.fiber.resolveConfig({ models: ['a'] }))
  check(normalInherited === undefined && toExplicit !== undefined && toList !== undefined,
    'inherited omission reads normally but cannot be rewritten to explicit [] or a list generically')
  const explicit = await makeHarness({ models: [] })
  const toInherited = await throws(() => explicit.state.fiber.resolveConfig({}))
  const toListExplicit = await throws(() => explicit.state.fiber.resolveConfig({ models: ['a'] }))
  check(toInherited !== undefined && toListExplicit !== undefined,
    'explicit [] reads normally but cannot be rewritten to inherited omission or a list generically')
  const legacy = await makeHarness({ models: 'legacy' })
  const sameLegacy = await throws(() => legacy.state.fiber.resolveConfig({ models: 'legacy' }))
  const legacyReset = await throws(() => legacy.state.fiber.resolveConfig({ models: [] }))
  check(sameLegacy === undefined && legacyReset !== undefined,
    'non-array models is not normalized to []: same raw reads normally, reset candidate is blocked')
  for (const h of [inherited, explicit, legacy]) { await h.fiber.dispose(); await h.parent.fiber.dispose() }
}

// 3. Owner Remote uses native fake settings mutate and its guard is checked at validation time.
{
  const h = await makeHarness({ models: ['a'] })
  const out = await h.invoke({ revision: 0, models: [] })
  check(out.value.models.length === 0 && out.revision === 1 && h.settings.commits.length === 1
    && h.settings.calls.length === 1 && h.settings.calls[0].ns === NS && h.settings.calls[0].expected === 0
    && JSON.stringify(h.settings.calls[0].ops) === JSON.stringify([{ op: 'set', path: ['models'], value: [] }]),
  'owner Remote persists explicit [] through one native models set and returns the updated namespace view')
  const restored = await h.invoke({ revision: 1, models: ['a'] })
  check(restored.value.models.join() === 'a' && restored.revision === 2 && h.settings.commits.length === 2,
    'owner Remote supports explicit restore through the same narrow path')
  const conflict = await rejected(() => h.invoke({ revision: 0, models: [] }))
  check(conflict.ok && conflict.error?.code === 'settings/conflict' && h.settings.commits.length === 2,
    'stale revision keeps settings/conflict and performs no second commit', JSON.stringify({ code: conflict.error?.code }))
  const extras = await rejected(() => h.invoke({ revision: 2, models: [], path: ['codexBin'] }))
  const badType = await rejected(() => h.invoke({ revision: 2, models: 'a' }))
  const badRev = await rejected(() => h.invoke({ revision: -1, models: [] }))
  const emptyId = await rejected(() => h.invoke({ revision: 2, models: [''] }))
  check(extras.ok && badType.ok && badRev.ok && emptyId.ok && extras.error?.code === 'settings/rejected'
    && h.settings.commits.length === 2 && h.settings.calls.length === 3,
    'extra fields, malformed models and invalid revisions are rejected before any settings mutation')
  const guest = await rejected(() => h.invoke({ revision: 2, models: [] }, { id: 'guest-model-scope', principal: { kind: 'guest' } }))
  check(guest.ok && h.settings.commits.length === 2, 'non-owner peer cannot use the model scope Remote')
  await h.fiber.dispose()
  await h.parent.fiber.dispose()
}

// 4. Cancellation while the write is queued: the validation-time guard rejects and nothing commits.
{
  const h = await makeHarness({ models: ['a'] })
  let entered
  const enteredPromise = new Promise(resolve => { entered = resolve })
  let release
  const gate = new Promise(resolve => { release = resolve })
  h.settings.before = async () => { entered(); await gate }
  const controller = new AbortController()
  const pending = h.invoke({ revision: 0, models: ['b'] }, { signal: controller.signal })
  await enteredPromise
  controller.abort()
  release()
  const canceled = await rejected(() => pending)
  await sleep(20)
  check(canceled.ok && canceled.error?.code === 'settings/rejected'
    && h.settings.commits.length === 0 && h.settings.raw.models.join() === 'a' && h.settings.revision === 0,
  'owner cancellation during queued validation blocks before commit with no models change', JSON.stringify({ code: canceled.error?.code, commits: h.settings.commits.length }))
  await h.fiber.dispose()
  await h.parent.fiber.dispose()
}

// 5. A permit from a disposed/old plugin instance cannot authorize a newly applied instance.
{
  const h = await makeHarness({ models: ['a'] })
  const oldPermits = h.state.permits
  await h.fiber.dispose()
  const stateB = { fiber: undefined }
  const next = await h.parent.plugin({
    name: 'v100-model-scope-replacement',
    apply(ctx) {
      const permits = new AsyncLocalStorage()
      installModelScopeGuard(ctx, permits)
      new ModelScopeRemote(ctx, NS, permits)
      stateB.fiber = ctx.fiber
    },
  }, { models: ['a'] })
  const crossed = await throws(() => oldPermits.run({ models: ['b'], guard: () => {} }, () => stateB.fiber.resolveConfig({ models: ['b'] })))
  check(crossed !== undefined, 'old instance permit is invisible to the new instance guard')
  await next.dispose()
  await h.parent.fiber.dispose()
}

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
