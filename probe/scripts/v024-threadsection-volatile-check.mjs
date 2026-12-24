#!/usr/bin/env node
// Step 11 prerequisite: inspect real rc.5 raw config layers for route migration decisions.
import { Context } from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js'
import Loader from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/cordis-plugin-loader/lib/index.js'
import { mountRootInclude, readProfilePatches } from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js'
import LlmRuntime from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js'
import SettingsForms from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-settings/lib/index.js'
import ConfigEditor from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-config-editor/lib/index.js'
import TypertRegistry from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-typert-registry/lib/index.js'
import RemoteAccess from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-api-remote-access/lib/index.js'
import Gateway from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-api-gateway/lib/index.js'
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
writeFileSync(bin, `#!/usr/bin/env node
import readline from 'node:readline'
if (process.argv.includes('--version')) { console.log('codex-cli 0.180.0'); process.exit(0) }
const send = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', line => {
  let m; try { m = JSON.parse(line) } catch { return }
  if (m.id === undefined || typeof m.method !== 'string') return
  if (m.method === 'initialize') { send({ id: m.id, result: { userAgent: 'codex-cli/0.180.0' } }); return }
  if (m.method === 'model/list') { const model = 'fake-live-model'; send({ id: m.id, result: { data: [{ id: model, model, displayName: model, hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }], defaultReasoningEffort: 'low' }], nextCursor: null } }); return }
  send({ id: m.id, error: { code: -32601, message: 'unsupported ' + m.method } })
})
`)
chmodSync(bin, 0o755)
const work = { displayName: 'Work', mode: 'chat', tools: false, serviceTier: 'default' }
const pc = mk('volatile-live', { routes: { 'codex-cli-work': work }, routeDefaultsVersion: 3, threadSection: 'DSH' })
process.env.DSH_HOME = pc.home; process.env.DSH_CODEXCLI_BINDINGS = join(T,'volatile-live','bindings.json'); process.env.DSH_TELEMETRY_MODE='DISABLED'; process.env.CODEX_HOME = join(T,'volatile-live','codex-home'); mkdirSync(pc.home,{recursive:true}); mkdirSync(process.env.CODEX_HOME,{recursive:true})
const events = []
const boot = async () => {
  const ctx = new Context(); ctx.baseUrl = pathToFileURL(pc.dir).href + '/'; ctx.provide('profileContext', pc)
  await ctx.plugin(TypertRegistry); await ctx.plugin(RemoteAccess); await ctx.plugin(Gateway, {})
  await ctx.plugin(Loader); await ctx.plugin(LlmRuntime); await ctx.plugin(ConfigEditor); await ctx.plugin(SettingsForms)
  const registered = []; const adapters = []
  const llm = ctx.llm ?? ctx.get('llm')
  if (llm && typeof llm.registerAdapter === 'function') { const orig = llm.registerAdapter.bind(llm); llm.registerAdapter = (providers, ...rest) => { registered.push(...providers); adapters.push(rest[0]); return orig(providers, ...rest) } }
  await mountRootInclude(ctx, pc.blank, readProfilePatches('dsh', pc)); await ctx.loader.await(); await new Promise(r=>setTimeout(r,350))
  return { ctx, registered, adapters, describe: () => ctx.settings.describe().find(x=>x.ns===id) }
}
try {
  const first = await boot()
  first.ctx.on('loader/volatile-update', (...args) => events.push(args))
  const readState = () => first.adapters[0].runtime.threadSectionState()
  const s0 = readState(); const d0 = first.describe()
  // Two real mutations with NO runtime getter read between them: only event-driven
  // production epoch advancement can make the final read observe +2.
  const r1 = await first.ctx.settings.mutate(id, [{ op: 'set', path: ['threadSection'], value: ' Other ' }], d0.revision); await new Promise(r=>setTimeout(r,200))
  const d1 = first.describe()
  const r2 = await first.ctx.settings.mutate(id, [{ op: 'set', path: ['threadSection'], value: 'DSH' }], d1.revision); await new Promise(r=>setTimeout(r,200))
  const s2 = readState(); const d2 = first.describe()
  check(s0.name === 'DSH' && s0.epoch === 0 && s0.usable === true && r1?.ok !== false && r2?.ok !== false && s2.name === 'DSH' && s2.epoch === s0.epoch + 2 && s2.usable === true,
    'without intermediate getter, real mutate DSH→Other→DSH advances production epoch twice from events (ABA cannot reuse authority)', JSON.stringify({ s0, s2, r1: r1?.ok, r2: r2?.ok, d1threadSection: d1?.value?.threadSection, d2threadSection: d2?.value?.threadSection }))
  const r3 = await first.ctx.settings.mutate(id, [{ op: 'set', path: ['maxThreads'], value: 7 }], d2.revision); await new Promise(r=>setTimeout(r,250))
  const s3 = readState(); const d3 = first.describe()
  check(r3?.ok !== false && s3.name === 'DSH' && s3.epoch === s2.epoch && s3.usable === true,
    'unrelated maxThreads mutate does not advance sectionEpoch', JSON.stringify({ s3, r3: r3?.ok, maxThreads: d3?.value?.maxThreads }))
  const r4 = await first.ctx.settings.mutate(id, [{ op: 'set', path: ['threadSection'], value: '  DSH  ' }], d3.revision); await new Promise(r=>setTimeout(r,250))
  const s4 = readState(); const d4 = first.describe()
  check(r4?.ok !== false && s4.name === 'DSH' && s4.epoch === s3.epoch && s4.usable === true,
    'normalized-equivalent threadSection whitespace change does not advance epoch', JSON.stringify({ s4, r4: r4?.ok, raw: d4?.value?.threadSection }))
  // Root consumer cannot observe the plugin fiber's loader/volatile-update broadcast; production epoch results above prove effective generation behavior.
  console.log('INFO root-observed loader/volatile-update events:', events.length)
  await first.ctx.fiber.dispose()
} finally { rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
