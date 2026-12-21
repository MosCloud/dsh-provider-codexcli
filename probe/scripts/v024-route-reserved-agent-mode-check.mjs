#!/usr/bin/env node
// Step 11/B6 regression: the reserved Agent id must reject an explicit non-agent
// mode resolved from static rows, field expressions, whole rows, the routes table
// or the root config, while an omitted mode still registers as Agent. Checks the
// actual adapter/provider registration, the owner Remote routeState the settings
// page reads, the page settings snapshot, raw-expression preservation and zero
// migration writes. Offline rc.4 + synthetic profile + fake CLI only.
import { Context } from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js'
import Loader from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/cordis-plugin-loader/lib/index.js'
import { mountRootInclude, readProfilePatches } from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js'
import LlmRuntime from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js'
import SettingsForms from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-settings/lib/index.js'
import ConfigEditor from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-config-editor/lib/index.js'
import TypertRegistry from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-typert-registry/lib/index.js'
import RemoteAccess from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-api-remote-access/lib/index.js'
import Gateway from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-api-gateway/lib/index.js'
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, readFileSync, rmSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { stringify } from 'yaml'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const id = 'llm-codex-cli'
const AGENT = 'codex-cli-agent'
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
if (process.env.V024_RAW_LAYER_PROBE !== '1') { console.log('NOT RUN: set V024_RAW_LAYER_PROBE=1 for isolated rc.4 reserved-agent mode probe'); process.exit(0) }

const T = mkdtempSync(join(tmpdir(), 'v024-reserved-agent-mode-'))
const bin = join(T, 'fake-codex.mjs')
writeFileSync(bin, `#!/usr/bin/env node\nif (process.argv.includes('--version')) { console.log('codex-cli 0.179.0'); process.exit(0) }\nprocess.exit(0)\n`)
chmodSync(bin, 0o755)
const mk = (name, config) => {
  const dir = join(T, name, 'profiles/synthetic'); mkdirSync(join(dir, 'node_modules'), { recursive: true })
  symlinkSync(root, join(dir, 'node_modules/dsh-provider-codexcli'))
  symlinkSync('/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai', join(dir, 'node_modules/@deepseek-ai'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'synthetic', private: true, dsh: { profile: { bundles: [] } } }))
  const patchPath = join(dir, 'cordis.patch.yml')
  writeFileSync(patchPath, stringify([{ insert: [{ id, name: 'dsh-provider-codexcli', config }] }]))
  writeFileSync(join(dir, 'blank.yml'), '[]\n')
  return { dir, home: join(T, name, 'home'), patchPath, name, cwd: dir, overlayPaths: [], startedBundles: [], installAnchor: '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh/package.json', telemetryDisabledEnv: '1', blank: join(dir, 'blank.yml') }
}
const row = mode => ({ displayName: 'Agent custom', ...(mode === undefined ? {} : { mode }), tools: false, serviceTier: 'default' })
const full = config => ({ codexBin: bin, routeDefaultsVersion: 3, ...config })
const configFor = (kind, mode) => {
  const expectedMode = mode === 'omitted' ? undefined : mode
  const r = row(expectedMode)
  if (kind === 'static') return { config: full({ routes: { [AGENT]: r } }), expectedMode }
  if (kind === 'field') return { config: full({ routes: { [AGENT]: { ...r, mode: { __jsExpr: mode === 'omitted' ? 'undefined' : JSON.stringify(mode) } } } }), expectedMode }
  if (kind === 'row') return { config: full({ routes: { [AGENT]: { __jsExpr: `(${JSON.stringify(r)})` } } }), expectedMode }
  if (kind === 'table') return { config: full({ routes: { __jsExpr: `(${JSON.stringify({ [AGENT]: r })})` } }), expectedMode }
  if (kind === 'root') return { config: { __jsExpr: `(${JSON.stringify(full({ routes: { [AGENT]: r } }))})` }, expectedMode }
  throw new Error(`unknown kind ${kind}`)
}
const hasJsExpr = value => value !== null && typeof value === 'object'
  && (typeof value.__jsExpr === 'string' || Object.values(value).some(hasJsExpr))

