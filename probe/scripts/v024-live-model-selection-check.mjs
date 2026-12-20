#!/usr/bin/env node
import { selectApprovedModel, selectFirstVisibleModel, TurnBudget, guardTurnRequests, ModelSelectionError } from './lib/live-model-selection.mjs'
let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const row = (model, extra = {}) => ({ id: model, model, displayName: `Model ${model}`, hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], defaultReasoningEffort: 'low', ...extra })
const err = async fn => { try { await fn(); return 'no-error' } catch (e) { return e instanceof ModelSelectionError ? e.message : `unexpected:${e}` } }
const ok = await selectApprovedModel(async cursor => ({ data: [row('m1'), row('m2')], nextCursor: null }), { model: 'm2', effort: 'high' })
check(ok.model === 'm2' && ok.id === 'm2' && ok.effort === 'high', 'valid explicit null page selects approved model+supported effort')
{ const pages = [ { data: [], nextCursor: 'p2' }, { data: [row('m1')], nextCursor: 'p3' }, { data: [row('m2')], nextCursor: null } ]; const seen = []
  const got = await selectApprovedModel(async cursor => { seen.push(cursor); return pages[seen.length - 1] }, { model: 'm2', effort: 'low' })
  check(got.model === 'm2' && seen.join(',') === ',p2,p3', 'empty intermediate pages continue and explicit null final completes') }
{ let calls = 0; const e = await err(() => selectApprovedModel(async () => { calls += 1; return { data: [], nextCursor: 'again' } }, { model: 'm1', effort: 'low' }))
  check(/cursor cycle/.test(e) && calls === 2, 'cursor cycle rejected (repeated cursor only once)', e) }
{ let calls = 0; const e = await err(() => selectApprovedModel(async () => { calls += 1; return { data: [], nextCursor: 'p' + calls } }, { model: 'm1', effort: 'low' }))
  check(/exceeded 20 pages/.test(e) && calls === 20, 'catalogue truncated after 20 pages is rejected', e) }
