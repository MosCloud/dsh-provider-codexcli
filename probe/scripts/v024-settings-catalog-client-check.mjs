#!/usr/bin/env node
import { CatalogViewGate, DEFAULT_CATALOG_TTL_MS, catalogIdentity, parseRemoteCatalogView, sameCatalogEvidence } from '../../lib/settings-catalog-client.js'
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const snap = (over = {}) => ({ protocolVersion: 1, snapshot: { instanceId: 'i1', sourceEpoch: 1, snapshotGeneration: 2, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'A', efforts: ['low'], defaultEffort: 'low' }], ...over } })
const valid = parseRemoteCatalogView(snap())
check(valid?.snapshot.instanceId === 'i1' && valid.snapshot.visibleRows[0].id === 'a' && valid.protocolVersion === 1, 'valid v1 DTO parsed')
const withVersion = parseRemoteCatalogView({ ...snap(), cliVersion: '0.180.0' })
check(withVersion?.cliVersion === '0.180.0' && withVersion.snapshot.visibleRows[0].id === 'a', 'optional cliVersion retained alongside v1 snapshot')
check(parseRemoteCatalogView({ ...snap(), cliVersion: 'bogus 1.1.1' })?.cliVersion === undefined
  && parseRemoteCatalogView({ ...snap(), cliVersion: 7 })?.cliVersion === undefined, 'malformed cliVersion is ignored without rejecting the view')
check(valid?.cliVersion === undefined, 'older service without cliVersion stays compatible')
check(sameCatalogEvidence(valid, withVersion) && catalogIdentity(valid) === catalogIdentity(withVersion),
  'cliVersion does not affect catalogue identity or write evidence')
check(parseRemoteCatalogView({ ...snap(), protocolVersion: 2 }) === undefined, 'wrong protocol version rejected')
check(parseRemoteCatalogView(snap({ routes: [{ provider: '', mode: 'chat' }] })) === undefined, 'blank route provider rejected')
check(parseRemoteCatalogView(snap({ routes: [{ provider: 'w', mode: 'chat' }, { provider: 'w', mode: 'agent' }] })) === undefined, 'duplicate provider route rejected')
check(parseRemoteCatalogView(snap({ visibleRows: [{ id: 'a', name: 'A', efforts: ['low'], defaultEffort: 'low' }, { id: 'a', name: 'A2', efforts: [], defaultEffort: '' }] })) === undefined, 'duplicate visible row rejected')
check(parseRemoteCatalogView(snap({ status: 'bogus' })) === undefined, 'unknown status rejected')
check(parseRemoteCatalogView(snap({ failure: 'secret/path' })) === undefined, 'unknown failure code rejected')
check(parseRemoteCatalogView(snap({ visibleRows: [{ id: 'a', name: 'A', efforts: [1], defaultEffort: 'low' }] })) === undefined, 'non-string effort rejected')
const state = { registered: [{ ...snap().snapshot.routes[0], displayName: 'Work' }], rejected: [] }
const parsePlan = builtinPlanned => parseRemoteCatalogView({ ...snap(), routeState: { ...state, builtinPlanned } })
check(parsePlan(true)?.routeState.builtinPlanned === true && parsePlan(false)?.routeState.builtinPlanned === false,
  'current builtin plan preserves both values')
check(parsePlan(undefined)?.routeState !== undefined && parsePlan('true') === undefined,
  'older route metadata remains valid; malformed builtin plan is not proof')
let now = 1000
const gate = new CatalogViewGate(() => now, 100)
check(DEFAULT_CATALOG_TTL_MS === 5_000 && gate.lifetimeMs === 100 && new CatalogViewGate(() => now).lifetimeMs === 5_000,
  'B7 default proof lifetime is exported and matches the gate lifetime')
const gen = gate.connectionGen
check(gate.current(gen) === undefined, 'initial gate has no view')
const v1 = gate.accept(snap(), gen)
check(v1 !== undefined && gate.current(gen)?.snapshot.instanceId === 'i1', 'accept stores parsed view in current connection')
now = 1099
check(gate.current(gen) !== undefined, 'B7 proof remains current one millisecond before the shared lifetime boundary')
now = 1100
check(gate.current(gen) === undefined, 'B7 proof expires at exactly the shared lifetime boundary')
now = 1101
check(gate.current(gen) === undefined, 'finite TTL keeps view/proof expired after the boundary')
gate.accept(snap(), gen); gate.invalidate(); now = 1000
check(gate.current(gen) === undefined && gate.accept(snap(), gen) === undefined, 'invalidate drops view and rejects old connection replies')
const gen2 = gate.connectionGen
check(gate.accept(snap(), gen2) !== undefined, 'new connection accepts new reply')
{
  // B7: proof expiry revokes only the write proof; the connection generation stays
  // valid so an in-flight same-context refresh can still be accepted.
  const proofGate = new CatalogViewGate(() => now, 100)
  const proofGen = proofGate.connectionGen
  check(proofGate.accept(snap({ instanceId: 'expire-keep' }), proofGen) !== undefined, 'B7 proof gate accepts initial view')
  proofGate.expireProof()
  check(proofGate.current(proofGen) === undefined && proofGate.connectionGen === proofGen,
    'B7 expireProof drops write proof without advancing connection generation')
  const refreshed = proofGate.accept(snap({ instanceId: 'expire-keep', snapshotGeneration: 3 }), proofGen)
  check(refreshed !== undefined && proofGate.current(proofGen)?.snapshot.snapshotGeneration === 3,
    'B7 same-context reply is still accepted after expireProof')
  proofGate.invalidate()
  check(proofGate.connectionGen === proofGen + 1 && proofGate.accept(snap(), proofGen) === undefined,
    'B7 invalidate still advances connection generation and rejects old replies')
}
let release; const p = new Promise(r => { release = r })
const cap = gate.capture(async () => { await p; return snap({ instanceId: 'late' }) }); gate.invalidate(); const lateGen = gate.connectionGen; release(); const late = await cap
check(late === undefined && gate.current(lateGen) === undefined, 'late capture after connection change is discarded')
const g2 = new CatalogViewGate(() => now, 1000)
const base = g2.accept(snap(), g2.connectionGen)
check(sameCatalogEvidence(base, parseRemoteCatalogView(snap())), 'same identity/epoch/generation ready evidence matches')
check(!sameCatalogEvidence(base, parseRemoteCatalogView(snap({ snapshotGeneration: 3 }))), 'changed generation invalidates proof')
check(!sameCatalogEvidence(base, parseRemoteCatalogView(snap({ complete: false, status: 'partial' }))), 'partial snapshot invalidates proof')
const revalidated = await g2.revalidate(base, async () => snap())
check(revalidated !== undefined && g2.current(g2.connectionGen)?.snapshot.sourceEpoch === 1, 'revalidate succeeds on same live snapshot')
const failedReval = await g2.revalidate(base, async () => snap({ sourceEpoch: 2 }))
check(failedReval === undefined && g2.current(g2.connectionGen) === undefined, 'revalidate different source clears view/proof')
check(catalogIdentity(base)?.includes('codex-cli-work') === true, 'catalog identity includes actual route tuple')
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
