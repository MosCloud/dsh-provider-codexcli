#!/usr/bin/env node
// v0.3.11: native /find-subagent client command contract. No DSH/CLI/model/network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const source = readFileSync(join(root, 'client.js'), 'utf8')
let failed = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failed += 1
}

const sandbox = {
  window: { __ModuleLoader__: { load(entry) { sandbox.entry = entry } } },
  console, JSON, Object, Array, String, Number, Boolean, Error, TypeError, Math, Date, Symbol, Reflect, Promise, Set, Map,
  AbortController, AbortSignal, setTimeout, clearTimeout,
}
sandbox.globalThis = sandbox
vm.createContext(sandbox)
vm.runInContext(source, sandbox, { filename: 'client.js' })
const React = {
  createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children } }),
  Component: class Component {},
  useState: value => [typeof value === 'function' ? value() : value, () => {}],
  useLayoutEffect: () => {}, useEffect: () => {}, useRef: value => ({ current: value }),
  useId: () => 'tasks-probe', useCallback: fn => fn, useMemo: fn => fn(),
  useSyncExternalStore: (_subscribe, get) => get(),
}
const mod = sandbox.entry.factory(name => {
  if (name === 'react') return React
  throw new Error(`unexpected require: ${name}`)
})

const clone = value => structuredClone(value)
const catalog = (entries = []) => ({ state: 'idle', values: { subagentCatalog: entries } })
const entry = (id, label, mode = 'continuable', extra = {}) => ({
  id, label, name: 'internal-task-name', mode, createdAt: 1, ...extra,
})
const rootSummary = (id, title, updatedAt, extra = {}) => ({
  id, displayTitle: title, title, origin: undefined, blank: false, running: false, updatedAt, ...extra,
})
const childSummary = (id, parentId, updatedAt, extra = {}) => ({
  id, displayTitle: '校对翻译', origin: 'subagent', parentId, blank: false, running: false, updatedAt, ...extra,
})