check(/missing nextCursor/.test(await err(() => selectApprovedModel(async () => ({ data: [row('m1')] }), { model: 'm1', effort: 'low' }))), 'missing nextCursor is not treated as completion')
check(/malformed .*nextCursor/.test(await err(() => selectApprovedModel(async () => ({ data: [], nextCursor: '' }), { model: 'm1', effort: 'low' }))), 'empty string cursor rejected')
check(/blank\/missing nextCursor/.test(await err(() => selectApprovedModel(async () => ({ data: [], nextCursor: '   ' }), { model: 'm1', effort: 'low' }))), 'whitespace-only cursor rejected')
check(/defaultReasoningEffort/.test(await err(() => selectApprovedModel(async () => ({ data: [row('m1', { defaultReasoningEffort: 'ultra' })], nextCursor: null }), { model: 'm1', effort: 'low' }))), 'default effort outside supported set rejected')
check(/conflicting duplicate/.test(await err(() => selectApprovedModel(async () => ({ data: [row('m1'), row('m1', { displayName: 'Conflicting Name' })], nextCursor: null }), { model: 'm1', effort: 'low' }))), 'same execution-key displayName conflict rejected')
check(/shared time budget/.test(await err(() => selectApprovedModel(async () => { await new Promise(r => setTimeout(r, 15)); return { data: [], nextCursor: 'p2' } }, { model: 'm1', effort: 'low', budgetMs: 10 }))), 'per-page remaining budget is propagated (short deadline rejects before later page)')
{ let seenBudget; try { await selectApprovedModel(async (_cursor, info) => { seenBudget = info; return { data: [row('m1')], nextCursor: null } }, { model: 'm1', effort: 'low', budgetMs: 50 }) } catch {} check(typeof seenBudget?.remainingMs === 'number' && seenBudget.remainingMs > 0 && seenBudget.remainingMs <= 50 && typeof seenBudget.deadline === 'number', 'first page receives positive remaining time and absolute deadline') }
check(/malformed .*page/.test(await err(() => selectApprovedModel(async () => ({ data: null, nextCursor: null }), { model: 'm1', effort: 'low' }))), 'malformed page data rejects')
check(/malformed .*row/.test(await err(() => selectApprovedModel(async () => ({ data: [{ id: 'm1', model: 'm1', hidden: false }], nextCursor: null }), { model: 'm1', effort: 'low' }))), 'malformed model row rejects')
check(/hidden/.test(await err(() => selectApprovedModel(async () => ({ data: [row('m1', { hidden: true })], nextCursor: null }), { model: 'm1', effort: 'low' }))), 'hidden model refused even if named')
check(/not supported/.test(await err(() => selectApprovedModel(async () => ({ data: [row('m1', { supportedReasoningEfforts: [{ reasoningEffort: 'low' }] })], nextCursor: null }), { model: 'm1', effort: 'high' }))), 'unapproved effort refused')
check(/conflicting duplicate/.test(await err(() => selectApprovedModel(async () => ({ data: [row('m1'), row('m1', { hidden: true })], nextCursor: null }), { model: 'm1', effort: 'low' }))), 'conflicting execution-key duplicate rows reject')
check(/not available/.test(await err(() => selectApprovedModel(async () => ({ data: [row('m1', { model: 'alias-other' })], nextCursor: null }), { model: 'm1', effort: 'low' }))), 'id is not used as execution key; absent approved execution model rejects')
const budget = new TurnBudget(3); const consumed = [budget.consumeDispatch(), budget.consumeDispatch(), budget.consumeDispatch()]
check(consumed.join(',') === '1,2,3' && budget.remaining === 0 && !budget.canDispatch(), 'real dispatch budget counts only actual turn/start dispatches')
check(/exhausted/.test(await err(async () => budget.consumeDispatch())) && budget.dispatched === 3, 'exhausted dispatch refused without over-counting')
let badBudget = false; try { new TurnBudget(0) } catch { badBudget = true }; check(badBudget, 'zero/non-positive budget rejected at construction')
{ const rows=[row('h',{hidden:true}),row('v',{defaultReasoningEffort:'high'})]; const picked=selectFirstVisibleModel(rows); check(picked.model==='v' && picked.effort==='high', 'auto selector skips hidden and chooses first visible model with its default effort'); }
check(/no visible model/.test(await err(async()=>selectFirstVisibleModel([row('h',{hidden:true})]))), 'auto selector refuses all-hidden complete catalogue')
check(/defaultReasoningEffort/.test(await err(async()=>selectFirstVisibleModel([row('v',{defaultReasoningEffort:'bad'})]))), 'auto selector rejects inconsistent default effort')
check(/malformed model/.test(await err(async()=>selectFirstVisibleModel([null]))), 'auto selector rejects malformed row')
{
  let rawRequest = 0, rawDetached = 0, rawOther = 0
  const server = {
    async request(method) {
      if (method === 'turn/start') rawRequest += 1
      else rawOther += 1
      return { ok: true }
    },
    requestDetached(method) {
      if (method === 'turn/start') rawDetached += 1
      else rawOther += 1
      return { state: 'sent', terminal: Promise.resolve({ kind: 'response', value: { ok: true } }), serverTerminated: new Promise(() => {}), abandon: () => {} }
    },
  }
  const b = new TurnBudget(3)
  guardTurnRequests(server, b)
  await server.request('turn/start', {})
  server.requestDetached('turn/start', {})
  server.requestDetached('turn/start', {})
  await server.request('model/list', {})
  let refusedDetached = false
  try { server.requestDetached('turn/start', {}) } catch (e) { refusedDetached = /exhausted/.test(e.message) }
  let refusedRequest = false
  try { await server.request('turn/start', {}) } catch (e) { refusedRequest = /exhausted/.test(e.message) }
  check(b.dispatched === 3 && rawRequest === 1 && rawDetached === 2 && rawOther === 1 && refusedDetached && refusedRequest,
    'shared request/detached turn-start guard consumes once per actual dispatch and refuses both over-budget paths before transport',
    JSON.stringify({ dispatched: b.dispatched, rawRequest, rawDetached, rawOther, refusedDetached, refusedRequest }))
}
{
  let rawDetached = 0, rawRequest = 0
  const server = {
    async request(method, params) {
      rawRequest += 1
      if (method !== 'turn/start') return {}
      const handle = this.requestDetached(method, params)
      const terminal = await handle.terminal
      return terminal.value
    },
    requestDetached() {
      rawDetached += 1
      return { state: 'sent', terminal: Promise.resolve({ kind: 'response', value: { ok: true } }), serverTerminated: new Promise(() => {}), abandon: () => {} }
    },
  }
  const b = new TurnBudget(2)
  guardTurnRequests(server, b)
  await server.request('turn/start', {})
  await server.request('turn/start', {})
  let third = false
  try { await server.request('turn/start', {}) } catch (e) { third = /exhausted/.test(e.message) }
  check(b.dispatched === 2 && rawRequest === 2 && rawDetached === 2 && third,
    'ordinary request delegating to wrapped detached turn/start consumes budget once and over-budget refuses before transport',
    JSON.stringify({ dispatched: b.dispatched, rawRequest, rawDetached, third }))
}
{
  let rawRequest = 0, rawDetached = 0, releaseFirst
  const server = {
    async request(method) {
      rawRequest += 1
      if (method === 'turn/start') await new Promise(resolve => { releaseFirst = resolve })
      return { ok: true }
    },
    requestDetached() { rawDetached += 1; return { state: 'sent', terminal: Promise.resolve({ kind: 'response', value: {} }), serverTerminated: new Promise(() => {}), abandon: () => {} } },
  }
  const b = new TurnBudget(1); guardTurnRequests(server, b)
  const first = server.request('turn/start', {}); const second = server.request('turn/start', {})
  let refusedRequest = false; try { await second } catch (e) { refusedRequest = /exhausted/.test(e.message) }
  let refusedDetached = false; try { server.requestDetached('turn/start', {}) } catch (e) { refusedDetached = /exhausted/.test(e.message) }
  const beforeRelease = { dispatched: b.dispatched, rawRequest, rawDetached }
  releaseFirst(); await first
  check(refusedRequest && refusedDetached && beforeRelease.dispatched === 1 && beforeRelease.rawRequest === 1 && beforeRelease.rawDetached === 0,
    'pending first request does not mask independent concurrent request/requestDetached over-budget calls', JSON.stringify(beforeRelease))
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
