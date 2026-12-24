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
const pc = mk('rename-live', { routes: { 'codex-cli-work': work }, routeDefaultsVersion: 3 })
process.env.DSH_HOME = pc.home; process.env.DSH_CODEXCLI_BINDINGS = join(T,'rename-live','bindings.json'); process.env.DSH_TELEMETRY_MODE='DISABLED'; process.env.CODEX_HOME = join(T,'rename-live','codex-home'); mkdirSync(pc.home,{recursive:true}); mkdirSync(process.env.CODEX_HOME,{recursive:true})
const boot = async () => {
  const ctx = new Context(); ctx.baseUrl = pathToFileURL(pc.dir).href + '/'; ctx.provide('profileContext', pc)
  await ctx.plugin(TypertRegistry); await ctx.plugin(RemoteAccess); await ctx.plugin(Gateway, {})
  await ctx.plugin(Loader); await ctx.plugin(LlmRuntime); await ctx.plugin(ConfigEditor); await ctx.plugin(SettingsForms)
  const registered = []; const adapters = []
  const llm = ctx.llm ?? ctx.get('llm')
  if (llm && typeof llm.registerAdapter === 'function') { const orig = llm.registerAdapter.bind(llm); llm.registerAdapter = (providers, ...rest) => { registered.push(...providers); adapters.push(rest[0]); return orig(providers, ...rest) } }
  await mountRootInclude(ctx, pc.blank, readProfilePatches('dsh', pc)); await ctx.loader.await(); await new Promise(r=>setTimeout(r,350))
  const readRemote = async () => ctx.get('typertGateway').invoke({ namespace: 'codexCliCatalog', method: 'read', args: {}, peer: { id: 'owner-rename', ctx, principal: { kind: 'owner' }, signal: new AbortController().signal, interactions: 'none', dispose: async () => {} } })
  const describe = () => ctx.settings.describe().find(x=>x.ns===id)
  return { ctx, registered, adapters, readRemote, describe }
}
try {
  const first = await boot()
  const d0 = first.describe()
  const out0 = await first.readRemote()
  check(JSON.stringify(first.registered)==='["codex-cli-work"]' && JSON.stringify(out0.routeState.registered)===JSON.stringify([{ provider: 'codex-cli-work', displayName: 'Work', mode: 'chat' }]),
    'rename probe starts with actual Work registration evidence', JSON.stringify(out0.routeState))
  const result = await first.ctx.settings.mutate(id, [
    { op: 'set', path: ['routes'], value: { 'my-custom-route': { displayName: 'Custom', mode: 'chat', tools: false, serviceTier: 'default' } } },
  ], d0.revision)
  await new Promise(r=>setTimeout(r,300))
  const d1 = first.describe()
  const bytesAfterMutate = readFileSync(pc.patchPath)
  const out1 = await first.readRemote()
  const custom = d1?.value?.routes?.['my-custom-route']
  check(JSON.stringify(first.registered)==='["codex-cli-work"]' && custom !== undefined && d1?.value?.routes?.['codex-cli-work'] === undefined && JSON.stringify(out1.routeState.registered)===JSON.stringify([{ provider: 'codex-cli-work', displayName: 'Work', mode: 'chat' }]),
    'live rename updates effective config to custom id while actual registration/routeState still reports Work', JSON.stringify({ registered: first.registered, valueRoutes: Object.keys(d1?.value?.routes ?? {}), state: out1.routeState }))
  await new Promise(r=>setTimeout(r,250))
  check(Buffer.compare(bytesAfterMutate, readFileSync(pc.patchPath))===0, 'display/read of pending rename causes zero additional config writes')
  await first.ctx.fiber.dispose()
  const second = await boot()
  const d2 = second.describe(); const bytesBeforeWarm = readFileSync(pc.patchPath)
  const listed = await second.adapters[0].listModels('my-custom-route'); await new Promise(r=>setTimeout(r,250))
  const out2 = await second.readRemote()
  check(JSON.stringify(second.registered)==='["my-custom-route"]' && JSON.stringify(out2.routeState.registered)===JSON.stringify([{ provider: 'my-custom-route', displayName: 'Custom', mode: 'chat' }]) && Object.keys(d2?.value?.routes ?? {}).join(',')==='my-custom-route',
    'restart registers only renamed custom route and routeState evidence', JSON.stringify({ registered: second.registered, valueRoutes: Object.keys(d2?.value?.routes ?? {}), state: out2.routeState }))
  check(listed.length===1 && listed[0].id==='fake-live-model' && out2.snapshot.status==='ready' && out2.snapshot.routes.some(r=>r.provider==='my-custom-route' && r.mode==='chat') && out2.snapshot.visibleRows.some(r=>r.id==='fake-live-model') && Buffer.compare(bytesBeforeWarm, readFileSync(pc.patchPath))===0,
    'restart new provider listModels warms ready catalogue with visible model row and zero config writes', JSON.stringify({ listed, status: out2.snapshot.status, routes: out2.snapshot.routes, rows: out2.snapshot.visibleRows.map(r=>r.id) }))
  await second.ctx.fiber.dispose()
} finally { rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