const fixture = {
  ids: [
    'root-a', 'child-a1', 'root-b', 'child-b1', 'root-a2', 'child-a2', 'root-provider', 'child-prov',
    'root-running', 'child-running', 'root-empty', 'root-archived', 'child-ap', 'root-child-archived', 'child-ac',
    'root-oneshot', 'child-oneshot', 'root-external', 'child-external', 'root-unknown', 'child-unknown',
    'root-synthetic', 'root-mismatch', 'child-mismatch', 'root-blank', 'child-blank', 'root-side', 'child-side',
    'root-sub', 'child-sub', 'root-denied', 'child-denied', 'root-parent-denied', 'child-pd',
  ],
  byId: {
    'root-a': rootSummary('root-a', '发布说明', 100),
    'child-a1': childSummary('child-a1', 'root-a', 10),
    'root-b': rootSummary('root-b', '安装指南', 90),
    'child-b1': childSummary('child-b1', 'root-b', 30),
    'root-a2': rootSummary('root-a2', '发布说明', 80),
    'child-a2': childSummary('child-a2', 'root-a2', 20),
    'root-provider': rootSummary('root-provider', '其他提供方主会话', 70, { provider: 'another-provider' }),
    'child-prov': childSummary('child-prov', 'root-provider', 25, { running: true }),
    'root-running': rootSummary('root-running', '运行中主会话', 60),
    'child-running': childSummary('child-running', 'root-running', 5, { running: true }),
    'root-empty': rootSummary('root-empty', '无任务主会话', 55),
    'root-archived': rootSummary('root-archived', '已归档主会话', 50),
    'child-ap': childSummary('child-ap', 'root-archived', 99),
    'root-child-archived': rootSummary('root-child-archived', '子任务已归档', 40),
    'child-ac': childSummary('child-ac', 'root-child-archived', 98),
    'root-oneshot': rootSummary('root-oneshot', '只读任务', 35),
    'child-oneshot': childSummary('child-oneshot', 'root-oneshot', 97),
    'root-external': rootSummary('root-external', '外部任务', 34),
    'child-external': childSummary('child-external', 'root-external', 96),
    'root-unknown': rootSummary('root-unknown', '未知任务', 33),
    'child-unknown': childSummary('child-unknown', 'root-unknown', 95),
    'root-synthetic': rootSummary('root-synthetic', '仅父投影合成', 32),
    'root-mismatch': rootSummary('root-mismatch', '关系不实', 31),
    'child-mismatch': childSummary('child-mismatch', 'root-other', 94),
    'root-blank': rootSummary('root-blank', '空白主会话', 30, { blank: true }),
    'child-blank': childSummary('child-blank', 'root-blank', 93),
    'root-side': rootSummary('root-side', '侧聊', 29, { origin: 'side' }),
    'child-side': childSummary('child-side', 'root-side', 92),
    'root-sub': rootSummary('root-sub', '子会话不是主会话', 28, { origin: 'subagent', parentId: 'root-a' }),
    'child-sub': childSummary('child-sub', 'root-sub', 91),
    'root-denied': rootSummary('root-denied', '子任务无权限', 27),
    'child-denied': childSummary('child-denied', 'root-denied', 90),
    'root-parent-denied': rootSummary('root-parent-denied', '父会话无权限', 26),
    'child-pd': childSummary('child-pd', 'root-parent-denied', 89),
  },
  archived: ['root-archived', 'child-ac'],
  denied: ['child-denied:subagents/prompt', 'root-parent-denied:session/follow'],
  projections: {
    'root-a': catalog([entry('child-a1', '校对翻译')]),
    'root-b': catalog([entry('child-b1', '校对翻译')]),
    'root-a2': catalog([entry('child-a2', '校对翻译')]),
    'root-provider': catalog([entry('child-prov', '校对翻译')]),
    'root-running': catalog([entry('child-running', '校对翻译')]),
    'root-archived': catalog([entry('child-ap', '校对翻译')]),
    'root-child-archived': catalog([entry('child-ac', '校对翻译')]),
    'root-oneshot': catalog([entry('child-oneshot', '校对翻译', 'one-shot')]),
    'root-external': catalog([entry('child-external', '校对翻译', 'external')]),
    'root-unknown': catalog([entry('child-unknown', '校对翻译', 'unknown')]),
    'root-synthetic': catalog([entry('child-synthetic', '校对翻译')]),
    'root-mismatch': catalog([entry('child-mismatch', '校对翻译')]),
    'root-blank': catalog([entry('child-blank', '校对翻译')]),
    'root-side': catalog([entry('child-side', '校对翻译')]),
    'root-sub': catalog([entry('child-sub', '校对翻译')]),
    'root-denied': catalog([entry('child-denied', '校对翻译')]),
    'root-parent-denied': catalog([entry('child-pd', '校对翻译')]),
  },
}
const initial = clone(fixture)
const initialSummaryProjections = () => Object.fromEntries(Object.entries(initial.projections).map(([id, projection]) => [id, clone(projection)]))
const state = {
  lang: 'zh',
  ids: [...initial.ids],
  byId: clone(initial.byId),
  archived: [...initial.archived],
  denied: [...initial.denied],
  projections: initialSummaryProjections(),
  projectionDefs: clone(initial.projections),
  workspacePhase: 'ready', workspaceState: 'idle', workspaceError: null,
  refreshThrows: null, refreshCalls: 0, projectionCalls: [], usingCalls: [], openCalls: [], promptCalls: 0, events: [],
  usingOpenState: 'open', usingOpenError: null, usingThrows: null,
}
const resetDynamic = () => {
  state.lang = 'zh'
  state.ids = [...initial.ids]
  state.byId = clone(initial.byId)
  state.archived = [...initial.archived]
  state.denied = [...initial.denied]
  state.projections = initialSummaryProjections()
  state.projectionDefs = clone(initial.projections)
  state.workspacePhase = 'ready'; state.workspaceState = 'idle'; state.workspaceError = null
  state.refreshThrows = null; state.refreshCalls = 0; state.projectionCalls = []
  state.usingCalls = []; state.openCalls = []; state.promptCalls = 0; state.events = []
  state.usingOpenState = 'open'; state.usingOpenError = null; state.usingThrows = null
}

const sessions = {
  list: { getSnapshot: () => ({ ids: [...state.ids], byId: state.byId, phase: 'ready', projectionsBySession: state.projections }) },
  async refresh() {
    state.refreshCalls += 1
    state.events.push('refresh')
    if (state.refreshThrows !== null) throw state.refreshThrows
  },
  async refreshProjections(id) {
    state.projectionCalls.push(id)
    state.events.push(`projection:${id}`)
    const def = state.projectionDefs[id]
    if (def === undefined) delete state.projections[id]
    else state.projections[id] = clone(def)
  },
  async using(parentId, options, callback) {
    state.usingCalls.push({ parentId, options })
    state.events.push(`using:start:${parentId}`)
    if (state.usingThrows !== null) throw state.usingThrows
    try {
      return await callback({ binding: { session: { getSnapshot: () => ({ openState: state.usingOpenState, openError: state.usingOpenError }) } } })
    } finally {
      state.events.push(`using:end:${parentId}`)
    }
  },
  async prompt() { state.promptCalls += 1; throw new Error('prompt must not be called') },
  async sendMessage() { state.promptCalls += 1; throw new Error('sendMessage must not be called') },
}
const workspaces = {
  list: { getSnapshot: () => ({ phase: state.workspacePhase, state: state.workspaceState, error: state.workspaceError, archivedSessionIds: [...state.archived], items: [], pinnedSessionIds: [] }) },
}
const uiWorkspace = {
  openSession(target) { state.openCalls.push(clone(target)); state.events.push(`open:${target.childSessionId}`) },
}
const remoteAccess = {
  source(kind, id, action) {
    return { getSnapshot: () => kind === 'session' && !state.denied.includes(`${id}:${action}`) }
  },
}
const locale = {
  register(_ns, dictionaries) { locale.dictionaries = dictionaries; return () => {} },
  bind() { return key => locale.dictionaries?.[state.lang]?.[key] ?? key },
}
const registrations = []
const disposers = []
const commandUi = { register(contribution) { registrations.push(contribution); return () => {} } }
const services = { commandUi, sessions, workspaces, uiWorkspace, remoteAccess }
const scope = {
  get(name) { return services[name] },
  effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return dispose },
}
const ctx = {
  inject(names, callback) { if (names.includes('commandUi')) callback(scope); return () => {} },
  effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return dispose },
  get() { return undefined },
  on() { return () => {} },
  locale,
  slots: { inject: (_name, callback) => callback(), register: () => () => {} },
  remote: { settings: undefined, models: undefined },
}
mod.apply(ctx)
const command = registrations.find(item => item.name === 'find-subagent')
check(command !== undefined && command.ui?.kind === 'popupSelect' && command.available?.({ sessionId: 'root-a' }) === true,
  'native /find-subagent popupSelect registers through ctx.commandUi for ordinary sessions')
