#!/usr/bin/env node
// Step 11 prerequisite: inspect real rc.4 raw config layers for route migration decisions.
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
if (process.env.V024_RAW_LAYER_PROBE !== '1') { console.log('NOT RUN: set V024_RAW_LAYER_PROBE=1 for isolated rc.4 raw-layer probe'); process.exit(0) }
const T = mkdtempSync(join(tmpdir(), 'v024-raw-layer-'))
const bin = join(T,'fake-codex.mjs'); writeFileSync(bin, `#!/usr/bin/env node\nif(process.argv.includes('--version')){console.log('codex-cli 0.179.0');process.exit(0)}\nprocess.exit(0)\n`); chmodSync(bin, 0o755)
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

const W = { displayName: 'Work', mode: 'chat', tools: false, serviceTier: 'default' }
const A = { displayName: 'Agent', mode: 'agent', tools: false, serviceTier: 'default' }
const cases = [
  ['v2-override', { routes: { 'codex-cli-chat': { displayName: 'Old Chat', mode: 'chat', tools: false, serviceTier: 'default' } }, routeDefaultsVersion: 2 }, ['codex-cli-work'], true],
  ['v3-empty', { routes: {}, routeDefaultsVersion: 3 }, [], false],
  ['v3-work', { routes: { 'codex-cli-work': W }, routeDefaultsVersion: 3 }, ['codex-cli-work'], false],
  ['v3-agent', { routes: { 'codex-cli-agent': A }, routeDefaultsVersion: 3 }, ['codex-cli-agent'], false],
  ['v3-disabled', { routeDefaultsVersion: 3, disabledDefaultRoutes: ['codex-cli-work','codex-cli-agent'] }, [], false],
  ['custom-route', { routes: { 'my-custom-route': { displayName: 'Custom', mode: 'chat', tools: false, serviceTier: 'default' } }, routeDefaultsVersion: 3 }, ['my-custom-route'], false],
  ['dynamic-nested', { routes: { 'codex-cli-chat': { displayName: { __jsExpr: '"Dyn Chat"' }, mode: 'chat', tools: false, serviceTier: 'default' } }, routeDefaultsVersion: 2 }, ['codex-cli-work'], false, ['codex-cli-chat'], 2],
  ['conflict-chat-work', { routes: { 'codex-cli-chat': { displayName: 'Conflict Chat', mode: 'chat', tools: false, serviceTier: 'default' }, 'codex-cli-work': { displayName: 'Custom Work', mode: 'chat', tools: false, serviceTier: 'default' } }, routeDefaultsVersion: 2 }, ['codex-cli-work'], false, ['codex-cli-chat','codex-cli-work'], 2],
]
try {
  for (const [name, config, expectedRoutes, expectedChanged, expectedEffective = expectedRoutes, expectedMarker = 3] of cases) {
    const pc = mk(name, config)
    process.env.DSH_HOME = pc.home; process.env.DSH_CODEXCLI_BINDINGS = join(T,name,'bindings.json'); process.env.DSH_TELEMETRY_MODE='DISABLED'; process.env.CODEX_HOME = join(T,name,'codex-home'); mkdirSync(pc.home,{recursive:true}); mkdirSync(process.env.CODEX_HOME,{recursive:true})
    const ctx = new Context(); ctx.baseUrl = pathToFileURL(pc.dir).href + '/'; ctx.provide('profileContext', pc)
    await ctx.plugin(Loader); await ctx.plugin(LlmRuntime); await ctx.plugin(ConfigEditor); await ctx.plugin(SettingsForms)
    const beforeBytes = readFileSync(pc.patchPath)
    const registered = []; const registeredNames = []
    const llmSvc = ctx.llm ?? ctx.get('llm')
    if (llmSvc && typeof llmSvc.registerAdapter === 'function') { const orig = llmSvc.registerAdapter.bind(llmSvc); llmSvc.registerAdapter = (providers, ...rest) => { registered.push(...providers); registeredNames.push(rest[0]?.profile?.displayName ?? rest[0]?.profile?.name ?? rest[0]?.displayName); return orig(providers, ...rest) } }
    await mountRootInclude(ctx, pc.blank, readProfilePatches('dsh', pc)); await ctx.loader.await(); await new Promise(r=>setTimeout(r,350))
    const afterBytes = readFileSync(pc.patchPath)
    const d = ctx.settings.describe().find(x=>x.ns===id)
    check((Buffer.compare(beforeBytes, afterBytes) !== 0) === expectedChanged && JSON.stringify(Object.keys(d?.value?.routes??{}))===JSON.stringify(expectedEffective) && d?.value?.routeDefaultsVersion===expectedMarker && (name !== 'v2-override' || d?.value?.routes?.['codex-cli-work']?.displayName==='Old Chat') && JSON.stringify(registered)===JSON.stringify(expectedRoutes),
      `default first start ${name}: expected registration, marker and write behavior`, JSON.stringify({ valueRoutes: d?.value?.routes, marker: d?.value?.routeDefaultsVersion, registered, changed: Buffer.compare(beforeBytes, afterBytes) !== 0 }))
    if (name === 'dynamic-nested') {
      check(JSON.stringify(registeredNames) === JSON.stringify(['Dyn Chat']) && d?.value?.routes?.['codex-cli-chat']?.displayName === 'Dyn Chat',
        'dynamic input first value reaches registered Work adapter and effective config', JSON.stringify({ registeredNames }))
      const text = readFileSync(pc.patchPath, 'utf8'); writeFileSync(pc.patchPath, text.replaceAll('Dyn Chat', 'Dyn Next'))
    }
    let conflictEquivalent = false
    if (name === 'conflict-chat-work') {
      const eq = { displayName: 'Conflict Chat', mode: 'chat', tools: false, serviceTier: 'default' }; writeFileSync(pc.patchPath, stringify([{ id, config: { codexBin: bin, routes: { 'codex-cli-chat': eq, 'codex-cli-work': eq }, routeDefaultsVersion: 2 } }]))
      conflictEquivalent = true
    }
    await ctx.fiber.dispose()
    const beforeSecond = readFileSync(pc.patchPath)
    const ctx2 = new Context(); ctx2.baseUrl = pathToFileURL(pc.dir).href + '/'; ctx2.provide('profileContext', pc)
    await ctx2.plugin(Loader); await ctx2.plugin(LlmRuntime); await ctx2.plugin(ConfigEditor); await ctx2.plugin(SettingsForms)
    const registered2 = []; const registeredNames2 = []
    const llm2 = ctx2.llm ?? ctx2.get('llm')
    if (llm2 && typeof llm2.registerAdapter === 'function') { const orig = llm2.registerAdapter.bind(llm2); llm2.registerAdapter = (providers, ...rest) => { registered2.push(...providers); registeredNames2.push(rest[0]?.profile?.displayName ?? rest[0]?.profile?.name ?? rest[0]?.displayName); return orig(providers, ...rest) } }
    await mountRootInclude(ctx2, pc.blank, readProfilePatches('dsh', pc)); await ctx2.loader.await(); await new Promise(r=>setTimeout(r,350))
    const afterSecond = readFileSync(pc.patchPath)
    const d2 = ctx2.settings.describe().find(x=>x.ns===id)
    const secondOk = conflictEquivalent
      ? Buffer.compare(beforeSecond, afterSecond) !== 0 && JSON.stringify(Object.keys(d2?.value?.routes??{}))==='["codex-cli-work"]' && d2?.value?.routeDefaultsVersion===3 && JSON.stringify(registered2)==='["codex-cli-work"]' && d2?.value?.routes?.['codex-cli-work']?.displayName==='Conflict Chat'
      : Buffer.compare(beforeSecond, afterSecond) === 0 && JSON.stringify(Object.keys(d2?.value?.routes??{}))===JSON.stringify(expectedEffective) && d2?.value?.routeDefaultsVersion===expectedMarker && JSON.stringify(registered2)===JSON.stringify(expectedRoutes)
    check(secondOk, conflictEquivalent ? `default conflict->equivalent ${name}: migrates safely preserving Work customization` : `default second start ${name}: stable registration and zero file write`, JSON.stringify({ registered2, marker: d2?.value?.routeDefaultsVersion, valueRoutes: d2?.value?.routes, changed: Buffer.compare(beforeSecond, afterSecond) !== 0 }))
    if (name === 'dynamic-nested') {
      check(JSON.stringify(registeredNames2) === JSON.stringify(['Dyn Next']) && d2?.value?.routes?.['codex-cli-chat']?.displayName === 'Dyn Next',
        'changed dynamic input reaches registered Work adapter without static materialization', JSON.stringify({ registeredNames2 }))
    }
    await ctx2.fiber.dispose()
    process.exitCode = failed === 0 ? 0 : 1

  }
} finally { rmSync(T,{recursive:true,force:true}) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
