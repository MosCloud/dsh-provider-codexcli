#!/usr/bin/env node
import { applyRawRouteOps, planRawRouteMigration as plan } from '../../lib/route-migration.js'
// Preserve the v3 snapshot tests; v030-unified-check exercises the current table.
const planRawRouteMigration = evidence => plan(evidence, 3)
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const work = { displayName: 'Work', mode: 'chat', tools: false, serviceTier: 'default' }
const agent = { displayName: 'Agent', mode: 'agent', tools: false, serviceTier: 'default' }
const chat = { displayName: 'Chat', mode: 'chat', tools: false, serviceTier: 'default' }
{
  const d = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 3, codexBin: '/bin/codex' }, effectiveConfig: { routeDefaultsVersion: 3, routes: {} }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(d.persistence.kind === 'safe' && d.persistence.ops.some(op => op.op === 'set' && op.path.join('.') === 'routes.codex-cli-work') && d.persistence.ops.some(op => op.path.join('.') === 'routes.codex-cli-agent'),
    'v3 omitted routes safely plans Work+Agent default fill when layer proven', JSON.stringify(d.persistence))
  const blocked = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 3 }, effectiveConfig: { routeDefaultsVersion: 3, routes: {} }, layerProven: false })
  check(blocked.persistence.kind === 'manual' && blocked.persistence.reason === 'layer-target-unproven' && blocked.persistence.ops.length === 0 && Object.keys(blocked.runtimeRoutes).length === 2,
    'omitted routes runtime fills but persistence stays manual without layer proof')
}
{
  const d = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 3, routes: { 'codex-cli-work': { displayName: 'Work' } } }, effectiveConfig: { routeDefaultsVersion: 3, routes: { 'codex-cli-work': work } }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(d.persistence.kind === 'not-needed' && d.persistence.ops.length === 0 && Object.keys(d.runtimeRoutes).join(',') === 'codex-cli-work' && d.runtimeRoutes['codex-cli-work'].serviceTier === 'default',
    'v3 explicit routes only Work preserves effective defaults and zero write', JSON.stringify(d))
  const empty = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 3, routes: {} }, effectiveConfig: { routeDefaultsVersion: 3, routes: {} }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(empty.persistence.kind === 'not-needed' && Object.keys(empty.runtimeRoutes).length === 0, 'v3 explicit empty routes stays empty with zero write')
  const disabled = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 3, disabledDefaultRoutes: ['codex-cli-work', 'codex-cli-agent'] }, effectiveConfig: { routeDefaultsVersion: 3, routes: {}, disabledDefaultRoutes: ['codex-cli-work', 'codex-cli-agent'] }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(disabled.persistence.kind === 'not-needed' && Object.keys(disabled.runtimeRoutes).length === 0, 'v3 disabled defaults stays empty without marker-only write')
}
{
  const raw = { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat }, codexBin: '/bin/codex' }
  const eff = { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }
  const safe = planRawRouteMigration({ rawConfig: raw, inherited: { routes: {} }, effectiveConfig: eff, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(safe.persistence.kind === 'safe' && safe.persistence.ops.some(op => op.op === 'unset' && op.path.join('.') === 'routes.codex-cli-chat') && Object.hasOwn(safe.runtimeRoutes, 'codex-cli-work'),
    'v2 static legacy chat migrates to Work when removal is expressible', JSON.stringify(safe.persistence))
  const inherited = planRawRouteMigration({ rawConfig: raw, inherited: { routes: { 'codex-cli-chat': chat } }, effectiveConfig: eff, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(inherited.persistence.kind === 'manual' && inherited.persistence.reason === 'inherited-route-cannot-delete' && inherited.persistence.ops.length === 0 && Object.hasOwn(inherited.runtimeRoutes, 'codex-cli-work'),
    'inherited legacy chat runs as Work but skips persistence', JSON.stringify(inherited.persistence))
}
{
  const dyn = planRawRouteMigration({ rawConfig: { routes: { __jsExpr: 'dynamicRoutes()' }, routeDefaultsVersion: 2 }, effectiveConfig: { routes: { 'codex-cli-chat': chat }, routeDefaultsVersion: 2 }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(dyn.persistence.kind === 'manual' && dyn.persistence.reason === 'dynamic-raw-config' && Object.hasOwn(dyn.runtimeRoutes, 'codex-cli-work'), 'dynamic raw config runs effective legacy Chat as Work with zero persistence', JSON.stringify(dyn.runtimeRoutes))
  const nested = planRawRouteMigration({ rawConfig: { routes: { 'codex-cli-chat': { displayName: { __jsExpr: 'label()' }, mode: 'chat' } }, routeDefaultsVersion: 2 }, effectiveConfig: { routes: { 'codex-cli-chat': chat }, routeDefaultsVersion: 2 }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(nested.persistence.kind === 'manual' && nested.persistence.reason === 'dynamic-raw-config' && Object.hasOwn(nested.runtimeRoutes, 'codex-cli-work'), 'dynamic nested displayName still runs runtime Work migration, zero write')
  const dynMarker = planRawRouteMigration({ rawConfig: { routes: { 'codex-cli-chat': chat }, routeDefaultsVersion: { __jsExpr: 'ver()' } }, effectiveConfig: { routes: { 'codex-cli-chat': chat }, routeDefaultsVersion: 2 }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(dynMarker.persistence.kind === 'manual' && dynMarker.persistence.reason === 'dynamic-raw-config' && Object.hasOwn(dynMarker.runtimeRoutes, 'codex-cli-work'), 'dynamic marker evaluated to v2 runs Work and skips persistence')
  const arrayRoutes = planRawRouteMigration({ rawConfig: { routes: [], routeDefaultsVersion: 3 }, effectiveConfig: { routes: {}, routeDefaultsVersion: 3 }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(arrayRoutes.persistence.kind === 'manual' && arrayRoutes.persistence.reason === 'invalid-routes-shape', 'routes array is rejected as invalid shape, not treated as empty table')
  const nullRow = planRawRouteMigration({ rawConfig: { routes: { 'codex-cli-chat': null }, routeDefaultsVersion: 2 }, effectiveConfig: { routes: {}, routeDefaultsVersion: 2 }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(nullRow.persistence.kind === 'manual' && nullRow.persistence.reason === 'invalid-route-entry', 'null route entry rejected without throwing')
  const dynamicMarkerInvalid = planRawRouteMigration({ rawConfig: { routes: {}, routeDefaultsVersion: { __jsExpr: 'ver()' } }, effectiveConfig: { routes: {}, routeDefaultsVersion: 2 }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(dynamicMarkerInvalid.persistence.kind === 'manual' && dynamicMarkerInvalid.persistence.reason === 'dynamic-raw-config', 'dynamic marker classified dynamic not corrupt')
  const future = planRawRouteMigration({ rawConfig: { routes: {}, routeDefaultsVersion: 4 }, effectiveConfig: { routes: {}, routeDefaultsVersion: 4 }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(future.persistence.kind === 'manual' && future.persistence.reason === 'unsupported-future-version', 'future marker is conservatively manual')
  const stale = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, inherited: { routes: {} }, effectiveConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: false })
  check(stale.persistence.kind === 'manual' && stale.persistence.reason === 'snapshot-changed' && stale.persistence.ops.length === 0, 'changed revision/entry rejects write')
  const missingIdentity = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, inherited: { routes: {} }, effectiveConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, layerProven: true, targetLayer: 'profile' })
  check(missingIdentity.persistence.kind === 'manual' && missingIdentity.persistence.reason === 'snapshot-changed', 'layer proof without entry/revision identity stays manual')
  const noInherited = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, effectiveConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(noInherited.persistence.kind === 'manual' && noInherited.persistence.reason === 'inherited-unknown', 'unset without inherited evidence stays manual')
  const rawMissing = planRawRouteMigration({ effectiveConfig: { routes: { 'codex-cli-chat': chat }, routeDefaultsVersion: 2 }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(rawMissing.persistence.kind === 'manual' && rawMissing.persistence.reason === 'raw-config-unavailable' && Object.hasOwn(rawMissing.runtimeRoutes, 'codex-cli-work'), 'missing raw config still computes runtime Work plan, zero persistence')
}
{
  const dynRootWork = planRawRouteMigration({ rawConfig: { __jsExpr: 'root()' }, effectiveConfig: { routeDefaultsVersion: 3, routes: { 'codex-cli-work': work } }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(dynRootWork.persistence.kind === 'manual' && dynRootWork.persistence.reason === 'dynamic-raw-config' && Object.keys(dynRootWork.runtimeRoutes).join(',') === 'codex-cli-work', 'dynamic root expression runs effective v3 Work only, no default resurrection')
  const dynRootEmpty = planRawRouteMigration({ rawConfig: { __jsExpr: 'root()' }, effectiveConfig: { routeDefaultsVersion: 3, routes: {} }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(dynRootEmpty.persistence.kind === 'manual' && Object.keys(dynRootEmpty.runtimeRoutes).length === 0, 'dynamic root expression runs effective explicit empty routes')
  const dynRootChat = planRawRouteMigration({ rawConfig: { __jsExpr: 'root()' }, effectiveConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(dynRootChat.persistence.kind === 'manual' && Object.keys(dynRootChat.runtimeRoutes).join(',') === 'codex-cli-work', 'dynamic root expression runs effective v2 Chat as Work only')
  const noEffective = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, inherited: { routes: {} }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(noEffective.persistence.kind === 'manual' && noEffective.persistence.reason === 'effective-evidence-missing', 'safe rejected when effective evidence missing')
  const emptyEffective = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, inherited: { routes: {} }, effectiveConfig: { routeDefaultsVersion: 2, routes: [] }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(emptyEffective.persistence.kind === 'manual', 'safe rejected when effective routes is []')
  const badInherited = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, inherited: { routes: [] }, effectiveConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(badInherited.persistence.kind === 'manual' && badInherited.persistence.reason === 'invalid-inherited-routes', 'invalid inherited routes does not authorize unset')
  const badMode = planRawRouteMigration({ rawConfig: { routes: { 'codex-cli-chat': { ...chat, mode: '???' } }, routeDefaultsVersion: 2 }, effectiveConfig: { routes: { 'codex-cli-chat': { ...chat, mode: '???' } }, routeDefaultsVersion: 2 }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(badMode.persistence.kind === 'manual' && badMode.persistence.reason === 'invalid-route-entry', 'invalid route mode is rejected')
  const mismatch = planRawRouteMigration({ rawConfig: { routes: { 'codex-cli-chat': chat }, routeDefaultsVersion: 2 }, inherited: { routes: {} }, effectiveConfig: { routes: { 'codex-cli-work': work }, routeDefaultsVersion: 2 }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(mismatch.persistence.kind === 'manual' && mismatch.persistence.reason === 'effective-mismatch', 'effective table contradicting raw declaration is manual')
  const rawWorkPartial = planRawRouteMigration({ rawConfig: { routes: { 'codex-cli-work': { displayName: 'Work' } }, routeDefaultsVersion: 2 }, inherited: { routes: {} }, effectiveConfig: { routes: { 'codex-cli-work': work }, routeDefaultsVersion: 2 }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(rawWorkPartial.persistence.kind === 'safe', 'partial raw row allowed when declared fields match effective schema-filled row')
}
{
  const omittedWork = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 3 }, effectiveConfig: { routeDefaultsVersion: 3, routes: { 'codex-cli-work': work } }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(omittedWork.persistence.kind === 'manual' && omittedWork.persistence.reason === 'effective-mismatch', 'omitted raw routes cannot safely match effective custom Work')
  const omittedDisabled = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 3 }, effectiveConfig: { routeDefaultsVersion: 3, routes: {}, disabledDefaultRoutes: ['codex-cli-work', 'codex-cli-agent'] }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(omittedDisabled.persistence.kind === 'manual' && omittedDisabled.persistence.reason === 'effective-mismatch', 'omitted raw disabled table cannot match effective disabled defaults')
  const rawMarkerOnly = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, inherited: { routes: {} }, effectiveConfig: { routes: { 'codex-cli-chat': chat } }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(rawMarkerOnly.persistence.kind === 'manual' && rawMarkerOnly.persistence.reason === 'effective-mismatch', 'raw marker 2 cannot safely proceed when effective marker missing')
  const legacyRawEffective2 = planRawRouteMigration({ rawConfig: { routes: { 'codex-cli-chat': chat } }, inherited: { routes: {} }, effectiveConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(legacyRawEffective2.persistence.kind === 'manual' && legacyRawEffective2.persistence.reason === 'effective-mismatch', 'raw legacy no marker cannot safely match effective marker 2')
  const defaultsOk = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 3 }, effectiveConfig: { routeDefaultsVersion: 3, routes: {}, disabledDefaultRoutes: [] }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(defaultsOk.persistence.kind === 'safe', 'schema default empty routes/disabled evidence still allows safe migration')
}
{
  const shared = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, inherited: { routes: {} }, effectiveConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, layerProven: true, targetLayer: 'shared-home', entryMatches: true, revisionMatches: true })
  check(shared.persistence.kind === 'manual' && shared.persistence.reason === 'shared-home-target' && shared.persistence.ops.length === 0, 'shared home target never authorizes migration write')
  const unknown = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, inherited: { routes: {} }, effectiveConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, layerProven: true, targetLayer: 'unknown', entryMatches: true, revisionMatches: true })
  check(unknown.persistence.kind === 'manual' && unknown.persistence.reason === 'layer-target-unproven', 'unknown target layer never authorizes write')
}
{
  const raw = { routes: { 'codex-cli-chat': chat }, routeDefaultsVersion: 2, codexBin: '/bin/x', cwd: null, custom: { nested: [1, 2] } }
  const next = applyRawRouteOps(raw, [
    { op: 'unset', path: ['routes', 'codex-cli-chat'] },
    { op: 'set', path: ['routes', 'codex-cli-work'], value: work },
    { op: 'set', path: ['routeDefaultsVersion'], value: 3 },
  ])
  check(Object.keys(next.routes).join(',') === 'codex-cli-work' && next.codexBin === '/bin/x' && next.cwd === null && JSON.stringify(next.custom) === '{"nested":[1,2]}' && next.routeDefaultsVersion === 3,
    'applyRawRouteOps applies only approved ops and preserves unrelated raw fields')
  check(Object.hasOwn(raw.routes, 'codex-cli-chat') && raw.routeDefaultsVersion === 2, 'applyRawRouteOps does not mutate original raw input')
  const created = applyRawRouteOps({ routeDefaultsVersion: 2 }, [{ op: 'set', path: ['routes', 'a'], value: work }])
  check(Object.keys(created.routes).join(',') === 'a' && created.routeDefaultsVersion === 2, 'applyRawRouteOps creates a routes layer only for an approved set op')
  let rejected = false
  try { applyRawRouteOps({ routes: [] }, [{ op: 'set', path: ['routes', 'a'], value: work }]) } catch { rejected = true }
  check(rejected, 'applyRawRouteOps rejects route op when raw routes layer is invalid shape')
  let rejectedPath = false
  try { applyRawRouteOps(raw, [{ op: 'set', path: ['a', 'b', 'c'], value: 1 }]) } catch { rejectedPath = true }
  check(rejectedPath, 'applyRawRouteOps rejects unsupported deep migration path')
}
{
  const single = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': { displayName: { __jsExpr: 'label()' }, mode: 'chat', tools: false, serviceTier: 'default' } } }, effectiveConfig: { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': chat } }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(single.persistence.kind === 'manual' && single.persistence.reason === 'dynamic-raw-config' && Object.hasOwn(single.runtimeRoutes, 'codex-cli-work'), 'single-field dynamic route input runs Work with zero persistence')
  const dynDisabled = planRawRouteMigration({ rawConfig: { routeDefaultsVersion: 3, routes: {}, disabledDefaultRoutes: { __jsExpr: 'disabled()' } }, effectiveConfig: { routeDefaultsVersion: 3, routes: {}, disabledDefaultRoutes: [] }, layerProven: true, targetLayer: 'profile', entryMatches: true, revisionMatches: true })
  check(dynDisabled.persistence.kind === 'manual' && dynDisabled.persistence.reason === 'dynamic-raw-config' && Object.keys(dynDisabled.runtimeRoutes).length === 0, 'dynamic disabled table runs effective routes with zero persistence')
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
