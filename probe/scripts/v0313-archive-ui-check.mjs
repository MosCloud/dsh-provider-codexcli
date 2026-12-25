#!/usr/bin/env node
// v0.3.13 archive UI: native subagent row actions and scoped visual hooks.
// Pure VM + fake React/primitives/host services; no browser, DSH host or model.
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

// React stub: only the single hook this row component uses (useState) is stateful.
const hookRuntime = { index: 0, states: [] }
const React = {
  createElement(type, props, ...children) {
    return { type, props: { ...(props ?? {}), children: children.length === 0 ? [] : children } }
  },
  Component: class Component {},
  useState(initial) {
    const index = hookRuntime.index++
    if (!(index in hookRuntime.states)) hookRuntime.states[index] = typeof initial === 'function' ? initial() : initial
    return [hookRuntime.states[index], value => {
      hookRuntime.states[index] = typeof value === 'function' ? value(hookRuntime.states[index]) : value
    }]
  },
  useLayoutEffect: () => {}, useEffect: () => {}, useRef: value => ({ current: value }),
  useId: () => 'archive-ui-probe', useCallback: fn => fn, useMemo: fn => fn(),
  useSyncExternalStore: (_subscribe, get) => get(),
}

// Fake rc.5 primitives: plain host markers let the tree be inspected directly.
const PRIMITIVES = {
  Tooltip: 'Tooltip',
  IconArchiveOutlineRegular: 'IconArchiveOutlineRegular',
  IconUnarchiveOutlineRegular: 'IconUnarchiveOutlineRegular',
  IconChevronRightOutlineRegular: 'IconChevronRightOutlineRegular',
}
const required = []
const sandbox = {
  window: { __ModuleLoader__: { load(entry) { sandbox.entry = entry } } },
  console: { ...console, warn: () => {} },
  JSON, Object, Array, String, Number, Boolean, Error, TypeError, Math, Date, Symbol, Reflect, Promise, Set, Map,
  AbortController, AbortSignal, setTimeout, clearTimeout, URLSearchParams, encodeURIComponent,
}
sandbox.globalThis = sandbox
vm.createContext(sandbox)
vm.runInContext(source, sandbox, { filename: 'client.js' })
const mod = sandbox.entry.factory(name => {
  if (name === 'react') return React
  if (name === '@deepseek-ai/dsh-client-ui-primitives/client') { required.push(name); return PRIMITIVES }
  throw new Error(`unexpected require: ${name}`)
})

// Fake document captures the one injected style element and cleanup.
const styles = []
const head = {
  appendChild(element) { styles.push(element); element.parentNode = head; return element },
  removeChild(element) { const index = styles.indexOf(element); if (index >= 0) styles.splice(index, 1); element.parentNode = null; return element },
}
const document = {
  head,
  createElement(tag) {
    return {
      tagName: String(tag).toUpperCase(), textContent: '', attributes: {}, parentNode: null,
      setAttribute(name, value) { this.attributes[name] = value },
      remove() { if (this.parentNode !== null) this.parentNode.removeChild(this) },
    }
  },
}
sandbox.document = document

const state = {
  lang: 'zh', archived: new Set(), denied: new Set(), sourceCalls: [],
  archiveCalls: [], unarchiveCalls: [], colors: [], dismisses: [],
  failArchive: false, failUnarchive: false, openCalls: [], members: [], notices: [],
}
const locale = {
  dictionaries: undefined,
  register(_ns, dictionaries) { locale.dictionaries = dictionaries; return () => {} },
  bind() {
    return (key, params) => {
      const template = locale.dictionaries?.[state.lang]?.[key] ?? key
      return params === undefined ? template : template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match)
    }
  },
}
const uiWorkspace = {
  async archiveSession(id) {
    state.archiveCalls.push(id)
    if (state.failArchive) throw new Error('archive rejected by host')
    state.archived.add(id)
  },
  async unarchiveSession(id) {
    state.unarchiveCalls.push(id)
    if (state.failUnarchive) throw new Error('unarchive rejected by host')
    state.archived.delete(id)
  },
}
const sidebarRight = {
  openResource(address, options) { state.openCalls.push({ address, options }) },
}
const remoteAccess = {
  source(kind, id, action) {
    state.sourceCalls.push({ kind, id, action })
    return { getSnapshot: () => !state.denied.has(`${id}:${action}`) }
  },
}
const sessions = {}

