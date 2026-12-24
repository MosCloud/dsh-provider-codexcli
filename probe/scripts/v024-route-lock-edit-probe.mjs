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
import { planRawRouteMigration } from '../../lib/route-migration.js'
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const id = 'llm-codex-cli'
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
if (process.env.V024_RAW_LAYER_PROBE !== '1') { console.log('NOT RUN: set V024_RAW_LAYER_PROBE=1 for isolated rc.5 lock-edit probe'); process.exit(0) }
const T = mkdtempSync(join(tmpdir(), 'v024-raw-layer-'))
const bin = join(T,'fake-codex.mjs'); writeFileSync(bin, `#!/usr/bin/env node\nif(process.argv.includes('--version')){console.log('codex-cli 0.180.0');process.exit(0)}\nprocess.exit(0)\n`); chmodSync(bin, 0o755)
const mk = (name, config) => {
  const dir = join(T, name, 'profiles/synthetic'); mkdirSync(join(dir,'node_modules'),{recursive:true})
  symlinkSync(root, join(dir,'node_modules/dsh-provider-codexcli'))
  symlinkSync('/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai', join(dir,'node_modules/@deepseek-ai'))
  writeFileSync(join(dir,'package.json'), JSON.stringify({name:'synthetic',private:true,dsh:{profile:{bundles:['dsh-provider-codexcli']}}}))
  const patchPath = join(dir,'cordis.patch.yml')
  writeFileSync(patchPath, stringify([{ id, config: { codexBin: bin, ...config } }]))
  writeFileSync(join(dir,'blank.yml'), '[]\n')
  return { dir, home: join(T,name,'home'), patchPath, name, cwd: dir, overlayPaths: [], startedBundles: [], installAnchor: '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh/package.json', telemetryDisabledEnv: '1', blank: join(dir,'blank.yml') }
}

