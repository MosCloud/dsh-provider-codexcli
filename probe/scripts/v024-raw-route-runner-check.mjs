#!/usr/bin/env node
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrateRawRouteDefaults as migrate } from '../../lib/route-migration.js'
// The fixtures below are historical v3 snapshots.
const migrateRawRouteDefaults = env => migrate({ ...env, toVersion: 3 })
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const T = mkdtempSync(join(tmpdir(), 'v024-runner-'))
const chat = { displayName: 'Old Chat', mode: 'chat', tools: false, serviceTier: 'default' }
const work = { displayName: 'Old Chat', mode: 'chat', tools: false, serviceTier: 'default' }
const raw = { codexBin: '/fake/codex', routes: { 'codex-cli-chat': chat }, routeDefaultsVersion: 2 }
const make = (opts = {}) => {
  const home = opts.home ?? join(T, 'home-' + Math.random().toString(36).slice(2)); mkdirSync(home, { recursive: true })
  const entry = { options: { id: 'llm-codex-cli', config: structuredClone(opts.raw ?? raw) }, fiber: {} }
  const descriptor = { ns: 'llm-codex-cli', revision: opts.revision === undefined ? 4 : opts.revision, value: { routes: structuredClone(raw.routes), routeDefaultsVersion: 2, disabledDefaultRoutes: [], ...structuredClone(opts.effective ?? {}) } }
  const settings = { describe: () => [descriptor] }
  const cfg = { entry, inherited: { routes: opts.inheritedChat ? structuredClone(raw.routes) : {} }, override: structuredClone(opts.raw ?? raw), inserted: false }
  const editor = {
    documentPath: opts.patchPath ?? join(T, 'profile.yml'), editCalls: 0, committed: 0, onBefore: opts.onBefore, badPost: opts.badPost,
    entries() { return [entry] }, configuration() { return [cfg] },
    async edit(entryArg, change) {
      editor.editCalls += 1
      editor.onBefore?.({ entry, cfg, descriptor, editor, home })
      const current = structuredClone(entry.options.config)
      const inherited = structuredClone(cfg.inherited)
      const next = change(current, inherited)
      editor.committed += 1
      if (editor.badPost) { descriptor.value = editor.badPost(descriptor.value); return }
      descriptor.value = { ...descriptor.value, routes: structuredClone(next.routes ?? {}), routeDefaultsVersion: next.routeDefaultsVersion, disabledDefaultRoutes: cloned(next.disabledDefaultRoutes ?? []) }
    },
  }
  const pc = { home: opts.pcHome ?? home, patchPath: opts.pcPatchPath ?? editor.documentPath, overlayPaths: opts.overlayPaths ?? [] }
  return { env: { settings, editor, entry, profileContext: pc, ns: 'llm-codex-cli', logger: { warn() {}, info() {} } }, editor, descriptor, entry, home }
}
const cloned = v => structuredClone(v)
try {
  const v3 = {
    routes: {
      'codex-cli-work': { ...work, displayName: 'OpenAI (Codex CLI) · Work' },
      'codex-cli-agent': { ...work, displayName: 'OpenAI (Codex CLI) · Agent', mode: 'agent' },
    },
    routeDefaultsVersion: 3,
  }
  const current = options => make({ raw: v3, effective: v3, ...options })
  {
    const t = current()
    const r = await migrate(t.env)
    check(r === 'migrated' && t.editor.committed === 1 && t.descriptor.value.routeDefaultsVersion === 4
      && Object.keys(t.descriptor.value.routes).join() === 'codex-cli', 'v4 combines both routes and marker in one verified write')
  }
  for (const [reason, onBefore] of [
    ['revision', ({ descriptor }) => { descriptor.revision++ }],
    ['entry', ({ entry }) => { entry.fiber = {} }],
    ['custom U', ({ entry }) => { entry.options.config.routes['codex-cli'] = work }],
  ]) {
    const t = current({ onBefore })
    const r = await migrate(t.env)
    check(r === 'manual' && t.editor.editCalls === 1 && t.editor.committed === 0,
      'v4 concurrent ' + reason + ' change cancels both routes and marker', JSON.stringify({ r, writes: t.editor.committed }))
  }
  {
    const t = current({ badPost: v => ({ ...v, routeDefaultsVersion: 4 }) })
    check(await migrate(t.env) === 'failed', 'v4 marker without exact unified routes is not a successful migration')
  }
  { const t = make(); const r = await migrateRawRouteDefaults(t.env); check(r === 'migrated' && t.editor.editCalls === 1 && t.editor.committed === 1 && t.descriptor.value.routeDefaultsVersion === 3 && JSON.stringify(Object.keys(t.descriptor.value.routes)) === '["codex-cli-work"]' && t.descriptor.value.routes['codex-cli-work'].displayName === 'Old Chat', 'normal profile override migrates once with complete post-read') }
  { const home = join(T, 'with-home'); mkdirSync(home, { recursive: true }); writeFileSync(join(home, 'cordis.patch.yml'), '[]\n'); const t = make({ home }); const r = await migrateRawRouteDefaults(t.env); check(r === 'manual' && t.editor.editCalls === 0, 'existing home cordis.patch.yml rejects before edit', JSON.stringify({ r, calls: t.editor.editCalls })) }
  { const fileHome = join(T, 'not-a-dir'); writeFileSync(fileHome, 'x'); const t = make({ pcHome: fileHome }); const r = await migrateRawRouteDefaults(t.env); check(r === 'manual' && t.editor.editCalls === 0, 'unreadable home path (ENOTDIR) rejects before edit') }
  { const t = make(); const r = await migrateRawRouteDefaults({ ...t.env, profileContext: { ...t.env.profileContext, patchPath: 'relative' } }); check(r === 'manual' && t.editor.editCalls === 0, 'relative profile patch path rejects before edit') }
  { const t = make(); const r = await migrateRawRouteDefaults({ ...t.env, profileContext: { ...t.env.profileContext, overlayPaths: ['/overlay'] } }); check(r === 'manual' && t.editor.editCalls === 0, 'non-empty overlayPaths rejects before edit') }
  { const t = make({ revision: null }); const r = await migrateRawRouteDefaults(t.env); check(r === 'manual' && t.editor.editCalls === 0, 'missing revision rejects before edit') }
  { const t = make({ onBefore: ({ entry }) => { entry.fiber = {} } }); const r = await migrateRawRouteDefaults(t.env); check(r === 'manual' && t.editor.committed === 0, 'replaced fiber during lock rejects old intent') }
  { const t = make({ onBefore: ({ cfg }) => { cfg.override = {} } }); const r = await migrateRawRouteDefaults(t.env); check(r === 'manual' && t.editor.committed === 0, 'same-value override source change during lock rejects old intent') }
  { const t = make({ onBefore: ({ entry }) => { entry.options.config.routes = {} } }); const r = await migrateRawRouteDefaults(t.env); check(r === 'manual' && t.editor.committed === 0, 'concurrent routes:{} before lock rejects old plan') }
  { const t = make({ onBefore: ({ entry }) => { delete entry.options.config.routes } }); const r = await migrateRawRouteDefaults(t.env); check(r === 'manual' && t.editor.committed === 0, 'concurrent routes deletion rejects old plan') }
  { let t; t = make({ onBefore: ({ entry, editor }) => { editor.entries = () => [{ ...entry }] } }); const r = await migrateRawRouteDefaults(t.env); check(r === 'manual' && t.editor.committed === 0 && Object.hasOwn(t.entry.options.config.routes, 'codex-cli-chat'), 'replaced entry object during lock rejects old intent and keeps raw config') }
  { const home = join(T, 'appears-home'); const t = make({ home, onBefore: ({ home }) => { writeFileSync(join(home, 'cordis.patch.yml'), '[]\n') } }); const r = await migrateRawRouteDefaults(t.env); check(r === 'manual' && t.editor.committed === 0 && Object.hasOwn(t.entry.options.config.routes, 'codex-cli-chat'), 'home patch appearing after plan rejects inside lock') }
  { const t = make({ inheritedChat: true }); const r = await migrateRawRouteDefaults(t.env); check(r === 'manual' && t.editor.editCalls === 0, 'inherited legacy chat cannot be deleted and never edits') }
  { const t = make({ badPost: v => ({ ...v, routes: { ...v.routes, 'codex-cli-work': { ...v.routes['codex-cli-work'], displayName: 'tampered' } } }) }); const r = await migrateRawRouteDefaults(t.env); check(r === 'failed', 'post-read displayName mismatch fails rather than reports migrated') }
  { const t = make({ badPost: v => ({ ...v, routeDefaultsVersion: 2 }) }); const r = await migrateRawRouteDefaults(t.env); check(r === 'failed', 'post-read marker mismatch fails') }
  { const t = make({ badPost: v => ({ ...v, disabledDefaultRoutes: ['codex-cli-work'] }) }); const r = await migrateRawRouteDefaults(t.env); check(r === 'failed', 'post-read disabled mismatch fails') }
} finally { rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