const contextMenus = { notify(text) { state.notices.push(text) } }
const commandRegistrations = []
const commandUi = { register(contribution) { commandRegistrations.push(contribution); return () => {} } }
const slotRegistrations = []
const slots = {
  inject(_name, callback) { const dispose = callback(); return typeof dispose === 'function' ? dispose : () => {} },
  register(meta, component) {
    const entry = { meta: { ...meta }, component }
    slotRegistrations.push(entry)
    return () => { const index = slotRegistrations.indexOf(entry); if (index >= 0) slotRegistrations.splice(index, 1) }
  },
}

const services = { commandUi, sessions, uiWorkspace, remoteAccess, workspaces: {}, sidebarRight, slots, contextMenus }
const disposers = []
const scope = {
  get(name) { return services[name] },
  effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return dispose },
  slots, sidebarRight, uiWorkspace, remoteAccess, sessions, workspaces: services.workspaces, commandUi, contextMenus,
}
let globalListeners = 0
const ctx = {
  inject(names, callback) {
    if (names.includes('commandUi') || names.includes('sidebarRight')) callback(scope)
    return () => {}
  },
  effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return dispose },
  get(name) { return services[name] },
  on() { globalListeners += 1; return () => {} },
  locale,
  slots,
  remote: { settings: undefined, models: undefined },
}
mod.apply(ctx)

// --- Style: inserted once per activation, stable hooks only, disposable. ---
check(styles.length === 1 && styles[0].tagName === 'STYLE',
  'one scoped style element is installed per activation')
const css = styles[0]?.textContent ?? ''
const flatCss = css.replace(/\s+/g, ' ').trim()
const blockAfter = (selector, opening = /^[^{]*\{([^}]*)\}/) => {
  const at = flatCss.indexOf(selector)
  if (at < 0) return ''
  return flatCss.slice(at + selector.length).match(opening)?.[1] ?? ''
}
const finderSelector = '[aria-label*="/find-subagent"] [role="option"]:is([aria-label$=" 已归档"],[aria-label$=" Archived"])'
const finderStyle = blockAfter(finderSelector, /^\s*\{([^}]*)\}/)
check(finderStyle !== '' && finderStyle.includes('cursor:default') && !finderStyle.includes('pointer-events:none')
  && /opacity\s*:/.test(finderStyle) && !/\u2063|2063/.test(css),
'finder gray style is scoped to localized archived labels, stays selectable for its notice and has no invisible marker')
check(required.length === 1 && required[0] === '@deepseek-ai/dsh-client-ui-primitives/client',
  'rc.5 client primitives are required statically once for native Tooltip/icons')
const archivedRowStyle = blockAfter('[data-activity-row]:has([data-codex-archive-state="archived"]) > button')
check(archivedRowStyle.includes('pointer-events:none') && /interactivity:\s*inert/.test(archivedRowStyle),
  'archived activity row disables pointer and keyboard interaction on the row button')
check(/\[data-activity-row\]:has\(\[data-codex-archive-state="archived"\]\) \[data-activity-time\]\s*\{[^}]*display\s*:\s*none/.test(flatCss),
  'archived activity row keeps its persistent row-end controls instead of the time')
check(/@media\s*\(\s*hover\s*:\s*hover\s*\)/.test(flatCss)
  && /\[data-activity-row\]:not\(:hover,:focus-within\) \[data-codex-archive-state="row"\] \[data-codex-archive-action="toggle"\]\s*\{[^}]*display\s*:\s*none/.test(flatCss)
  && /:has\(\[data-codex-archive-state="row"\] \[data-codex-archive-action="toggle"\]\):is\(:hover,:focus-within\) \[data-activity-time\]\s*\{[^}]*display\s*:\s*none/.test(flatCss),
  'active row shows time at rest and the archive icon on hover or keyboard focus')
