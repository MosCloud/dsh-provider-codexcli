#!/usr/bin/env node
import { SettingsController } from '../../lib/settings-controller.js'
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const info = { ids: ['a', 'b'], full: true, formal: true, instanceId: 'i', sourceEpoch: 1, snapshotGeneration: 2, routesKey: '[[\"codex-cli-work\",\"chat\"]]', contextKey: 'ctx', generation: 2, fresh: true, status: 'ready' }
function host(initial, mutateHooks = []) {
  const h = { revision: 1, value: { models: [...initial], injectThirdPartyProfile: false }, mutates: 0, rejectProfile: false,
    entry() { return { ns: 'n', revision: this.revision, writable: true, value: structuredClone(this.value) } },
    async describe() { return { ok: true, value: this.entry() } },
    async mutate(ns, ops) {
      this.mutates += 1
      const hook = mutateHooks[this.mutates - 1]
      if (hook !== undefined) return await hook(this, ns, ops)
      for (const op of ops) if (op.path[0] === 'models') this.value.models = structuredClone(op.value); else if (op.path[0] === 'injectThirdPartyProfile') this.value.injectThirdPartyProfile = Boolean(op.value)
      this.revision += 1
      return { ok: true, value: this.entry() }
    } }
  return h
}
const controller = async (h, validateModelsAsync) => { const c = new SettingsController(h, { ns: 'n', getCatalogInfo: () => info, validateModelsAsync }); await c.start(); return c }
{
  const h = host(['a']); let calls = 0
  const c = await controller(h, async () => { calls += 1; return true }); c.toggleModel('b'); await c.whenIdle()
  check(calls === 1 && h.mutates === 1 && h.value.models.length === 0, 'async live proof runs once before first model mutate and allows current complete evidence', JSON.stringify({ calls, mutates: h.mutates, final: h.value.models })); c.dispose()
}
{
  const h = host(['a']); let calls = 0
  const c = await controller(h, async () => { calls += 1; return 'models-context-changed' }); c.toggleModel('b'); await c.whenIdle()
  check(calls === 1 && h.mutates === 0 && c.getState().errors.models?.code === 'models-context-changed', 'async proof rejection cancels first mutate with zero write'); c.dispose()
}
{
  const h = host(['a']); let calls = 0
  const c = await controller(h, async () => { calls += 1; throw new Error('remote down') }); c.toggleModel('b'); await c.whenIdle()
  check(calls === 1 && h.mutates === 0 && c.getState().errors.models?.code === 'models-context-changed', 'async proof transport throw fails closed with zero write'); c.dispose()
}
{
  const h = host(['a'], [async () => ({ ok: false, error: { code: 'settings/conflict' } })])
  let calls = 0
  const c = await controller(h, async () => { calls += 1; return calls === 1 ? true : false }); c.toggleModel('b'); await c.whenIdle()
  check(calls === 2 && h.mutates === 1 && c.getState().errors.models?.code === 'models-context-changed', 'conflict retry re-runs async proof and blocks second mutate', JSON.stringify({ calls, mutates: h.mutates, err: c.getState().errors.models })); c.dispose()
}
{
  const h = host(['a'], [async () => ({ ok: false, error: { code: 'settings/rejected' } })])
  let calls = 0
  const c = await controller(h, async () => { calls += 1; return calls === 1 ? true : false }); c.toggleModel('b'); await c.whenIdle()
  check(h.mutates === 1 && c.getState().retry.models !== undefined, 'rejected intent retains manual retry')
  c.retry('models'); await c.whenIdle()
  check(calls === 2 && h.mutates === 1 && c.getState().errors.models?.code === 'models-context-changed', 'manual retry re-runs async proof and refuses changed live evidence with zero new write', JSON.stringify({ calls, mutates: h.mutates, err: c.getState().errors.models })); c.dispose()
}
{
  const h = host(['a']); let calls = 0
  const c = await controller(h, async () => { calls += 1; return false }); c.toggleProfile(); await c.whenIdle()
  check(calls === 0 && h.mutates === 1 && h.value.injectThirdPartyProfile === true, 'non-model profile write never calls catalogue proof hook'); c.dispose()
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