try {
  for (const kind of ['static', 'field', 'row', 'table', 'root']) {
    for (const mode of ['omitted', 'chat', 'agent']) {
      const { config, expectedMode } = configFor(kind, mode)
      const name = `${kind}-${mode}`
      const pc = mk(name, config)
      process.env.DSH_HOME = pc.home
      process.env.DSH_CODEXCLI_BINDINGS = join(T, name, 'bindings.json')
      process.env.DSH_TELEMETRY_MODE = 'DISABLED'
      process.env.CODEX_HOME = join(T, name, 'codex-home')
      mkdirSync(pc.home, { recursive: true }); mkdirSync(process.env.CODEX_HOME, { recursive: true })
      const beforeBytes = readFileSync(pc.patchPath)
      const ctx = new Context(); ctx.baseUrl = pathToFileURL(pc.dir).href + '/'; ctx.provide('profileContext', pc)
      await ctx.plugin(TypertRegistry); await ctx.plugin(RemoteAccess); await ctx.plugin(Gateway, {})
      await ctx.plugin(Loader); await ctx.plugin(LlmRuntime); await ctx.plugin(ConfigEditor); await ctx.plugin(SettingsForms)
      const registered = []; const edits = []
      const llm = ctx.llm ?? ctx.get('llm')
      const originalRegister = llm.registerAdapter.bind(llm)
      llm.registerAdapter = (providers, ...rest) => { registered.push(...providers); return originalRegister(providers, ...rest) }
      const ce = ctx.get('configEditor')
      const originalEdit = ce.edit.bind(ce)
      ce.edit = async (entry, change) => { edits.push(entry?.options?.id); return await originalEdit(entry, change) }
      try {
        await mountRootInclude(ctx, pc.blank, readProfilePatches('dsh', pc))
        await ctx.loader.await(); await new Promise(r => setTimeout(r, 300))
        const actual = llm.listProviders().map(provider => provider.id)
        const d = ctx.settings.describe().find(x => x.ns === id)
        const view = await ctx.get('typertGateway').invoke({
          namespace: 'codexCliCatalog', method: 'read', args: {},
          peer: { id: `owner-${name}`, ctx, principal: { kind: 'owner' }, signal: new AbortController().signal, interactions: 'none', dispose: async () => {} },
        })
        const entry = ctx.loader.entries().find(e => e.options?.id === id)
        const afterBytes = readFileSync(pc.patchPath)
        const rejected = mode === 'chat'
        const expectedProviders = rejected ? [] : [AGENT]
        const expectedRouteState = {
          registered: rejected ? [] : [{ provider: AGENT, displayName: 'Agent custom', mode: 'agent' }],
          rejected: rejected ? [{ provider: AGENT, reason: 'reserved-agent-mode' }] : [],
        }
        const expectedSnapshotRoutes = expectedRouteState.registered.map(({ provider, mode: routeMode }) => ({ provider, mode: routeMode }))
        const pageRoute = d?.value?.routes?.[AGENT]
        const routeState = view?.routeState
        check(JSON.stringify(registered) === JSON.stringify(expectedProviders)
          && JSON.stringify(actual) === JSON.stringify(expectedProviders)
          && JSON.stringify(routeState) === JSON.stringify(expectedRouteState)
          && JSON.stringify(view?.snapshot?.routes) === JSON.stringify(expectedSnapshotRoutes),
          `reserved-agent-mode ${kind}/${mode}: actual providers and page routeState agree`,
          JSON.stringify({ registered, actual, routeState, snapshotRoutes: view?.snapshot?.routes, expectedProviders, expectedRouteState }))
        check(pageRoute !== undefined && pageRoute.displayName === 'Agent custom' && pageRoute.mode === expectedMode
          && hasJsExpr(entry?.options?.config) === (kind !== 'static')
          && edits.length === 0 && Buffer.compare(beforeBytes, afterBytes) === 0,
          `reserved-agent-mode ${kind}/${mode}: page settings, raw expression and zero-write preservation`,
          JSON.stringify({ pageRoute, expectedMode, rawHasExpr: hasJsExpr(entry?.options?.config), edits, bytesUnchanged: Buffer.compare(beforeBytes, afterBytes) === 0 }))
      } catch (error) {
        check(false, `reserved-agent-mode ${kind}/${mode}: boot or read failed`, String(error?.stack ?? error))
      } finally {
        await ctx.fiber.dispose()
        delete process.env.DSH_HOME; delete process.env.CODEX_HOME
      }
    }
  }
} finally { rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