const hintStyle = blockAfter('[data-codex-archive-state="archived"] [data-codex-archive-hint]')
check(hintStyle.includes('font:inherit') && hintStyle.includes('color:var(--dsw-alias-label-tertiary)'),
  'archived row-end hint looks like the existing label at the same spot')
const archivedActionsPosition = blockAfter('[data-activity-actions]:has([data-codex-archive-state="archived"])')
check(/position\s*:\s*static/.test(archivedActionsPosition)
  && /\[data-activity-row\]:has\(\[data-codex-archive-state="archived"\]\) \[data-codex-archive-hint\]::after\s*\{[^}]*position\s*:\s*absolute[^}]*inset\s*:\s*0/.test(flatCss),
  'only our archived action container becomes static so the hint pseudo-element uses the original row as its containing block')
const restoreStack = /\[data-activity-row\]:has\(\[data-codex-archive-state="archived"\]\) \[data-codex-archive-action="toggle"\]\s*\{([^}]*)\}/.exec(flatCss)?.[1] ?? ''
check(/position\s*:\s*relative/.test(restoreStack) && /z-index\s*:\s*[1-9]/.test(restoreStack),
  'restore icon stays above the hint overlay and is not covered by it')
check(globalListeners === 0, 'no global event listener is installed for archive UI')

// --- Slot registration: lower-priority shadow of native subagents row actions. ---
const slot = slotRegistrations.find(entry => entry.meta.name === 'conversation.session.panel.activity.item.actions' && entry.meta.key === 'subagents')
check(slot !== undefined && slot.meta.priority === -1 && typeof slot.component === 'function',
  'native activity item actions slot is shadowed at priority -1 for key subagents')
const RowActions = slot.component

const user = (id, extra = {}) => ({ id, updatedAt: 1, running: false, ...extra })
function sessionsSnapshot() {
  const byId = {
    main: { id: 'main', origin: undefined, title: '发布说明' },
    'kid-a': user('kid-a', { origin: 'subagent', parentId: 'main', title: '校对翻译' }),
    'kid-running': user('kid-running', { origin: 'subagent', parentId: 'main', running: true, title: '校对翻译' }),
    'kid-denied': user('kid-denied', { origin: 'subagent', parentId: 'main', title: '校对翻译' }),
    'kid-archived': user('kid-archived', { origin: 'subagent', parentId: 'main', title: '校对翻译' }),
    'kid-archived-denied': user('kid-archived-denied', { origin: 'subagent', parentId: 'main', title: '校对翻译' }),
    'kid-other-parent': user('kid-other-parent', { origin: 'subagent', parentId: 'elsewhere', title: '校对翻译' }),
    'kid-fork': { id: 'kid-fork', origin: undefined, parentId: 'main', title: '校对翻译' },
  }
  const catalog = [
    { id: 'kid-a', mode: 'continuable', label: '校对翻译', name: 'dsh-a', createdAt: 1 },
    { id: 'kid-running', mode: 'continuable', label: '校对翻译', name: 'dsh-r', createdAt: 1 },
    { id: 'kid-denied', mode: 'continuable', label: '校对翻译', name: 'dsh-d', createdAt: 1 },
    { id: 'kid-archived', mode: 'continuable', label: '校对翻译', name: 'dsh-ar', createdAt: 1 },
    { id: 'kid-archived-denied', mode: 'continuable', label: '校对翻译', name: 'dsh-ad', createdAt: 1 },
    { id: 'kid-other-parent', mode: 'continuable', label: '校对翻译', name: 'dsh-op', createdAt: 1 },
    { id: 'kid-external', mode: 'external', label: '外部任务', createdAt: 1 },
  ]
  return {
    ids: ['main', ...Object.keys(byId).filter(id => id !== 'main' && id !== 'kid-external')],
    byId,
    projectionsBySession: { main: { state: 'ready', values: { subagentCatalog: catalog } } },
  }
}
function renderRow(id, options = {}) {
  hookRuntime.index = 0
  if (options.resetHooks === true) hookRuntime.states = []
  const snap = sessionsSnapshot()
  const status = options.status ?? (id === 'kid-running' ? 'running' : 'inactive')
  return RowActions({
    itemId: id,
    status,
    dismissOverlay: () => { state.dismisses.push(id) },
    useSessions: selector => selector(snap),
    useWorkspaces: selector => selector({ archivedSessionIds: [...state.archived] }),
  })
}
function walk(node, visit) {
  if (node === null || node === undefined || typeof node !== 'object') return
  visit(node)
  for (const child of node.props?.children ?? []) walk(child, visit)
}
function find(rootNode, predicate) {
  const found = []
  walk(rootNode, node => { if (predicate(node)) found.push(node) })
  return found
}
const action = (node, key) => find(node, item => item.type === 'button' && item.props['data-codex-archive-action'] === key)[0]
const tooltipOf = (rootNode, button) => find(rootNode, item => item.type === 'Tooltip' && (item.props?.children ?? []).includes(button))[0]
const iconName = button => button?.props?.children?.[0]?.type
const textOf = node => {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (node === null || node === undefined || typeof node !== 'object') return ''
  return (node.props?.children ?? []).map(textOf).join('')
}

