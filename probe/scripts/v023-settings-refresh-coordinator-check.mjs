#!/usr/bin/env node
// Step 8S: refresh/recovery coordinator is intentionally write-disabled.
import { statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
if (statSync(join(root, 'src/settings-refresh-coordinator.ts')).mtimeMs > statSync(join(root, 'lib/settings-refresh-coordinator.js')).mtimeMs) {
  console.log('FAIL  lib/settings-refresh-coordinator.js is older than src — run the build first')
  process.exit(1)
}
const { SettingsRefreshCoordinator } = await import('../../lib/settings-refresh-coordinator.js')
const { parseMarker, parseLegacyMarker, decideRestore, refreshMarkerKey } = await import('../../lib/settings-refresh.js')
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const boom = name => (..._args) => { throw new Error(`${name} must not be called during 8S refresh/recover`) }
let calls = 0
const touch = name => (..._args) => { calls += 1; throw new Error(`${name} must not be called during 8S refresh/recover`) }
const controller = { withExclusive: touch('withExclusive'), getState: touch('getState'), describe: touch('describe') }
const storage = { getItem: touch('storage.getItem'), setItem: touch('storage.setItem'), removeItem: touch('storage.removeItem') }
const catalog = { read: touch('catalog.read') }
const lock = { acquire: touch('lock.acquire') }
let onCatalogCalls = 0
const coordinator = new SettingsRefreshCoordinator(controller, storage, catalog, {
  ns: 'llm-codex-cli', lock, requireLock: true, now: () => { throw new Error('now must not be called') },
  createToken: () => { throw new Error('createToken must not be called') },
  onCatalog: () => { onCatalogCalls += 1 }, canRefresh: () => true,
})
const outcome = await coordinator.refresh()
check(outcome.catalogue === 'not-read' && outcome.selection === 'not-applied' && outcome.failure === 'disabled',
  'refresh returns disabled without reading or applying anything', JSON.stringify(outcome))
check(calls === 0 && onCatalogCalls === 0, 'refresh did not acquire a lock, read a catalogue, touch storage or enter controller', `calls=${calls}`)
const recovered = await coordinator.recover()
check(recovered === undefined && calls === 0, 'recover is a no-write no-op and never checks markers/locks/catalog', `calls=${calls}`)
check(coordinator.ensureExplicitAllSafe(1) === false && coordinator.hasPendingInvalidation() === false && coordinator.retryPendingInvalidation() === false,
  'marker cleanup/normalization hooks are conservative no-ops')
check(calls === 0, 'validation hooks also touch zero storage/controller/lock/catalog')
await coordinator.whenIdle()
coordinator.dispose()
check(calls === 0, 'whenIdle/dispose finish with zero IO')

// Pure parsers remain available for the read-only legacy hint; they never write.
const key = refreshMarkerKey('llm-codex-cli', 7)
const parsed = parseMarker({ ns: 'llm-codex-cli', token: 7, previousModels: ['a'], started: 1 })
check(key === 'dsh-codexcli-refresh:llm-codex-cli:7' && parsed?.previousModels.join(',') === 'a', 'new marker parsing stays pure and compatible')
const legacy = parseLegacyMarker({ models: ['a'], token: 7.5 }, 'llm-codex-cli')
check(legacy?.token === 7.5 && legacy.previousModels.join(',') === 'a', 'fractional legacy token remains parseable for read-only hints')
const decision = decideRestore({ ns: 'llm-codex-cli', revision: 3, writable: true, modelsOrigin: 'explicit', value: { models: [], refreshToken: 7 } }, parsed)
check(decision.kind === 'restore' && decision.expectedRevision === 3 && decision.ops[0].path[0] === 'models',
  'decideRestore stays a pure decision, not an executed write')
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
