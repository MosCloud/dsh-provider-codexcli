#!/usr/bin/env node
// Step 11 prerequisite: inspect real rc.5 raw config layers for route migration decisions.
import { Context } from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js'
import Loader from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/cordis-plugin-loader/lib/index.js'
import { mountRootInclude, readProfilePatches } from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js'
import LlmRuntime from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js'
import SettingsForms from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-settings/lib/index.js'
import ConfigEditor from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-config-editor/lib/index.js'
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, readFileSync, rmSync, chmodSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { stringify } from 'yaml'
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const id = 'llm-codex-cli'
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
if (process.env.V024_RAW_LAYER_PROBE !== '1') { console.log('NOT RUN: set V024_RAW_LAYER_PROBE=1 for isolated rc.5 raw-layer probe'); process.exit(0) }
const T = mkdtempSync(join(tmpdir(), 'v024-raw-layer-'))
const fakeLog = join(T,'fake-cli-calls.log')
const bin = join(T,'fake-codex.mjs'); writeFileSync(bin, `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(fakeLog)}, JSON.stringify(process.argv.slice(2))+'\\n')\nif(process.argv.includes('--version')){console.log('codex-cli 0.180.0');process.exit(0)}\nprocess.exit(0)\n`); chmodSync(bin, 0o755)
const mk = (name, config) => {
  const dir = join(T, name, 'profiles/synthetic'); mkdirSync(join(dir,'node_modules'),{recursive:true})
  symlinkSync(root, join(dir,'node_modules/dsh-provider-codexcli'))
  symlinkSync('/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai', join(dir,'node_modules/@deepseek-ai'))
  writeFileSync(join(dir,'package.json'), JSON.stringify({name:'synthetic',private:true,dsh:{profile:{bundles:[]}}}))
  const patchPath = join(dir,'cordis.patch.yml')
  writeFileSync(patchPath, stringify([{ insert: [{ id, name: 'dsh-provider-codexcli', config: { codexBin: bin, ...config } }] }]))
  writeFileSync(join(dir,'blank.yml'), '[]\n')
  return { dir, home: join(T,name,'home'), patchPath, name, cwd: dir, overlayPaths: [], startedBundles: [], installAnchor: '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh/package.json', telemetryDisabledEnv: '1', blank: join(dir,'blank.yml') }
}
const cases = [
  ['explicit-routes', { routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, routeDefaultsVersion: 3 }],
  ['omitted-routes', { routeDefaultsVersion: 3 }],
  ['explicit-empty', { routes: {}, routeDefaultsVersion: 3 }],
  ['disabled-defaults', { routeDefaultsVersion: 3, disabledDefaultRoutes: ['codex-cli-work','codex-cli-agent'] }],
  ['v2-insert-chat', { routes: { 'codex-cli-chat': { displayName: 'Old Chat', mode: 'chat', tools: false, serviceTier: 'default' } }, routeDefaultsVersion: 2 }],
  ['dynamic-nested', { routes: { 'codex-cli-chat': { displayName: { __jsExpr: '"Dyn Chat"' }, mode: 'chat', tools: false, serviceTier: 'default' } }, routeDefaultsVersion: 2 }],
]
try {
  for (const [name, config] of cases) {
    const pc = mk(name, config)
    if (existsSync(fakeLog)) rmSync(fakeLog)
    process.env.DSH_HOME = pc.home; process.env.DSH_CODEXCLI_BINDINGS = join(T,name,'bindings.json'); process.env.DSH_TELEMETRY_MODE='DISABLED'; process.env.CODEX_HOME = join(T,name,'codex-home'); mkdirSync(pc.home,{recursive:true}); mkdirSync(process.env.CODEX_HOME,{recursive:true})
    const ctx = new Context(); ctx.baseUrl = pathToFileURL(pc.dir).href + '/'; ctx.provide('profileContext', pc)
    await ctx.plugin(Loader); await ctx.plugin(LlmRuntime); await ctx.plugin(ConfigEditor); await ctx.plugin(SettingsForms)
    const editCalls = []
    const registeredProviders = []
    const llmSvc = ctx.llm ?? ctx.get('llm')
    if (llmSvc !== undefined && typeof llmSvc.registerAdapter === 'function') {
      const originalRegister = llmSvc.registerAdapter.bind(llmSvc)
      llmSvc.registerAdapter = (providers, ...rest) => { registeredProviders.push(...providers); return originalRegister(providers, ...rest) }
    }
    const ceSvc = ctx.get('configEditor')
    if (ceSvc !== undefined && typeof ceSvc.edit === 'function') { const originalEdit = ceSvc.edit.bind(ceSvc); ceSvc.edit = async (entry, change) => { editCalls.push(entry?.options?.id); return await originalEdit(entry, change) } }
    const refreshTimers = []
    const originalSetInterval = globalThis.setInterval
    globalThis.setInterval = (fn, ms, ...args) => { const handle = originalSetInterval(fn, ms, ...args); if (ms === 15_000) refreshTimers.push(fn); return handle }
    const beforeBytes = readFileSync(pc.patchPath, 'utf8')
    const mutateCalls = []
    const settingsSvc = ctx.get('settings')
    if (settingsSvc !== undefined && typeof settingsSvc.mutate === 'function') {
      const originalMutate = settingsSvc.mutate.bind(settingsSvc)
      settingsSvc.mutate = async (ns, ops, rev) => {
        const preEntry = ctx.loader.entries().find(e => e.options?.id === id)
        const preCfg = ctx.get('configEditor').configuration().find(x => x.entry === preEntry)
        const preDesc = ctx.settings.describe().find(x => x.ns === id)
        mutateCalls.push({ ns, ops: structuredClone(ops), rev, preRawHasRoutes: !!preEntry && Object.hasOwn(preEntry.options?.config ?? {}, 'routes'), preRawRoutesKeys: Object.keys(preEntry?.options?.config?.routes ?? {}), preOverrideHasRoutes: !!preCfg && Object.hasOwn(preCfg.override ?? {}, 'routes'), preInheritedHasRoutes: !!preCfg && Object.hasOwn(preCfg.inherited ?? {}, 'routes'), preInserted: preCfg?.inserted, preRevision: preDesc?.revision, preUserKeys: Object.keys(preDesc?.user ?? {}), preValueRoutes: Object.keys(preDesc?.value?.routes ?? {}) })
        if (process.env.V024_RAW_LAYER_BLOCK === '1') return { ok: false, error: { code: 'settings/rejected', message: 'probe blocked write' } }
        return await originalMutate(ns, ops, rev)
      }
    }
    try { await mountRootInclude(ctx, pc.blank, readProfilePatches('dsh', pc)); await ctx.loader.await(); await new Promise(r=>setTimeout(r,250)) } finally { globalThis.setInterval = originalSetInterval }
    const afterBytes = readFileSync(pc.patchPath, 'utf8')
    const callsBeforeTick = existsSync(fakeLog) ? readFileSync(fakeLog,'utf8').trim().split('\n').filter(Boolean).length : 0
    if (refreshTimers.length === 1) { void refreshTimers[0](); await new Promise(r=>setTimeout(r,180)) }
    const callsAfterTick = existsSync(fakeLog) ? readFileSync(fakeLog,'utf8').trim().split('\n').filter(Boolean).length : 0
    const entry = ctx.loader.entries().find(e=>e.options?.id===id)
    const cfg = ctx.get('configEditor').configuration().find(x=>x.entry===entry)
    const d = ctx.settings.describe().find(x=>x.ns===id)
    const routes = Object.keys(cfg?.override?.routes ?? cfg?.inherited?.routes ?? {})
    if (process.env.V024_RAW_LAYER_LOCK === '1' && entry !== undefined) {
      const ce = ctx.get('configEditor')
      const homeFile = join(pc.home, 'cordis.patch.yml')
      const beforeProfile = readFileSync(pc.patchPath)
      const beforeHome = existsSync(homeFile) ? readFileSync(homeFile) : undefined
      let callbackSeen
      let skipError
      try {
        await ce.edit(entry, (current, inherited) => {
          const rev = ctx.settings.describe().find(x => x.ns === id)?.revision
          const fiberIdentity = entry.fiber !== undefined && entry.fiber === entry.fiber
          callbackSeen = { currentRoutes: Object.keys(current.routes ?? {}), hasRoutes: Object.hasOwn(current, 'routes'), inheritedRoutes: Object.keys(inherited.routes ?? {}), revision: rev, fiberIdentity }
          throw new Error('probe-skip-edit')
        })
      } catch (error) { skipError = error instanceof Error ? error.message : String(error) }
      const afterProfile = readFileSync(pc.patchPath)
      const afterHome = existsSync(homeFile) ? readFileSync(homeFile) : undefined
      const profileSame = Buffer.compare(beforeProfile, afterProfile) === 0
      const homeSame = (beforeHome === undefined) === (afterHome === undefined) && (beforeHome === undefined || Buffer.compare(beforeHome, afterHome) === 0)
      const entryStill = [...ctx.loader.entries()].includes(entry)
      check(skipError === 'probe-skip-edit', `lock ${name}: skip exception surfaces`)
      check(profileSame && homeSame && entryStill, `lock ${name}: skip preserves profile/home raw bytes and entry identity`, JSON.stringify({ callbackSeen, profileSame, homeSame, entryStill }))
    }
    if (process.env.V024_RAW_LAYER_LOCK !== '1') {
      const expectedEdit = name === 'omitted-routes' ? { calls: 1, changed: true } : { calls: 0, changed: false }
      const expectedRoutes = name === 'omitted-routes' ? ['codex-cli-agent','codex-cli-work'] : name === 'explicit-routes' ? ['codex-cli-work'] : name === 'v2-insert-chat' || name === 'dynamic-nested' ? ['codex-cli-work'] : []
      check(editCalls.length === expectedEdit.calls && (beforeBytes !== afterBytes) === expectedEdit.changed && mutateCalls.length === 0 && JSON.stringify([...registeredProviders].sort()) === JSON.stringify(expectedRoutes) && (!['explicit-empty','disabled-defaults'].includes(name) || !existsSync(fakeLog) || readFileSync(fakeLog,'utf8').trim() === '') && (expectedRoutes.length === 0 ? refreshTimers.length === 0 && callsAfterTick === 0 : refreshTimers.length === 1 && callsAfterTick > callsBeforeTick),
        `default wiring ${name}: edit count, zero old mutate, file change, registered routes and zero-route CLI silence`, JSON.stringify({ editCalls, oldMutate: mutateCalls.length, changed: beforeBytes !== afterBytes, registeredProviders, refreshTimers: refreshTimers.length, tickCalls: [callsBeforeTick, callsAfterTick], fakeCliCalls: existsSync(fakeLog) ? readFileSync(fakeLog,'utf8').trim().split('\n').filter(Boolean).length : 0 }))
    }
    console.log('LAYER', JSON.stringify({ name, entryFound: !!entry, rawConfigKeys: Object.keys(entry?.options?.config ?? {}), routesOwn: !!entry && Object.hasOwn(entry.options.config ?? {}, 'routes'), inserted: cfg?.inserted, overrideKeys: Object.keys(cfg?.override ?? {}), inheritedKeys: Object.keys(cfg?.inherited ?? {}), effectiveRoutes: routes, userKeys: Object.keys(d?.user ?? {}), valueRoutes: Object.keys(d?.value?.routes ?? {}), fileChanged: beforeBytes !== afterBytes, mutateCalls: mutateCalls, beforeHasRoutes: /^\s*routes:/m.test(beforeBytes), afterHasRoutes: /^\s*routes:/m.test(afterBytes) }))
    await ctx.fiber.dispose()
  }
} finally { rmSync(T,{recursive:true,force:true}) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