// Initial render: active allowed local child shows archive toggle then original right arrow last.
{
  const node = renderRow('kid-a', { resetHooks: true })
  const buttons = find(node, item => item.type === 'button')
  check(node?.type === 'span' && node.props['data-codex-archive-state'] === 'row'
    && buttons.length === 2 && buttons[0] === action(node, 'toggle') && buttons[1] === action(node, 'aside'),
  'active task renders archive toggle before the original right-most sidebar arrow')
  const toggle = action(node, 'toggle'), aside = action(node, 'aside')
  const toggleTip = tooltipOf(node, toggle), asideTip = tooltipOf(node, aside)
  check(aside.props['data-subagent-open-aside'] === '', 'original sidebar arrow keeps the host data-subagent-open-aside hook')
  check(toggle.props['aria-label'] === '归档子任务「校对翻译」' && toggleTip?.props.label === '归档子任务'
    && toggle.props.type === 'button' && toggle.props.disabled === false
    && iconName(toggle) === 'IconArchiveOutlineRegular' && toggle.props.children[0].props.size === 14
    && toggleTip.props.side === 'bottom' && toggleTip.props.align === 'end'
    && toggleTip.props.delayMs === 500 && toggleTip.props.portal === true,
  'archive button has tooltip, accessible name and native archive icon')
  check(aside.props['aria-label'] === '在侧边栏打开「校对翻译」' && asideTip?.props.label === '在侧边栏打开'
    && iconName(aside) === 'IconChevronRightOutlineRegular',
  'original sidebar-open control keeps its label, tooltip and chevron icon')
}

// Open existing subagent in the right sidebar via the native resource address.
{
  const node = renderRow('kid-a', { resetHooks: true })
  state.openCalls = []; state.dismisses = []
  action(node, 'aside').props.onClick()
  const call = state.openCalls[0]
  check(state.openCalls.length === 1 && call.address === 'dsh-resource://subagentchat/session/kid-a?parent=main&mode=continuable'
    && JSON.stringify(call.options) === JSON.stringify({ kind: 'subagentchat', preferNewPane: true })
    && state.dismisses.length === 1,
  'sidebar-open preserves the original child, parent and mode address and dismisses overlay', JSON.stringify(call))
}

