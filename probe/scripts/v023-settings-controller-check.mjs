#!/usr/bin/env node
// Offline red/green contract for the pure v0.2.3 instant-settings controller.
import { SettingsController } from '../../lib/settings-controller.js'
let failed = 0
const check = (ok, label, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`); if (!ok) failed += 1 }
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
class Host {
  constructor() { this.ns = 'llm-codex-cli'; this.revision = 1; this.writable = true; this.value = { injectThirdPartyProfile: false, models: [], codexBin: '/old' }; this.status = 'ok'; this.queue = []; this.waiters = []; this.maxInFlight = 0; this.inFlight = 0; this.calls = []; this.auto = true; this.hold = [] }
  snapshot() { return { ns: this.ns, revision: this.revision, writable: this.writable, value: structuredClone(this.value) } }
  async describe() { return { ok: true, value: this.snapshot() } }
  async mutate(ns, ops, expected) {
    this.calls.push({ ops: structuredClone(ops), expected })
    this.inFlight += 1; this.maxInFlight = Math.max(this.maxInFlight, this.inFlight)
    if (!this.auto) await new Promise(r => this.hold.push(r))
    else await Promise.resolve()
    this.inFlight -= 1
    if (this.status === 'reject') return { ok: false, error: { code: 'settings/rejected', message: 'no' } }
    if (this.status === 'lost') { this.apply(ops); return Promise.reject(Object.assign(new Error('lost'), { code: 'transport/unknown' })) }
    if (expected !== this.revision) return { ok: false, error: { code: 'settings/conflict' } }
    this.apply(ops); return { ok: true, value: this.snapshot() }
  }
  apply(ops) { for (const op of ops) { const k = op.path[0]; if (op.op === 'set') this.value[k] = structuredClone(op.value); else delete this.value[k] } this.revision += 1 }
  external(mutator) { mutator(this.value); this.revision += 1 }
  release() { const r = this.hold.shift(); r?.() }
}
const waitFor = async (predicate, ms = 500) => { const end = Date.now() + ms; while (Date.now() < end) { if (predicate()) return true; await new Promise(r => setTimeout(r, 5)) } return false }
const host = new Host(); const catalog = ['gpt-a', 'gpt-b', 'gpt-c']
const ctl = new SettingsController(host, { ns: host.ns, getCatalog: () => catalog })
await ctl.start()
check(ctl.getState().status === 'ready' && ctl.getState().snapshot?.revision === 1, 'starts from confirmed Host snapshot')
// Serial queue and one commit per valid intent.
host.auto = false
ctl.setProfile(true); ctl.toggleModel('gpt-a')
await waitFor(() => host.calls.length === 1)
check(host.maxInFlight === 1 && host.calls.length === 1, 'profile write starts and model intent waits behind it', { calls: host.calls.length })
host.release(); await waitFor(() => host.calls.length === 2); host.release(); await waitFor(() => !ctl.getState().busy)
check(host.maxInFlight === 1 && host.value.injectThirdPartyProfile === true && host.value.models.join() === 'gpt-b,gpt-c', 'strictly one in-flight write; model removal materializes explicit set')
// All->off two; first rejected cancels dependent second and restores confirmed.
host.auto = true; ctl.setAllModels(); await waitFor(() => !ctl.getState().busy && host.value.models.length === 0)
const rev = host.revision; host.auto = false; host.status = 'reject'
const beforeRejectedModels = host.calls.length
ctl.toggleModel('gpt-a'); ctl.toggleModel('gpt-b')
await waitFor(() => host.calls.length > beforeRejectedModels)
host.release()
await waitFor(() => !ctl.getState().busy)
check(host.value.models.length === 0 && host.revision === rev && ctl.getState().errors.models?.code === 'dependent-cancelled' && host.calls.length === beforeRejectedModels + 1, 'rejected model predecessor cancels dependent full-set intent', { calls: host.calls.slice(beforeRejectedModels), error: ctl.getState().errors.models })
// Stale retry disappears when external same-field changed.
host.status = 'ok'; host.auto = true; ctl.acceptExternal(host.snapshot())
host.status = 'reject'; host.auto = true; ctl.toggleModel('gpt-a'); await waitFor(() => !ctl.getState().busy && !!ctl.getState().errors.models)
host.external(v => { v.models = ['gpt-b'] }); ctl.acceptExternal(host.snapshot())
check(ctl.getState().errors.models === undefined && !Object.hasOwn(ctl.getState().snapshot?.value ?? {}, 'never'), 'external same-field update clears stale retry/error')
host.status = 'ok'
// CLI uncommitted draft cannot overwrite external edit.
ctl.editCli('/draft'); host.external(v => { v.codexBin = '/remote' }); ctl.acceptExternal(host.snapshot()); ctl.commitCli()
check(host.value.codexBin === '/remote' && ctl.getState().errors.cli?.code === 'external-edit', 'unsubmitted CLI draft conflicts with external path')
// CLI A confirms while B is only a draft: keep B and advance baseline.
host.auto = false; host.calls.length = 0
ctl.editCli('/A'); ctl.commitCli(); await waitFor(() => host.calls.length === 1)
ctl.editCli('/B'); host.release(); await waitFor(() => host.value.codexBin === '/A'); await waitFor(() => !ctl.getState().busy)
check(ctl.getState().cliDraft === '/B', 'CLI confirmed A keeps newer unsubmitted draft B')
ctl.commitCli(); await waitFor(() => host.calls.length === 2); host.release(); await waitFor(() => !ctl.getState().busy)
check(host.value.codexBin === '/B' && ctl.getState().cliDraft === undefined, 'B baseline advanced to A and commits exactly once')
// Lost receipt: Host committed, re-read converges without duplicate.
host.auto = true; host.status = 'lost'; host.calls.length = 0
ctl.setProfile(false); await waitFor(() => host.value.injectThirdPartyProfile === false && !ctl.getState().busy)
check(host.calls.length === 1 && ctl.getState().errors.profile === undefined, 'unknown receipt reconciles by re-read without blind replay', { calls: host.calls.length })
// Readonly blocks direct intents and dispose cancels timers/results.
host.status = 'ok'; host.writable = false; ctl.acceptExternal(host.snapshot()); const rr = host.revision; const calls = host.calls.length
ctl.setProfile(true); ctl.retry('profile'); await new Promise(r => setTimeout(r, 20))
check(host.revision === rr && host.calls.length === calls, 'readonly blocks direct set/retry without Host calls')
ctl.dispose(); check(ctl.getState().busy === false, 'dispose exposes no active writer')
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed ? 1 : 0
