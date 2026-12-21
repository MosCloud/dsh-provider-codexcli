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
  writeFileSync(join(dir,'package.json'), JSON.stringify({name:'synthetic',private:true,dsh:{profile:{bundles:[]}}}))
  const patchPath = join(dir,'cordis.patch.yml')
  writeFileSync(patchPath, stringify([{ insert: [{ id, name: 'dsh-provider-codexcli', config: { codexBin: bin, ...config } }] }]))
  writeFileSync(join(dir,'blank.yml'), '[]\n')
  return { dir, home: join(T,name,'home'), patchPath, name, cwd: dir, overlayPaths: [], startedBundles: [], installAnchor: '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh/package.json', telemetryDisabledEnv: '1', blank: join(dir,'blank.yml') }
}
const q = JSON.stringify(bin)
const workExpr = `({ codexBin: ${q}, routeDefaultsVersion: 3, routes: { "codex-cli-work": { displayName: "Root Work", mode: "chat", tools: false, serviceTier: "default" } } })`
const emptyExpr = `({ codexBin: ${q}, routeDefaultsVersion: 3, routes: {} })`
const pc = mk('dynamic-root', {})
writeFileSync(pc.patchPath, stringify([{ insert: [{ id, name: 'dsh-provider-codexcli', config: { __jsExpr: workExpr } }] }]))
const sentinelDir = join(T, 'empty-path'); mkdirSync(sentinelDir, { recursive: true }); process.env.PATH = sentinelDir
process.env.DSH_HOME = pc.home; process.env.DSH_CODEXCLI_BINDINGS = join(T,'dynamic-root','bindings.json'); process.env.DSH_TELEMETRY_MODE='DISABLED'; process.env.CODEX_HOME = join(T,'dynamic-root','codex-home'); mkdirSync(pc.home,{recursive:true}); mkdirSync(process.env.CODEX_HOME,{recursive:true})
const boot = async () => {
  const ctx = new Context(); ctx.baseUrl = pathToFileURL(pc.dir).href + '/'; ctx.provide('profileContext', pc)
  await ctx.plugin(Loader); await ctx.plugin(LlmRuntime); await ctx.plugin(ConfigEditor); await ctx.plugin(SettingsForms)
  const editCalls = []; const registered = []
  const llm = ctx.llm ?? ctx.get('llm')
  if (llm && typeof llm.registerAdapter === 'function') { const orig = llm.registerAdapter.bind(llm); llm.registerAdapter = (providers, ...rest) => { registered.push(...providers); return orig(providers, ...rest) } }
  const ce = ctx.get('configEditor')
  if (ce && typeof ce.edit === 'function') { const orig = ce.edit.bind(ce); ce.edit = async (entry, change) => { editCalls.push(entry?.options?.id); return await orig(entry, change) } }
  const before = readFileSync(pc.patchPath)
  await mountRootInclude(ctx, pc.blank, readProfilePatches('dsh', pc)); await ctx.loader.await(); await new Promise(r=>setTimeout(r,350))
  const after = readFileSync(pc.patchPath)
  const entry = ctx.loader.entries().find(e=>e.options?.id===id)
  const d = ctx.settings.describe().find(x=>x.ns===id)
  return { ctx, editCalls, registered, before, after, entry, d }
}
try {
  const first = await boot()
  check(JSON.stringify(first.registered)==='["codex-cli-work"]' && first.editCalls.length===0 && Buffer.compare(first.before, first.after)===0 && first.entry?.options?.config?.__jsExpr === workExpr && first.d?.value?.codexBin === bin && JSON.stringify(Object.keys(first.d?.value?.routes??{}))==='["codex-cli-work"]',
    'dynamic root insert first start evaluates v3 Work for runtime, keeps raw expression, zero migration write', JSON.stringify({ registered: first.registered, editCalls: first.editCalls, valueRoutes: first.d?.value?.routes, rawExpr: first.entry?.options?.config?.__jsExpr }))
  await first.ctx.fiber.dispose()
  writeFileSync(pc.patchPath, stringify([{ insert: [{ id, name: 'dsh-provider-codexcli', config: { __jsExpr: emptyExpr } }] }]))
  const second = await boot()
  check(JSON.stringify(second.registered)==='[]' && second.editCalls.length===0 && Buffer.compare(second.before, second.after)===0 && second.entry?.options?.config?.__jsExpr === emptyExpr && second.d?.value?.codexBin === bin && Object.keys(second.d?.value?.routes??{}).length===0,
    'same profile second start after empty-root input change registers [], preserves expression, zero write', JSON.stringify({ registered: second.registered, editCalls: second.editCalls, valueRoutes: Object.keys(second.d?.value?.routes??{}), rawExpr: second.entry?.options?.config?.__jsExpr }))
  await second.ctx.fiber.dispose()
} finally { rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