// Click archive: async host call, busy disabled, state follows workspace store, restore available after update.
{
  state.archived = new Set(); state.archiveCalls = []; state.unarchiveCalls = []; state.sourceCalls = []
  let node = renderRow('kid-a', { resetHooks: true })
  const pending = action(node, 'toggle').props.onClick()
  check(hookRuntime.states[0] === true && action(renderRow('kid-a'), 'toggle').props.disabled === true
    && state.archiveCalls.length === 1 && state.archiveCalls[0] === 'kid-a',
  'archive click calls uiWorkspace.archiveSession once and disables the control while busy')
  await pending
  check(hookRuntime.states[0] === false && state.archived.has('kid-a'), 'resolved archive follows the workspace snapshot')
  node = renderRow('kid-a')
  const hint = find(node, item => item.type === 'button' && item.props['data-codex-archive-hint'] === '')[0]
  check(textOf(node) === '已归档' && action(node, 'aside') === undefined
    && hint !== undefined && textOf(hint) === '已归档' && hint.props.type === 'button'
    && hint.props['aria-label'] === '子任务已归档，请先在原主会话恢复'
    && action(node, 'toggle') !== undefined && iconName(action(node, 'toggle')) === 'IconUnarchiveOutlineRegular'
    && action(node, 'toggle').props['aria-label'] === '恢复子任务「校对翻译」',
  'archived row shows a focusable hint label and restore icon only; no sidebar arrow')
  state.notices = []
  hint.props.onClick()
  check(state.notices.length === 1 && state.notices[0] === '子任务已归档，请先在原主会话恢复'
    && state.archiveCalls.length === 1 && state.unarchiveCalls.length === 0 && action(node, 'aside') === undefined,
  'clicking the archived hint shows the native subtask notice without archive, restore or navigation')
  check(state.archiveCalls.length === 1 && state.unarchiveCalls.length === 0, 'no extra archive or restore call on rerender')
  const restoring = action(node, 'toggle').props.onClick()
  await restoring
  check(state.unarchiveCalls.length === 1 && state.unarchiveCalls[0] === 'kid-a' && !state.archived.has('kid-a'),
    'restore click calls uiWorkspace.unarchiveSession once for the same real id')
  node = renderRow('kid-a')
  check(node.props['data-codex-archive-state'] === 'row' && action(node, 'toggle') !== undefined
    && iconName(action(node, 'toggle')) === 'IconArchiveOutlineRegular' && action(node, 'aside') !== undefined,
  'restored task returns to active row controls and stays usable')
}

// Failure must not pretend success: no optimistic archived state, busy clears, warning is diagnostic.
{
  state.archived = new Set(); state.archiveCalls = []; state.unarchiveCalls = []; state.failArchive = true
  const node = renderRow('kid-a', { resetHooks: true })
  await action(node, 'toggle').props.onClick()
  state.failArchive = false
  const after = renderRow('kid-a')
  check(!state.archived.has('kid-a') && hookRuntime.states[0] === false
    && after.props['data-codex-archive-state'] === 'row' && action(after, 'toggle').props.disabled === false
    && iconName(action(after, 'toggle')) === 'IconArchiveOutlineRegular',
  'rejected archive leaves the row active and clears busy without faking success')

  state.archived = new Set(['kid-archived']); state.unarchiveCalls = []; state.failUnarchive = true
  const archivedNode = renderRow('kid-archived', { resetHooks: true })
  await action(archivedNode, 'toggle').props.onClick()
  state.failUnarchive = false
  const afterReject = renderRow('kid-archived')
  check(state.archived.has('kid-archived') && afterReject.props['data-codex-archive-state'] === 'archived'
    && textOf(afterReject) === '已归档' && iconName(action(afterReject, 'toggle')) === 'IconUnarchiveOutlineRegular',
  'rejected restore keeps the archived label and restore control')
}

// Running work is never force-stopped or archived from this control.
{
  state.archived = new Set(); state.archiveCalls = []
  const node = renderRow('kid-running', { status: 'running', resetHooks: true })
  check(action(node, 'toggle') === undefined && action(node, 'aside') !== undefined
    && state.archiveCalls.length === 0 && state.archived.size === 0,
  'running task hides archive control, keeps sidebar open and calls no archive/stop')
}

