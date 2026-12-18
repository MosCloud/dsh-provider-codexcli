#!/usr/bin/env node
import { decideRestore, describeOutcome, liftOps, parseMarker, parseLegacyMarker, refreshMarkerKey } from '../../lib/settings-refresh.js'
let failed = 0
const check = (ok, name, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`); if (!ok) failed++ }
const marker = { ns: 'llm-codex-cli', token: 42, previousModels: ['a'], started: 100 }
const snap = (extra = {}) => ({ ns: 'llm-codex-cli', revision: 5, writable: true, modelsOrigin: 'explicit', value: { models: [], refreshToken: 42, ...extra } })
check(JSON.stringify(liftOps(42)) === JSON.stringify([{ op: 'set', path: ['models'], value: [] }, { op: 'set', path: ['refreshToken'], value: 42 }]), 'lift is one atomic [] + full numeric token op pair')
let threw = false; try { liftOps(0) } catch { threw = true }; check(threw, 'invalid token cannot plan lift')
check(parseMarker({ ...marker, previousModels: ['a', 'b'] })?.previousModels.join() === 'a,b' && parseMarker({ ...marker, previousModels: ['a', 'a'] }) === undefined && parseMarker({ ...marker, token: 1.5 }) === undefined && parseMarker({ ...marker, previousModels: [''] }) === undefined, 'marker parsing validates full integer token and exact nonblank unique ids without silently normalizing duplicates')
const restored = decideRestore(snap(), marker)
check(restored.kind === 'restore' && restored.expectedRevision === 5 && restored.ops[0].path.join('.') === 'models' && restored.ops[0].value.join() === 'a', 'owned explicit [] restores exact previous selection with decision-bound expected revision')
check(decideRestore({ ...snap(), writable: false }, marker).reason === 'readonly' && decideRestore({ ...snap(), ns: 'other' }, marker).reason === 'wrong-namespace' && decideRestore(snap({ refreshToken: '42' }), marker).reason === 'foreign-token', 'readonly, namespace mismatch and string/foreign token keep marker without restore')
check(decideRestore({ ...snap(), modelsOrigin: 'unset' }, marker).reason === 'unset-models' && decideRestore({ ...snap(), modelsOrigin: 'unknown' }, marker).reason === 'unknown-models-origin' && decideRestore({ ...snap(), modelsOrigin: undefined }, marker).reason === 'unknown-models-origin', 'effective [] without explicit user origin cannot authorise restore; unset and unknown are kept')
check(decideRestore({ ...snap(), revision: undefined }, marker).reason === 'invalid-revision' && decideRestore({ ...snap(), revision: Number.NaN }, marker).reason === 'invalid-revision' && decideRestore({ ...snap(), revision: 1.5 }, marker).reason === 'invalid-revision' && decideRestore({ ...snap(), revision: -1 }, marker).reason === 'invalid-revision', 'missing/negative/NaN/fractional revision cannot produce a restore write')
check(decideRestore({ ...snap(), revision: 0 }, { ...marker, previousModels: [] }).kind === 'clear', 'revision 0 is legal CAS baseline; already-All original is cleared without redundant restore write')
check(decideRestore(snap({ models: ['a'] }), marker)?.reason === 'already-restored' && decideRestore(snap({ models: ['x'] }), marker)?.reason === 'foreign-selection', 'nonempty selection clears marker: exact original is already restored, foreign is never overwritten')
const emptyMarker = { ...marker, previousModels: [] }
check(decideRestore(snap({ models: [] }), emptyMarker).kind === 'clear' && decideRestore(snap({ models: ['x'] }), emptyMarker).reason === 'foreign-selection', 'previous All [] already satisfies empty state without write, and foreign nonempty wins')
check(refreshMarkerKey('ns', 42).includes(':ns:42') && decideRestore(snap({ models: [1] }), marker).reason === 'unexpected-model-state', 'marker key isolates namespace+token and malformed models keep recovery state')
const axes = describeOutcome({ catalogue: 'failed', selection: 'pending-verification' });
check(axes.includes('catalogue:failed') && axes.includes('selection:pending-verification'), 'catalogue and selection results stay independent including pending verification')
const legacy = parseLegacyMarker({ models: ['a', 'b'], token: 123.456 }, 'llm-codex-cli', 999)
check(legacy?.token === 123.456 && legacy.ns === 'llm-codex-cli' && legacy.previousModels.join() === 'a,b'
  && parseLegacyMarker({ models: [], token: 1 }, 'llm-codex-cli')?.previousModels.length === 0
  && parseLegacyMarker({ models: 'bad', token: 1 }, 'llm-codex-cli') === undefined
  && parseLegacyMarker({ models: ['a'], token: Number.NaN }, 'llm-codex-cli') === undefined
  && parseMarker(legacy) === undefined,
  'legacy fractional token decodes only through dedicated conservative decoder, never new strict parser')
console.log(failed ? `\n${failed} FAILED` : '\nALL PASS'); process.exitCode = failed ? 1 : 0