check(!registrations.some(item => item.name === 'codex-tasks'), 'the old /codex-tasks lookup command is no longer registered')
if (command === undefined) process.exit(1)

const optionsOf = async (signal = new AbortController().signal) => await command.ui.options({ sessionId: 'root-a' }, signal)

await (async () => {
  resetDynamic()
  const options = await optionsOf()
  const ids = options.map(option => option.id)
  check(JSON.stringify(ids) === JSON.stringify(['child-b1', 'child-prov', 'child-a2', 'child-a1', 'child-running']),
    'only authorized host-listed continuable direct children of ordinary parents; newest activity first', JSON.stringify(ids))
  check(!options.some(option => ['child-ap', 'child-ac', 'child-oneshot', 'child-external', 'child-unknown', 'child-synthetic', 'child-mismatch', 'child-blank', 'child-side', 'child-sub', 'child-denied', 'child-pd'].includes(option.id)),
    'archived, denied, non-continuable, synthesized-only and mismatched/non-main rows are excluded')
  check(state.projectionCalls.length === 0 && state.usingCalls.length === 0 && state.openCalls.length === 0 && state.promptCalls === 0,
    'idle summary catalogs are used as-is: no extra projection reads, activation, open or messages; empty parents cost nothing')
  const b = options.find(option => option.id === 'child-b1')
  const prov = options.find(option => option.id === 'child-prov')
  check(b?.label === '校对翻译' && b?.detail === '安装指南' && b?.badge === '空闲' && b?.group === undefined
    && prov?.badge === '运行中' && !JSON.stringify(options).includes('internal-task-name')
    && !options.some(option => /完成|completed/.test(`${option.badge} ${option.detail}`)),
  'minimal label/status/owner fields; idle is not completion; other providers stay eligible')
  const a1 = options.find(option => option.id === 'child-a1')
  const a2 = options.find(option => option.id === 'child-a2')
  check(a1?.detail === '发布说明 · #child-a1' && a2?.detail === '发布说明 · #child-a2',
    'only same task label plus same owner title gets the fixed 8-character short id', `${a1?.detail} | ${a2?.detail}`)
  check(command.label() === '查找已委派子智能体' && command.description() === '跨会话查找并继续子任务'
    && command.ui.searchLabels().placeholder === '搜索任务名或主会话标题…'
    && !command.ui.searchLabels().placeholder.includes('状态'),
  'zh labels and search hint name only searchable task/owner fields')

  state.lang = 'en'
  const enOptions = await optionsOf()
  check(command.label() === 'Find delegated subagents' && command.description() === 'Find and continue tasks across sessions'
    && command.ui.searchLabels().placeholder === 'Search task or main session title…'
    && enOptions.find(option => option.id === 'child-b1')?.badge === 'Idle'
    && enOptions.find(option => option.id === 'child-prov')?.badge === 'Running',
  'en host locale switches command, search hint and status badges')

  resetDynamic()
  delete state.projections['root-b']
  const cold = await optionsOf()
  check(JSON.stringify(state.projectionCalls) === JSON.stringify(['root-b'])
    && cold.some(option => option.id === 'child-b1') && !state.projectionCalls.includes('root-empty'),
  'only an authorized child row with a missing catalog causes one parent projection read', JSON.stringify(state.projectionCalls))

  resetDynamic()
  state.archived.push('child-b1')
  const archived = await optionsOf()
  check(!archived.some(option => option.id === 'child-b1') && state.projectionCalls.length === 0,
    'archiving a child removes it before any catalog read')
})()