// Permission endpoint switches by archived state; missing permission removes only the toggle.
{
  state.archived = new Set(['kid-archived', 'kid-archived-denied'])
  state.denied = new Set(['kid-denied:workspace/archiveSession', 'kid-archived-denied:workspace/unarchiveSession'])
  state.sourceCalls = []
  const deniedActive = renderRow('kid-denied', { resetHooks: true })
  check(action(deniedActive, 'toggle') === undefined && action(deniedActive, 'aside') !== undefined
    && state.sourceCalls.some(call => call.kind === 'session' && call.id === 'kid-denied' && call.action === 'workspace/archiveSession'),
  'active archive control requires session workspace/archiveSession permission')
  state.sourceCalls = []
  const deniedArchived = renderRow('kid-archived-denied', { resetHooks: true })
  check(action(deniedArchived, 'toggle') === undefined && action(deniedArchived, 'aside') === undefined
    && textOf(deniedArchived) === '已归档'
    && state.sourceCalls.some(call => call.kind === 'session' && call.id === 'kid-archived-denied' && call.action === 'workspace/unarchiveSession'),
  'archived restore control requires session workspace/unarchiveSession permission')
  const allowedArchived = renderRow('kid-archived', { resetHooks: true })
  check(action(allowedArchived, 'toggle') !== undefined && iconName(action(allowedArchived, 'toggle')) === 'IconUnarchiveOutlineRegular'
    && action(allowedArchived, 'aside') === undefined,
  'permitted archived task keeps only restore control while the other archived task stays protected')
  state.denied = new Set()
}

// Only real local subagent rows from the owning catalog are managed; no guessing by label/name.
{
  const external = renderRow('kid-external', { resetHooks: true })
  const missing = renderRow('nonexistent', { resetHooks: true })
  const otherParent = renderRow('kid-other-parent', { resetHooks: true })
  const fork = renderRow('kid-fork', { resetHooks: true })
  check(external === null && missing === null && otherParent === null && fork === null,
  'external, missing, wrong-parent and non-subagent rows render no replacement controls')
}

// Locale: zh/en archive label, tooltip, accessible names and finder copy.
{
  state.lang = 'en'; state.archived = new Set(); state.denied = new Set()
  let node = renderRow('kid-a', { resetHooks: true })
  check(action(node, 'toggle').props['aria-label'] === 'Archive subtask "校对翻译"'
    && tooltipOf(node, action(node, 'toggle'))?.props.label === 'Archive subtask'
    && action(node, 'aside').props['aria-label'] === 'Open in sidebar "校对翻译"',
  'en labels switch archive and sidebar accessible names and tooltips')
  state.archived = new Set(['kid-a'])
  node = renderRow('kid-a')
  const enHint = find(node, item => item.type === 'button' && item.props['data-codex-archive-hint'] === '')[0]
  state.notices = []
  enHint?.props.onClick()
  check(textOf(node) === 'Archived' && action(node, 'toggle').props['aria-label'] === 'Restore subtask "校对翻译"'
    && tooltipOf(node, action(node, 'toggle'))?.props.label === 'Restore subtask'
    && enHint?.props['aria-label'] === 'The subtask is archived. Restore it in its original main session first.'
    && state.notices.length === 1 && state.notices[0] === 'The subtask is archived. Restore it in its original main session first.',
  'en archived row switches label, hint notice, restore tooltip and accessible name')
  state.lang = 'zh'; state.archived = new Set()
}

// Styles remain one element across renders and dispose with the plugin.
{
  const before = styles.length
  renderRow('kid-a', { resetHooks: true })
  renderRow('kid-running', { resetHooks: true })
  check(before === 1 && styles.length === 1, 'row renders never insert style elements')
  for (const dispose of disposers.reverse()) { try { dispose?.() } catch {} }
  check(styles.length === 0, 'plugin cleanup removes the injected style element')
}

console.log(failed === 0 ? '\nALL PASS v0.3.13 archive UI checks' : `\n${failed} v0.3.13 archive UI check(s) FAILED`)
if (failed > 0) process.exitCode = 1
