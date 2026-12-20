#!/usr/bin/env node
// Step 8S: ordinary model intents are rejected before host.mutate; Profile/CLI still write.
import { statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
for (const [src, built] of [
  ['src/settings-controller.ts', 'lib/settings-controller.js'],
  ['src/settings-refresh-coordinator.ts', 'lib/settings-refresh-coordinator.js'],
]) {
  if (statSync(join(root, src)).mtimeMs > statSync(join(root, built)).mtimeMs) {
    console.log(`FAIL  ${built} is older than ${src} — run the build first`)
    process.exit(1)
  }
}
const { SettingsController } = await import('../../lib/settings-controller.js')
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }

class FakeHost {
  constructor() {
    this.ns = 'llm-codex-cli'
    this.revision = 1
    this.value = { models: ['a'], injectThirdPartyProfile: false, codexBin: '/old' }
    this.user = { models: ['a'] }
    this.mutates = []
    this.describes = 0
  }
  entry() { return { ns: this.ns, revision: this.revision, writable: true, value: structuredClone(this.value), user: structuredClone(this.user) } }
  async describe() { this.describes += 1; return { ok: true, value: this.entry() } }
  async mutate(ns, ops, expected) {
    this.mutates.push({ ns, ops: structuredClone(ops), expected })
    if (ns !== this.ns) return { ok: false, error: { code: 'settings/missing-namespace' } }
    if (expected !== this.revision) return { ok: false, error: { code: 'settings/conflict' } }
    for (const op of ops) {
      if (op.op === 'set') this.value[op.path[0]] = structuredClone(op.value)
      else delete this.value[op.path[0]]
    }
    this.revision += 1
    return { ok: true, value: this.entry() }
  }
}
const host = new FakeHost()
const controller = new SettingsController(host, { ns: host.ns, validateModels: () => false })
await controller.start()
check(controller.getState().status === 'ready' && host.mutates.length === 0, 'controller becomes ready without writes')
controller.toggleModel('b')
controller.toggleModel('a')
controller.retry('models')
await controller.whenIdle()
check(host.mutates.length === 0 && host.value.models.join(',') === 'a',
  'model enable/disable/retry intents are rejected before any mutate', JSON.stringify({ mutates: host.mutates, models: host.value.models }))
check(controller.getState().errors.models !== undefined, 'rejected model intent leaves an explicit model error, not a silent write')
controller.toggleProfile()
await controller.whenIdle()
check(host.mutates.length === 1 && host.mutates[0].ops[0].path[0] === 'injectThirdPartyProfile' && host.value.injectThirdPartyProfile === true,
  'Profile switch still performs its ordinary write', JSON.stringify(host.mutates))
controller.editCli('/typed')
controller.commitCli()
await controller.whenIdle()
check(host.mutates.length === 2 && host.mutates[1].ops[0].path[0] === 'codexBin' && host.value.codexBin === '/typed'
  && host.value.models.join(',') === 'a', 'CLI commit still writes and leaves models untouched', JSON.stringify(host.mutates))
controller.dispose()
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
