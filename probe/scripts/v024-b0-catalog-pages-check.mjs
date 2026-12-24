#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolvedMatchesExpected } from './lib/b0-projection.mjs'
let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const T = mkdtempSync(join(tmpdir(), 'v024-b0-pages-')); const fake = join(process.cwd(), 'probe/scripts/lib/handshake-fake-cli.mjs'); const schema = join(process.cwd(), 'probe/codex-schema')
const row = (model, extra = {}) => ({ id: model, model, displayName: `Name ${model}`, hidden: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }], ...extra })
const init = join(T, 'init.json'); writeFileSync(init, JSON.stringify({ userAgent: 'codex_cli_rs/0.180.0 (Mac)', codexHome: '/tmp/isolated', platformFamily: 'unix', platformOs: 'macos' }))
function run(name, pages) { const pf = join(T, name + '.json'); writeFileSync(pf, JSON.stringify(pages)); const r = spawnSync(process.execPath, [join(process.cwd(), 'probe/scripts/b0-smoke-m0.mjs')], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, CODEX_BIN: fake, V024_HANDSHAKE_JSON: init, DSH_UPGRADE_CANDIDATE_SCHEMA_DIR: schema, V024_CATALOG_PAGES: pf, DSH_UPGRADE_FIXTURE: '1' }, timeout: 30_000 }); return r }
try {
  const noEffortsRow = { ...row('noeffort'), defaultReasoningEffort: undefined, supportedReasoningEfforts: [] }; delete noEffortsRow.defaultReasoningEffort
  for (const [name, pages, rc, category] of [
    ['hidden-then-visible', { start: { data: [row('h1', { hidden: true })], nextCursor: 'p2' }, p2: { data: [row('v1')], nextCursor: null } }, 0, 'rpcRequests\":2'],
    ['no-efforts', { start: { data: [noEffortsRow], nextCursor: null } }, 0, 'reasoningPresent\":false'],
    ['all-hidden', { start: { data: [row('h1', { hidden: true })], nextCursor: null } }, 1, 'catalog-failed[all-hidden]'],
    ['empty-complete', { start: { data: [], nextCursor: null } }, 1, 'catalog-failed[catalog-empty]'],
    ['rpc-error', { start: { error: 'injected catalog RPC failure' } }, 1, 'catalog-failed[rpc-error]'],
    ['missing-cursor', { start: { data: [row('v1')] } }, 1, 'catalog-failed[invalid-cursor]'],
    ['blank-cursor', { start: { data: [row('v1')], nextCursor: '   ' } }, 1, 'catalog-failed[invalid-cursor]'],
    ['duplicate-conflict', { start: { data: [row('dup')], nextCursor: 'p2' }, p2: { data: [row('dup', { displayName: 'Conflicting Name' })], nextCursor: null } }, 1, 'catalog-failed[duplicate-conflict]'],
    ['missing-id', { start: { data: [noEffortsRow, { ...row('x'), id: undefined }], nextCursor: null } }, 1, 'catalog-failed[malformed-row]'],
    ['null-row', { start: { data: [null], nextCursor: null } }, 1, 'catalog-failed[malformed-row]'],
    ['missing-efforts', { start: { data: [(() => { const r = row('x'); delete r.supportedReasoningEfforts; return r })()], nextCursor: null } }, 1, 'catalog-failed[malformed-row]'],
    ['blank-model', { start: { data: [row('x', { model: '   ' })], nextCursor: null } }, 1, 'catalog-failed[malformed-row]'],
  ]) { const r = run(name, pages); const combined = r.stdout + r.stderr; check(r.status === rc && combined.includes(category) && (rc === 0 ? /SMOKE PASS/.test(r.stdout) : /SMOKE FAILED/.test(r.stdout) && !/SMOKE PASS/.test(r.stdout)), `b0 page variant ${name}: rc${rc} category=${category}`, combined.split('\n').filter(x => /PASS|FAIL|SMOKE/.test(x)).slice(-3).join(' | ').slice(0, 600)) }
  const twenty = {}; for (let i = 1; i <= 20; i += 1) { const key = i === 1 ? 'start' : `p${i}`; twenty[key] = { data: [row(`m${i}`)], nextCursor: i === 20 ? null : `p${i + 1}` } }
  const ok20 = run('twenty', twenty); const twentyOne = structuredClone(twenty); twentyOne.p20.nextCursor = 'p21'; twentyOne.p21 = { data: [row('m21')], nextCursor: null }; const bad21 = run('twentyone', twentyOne)
  check(ok20.status === 0 && /SMOKE PASS/.test(ok20.stdout) && /captured model\/list batch independently terminates/.test(ok20.stdout) && /rpcRequests":20/.test(ok20.stdout), 'b0 accepts exactly 20 complete pages with exactly 20 actual model/list RPC requests and explicit null cursor')
  check(bad21.status === 1 && /SMOKE FAILED/.test(bad21.stdout) && /catalog-failed\[page-limit\]/.test(bad21.stdout + bad21.stderr), 'b0 rejects 21-page catalogue beyond cap with safe page-limit category')
  { const expected = { id: 'm', name: 'Model', efforts: ['low', 'high'], defaultEffort: 'low' }; const good = { id: 'm', name: 'Model', reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' } }; const badDefault = { ...good, reasoning: { ...good.reasoning, defaultEffort: 'high' } }; const noEffort = { id: 'm', name: 'Model' }; check(resolvedMatchesExpected(expected, good) === true && resolvedMatchesExpected(expected, badDefault) === false && resolvedMatchesExpected({ id: 'm', name: 'Model', efforts: [], defaultEffort: undefined }, noEffort) === true && resolvedMatchesExpected({ id: 'm', name: 'Model', efforts: [], defaultEffort: undefined }, { ...noEffort, reasoning: { efforts: [], defaultEffort: 'low' } }) === false, 'resolved defaultEffort tamper low→high is rejected by shared comparator; no-effort response must omit reasoning') }
} finally { rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
