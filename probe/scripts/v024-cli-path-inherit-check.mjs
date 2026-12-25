#!/usr/bin/env node
// Step 10 05c: real rc.5 settings service + temporary synthetic profile, CLI empty override vs unset.
import { Context } from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js'
import Loader from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/cordis-plugin-loader/lib/index.js'
import { mountRootInclude, readProfilePatches } from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js'
import LlmRuntime from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js'
import SettingsForms from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-settings/lib/index.js'
import ConfigEditor from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-config-editor/lib/index.js'
import { SettingsController as HostSettingsController } from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-api-settings-controller/lib/index.js'
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, readFileSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { stringify } from 'yaml'
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const T = mkdtempSync(join(tmpdir(), 'v024-cli-path-'))
const id = 'llm-codex-cli'
const bin = join(T, 'fake-codex.mjs')
writeFileSync(bin, `#!/usr/bin/env node\nif (process.argv.includes('--version')){console.log('codex-cli 0.180.0');process.exit(0)}\nprocess.exit(0)\n`); chmodSync(bin, 0o755)
const dir = join(T, 'profiles/synthetic')
mkdirSync(join(dir, 'node_modules'), { recursive: true })
symlinkSync(root, join(dir, 'node_modules/dsh-provider-codexcli'))
writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'synthetic', private: true, dsh: { profile: { bundles: [] } } }))
const patchPath = join(dir, 'cordis.patch.yml')
// Explicit overlay equal to the base: active codexBin equals base, but the override is still explicit.
writeFileSync(patchPath, stringify([
  { insert: [{ id, name: 'dsh-provider-codexcli', config: { codexBin: bin, routes: {}, routeDefaultsVersion: 4 } }] },
  { id, name: 'dsh-provider-codexcli', config: { codexBin: bin, routes: {}, routeDefaultsVersion: 4 } },
]))
const blank = join(dir, 'blank.yml'); writeFileSync(blank, '[]\n')
const profileContext = { dir, home: join(T,'home'), patchPath, name: 'synthetic', cwd: dir, overlayPaths: [], startedBundles: [], installAnchor: '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh/package.json', telemetryDisabledEnv: '1' }
process.env.DSH_HOME = profileContext.home; process.env.DSH_CODEXCLI_BINDINGS = join(T,'bindings.json'); process.env.DSH_TELEMETRY_MODE = 'DISABLED'; process.env.CODEX_HOME = join(T,'codex-home'); mkdirSync(profileContext.home,{recursive:true}); mkdirSync(process.env.CODEX_HOME,{recursive:true})
const ctx = new Context()
await ctx.plugin(Loader); await ctx.plugin(LlmRuntime); await ctx.plugin(ConfigEditor); await ctx.plugin(SettingsForms)
ctx.baseUrl = pathToFileURL(dir).href + '/'
ctx.provide('profileContext', profileContext)
try {
  await mountRootInclude(ctx, blank, readProfilePatches('dsh', profileContext))
  await ctx.loader.await()
  await new Promise(r => setTimeout(r, 350))
  const reader = Object.create(HostSettingsController.prototype, { ctx: { value: ctx } })
  const row = async () => { const d = await reader.describe(); const arr = Array.isArray(d) ? d : (d?.namespaces ?? d?.value?.namespaces ?? []); return arr.find(r => r.ns === id) }
  let r = await row()
  check(r !== undefined, 'real rc.5 settings namespace available')
  console.log('ROW0', JSON.stringify({ revision: r.revision, valueBin: r.value?.codexBin, user: r.user, base: r.base, baseBin: r.base?.codexBin }))
  // B5 primary regression: unique explicit codexBin equal to the base must still send unset
  // and settle as genuine inheritance (not skip as an already-settled base-value).
  {
    const { createSettingsHost: createEqualHost } = await import('../../lib/settings-client-bridge.js')
    const { SettingsController: EqualController, cliRestoreKind: restoreKind } = await import('../../lib/settings-controller.js')
    let equalMutates = 0
    const equalFace = {
      async describe() { const d = await reader.describe(); const view = Array.isArray(d) ? { writable: true, namespaces: d } : (d?.namespaces ? d : { writable: true, namespaces: d?.value?.namespaces ?? [] }); return { ok: true, value: view } },
      async mutate(ns, ops, rev) { equalMutates += 1; const entry = await reader.mutate(ns, ops, rev); return { ok: true, value: entry } },
    }
    const equalHost = createEqualHost(equalFace, id)
    const equalCtl = new EqualController(equalHost, { ns: id })
    await equalCtl.start()
    check(equalMutates === 0 && equalCtl.getState().errors.cli === undefined && equalCtl.getState().snapshot?.cliOrigin === 'explicit'
      && equalCtl.getState().snapshot?.userCodexBin === bin && restoreKind(equalCtl.getState().snapshot) === 'base-value',
      'B5 unique explicit base-equal profile starts as explicit base-value',
      JSON.stringify({ err: equalCtl.getState().errors, snap: equalCtl.getState().snapshot }))
    equalCtl.restoreCliInherited(); await equalCtl.whenIdle(); await new Promise(resolve => setTimeout(resolve, 20))
    const equalAfter = await row()
    check(equalMutates === 1 && equalCtl.getState().errors.cli === undefined && equalAfter.value?.codexBin === bin
      && equalAfter.base?.codexBin === bin && (equalAfter.user === undefined || !Object.hasOwn(equalAfter.user, 'codexBin'))
      && equalCtl.getState().snapshot?.cliOrigin === 'unset' && restoreKind(equalCtl.getState().snapshot) === 'inherited',
      'B5 unique explicit base-equal restore sends one unset and reaches genuine inheritance',
      JSON.stringify({ mutates: equalMutates, err: equalCtl.getState().errors, snap: equalCtl.getState().snapshot }))
    equalCtl.dispose()
  }
  // Explicit empty override => PATH semantics, distinct from unset.
  let res = await reader.mutate(id, [{ op: 'set', path: ['codexBin'], value: '' }], r.revision)
  r = await row()
    console.log('SET_EMPTY', JSON.stringify({ ok: res.ok, revision: r.revision, valueBin: r.value?.codexBin, user: r.user, baseBin: r.base?.codexBin }))
  check(r.user?.codexBin === '' && r.value?.codexBin === '', 'explicit set codexBin="" persists effective/user empty override (PATH) distinct from base')
  // Unset => restore inherited base (base bin path).
  res = await reader.mutate(id, [{ op: 'unset', path: ['codexBin'] }], r.revision)
  r = await row()
  console.log('UNSET', JSON.stringify({ ok: res.ok, revision: r.revision, valueBin: r.value?.codexBin, user: r.user, baseBin: r.base?.codexBin }))
  check((r.user === undefined || !Object.hasOwn(r.user, 'codexBin')) && r.value?.codexBin === bin, 'unset codexBin removes override and restores inherited base bin path')
  // Candidate plugin controller + bridge over the real rc.5 host: no false unexpected-response/uncertain.
  const { createSettingsHost } = await import('../../lib/settings-client-bridge.js')
  const { SettingsController, cliRestoreKind } = await import('../../lib/settings-controller.js')
  let faceMutates = 0
  const face = {
    async describe() { const d = await reader.describe(); const view = Array.isArray(d) ? { writable: true, namespaces: d } : (d?.namespaces ? d : { writable: true, namespaces: d?.value?.namespaces ?? [] }); return { ok: true, value: view } },
    async mutate(ns, ops, rev) { faceMutates += 1; const entry = await reader.mutate(ns, ops, rev); return { ok: true, value: entry } },
  }
  const host = createSettingsHost(face, id)
  const ctl = new SettingsController(host, { ns: id })
  await ctl.start()
  check(ctl.getState().status === 'ready' && ctl.getState().snapshot?.value?.codexBin === bin, 'candidate controller starts over bridge with real base path')
  ctl.editCli(''); ctl.commitCli(); await ctl.whenIdle()
  check(ctl.getState().errors.cli === undefined && ctl.getState().snapshot?.value?.codexBin === '' && ctl.getState().snapshot?.cliOrigin === 'explicit',
    'bridge+controller explicit clear reaches explicit empty override with no false conflict', JSON.stringify({ err: ctl.getState().errors.cli, val: ctl.getState().snapshot?.value?.codexBin, origin: ctl.getState().snapshot?.cliOrigin }))
  ctl.restoreCliInherited(); await ctl.whenIdle()
  check(ctl.getState().errors.cli === undefined && ctl.getState().snapshot?.value?.codexBin === bin && ctl.getState().snapshot?.cliOrigin === 'unset',
    'bridge+controller restore inherited reaches base value with no unexpected-response/uncertain', JSON.stringify({ err: ctl.getState().errors.cli, val: ctl.getState().snapshot?.value?.codexBin, origin: ctl.getState().snapshot?.cliOrigin }))
  // B5: with a sibling override (idleRecycleMinutes) rc.5 unset resolves to an explicit base value.
  r = await row()
  await reader.mutate(id, [{ op: 'set', path: ['idleRecycleMinutes'], value: 21 }], r.revision)
  ctl.acceptExternal((await host.describe()).value)
  r = await row()
  ctl.editCli(''); ctl.commitCli(); await ctl.whenIdle(); await new Promise(resolve => setTimeout(resolve, 20))
  r = await row()
  check(r.value?.codexBin === '' && r.user?.codexBin === '', 'sibling idleRecycleMinutes override plus explicit empty CLI override is persisted',
    JSON.stringify({ valueBin: r.value?.codexBin, userBin: r.user?.codexBin, origin: ctl.getState().snapshot?.cliOrigin, err: ctl.getState().errors, baseBin: r.base?.codexBin }))
  ctl.restoreCliInherited(); await ctl.whenIdle(); await new Promise(resolve => setTimeout(resolve, 20))
  const restored = ctl.getState(); r = await row()
  check(restored.errors.cli === undefined && r.value?.codexBin === bin && r.user?.codexBin === bin && r.user?.idleRecycleMinutes === 21
    && restored.snapshot?.cliOrigin === 'explicit' && restored.snapshot?.baseCodexBin === bin && restored.snapshot?.userCodexBin === bin,
    'restore with sibling idleRecycleMinutes override settles as explicit base-value with no unexpected-response and keeps sibling override',
    JSON.stringify({ err: restored.errors, origin: restored.snapshot?.cliOrigin, value: r.value?.codexBin, userBin: r.user?.codexBin, idleRecycleMinutes: r.user?.idleRecycleMinutes }))
  const callsBeforeAgain = faceMutates
  ctl.restoreCliInherited(); await ctl.whenIdle(); await new Promise(resolve => setTimeout(resolve, 20))
  const again = ctl.getState(); const afterAgain = await row()
  check(faceMutates === callsBeforeAgain + 1 && again.errors.cli === undefined && again.snapshot?.value?.codexBin === bin
    && afterAgain.user?.codexBin === bin && again.snapshot?.cliOrigin === 'explicit',
    'restore clicked again while explicit base-value re-sends unset and still settles as base-value', JSON.stringify({ err: again.errors, mutates: [callsBeforeAgain, faceMutates] }))
  ctl.dispose()
  // B5 concurrent-base with a sibling override: Host explicitly rejects the unset
  // with settings/conflict and readback keeps explicit base-value. First write and
  // retry, with and without document-updated before the ACK, must report conflict.
  {
    const other = join(T, 'fake-other.mjs')
    writeFileSync(other, readFileSync(bin)); chmodSync(other, 0o755)
    const waitTick = async (ms = 25) => await new Promise(resolve => setTimeout(resolve, ms))
    const waitUntil = async predicate => { for (let i = 0; i < 80; i += 1) { if (predicate()) return true; await waitTick(10) } return predicate() }
    for (const delivery of ['no-event', 'event-before-ACK', 'ACK-before-event']) for (const retry of [false, true]) {
      r = await row()
      await reader.mutate(id, [
        { op: 'set', path: ['idleRecycleMinutes'], value: 21 },
        { op: 'set', path: ['codexBin'], value: other },
      ], r.revision)
      let conflictMutates = 0
      const codes = []
      const events = []
      const mutations = []
      const externalDeliveries = []
      let acceptExternalCalls = 0
      let conflictCtl, conflictHost, off, releaseEvents
      const eventGate = delivery === 'ACK-before-event' ? new Promise(resolve => { releaseEvents = resolve }) : Promise.resolve()
      const conflictFace = {
        async describe() { const d = await reader.describe(); const view = Array.isArray(d) ? { writable: true, namespaces: d } : (d?.namespaces ? d : { writable: true, namespaces: d?.value?.namespaces ?? [] }); return { ok: true, value: view } },
        async mutate(ns, ops, rev) {
          conflictMutates += 1
          const current = await row()
          mutations.push({ ns, opsLength: ops.length, op: ops[0]?.op, path: Array.isArray(ops[0]?.path) ? [...ops[0].path] : [], expectedRevision: rev, preRevision: current.revision })
          const concurrent = retry && conflictMutates === 1
            ? [{ op: 'set', path: ['idleRecycleMinutes'], value: 22 }]
            : [{ op: 'set', path: ['codexBin'], value: bin }]
          await reader.mutate(id, concurrent, current.revision)
          try {
            const entry = await reader.mutate(ns, ops, rev)
            codes.push('applied')
            return { ok: true, value: entry }
          } catch (error) {
            codes.push(error.code)
            return { ok: false, error: { code: error.code, message: error.message } }
          }
        },
      }
      conflictHost = createSettingsHost(conflictFace, id)
      conflictCtl = new SettingsController(conflictHost, { ns: id })
      await conflictCtl.start()
      const realAcceptExternal = conflictCtl.acceptExternal.bind(conflictCtl)
      conflictCtl.acceptExternal = snapshot => {
        acceptExternalCalls += 1
        const before = conflictCtl.getState()
        realAcceptExternal(snapshot)
        const after = conflictCtl.getState()
        externalDeliveries.push({
          deliveredRevision: snapshot.revision,
          beforeRevision: before.snapshot?.revision,
          afterRevision: after.snapshot?.revision,
          afterKind: after.snapshot === undefined ? undefined : cliRestoreKind(after.snapshot),
          afterOrigin: after.snapshot?.cliOrigin,
          afterWritable: after.snapshot?.writable,
          afterValue: after.snapshot?.value?.codexBin,
          pendingAfter: after.pending.cli === true,
          errorAfter: after.errors.cli?.code,
        })
      }
      if (delivery !== 'no-event') off = ctx.on('settings/document-updated', async (ns, rev) => {
        if (ns !== id) return
        events.push(['event', rev])
        await eventGate
        const pulled = await conflictHost.describe()
        if (pulled.ok) {
          events.push(['pulled', pulled.value.revision])
          conflictCtl.acceptExternal(pulled.value)
        }
      })
      conflictCtl.restoreCliInherited(); await conflictCtl.whenIdle()
      if (delivery === 'ACK-before-event') {
        const captured = await waitUntil(() => events.some(item => item[0] === 'event'))
        releaseEvents()
        const delivered = await waitUntil(() => externalDeliveries.length >= (retry ? 2 : 1))
        check(captured && delivered, `B5 real retry=${retry} ACK-before-event captured host update and actually delivered it`, JSON.stringify({ events, acceptExternalCalls, externalDeliveries }))
      }
      await waitTick(45)
      const conflictState = conflictCtl.getState(); const afterConflict = await row()
      const expectedSibling = retry ? 22 : 21
      const finalRev = afterConflict.revision
      const deliveryState = externalDeliveries.at(-1)
      const expectedDeliveries = delivery === 'no-event' ? 0 : (retry ? 2 : 1)
      const deliveryOk = delivery === 'no-event'
        ? acceptExternalCalls === 0 && externalDeliveries.length === 0 && events.length === 0
        : acceptExternalCalls === expectedDeliveries && externalDeliveries.length === expectedDeliveries
          && deliveryState.deliveredRevision === finalRev && deliveryState.afterRevision === finalRev
          && deliveryState.afterKind === 'base-value' && deliveryState.afterOrigin === 'explicit'
          && deliveryState.afterWritable === true && deliveryState.afterValue === bin
          && deliveryState.pendingAfter === (delivery === 'event-before-ACK')
      const mutationOpsOk = mutations.length === conflictMutates && mutations.every(item => item.ns === id
        && item.opsLength === 1 && item.op === 'unset' && JSON.stringify(item.path) === JSON.stringify(['codexBin'])
        && Number.isInteger(item.expectedRevision) && item.expectedRevision === item.preRevision)
      const codesOk = codes.length === conflictMutates && codes.every(code => code === 'settings/conflict')
      const finalControllerOk = conflictState.snapshot?.revision === finalRev
        && conflictState.snapshot?.writable === true
        && conflictState.snapshot?.value?.codexBin === bin
        && conflictState.snapshot?.cliOrigin === 'explicit'
        && cliRestoreKind(conflictState.snapshot) === 'base-value'
      check(conflictMutates === (retry ? 2 : 1) && conflictState.errors.cli?.code === 'conflict'
        && conflictState.snapshot?.value?.codexBin === bin && cliRestoreKind(conflictState.snapshot) === 'base-value'
        && conflictState.pending.cli !== true && conflictState.optimistic.cli === undefined
        && afterConflict.value?.codexBin === bin && afterConflict.user?.codexBin === bin && afterConflict.user?.idleRecycleMinutes === expectedSibling
        && deliveryOk && mutationOpsOk && codesOk && finalControllerOk,
        `B5 ${retry ? 'retry' : 'first'} ${delivery} explicit conflict: real unset ops, actual delivery, controller final revision/source and Host state`,
        JSON.stringify({ mutates: conflictMutates, codes, codesOk, err: conflictState.errors, pending: conflictState.pending, origin: conflictState.snapshot?.cliOrigin, value: afterConflict.value?.codexBin, userBin: afterConflict.user?.codexBin, idleRecycleMinutes: afterConflict.user?.idleRecycleMinutes, finalRev, controllerRev: conflictState.snapshot?.revision, deliveryOk, mutationOpsOk, finalControllerOk, events, acceptExternalCalls, externalDeliveries, mutations }))
      if (off) off()
      conflictCtl.dispose()
    }
  }
} finally { try { await ctx.fiber.dispose() } catch {} ; rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
