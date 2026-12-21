#!/usr/bin/env node
import { SectionGuard } from '../../lib/section-guard.js'
let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const e0 = { name: 'DSH', epoch: 0, usable: true }; const other = { name: 'Other', epoch: 1, usable: true }; const back = { name: 'DSH', epoch: 2, usable: true }; const off = { name: '', epoch: 3, usable: true }
{
  let live = e0; const g = SectionGuard.capture(() => live); check(g.check(() => live).allowed === true, 'stable DSH entry remains allowed')
  live = other; const a = g.check(() => live); check(!a.allowed && a.reason === 'scope_changed', 'DSH→Other revokes scope_changed')
  live = back; const b = g.check(() => live); check(!b.allowed && b.reason === 'scope_changed', 'DSH→Other→DSH remains revoked with first scope_changed reason (ABA conservative)')
  live = off; const c = g.check(() => live); check(!c.allowed && c.reason === 'scope_changed', 'first revocation reason is sticky even after later disable')
}
{
  let live = { name: '', epoch: 0, usable: true }; const g = SectionGuard.capture(() => live); live = { name: 'DSH', epoch: 1, usable: true }; const d = g.check(() => live); check(!d.allowed && d.reason === 'display_disabled', 'closed entry cannot expand to DSH mid-turn')
  live = { name: 'DSH', epoch: 2, usable: true }; const e = g.check(() => live); check(!e.allowed && e.reason === 'display_disabled', 'closed entry keeps sticky display_disabled after later live recovery')
}
{
  let live = e0; const g = SectionGuard.capture(() => live); live = { name: 'DSH', epoch: 1, usable: true }; const d = g.check(() => live); check(!d.allowed, 'same-string but new epoch is not allowed (no ABA expansion)')
  const bad = SectionGuard.capture(() => { throw new Error('getter failed') }); const badDecision = bad.check(() => e0); check(!badDecision.allowed && badDecision.reason === 'display_disabled', 'capture exception yields unusable non-managed guard with display_disabled reason')
  let use = e0; const g2 = SectionGuard.capture(() => use); live = { name: 'DSH', epoch: 0, usable: false }; check(!g2.check(() => live).allowed, 'live unusable getter conservatively revokes')
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
