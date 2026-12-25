#!/usr/bin/env node
// Step 3 B5 real rc.5 settings service + temporary synthetic profile: CLI draft/conflict,
// stale ACK and revert-collapse matrix. No real model calls or user profile writes.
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
let failed = 0, passed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const root = process.cwd()
const source=root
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
const { createSettingsHost } = await import(source + '/lib/settings-client-bridge.js')
const { SettingsController,cliRestoreKind } = await import(source + '/lib/settings-controller.js')
const typed=join(T,'fake-other.mjs')
writeFileSync(typed, readFileSync(bin));chmodSync(typed,0o755)
const alt=join(T,'fake-third.mjs')
writeFileSync(alt, readFileSync(bin));chmodSync(alt,0o755)
const opsSet = value=>[{op:'set',path:['codexBin'],value}]
const pathB = join(T,'B.mjs')
writeFileSync(pathB, readFileSync(bin));chmodSync(pathB,0o755)
const pathName = p => p===bin?'base':p===typed?'old':p===alt?'A':p===pathB?'B':String(p)
for(const mode of ['conflict-restore','conflict-restore-before-enter-no-event','conflict-restore-before-enter','conflict-restore-before-enter-empty','conflict-restore-before-enter-retry','conflict','conflict-before-enter','conflict-before-enter-retry','ok','restore-before-enter','stale','stale-restore','stale-retry','stale-lost','revert','revert-collapse','revert-collapse-restore','revert-collapse-retry','revert-collapse-lost']) {
const next = mode.endsWith('-empty') ? '' : pathB
const equal = false
const reject = mode.startsWith('conflict')
const third = mode.startsWith('revert')
const stale = mode.startsWith('stale')
const firstUnset = mode.includes('restore') || equal
const lateCommit = mode.includes('before-enter')
const noEvent = mode.includes('no-event')
const preType = mode.includes('before-type')
const retry = mode.includes('retry')
const want = firstUnset?bin:alt
const log=[], events=[], operations=[]
const entered=Promise.withResolvers(), release=Promise.withResolvers()
const start=Promise.withResolvers(),receipt=Promise.withResolvers()
const show=(tag)=>{ const st=ctl.getState(); log.push([tag,'rev',st.snapshot.revision,'kind',cliRestoreKind(st.snapshot),'val',pathName(st.snapshot.value.codexBin),'draft',pathName(st.cliDraft),'pending',!!st.pending.cli,'err',st.errors.cli?.code]) }
if(!equal) await reader.mutate(id,[{op:'set',path:['idleRecycleMinutes'],value:21},...opsSet(typed)],(await row()).revision)
const deliver=async()=>{ const rev=events.at(-1);const r=await host.describe(); if(!r.ok || rev!==r.value.revision)throw Error('absent event for rev '+rev+' current '+r.value.revision); ctl.acceptExternal(r.value); show('event') }
const face={
  async describe(){const d=await reader.describe();return{ok:true,value:Array.isArray(d)?{writable:true,namespaces:d}:d}},
  async mutate(ns,ops,rev){
    operations.push([ops[0].op==='unset'?'unset':pathName(ops[0].value),rev])
    if(retry&&operations.length===1)await reader.mutate(id,[{op:'set',path:['idleRecycleMinutes'],value:23}],rev)
    const current=operations.length===(retry?2:1)
    if(current){entered.resolve();await release.promise}
    if(current&&reject)await reader.mutate(id,opsSet(want),rev)
    let result
    try{
      const value=await reader.mutate(ns,ops,rev)
      result={ok:true,value}
    }catch(e){if(!e.code)throw e;result={ok:false,error:{code:e.code,message:e.message}}}
    if(current){
      if(!noEvent&&!mode.includes('collapse'))await deliver()
      if(stale||third){await reader.mutate(id,third?opsSet(typed):[{op:'set',path:['idleRecycleMinutes'],value:22}],(await row()).revision);await deliver();if(mode.includes('collapse'))await deliver()}
      start.resolve();await receipt.promise
      if(mode.includes('lost'))result={ok:false,error:{code:'gateway/internal'}}
    }
    log.push(result.ok?['ACK',result.value.revision]:['reject',result.error.code])
    return result
  }
}
const host=createSettingsHost(face,id)
const ctl=new SettingsController(host,{ns:id})
await ctl.start();show('initial')
const off=ctx.on('settings/document-updated',(ns,rev)=>{if(ns===id)events.push(rev)})
if(firstUnset)ctl.restoreCliInherited()
else{ctl.editCli(alt);ctl.commitCli()}
await entered.promise
if(!preType){ctl.editCli(next);if(!lateCommit)ctl.commitCli();show('typed')}
release.resolve(); await start.promise
if(preType)ctl.editCli(next)
if(lateCommit||preType){ctl.commitCli();show('late commit')}
receipt.resolve();await ctl.whenIdle();show('idle')
const final=await row()
const target=third?typed:reject?want:next
const expected=Array(retry?2:1).fill(firstUnset?'unset':'A')
if(!reject&&!third)expected.push(pathName(next))
const state=ctl.getState()
const ok=final.value.codexBin===target&&JSON.stringify(operations.map(x=>x[0]))===JSON.stringify(expected)&&!!state.errors.cli===(reject||third)&&!state.pending.cli&&(!reject||log.some(x=>x[0]==='reject'&&x[1]==='settings/conflict'))
if(ok) passed+=1; else { failed+=1; process.exitCode=1 }
console.log(`${ok?'PASS':'FAIL'}  R6 real ${mode}  ${JSON.stringify({operations,actual:pathName(final.value.codexBin),expectedOps:expected,sibling:final.user?.idleRecycleMinutes,err:state.errors.cli?.code})}`)
off();ctl.dispose()
}
// R7 real rc.5 matrix: same-value source change, third-value stale receipt, unrelated predecessor.
{
  const pathX = join(T, 'X.mjs'); writeFileSync(pathX, readFileSync(bin)); chmodSync(pathX, 0o755)
  const pathC = join(T, 'C.mjs'); writeFileSync(pathC, readFileSync(bin)); chmodSync(pathC, 0o755)
  const resetState = async () => { const r = await row(); await reader.mutate(id, [{ op: 'set', path: ['idleRecycleMinutes'], value: 21 }, ...opsSet(typed)], r.revision) }
  const deliver = async (ctl, host, events) => { const rev = events.at(-1); const pulled = await host.describe(); if (!pulled.ok || rev !== pulled.value.revision) throw Error(`absent event ${rev}`); ctl.acceptExternal(pulled.value) }
  const faceOf = (operations, onFirst) => ({
    async describe() { const d = await reader.describe(); return { ok: true, value: Array.isArray(d) ? { writable: true, namespaces: d } : d } },
    async mutate(ns, ops, rev) {
      const name = ops[0].op === 'unset' ? 'unset' : ops[0].value === pathC ? 'C' : ops[0].value === pathX ? 'X' : pathName(ops[0].value)
      operations.push(name)
      const custom = await onFirst(name, ns, ops, rev, operations.length)
      if (custom !== undefined) return custom
      try { const entry = await reader.mutate(ns, ops, rev); return { ok: true, value: entry } } catch (error) { return { ok: false, error: { code: error.code, message: error.message } } }
    },
  })
  const runCase = async (label, setup) => {
    await resetState()
    const events = []
    const off = ctx.on('settings/document-updated', (ns, rev) => { if (ns === id) events.push(rev) })
    const operations = []
    const entered = Promise.withResolvers(), release = Promise.withResolvers()
    let host, ctl, firstHandler
    const face = faceOf(operations, async (name, ns, ops, rev, count) => {
      if (count === 1) { entered.resolve(); await release.promise; return firstHandler(ns, ops, rev) }
      return undefined
    })
    host = createSettingsHost(face, id); ctl = new SettingsController(host, { ns: id })
    try {
      await setup({ ctl, host, events, operations, entered, release, deliver, setFirst: handler => { firstHandler = handler } })
      await ctl.whenIdle(); await new Promise(resolve => setTimeout(resolve, 30))
      return { ctl, host, events, operations, final: await row(), state: ctl.getState() }
    } finally { off(); ctl.dispose() }
  }
  for (const mode of ['source-change', 'idleRecycleMinutes-only', 'after-second']) {
    const { operations, final, state } = await runCase(mode, async ({ ctl, host, events, entered, release, deliver, setFirst }) => {
      setFirst(async (ns, ops, rev) => { try { const entry = await reader.mutate(ns, ops, rev); return { ok: true, value: entry } } catch (error) { return { ok: false, error: { code: error.code, message: error.message } } } })
      await ctl.start(); ctl.restoreCliInherited(); await entered.promise
      await reader.mutate(id, opsSet(bin), (await row()).revision); await deliver(ctl, host, events)
      if (mode === 'after-second') {
        await reader.mutate(id, [{ op: 'unset', path: ['idleRecycleMinutes'] }, { op: 'unset', path: ['codexBin'] }], (await row()).revision); await deliver(ctl, host, events)
        ctl.editCli(pathB); ctl.commitCli()
      } else {
        ctl.editCli(pathB)
        if (mode === 'idleRecycleMinutes-only') await reader.mutate(id, [{ op: 'set', path: ['idleRecycleMinutes'], value: 22 }], (await row()).revision)
        else await reader.mutate(id, [{ op: 'unset', path: ['idleRecycleMinutes'] }, { op: 'unset', path: ['codexBin'] }], (await row()).revision)
        await deliver(ctl, host, events); ctl.commitCli()
      }
      release.resolve()
    })
    const ok = mode === 'source-change'
      ? JSON.stringify(operations) === JSON.stringify(['unset']) && final.value?.codexBin === bin && (final.user === undefined || !Object.hasOwn(final.user, 'codexBin')) && state.errors.cli !== undefined && state.pending.cli !== true && state.cliDraft === pathB
      : JSON.stringify(operations) === JSON.stringify(['unset', 'B']) && final.value?.codexBin === pathB && state.errors.cli === undefined && state.pending.cli !== true
    if (ok) passed += 1; else { failed += 1; process.exitCode = 1 }
    console.log(`${ok ? 'PASS' : 'FAIL'}  R7 real same-value source ${mode}  ${JSON.stringify({ operations, actual: pathName(final.value?.codexBin), userBin: final.user?.codexBin, err: state.errors.cli?.code, draft: pathName(state.cliDraft), pending: state.pending.cli })}`)
  }
  for (const restore of [false, true]) for (const outcome of ['success', 'conflict', 'unknown']) {
    let ackEntry
    const { operations, final, state } = await runCase(`third-${restore}-${outcome}`, async ({ ctl, host, events, entered, release, deliver, setFirst }) => {
      setFirst(async (ns, ops, rev) => outcome === 'success' ? { ok: true, value: ackEntry }
        : { ok: false, error: { code: outcome === 'conflict' ? 'settings/conflict' : 'gateway/internal' } })
      await ctl.start()
      if (restore) ctl.restoreCliInherited(); else { ctl.editCli(alt); ctl.commitCli() }
      await entered.promise
      if (outcome === 'success') {
        // Perform the real A write first and hold its actual successful ACK entry.
        const beforeThird = await row()
        ackEntry = await reader.mutate(id, restore ? [{ op: 'unset', path: ['codexBin'] }] : opsSet(alt), beforeThird.revision)
      }
      await reader.mutate(id, opsSet(pathX), (await row()).revision); await deliver(ctl, host, events)
      ctl.editCli(pathB); ctl.commitCli(); release.resolve()
    })
    const expected = [restore ? 'unset' : 'A', 'B']
    const ok = JSON.stringify(operations) === JSON.stringify(expected) && final.value?.codexBin === pathB && state.errors.cli === undefined && state.pending.cli !== true && state.cliDraft === undefined
    if (ok) passed += 1; else { failed += 1; process.exitCode = 1 }
    console.log(`${ok ? 'PASS' : 'FAIL'}  R7 real third-value ${restore ? 'restore' : 'set'} old-${outcome} keeps new B  ${JSON.stringify({ operations, expected, actual: pathName(final.value?.codexBin), err: state.errors.cli?.code, draft: pathName(state.cliDraft), pending: state.pending.cli })}`)
  }
  for (const bOutcome of ['success', 'rejected']) for (const action of ['blur', 'Enter']) {
    await resetState()
    const events = []
    const off = ctx.on('settings/document-updated', (ns, rev) => { if (ns === id) events.push(rev) })
    const operations = []
    const entered = Promise.withResolvers(), release = Promise.withResolvers()
    const face = faceOf(operations, async (name, ns, ops, rev, count) => {
      if (count === 1) { entered.resolve(); await release.promise; return { ok: false, error: { code: 'settings/conflict' } } }
      if (name === 'B' && bOutcome === 'rejected') return { ok: false, error: { code: 'settings/rejected' } }
      return undefined
    })
    const host = createSettingsHost(face, id); const ctl = new SettingsController(host, { ns: id })
    try {
      await ctl.start(); ctl.restoreCliInherited(); await entered.promise
      await reader.mutate(id, opsSet(bin), (await row()).revision); await deliver(ctl, host, events)
      ctl.editCli(pathB); ctl.commitCli(); ctl.editCli(pathC)
      release.resolve(); await ctl.whenIdle(); await new Promise(resolve => setTimeout(resolve, 30))
      ctl.commitCli(action === 'Enter'); await new Promise(resolve => setTimeout(resolve, 80)); await ctl.whenIdle()
      const final = await row(); const state = ctl.getState()
      const shouldWriteC = bOutcome === 'success' || action === 'Enter'
      const expected = shouldWriteC ? ['unset', 'B', 'C'] : ['unset', 'B']
      const expectedFinal = shouldWriteC ? pathC : bin
      const ok = JSON.stringify(operations) === JSON.stringify(expected) && final.value?.codexBin === expectedFinal
        && state.pending.cli !== true
        && (shouldWriteC ? state.errors.cli === undefined && state.cliDraft === undefined : state.errors.cli !== undefined && state.cliDraft === pathC)
      if (ok) passed += 1; else { failed += 1; process.exitCode = 1 }
      console.log(`${ok ? 'PASS' : 'FAIL'}  R7 real unrelated A-reject B-${bOutcome} C-${action}  ${JSON.stringify({ operations, expected, actual: pathName(final.value?.codexBin), err: state.errors.cli?.code, draft: pathName(state.cliDraft), pending: state.pending.cli })}`)
    } finally { off(); ctl.dispose() }
  }
}
} finally { try { await ctx.fiber.dispose() } catch {} ; rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
console.log(`TOTAL ${passed + failed} PASSED ${passed} FAILED ${failed}`)
process.exitCode = failed ? 1 : 0