const cases = [
  ['v2-override', { routes: { 'codex-cli-chat': { displayName: 'Old Chat', mode: 'chat', tools: false, serviceTier: 'default' } }, routeDefaultsVersion: 2 }],
]
try {
  for (const [name, config] of cases) {
    const pc = mk(name, config)
    process.env.DSH_HOME = pc.home; process.env.DSH_CODEXCLI_BINDINGS = join(T,name,'bindings.json'); process.env.DSH_TELEMETRY_MODE='DISABLED'; process.env.CODEX_HOME = join(T,name,'codex-home'); mkdirSync(pc.home,{recursive:true}); mkdirSync(process.env.CODEX_HOME,{recursive:true})
    const ctx = new Context(); ctx.baseUrl = pathToFileURL(pc.dir).href + '/'; ctx.provide('profileContext', pc)
    await ctx.plugin(Loader); await ctx.plugin(LlmRuntime); await ctx.plugin(ConfigEditor); await ctx.plugin(SettingsForms)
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
    await mountRootInclude(ctx, pc.blank, readProfilePatches('dsh', pc)); await ctx.loader.await(); await new Promise(r=>setTimeout(r,250))
    const afterBytes = readFileSync(pc.patchPath, 'utf8')
    const entry = ctx.loader.entries().find(e=>e.options?.id===id)
    const cfg = ctx.get('configEditor').configuration().find(x=>x.entry===entry)
    const d = ctx.settings.describe().find(x=>x.ns===id)
    const plan = planRawRouteMigration({ rawConfig: entry?.options?.config, inherited: cfg?.inherited, override: cfg?.override, effectiveConfig: d?.value, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true }, 3)
    const beforeEdit = readFileSync(pc.patchPath)
    let editError
    if (entry !== undefined && plan.persistence.kind === 'safe') {
      try {
        await ctx.get('configEditor').edit(entry, (current) => {
          const next = structuredClone(current)
          for (const op of plan.persistence.ops) {
            if (op.path[0] === 'routes') {
              if (next.routes === undefined || typeof next.routes !== 'object' || Array.isArray(next.routes)) next.routes = {}
              if (op.op === 'set') next.routes[op.path[1]] = structuredClone(op.value)
              else delete next.routes[op.path[1]]
            } else if (op.op === 'set') next[op.path[0]] = structuredClone(op.value)
            else delete next[op.path[0]]
          }
          return next
        })
      } catch (error) { editError = error instanceof Error ? error.message : String(error) }
    }
    await new Promise(r=>setTimeout(r,250))
    const afterEdit = readFileSync(pc.patchPath)
    const d2 = ctx.settings.describe().find(x=>x.ns===id)
    const rawAfter = ctx.loader.entries().find(e=>e.options?.id===id)?.options?.config
    if (editError !== undefined || plan.persistence.kind !== 'safe' || Buffer.compare(beforeEdit, afterEdit) === 0
      || JSON.stringify(Object.keys(d2?.value?.routes ?? {})) !== '["codex-cli-work"]'
      || d2?.value?.routeDefaultsVersion !== 3
      || d2?.value?.routes?.['codex-cli-work']?.displayName !== 'Old Chat'
      || Object.hasOwn(rawAfter?.routes ?? {}, 'codex-cli-chat')) throw new Error('lock edit migration assertion failed')
    console.log('LOCK_EDIT_PASS', JSON.stringify({ ops: plan.persistence.ops, marker: d2?.value?.routeDefaultsVersion, work: d2?.value?.routes?.['codex-cli-work'] }))
    if (process.env.V024_RAW_EDIT_SECOND === '1') {
      const savedProfile = readFileSync(pc.patchPath)
      await ctx.fiber.dispose()
      const calls2 = []
      const ctx2 = new Context(); ctx2.baseUrl = pathToFileURL(pc.dir).href + '/'; ctx2.provide('profileContext', pc)
      await ctx2.plugin(Loader); await ctx2.plugin(LlmRuntime); await ctx2.plugin(ConfigEditor); await ctx2.plugin(SettingsForms)
      const s2 = ctx2.get('settings'); const orig2 = s2.mutate.bind(s2)
      s2.mutate = async (ns, ops, rev) => { calls2.push(ops); return { ok: false, error: { code: 'settings/rejected', message: 'second start blocked' } } }
      await mountRootInclude(ctx2, pc.blank, readProfilePatches('dsh', pc)); await ctx2.loader.await(); await new Promise(r=>setTimeout(r,250))
      const afterSecond = readFileSync(pc.patchPath)
      const d3 = ctx2.settings.describe().find(x=>x.ns===id)
      const entry3 = ctx2.loader.entries().find(e=>e.options?.id===id)
      console.log('SECOND_START', JSON.stringify({ profileSame: Buffer.compare(savedProfile, afterSecond) === 0, valueRoutes: Object.keys(d3?.value?.routes ?? {}), marker: d3?.value?.routeDefaultsVersion, rawRoutes: Object.keys(entry3?.options?.config?.routes ?? {}), oldMigrationCalls: calls2.length, oldMigrationOps: calls2[0] ?? [] }))
      await ctx2.fiber.dispose()
    }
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
    console.log('LAYER', JSON.stringify({ name, entryFound: !!entry, rawConfigKeys: Object.keys(entry?.options?.config ?? {}), routesOwn: !!entry && Object.hasOwn(entry.options.config ?? {}, 'routes'), inserted: cfg?.inserted, overrideKeys: Object.keys(cfg?.override ?? {}), inheritedKeys: Object.keys(cfg?.inherited ?? {}), effectiveRoutes: routes, userKeys: Object.keys(d?.user ?? {}), valueRoutes: Object.keys(d?.value?.routes ?? {}), fileChanged: beforeBytes !== afterBytes, mutateCalls: mutateCalls, beforeHasRoutes: /^\s*routes:/m.test(beforeBytes), afterHasRoutes: /^\s*routes:/m.test(afterBytes) }))
    await ctx.fiber.dispose()
  }
} finally { rmSync(T,{recursive:true,force:true}) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