await (async () => {
  resetDynamic()
  const fresh = await optionsOf()
  const option = fresh.find(item => item.id === 'child-b1')
  assert(option)
  state.events = []
  await command.ui.onSelect(option, { sessionId: 'root-a' })
  check(option.id === 'child-b1' && state.usingCalls.length === 1 && state.usingCalls[0].parentId === 'root-b'
    && JSON.stringify(state.usingCalls[0].options) === JSON.stringify({ source: 'workspaceOperation' })
    && state.openCalls.length === 1
    && JSON.stringify(state.openCalls[0]) === JSON.stringify({ parentSessionId: 'root-b', childSessionId: 'child-b1', mode: 'continuable' })
    && state.promptCalls === 0 && state.projectionCalls.length === 0,
  'selection resolves the real original address from the fresh list, warms only its parent, opens it, and sends nothing')
  const start = state.events.indexOf('using:start:root-b')
  const end = state.events.indexOf('using:end:root-b')
  const open = state.events.indexOf('open:child-b1')
  check(start >= 0 && open > start && open < end && !state.events.some(event => event.startsWith('using:') && event.includes('root-a')),
    'cold recovery opens inside the temporary parent reference; other parents stay untouched', JSON.stringify(state.events))
})()

await (async () => {
  const expectReject = async (label, mutate, pattern, expectedUsing = 0) => {
    resetDynamic()
    const baseline = await optionsOf()
    const stale = baseline.find(item => item.id === 'child-b1')
    mutate()
    state.usingCalls = []; state.openCalls = []; state.events = []; state.promptCalls = 0
    let error
    try { await command.ui.onSelect(stale, { sessionId: 'root-a' }) } catch (caught) { error = caught }
    check(error !== undefined && pattern.test(String(error.message))
      && state.usingCalls.length === expectedUsing && state.openCalls.length === 0 && state.promptCalls === 0,
    label, error?.message ?? 'resolved unexpectedly')
  }
  await expectReject('selection rejects an archived parent without warming or opening', () => { state.archived.push('root-b') }, /已归档/)
  await expectReject('selection rejects an archived child without warming or opening', () => { state.archived.push('child-b1') }, /已归档/)
  await expectReject('selection rejects revoked child prompt permission', () => { state.denied.push('child-b1:subagents/prompt') }, /当前不可继续/)
  await expectReject('selection rejects revoked parent follow permission', () => { state.denied.push('root-b:session/follow') }, /当前不可继续/)
  await expectReject('selection rejects a child no longer in the permitted host list',
    () => { state.ids = state.ids.filter(id => id !== 'child-b1'); delete state.byId['child-b1'] }, /当前不可继续/)
  await expectReject('selection rejects a parent no longer in the permitted host list',
    () => { state.ids = state.ids.filter(id => id !== 'root-b') }, /当前不可继续/)
  await expectReject('selection rejects a stale catalog relation after on-demand refresh',
    () => { delete state.projections['root-b']; state.projectionDefs['root-b'] = catalog([]) }, /当前不可继续/)
  await expectReject('selection rejects a task that became one-shot',
    () => { delete state.projections['root-b']; state.projectionDefs['root-b'] = catalog([entry('child-b1', '校对翻译', 'one-shot')]) }, /当前不可继续/)
  await expectReject('selection fails closed while archive state is not ready', () => { state.workspacePhase = 'pending' }, /尚未准备好/)
  await expectReject('selection propagates a host list failure without opening', () => { state.refreshThrows = new Error('host list denied') }, /host list denied/)
  await expectReject('selection rejects an unopened parent snapshot', () => { state.usingOpenState = 'opening' }, /当前不可继续/, 1)
  await expectReject('selection propagates the host openError and does not open the child', () => { state.usingOpenError = new Error('host parent open denied') }, /host parent open denied/, 1)
  await expectReject('selection propagates a host using failure and does not open the child', () => { state.usingThrows = new Error('session/writer-held: host says busy') }, /writer-held/, 1)

  resetDynamic()
  await optionsOf()
  state.usingCalls = []; state.openCalls = []
  let forgedError
  try { await command.ui.onSelect({ id: JSON.stringify({ parentSessionId: 'root-a', childSessionId: 'child-b1', mode: 'continuable' }) }, { sessionId: 'root-a' }) } catch (caught) { forgedError = caught }
  check(forgedError !== undefined && /当前不可继续/.test(forgedError.message) && state.usingCalls.length === 0 && state.openCalls.length === 0,
    'selection accepts only the native child id, not a forged address object', forgedError?.message ?? 'resolved unexpectedly')
})()

for (const dispose of disposers.reverse()) { try { dispose?.() } catch {} }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
if (failed > 0) process.exitCode = 1
